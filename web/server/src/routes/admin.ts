import crypto from 'node:crypto';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { execute, pool, query, withTransaction, type Row } from '../db';
import { env } from '../env';
import { FIXTURE_KEYS, FIXTURE_LABELS, fixtureDemoUrls, getFixture, isFixtureKey } from '../fixtures';
import { createSession, destroySession, requireAdmin } from '../lib/auth';
import { consumeVerifiedCaptcha, requireCaptcha } from '../lib/captcha';
import {
  applyCreditDelta,
  creditsConfig,
  getSettings,
  lockUserCredits,
  publicConfig,
  settingsNumber,
} from '../lib/credits';
import {
  cleanupTempPath,
  deleteStoredObject,
  putStoredFileFromPath,
  sendStoredMedia,
  storedMediaUrl,
} from '../lib/storage';
import { buildGenerationPrompts, generateTestFrame, launchTestVideoJob } from '../lib/generation';
import { ah, ApiError, parseId, parseWith } from '../lib/http';
import {
  isTriggerKey,
  isValidActionSlug,
  TRIGGER_OPTIONS,
} from '../lib/petpack';
import { adminLoginLimiter } from '../lib/ratelimit';
import {
  BAILIAN_SETTING_KEYS,
  PROMPT_SETTING_KEYS,
  defaultSpeciesPrompts,
  getBailianConfig,
  getCommonPrompts,
  isChineseOnlyPrompt,
  maskApiKey,
} from '../lib/prompt-config';
import {
  REDEEM_BATCH_LIMIT,
  REDEEM_BATCH_MAX_LENGTH,
  REDEEM_CREDITS_MAX,
} from '../lib/redeem';
import {
  RELEASE_NOTES_MAX,
  RELEASE_URL_MAX,
  RELEASE_VERSION_MAX,
  serializeAdminRelease,
  type ReleaseRow,
} from '../lib/releases';
import { generateInviteCode, generateRedeemCode, hashPassword, verifyPassword } from '../lib/security';
import { decodeUploadedFilename, processReferenceImage, uploadInstallerFile, uploadSingleImage } from '../lib/upload';
import { UpdaterHttpError, UpdaterUnavailableError, updaterRequest } from '../lib/updater';
import {
  serializeAdminAction,
  type ActionRow,
  type UserRow,
} from '../lib/serialize';
import {
  SPECIES_KEY_MESSAGE,
  SPECIES_KEY_REGEX,
  SPECIES_LABEL_MAX,
  fallbackSpeciesLabel,
  findSpeciesByKey,
  getSpeciesLabelMap,
  serializeSpecies,
  type SpeciesRow,
} from '../lib/species';

export const adminRouter = Router();

/* -------------------------------------------------------------------------- */
/* Auth                                                                        */
/* -------------------------------------------------------------------------- */

const adminLoginSchema = z.object({
  username: z.string({ required_error: '请输入管理员账号' }).trim().min(1, '请输入管理员账号').max(32),
  password: z.string({ required_error: '请输入密码' }).min(1, '请输入密码').max(72),
  captchaToken: z.string({ required_error: '请先完成滑块拼图验证' }),
});

adminRouter.post(
  '/auth/login',
  adminLoginLimiter,
  ah(async (req, res) => {
    const data = parseWith(adminLoginSchema, req.body);
    requireCaptcha(await consumeVerifiedCaptcha(data.captchaToken));

    const rows = await query<Row & { id: number; username: string; password_hash: string }>(
      pool,
      'SELECT id, username, password_hash FROM admins WHERE username = ? LIMIT 1',
      [data.username],
    );
    const admin = rows[0];
    const ok = admin ? await verifyPassword(data.password, admin.password_hash) : false;
    if (!admin || !ok) {
      throw new ApiError(401, 'ADMIN_INVALID_CREDENTIALS', '管理员账号或密码不正确');
    }
    await createSession(res, 'admin', Number(admin.id), req);
    res.json({ admin: { id: Number(admin.id), username: admin.username } });
  }),
);

adminRouter.post(
  '/auth/logout',
  ah(async (req, res) => {
    await destroySession(req, res, 'admin');
    res.json({ ok: true });
  }),
);

adminRouter.get(
  '/auth/me',
  requireAdmin,
  ah(async (req, res) => {
    res.json({ admin: req.admin });
  }),
);

// 其后所有后台接口都需要管理员会话
adminRouter.use(requireAdmin);

/* -------------------------------------------------------------------------- */
/* Overview                                                                    */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  '/overview',
  ah(async (_req, res) => {
    const [userStats] = await query<
      Row & { total: number; active: number; banned: number; credits: number }
    >(
      pool,
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(status = 'active'), 0) AS active,
              COALESCE(SUM(status = 'banned'), 0) AS banned,
              COALESCE(SUM(credits), 0) AS credits
       FROM users`,
    );
    const [assetStats] = await query<
      Row & {
        pets: number;
        frames: number;
        videos: number;
        videos_ready: number;
        videos_processing: number;
        actions_published: number;
        actions_total: number;
      }
    >(
      pool,
      `SELECT
         (SELECT COUNT(*) FROM pets) AS pets,
         (SELECT COUNT(*) FROM frames WHERE status = 'ready') AS frames,
         (SELECT COUNT(*) FROM videos WHERE status IN ('ready','processing')) AS videos,
         (SELECT COUNT(*) FROM videos WHERE status = 'ready') AS videos_ready,
         (SELECT COUNT(*) FROM videos WHERE status = 'processing') AS videos_processing,
         (SELECT COUNT(*) FROM actions WHERE status = 'published') AS actions_published,
         (SELECT COUNT(*) FROM actions) AS actions_total`,
    );
    const [spendStats] = await query<Row & { spent: number; granted: number }>(
      pool,
      `SELECT
         COALESCE(SUM(CASE WHEN type IN ('frame','video') THEN -delta ELSE 0 END), 0) AS spent,
         COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END), 0) AS granted
       FROM credit_ledger`,
    );
    const [inviteStats] = await query<Row & { total: number; used: number; unused_system: number }>(
      pool,
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(used_by_user_id IS NOT NULL), 0) AS used,
              COALESCE(SUM(used_by_user_id IS NULL AND created_by = 'admin'), 0) AS unused_system
       FROM invite_codes`,
    );
    const recentUsers = await query<
      Row & { id: number; username: string; credits: number; status: string; created_at: Date }
    >(pool, 'SELECT id, username, credits, status, created_at FROM users ORDER BY id DESC LIMIT 6');
    const recentLedger = await query<
      Row & { id: number; username: string; delta: number; type: string; reason: string; created_at: Date }
    >(
      pool,
      `SELECT l.id, u.username, l.delta, l.type, l.reason, l.created_at
       FROM credit_ledger l JOIN users u ON u.id = l.user_id
       ORDER BY l.id DESC LIMIT 10`,
    );
    const settings = await getSettings();

    res.json({
      stats: {
        users: Number(userStats.total),
        activeUsers: Number(userStats.active),
        bannedUsers: Number(userStats.banned),
        creditsInCirculation: Number(userStats.credits),
        pets: Number(assetStats.pets),
        frames: Number(assetStats.frames),
        videos: Number(assetStats.videos),
        videosReady: Number(assetStats.videos_ready),
        videosProcessing: Number(assetStats.videos_processing),
        actionsPublished: Number(assetStats.actions_published),
        actionsTotal: Number(assetStats.actions_total),
        creditsSpent: Number(spendStats.spent),
        creditsGranted: Number(spendStats.granted),
        invitesTotal: Number(inviteStats.total),
        invitesUsed: Number(inviteStats.used),
        invitesUnusedSystem: Number(inviteStats.unused_system),
      },
      recentUsers: recentUsers.map((u) => ({
        id: Number(u.id),
        username: u.username,
        credits: Number(u.credits),
        status: u.status,
        createdAt: u.created_at.toISOString(),
      })),
      recentLedger: recentLedger.map((l) => ({
        id: Number(l.id),
        username: l.username,
        delta: Number(l.delta),
        type: l.type,
        reason: l.reason,
        createdAt: l.created_at.toISOString(),
      })),
      settings: publicConfig(settings),
    });
  }),
);

/* -------------------------------------------------------------------------- */
/* Bailian & common prompts                                                    */
/* -------------------------------------------------------------------------- */

const MAX_PROMPT_LENGTH = 4000;

function chinesePromptSchema(label: string) {
  return z
    .string({ required_error: `请填写${label}`, invalid_type_error: `请填写${label}` })
    .trim()
    .min(1, `请填写${label}`)
    .max(MAX_PROMPT_LENGTH, `${label}最多 ${MAX_PROMPT_LENGTH} 字`)
    .refine(isChineseOnlyPrompt, '提示词仅支持中文，不能包含英文字母');
}

function modelNameSchema(label: string) {
  return z
    .string({ required_error: `请输入${label}`, invalid_type_error: `请输入${label}` })
    .trim()
    .min(1, `请输入${label}`)
    .max(64, `${label}最多 64 个字符`)
    .regex(/^[A-Za-z0-9._:-]+$/, `${label}格式不正确`);
}

const aiConfigSchema = z.object({
  bailian: z.object({
    baseUrl: z
      .string({ required_error: '请输入百炼服务地址', invalid_type_error: '请输入百炼服务地址' })
      .trim()
      .min(1, '请输入百炼服务地址')
      .max(300, '服务地址最多 300 个字符')
      .refine(
        (value) => /^https?:\/\/[^\s]+$/i.test(value),
        '请输入以 http 或 https 开头的完整服务地址',
      ),
    apiKey: z
      .string({ invalid_type_error: 'API Key 格式不正确' })
      .trim()
      .max(200, 'API Key 过长')
      .refine((value) => value === '' || /^\S{8,200}$/.test(value), 'API Key 格式不正确，至少 8 位且不能包含空格')
      .optional()
      .default(''),
    clearApiKey: z.boolean().optional().default(false),
    imageModel: modelNameSchema('图片模型'),
    videoModel: modelNameSchema('视频模型'),
    resolution: z.enum(['480P', '720P', '1080P'], {
      errorMap: () => ({ message: '请选择视频分辨率' }),
    }),
    durationSeconds: z.coerce
      .number({ invalid_type_error: '视频时长需为数字' })
      .int('视频时长需为整数')
      .min(1, '视频时长至少 1 秒')
      .max(30, '视频时长最多 30 秒'),
    audio: z.boolean({ required_error: '缺少音频参数', invalid_type_error: '音频参数不正确' }),
    promptExtend: z.boolean({ required_error: '缺少提示词扩写参数', invalid_type_error: '提示词扩写参数不正确' }),
    watermark: z.boolean({ required_error: '缺少水印参数', invalid_type_error: '水印参数不正确' }),
  }),
  prompts: z.object({
    video: chinesePromptSchema('统一视频公共约束'),
    negative: chinesePromptSchema('统一公共负面提示词'),
  }),
});

function buildAiConfigResponse(settings: Record<string, string>) {
  const prompts = getCommonPrompts(settings);
  const bailian = getBailianConfig(settings);
  return {
    bailian: {
      baseUrl: bailian.baseUrl,
      apiKeyConfigured: Boolean(bailian.apiKey),
      apiKeyMasked: maskApiKey(bailian.apiKey),
      imageModel: bailian.imageModel,
      videoModel: bailian.videoModel,
      resolution: bailian.resolution,
      durationSeconds: bailian.durationSeconds,
      audio: bailian.audio,
      promptExtend: bailian.promptExtend,
      watermark: bailian.watermark,
    },
    prompts,
  };
}

adminRouter.get(
  '/ai-config',
  ah(async (_req, res) => {
    res.json(buildAiConfigResponse(await getSettings()));
  }),
);

adminRouter.put(
  '/ai-config',
  ah(async (req, res) => {
    const data = parseWith(aiConfigSchema, req.body ?? {});
    const entries: [string, string][] = [
      [PROMPT_SETTING_KEYS.video, data.prompts.video],
      [PROMPT_SETTING_KEYS.negative, data.prompts.negative],
      [BAILIAN_SETTING_KEYS.baseUrl, data.bailian.baseUrl.replace(/\/+$/, '')],
      [BAILIAN_SETTING_KEYS.imageModel, data.bailian.imageModel],
      [BAILIAN_SETTING_KEYS.videoModel, data.bailian.videoModel],
      [BAILIAN_SETTING_KEYS.resolution, data.bailian.resolution],
      [BAILIAN_SETTING_KEYS.durationSeconds, String(data.bailian.durationSeconds)],
      [BAILIAN_SETTING_KEYS.audio, String(data.bailian.audio)],
      [BAILIAN_SETTING_KEYS.promptExtend, String(data.bailian.promptExtend)],
      [BAILIAN_SETTING_KEYS.watermark, String(data.bailian.watermark)],
    ];
    if (data.bailian.apiKey) {
      entries.push([BAILIAN_SETTING_KEYS.apiKey, data.bailian.apiKey]);
    } else if (data.bailian.clearApiKey) {
      entries.push([BAILIAN_SETTING_KEYS.apiKey, '']);
    }
    await withTransaction(async (conn) => {
      for (const [name, value] of entries) {
        await execute(
          conn,
          'INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
          [name, value, value],
        );
      }
    });
    res.json(buildAiConfigResponse(await getSettings()));
  }),
);

/* -------------------------------------------------------------------------- */
/* Credits & invite rules                                                      */
/* -------------------------------------------------------------------------- */

const MAX_CREDIT_SETTING = 1000;

function creditSettingSchema(label: string) {
  return z.coerce
    .number({ invalid_type_error: `${label}需为数字` })
    .int(`${label}需为整数`)
    .min(0, `${label}不能为负`)
    .max(MAX_CREDIT_SETTING, `${label}不能超过 ${MAX_CREDIT_SETTING}`);
}

const creditsConfigSchema = z.object({
  defaultFrameCredits: creditSettingSchema('图片 / 首帧默认积分'),
  defaultVideoCredits: creditSettingSchema('视频默认积分'),
  signupCredits: creditSettingSchema('新用户注册赠送积分'),
  inviteRewardCredits: creditSettingSchema('邀请奖励积分'),
  inviteQuota: z.coerce
    .number({ invalid_type_error: '邀请码额度需为数字' })
    .int('邀请码额度需为整数')
    .min(0, '邀请码额度不能为负')
    .max(20, '邀请码额度不能超过 20'),
  applyToActions: z.boolean().optional().default(false),
});

async function actionCounts(): Promise<{ actionCount: number; publishedActionCount: number }> {
  const [row] = await query<Row & { total: number; published: number }>(
    pool,
    "SELECT COUNT(*) AS total, COALESCE(SUM(status = 'published'), 0) AS published FROM actions",
  );
  return { actionCount: Number(row?.total ?? 0), publishedActionCount: Number(row?.published ?? 0) };
}

adminRouter.get(
  '/credits-config',
  ah(async (_req, res) => {
    const settings = await getSettings();
    const counts = await actionCounts();
    res.json({
      config: creditsConfig(settings),
      ...counts,
    });
  }),
);

adminRouter.put(
  '/credits-config',
  ah(async (req, res) => {
    const data = parseWith(creditsConfigSchema, req.body ?? {});
    let actionsUpdated = 0;
    await withTransaction(async (conn) => {
      const entries: [string, string][] = [
        ['default_frame_credits', String(data.defaultFrameCredits)],
        ['default_video_credits', String(data.defaultVideoCredits)],
        ['signup_credits', String(data.signupCredits)],
        ['invite_reward_credits', String(data.inviteRewardCredits)],
        ['invite_quota', String(data.inviteQuota)],
      ];
      for (const [name, value] of entries) {
        await execute(
          conn,
          'INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?',
          [name, value, value],
        );
      }
      if (data.applyToActions) {
        const result = await execute(conn, 'UPDATE actions SET frame_credits = ?, video_credits = ?', [
          data.defaultFrameCredits,
          data.defaultVideoCredits,
        ]);
        actionsUpdated = Number(result.affectedRows ?? 0);
      }
    });
    const settings = await getSettings();
    const counts = await actionCounts();
    res.json({
      config: creditsConfig(settings),
      ...counts,
      actionsUpdated,
    });
  }),
);

/* -------------------------------------------------------------------------- */
/* Pet species                                                                 */
/* -------------------------------------------------------------------------- */

const speciesSelect = `
  SELECT s.*,
    (SELECT COUNT(*) FROM pets p WHERE p.species = s.species_key) AS pet_count,
    (SELECT COUNT(*) FROM actions a WHERE a.species = s.species_key) AS action_count
  FROM species s
`;

adminRouter.get(
  '/species',
  ah(async (_req, res) => {
    const rows = await query<SpeciesRow>(pool, `${speciesSelect} ORDER BY s.sort_order ASC, s.id ASC`);
    res.json({ items: rows.map(serializeSpecies) });
  }),
);

const speciesPromptOptionalSchema = z
  .string({ invalid_type_error: '提示词格式不正确' })
  .trim()
  .max(MAX_PROMPT_LENGTH, `提示词最多 ${MAX_PROMPT_LENGTH} 字`)
  .refine((value) => value === '' || isChineseOnlyPrompt(value), '提示词仅支持中文，不能包含英文字母')
  .optional()
  .default('');

const createSpeciesSchema = z.object({
  key: z
    .string({ required_error: '请输入物种标识', invalid_type_error: '请输入物种标识' })
    .trim()
    .min(2, '物种标识至少 2 位')
    .max(24, '物种标识最多 24 位')
    .regex(SPECIES_KEY_REGEX, SPECIES_KEY_MESSAGE),
  label: z
    .string({ required_error: '请输入物种名称', invalid_type_error: '请输入物种名称' })
    .trim()
    .min(1, '请输入物种名称')
    .max(SPECIES_LABEL_MAX, `物种名称最多 ${SPECIES_LABEL_MAX} 个字`),
  subjectPrompt: speciesPromptOptionalSchema,
  framePrompt: speciesPromptOptionalSchema,
  videoPrompt: speciesPromptOptionalSchema,
});

adminRouter.post(
  '/species',
  ah(async (req, res) => {
    const data = parseWith(createSpeciesSchema, req.body ?? {});
    const dup = await query<Row & { id: number; species_key: string; label: string }>(
      pool,
      'SELECT id, species_key, label FROM species WHERE species_key = ? OR label = ? LIMIT 1',
      [data.key, data.label],
    );
    if (dup[0]) {
      throw new ApiError(
        409,
        'SPECIES_TAKEN',
        dup[0].species_key === data.key ? '该物种标识已存在' : '该物种名称已存在',
      );
    }
    const [maxRow] = await query<Row & { max_sort: number | null }>(
      pool,
      'SELECT MAX(sort_order) AS max_sort FROM species',
    );
    const defaults = defaultSpeciesPrompts(data.label);
    const prompts = {
      subject: data.subjectPrompt.trim() || defaults.subject,
      frame: data.framePrompt.trim() || defaults.frame,
      video: data.videoPrompt.trim() || defaults.video,
    };
    try {
      const inserted = await execute(
        pool,
        "INSERT INTO species (species_key, label, prompt_subject, prompt_frame, prompt_video, status, sort_order) VALUES (?, ?, ?, ?, ?, 'active', ?)",
        [data.key, data.label, prompts.subject, prompts.frame, prompts.video, Number(maxRow?.max_sort ?? 0) + 1],
      );
      const rows = await query<SpeciesRow>(pool, `${speciesSelect} WHERE s.id = ? LIMIT 1`, [inserted.insertId]);
      res.status(201).json({ species: serializeSpecies(rows[0]) });
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'SPECIES_TAKEN', '该物种标识或名称已存在');
      }
      throw error;
    }
  }),
);

const updateSpeciesSchema = z.object({
  label: z
    .string({ invalid_type_error: '请输入物种名称' })
    .trim()
    .min(1, '请输入物种名称')
    .max(SPECIES_LABEL_MAX, `物种名称最多 ${SPECIES_LABEL_MAX} 个字`)
    .optional(),
  subjectPrompt: chinesePromptSchema('物种主体公共约束').optional(),
  framePrompt: chinesePromptSchema('物种首帧规范').optional(),
  videoPrompt: chinesePromptSchema('物种视频约束').optional(),
  status: z
    .enum(['active', 'disabled'], { errorMap: () => ({ message: '物种状态不正确' }) })
    .optional(),
});

adminRouter.patch(
  '/species/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '物种');
    const data = parseWith(updateSpeciesSchema, req.body ?? {});
    const rows = await query<SpeciesRow>(pool, 'SELECT * FROM species WHERE id = ? LIMIT 1', [id]);
    const current = rows[0];
    if (!current) throw new ApiError(404, 'SPECIES_NOT_FOUND', '物种不存在');
    const nextLabel = data.label ?? current.label;
    const nextStatus = data.status ?? current.status;
    if (nextLabel !== current.label) {
      const dup = await query<Row & { id: number }>(
        pool,
        'SELECT id FROM species WHERE label = ? AND id <> ? LIMIT 1',
        [nextLabel, id],
      );
      if (dup[0]) throw new ApiError(409, 'SPECIES_TAKEN', '该物种名称已存在');
    }
    const defaults = defaultSpeciesPrompts(nextLabel);
    const nextSubject = data.subjectPrompt ?? (current.prompt_subject?.trim() || defaults.subject);
    const nextFrame = data.framePrompt ?? (current.prompt_frame?.trim() || defaults.frame);
    const nextVideo = data.videoPrompt ?? (current.prompt_video?.trim() || defaults.video);
    await execute(
      pool,
      'UPDATE species SET label = ?, prompt_subject = ?, prompt_frame = ?, prompt_video = ?, status = ? WHERE id = ?',
      [nextLabel, nextSubject, nextFrame, nextVideo, nextStatus, id],
    );
    const updated = await query<SpeciesRow>(pool, `${speciesSelect} WHERE s.id = ? LIMIT 1`, [id]);
    res.json({ species: serializeSpecies(updated[0]) });
  }),
);

/* -------------------------------------------------------------------------- */
/* Actions                                                                     */
/* -------------------------------------------------------------------------- */

const actionSlugSchema = z
  .string({ required_error: '请填写动作 ID' })
  .trim()
  .min(3, '动作 ID 至少 3 位')
  .max(48, '动作 ID 最多 48 位')
  .regex(/^[a-z][a-z0-9_]+$/, '动作 ID 需以小写字母开头，仅可包含小写字母、数字与下划线')
  .refine((value) => isValidActionSlug(value), '动作 ID 格式不符合 .pet 规范');

const actionFields = {
  species: z
    .string({ required_error: '请选择适用物种', invalid_type_error: '请选择适用物种' })
    .trim()
    .min(1, '请选择适用物种')
    .max(32, '适用物种不正确'),
  fixtureSpecies: z
    .enum(['cat', 'dog'], { errorMap: () => ({ message: '素材来源仅支持猫 / 狗' }) })
    .optional(),
  actionId: actionSlugSchema,
  name: z
    .string({ required_error: '请填写动作名称' })
    .trim()
    .min(1, '请填写动作名称')
    .max(16, '动作名称最多 16 个字'),
  description: z.string().trim().max(120, '动作简介最多 120 字').optional().default(''),
  promptZh: chinesePromptSchema('中文动作提示词'),
  triggerKey: z.string().trim().refine(isTriggerKey, '请选择合法的默认绑定事件'),
  fixtureKey: z.enum(['nest', 'roll', 'meal'], { errorMap: () => ({ message: '素材预设不合法' }) }).optional(),
  frameCredits: z.coerce
    .number({ invalid_type_error: '首帧积分需为数字' })
    .int('首帧积分需为整数')
    .min(0, '积分不能为负')
    .max(1000, '单个动作积分不能超过 1000'),
  videoCredits: z.coerce
    .number({ invalid_type_error: '视频积分需为数字' })
    .int('视频积分需为整数')
    .min(0, '积分不能为负')
    .max(1000, '单个动作积分不能超过 1000'),
  status: z.enum(['draft', 'published']).optional().default('draft'),
};

const createActionSchema = z.object(actionFields);
const updateActionSchema = z.object({
  species: actionFields.species.optional(),
  fixtureSpecies: actionFields.fixtureSpecies,
  actionId: actionSlugSchema.optional(),
  name: actionFields.name.optional(),
  description: z.string().trim().max(120, '动作简介最多 120 字').optional(),
  promptZh: actionFields.promptZh.optional(),
  triggerKey: actionFields.triggerKey.optional(),
  fixtureKey: actionFields.fixtureKey.optional(),
  frameCredits: actionFields.frameCredits.optional(),
  videoCredits: actionFields.videoCredits.optional(),
  status: actionFields.status.optional(),
  sortOrder: z.coerce.number().int().min(0).max(9999).optional(),
});

const actionSelect = `
  SELECT a.*,
    (SELECT COUNT(*) FROM frames f WHERE f.action_id = a.id) AS frame_count,
    (SELECT COUNT(*) FROM videos v WHERE v.action_id = a.id) AS video_count
  FROM actions a
`;

function fixtureOptions() {
  return (['cat', 'dog'] as const).map((species) => ({
    species,
    options: FIXTURE_KEYS.map((key) => {
      const def = getFixture(species, key)!;
      return {
        key,
        label: FIXTURE_LABELS[key].label,
        hint: FIXTURE_LABELS[key].hint,
        durationMs: def.durationMs,
        ...fixtureDemoUrls(species, key),
      };
    }),
  }));
}

adminRouter.get(
  '/actions',
  ah(async (_req, res) => {
    const rows = await query<ActionRow>(
      pool,
      `${actionSelect}
       LEFT JOIN species s ON s.species_key = a.species
       ORDER BY COALESCE(s.sort_order, 9999) ASC, a.sort_order ASC, a.id ASC`,
    );
    const labels = await getSpeciesLabelMap();
    const speciesRows = await query<SpeciesRow>(pool, 'SELECT * FROM species ORDER BY sort_order ASC, id ASC');
    const speciesOptions = speciesRows.map((row) => ({
      value: row.species_key,
      label: row.label,
      status: row.status,
    }));
    for (const action of rows) {
      if (!speciesOptions.some((item) => item.value === action.species)) {
        speciesOptions.push({
          value: action.species,
          label: fallbackSpeciesLabel(action.species),
          status: 'disabled',
        });
      }
    }
    const settings = await getSettings();
    const creditDefaults = creditsConfig(settings);
    res.json({
      actions: rows.map((row) => serializeAdminAction(row, labels)),
      triggerOptions: TRIGGER_OPTIONS,
      fixtureOptions: fixtureOptions(),
      fixtureKeys: FIXTURE_KEYS,
      speciesOptions,
      defaultCredits: {
        frame: creditDefaults.defaultFrameCredits,
        video: creditDefaults.defaultVideoCredits,
      },
    });
  }),
);

adminRouter.post(
  '/actions',
  ah(async (req, res) => {
    const data = parseWith(createActionSchema, req.body);
    const speciesInfo = await findSpeciesByKey(data.species);
    if (!speciesInfo || speciesInfo.status !== 'active') {
      throw new ApiError(400, 'SPECIES_INVALID', '适用物种不存在或已停用');
    }
    const fixtureSpecies = data.fixtureSpecies ?? (data.species === 'dog' ? 'dog' : 'cat');
    const fixtureKey = data.fixtureKey ?? 'nest';
    const id = await withTransaction(async (conn) => {
      const dup = await query<Row & { id: number }>(
        conn,
        'SELECT id FROM actions WHERE species = ? AND action_id = ? LIMIT 1',
        [data.species, data.actionId],
      );
      if (dup[0]) {
        throw new ApiError(409, 'ACTION_ID_TAKEN', `「${speciesInfo.label}」下已存在动作 ID「${data.actionId}」`);
      }
      const [maxRow] = await query<Row & { max_sort: number | null }>(
        conn,
        'SELECT MAX(sort_order) AS max_sort FROM actions WHERE species = ?',
        [data.species],
      );
      const sortOrder = Number(maxRow?.max_sort ?? 0) + 1;
      const inserted = await execute(
        conn,
        `INSERT INTO actions
          (species, fixture_species, action_id, name, description, prompt_zh,
           trigger_key, fixture_key, frame_credits, video_credits, status, sort_order)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          data.species,
          fixtureSpecies,
          data.actionId,
          data.name,
          data.description,
          data.promptZh,
          data.triggerKey,
          fixtureKey,
          data.frameCredits,
          data.videoCredits,
          data.status,
          sortOrder,
        ],
      );
      return Number(inserted.insertId);
    });
    const rows = await query<ActionRow>(pool, `${actionSelect} WHERE a.id = ? LIMIT 1`, [id]);
    res.status(201).json({ action: serializeAdminAction(rows[0], await getSpeciesLabelMap()) });
  }),
);

adminRouter.patch(
  '/actions/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '动作');
    const data = parseWith(updateActionSchema, req.body);
    const existing = await query<ActionRow>(pool, 'SELECT * FROM actions WHERE id = ? LIMIT 1', [id]);
    const current = existing[0];
    if (!current) throw new ApiError(404, 'ACTION_NOT_FOUND', '动作不存在');

    const nextSpecies = data.species ?? current.species;
    const labels = await getSpeciesLabelMap();
    const nextLabel = labels[nextSpecies] ?? fallbackSpeciesLabel(nextSpecies);
    if (nextSpecies !== current.species) {
      const nextSpeciesInfo = await findSpeciesByKey(nextSpecies);
      if (!nextSpeciesInfo || nextSpeciesInfo.status !== 'active') {
        throw new ApiError(400, 'SPECIES_INVALID', '适用物种不存在或已停用');
      }
      if (Number(current.frame_count ?? 0) > 0) {
        throw new ApiError(409, 'ACTION_SPECIES_LOCKED', '这个动作已经生成过作品，不能再修改适用物种');
      }
      const used = await query<Row & { total: number }>(
        pool,
        'SELECT COUNT(*) AS total FROM frames WHERE action_id = ?',
        [id],
      );
      if (Number(used[0]?.total ?? 0) > 0) {
        throw new ApiError(409, 'ACTION_SPECIES_LOCKED', '这个动作已经生成过作品，不能再修改适用物种');
      }
    }
    const nextSlug = data.actionId ?? current.action_id;
    if (nextSpecies !== current.species || nextSlug !== current.action_id) {
      const dup = await query<Row & { id: number }>(
        pool,
        'SELECT id FROM actions WHERE species = ? AND action_id = ? AND id <> ? LIMIT 1',
        [nextSpecies, nextSlug, id],
      );
      if (dup[0]) {
        throw new ApiError(409, 'ACTION_ID_TAKEN', `「${nextLabel}」下已存在动作 ID「${nextSlug}」`);
      }
    }

    const columns: string[] = [];
    const params: unknown[] = [];
    const setColumn = (col: string, value: unknown) => {
      columns.push(`${col} = ?`);
      params.push(value);
    };
    if (data.species !== undefined) setColumn('species', data.species);
    if (data.fixtureSpecies !== undefined) setColumn('fixture_species', data.fixtureSpecies);
    if (data.actionId !== undefined) setColumn('action_id', data.actionId);
    if (data.name !== undefined) setColumn('name', data.name);
    if (data.description !== undefined) setColumn('description', data.description);
    if (data.promptZh !== undefined) setColumn('prompt_zh', data.promptZh);
    if (data.triggerKey !== undefined) setColumn('trigger_key', data.triggerKey);
    if (data.fixtureKey !== undefined) setColumn('fixture_key', data.fixtureKey);
    if (data.frameCredits !== undefined) setColumn('frame_credits', data.frameCredits);
    if (data.videoCredits !== undefined) setColumn('video_credits', data.videoCredits);
    if (data.status !== undefined) setColumn('status', data.status);
    if (data.sortOrder !== undefined) setColumn('sort_order', data.sortOrder);

    if (columns.length > 0) {
      try {
        await execute(pool, `UPDATE actions SET ${columns.join(', ')} WHERE id = ?`, [...params, id]);
      } catch (error) {
        if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
          throw new ApiError(409, 'ACTION_ID_TAKEN', '同一物种下已存在相同的动作 ID');
        }
        throw error;
      }
    }

    const rows = await query<ActionRow>(pool, `${actionSelect} WHERE a.id = ? LIMIT 1`, [id]);
    res.json({ action: serializeAdminAction(rows[0], labels) });
  }),
);

/* ------------------------------- 测试生成 ---------------------------------- */

const testActionSchema = z.object({
  species: z
    .string({ required_error: '请选择适用物种', invalid_type_error: '请选择适用物种' })
    .trim()
    .min(1, '请选择适用物种')
    .max(32, '适用物种不正确'),
  name: z.string().trim().max(40).optional().default('测试动作'),
  actionId: z.string().trim().max(64).optional().default(''),
  triggerKey: z.string().trim().refine(isTriggerKey, '触发事件不合法').optional().default('idle'),
  promptZh: z
    .string({ invalid_type_error: '提示词格式不正确' })
    .trim()
    .max(MAX_PROMPT_LENGTH, `动作中文提示词最多 ${MAX_PROMPT_LENGTH} 字`)
    .refine((value) => value === '' || isChineseOnlyPrompt(value), '提示词仅支持中文，不能包含英文字母')
    .optional()
    .default(''),
});

interface TestJobRow extends Row {
  id: string;
  admin_id: number;
  species: string;
  action_name: string;
  action_slug: string;
  prompt_snapshot: string | Record<string, unknown>;
  status: 'processing' | 'ready' | 'failed';
  progress: number;
  provider_task_id: string | null;
  frame_file: string;
  source_file: string;
  video_file: string;
  cut_file: string;
  duration_ms: number | null;
  error_message: string | null;
  created_at: Date;
  ready_at: Date | null;
}

function parsePromptSnapshot(value: string | Record<string, unknown>): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function serializeTestJob(row: TestJobRow) {
  const frameReady = Boolean(row.frame_file);
  const videoReady = Boolean(row.video_file);
  let videoStatus: 'idle' | 'processing' | 'ready' | 'failed' = 'idle';
  if (videoReady) videoStatus = 'ready';
  else if (row.status === 'processing' && frameReady) videoStatus = 'processing';
  else if (row.status === 'failed' && frameReady) videoStatus = 'failed';
  return {
    id: row.id,
    status: row.status,
    progress: Number(row.progress ?? 0),
    species: row.species,
    name: row.action_name,
    actionId: row.action_slug,
    frameReady,
    frameUrl: frameReady ? `/api/ops-7k3m/test-jobs/${row.id}/frame` : null,
    videoStatus,
    videoUrl: videoReady ? `/api/ops-7k3m/test-jobs/${row.id}/video` : null,
    durationMs: row.duration_ms != null ? Number(row.duration_ms) : null,
    promptSnapshot: parsePromptSnapshot(row.prompt_snapshot),
    errorMessage: row.status === 'failed' ? row.error_message ?? '生成失败' : null,
    failureStage: row.status === 'failed' ? (frameReady ? 'video' : 'frame') : null,
    createdAt: row.created_at.toISOString(),
    readyAt: row.ready_at ? row.ready_at.toISOString() : null,
  };
}

adminRouter.post(
  '/actions/test',
  uploadSingleImage,
  ah(async (req, res) => {
    if (!req.file?.buffer) {
      throw new ApiError(400, 'IMAGE_REQUIRED', '请先上传一张宠物参考照片，再生成首帧');
    }
    const data = parseWith(testActionSchema, req.body ?? {});
    const speciesInfo = await findSpeciesByKey(data.species);
    if (!speciesInfo) throw new ApiError(400, 'SPECIES_INVALID', '适用物种不存在');
    const settings = await getSettings();
    const bailian = getBailianConfig(settings);
    if (!bailian.apiKey || !bailian.baseUrl) {
      throw new ApiError(400, 'BAILIAN_NOT_CONFIGURED', '请先在「百炼与公共提示词」页面配置 API Key 后再发起测试');
    }
    let processed: { data: Buffer };
    try {
      processed = await processReferenceImage(req.file.buffer);
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(400, 'IMAGE_INVALID', '照片解析失败，请上传 JPG、PNG 或 WebP 格式的有效图片');
    }

    const speciesPrompts = speciesInfo.prompts;
    const prompts = buildGenerationPrompts(data.promptZh, speciesPrompts, settings);
    const common = prompts.common;
    const snapshot = {
      species: data.species,
      speciesLabel: speciesInfo.label,
      name: data.name,
      actionId: data.actionId,
      triggerKey: data.triggerKey,
      promptZh: data.promptZh,
      speciesSubject: speciesPrompts.subject,
      speciesFrame: speciesPrompts.frame,
      speciesVideo: speciesPrompts.video,
      commonVideo: common.video,
      commonNegative: common.negative,
      composedPromptZh: prompts.composedPromptZh,
      framePrompt: prompts.framePrompt,
      videoPrompt: prompts.videoPrompt,
      negativePrompt: prompts.negativePrompt,
      bailian: {
        imageModel: bailian.imageModel,
        videoModel: bailian.videoModel,
        resolution: bailian.resolution,
        durationSeconds: bailian.durationSeconds,
        audio: bailian.audio,
        promptExtend: bailian.promptExtend,
        watermark: bailian.watermark,
      },
    };
    const id = crypto.randomUUID();
    await execute(
      pool,
      `INSERT INTO action_test_jobs (id, admin_id, species, fixture_species, fixture_key, action_name, action_slug, prompt_snapshot, status, progress)
       VALUES (?, ?, ?, ?, 'nest', ?, ?, ?, 'processing', 0)`,
      [
        id,
        req.admin!.id,
        data.species,
        data.species === 'dog' ? 'dog' : 'cat',
        data.name,
        data.actionId,
        JSON.stringify(snapshot),
      ],
    );

    // 与 C 端一致：先同步生成首帧并返回预览，等待管理员确认后再生成动作视频
    try {
      await generateTestFrame(id, processed.data, 'image/jpeg');
    } catch {
      // generateTestFrame 已把错误写入 action_test_jobs.error_message；返回失败状态给前端展示
    }
    const rows = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    res.status(201).json({ job: serializeTestJob(rows[0]) });
  }),
);

adminRouter.get(
  '/test-jobs/:id/frame',
  ah(async (req, res) => {
    const id = String(req.params.id);
    const rows = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    const row = rows[0];
    if (!row || !row.frame_file) throw new ApiError(404, 'TEST_FRAME_NOT_FOUND', '测试首帧不存在');
    await sendStoredMedia(res, row.frame_file, {
      contentType: 'image/png',
      cacheControl: 'private, no-store, max-age=0',
      expires: 600,
    });
  }),
);

adminRouter.get(
  '/test-jobs/:id/video',
  ah(async (req, res) => {
    const id = String(req.params.id);
    const rows = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    const row = rows[0];
    if (!row || !row.video_file || row.status !== 'ready') {
      throw new ApiError(404, 'TEST_VIDEO_NOT_FOUND', '测试视频不存在');
    }
    await sendStoredMedia(res, row.video_file, {
      contentType: 'video/webm',
      disposition: 'inline',
      cacheControl: 'private, no-store, max-age=0',
      expires: 600,
      acceptRangesNone: true,
    });
  }),
);

const testVideoSchema = z.object({});

adminRouter.post(
  '/test-jobs/:id/video',
  ah(async (req, res) => {
    parseWith(testVideoSchema, req.body ?? {});
    const id = String(req.params.id);
    const rows = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, 'TEST_JOB_NOT_FOUND', '测试任务不存在或已过期');
    if (!row.frame_file || !row.source_file) {
      throw new ApiError(409, 'TEST_FRAME_REQUIRED', '请先上传参考照片并生成首帧，再生成动作视频');
    }
    if (row.status === 'processing') {
      throw new ApiError(409, 'TEST_VIDEO_RUNNING', '动作视频正在生成中，请稍候');
    }
    if (row.video_file) {
      throw new ApiError(409, 'TEST_VIDEO_EXISTS', '当前首帧已经生成过测试视频，如需重新测试请重新上传照片并生成首帧');
    }
    const settings = await getSettings();
    const bailian = getBailianConfig(settings);
    if (!bailian.apiKey || !bailian.baseUrl) {
      throw new ApiError(400, 'BAILIAN_NOT_CONFIGURED', '请先在「百炼与公共提示词」页面配置 API Key 后再生成视频');
    }
    await execute(
      pool,
      `UPDATE action_test_jobs
       SET status = 'processing', progress = 0, provider_task_id = NULL,
           video_file = '', cut_file = '', duration_ms = NULL, error_message = NULL, ready_at = NULL
       WHERE id = ?`,
      [id],
    );
    launchTestVideoJob(id);
    const updated = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    res.status(202).json({ job: serializeTestJob(updated[0]) });
  }),
);

adminRouter.get(
  '/test-jobs/:id',
  ah(async (req, res) => {
    const id = String(req.params.id);
    const rows = await query<TestJobRow>(
      pool,
      'SELECT * FROM action_test_jobs WHERE id = ? AND admin_id = ? LIMIT 1',
      [id, req.admin!.id],
    );
    const row = rows[0];
    if (!row) throw new ApiError(404, 'TEST_JOB_NOT_FOUND', '测试任务不存在或已过期');
    res.json({ job: serializeTestJob(row) });
  }),
);

/* -------------------------------------------------------------------------- */
/* Users                                                                       */
/* -------------------------------------------------------------------------- */

const usersQuerySchema = z.object({
  q: z.string().trim().max(64).optional().default(''),
  status: z.enum(['active', 'banned', '']).optional().default(''),
  page: z.coerce.number().int().min(1).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(50).optional().default(10),
});

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

adminRouter.get(
  '/users',
  ah(async (req, res) => {
    const q = parseWith(usersQuerySchema, {
      q: typeof req.query.q === 'string' ? req.query.q : '',
      status: typeof req.query.status === 'string' ? req.query.status : '',
      page: req.query.page ?? 1,
      pageSize: req.query.pageSize ?? 10,
    });
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.q) {
      where.push('(u.username LIKE ? OR CAST(u.id AS CHAR) = ?)');
      params.push(`%${escapeLike(q.q)}%`, q.q);
    }
    if (q.status === 'active' || q.status === 'banned') {
      where.push('u.status = ?');
      params.push(q.status);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const offset = (q.page - 1) * q.pageSize;

    const [countRow] = await query<Row & { total: number }>(
      pool,
      `SELECT COUNT(*) AS total FROM users u ${whereSql}`,
      params,
    );
    const rows = await query<
      Row & {
        id: number;
        username: string;
        credits: number;
        status: 'active' | 'banned';
        created_at: Date;
        last_login_at: Date | null;
        invite_code_used: string | null;
        invited_by: string | null;
        pet_count: number;
        frame_count: number;
        video_count: number;
      }
    >(
      pool,
      `SELECT u.id, u.username, u.credits, u.status, u.created_at, u.last_login_at, u.invite_code_used,
              inviter.username AS invited_by,
              (SELECT COUNT(*) FROM pets p WHERE p.user_id = u.id) AS pet_count,
              (SELECT COUNT(*) FROM frames f WHERE f.user_id = u.id AND f.status = 'ready') AS frame_count,
              (SELECT COUNT(*) FROM videos v WHERE v.user_id = u.id AND v.status = 'ready') AS video_count
       FROM users u
       LEFT JOIN users inviter ON inviter.id = u.invited_by_user_id
       ${whereSql}
       ORDER BY u.id DESC
       LIMIT ? OFFSET ?`,
      [...params, q.pageSize, offset],
    );

    res.json({
      items: rows.map((row) => ({
        id: Number(row.id),
        username: row.username,
        credits: Number(row.credits),
        status: row.status,
        createdAt: row.created_at.toISOString(),
        lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
        inviteCodeUsed: row.invite_code_used,
        invitedBy: row.invited_by,
        petCount: Number(row.pet_count),
        frameCount: Number(row.frame_count),
        videoCount: Number(row.video_count),
      })),
      total: Number(countRow?.total ?? 0),
      page: q.page,
      pageSize: q.pageSize,
    });
  }),
);

adminRouter.get(
  '/users/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '用户');
    const rows = await query<
      UserRow & { invited_by: string | null; pet_count: number; frame_count: number; video_count: number }
    >(
      pool,
      `SELECT u.*, inviter.username AS invited_by,
              (SELECT COUNT(*) FROM pets p WHERE p.user_id = u.id) AS pet_count,
              (SELECT COUNT(*) FROM frames f WHERE f.user_id = u.id AND f.status = 'ready') AS frame_count,
              (SELECT COUNT(*) FROM videos v WHERE v.user_id = u.id AND v.status = 'ready') AS video_count
       FROM users u LEFT JOIN users inviter ON inviter.id = u.invited_by_user_id
       WHERE u.id = ? LIMIT 1`,
      [id],
    );
    const user = rows[0];
    if (!user) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在');

    const ledger = await query<
      Row & { id: number; delta: number; balance_after: number; type: string; reason: string; created_at: Date }
    >(
      pool,
      `SELECT id, delta, balance_after, type, reason, created_at
       FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 60`,
      [id],
    );
    const pets = await query<Row & { id: number; name: string; species: string; ref_image: string; created_at: Date }>(
      pool,
      'SELECT id, name, species, ref_image, created_at FROM pets WHERE user_id = ? ORDER BY id ASC',
      [id],
    );
    const inviteCodes = await query<
      Row & { id: number; code: string; created_at: Date; used_at: Date | null; used_by: string | null }
    >(
      pool,
      `SELECT ic.id, ic.code, ic.created_at, ic.used_at, u.username AS used_by
       FROM invite_codes ic LEFT JOIN users u ON u.id = ic.used_by_user_id
       WHERE ic.owner_user_id = ? ORDER BY ic.id DESC`,
      [id],
    );

    const speciesLabels = await getSpeciesLabelMap();
    res.json({
      user: {
        id: Number(user.id),
        username: user.username,
        credits: Number(user.credits),
        status: user.status,
        createdAt: user.created_at.toISOString(),
        lastLoginAt: user.last_login_at ? user.last_login_at.toISOString() : null,
        inviteCodeUsed: user.invite_code_used,
        invitedBy: user.invited_by,
        petCount: Number(user.pet_count),
        frameCount: Number(user.frame_count),
        videoCount: Number(user.video_count),
      },
      ledger: ledger.map((row) => ({
        id: Number(row.id),
        delta: Number(row.delta),
        balanceAfter: Number(row.balance_after),
        type: row.type,
        reason: row.reason,
        createdAt: row.created_at.toISOString(),
      })),
      pets: pets.map((pet) => ({
        id: Number(pet.id),
        name: pet.name,
        species: pet.species,
        speciesLabel: speciesLabels[pet.species] ?? fallbackSpeciesLabel(pet.species),
        refImageUrl: storedMediaUrl(pet.ref_image),
        createdAt: pet.created_at.toISOString(),
      })),
      inviteCodes: inviteCodes.map((row) => ({
        id: Number(row.id),
        code: row.code,
        createdAt: row.created_at.toISOString(),
        usedAt: row.used_at ? row.used_at.toISOString() : null,
        usedBy: row.used_by,
      })),
    });
  }),
);

const adjustCreditsSchema = z.object({
  delta: z.coerce
    .number({ invalid_type_error: '请输入积分变动值' })
    .int('积分变动必须为整数')
    .refine((value) => value !== 0, '积分变动不能为 0')
    .refine((value) => Math.abs(value) <= 100000, '单次调整不能超过 100000 积分'),
  reason: z
    .string({ required_error: '请填写调整原因' })
    .trim()
    .min(2, '请填写调整原因（至少 2 个字）')
    .max(120, '调整原因最多 120 字'),
});

adminRouter.post(
  '/users/:id/credits',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '用户');
    const data = parseWith(adjustCreditsSchema, req.body);
    const adminId = req.admin!.id;

    const result = await withTransaction(async (conn) => {
      const users = await query<Row & { id: number }>(conn, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [id]);
      if (!users[0]) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在');
      const balance = await lockUserCredits(conn, id);
      if (data.delta < 0 && balance + data.delta < 0) {
        throw new ApiError(409, 'INSUFFICIENT_BALANCE', `该用户当前仅有 ${balance} 积分，扣减后余额不能为负`);
      }
      const newBalance = await applyCreditDelta(conn, id, data.delta, {
        type: 'admin_adjust',
        reason: data.reason,
        adminId,
      });
      const ledgerRows = await query<
        Row & { id: number; delta: number; balance_after: number; type: string; reason: string; created_at: Date }
      >(conn, 'SELECT id, delta, balance_after, type, reason, created_at FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 1', [id]);
      const entry = ledgerRows[0];
      return {
        credits: newBalance,
        entry: {
          id: Number(entry.id),
          delta: Number(entry.delta),
          balanceAfter: Number(entry.balance_after),
          type: entry.type,
          reason: entry.reason,
          createdAt: entry.created_at.toISOString(),
        },
      };
    });

    res.json({
      user: { id, credits: result.credits },
      entry: result.entry,
    });
  }),
);

const userStatusSchema = z.object({
  status: z.enum(['active', 'banned'], { errorMap: () => ({ message: '状态不合法' }) }),
});

adminRouter.patch(
  '/users/:id/status',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '用户');
    const data = parseWith(userStatusSchema, req.body);
    const rows = await query<Row & { id: number }>(pool, 'SELECT id FROM users WHERE id = ? LIMIT 1', [id]);
    if (!rows[0]) throw new ApiError(404, 'USER_NOT_FOUND', '用户不存在');
    await execute(pool, 'UPDATE users SET status = ? WHERE id = ?', [data.status, id]);
    if (data.status === 'banned') {
      await execute(pool, "DELETE FROM sessions WHERE principal = 'user' AND principal_id = ?", [id]);
    }
    res.json({ id, status: data.status });
  }),
);

/* -------------------------------------------------------------------------- */
/* Invites                                                                     */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  '/invites',
  ah(async (_req, res) => {
    const rows = await query<
      Row & {
        id: number;
        code: string;
        created_by: 'user' | 'admin';
        created_at: Date;
        used_at: Date | null;
        owner_user_id: number | null;
        owner: string | null;
        used_by: string | null;
      }
    >(
      pool,
      `SELECT ic.id, ic.code, ic.created_by, ic.created_at, ic.used_at, ic.owner_user_id,
              owner.username AS owner, used.username AS used_by
       FROM invite_codes ic
       LEFT JOIN users owner ON owner.id = ic.owner_user_id
       LEFT JOIN users used ON used.id = ic.used_by_user_id
       ORDER BY ic.id DESC`,
    );
    const items = rows.map((row) => ({
      id: Number(row.id),
      code: row.code,
      createdBy: row.created_by,
      createdAt: row.created_at.toISOString(),
      usedAt: row.used_at ? row.used_at.toISOString() : null,
      ownerUserId: row.owner_user_id != null ? Number(row.owner_user_id) : null,
      owner: row.owner,
      usedBy: row.used_by,
      status: row.used_at ? 'used' : 'unused',
    }));
    const settings = await getSettings();
    res.json({
      items,
      summary: {
        total: items.length,
        used: items.filter((item) => item.status === 'used').length,
        unused: items.filter((item) => item.status === 'unused').length,
        unusedSystem: items.filter((item) => item.status === 'unused' && item.createdBy === 'admin').length,
        quotaPerUser: settingsNumber(settings, 'invite_quota', 3),
        rewardPerInvite: settingsNumber(settings, 'invite_reward_credits', 6),
      },
    });
  }),
);

const createInvitesSchema = z.object({
  count: z.coerce
    .number({ invalid_type_error: '请输入生成数量' })
    .int('生成数量需为整数')
    .min(1, '至少生成 1 个')
    .max(20, '单次最多生成 20 个'),
});

adminRouter.post(
  '/invites',
  ah(async (req, res) => {
    const data = parseWith(createInvitesSchema, req.body ?? { count: 1 });
    const codes: { id: number; code: string; createdAt: string }[] = [];
    for (let i = 0; i < data.count; i += 1) {
      let inserted = false;
      for (let attempt = 0; attempt < 6 && !inserted; attempt += 1) {
        const candidate = generateInviteCode();
        try {
          const result = await execute(
            pool,
            "INSERT INTO invite_codes (code, owner_user_id, created_by) VALUES (?, NULL, 'admin')",
            [candidate],
          );
          const rows = await query<Row & { created_at: Date }>(
            pool,
            'SELECT created_at FROM invite_codes WHERE id = ? LIMIT 1',
            [result.insertId],
          );
          codes.push({
            id: Number(result.insertId),
            code: candidate,
            createdAt: rows[0].created_at.toISOString(),
          });
          inserted = true;
        } catch (error) {
          if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
        }
      }
      if (!inserted) throw new ApiError(500, 'CODE_GENERATION_FAILED', '邀请码生成失败，请重试');
    }
    res.status(201).json({ codes });
  }),
);

/* -------------------------------------------------------------------------- */
/* Redeem codes                                                                */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  '/redeem-codes',
  ah(async (_req, res) => {
    const rows = await query<
      Row & {
        id: number;
        code: string;
        credits: number;
        batch: string;
        status: 'draft' | 'published';
        created_at: Date;
        published_at: Date | null;
        used_at: Date | null;
        used_by_user_id: number | null;
        used_by: string | null;
        created_by: string | null;
      }
    >(
      pool,
      `SELECT rc.id, rc.code, rc.credits, rc.batch, rc.status, rc.created_at, rc.published_at,
              rc.used_at, rc.used_by_user_id, u.username AS used_by, a.username AS created_by
       FROM redeem_codes rc
       LEFT JOIN users u ON u.id = rc.used_by_user_id
       LEFT JOIN admins a ON a.id = rc.created_by_admin_id
       ORDER BY rc.id DESC`,
    );
    const items = rows.map((row) => {
      const used = row.used_by_user_id != null;
      const state: 'used' | 'available' | 'draft' = used
        ? 'used'
        : row.status === 'published'
          ? 'available'
          : 'draft';
      return {
        id: Number(row.id),
        code: row.code,
        credits: Number(row.credits),
        batch: row.batch ?? '',
        status: row.status,
        state,
        used,
        usedBy: row.used_by,
        usedByUserId: row.used_by_user_id != null ? Number(row.used_by_user_id) : null,
        usedAt: row.used_at ? row.used_at.toISOString() : null,
        publishedAt: row.published_at ? row.published_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        createdBy: row.created_by,
      };
    });
    res.json({
      items,
      summary: {
        total: items.length,
        available: items.filter((item) => item.state === 'available').length,
        used: items.filter((item) => item.state === 'used').length,
        draft: items.filter((item) => item.state === 'draft').length,
      },
    });
  }),
);

const createRedeemCodesSchema = z.object({
  credits: z
    .number({ required_error: '请输入积分额度', invalid_type_error: '积分额度需为整数' })
    .int('积分额度需为整数')
    .min(1, '积分额度至少为 1')
    .max(REDEEM_CREDITS_MAX, `单个兑换码积分不能超过 ${REDEEM_CREDITS_MAX}`),
  count: z
    .number({ required_error: '请输入生成数量', invalid_type_error: '生成数量需为整数' })
    .int('生成数量需为整数')
    .min(1, '至少生成 1 个')
    .max(REDEEM_BATCH_LIMIT, `单次最多生成 ${REDEEM_BATCH_LIMIT} 个`),
  batch: z
    .string({ invalid_type_error: '批次备注格式不正确' })
    .trim()
    .max(REDEEM_BATCH_MAX_LENGTH, `批次备注最多 ${REDEEM_BATCH_MAX_LENGTH} 个字`)
    .optional()
    .default(''),
  publish: z.boolean({ invalid_type_error: '发布选项格式不正确' }).optional().default(false),
});

adminRouter.post(
  '/redeem-codes',
  ah(async (req, res) => {
    const data = parseWith(createRedeemCodesSchema, req.body ?? {});
    const adminId = req.admin!.id;
    const codes = await withTransaction(async (conn) => {
      const created: {
        id: number;
        code: string;
        credits: number;
        batch: string;
        status: 'draft' | 'published';
        publishedAt: string | null;
        createdAt: string;
      }[] = [];

      for (let i = 0; i < data.count; i += 1) {
        let inserted = false;
        for (let attempt = 0; attempt < 6 && !inserted; attempt += 1) {
          const candidate = generateRedeemCode();
          try {
            const result = await execute(
              conn,
              `INSERT INTO redeem_codes (code, credits, batch, status, created_by_admin_id, published_at)
               VALUES (?, ?, ?, ?, ?, ${data.publish ? 'NOW(3)' : 'NULL'})`,
              [candidate, data.credits, data.batch, data.publish ? 'published' : 'draft', adminId],
            );
            const rows = await query<Row & { created_at: Date; published_at: Date | null }>(
              conn,
              'SELECT created_at, published_at FROM redeem_codes WHERE id = ? LIMIT 1',
              [result.insertId],
            );
            created.push({
              id: Number(result.insertId),
              code: candidate,
              credits: data.credits,
              batch: data.batch,
              status: data.publish ? 'published' : 'draft',
              publishedAt: rows[0]?.published_at ? rows[0].published_at.toISOString() : null,
              createdAt: rows[0]?.created_at.toISOString() ?? new Date().toISOString(),
            });
            inserted = true;
          } catch (error) {
            if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
          }
        }
        if (!inserted) throw new ApiError(500, 'CODE_GENERATION_FAILED', '兑换码生成失败，请重试');
      }
      return created;
    });
    res.status(201).json({ codes });
  }),
);

const publishRedeemSchema = z.object({
  published: z.boolean({ required_error: '缺少发布状态', invalid_type_error: '发布状态不正确' }),
});

adminRouter.patch(
  '/redeem-codes/:id/publish',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '兑换码');
    const data = parseWith(publishRedeemSchema, req.body);
    const result = await withTransaction(async (conn) => {
      const rows = await query<
        Row & { id: number; code: string; status: 'draft' | 'published'; used_by_user_id: number | null }
      >(conn, 'SELECT id, code, status, used_by_user_id FROM redeem_codes WHERE id = ? FOR UPDATE', [id]);
      const row = rows[0];
      if (!row) throw new ApiError(404, 'REDEEM_CODE_NOT_FOUND', '兑换码不存在');
      if (row.used_by_user_id != null) {
        throw new ApiError(409, 'REDEEM_CODE_USED', '兑换码已被兑换，不能再修改发布状态');
      }
      const nextStatus = data.published ? 'published' : 'draft';
      if (data.published) {
        await execute(conn, "UPDATE redeem_codes SET status = 'published', published_at = NOW(3) WHERE id = ?", [id]);
      } else {
        await execute(conn, "UPDATE redeem_codes SET status = 'draft', published_at = NULL WHERE id = ?", [id]);
      }
      const updated = await query<Row & { published_at: Date | null }>(
        conn,
        'SELECT published_at FROM redeem_codes WHERE id = ? LIMIT 1',
        [id],
      );
      return {
        id,
        code: row.code,
        status: nextStatus,
        publishedAt: updated[0]?.published_at ? updated[0].published_at.toISOString() : null,
      };
    });
    res.json(result);
  }),
);

adminRouter.post(
  '/redeem-codes/publish-all',
  ah(async (_req, res) => {
    const result = await execute(
      pool,
      "UPDATE redeem_codes SET status = 'published', published_at = NOW(3) WHERE status = 'draft' AND used_by_user_id IS NULL",
    );
    res.json({ published: Number(result.affectedRows ?? 0) });
  }),
);

/* -------------------------------------------------------------------------- */
/* App releases (Mac / Windows downloads)                                      */
/* -------------------------------------------------------------------------- */

adminRouter.get(
  '/releases',
  ah(async (_req, res) => {
    const rows = await query<ReleaseRow>(
      pool,
      `SELECT r.*, a.username AS created_by
       FROM app_releases r
       LEFT JOIN admins a ON a.id = r.created_by_admin_id
       ORDER BY FIELD(r.platform, 'mac', 'win'), (r.status = 'published') DESC, r.id DESC`,
    );
    const items = rows.map(serializeAdminRelease);
    res.json({
      items,
      summary: {
        total: items.length,
        published: items.filter((item) => item.status === 'published').length,
        draft: items.filter((item) => item.status === 'draft').length,
        current: {
          mac: items.find((item) => item.platform === 'mac' && item.status === 'published') ?? null,
          win: items.find((item) => item.platform === 'win' && item.status === 'published') ?? null,
        },
      },
    });
  }),
);

const releasePlatformSchema = z.enum(['mac', 'win'], {
  errorMap: () => ({ message: '请选择 Mac 或 Windows 平台' }),
});

const releaseVersionSchema = z
  .string({ required_error: '请输入版本号', invalid_type_error: '请输入版本号' })
  .trim()
  .min(1, '请输入版本号')
  .max(RELEASE_VERSION_MAX, `版本号最多 ${RELEASE_VERSION_MAX} 个字符`)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._+-]*$/, '版本号只能包含字母、数字、点、下划线、加号和连字符');

const releaseUrlInputSchema = z
  .string({ invalid_type_error: '下载链接格式不正确' })
  .trim()
  .max(RELEASE_URL_MAX, `下载链接最多 ${RELEASE_URL_MAX} 个字符`)
  .refine(
    (value) => value === '' || /^https?:\/\/[^\s]+$/i.test(value) || /^\/[^\s]+$/.test(value),
    '请输入 http(s) 开头的完整链接，或以 / 开头的站内路径',
  );

const releaseNotesSchema = z
  .string({ invalid_type_error: '更新说明格式不正确' })
  .trim()
  .max(RELEASE_NOTES_MAX, `更新说明最多 ${RELEASE_NOTES_MAX} 个字`)
  .optional()
  .default('');

const createReleaseSchema = z.object({
  platform: releasePlatformSchema,
  version: releaseVersionSchema,
  downloadUrl: releaseUrlInputSchema.optional().default(''),
  notes: releaseNotesSchema,
  publish: z.boolean({ invalid_type_error: '发布选项格式不正确' }).optional().default(false),
});

const updateReleaseSchema = z.object({
  version: releaseVersionSchema,
  downloadUrl: releaseUrlInputSchema.optional(),
  notes: releaseNotesSchema,
  clearFile: z.boolean({ invalid_type_error: '移除安装包选项格式不正确' }).optional().default(false),
});

const publishReleaseSchema = z.object({
  published: z.boolean({ required_error: '缺少发布状态', invalid_type_error: '发布状态不正确' }),
});

const RELEASE_DUPLICATE_MESSAGE = '该平台下已存在相同版本号，请修改版本号后再试';

function installerContentType(filename: string, mimetype: string): string {
  const ext = path.extname(filename).toLowerCase();
  const map: Record<string, string> = {
    '.dmg': 'application/x-apple-diskimage',
    '.pkg': 'application/octet-stream',
    '.msi': 'application/x-msi',
    '.exe': 'application/vnd.microsoft.portable-executable',
    '.zip': 'application/zip',
    '.appimage': 'application/octet-stream',
    '.deb': 'application/vnd.debian.binary-package',
  };
  if (map[ext]) return map[ext];
  return mimetype && mimetype !== 'application/octet-stream' ? mimetype : 'application/octet-stream';
}

adminRouter.post(
  '/releases',
  ah(async (req, res) => {
    const data = parseWith(createReleaseSchema, req.body ?? {});
    if (data.publish && !data.downloadUrl) {
      throw new ApiError(400, 'VALIDATION', '发布版本前请填写下载链接，或先保存草稿并上传安装包文件');
    }
    const adminId = req.admin!.id;
    try {
      const release = await withTransaction(async (conn) => {
        if (data.publish) {
          await execute(
            conn,
            "UPDATE app_releases SET status = 'draft', published_at = NULL WHERE platform = ? AND status = 'published'",
            [data.platform],
          );
        }
        const result = await execute(
          conn,
          `INSERT INTO app_releases (platform, version, download_url, notes, status, created_by_admin_id, published_at)
           VALUES (?, ?, ?, ?, ?, ?, ${data.publish ? 'NOW(3)' : 'NULL'})`,
          [
            data.platform,
            data.version,
            data.downloadUrl,
            data.notes,
            data.publish ? 'published' : 'draft',
            adminId,
          ],
        );
        const rows = await query<ReleaseRow>(
          conn,
          `SELECT r.*, a.username AS created_by
           FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
           WHERE r.id = ? LIMIT 1`,
          [result.insertId],
        );
        return serializeAdminRelease(rows[0]);
      });
      res.status(201).json({ release });
    } catch (error) {
      if ((error as { code?: string }).code === 'ER_DUP_ENTRY') {
        throw new ApiError(409, 'RELEASE_VERSION_TAKEN', RELEASE_DUPLICATE_MESSAGE);
      }
      throw error;
    }
  }),
);

adminRouter.post(
  '/releases/:id/file',
  uploadInstallerFile,
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    if (!req.file) throw new ApiError(400, 'FILE_REQUIRED', '请选择要上传的安装包文件');
    const tempPath = req.file.path;
    try {
      const rows = await query<ReleaseRow>(
        pool,
        `SELECT r.*, a.username AS created_by
         FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      const existing = rows[0];
      if (!existing) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');

      const originalName = decodeUploadedFilename(req.file.originalname).replace(/[\r\n]/g, ' ').trim().slice(0, 255) || 'installer';
      const ext = (path.extname(originalName) || path.extname(req.file.filename)).toLowerCase();
      const safeExt = /^\.[a-z0-9]+$/.test(ext) ? ext : '';
      const storedName = `${existing.platform}-${existing.version}-${crypto.randomUUID().slice(0, 8)}${safeExt}`.replace(
        /[^A-Za-z0-9._-]/g,
        '-',
      );
      const contentType = installerContentType(originalName, req.file.mimetype);
      const fileKey = await putStoredFileFromPath('installers', storedName, tempPath, contentType);
      const oldKey = existing.file_key;
      try {
        await execute(
          pool,
          'UPDATE app_releases SET file_key = ?, file_name = ?, file_size = ?, file_type = ? WHERE id = ?',
          [fileKey, originalName, req.file.size, contentType, id],
        );
      } catch (error) {
        await deleteStoredObject(fileKey).catch(() => undefined);
        throw error;
      }
      if (oldKey && oldKey !== fileKey) await deleteStoredObject(oldKey).catch(() => undefined);
      const updated = await query<ReleaseRow>(
        pool,
        `SELECT r.*, a.username AS created_by
         FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      res.json({ release: serializeAdminRelease(updated[0]) });
    } finally {
      cleanupTempPath(tempPath);
    }
  }),
);

adminRouter.delete(
  '/releases/:id/file',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    const result = await withTransaction(async (conn) => {
      const existing = await query<ReleaseRow>(conn, 'SELECT * FROM app_releases WHERE id = ? FOR UPDATE', [id]);
      const row = existing[0];
      if (!row) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');
      if (!row.download_url) {
        throw new ApiError(409, 'DOWNLOAD_SOURCE_REQUIRED', '请先填写下载链接，再移除已上传的安装包');
      }
      await execute(
        conn,
        "UPDATE app_releases SET file_key = '', file_name = '', file_size = 0, file_type = '' WHERE id = ?",
        [id],
      );
      const rows = await query<ReleaseRow>(
        conn,
        `SELECT r.*, a.username AS created_by
         FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      return { oldKey: row.file_key, release: serializeAdminRelease(rows[0]) };
    });
    if (result.oldKey) await deleteStoredObject(result.oldKey).catch(() => undefined);
    res.json({ release: result.release });
  }),
);

adminRouter.patch(
  '/releases/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    const data = parseWith(updateReleaseSchema, req.body ?? {});
    let removedKey = '';
    const release = await withTransaction(async (conn) => {
      const existing = await query<ReleaseRow>(conn, 'SELECT * FROM app_releases WHERE id = ? FOR UPDATE', [id]);
      const row = existing[0];
      if (!row) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');
      const duplicate = await query<Row & { id: number }>(
        conn,
        'SELECT id FROM app_releases WHERE platform = ? AND version = ? AND id <> ? LIMIT 1',
        [row.platform, data.version, id],
      );
      if (duplicate[0]) throw new ApiError(409, 'RELEASE_VERSION_TAKEN', RELEASE_DUPLICATE_MESSAGE);
      const nextUrl = data.downloadUrl !== undefined ? data.downloadUrl : row.download_url;
      const nextFileKey = data.clearFile ? '' : row.file_key;
      if (!nextUrl && !nextFileKey) {
        throw new ApiError(400, 'VALIDATION', '请填写下载链接或上传安装包文件');
      }
      if (data.clearFile) {
        removedKey = row.file_key;
        await execute(
          conn,
          "UPDATE app_releases SET version = ?, download_url = ?, file_key = '', file_name = '', file_size = 0, file_type = '', notes = ? WHERE id = ?",
          [data.version, nextUrl, data.notes, id],
        );
      } else {
        await execute(conn, 'UPDATE app_releases SET version = ?, download_url = ?, notes = ? WHERE id = ?', [
          data.version,
          nextUrl,
          data.notes,
          id,
        ]);
      }
      const rows = await query<ReleaseRow>(
        conn,
        `SELECT r.*, a.username AS created_by
         FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      return serializeAdminRelease(rows[0]);
    });
    if (removedKey) await deleteStoredObject(removedKey).catch(() => undefined);
    res.json({ release });
  }),
);

adminRouter.patch(
  '/releases/:id/publish',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    const data = parseWith(publishReleaseSchema, req.body ?? {});
    const release = await withTransaction(async (conn) => {
      const existing = await query<ReleaseRow>(conn, 'SELECT * FROM app_releases WHERE id = ? FOR UPDATE', [id]);
      const row = existing[0];
      if (!row) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');
      if (data.published && !row.file_key && !row.download_url) {
        throw new ApiError(409, 'DOWNLOAD_SOURCE_REQUIRED', '请先填写下载链接或上传安装包，再发布版本');
      }
      if (data.published) {
        await execute(
          conn,
          "UPDATE app_releases SET status = 'draft', published_at = NULL WHERE platform = ? AND status = 'published' AND id <> ?",
          [row.platform, id],
        );
        await execute(conn, "UPDATE app_releases SET status = 'published', published_at = NOW(3) WHERE id = ?", [id]);
      } else {
        await execute(conn, "UPDATE app_releases SET status = 'draft', published_at = NULL WHERE id = ?", [id]);
      }
      const rows = await query<ReleaseRow>(
        conn,
        `SELECT r.*, a.username AS created_by
         FROM app_releases r LEFT JOIN admins a ON a.id = r.created_by_admin_id
         WHERE r.id = ? LIMIT 1`,
        [id],
      );
      return serializeAdminRelease(rows[0]);
    });
    res.json({ release });
  }),
);

adminRouter.delete(
  '/releases/:id',
  ah(async (req, res) => {
    const id = parseId(req.params.id, '版本');
    const rows = await query<ReleaseRow>(pool, 'SELECT * FROM app_releases WHERE id = ? LIMIT 1', [id]);
    const row = rows[0];
    if (!row) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');
    const result = await execute(pool, 'DELETE FROM app_releases WHERE id = ?', [id]);
    if (!result.affectedRows) throw new ApiError(404, 'RELEASE_NOT_FOUND', '版本不存在');
    if (row.file_key) await deleteStoredObject(row.file_key).catch(() => undefined);
    res.json({ ok: true, id });
  }),
);

/* -------------------------------------------------------------------------- */
/* 网页一键更新（宿主机 animapet-updater 服务代理）                                */
/* -------------------------------------------------------------------------- */

const UPDATER_UNAVAILABLE_MESSAGE =
  '尚未安装或未启动更新服务：请在服务器进入项目目录执行 ./deploy/install-updater.sh';

function throwUpdaterError(error: unknown): never {
  if (error instanceof UpdaterUnavailableError) {
    throw new ApiError(503, 'UPDATER_UNAVAILABLE', UPDATER_UNAVAILABLE_MESSAGE);
  }
  if (error instanceof UpdaterHttpError) {
    // 更新服务自身的 401/403 表示令牌不一致，不能直接透传为 401，否则前端会误判管理员会话失效
    if (error.status === 401 || error.status === 403) {
      throw new ApiError(502, 'UPDATER_AUTH_FAILED', '更新服务鉴权失败：请重新执行 ./deploy/install-updater.sh 同步令牌');
    }
    const status = error.status >= 400 && error.status < 600 ? error.status : 502;
    throw new ApiError(status, error.code || 'UPDATER_ERROR', error.message, error.details);
  }
  throw error;
}

adminRouter.get(
  '/system/update',
  ah(async (_req, res) => {
    try {
      const status = await updaterRequest('GET', '/status');
      res.json(status);
    } catch (error) {
      if (error instanceof UpdaterUnavailableError) {
        res.json({
          installed: false,
          message: UPDATER_UNAVAILABLE_MESSAGE,
          setupCommand: './deploy/install-updater.sh',
        });
        return;
      }
      throwUpdaterError(error);
    }
  }),
);

adminRouter.post(
  '/system/update/check',
  ah(async (_req, res) => {
    try {
      const status = await updaterRequest('POST', '/check', {}, 120_000);
      res.json(status);
    } catch (error) {
      throwUpdaterError(error);
    }
  }),
);

const runUpdateSchema = z.object({
  backup: z.boolean().optional().default(true),
});

adminRouter.post(
  '/system/update/run',
  ah(async (req, res) => {
    const data = parseWith(runUpdateSchema, req.body ?? {});
    try {
      const result = await updaterRequest('POST', '/update', { backup: data.backup }, 20_000);
      res.status(202).json(result);
    } catch (error) {
      throwUpdaterError(error);
    }
  }),
);

/* -------------------------------------------------------------------------- */
/* 管理员改密（可选，用于部署时更新初始密码）                                       */
/* -------------------------------------------------------------------------- */

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, '请输入当前密码').max(72),
  newPassword: z.string().min(8, '新密码至少 8 位').max(64, '新密码最多 64 位'),
});

adminRouter.post(
  '/auth/change-password',
  ah(async (req, res) => {
    const data = parseWith(changePasswordSchema, req.body);
    const rows = await query<Row & { password_hash: string }>(
      pool,
      'SELECT password_hash FROM admins WHERE id = ? LIMIT 1',
      [req.admin!.id],
    );
    const admin = rows[0];
    if (!admin) throw new ApiError(404, 'ADMIN_NOT_FOUND', '管理员不存在');
    const ok = await verifyPassword(data.currentPassword, admin.password_hash);
    if (!ok) throw new ApiError(400, 'WRONG_PASSWORD', '当前密码不正确');
    await execute(pool, 'UPDATE admins SET password_hash = ? WHERE id = ?', [
      await hashPassword(data.newPassword),
      req.admin!.id,
    ]);
    res.json({ ok: true });
  }),
);

export const seedAdminPassword = async (): Promise<void> => {
  // 仅用于 seed.ts 引用，避免重复逻辑
  if (!env.adminPassword) throw new Error('ADMIN_PASSWORD 不能为空');
};
