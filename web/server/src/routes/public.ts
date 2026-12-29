import { Router } from 'express';
import { z } from 'zod';
import { pool, query } from '../db';
import { requireUser } from '../lib/auth';
import { createCaptcha, verifyCaptchaAttempt } from '../lib/captcha';
import { getSettings, publicConfig } from '../lib/credits';
import { ah, parseWith } from '../lib/http';
import { captchaLimiter, captchaVerifyLimiter } from '../lib/ratelimit';
import { serializePublicAction, type ActionRow } from '../lib/serialize';
import { serializePublicRelease, type ReleasePlatform, type ReleaseRow } from '../lib/releases';
import { getSpeciesLabelMap, listSpecies } from '../lib/species';

export const publicRouter = Router();

const verifyCaptchaSchema = z.object({
  token: z
    .string({ required_error: '缺少验证码标识' })
    .min(16, '验证已失效，请换一张再试')
    .max(64, '验证已失效，请换一张再试'),
  x: z.union([z.number(), z.string()], { required_error: '缺少滑块位置' }),
});

publicRouter.get('/health', (_req, res) => {
  res.json({ ok: true, service: 'animapet-web' });
});

/** 公开的站点参数（注册赠送 / 邀请规则），供登录注册页展示 */
publicRouter.get(
  '/config',
  ah(async (_req, res) => {
    res.json({ config: publicConfig(await getSettings()) });
  }),
);

publicRouter.get(
  '/captcha',
  captchaLimiter,
  ah(async (req, res) => {
    const payload = await createCaptcha(req.ip, 'public');
    res.json(payload);
  }),
);

/** 品牌介绍页：每个平台当前发布的桌面端下载版本（草稿不会返回） */
publicRouter.get(
  '/downloads',
  ah(async (_req, res) => {
    const rows = await query<ReleaseRow>(
      pool,
      `SELECT id, platform, version, download_url, notes, status, created_by_admin_id, published_at, created_at, updated_at
       FROM app_releases
       WHERE status = 'published'
       ORDER BY published_at DESC, id DESC`,
    );
    const downloads: Record<ReleasePlatform, ReturnType<typeof serializePublicRelease> | null> = {
      mac: null,
      win: null,
    };
    for (const row of rows) {
      if (downloads[row.platform]) continue;
      downloads[row.platform] = serializePublicRelease(row);
    }
    res.json({ downloads });
  }),
);

/**
 * 滑块验证（单接口）：前端拖动松手后立即调用，服务端判断位置是否对齐。
 * 同一题最多允许 CAPTCHA_MAX_ATTEMPTS 次尝试；通过后返回的 token 可在有效期内用于一次登录 / 注册。
 */
publicRouter.post(
  '/captcha/verify',
  captchaVerifyLimiter,
  ah(async (req, res) => {
    const data = parseWith(verifyCaptchaSchema, req.body);
    const result = await verifyCaptchaAttempt(data.token, data.x);
    res.json(result);
  }),
);

/** C 端宠物物种选项：仅返回启用中的物种，供宠物表单纯文字展示 */
publicRouter.get(
  '/species',
  ah(async (_req, res) => {
    const species = await listSpecies({ activeOnly: true });
    res.json({ species: species.map((item) => ({ key: item.key, label: item.label })) });
  }),
);

/** 已发布的动作列表（登录后可见；不包含提示词） */
publicRouter.get(
  '/actions',
  requireUser,
  ah(async (req, res) => {
    const species = typeof req.query.species === 'string' ? req.query.species.trim().slice(0, 32) : '';
    const params: unknown[] = [];
    let where = "a.status = 'published'";
    if (species) {
      where += ' AND a.species = ?';
      params.push(species);
    }
    const rows = await query<ActionRow>(
      pool,
      `SELECT a.* FROM actions a
       LEFT JOIN species s ON s.species_key = a.species
       WHERE ${where}
       ORDER BY COALESCE(s.sort_order, 9999) ASC, a.sort_order ASC, a.id ASC`,
      params,
    );
    const labels = await getSpeciesLabelMap();
    res.json({ actions: rows.map((row) => serializePublicAction(row, labels)) });
  }),
);
