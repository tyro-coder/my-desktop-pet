import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import { TMP_DIR, UPLOADS_ROOT } from '../env';
import { getCosClient, getCosConfig, isCosConfigured } from './cos';
import { ApiError } from './http';

/**
 * 统一对象存储层：
 * - 配置 COS 后：上传 / 读取 / 删除 / 签名下载全部走腾讯云 COS；
 * - 未配置 COS 时：回退本地 server/uploads 目录（兼容本地开发与旧数据）；
 * - 数据库保存完整对象 Key，因此之后切换 COS 前缀或本地回退都不会破坏旧记录。
 */

export type StorageCategory = 'refs' | 'frames' | 'videos' | 'packs' | 'test-jobs' | 'installers';

const ALLOWED_CATEGORIES: StorageCategory[] = ['refs', 'frames', 'videos', 'packs', 'test-jobs', 'installers'];
const SAFE_FILENAME = /^[A-Za-z0-9._-]+$/;

function assertCategory(category: string): asserts category is StorageCategory {
  if (!(ALLOWED_CATEGORIES as string[]).includes(category)) {
    throw new Error(`不支持的存储分类：${category}`);
  }
}

export function safeStoredFilename(filename: string): string {
  const base = path.basename(filename);
  if (!base || !SAFE_FILENAME.test(base) || base === '.' || base === '..') {
    throw new Error('非法的对象文件名');
  }
  return base;
}

function safeLocalKeyPath(key: string): string | null {
  if (!key || key.includes('\0') || key.includes('\\')) return null;
  const normalized = key.replace(/^\/+/, '');
  const parts = normalized.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  const root = path.resolve(UPLOADS_ROOT);
  const target = path.resolve(root, normalized);
  if (!target.startsWith(`${root}${path.sep}`)) return null;
  return target;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const status = Number((error as { statusCode?: number }).statusCode ?? (error as { status?: number }).status ?? 0);
  const code = String((error as { code?: string }).code ?? '');
  return status === 404 || code === 'NoSuchKey';
}

function logStorageError(action: string, error: unknown): void {
  const status = Number((error as { statusCode?: number })?.statusCode ?? 0);
  const code = String((error as { code?: string })?.code ?? '');
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[animapet][cos] ${action} 失败${status ? `（HTTP ${status}）` : ''}${code ? ` ${code}` : ''}：${message.slice(0, 300)}`);
}

export function getStoredLocalPath(key: string): string | null {
  const target = safeLocalKeyPath(key);
  if (!target) return null;
  return fs.existsSync(target) ? target : null;
}

export async function putStoredObject(
  category: StorageCategory,
  filename: string,
  data: Buffer | string,
  contentType: string,
): Promise<string> {
  assertCategory(category);
  const safeName = safeStoredFilename(filename);
  const body = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const config = getCosConfig();

  if (isCosConfigured(config)) {
    const key = `${config.keyPrefix}${category}/${safeName}`;
    try {
      const client = getCosClient(config);
      await client.putObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
      });
      return key;
    } catch (error) {
      logStorageError(`上传 ${key}`, error);
      throw new ApiError(502, 'STORAGE_ERROR', '对象存储服务暂时不可用，请稍后重试');
    }
  }

  const key = `${category}/${safeName}`;
  const target = safeLocalKeyPath(key);
  if (!target) throw new Error('非法的本地存储路径');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await fs.promises.writeFile(target, body);
  return key;
}

/** 将本地磁盘文件流式上传到 COS（用于较大的桌面端安装包，避免整文件读入内存） */
export async function putStoredFileFromPath(
  category: StorageCategory,
  filename: string,
  sourcePath: string,
  contentType: string,
): Promise<string> {
  assertCategory(category);
  const safeName = safeStoredFilename(filename);
  const config = getCosConfig();

  if (isCosConfigured(config)) {
    const key = `${config.keyPrefix}${category}/${safeName}`;
    const stat = fs.statSync(sourcePath);
    try {
      const client = getCosClient(config);
      await client.putObject({
        Bucket: config.bucket,
        Region: config.region,
        Key: key,
        Body: fs.createReadStream(sourcePath),
        ContentType: contentType,
        ContentLength: stat.size,
      });
      return key;
    } catch (error) {
      logStorageError(`上传 ${key}`, error);
      throw new ApiError(502, 'STORAGE_ERROR', '对象存储服务暂时不可用，请稍后重试');
    }
  }

  const key = `${category}/${safeName}`;
  const target = safeLocalKeyPath(key);
  if (!target) throw new Error('非法的本地存储路径');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  await fs.promises.copyFile(sourcePath, target);
  return key;
}

export async function deleteStoredObject(key: string | null | undefined): Promise<void> {
  if (!key) return;
  const local = safeLocalKeyPath(key);
  if (local) {
    try {
      if (fs.existsSync(local)) await fs.promises.unlink(local);
    } catch {
      // 忽略本地清理失败
    }
  }
  const config = getCosConfig();
  if (!isCosConfigured(config)) return;
  try {
    const client = getCosClient(config);
    await client.deleteObject({ Bucket: config.bucket, Region: config.region, Key: key });
  } catch (error) {
    if (!isNotFoundError(error)) logStorageError(`删除 ${key}`, error);
  }
}

export async function readStoredBuffer(key: string): Promise<Buffer> {
  if (!key) throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
  const local = getStoredLocalPath(key);
  if (local) return fs.promises.readFile(local);

  const config = getCosConfig();
  if (!isCosConfigured(config)) {
    throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
  }
  try {
    const client = getCosClient(config);
    const result = await client.getObject({ Bucket: config.bucket, Region: config.region, Key: key });
    return Buffer.isBuffer(result.Body) ? result.Body : Buffer.from(result.Body);
  } catch (error) {
    if (isNotFoundError(error)) throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
    logStorageError(`读取 ${key}`, error);
    throw new ApiError(502, 'STORAGE_ERROR', '对象存储服务暂时不可用，请稍后重试');
  }
}

export interface SignedUrlOptions {
  expires?: number;
  responseContentDisposition?: string;
  responseContentType?: string;
}

export async function getStoredSignedUrl(key: string, options: SignedUrlOptions = {}): Promise<string | null> {
  if (!key) return null;
  if (getStoredLocalPath(key)) return null;
  const config = getCosConfig();
  if (!isCosConfigured(config)) return null;
  const client = getCosClient(config);
  const query: Record<string, string> = {};
  if (options.responseContentDisposition) {
    query['response-content-disposition'] = options.responseContentDisposition;
  }
  if (options.responseContentType) {
    query['response-content-type'] = options.responseContentType;
  }
  return client.getObjectUrl({
    Bucket: config.bucket,
    Region: config.region,
    Key: key,
    Sign: true,
    Method: 'GET',
    Expires: options.expires ?? 600,
    ...(Object.keys(query).length > 0 ? { Query: query } : {}),
  });
}

export function storedMediaUrl(key: string | null | undefined): string {
  return key ? `/media/object?key=${encodeURIComponent(key)}` : '';
}

export function guessContentTypeFromKey(key: string): string {
  const ext = path.extname(key).toLowerCase();
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.png':
      return 'image/png';
    case '.webp':
      return 'image/webp';
    case '.mp4':
      return 'video/mp4';
    case '.webm':
      return 'video/webm';
    case '.zip':
    case '.pet':
      return 'application/zip';
    default:
      return 'application/octet-stream';
  }
}

export interface StoredMediaOptions {
  contentType?: string;
  disposition?: string;
  cacheControl?: string;
  expires?: number;
  acceptRangesNone?: boolean;
}

/**
 * 输出受保护媒体：本地回退直接流式返回；COS 模式重定向到带签名的 COS 下载地址（由 COS 直接向浏览器提供流量）。
 */
export async function sendStoredMedia(
  res: Response,
  key: string,
  options: StoredMediaOptions = {},
): Promise<void> {
  if (!key) throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
  const contentType = options.contentType ?? guessContentTypeFromKey(key);
  const local = getStoredLocalPath(key);
  if (local) {
    const stat = fs.statSync(local);
    res.status(200);
    res.setHeader('Content-Type', contentType);
    if (options.disposition) res.setHeader('Content-Disposition', options.disposition);
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Cache-Control', options.cacheControl ?? 'private, no-store, max-age=0');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (options.acceptRangesNone) res.setHeader('Accept-Ranges', 'none');
    fs.createReadStream(local)
      .on('error', () => res.destroy())
      .pipe(res);
    return;
  }

  const url = await getStoredSignedUrl(key, {
    expires: options.expires ?? 600,
    responseContentDisposition: options.disposition,
    responseContentType: contentType,
  });
  if (!url) throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
  res.setHeader('Cache-Control', options.cacheControl ?? 'private, no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (options.acceptRangesNone) res.setHeader('Accept-Ranges', 'none');
  res.redirect(302, url);
}

export function makeTempPath(filename?: string): string {
  const name = filename ? safeStoredFilename(filename) : crypto.randomUUID();
  fs.mkdirSync(TMP_DIR, { recursive: true });
  return path.join(TMP_DIR, name);
}

export function cleanupTempPath(filePath: string | null | undefined): void {
  if (!filePath) return;
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // 忽略临时文件清理失败
  }
}

export function resetTempDir(): void {
  try {
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  } catch {
    // 忽略
  }
  fs.mkdirSync(TMP_DIR, { recursive: true });
}
