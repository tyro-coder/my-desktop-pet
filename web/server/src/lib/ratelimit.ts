import { rateLimit } from 'express-rate-limit';
import type { Request, Response } from 'express';

function limitHandler(message: string) {
  return (_req: Request, res: Response) => {
    res.status(429).json({ error: message, code: 'RATE_LIMITED' });
  };
}

const base = {
  standardHeaders: 'draft-8' as const,
  legacyHeaders: false,
};

/** 验证码生成：防止刷图 */
export const captchaLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  limit: 120,
  handler: limitHandler('操作太频繁了，请稍等片刻再试'),
});

/** 滑块验证校验：限制对同一批题目的高频试探 */
export const captchaVerifyLimiter = rateLimit({
  ...base,
  windowMs: 60 * 1000,
  limit: 120,
  handler: limitHandler('验证请求过于频繁，请稍等片刻再试'),
});

/** 兑换码兑换：限制高频试探兑换码 */
export const redeemLimiter = rateLimit({
  ...base,
  windowMs: 10 * 60 * 1000,
  limit: 30,
  handler: limitHandler('兑换操作过于频繁，请稍后再试'),
});

/** 注册：同一 IP 每小时最多 20 次（含失败尝试） */
export const registerLimiter = rateLimit({
  ...base,
  windowMs: 60 * 60 * 1000,
  limit: 20,
  handler: limitHandler('注册请求过于频繁，请稍后再试'),
});

/** 登录：同一 IP 每 10 分钟最多 40 次（含失败尝试） */
export const loginLimiter = rateLimit({
  ...base,
  windowMs: 10 * 60 * 1000,
  limit: 40,
  handler: limitHandler('登录尝试过于频繁，请稍后再试'),
});

/** 管理后台登录：同一 IP 每 15 分钟最多 20 次 */
export const adminLoginLimiter = rateLimit({
  ...base,
  windowMs: 15 * 60 * 1000,
  limit: 20,
  handler: limitHandler('登录尝试过于频繁，请稍后再试'),
});
