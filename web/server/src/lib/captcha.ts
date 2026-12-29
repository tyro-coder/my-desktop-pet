import crypto from 'node:crypto';
import sharp from 'sharp';
import { execute, pool, query, withTransaction, type Row } from '../db';
import { fixtureSourcePath, type Species } from '../fixtures';
import { ApiError } from './http';

export const CAPTCHA_WIDTH = 640;
export const CAPTCHA_HEIGHT = 360;
export const CAPTCHA_PIECE = 80;
const TOLERANCE = 10;
const TTL_SECONDS = 180;
export const CAPTCHA_MAX_ATTEMPTS = 3;

/** 拼图块轮廓：上方 + 右侧各一个半圆凸起，全部收在 80×80 的包围盒内 */
const PIECE_PATH = 'M 8 14 H 26 A 10 10 0 1 1 46 14 H 68 V 32 A 10 10 0 1 1 68 52 V 72 H 8 Z';
const PIECE_MASK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="${CAPTCHA_PIECE}" height="${CAPTCHA_PIECE}" viewBox="0 0 ${CAPTCHA_PIECE} ${CAPTCHA_PIECE}"><path d="${PIECE_PATH}" fill="#ffffff"/></svg>`;

export interface CaptchaPayload {
  token: string;
  bg: string;
  piece: string;
  width: number;
  height: number;
  pieceSize: number;
  pieceY: number;
  expiresIn: number;
}

function randInt(min: number, max: number): number {
  return crypto.randomInt(min, max + 1);
}

/**
 * 生成自研滑块拼图验证码：
 * - 主图是真实宠物照片随机裁切后的 640×360 场景，目标位置被挖出拼图缺口；
 * - 拼图块是原图对应区域的真实像素，带透明轮廓；
 * - 正确位置只保存在服务端 captchas 表，前端无法从返回值推导。
 */
export async function createCaptcha(ip?: string, scope = 'public'): Promise<CaptchaPayload> {
  const species: Species = crypto.randomInt(0, 2) === 0 ? 'cat' : 'dog';
  const sourcePath = fixtureSourcePath(species);

  // 从 900×900 的真实照片中随机取 16:9 区域，再缩放到 640×360
  const cropX = randInt(0, 160);
  const cropY = randInt(30, 430);
  const basePng = await sharp(sourcePath)
    .extract({ left: cropX, top: cropY, width: 720, height: 405 })
    .resize(CAPTCHA_WIDTH, CAPTCHA_HEIGHT, { fit: 'fill' })
    .modulate({ brightness: 1.03, saturation: 1.04 })
    .png()
    .toBuffer();

  const targetX = randInt(52, CAPTCHA_WIDTH - CAPTCHA_PIECE - 52);
  const pieceY = randInt(64, CAPTCHA_HEIGHT - CAPTCHA_PIECE - 56);

  const pieceRegion = await sharp(basePng)
    .extract({ left: targetX, top: pieceY, width: CAPTCHA_PIECE, height: CAPTCHA_PIECE })
    .ensureAlpha()
    .png()
    .toBuffer();

  const piece = await sharp(pieceRegion)
    .composite([{ input: Buffer.from(PIECE_MASK_SVG), blend: 'dest-in' }])
    .png()
    .toBuffer();

  const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${CAPTCHA_WIDTH}" height="${CAPTCHA_HEIGHT}" viewBox="0 0 ${CAPTCHA_WIDTH} ${CAPTCHA_HEIGHT}">
    <defs>
      <filter id="holeShadow" x="-30%" y="-30%" width="160%" height="160%">
        <feDropShadow dx="0" dy="2" stdDeviation="2.4" flood-color="#000000" flood-opacity="0.4"/>
      </filter>
    </defs>
    <g transform="translate(${targetX}, ${pieceY})">
      <path d="${PIECE_PATH}" fill="rgba(16,12,8,0.52)" stroke="rgba(255,252,246,0.92)" stroke-width="2.2" stroke-linejoin="round" filter="url(#holeShadow)"/>
    </g>
  </svg>`;

  const bgJpeg = await sharp(basePng)
    .composite([{ input: Buffer.from(overlaySvg), left: 0, top: 0 }])
    .jpeg({ quality: 84, mozjpeg: true })
    .toBuffer();

  const id = crypto.randomUUID();
  await execute(
    pool,
    `INSERT INTO captchas (id, target_x, piece_y, scope, ip, expires_at)
     VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL ? SECOND))`,
    [id, targetX, pieceY, scope, (ip ?? '').slice(0, 64), TTL_SECONDS],
  );

  return {
    token: id,
    bg: `data:image/jpeg;base64,${bgJpeg.toString('base64')}`,
    piece: `data:image/png;base64,${piece.toString('base64')}`,
    width: CAPTCHA_WIDTH,
    height: CAPTCHA_HEIGHT,
    pieceSize: CAPTCHA_PIECE,
    pieceY,
    expiresIn: TTL_SECONDS,
  };
}

export interface CaptchaVerifyResult {
  ok: boolean;
  reason?: 'invalid' | 'used' | 'expired' | 'miss';
  /** 本题剩余可尝试次数；0 表示需要换一张新拼图 */
  attemptsLeft: number;
  /** 校验通过时返回剩余有效期（秒） */
  expiresIn?: number;
  message?: string;
}

export interface CaptchaCheck {
  ok: boolean;
  reason?: 'invalid' | 'used' | 'expired' | 'unverified';
}

/**
 * 滑块验证接口的核心校验：单题最多允许 CAPTCHA_MAX_ATTEMPTS 次位置校验。
 * - 位置命中（±10px）：标记 verified_at，返回剩余有效期；同一题重复校验保持幂等成功
 * - 位置未命中：消耗一次尝试并返回剩余次数，次数用完立即作废本题
 * - 过期 / 已用 / 不存在：返回对应原因，要求换题
 */
export async function verifyCaptchaAttempt(token: unknown, x: unknown): Promise<CaptchaVerifyResult> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 64) {
    return { ok: false, reason: 'invalid', attemptsLeft: 0, message: '验证已失效，请换一张再试' };
  }
  const dropX = Number(x);
  if (!Number.isFinite(dropX)) {
    return { ok: false, reason: 'invalid', attemptsLeft: 0, message: '滑块位置不正确，请重新拖动' };
  }

  return withTransaction(async (conn) => {
    const rows = await query<
      Row & {
        target_x: number;
        attempts: number;
        verified_at: Date | null;
        used_at: Date | null;
        expired: number;
        expires_in: number;
      }
    >(
      conn,
      `SELECT target_x, attempts, verified_at, used_at,
              (expires_at <= NOW(3)) AS expired,
              TIMESTAMPDIFF(SECOND, NOW(3), expires_at) AS expires_in
       FROM captchas WHERE id = ? FOR UPDATE`,
      [token],
    );
    const row = rows[0];
    if (!row) return { ok: false, reason: 'invalid' as const, attemptsLeft: 0, message: '验证已失效，请换一张再试' };
    if (row.used_at) return { ok: false, reason: 'used' as const, attemptsLeft: 0, message: '验证已失效，请换一张再试' };
    if (Number(row.expired) === 1) {
      await execute(conn, 'UPDATE captchas SET used_at = NOW(3) WHERE id = ?', [token]);
      return { ok: false, reason: 'expired' as const, attemptsLeft: 0, message: '验证已过期，请换一张再试' };
    }

    const expiresIn = Math.max(1, Number(row.expires_in) || 0);
    const attempts = Number(row.attempts);

    // 已通过的题目重复校验直接返回成功（网络重试友好），仍受有效期限制
    if (row.verified_at) {
      return { ok: true, attemptsLeft: Math.max(0, CAPTCHA_MAX_ATTEMPTS - attempts), expiresIn };
    }
    if (attempts >= CAPTCHA_MAX_ATTEMPTS) {
      return { ok: false, reason: 'used' as const, attemptsLeft: 0, message: '验证已失效，请换一张再试' };
    }

    const matched = Math.abs(Math.round(dropX) - Number(row.target_x)) <= TOLERANCE;
    const nextAttempts = attempts + 1;
    if (matched) {
      await execute(conn, 'UPDATE captchas SET attempts = ?, verified_at = NOW(3) WHERE id = ?', [nextAttempts, token]);
      return { ok: true, attemptsLeft: Math.max(0, CAPTCHA_MAX_ATTEMPTS - nextAttempts), expiresIn };
    }

    const attemptsLeft = Math.max(0, CAPTCHA_MAX_ATTEMPTS - nextAttempts);
    if (attemptsLeft === 0) {
      await execute(conn, 'UPDATE captchas SET attempts = ?, used_at = NOW(3) WHERE id = ?', [nextAttempts, token]);
      return { ok: false, reason: 'miss' as const, attemptsLeft: 0, message: '连续几次没对上，已作废本题' };
    }
    await execute(conn, 'UPDATE captchas SET attempts = ? WHERE id = ?', [nextAttempts, token]);
    return {
      ok: false,
      reason: 'miss' as const,
      attemptsLeft,
      message: '还差一点，微调一下位置再试',
    };
  });
}

/**
 * 登录 / 注册提交时消费「已验证」的验证码：必须是同一题、未过期、已通过滑块校验，
 * 且提交成功后立即作废（无论账号密码是否正确）。
 */
export async function consumeVerifiedCaptcha(token: unknown): Promise<CaptchaCheck> {
  if (typeof token !== 'string' || token.length < 16 || token.length > 64) {
    return { ok: false, reason: 'invalid' };
  }
  return withTransaction(async (conn) => {
    const rows = await query<Row & { verified_at: Date | null; used_at: Date | null; expired: number }>(
      conn,
      `SELECT verified_at, used_at, (expires_at <= NOW(3)) AS expired
       FROM captchas WHERE id = ? FOR UPDATE`,
      [token],
    );
    const row = rows[0];
    if (!row) return { ok: false, reason: 'invalid' as const };
    if (row.used_at) return { ok: false, reason: 'used' as const };
    if (!row.verified_at) return { ok: false, reason: 'unverified' as const };
    await execute(conn, 'UPDATE captchas SET used_at = NOW(3) WHERE id = ?', [token]);
    if (Number(row.expired) === 1) return { ok: false, reason: 'expired' as const };
    return { ok: true as const };
  });
}

export function captchaErrorReason(check: CaptchaCheck): ApiError {
  const message =
    check.reason === 'expired'
      ? '验证已过期，请重新完成滑块拼图验证'
      : check.reason === 'unverified'
        ? '请先拖动滑块完成拼图验证'
        : check.reason === 'used' || check.reason === 'invalid'
          ? '验证已失效，请重新完成滑块拼图验证'
          : '拼图位置不对，请重新完成滑块拼图验证';
  return new ApiError(400, 'CAPTCHA_FAILED', message);
}

export function requireCaptcha(check: CaptchaCheck): void {
  if (!check.ok) throw captchaErrorReason(check);
}

/** 兼容旧库：自动补齐验证码表新增的 attempts / verified_at 列（幂等） */
export async function ensureCaptchaColumns(): Promise<void> {
  const rows = await query<Row & { COLUMN_NAME: string }>(
    pool,
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'captchas'
       AND COLUMN_NAME IN ('attempts', 'verified_at')`,
  );
  const columns = new Set(rows.map((row) => row.COLUMN_NAME));
  if (!columns.has('attempts')) {
    await execute(pool, 'ALTER TABLE captchas ADD COLUMN attempts TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER used_at');
  }
  if (!columns.has('verified_at')) {
    await execute(pool, 'ALTER TABLE captchas ADD COLUMN verified_at DATETIME(3) NULL AFTER attempts');
  }
}
