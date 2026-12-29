import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { execute, pool, query, withTransaction, type Db, type Row } from '../db';
import { requireUser } from '../lib/auth';
import {
  applyCreditDelta,
  getSettings,
  lockUserCredits,
  settingsNumber,
} from '../lib/credits';
import { ah, ApiError, parseId, parseWith } from '../lib/http';
import { contentDispositionAttachment, petPackFilenames } from '../lib/petpack';
import { redeemLimiter } from '../lib/ratelimit';
import { normalizeRedeemCode } from '../lib/redeem';
import { generateInviteCode } from '../lib/security';
import { serializePublicAction, type ActionRow } from '../lib/serialize';
import { fallbackSpeciesLabel, findSpeciesByKey, getSpeciesLabelMap, getSpeciesPrompts } from '../lib/species';
import {
  assertUserGenerationReady,
  bailianConfigFromSettings,
  buildGenerationPrompts,
  failUserFrameJob,
  generateFrameAssets,
  launchUserVideoJob,
} from '../lib/generation';
import { processReferenceImage, uploadSingleImage } from '../lib/upload';
import {
  deleteStoredObject,
  getStoredLocalPath,
  getStoredSignedUrl,
  putStoredObject,
  readStoredBuffer,
  sendStoredMedia,
  storedMediaUrl,
} from '../lib/storage';
import { serializeVideo, type VideoRowLike } from '../lib/video';

export const studioRouter = Router();
studioRouter.use(requireUser);

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

interface PetRow extends Row {
  id: number;
  user_id: number;
  name: string;
  species: string;
  ref_image: string;
  created_at: Date;
  updated_at: Date;
}

interface FrameRow extends Row {
  id: number;
  user_id: number;
  pet_id: number;
  action_id: number;
  fixture_key: string;
  image_file: string;
  source_file: string;
  status: 'processing' | 'ready' | 'failed';
  error_message: string | null;
  credits_cost: number;
  created_at: Date;
}

const nameSchema = z
  .string({ required_error: '请给宠物起个名字', invalid_type_error: '请给宠物起个名字' })
  .trim()
  .min(1, '请给宠物起个名字')
  .max(16, '宠物名字最多 16 个字');

const speciesSchema = z
  .string({ required_error: '请选择宠物物种', invalid_type_error: '请选择宠物物种' })
  .trim()
  .min(1, '请选择宠物物种')
  .max(32, '宠物物种不正确');

function serializePet(row: PetRow, speciesLabels: Record<string, string> = {}) {
  return {
    id: Number(row.id),
    name: row.name,
    species: row.species,
    speciesLabel: speciesLabels[row.species] ?? fallbackSpeciesLabel(row.species),
    refImageUrl: storedMediaUrl(row.ref_image),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function serializeFrame(row: FrameRow) {
  return {
    id: Number(row.id),
    petId: Number(row.pet_id),
    actionId: Number(row.action_id),
    fixtureKey: row.fixture_key,
    imageUrl: storedMediaUrl(row.image_file),
    creditsCost: Number(row.credits_cost),
    createdAt: row.created_at.toISOString(),
  };
}

async function findPet(userId: number, petId: number): Promise<PetRow> {
  const rows = await query<PetRow>(pool, 'SELECT * FROM pets WHERE id = ? AND user_id = ? LIMIT 1', [petId, userId]);
  if (!rows[0]) throw new ApiError(404, 'PET_NOT_FOUND', '宠物不存在或已被删除');
  return rows[0];
}

async function findAction(actionId: number, db: Db = pool): Promise<ActionRow> {
  const rows = await query<ActionRow>(db, 'SELECT * FROM actions WHERE id = ? LIMIT 1', [actionId]);
  if (!rows[0]) throw new ApiError(404, 'ACTION_NOT_FOUND', '动作不存在');
  return rows[0];
}

function assertActionPublished(action: ActionRow): void {
  if (action.status !== 'published') {
    throw new ApiError(409, 'ACTION_UNAVAILABLE', '这个动作已下架，请选择其他动作');
  }
}

function assertSpeciesMatch(action: ActionRow, species: string): void {
  if (action.species !== species) {
    throw new ApiError(400, 'SPECIES_MISMATCH', '这个动作不适用于当前宠物的种类');
  }
}

const actionIdBody = z.object({
  actionId: z.coerce
    .number({ required_error: '请选择一个动作', invalid_type_error: '请选择一个动作' })
    .int('请选择一个动作')
    .positive('请选择一个动作'),
});

/* -------------------------------------------------------------------------- */
/* Pets                                                                        */
/* -------------------------------------------------------------------------- */

studioRouter.get(
  '/pets',
  ah(async (req, res) => {
    const rows = await query<PetRow>(pool, 'SELECT * FROM pets WHERE user_id = ? ORDER BY id ASC', [req.user!.id]);
    const labels = await getSpeciesLabelMap();
    res.json({ pets: rows.map((row) => serializePet(row, labels)) });
  }),
);

studioRouter.post(
  '/pets',
  uploadSingleImage,
  ah(async (req, res) => {
    const userId = req.user!.id;
    const name = parseWith(nameSchema, req.body?.name);
    const species = parseWith(speciesSchema, req.body?.species);
    if (!req.file) throw new ApiError(400, 'IMAGE_REQUIRED', '请上传一张宠物参考照片');
    const speciesInfo = await findSpeciesByKey(species);
    if (!speciesInfo || speciesInfo.status !== 'active') {
      throw new ApiError(400, 'SPECIES_INVALID', '该宠物物种不存在或已停用，请重新选择');
    }

    const countRows = await query<Row & { total: number }>(
      pool,
      'SELECT COUNT(*) AS total FROM pets WHERE user_id = ?',
      [userId],
    );
    if (Number(countRows[0]?.total ?? 0) >= 20) {
      throw new ApiError(409, 'PET_LIMIT', '最多可以添加 20 只宠物，先删除不用的再添加吧');
    }

    const processed = await processReferenceImage(req.file.buffer);
    const refKey = await putStoredObject('refs', processed.filename, processed.data, 'image/jpeg');
    try {
      const inserted = await execute(
        pool,
        'INSERT INTO pets (user_id, name, species, ref_image) VALUES (?, ?, ?, ?)',
        [userId, name, species, refKey],
      );
      const rows = await query<PetRow>(pool, 'SELECT * FROM pets WHERE id = ? LIMIT 1', [inserted.insertId]);
      res.status(201).json({ pet: serializePet(rows[0], await getSpeciesLabelMap()) });
    } catch (error) {
      await deleteStoredObject(refKey).catch(() => undefined);
      throw error;
    }
  }),
);

studioRouter.patch(
  '/pets/:id',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    await findPet(userId, petId);
    const name = parseWith(nameSchema, req.body?.name);
    await execute(pool, 'UPDATE pets SET name = ? WHERE id = ? AND user_id = ?', [name, petId, userId]);
    const pet = await findPet(userId, petId);
    res.json({ pet: serializePet(pet, await getSpeciesLabelMap()) });
  }),
);

studioRouter.post(
  '/pets/:id/image',
  uploadSingleImage,
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    const pet = await findPet(userId, petId);
    if (!req.file) throw new ApiError(400, 'IMAGE_REQUIRED', '请选择一张新的宠物照片');

    const processed = await processReferenceImage(req.file.buffer);
    const refKey = await putStoredObject('refs', processed.filename, processed.data, 'image/jpeg');
    try {
      await execute(pool, 'UPDATE pets SET ref_image = ? WHERE id = ? AND user_id = ?', [
        refKey,
        petId,
        userId,
      ]);
    } catch (error) {
      await deleteStoredObject(refKey).catch(() => undefined);
      throw error;
    }
    if (pet.ref_image !== refKey) await deleteStoredObject(pet.ref_image).catch(() => undefined);
    const updated = await findPet(userId, petId);
    res.json({ pet: serializePet(updated, await getSpeciesLabelMap()) });
  }),
);

studioRouter.delete(
  '/pets/:id',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    const pet = await findPet(userId, petId);
    await execute(pool, 'DELETE FROM pets WHERE id = ? AND user_id = ?', [petId, userId]);
    await deleteStoredObject(pet.ref_image).catch(() => undefined);
    res.json({ ok: true });
  }),
);

/* -------------------------------------------------------------------------- */
/* Generation · 首帧 / 视频（实际调用百炼）                                     */
/* -------------------------------------------------------------------------- */

studioRouter.post(
  '/pets/:id/frame',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    const { actionId } = parseWith(actionIdBody, req.body);

    const settings = await getSettings();
    const config = bailianConfigFromSettings(settings);

    const reserved = await withTransaction(async (conn) => {
      const petRows = await query<PetRow>(
        conn,
        'SELECT * FROM pets WHERE id = ? AND user_id = ? FOR UPDATE',
        [petId, userId],
      );
      const pet = petRows[0];
      if (!pet) throw new ApiError(404, 'PET_NOT_FOUND', '宠物不存在或已被删除');
      const action = await findAction(actionId, conn);
      assertActionPublished(action);
      assertSpeciesMatch(action, pet.species);

      const balance = await lockUserCredits(conn, userId);
      const cost = Number(action.frame_credits);
      if (balance < cost) {
        throw new ApiError(402, 'INSUFFICIENT_CREDITS', '积分不足，无法生成首帧', {
          balance,
          required: cost,
        });
      }
      assertUserGenerationReady(config);

      const inserted = await execute(
        conn,
        `INSERT INTO frames (user_id, pet_id, action_id, fixture_key, image_file, source_file, status, credits_cost)
         VALUES (?, ?, ?, ?, '', '', 'processing', ?)`,
        [userId, petId, action.id, action.fixture_key || 'nest', cost],
      );
      const frameId = Number(inserted.insertId);
      const newBalance = await applyCreditDelta(conn, userId, -cost, {
        type: 'frame',
        reason: `生成首帧 · ${action.name}（${pet.name}）`,
        refType: 'frame',
        refId: frameId,
      });
      return {
        frameId,
        newBalance,
        actionPrompt: action.prompt_zh,
        actionName: action.name,
        speciesKey: action.species,
        petName: pet.name,
        refImage: pet.ref_image,
      };
    });

    const fileBase = crypto.randomUUID();
    const sourceFile = `${fileBase}-source.png`;
    const previewFile = `${fileBase}.png`;
    let generatedSourceKey = '';
    let generatedPreviewKey = '';

    try {
      const speciesPrompts = await getSpeciesPrompts(reserved.speciesKey);
      const prompts = buildGenerationPrompts(reserved.actionPrompt, speciesPrompts, settings);
      const referenceBuffer = await readStoredBuffer(reserved.refImage);
      const assets = await generateFrameAssets({
        config,
        referenceBuffer,
        referenceMime: 'image/jpeg',
        prompt: prompts.framePrompt,
        category: 'frames',
        sourceFilename: sourceFile,
        previewFilename: previewFile,
      });
      generatedSourceKey = assets.sourceKey;
      generatedPreviewKey = assets.previewKey;
      await execute(
        pool,
        "UPDATE frames SET image_file = ?, source_file = ?, status = 'ready', error_message = NULL WHERE id = ?",
        [assets.previewKey, assets.sourceKey, reserved.frameId],
      );
      const frameRows = await query<FrameRow>(pool, 'SELECT * FROM frames WHERE id = ? LIMIT 1', [reserved.frameId]);
      res.status(201).json({
        frame: serializeFrame(frameRows[0]),
        credits: reserved.newBalance,
      });
    } catch (error) {
      if (generatedSourceKey) await deleteStoredObject(generatedSourceKey).catch(() => undefined);
      if (generatedPreviewKey) await deleteStoredObject(generatedPreviewKey).catch(() => undefined);
      console.error(
        `[animapet] 首帧生成失败 #${reserved.frameId}：`,
        error instanceof Error ? error.message : error,
      );
      await failUserFrameJob(
        reserved.frameId,
        error instanceof Error ? error.message : '首帧生成失败',
      ).catch((refundError) => {
        console.error(
          `[animapet] 首帧失败退款异常 #${reserved.frameId}：`,
          refundError instanceof Error ? refundError.message : refundError,
        );
      });
      throw new ApiError(502, 'GENERATION_FAILED', '首帧生成失败，积分已退回，请稍后重试');
    }
  }),
);

studioRouter.post(
  '/pets/:id/video',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    const body = parseWith(
      actionIdBody.extend({
        frameId: z.coerce.number().int().positive().optional(),
      }),
      req.body,
    );

    const settings = await getSettings();
    const config = bailianConfigFromSettings(settings);

    const result = await withTransaction(async (conn) => {
      const petRows = await query<PetRow>(
        conn,
        'SELECT * FROM pets WHERE id = ? AND user_id = ? FOR UPDATE',
        [petId, userId],
      );
      const pet = petRows[0];
      if (!pet) throw new ApiError(404, 'PET_NOT_FOUND', '宠物不存在或已被删除');
      const action = await findAction(body.actionId, conn);
      assertActionPublished(action);
      assertSpeciesMatch(action, pet.species);

      const frames = body.frameId
        ? await query<FrameRow>(
            conn,
            "SELECT * FROM frames WHERE id = ? AND pet_id = ? AND action_id = ? AND user_id = ? AND status = 'ready' LIMIT 1",
            [body.frameId, petId, action.id, userId],
          )
        : await query<FrameRow>(
            conn,
            "SELECT * FROM frames WHERE pet_id = ? AND action_id = ? AND user_id = ? AND status = 'ready' ORDER BY id DESC LIMIT 1",
            [petId, action.id, userId],
          );
      const frame = frames[0];
      if (!frame) {
        throw new ApiError(409, 'FRAME_REQUIRED', '请先生成首帧，再生成动作视频');
      }

      const existing = await query<Row & { id: number; status: string }>(
        conn,
        "SELECT id, status FROM videos WHERE frame_id = ? AND user_id = ? AND status <> 'failed' ORDER BY id DESC LIMIT 1 FOR UPDATE",
        [frame.id, userId],
      );
      if (existing[0]) {
        throw new ApiError(409, 'VIDEO_EXISTS', '这一帧已经生成过动作视频，如需重新生成请先重新生成首帧', {
          videoId: Number(existing[0].id),
        });
      }

      const balance = await lockUserCredits(conn, userId);
      const cost = Number(action.video_credits);
      if (balance < cost) {
        throw new ApiError(402, 'INSUFFICIENT_CREDITS', '积分不足，无法生成动作视频', {
          balance,
          required: cost,
        });
      }
      assertUserGenerationReady(config);

      const inserted = await execute(
        conn,
        `INSERT INTO videos (user_id, pet_id, action_id, frame_id, fixture_key, status, progress, credits_cost)
         VALUES (?, ?, ?, ?, ?, 'processing', 0, ?)`,
        [userId, petId, action.id, frame.id, action.fixture_key || 'nest', cost],
      );
      const videoId = Number(inserted.insertId);
      const newBalance = await applyCreditDelta(conn, userId, -cost, {
        type: 'video',
        reason: `生成动作视频 · ${action.name}（${pet.name}）`,
        refType: 'video',
        refId: videoId,
      });
      return { videoId, newBalance };
    });

    launchUserVideoJob(result.videoId);
    const rows = await loadVideoRows(pool, 'v.id = ?', [result.videoId]);
    if (!rows[0]) throw new ApiError(500, 'INTERNAL', '生成任务创建失败，请稍后重试');
    res.status(201).json({
      video: serializeVideo(rows[0]),
      credits: result.newBalance,
    });
  }),
);

/* -------------------------------------------------------------------------- */
/* Results / Videos                                                            */
/* -------------------------------------------------------------------------- */

const videoSelect = `
  SELECT v.*, TIMESTAMPDIFF(MICROSECOND, v.created_at, NOW(3)) AS elapsed_us,
         p.name AS pet_name, a.name AS action_name, a.action_id AS action_slug,
         a.species, a.fixture_species, a.trigger_key,
         s.label AS species_label
  FROM videos v
  JOIN pets p ON p.id = v.pet_id
  JOIN actions a ON a.id = v.action_id
  LEFT JOIN species s ON s.species_key = a.species
`;

async function loadVideoRows(db: typeof pool, where: string, params: unknown[]) {
  return query<VideoRowLike & Row>(db, `${videoSelect} WHERE ${where} LIMIT 1`, params);
}

/** 查看某只宠物 + 某个动作的作品：最新首帧及基于该帧生成的最新视频 */
studioRouter.get(
  '/pets/:id/results',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const petId = parseId(req.params.id, '宠物');
    const actionId = parseId(req.query.actionId, '动作');
    const pet = await findPet(userId, petId);
    const action = await findAction(actionId);
    assertActionPublished(action);
    assertSpeciesMatch(action, pet.species);

    const frames = await query<FrameRow>(
      pool,
      "SELECT * FROM frames WHERE pet_id = ? AND action_id = ? AND user_id = ? AND status = 'ready' ORDER BY id DESC LIMIT 1",
      [petId, action.id, userId],
    );
    const frame = frames[0];
    let video = null;
    if (frame) {
      const videoRows = await query<VideoRowLike & Row>(
        pool,
        `${videoSelect} WHERE v.frame_id = ? AND v.user_id = ? ORDER BY v.id DESC LIMIT 1`,
        [frame.id, userId],
      );
      if (videoRows[0]) video = serializeVideo(videoRows[0]);
    }

    // 该宠物 + 动作最近一次已完成的作品：即使后来重新生成了尚未出视频的新首帧，
    // 用户仍可继续下载上次已经生成好的 .pet 动作包，无需重新扣费生成。
    const completedRows = await query<VideoRowLike & Row>(
      pool,
      `${videoSelect}
       WHERE v.pet_id = ? AND v.action_id = ? AND v.user_id = ? AND v.status = 'ready'
       ORDER BY v.id DESC LIMIT 1`,
      [petId, action.id, userId],
    );
    const completedVideo = completedRows[0] ? serializeVideo(completedRows[0]) : null;

    res.json({
      action: serializePublicAction(action, await getSpeciesLabelMap()),
      frame: frame ? serializeFrame(frame) : null,
      video,
      completedVideo,
    });
  }),
);

studioRouter.get(
  '/videos/:id',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const videoId = parseId(req.params.id, '视频');
    const rows = await loadVideoRows(pool, 'v.id = ? AND v.user_id = ?', [videoId, userId]);
    if (!rows[0]) throw new ApiError(404, 'VIDEO_NOT_FOUND', '视频不存在或无权访问');
    res.json({ video: serializeVideo(rows[0]) });
  }),
);

/** 仅站内预览：inline 流式返回透明 WebM，不提供任何下载响应头 */
studioRouter.get(
  '/videos/:id/preview',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const videoId = parseId(req.params.id, '视频');
    const rows = await loadVideoRows(pool, 'v.id = ? AND v.user_id = ?', [videoId, userId]);
    const row = rows[0];
    if (!row) throw new ApiError(404, 'VIDEO_NOT_FOUND', '视频不存在或无权访问');
    if (row.status !== 'ready') throw new ApiError(409, 'VIDEO_NOT_READY', '视频还在生成中，请稍候');
    if (!row.output_file) throw new ApiError(500, 'VIDEO_FILE_MISSING', '视频文件缺失');
    await sendStoredMedia(res, row.output_file, {
      contentType: 'video/webm',
      disposition: 'inline',
      cacheControl: 'private, no-store, max-age=0',
      expires: 600,
      acceptRangesNone: true,
    });
  }),
);

/** 获取 .pet 动作包的临时直链（COS 模式返回签名 URL；本地回退返回站内下载地址） */
studioRouter.get(
  '/videos/:id/pet-link',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const videoId = parseId(req.params.id, '视频');
    const rows = await loadVideoRows(pool, 'v.id = ? AND v.user_id = ?', [videoId, userId]);
    const row = rows[0];
    if (!row) throw new ApiError(404, 'VIDEO_NOT_FOUND', '视频不存在或无权访问');
    if (row.status !== 'ready') throw new ApiError(409, 'VIDEO_NOT_READY', '视频还在生成中，请稍候再下载');
    if (!row.pack_file) throw new ApiError(500, 'VIDEO_FILE_MISSING', '动作包文件缺失，无法下载');

    const filenames = petPackFilenames(row.pet_name ?? 'pet', row.species!, row.action_slug!, row.action_name!);
    if (getStoredLocalPath(row.pack_file)) {
      res.json({ url: `/api/videos/${row.id}/pet`, filename: filenames.utf8Filename });
      return;
    }
    const signedUrl = await getStoredSignedUrl(row.pack_file, {
      expires: 600,
      responseContentDisposition: contentDispositionAttachment(filenames.asciiFilename, filenames.utf8Filename),
      responseContentType: 'application/zip',
    });
    if (!signedUrl) throw new ApiError(404, 'VIDEO_FILE_MISSING', '动作包文件不存在');
    res.json({ url: signedUrl, filename: filenames.utf8Filename });
  }),
);

/** 唯一可下载的成品：schema 3 .pet 动作包（action.json + 绿幕 video.mp4），文件存储在 COS / 本地回退 */
studioRouter.get(
  '/videos/:id/pet',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const videoId = parseId(req.params.id, '视频');
    const rows = await loadVideoRows(pool, 'v.id = ? AND v.user_id = ?', [videoId, userId]);
    const row = rows[0];
    if (!row) throw new ApiError(404, 'VIDEO_NOT_FOUND', '视频不存在或无权访问');
    if (row.status !== 'ready') throw new ApiError(409, 'VIDEO_NOT_READY', '视频还在生成中，请稍候再下载');
    if (!row.pack_file) throw new ApiError(500, 'VIDEO_FILE_MISSING', '动作包文件缺失，无法下载');

    const packBuffer = await readStoredBuffer(row.pack_file);
    const filenames = petPackFilenames(row.pet_name ?? 'pet', row.species!, row.action_slug!, row.action_name!);

    res.status(200);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', contentDispositionAttachment(filenames.asciiFilename, filenames.utf8Filename));
    res.setHeader('Content-Length', String(packBuffer.length));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(packBuffer);
  }),
);

/* -------------------------------------------------------------------------- */
/* Invites & ledger                                                            */
/* -------------------------------------------------------------------------- */

studioRouter.get(
  '/invites',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const settings = await getSettings();
    const quota = settingsNumber(settings, 'invite_quota', 3);
    const rows = await query<
      Row & { id: number; code: string; created_at: Date; used_at: Date | null; used_by: string | null }
    >(
      pool,
      `SELECT ic.id, ic.code, ic.created_at, ic.used_at, u.username AS used_by
       FROM invite_codes ic
       LEFT JOIN users u ON u.id = ic.used_by_user_id
       WHERE ic.owner_user_id = ?
       ORDER BY ic.id DESC`,
      [userId],
    );
    const usedQuota = rows.length;
    res.json({
      quota,
      usedQuota,
      remaining: Math.max(0, quota - usedQuota),
      rewardPerInvite: settingsNumber(settings, 'invite_reward_credits', 6),
      codes: rows.map((row) => ({
        id: Number(row.id),
        code: row.code,
        createdAt: row.created_at.toISOString(),
        usedAt: row.used_at ? row.used_at.toISOString() : null,
        usedBy: row.used_by,
        status: row.used_at ? 'used' : 'unused',
      })),
    });
  }),
);

studioRouter.post(
  '/invites',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const settings = await getSettings();
    const quota = settingsNumber(settings, 'invite_quota', 3);

    const created = await withTransaction(async (conn) => {
      // 锁定用户行，串行化同账号并发生成邀请码的请求
      const users = await query<Row & { id: number }>(conn, 'SELECT id FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!users[0]) throw new ApiError(401, 'UNAUTHENTICATED', '请先登录后再继续');
      const countRows = await query<Row & { total: number }>(
        conn,
        "SELECT COUNT(*) AS total FROM invite_codes WHERE owner_user_id = ? AND created_by = 'user'",
        [userId],
      );
      const used = Number(countRows[0]?.total ?? 0);
      if (used >= quota) {
        throw new ApiError(409, 'INVITE_QUOTA', `每位用户最多生成 ${quota} 个邀请码，你的名额已用完`);
      }

      let code = '';
      for (let attempt = 0; attempt < 6; attempt += 1) {
        const candidate = generateInviteCode();
        try {
          await execute(
            conn,
            "INSERT INTO invite_codes (code, owner_user_id, created_by) VALUES (?, ?, 'user')",
            [candidate, userId],
          );
          code = candidate;
          break;
        } catch (error) {
          if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
        }
      }
      if (!code) throw new ApiError(500, 'CODE_GENERATION_FAILED', '邀请码生成失败，请稍后再试');

      const rows = await query<Row & { id: number; code: string; created_at: Date }>(
        conn,
        'SELECT id, code, created_at FROM invite_codes WHERE code = ? LIMIT 1',
        [code],
      );
      return {
        code: {
          id: Number(rows[0].id),
          code: rows[0].code,
          createdAt: rows[0].created_at.toISOString(),
          usedAt: null,
          usedBy: null,
          status: 'unused' as const,
        },
        usedQuota: used + 1,
      };
    });

    res.status(201).json({
      code: created.code,
      usedQuota: created.usedQuota,
      quota,
      remaining: Math.max(0, quota - created.usedQuota),
    });
  }),
);

const redeemCodeSchema = z.object({
  code: z
    .string({ required_error: '请输入兑换码', invalid_type_error: '请输入兑换码' })
    .transform((value) => normalizeRedeemCode(value))
    .refine((value) => value.length >= 4 && value.length <= 32, '请输入有效的兑换码'),
});

studioRouter.post(
  '/redeem',
  redeemLimiter,
  ah(async (req, res) => {
    const userId = req.user!.id;
    const data = parseWith(redeemCodeSchema, req.body ?? {});
    const result = await withTransaction(async (conn) => {
      const rows = await query<
        Row & {
          id: number;
          code: string;
          credits: number;
          status: 'draft' | 'published';
          used_by_user_id: number | null;
          used_at: Date | null;
        }
      >(
        conn,
        'SELECT id, code, credits, status, used_by_user_id, used_at FROM redeem_codes WHERE code = ? FOR UPDATE',
        [data.code],
      );
      const row = rows[0];
      if (!row) throw new ApiError(400, 'REDEEM_INVALID', '兑换码无效，请检查后重试');
      if (row.used_by_user_id != null) throw new ApiError(409, 'REDEEM_USED', '这枚兑换码已被使用');
      if (row.status !== 'published') throw new ApiError(400, 'REDEEM_UNAVAILABLE', '这枚兑换码尚未发布，暂不可兑换');

      const credits = Number(row.credits);
      if (!Number.isFinite(credits) || credits <= 0) {
        throw new ApiError(500, 'REDEEM_BROKEN', '兑换码数据异常，请联系管理员');
      }

      const balance = await applyCreditDelta(conn, userId, credits, {
        type: 'redeem',
        reason: `兑换码充值 · ${row.code}`,
        refType: 'redeem_code',
        refId: Number(row.id),
      });
      await execute(
        conn,
        'UPDATE redeem_codes SET used_by_user_id = ?, used_at = NOW(3) WHERE id = ? AND used_by_user_id IS NULL',
        [userId, row.id],
      );
      const updated = await query<Row & { used_at: Date | null }>(
        conn,
        'SELECT used_at FROM redeem_codes WHERE id = ? LIMIT 1',
        [row.id],
      );
      return {
        id: Number(row.id),
        code: row.code,
        credits,
        balance,
        usedAt: updated[0]?.used_at ? updated[0].used_at.toISOString() : new Date().toISOString(),
      };
    });

    res.json({
      ok: true,
      credits: result.balance,
      redeem: {
        id: result.id,
        code: result.code,
        credits: result.credits,
        usedAt: result.usedAt,
      },
    });
  }),
);

studioRouter.get(
  '/me/ledger',
  ah(async (req, res) => {
    const userId = req.user!.id;
    const users = await query<Row & { credits: number }>(pool, 'SELECT credits FROM users WHERE id = ? LIMIT 1', [
      userId,
    ]);
    const rows = await query<
      Row & {
        id: number;
        delta: number;
        balance_after: number;
        type: string;
        reason: string;
        created_at: Date;
      }
    >(
      pool,
      `SELECT id, delta, balance_after, type, reason, created_at
       FROM credit_ledger WHERE user_id = ? ORDER BY id DESC LIMIT 60`,
      [userId],
    );
    res.json({
      credits: Number(users[0]?.credits ?? 0),
      ledger: rows.map((row) => ({
        id: Number(row.id),
        delta: Number(row.delta),
        balanceAfter: Number(row.balance_after),
        type: row.type,
        reason: row.reason,
        createdAt: row.created_at.toISOString(),
      })),
    });
  }),
);
