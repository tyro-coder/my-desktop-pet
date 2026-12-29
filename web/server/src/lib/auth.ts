import type { NextFunction, Request, Response } from 'express';
import { env } from '../env';
import { execute, pool, query, type Row } from '../db';
import { ApiError } from './http';
import { generateSessionToken, hashSessionToken } from './security';

export const USER_COOKIE = 'animapet_sid';
export const ADMIN_COOKIE = 'animapet_ops_sid';

const USER_SESSION_DAYS = 14;
const ADMIN_SESSION_DAYS = 7;

export type Principal = 'user' | 'admin';

export interface SessionUser {
  id: number;
  username: string;
  status: 'active' | 'banned';
}

export interface SessionAdmin {
  id: number;
  username: string;
}

export function cookieOptions(maxAgeMs?: number) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.cookieSecure,
    path: '/',
    ...(maxAgeMs ? { maxAge: maxAgeMs } : {}),
  };
}

export async function createSession(
  res: Response,
  principal: Principal,
  principalId: number,
  req: Request,
): Promise<void> {
  const token = generateSessionToken();
  const id = hashSessionToken(token);
  const days = principal === 'admin' ? ADMIN_SESSION_DAYS : USER_SESSION_DAYS;
  const maxAge = days * 24 * 60 * 60 * 1000;
  await execute(
    pool,
    `INSERT INTO sessions (id, principal, principal_id, ip, user_agent, expires_at)
     VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(3), INTERVAL ? SECOND))`,
    [
      id,
      principal,
      principalId,
      (req.ip ?? '').slice(0, 64),
      (req.get('user-agent') ?? '').slice(0, 255),
      days * 24 * 60 * 60,
    ],
  );
  res.cookie(principal === 'admin' ? ADMIN_COOKIE : USER_COOKIE, token, cookieOptions(maxAge));
}

export async function destroySession(req: Request, res: Response, principal: Principal): Promise<void> {
  const cookieName = principal === 'admin' ? ADMIN_COOKIE : USER_COOKIE;
  const token = req.cookies?.[cookieName];
  if (typeof token === 'string' && token.length > 0) {
    const id = hashSessionToken(token);
    await execute(pool, 'DELETE FROM sessions WHERE id = ? AND principal = ?', [id, principal]);
  }
  res.clearCookie(cookieName, cookieOptions());
}

/**
 * 每个请求解析用户 / 管理员会话（仅当对应 Cookie 存在时查询）。
 * 被封禁的用户会话立即失效。
 */
export async function attachSession(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const userToken = req.cookies?.[USER_COOKIE];
    if (typeof userToken === 'string' && userToken.length > 0) {
      const rows = await query<Row & { user_id: number; username: string; status: 'active' | 'banned' }>(
        pool,
        `SELECT u.id AS user_id, u.username, u.status
         FROM sessions s JOIN users u ON u.id = s.principal_id
         WHERE s.id = ? AND s.principal = 'user' AND s.expires_at > NOW(3) AND u.status = 'active'
         LIMIT 1`,
        [hashSessionToken(userToken)],
      );
      if (rows[0]) {
        req.user = { id: Number(rows[0].user_id), username: rows[0].username, status: rows[0].status };
      }
    }

    const adminToken = req.cookies?.[ADMIN_COOKIE];
    if (typeof adminToken === 'string' && adminToken.length > 0) {
      const rows = await query<Row & { admin_id: number; username: string }>(
        pool,
        `SELECT a.id AS admin_id, a.username
         FROM sessions s JOIN admins a ON a.id = s.principal_id
         WHERE s.id = ? AND s.principal = 'admin' AND s.expires_at > NOW(3)
         LIMIT 1`,
        [hashSessionToken(adminToken)],
      );
      if (rows[0]) {
        req.admin = { id: Number(rows[0].admin_id), username: rows[0].username };
      }
    }
    next();
  } catch (error) {
    next(error);
  }
}

export function requireUser(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(new ApiError(401, 'UNAUTHENTICATED', '请先登录后再继续'));
    return;
  }
  next();
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.admin) {
    next(new ApiError(401, 'ADMIN_UNAUTHENTICATED', '请先登录管理后台'));
    return;
  }
  next();
}
