import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { pool, query } from '../db';
import { requireUser } from '../lib/auth';
import { createCaptcha, verifyCaptchaAttempt } from '../lib/captcha';
import { getSettings, publicConfig } from '../lib/credits';
import { ah, ApiError, parseId, parseWith } from '../lib/http';
import { captchaLimiter, captchaVerifyLimiter } from '../lib/ratelimit';
import { serializePublicAction, type ActionRow } from '../lib/serialize';
import { contentDispositionAttachment } from '../lib/petpack';
import { serializePublicRelease, type ReleasePlatform, type ReleaseRow } from '../lib/releases';
import { sendStoredMedia } from '../lib/storage';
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
      `SELECT *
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
 * 稳定安装包下载地址：公开永久链接（后台发布版本后可直接点击 / 分享），
 * 点击时由服务端校验发布状态并从 COS（签名直链）或本地回退读取，实际下载地址不暴露给用户作长期链接。
 */
publicRouter.get(
  '/downloads/releases/:id/file',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    const rows = await query<ReleaseRow>(
      pool,
      "SELECT * FROM app_releases WHERE id = ? AND status = 'published' LIMIT 1",
      [id],
    );
    const row = rows[0];
    if (!row || !row.file_key) {
      throw new ApiError(404, 'DOWNLOAD_NOT_FOUND', '安装包不存在或已下架');
    }
    const fallbackExt = path.extname(row.file_name || '') || (row.platform === 'mac' ? '.dmg' : '.msi');
    const asciiName = `animapet-${row.platform}-${row.version}${fallbackExt}`.replace(/[^A-Za-z0-9._-]/g, '-');
    const utf8Name = row.file_name || asciiName;
    await sendStoredMedia(res, row.file_key, {
      contentType: row.file_type || 'application/octet-stream',
      disposition: contentDispositionAttachment(asciiName, utf8Name),
      cacheControl: 'no-store',
      expires: 600,
    });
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
