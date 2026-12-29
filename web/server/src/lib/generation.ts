import crypto from 'node:crypto';
import fs from 'node:fs';
import { execute, pool, query, withTransaction, type Row } from '../db';
import { env } from '../env';
import {
  BailianApiError,
  assertBailianReady,
  createVideoTask,
  downloadRemoteFile,
  getVideoTask,
  requestImageGeneration,
} from './bailian';
import { applyCreditDelta, getSettings } from './credits';
import { ApiError } from './http';
import { processGeneratedFrame, processGeneratedVideo } from './media';
import { buildPetPack } from './petpack';
import {
  composeChinesePrompt,
  composeFramePrompt,
  composeTransparentFramePrompt,
  composeVideoPrompt,
  getBailianConfig,
  getCommonPrompts,
  sanitizeFramePromptForTransparent,
  supportsNativeTransparentImage,
  type BailianConfig,
  type CommonPrompts,
  type SpeciesPrompts,
} from './prompt-config';
import { getSpeciesPrompts } from './species';
import {
  cleanupTempPath,
  deleteStoredObject,
  makeTempPath,
  putStoredObject,
  readStoredBuffer,
} from './storage';

/* -------------------------------------------------------------------------- */
/* 公共工具                                                                    */
/* -------------------------------------------------------------------------- */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function safeErrorDetail(error: unknown): string {
  if (error instanceof BailianApiError) {
    return `${error.code}: ${error.providerMessage}`.slice(0, 480);
  }
  return (error instanceof Error ? error.message : String(error)).slice(0, 480);
}

export function bailianConfigFromSettings(settings: Record<string, string>): BailianConfig {
  return getBailianConfig(settings);
}

/** C 端生成前检查：未配置生成服务时给用户通用提示，不暴露服务商与密钥状态 */
export function assertUserGenerationReady(config: BailianConfig): void {
  if (!config.apiKey || !config.baseUrl) {
    throw new ApiError(503, 'GENERATION_UNAVAILABLE', '生成服务暂时不可用，请稍后再试');
  }
}

export interface GenerationPrompts {
  common: CommonPrompts;
  species: SpeciesPrompts;
  /** 图片模型是否原生输出透明背景（千问图像 2.1 系列） */
  transparentCutout: boolean;
  composedPromptZh: string;
  framePrompt: string;
  videoPrompt: string;
  negativePrompt: string;
}

export function buildGenerationPrompts(
  actionPrompt: string,
  species: SpeciesPrompts,
  settings: Record<string, string>,
): GenerationPrompts {
  const common = getCommonPrompts(settings);
  const config = getBailianConfig(settings);
  const transparentCutout = supportsNativeTransparentImage(config.imageModel);
  const effectiveSpecies: SpeciesPrompts = transparentCutout
    ? { ...species, frame: sanitizeFramePromptForTransparent(species.frame) }
    : species;
  return {
    common,
    species,
    transparentCutout,
    composedPromptZh: composeChinesePrompt(actionPrompt, effectiveSpecies, common),
    framePrompt: transparentCutout
      ? composeTransparentFramePrompt(actionPrompt, species)
      : composeFramePrompt(actionPrompt, species),
    videoPrompt: composeVideoPrompt(actionPrompt, species, common),
    negativePrompt: common.negative,
  };
}

export interface FrameAssetOptions {
  config: BailianConfig;
  referenceBuffer: Buffer;
  referenceMime: string;
  prompt: string;
  category: 'frames' | 'test-jobs';
  sourceFilename: string;
  previewFilename: string;
}

/**
 * 调百炼图生图并写入对象存储：
 * - 绿幕源图（供视频模型）与透明首帧预览分别存入 COS（或本地回退）；
 * - 返回的 Key 写入数据库，后续按 Key 读取 / 签名访问。
 */
export async function generateFrameAssets(options: FrameAssetOptions): Promise<{
  sourceKey: string;
  previewKey: string;
  keyColor: string;
}> {
  const { config, referenceBuffer, referenceMime, prompt, category, sourceFilename, previewFilename } = options;
  const token = crypto.randomUUID();
  const tempSource = makeTempPath(`${token}-source.png`);
  const tempPreview = makeTempPath(`${token}-preview.png`);
  let sourceKey = '';
  let previewKey = '';

  try {
    const imageUrl = await requestImageGeneration({
      config,
      prompt,
      imageBuffer: referenceBuffer,
      imageMime: referenceMime,
    });
    const raw = await downloadRemoteFile(imageUrl);
    const processed = await processGeneratedFrame(raw, tempSource, tempPreview);
    const [sourceBuffer, previewBuffer] = await Promise.all([
      fs.promises.readFile(tempSource),
      fs.promises.readFile(tempPreview),
    ]);
    sourceKey = await putStoredObject(category, sourceFilename, sourceBuffer, 'image/png');
    previewKey = await putStoredObject(category, previewFilename, previewBuffer, 'image/png');
    return { sourceKey, previewKey, keyColor: processed.keyColor };
  } catch (error) {
    if (sourceKey) await deleteStoredObject(sourceKey).catch(() => undefined);
    if (previewKey) await deleteStoredObject(previewKey).catch(() => undefined);
    throw error;
  } finally {
    cleanupTempPath(tempSource);
    cleanupTempPath(tempPreview);
  }
}

/* -------------------------------------------------------------------------- */
/* 用户视频生成（异步任务 + 轮询 + 失败自动退款）                                 */
/* -------------------------------------------------------------------------- */

interface VideoJobRow extends Row {
  id: number;
  user_id: number;
  pet_id: number;
  action_id: number;
  frame_id: number;
  status: 'processing' | 'ready' | 'failed';
  provider_task_id: string | null;
  credits_cost: number;
  source_file: string;
  prompt_zh: string;
  action_name: string;
  action_slug: string;
  trigger_key: string;
  species: string;
  pet_name: string;
}

const activeVideoJobs = new Set<number>();

async function loadVideoJob(videoId: number): Promise<VideoJobRow | undefined> {
  const rows = await query<VideoJobRow>(
    pool,
    `SELECT v.id, v.user_id, v.pet_id, v.action_id, v.frame_id, v.status, v.provider_task_id,
            v.credits_cost, f.source_file, a.prompt_zh, a.name AS action_name,
            a.action_id AS action_slug, a.trigger_key, a.species, p.name AS pet_name
     FROM videos v
     JOIN frames f ON f.id = v.frame_id
     JOIN actions a ON a.id = v.action_id
     JOIN pets p ON p.id = v.pet_id
     WHERE v.id = ? LIMIT 1`,
    [videoId],
  );
  return rows[0];
}

async function failUserVideoJob(videoId: number, detail: string): Promise<void> {
  await withTransaction(async (conn) => {
    const rows = await query<
      Row & {
        id: number;
        user_id: number;
        status: string;
        credits_cost: number;
        action_name: string;
        pet_name: string;
      }
    >(
      conn,
      `SELECT v.id, v.user_id, v.status, v.credits_cost, a.name AS action_name, p.name AS pet_name
       FROM videos v
       JOIN actions a ON a.id = v.action_id
       JOIN pets p ON p.id = v.pet_id
       WHERE v.id = ? FOR UPDATE`,
      [videoId],
    );
    const row = rows[0];
    if (!row || row.status !== 'processing') return;
    await execute(conn, "UPDATE videos SET status = 'failed', progress = 0, error_message = ? WHERE id = ?", [
      detail.slice(0, 500),
      videoId,
    ]);
    const cost = Number(row.credits_cost);
    if (cost > 0) {
      await applyCreditDelta(conn, Number(row.user_id), cost, {
        type: 'refund',
        reason: `动作视频生成失败退款 · ${row.action_name}（${row.pet_name}）`,
        refType: 'video',
        refId: videoId,
      });
    }
  });
}

async function updateVideoProgress(videoId: number, progress: number): Promise<void> {
  await execute(pool, "UPDATE videos SET progress = ? WHERE id = ? AND status = 'processing'", [
    Math.max(0, Math.min(99, Math.round(progress))),
    videoId,
  ]);
}

async function runVideoJob(videoId: number, existingTaskId?: string): Promise<void> {
  const job = await loadVideoJob(videoId);
  if (!job || job.status !== 'processing') return;
  const token = crypto.randomUUID();
  const rawTempPath = makeTempPath(`video-${token}.raw.mp4`);
  const previewTempPath = makeTempPath(`video-${token}.webm`);
  const cutTempPath = makeTempPath(`video-${token}.mp4`);
  const uploadedKeys: string[] = [];

  try {
    const settings = await getSettings();
    const config = getBailianConfig(settings);
    assertBailianReady(config);
    const speciesPrompts = await getSpeciesPrompts(job.species);
    const prompts = buildGenerationPrompts(job.prompt_zh, speciesPrompts, settings);
    let taskId = existingTaskId ?? job.provider_task_id ?? '';
    if (!taskId) {
      const imageBuffer = await readStoredBuffer(job.source_file);
      taskId = await createVideoTask({
        config,
        prompt: prompts.videoPrompt,
        negativePrompt: prompts.negativePrompt,
        imageBuffer,
        imageMime: 'image/png',
      });
      await execute(pool, "UPDATE videos SET provider_task_id = ?, progress = 15 WHERE id = ? AND status = 'processing'", [
        taskId,
        videoId,
      ]);
    }

    const startedAt = Date.now();
    let videoUrl: string | null = null;
    while (true) {
      await sleep(env.bailianPollIntervalMs);
      if (Date.now() - startedAt > env.bailianPollTimeoutMs) {
        throw new Error('百炼视频任务轮询超时');
      }
      const status = await getVideoTask(config, taskId);
      if (status.state === 'SUCCEEDED') {
        if (!status.videoUrl) throw new Error('百炼视频任务成功但未返回视频地址');
        videoUrl = status.videoUrl;
        break;
      }
      if (status.state === 'FAILED' || status.state === 'CANCELED') {
        throw new Error(`百炼视频任务失败：${status.rawStatus}${status.message ? ` ${status.message}` : ''}`);
      }
      const elapsedSeconds = (Date.now() - startedAt) / 1000;
      await updateVideoProgress(videoId, 15 + Math.min(75, elapsedSeconds * 1.2));
    }

    const raw = await downloadRemoteFile(videoUrl);
    await fs.promises.writeFile(rawTempPath, raw);
    const processed = await processGeneratedVideo(rawTempPath, previewTempPath, cutTempPath);
    const [previewBuffer, cutBuffer] = await Promise.all([
      fs.promises.readFile(previewTempPath),
      fs.promises.readFile(cutTempPath),
    ]);
    const base = crypto.randomUUID();
    const outputKey = await putStoredObject('videos', `${base}.webm`, previewBuffer, 'video/webm');
    uploadedKeys.push(outputKey);
    const cutKey = await putStoredObject('videos', `${base}.mp4`, cutBuffer, 'video/mp4');
    uploadedKeys.push(cutKey);

    const pack = await buildPetPack(job.pet_name ?? 'pet', {
      species: job.species,
      actionId: job.action_slug,
      name: job.action_name,
      triggerKey: job.trigger_key,
      cutPath: cutTempPath,
      durationMs: processed.durationMs,
      keyColor: processed.keyColor,
    });
    const packKey = await putStoredObject('packs', `${base}.pet`, pack.buffer, 'application/zip');
    uploadedKeys.push(packKey);

    await execute(
      pool,
      `UPDATE videos
       SET status = 'ready', progress = 100, ready_at = NOW(3),
           output_file = ?, cut_file = ?, pack_file = ?, duration_ms = ?, key_color = ?, error_message = NULL
       WHERE id = ? AND status = 'processing'`,
      [outputKey, cutKey, packKey, processed.durationMs, processed.keyColor, videoId],
    );
  } catch (error) {
    for (const key of uploadedKeys) {
      await deleteStoredObject(key).catch(() => undefined);
    }
    console.error(`[animapet] 视频生成失败 #${videoId}：${safeErrorDetail(error)}`);
    await failUserVideoJob(videoId, safeErrorDetail(error)).catch((err) => {
      console.error(`[animapet] 视频失败退款异常 #${videoId}：`, err instanceof Error ? err.message : err);
    });
  } finally {
    cleanupTempPath(rawTempPath);
    cleanupTempPath(previewTempPath);
    cleanupTempPath(cutTempPath);
  }
}

export function launchUserVideoJob(videoId: number, existingTaskId?: string): void {
  if (activeVideoJobs.has(videoId)) return;
  activeVideoJobs.add(videoId);
  void runVideoJob(videoId, existingTaskId).finally(() => {
    activeVideoJobs.delete(videoId);
  });
}

/* -------------------------------------------------------------------------- */
/* 后台动作测试生成（实际调用百炼，不扣用户积分；与 C 端一致分为首帧 / 视频两步）     */
/* -------------------------------------------------------------------------- */

interface TestJobRow extends Row {
  id: string;
  admin_id: number;
  species: string;
  prompt_snapshot: string | Record<string, unknown>;
  status: 'processing' | 'ready' | 'failed';
  provider_task_id: string | null;
  frame_file: string;
  source_file: string;
  video_file: string;
  cut_file: string;
}

const activeTestJobs = new Set<string>();

function parseSnapshot(value: string | Record<string, unknown>): Record<string, unknown> {
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return value && typeof value === 'object' ? value : {};
}

async function failTestJob(jobId: string, detail: string): Promise<void> {
  await execute(
    pool,
    "UPDATE action_test_jobs SET status = 'failed', progress = 0, error_message = ? WHERE id = ? AND status = 'processing'",
    [detail.slice(0, 500), jobId],
  );
}

async function resolveTestConfig(snapshot: Record<string, unknown>): Promise<BailianConfig> {
  const settings = await getSettings();
  const snapshotBailian = (snapshot.bailian as Record<string, unknown> | undefined) ?? {};
  const liveConfig = getBailianConfig(settings);
  return {
    ...liveConfig,
    imageModel: typeof snapshotBailian.imageModel === 'string' ? snapshotBailian.imageModel : liveConfig.imageModel,
    videoModel: typeof snapshotBailian.videoModel === 'string' ? snapshotBailian.videoModel : liveConfig.videoModel,
    resolution:
      snapshotBailian.resolution === '480P' || snapshotBailian.resolution === '720P' || snapshotBailian.resolution === '1080P'
        ? snapshotBailian.resolution
        : liveConfig.resolution,
    durationSeconds:
      typeof snapshotBailian.durationSeconds === 'number' ? snapshotBailian.durationSeconds : liveConfig.durationSeconds,
    audio: typeof snapshotBailian.audio === 'boolean' ? snapshotBailian.audio : liveConfig.audio,
    promptExtend: typeof snapshotBailian.promptExtend === 'boolean' ? snapshotBailian.promptExtend : liveConfig.promptExtend,
    watermark: typeof snapshotBailian.watermark === 'boolean' ? snapshotBailian.watermark : liveConfig.watermark,
  };
}

/** 测试第一步：用管理员上传的参考照片生成首帧（同步等待，与 C 端“生成首帧”流程一致） */
export async function generateTestFrame(
  jobId: string,
  referenceBuffer: Buffer,
  referenceMime: string,
): Promise<void> {
  const rows = await query<TestJobRow>(pool, 'SELECT * FROM action_test_jobs WHERE id = ? LIMIT 1', [jobId]);
  const job = rows[0];
  if (!job) throw new Error('测试任务不存在');
  const snapshot = parseSnapshot(job.prompt_snapshot);
  try {
    const config = await resolveTestConfig(snapshot);
    assertBailianReady(config);
    const framePrompt = typeof snapshot.framePrompt === 'string' ? snapshot.framePrompt : String(snapshot.composedPromptZh ?? '');
    if (!framePrompt.trim()) throw new Error('测试快照缺少提示词');
    await execute(
      pool,
      "UPDATE action_test_jobs SET progress = 20, error_message = NULL WHERE id = ? AND status = 'processing'",
      [jobId],
    );
    const assets = await generateFrameAssets({
      config,
      referenceBuffer,
      referenceMime,
      prompt: framePrompt,
      category: 'test-jobs',
      sourceFilename: `${job.id}-source.png`,
      previewFilename: `${job.id}-frame.png`,
    });
    await execute(
      pool,
      `UPDATE action_test_jobs
       SET frame_file = ?, source_file = ?, status = 'ready', progress = 100, ready_at = NOW(3), error_message = NULL
       WHERE id = ?`,
      [assets.previewKey, assets.sourceKey, jobId],
    );
  } catch (error) {
    console.error(`[animapet] 测试首帧生成失败 ${jobId}：${safeErrorDetail(error)}`);
    await failTestJob(jobId, safeErrorDetail(error)).catch(() => undefined);
    throw error;
  }
}

/** 测试第二步：基于已生成的首帧异步生成动作视频，轮询百炼并保存测试产物 */
async function runTestVideoJob(jobId: string, existingTaskId?: string): Promise<void> {
  const rows = await query<TestJobRow>(pool, 'SELECT * FROM action_test_jobs WHERE id = ? LIMIT 1', [jobId]);
  const job = rows[0];
  if (!job || job.status !== 'processing') return;
  const snapshot = parseSnapshot(job.prompt_snapshot);
  const previewFilename = `${job.id}-preview.webm`;
  const cutFilename = `${job.id}-cut.mp4`;
  const token = crypto.randomUUID();
  const rawTempPath = makeTempPath(`test-${job.id}-${token}.raw.mp4`);
  const previewTempPath = makeTempPath(`test-${job.id}-${token}.webm`);
  const cutTempPath = makeTempPath(`test-${job.id}-${token}.mp4`);
  const uploadedKeys: string[] = [];

  try {
    if (!job.source_file) throw new Error('缺少首帧源图，请重新生成首帧');
    const config = await resolveTestConfig(snapshot);
    assertBailianReady(config);

    let taskId = existingTaskId ?? job.provider_task_id ?? '';
    if (!taskId) {
      const imageBuffer = await readStoredBuffer(job.source_file);
      const videoPrompt = typeof snapshot.videoPrompt === 'string' ? snapshot.videoPrompt : String(snapshot.composedPromptZh ?? '');
      const negativePrompt =
        typeof snapshot.negativePrompt === 'string' ? snapshot.negativePrompt : String(snapshot.commonNegative ?? '');
      taskId = await createVideoTask({
        config,
        prompt: videoPrompt,
        negativePrompt,
        imageBuffer,
        imageMime: 'image/png',
      });
      await execute(
        pool,
        "UPDATE action_test_jobs SET provider_task_id = ?, progress = 15 WHERE id = ? AND status = 'processing'",
        [taskId, jobId],
      );
    }

    const startedAt = Date.now();
    let videoUrl: string | null = null;
    while (true) {
      await sleep(env.bailianPollIntervalMs);
      if (Date.now() - startedAt > env.bailianPollTimeoutMs) {
        throw new Error('百炼视频任务轮询超时');
      }
      const status = await getVideoTask(config, taskId);
      if (status.state === 'SUCCEEDED') {
        if (!status.videoUrl) throw new Error('百炼视频任务成功但未返回视频地址');
        videoUrl = status.videoUrl;
        break;
      }
      if (status.state === 'FAILED' || status.state === 'CANCELED') {
        throw new Error(`百炼视频任务失败：${status.rawStatus}${status.message ? ` ${status.message}` : ''}`);
      }
      const elapsedSeconds = (Date.now() - startedAt) / 1000;
      await execute(pool, "UPDATE action_test_jobs SET progress = ? WHERE id = ? AND status = 'processing'", [
        Math.round(15 + Math.min(75, elapsedSeconds * 1.8)),
        jobId,
      ]);
    }

    const raw = await downloadRemoteFile(videoUrl);
    await fs.promises.writeFile(rawTempPath, raw);
    const processed = await processGeneratedVideo(rawTempPath, previewTempPath, cutTempPath);
    const [previewBuffer, cutBuffer] = await Promise.all([
      fs.promises.readFile(previewTempPath),
      fs.promises.readFile(cutTempPath),
    ]);
    const videoKey = await putStoredObject('test-jobs', previewFilename, previewBuffer, 'video/webm');
    uploadedKeys.push(videoKey);
    const cutKey = await putStoredObject('test-jobs', cutFilename, cutBuffer, 'video/mp4');
    uploadedKeys.push(cutKey);

    await execute(
      pool,
      `UPDATE action_test_jobs
       SET status = 'ready', progress = 100, ready_at = NOW(3),
           video_file = ?, cut_file = ?, duration_ms = ?, error_message = NULL
       WHERE id = ? AND status = 'processing'`,
      [videoKey, cutKey, processed.durationMs, jobId],
    );
  } catch (error) {
    for (const key of uploadedKeys) {
      await deleteStoredObject(key).catch(() => undefined);
    }
    console.error(`[animapet] 测试视频生成失败 ${jobId}：${safeErrorDetail(error)}`);
    await failTestJob(jobId, safeErrorDetail(error)).catch(() => undefined);
  } finally {
    cleanupTempPath(rawTempPath);
    cleanupTempPath(previewTempPath);
    cleanupTempPath(cutTempPath);
  }
}

export function launchTestVideoJob(jobId: string, existingTaskId?: string): void {
  if (activeTestJobs.has(jobId)) return;
  activeTestJobs.add(jobId);
  void runTestVideoJob(jobId, existingTaskId).finally(() => {
    activeTestJobs.delete(jobId);
  });
}

/* -------------------------------------------------------------------------- */
/* 启动恢复                                                                    */
/* -------------------------------------------------------------------------- */

export async function resumePendingGenerations(): Promise<void> {
  try {
    const videos = await query<Row & { id: number; provider_task_id: string | null }>(
      pool,
      "SELECT id, provider_task_id FROM videos WHERE status = 'processing'",
    );
    for (const row of videos) {
      const id = Number(row.id);
      if (row.provider_task_id) launchUserVideoJob(id, row.provider_task_id);
      else await failUserVideoJob(id, '服务重启导致任务中断，已自动退款');
    }
    const tests = await query<Row & { id: string; provider_task_id: string | null }>(
      pool,
      "SELECT id, provider_task_id FROM action_test_jobs WHERE status = 'processing'",
    );
    for (const row of tests) {
      if (row.provider_task_id) launchTestVideoJob(row.id, row.provider_task_id);
      else await failTestJob(row.id, '服务重启导致测试任务中断，请重新发起测试');
    }
  } catch (error) {
    console.warn('[animapet] 恢复未完成生成任务失败：', error instanceof Error ? error.message : error);
  }
}

/* -------------------------------------------------------------------------- */
/* 用户首帧失败退款                                                             */
/* -------------------------------------------------------------------------- */

export async function failUserFrameJob(frameId: number, detail: string): Promise<void> {
  await withTransaction(async (conn) => {
    const rows = await query<
      Row & { id: number; user_id: number; status: string; credits_cost: number; action_name: string; pet_name: string }
    >(
      conn,
      `SELECT f.id, f.user_id, f.status, f.credits_cost, a.name AS action_name, p.name AS pet_name
       FROM frames f
       JOIN actions a ON a.id = f.action_id
       JOIN pets p ON p.id = f.pet_id
       WHERE f.id = ? FOR UPDATE`,
      [frameId],
    );
    const row = rows[0];
    if (!row || row.status !== 'processing') return;
    await execute(conn, "UPDATE frames SET status = 'failed', error_message = ? WHERE id = ?", [
      detail.slice(0, 500),
      frameId,
    ]);
    const cost = Number(row.credits_cost);
    if (cost > 0) {
      await applyCreditDelta(conn, Number(row.user_id), cost, {
        type: 'refund',
        reason: `首帧生成失败退款 · ${row.action_name}（${row.pet_name}）`,
        refType: 'frame',
        refId: frameId,
      });
    }
  });
}
