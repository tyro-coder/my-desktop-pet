import { Router } from 'express';
import { z } from 'zod';
import { execute, pool, query, withTransaction, type Row } from '../db';
import { createSession, destroySession, requireUser } from '../lib/auth';
import { consumeVerifiedCaptcha, requireCaptcha } from '../lib/captcha';
import { applyCreditDelta, getSettings, publicConfig, settingsNumber } from '../lib/credits';
import { ah, ApiError, parseWith } from '../lib/http';
import { loginLimiter, registerLimiter } from '../lib/ratelimit';
import { hashPassword, verifyPassword } from '../lib/security';
import { serializeUser, type UserRow } from '../lib/serialize';

export const authRouter = Router();

const usernameSchema = z
  .string({ required_error: '请输入用户名', invalid_type_error: '请输入用户名' })
  .trim()
  .min(3, '用户名需为 3–20 位字母、数字或下划线')
  .max(20, '用户名需为 3–20 位字母、数字或下划线')
  .regex(/^[A-Za-z0-9_]+$/, '用户名只能包含字母、数字和下划线');

const passwordSchema = z
  .string({ required_error: '请输入密码', invalid_type_error: '请输入密码' })
  .min(8, '密码至少需要 8 位')
  .max(64, '密码不能超过 64 位');

const captchaFields = {
  captchaToken: z.string({ required_error: '请先完成滑块拼图验证' }),
};

const registerSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
  inviteCode: z
    .string({ required_error: '请输入邀请码', invalid_type_error: '请输入邀请码' })
    .trim()
    .min(4, '请输入有效的邀请码')
    .max(32, '请输入有效的邀请码'),
  ...captchaFields,
});

const loginSchema = z.object({
  username: z
    .string({ required_error: '请输入用户名', invalid_type_error: '请输入用户名' })
    .trim()
    .min(1, '请输入用户名')
    .max(32, '用户名或密码不正确'),
  password: z
    .string({ required_error: '请输入密码', invalid_type_error: '请输入密码' })
    .min(1, '请输入密码')
    .max(72, '用户名或密码不正确'),
  ...captchaFields,
});

/** 账号维度的登录失败锁定（IP 维度另有 rate limit 中间件） */
const loginAttempts = new Map<string, { fails: number; lockedUntil: number }>();
const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;

function getLockSeconds(key: string): number {
  const record = loginAttempts.get(key);
  if (!record) return 0;
  const remaining = record.lockedUntil - Date.now();
  if (remaining > 0) return Math.ceil(remaining / 1000);
  if (record.lockedUntil > 0) loginAttempts.delete(key);
  return 0;
}

function recordLoginFailure(key: string): void {
  const record = loginAttempts.get(key) ?? { fails: 0, lockedUntil: 0 };
  record.fails += 1;
  if (record.fails >= MAX_FAILS) {
    record.fails = 0;
    record.lockedUntil = Date.now() + LOCK_MS;
  }
  loginAttempts.set(key, record);
}

async function loadUserById(id: number): Promise<UserRow | undefined> {
  const rows = await query<UserRow>(pool, 'SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0];
}

authRouter.get(
  '/me',
  requireUser,
  ah(async (req, res) => {
    const user = await loadUserById(req.user!.id);
    if (!user) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录后再继续');
    const settings = await getSettings();
    res.json({ user: serializeUser(user), config: publicConfig(settings) });
  }),
);

authRouter.post(
  '/register',
  registerLimiter,
  ah(async (req, res) => {
    const data = parseWith(registerSchema, req.body);
    const username = data.username;
    const inviteCode = data.inviteCode.toUpperCase();

    // 白送积分/赠送额度的邀请码校验：先校验已验证的滑块 token 并一次性消费，再查邀请码，
    // 避免被脚本刷邀请码探测。
    requireCaptcha(await consumeVerifiedCaptcha(data.captchaToken));

    const passwordHash = await hashPassword(data.password);
    const settings = await getSettings();

    let userId = 0;
    try {
      userId = await withTransaction(async (conn) => {
        const [invite] = await query<
          Row & { id: number; owner_user_id: number | null; used_by_user_id: number | null; created_by: string }
        >(conn, 'SELECT id, owner_user_id, used_by_user_id, created_by FROM invite_codes WHERE code = ? FOR UPDATE', [
          inviteCode,
        ]);
        if (!invite) throw new ApiError(400, 'INVITE_INVALID', '邀请码无效，请检查后再试');
        if (invite.used_by_user_id) throw new ApiError(400, 'INVITE_USED', '这枚邀请码已经被使用过了');

        let inviterId: number | null = null;
        if (invite.owner_user_id) {
          const [inviter] = await query<Row & { id: number; status: string }>(
            conn,
            'SELECT id, status FROM users WHERE id = ?',
            [invite.owner_user_id],
          );
          if (inviter && inviter.status === 'active') inviterId = Number(inviter.id);
        }

        const dup = await query<Row & { id: number }>(conn, 'SELECT id FROM users WHERE username = ? LIMIT 1', [
          username,
        ]);
        if (dup.length > 0) throw new ApiError(409, 'USERNAME_TAKEN', '这个用户名已被注册，换一个试试');

        const inserted = await execute(
          conn,
          `INSERT INTO users (username, password_hash, credits, invited_by_user_id, invite_code_used)
           VALUES (?, ?, 0, ?, ?)`,
          [username, passwordHash, inviterId, inviteCode],
        );
        const newUserId = Number(inserted.insertId);
        await execute(conn, 'UPDATE invite_codes SET used_by_user_id = ?, used_at = NOW(3) WHERE id = ?', [
          newUserId,
          invite.id,
        ]);

        const signupCredits = settingsNumber(settings, 'signup_credits', 4);
        await applyCreditDelta(conn, newUserId, signupCredits, {
          type: 'signup',
          reason: '新用户注册赠送积分',
        });

        if (inviterId) {
          const reward = settingsNumber(settings, 'invite_reward_credits', 6);
          await applyCreditDelta(conn, inviterId, reward, {
            type: 'invite_reward',
            reason: `成功邀请好友 ${username} 注册`,
            refType: 'user',
            refId: newUserId,
          });
        }
        return newUserId;
      });
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'USERNAME_TAKEN', '这个用户名已被注册，换一个试试');
      }
      throw error;
    }

    await createSession(res, 'user', userId, req);
    await execute(pool, 'UPDATE users SET last_login_at = NOW(3) WHERE id = ?', [userId]);
    const user = await loadUserById(userId);
    if (!user) throw new ApiError(500, 'INTERNAL', '注册成功，但读取账号信息失败，请尝试登录');

    res.status(201).json({ user: serializeUser(user), config: publicConfig(settings) });
  }),
);

authRouter.post(
  '/login',
  loginLimiter,
  ah(async (req, res) => {
    const data = parseWith(loginSchema, req.body);
    const username = data.username;
    const lockKey = username.toLowerCase();

    const lockedSeconds = getLockSeconds(lockKey);
    if (lockedSeconds > 0) {
      const minutes = Math.max(1, Math.ceil(lockedSeconds / 60));
      throw new ApiError(429, 'ACCOUNT_LOCKED', `密码错误次数过多，请 ${minutes} 分钟后再试`);
    }

    requireCaptcha(await consumeVerifiedCaptcha(data.captchaToken));

    const rows = await query<UserRow>(pool, 'SELECT * FROM users WHERE username = ? LIMIT 1', [username]);
    const user = rows[0];
    const passwordOk = user ? await verifyPassword(data.password, user.password_hash) : false;
    if (!user || !passwordOk) {
      recordLoginFailure(lockKey);
      throw new ApiError(401, 'INVALID_CREDENTIALS', '用户名或密码不正确');
    }
    if (user.status === 'banned') {
      throw new ApiError(403, 'ACCOUNT_BANNED', '账号已被停用，如有疑问请联系管理员');
    }

    loginAttempts.delete(lockKey);
    await execute(pool, 'UPDATE users SET last_login_at = NOW(3) WHERE id = ?', [user.id]);
    await createSession(res, 'user', Number(user.id), req);
    const settings = await getSettings();
    res.json({ user: serializeUser(user), config: publicConfig(settings) });
  }),
);

authRouter.post(
  '/logout',
  ah(async (req, res) => {
    await destroySession(req, res, 'user');
    res.json({ ok: true });
  }),
);
