import { env } from '../env';
import { supportsNativeTransparentImage, type BailianConfig } from './prompt-config';

/**
 * 阿里云百炼 / DashScope 模型调用封装：
 * - 首帧：多模态图像编辑（multimodal-generation / generation，enable_interleave=false）
 * - 视频：图生视频异步任务（video-synthesis + /tasks/{task_id} 轮询）
 * API Key 一律从后台 settings 读取，不写入日志或返回给 C 端。
 */

export class BailianApiError extends Error {
  status: number;
  code: string;
  requestId: string | null;
  providerMessage: string;

  constructor(message: string, options: { status?: number; code?: string; requestId?: string | null; providerMessage?: string } = {}) {
    super(message);
    this.name = 'BailianApiError';
    this.status = options.status ?? 502;
    this.code = options.code ?? 'BAILIAN_ERROR';
    this.requestId = options.requestId ?? null;
    this.providerMessage = options.providerMessage ?? message;
  }
}

export function normalizeApiBase(baseUrl: string): string {
  let base = baseUrl.trim().replace(/\/+$/, '');
  if (!/\/api\/v1$/i.test(base)) base = `${base}/api/v1`;
  return base;
}

function authHeaders(apiKey: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
    Accept: 'application/json',
    ...extra,
  };
}

async function parseProviderError(res: Response): Promise<BailianApiError> {
  let code = `HTTP_${res.status}`;
  let message = `HTTP ${res.status}`;
  let requestId: string | null = null;
  try {
    const payload = (await res.json()) as {
      code?: string;
      message?: string;
      request_id?: string;
      error?: { code?: string; message?: string };
    };
    code = payload.error?.code ?? payload.code ?? code;
    message = payload.error?.message ?? payload.message ?? message;
    requestId = payload.request_id ?? null;
  } catch {
    // 响应不是 JSON，保留 HTTP 状态信息
  }
  return new BailianApiError(message, {
    status: res.status,
    code,
    requestId,
    providerMessage: `${message}${requestId ? ` (request_id=${requestId})` : ''}`,
  });
}

async function parseJsonResponse<T>(res: Response): Promise<T> {
  if (!res.ok) throw await parseProviderError(res);
  return (await res.json()) as T;
}

export function assertBailianReady(config: BailianConfig): void {
  if (!config.apiKey || !config.baseUrl) {
    throw new BailianApiError('百炼 API Key 未配置', { status: 503, code: 'BAILIAN_NOT_CONFIGURED' });
  }
}

export interface ImageGenerationInput {
  config: BailianConfig;
  prompt: string;
  imageBuffer: Buffer;
  imageMime: string;
}

/** 首帧图生图：返回模型生成的图片 URL。 */
export async function requestImageGeneration(input: ImageGenerationInput): Promise<string> {
  const { config, prompt, imageBuffer, imageMime } = input;
  assertBailianReady(config);
  const base = normalizeApiBase(config.baseUrl);
  const dataUri = `data:${imageMime};base64,${imageBuffer.toString('base64')}`;
  const nativeTransparent = supportsNativeTransparentImage(config.imageModel);
  const payload = {
    model: config.imageModel,
    input: {
      messages: [
        {
          role: 'user',
          content: [{ image: dataUri }, { text: prompt }],
        },
      ],
    },
    parameters: nativeTransparent
      ? {
          prompt_extend: config.promptExtend,
          watermark: config.watermark,
          n: 1,
          size: '1024*1024',
        }
      : {
          prompt_extend: config.promptExtend,
          watermark: config.watermark,
          n: 1,
          enable_interleave: false,
          size: '1280*1280',
        },
  };

  let res: Response;
  try {
    res = await fetch(`${base}/services/aigc/multimodal-generation/generation`, {
      method: 'POST',
      headers: authHeaders(config.apiKey, { 'Content-Type': 'application/json' }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(env.bailianRequestTimeoutMs),
    });
  } catch (error) {
    throw new BailianApiError(`请求百炼图片生成失败：${(error as Error).message}`, { code: 'NETWORK_ERROR' });
  }

  const data = await parseJsonResponse<{
    code?: string;
    message?: string;
    output?: {
      choices?: { message?: { content?: { image?: string }[] } }[];
      results?: { url?: string }[];
    };
  }>(res);

  if (data.code) {
    throw new BailianApiError(data.message ?? data.code, { code: data.code, providerMessage: `${data.code}: ${data.message ?? ''}` });
  }
  let imageUrl = '';
  for (const choice of data.output?.choices ?? []) {
    for (const item of choice.message?.content ?? []) {
      if (typeof item.image === 'string' && item.image) {
        imageUrl = item.image;
        break;
      }
    }
    if (imageUrl) break;
  }
  if (!imageUrl) {
    imageUrl = data.output?.results?.find((item) => typeof item.url === 'string')?.url ?? '';
  }
  if (!imageUrl) {
    throw new BailianApiError('百炼图片生成未返回图片地址', { code: 'EMPTY_IMAGE_RESPONSE' });
  }
  return imageUrl;
}

export interface VideoTaskInput {
  config: BailianConfig;
  prompt: string;
  negativePrompt: string;
  imageBuffer: Buffer;
  imageMime: string;
}

/** 创建图生视频异步任务，返回任务 ID。 */
export async function createVideoTask(input: VideoTaskInput): Promise<string> {
  const { config, prompt, negativePrompt, imageBuffer, imageMime } = input;
  assertBailianReady(config);
  const base = normalizeApiBase(config.baseUrl);
  const imageUrl = `data:${imageMime};base64,${imageBuffer.toString('base64')}`;
  const payload = {
    model: config.videoModel,
    input: {
      prompt,
      negative_prompt: negativePrompt,
      img_url: imageUrl,
    },
    parameters: {
      resolution: config.resolution,
      duration: config.durationSeconds,
      prompt_extend: config.promptExtend,
      audio: config.audio,
      watermark: config.watermark,
    },
  };

  let res: Response;
  try {
    res = await fetch(`${base}/services/aigc/video-generation/video-synthesis`, {
      method: 'POST',
      headers: authHeaders(config.apiKey, {
        'Content-Type': 'application/json',
        'X-DashScope-Async': 'enable',
      }),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(env.bailianRequestTimeoutMs),
    });
  } catch (error) {
    throw new BailianApiError(`请求百炼视频任务失败：${(error as Error).message}`, { code: 'NETWORK_ERROR' });
  }

  const data = await parseJsonResponse<{
    code?: string;
    message?: string;
    output?: { task_id?: string; task_status?: string };
  }>(res);
  if (data.code) {
    throw new BailianApiError(data.message ?? data.code, { code: data.code, providerMessage: `${data.code}: ${data.message ?? ''}` });
  }
  const taskId = data.output?.task_id ?? '';
  if (!taskId) {
    throw new BailianApiError('百炼视频任务未返回任务 ID', { code: 'EMPTY_TASK_RESPONSE' });
  }
  return taskId;
}

export type VideoTaskState = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'CANCELED';

export interface VideoTaskStatus {
  state: VideoTaskState;
  rawStatus: string;
  videoUrl: string | null;
  message: string | null;
}

export async function getVideoTask(config: BailianConfig, taskId: string): Promise<VideoTaskStatus> {
  assertBailianReady(config);
  const base = normalizeApiBase(config.baseUrl);
  let res: Response;
  try {
    res = await fetch(`${base}/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      headers: authHeaders(config.apiKey),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new BailianApiError(`查询百炼视频任务失败：${(error as Error).message}`, { code: 'NETWORK_ERROR' });
  }
  const data = await parseJsonResponse<{
    code?: string;
    message?: string;
    output?: {
      task_status?: string;
      video_url?: string;
      message?: string;
      code?: string;
      results?: { url?: string }[];
    };
  }>(res);
  if (data.code) {
    throw new BailianApiError(data.message ?? data.code, { code: data.code, providerMessage: `${data.code}: ${data.message ?? ''}` });
  }
  const rawStatus = String(data.output?.task_status ?? 'UNKNOWN').toUpperCase();
  let state: VideoTaskState;
  if (rawStatus === 'PENDING' || rawStatus === 'SUSPENDED') state = 'PENDING';
  else if (rawStatus === 'RUNNING') state = 'RUNNING';
  else if (rawStatus === 'SUCCEEDED' || rawStatus === 'SUCCESS') state = 'SUCCEEDED';
  else if (rawStatus === 'CANCELED' || rawStatus === 'CANCELLED') state = 'CANCELED';
  else state = 'FAILED';
  const videoUrl =
    data.output?.video_url ?? data.output?.results?.find((item) => typeof item.url === 'string')?.url ?? null;
  const message = data.output?.message ?? data.output?.code ?? null;
  return { state, rawStatus, videoUrl: typeof videoUrl === 'string' ? videoUrl : null, message };
}

/** 下载模型返回的临时资源（图片 / 视频）。 */
export async function downloadRemoteFile(url: string, timeoutMs = env.bailianRequestTimeoutMs): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    throw new BailianApiError(`下载生成结果失败：${(error as Error).message}`, { code: 'DOWNLOAD_ERROR' });
  }
  if (!res.ok) {
    throw new BailianApiError(`下载生成结果失败：HTTP ${res.status}`, { status: res.status, code: 'DOWNLOAD_ERROR' });
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length === 0) {
    throw new BailianApiError('生成结果文件为空', { code: 'EMPTY_DOWNLOAD' });
  }
  return buffer;
}
