import { execute, pool, query, type Db, type Row } from '../db';
import { ApiError } from './http';
import { DEFAULT_PROMPT_AI_SETTINGS } from './prompt-config';

export type LedgerType = 'signup' | 'invite_reward' | 'frame' | 'video' | 'admin_adjust' | 'redeem' | 'refund';

export const DEFAULT_CREDITS = {
  signupCredits: 4,
  inviteRewardCredits: 6,
  inviteQuota: 3,
  defaultFrameCredits: 4,
  defaultVideoCredits: 16,
} as const;

export const DEFAULT_SETTINGS: Record<string, string> = {
  signup_credits: String(DEFAULT_CREDITS.signupCredits),
  invite_reward_credits: String(DEFAULT_CREDITS.inviteRewardCredits),
  invite_quota: String(DEFAULT_CREDITS.inviteQuota),
  default_frame_credits: String(DEFAULT_CREDITS.defaultFrameCredits),
  default_video_credits: String(DEFAULT_CREDITS.defaultVideoCredits),
  ...DEFAULT_PROMPT_AI_SETTINGS,
};

export async function getSettings(db: Db = pool): Promise<Record<string, string>> {
  const rows = await query<Row & { name: string; value: string }>(db, 'SELECT name, value FROM settings');
  const merged: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const row of rows) merged[row.name] = row.value;
  return merged;
}

export function settingsNumber(settings: Record<string, string>, key: string, fallback: number): number {
  const parsed = Number.parseInt(settings[key] ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface CreditsConfig {
  defaultFrameCredits: number;
  defaultVideoCredits: number;
  signupCredits: number;
  inviteRewardCredits: number;
  inviteQuota: number;
}

export function creditsConfig(settings: Record<string, string>): CreditsConfig {
  return {
    defaultFrameCredits: settingsNumber(settings, 'default_frame_credits', DEFAULT_CREDITS.defaultFrameCredits),
    defaultVideoCredits: settingsNumber(settings, 'default_video_credits', DEFAULT_CREDITS.defaultVideoCredits),
    signupCredits: settingsNumber(settings, 'signup_credits', DEFAULT_CREDITS.signupCredits),
    inviteRewardCredits: settingsNumber(settings, 'invite_reward_credits', DEFAULT_CREDITS.inviteRewardCredits),
    inviteQuota: settingsNumber(settings, 'invite_quota', DEFAULT_CREDITS.inviteQuota),
  };
}

export function publicConfig(settings: Record<string, string>) {
  return creditsConfig(settings);
}

export interface AdjustCreditsOptions {
  type: LedgerType;
  reason: string;
  refType?: string | null;
  refId?: number | null;
  adminId?: number | null;
}

/** 锁定用户行，纯数值变动不做余额限制（内部用于入账） */
export async function lockUserCredits(conn: Db, userId: number): Promise<number> {
  const rows = await query<Row & { credits: number }>(
    conn,
    'SELECT credits FROM users WHERE id = ? FOR UPDATE',
    [userId],
  );
  if (!rows[0]) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在');
  return Number(rows[0].credits);
}

/**
 * 在已开启的事务中调整积分并写入流水。
 * 扣减时若余额不足抛出 402 INSUFFICIENT_CREDITS；余额下限由调用方决定。
 */
export async function applyCreditDelta(
  conn: Db,
  userId: number,
  delta: number,
  options: AdjustCreditsOptions,
): Promise<number> {
  const balance = await lockUserCredits(conn, userId);
  const next = balance + delta;
  if (next < 0) {
    if (delta < 0) {
      throw new ApiError(402, 'INSUFFICIENT_CREDITS', '积分不足，无法完成本次生成', {
        balance,
        required: -delta,
      });
    }
    throw new ApiError(409, 'INSUFFICIENT_BALANCE', '扣减后余额不能为负');
  }
  await execute(conn, 'UPDATE users SET credits = ? WHERE id = ?', [next, userId]);
  await execute(
    conn,
    `INSERT INTO credit_ledger (user_id, delta, balance_after, type, reason, ref_type, ref_id, admin_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      delta,
      next,
      options.type,
      options.reason.slice(0, 255),
      options.refType ?? null,
      options.refId ?? null,
      options.adminId ?? null,
    ],
  );
  return next;
}

export async function spendCredits(
  conn: Db,
  userId: number,
  cost: number,
  options: AdjustCreditsOptions,
): Promise<number> {
  if (cost < 0) throw new ApiError(400, 'BAD_COST', '积分价格不正确');
  return applyCreditDelta(conn, userId, -cost, options);
}
