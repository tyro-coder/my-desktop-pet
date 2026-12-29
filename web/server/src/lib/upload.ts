import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import sharp from 'sharp';
import { TMP_DIR } from '../env';
import { ApiError } from './http';

const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const uploadSingleImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 8 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_MIME.has(file.mimetype)) {
      cb(new ApiError(400, 'IMAGE_TYPE', '仅支持 JPG、PNG 或 WebP 格式的宠物照片'));
      return;
    }
    cb(null, true);
  },
}).single('image');

/**
 * 校验并处理参考照片：自动转正、居中主体裁切为 900×900 JPEG（去除 EXIF 等隐私信息）。
 * 每只宠物只保存这一张参考图，文件名使用随机 UUID。
 */
export async function processReferenceImage(buffer: Buffer): Promise<{ filename: string; data: Buffer }> {
  try {
    const image = sharp(buffer, { failOn: 'error', limitInputPixels: 40_000_000 });
    const meta = await image.metadata();
    if (!meta.width || !meta.height) {
      throw new ApiError(400, 'IMAGE_INVALID', '照片无法读取，请换一张试试');
    }
    if (Math.min(meta.width, meta.height) < 160) {
      throw new ApiError(400, 'IMAGE_TOO_SMALL', '照片分辨率太低，请上传更清晰的宠物照片');
    }
    const data = await image
      .rotate()
      .resize(900, 900, { fit: 'cover', position: sharp.strategy.attention })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer();
    return { filename: `${crypto.randomUUID()}.jpg`, data };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(400, 'IMAGE_INVALID', '照片解析失败，请上传 JPG、PNG 或 WebP 格式的有效图片');
  }
}
export const INSTALLER_MAX_BYTES = 500 * 1024 * 1024;
const INSTALLER_EXTENSIONS = new Set(['.dmg', '.pkg', '.msi', '.exe', '.zip', '.appimage', '.deb']);

/** 兼容 multipart 上传时中文文件名按 latin1 传入的情况 */
export function decodeUploadedFilename(name: string): string {
  if (!name) return 'installer';
  // 浏览器/HTTP multipart 可能把 UTF-8 文件名字节按 latin1 解码成 é¡µè¡¨ 之类字符；
  // 如果已经是真正的 Unicode（存在 > 0xFF 的字符）则直接使用。
  if ([...name].some((ch) => (ch.codePointAt(0) ?? 0) > 0xff)) return name;
  try {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    return decoded.includes('\ufffd') ? name : decoded;
  } catch {
    return name;
  }
}

/** 后台上传桌面端安装包：先落临时磁盘，路由再流式上传到 COS / 本地存储后删除临时文件 */
export const uploadInstallerFile = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(TMP_DIR, { recursive: true });
      cb(null, TMP_DIR);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '');
      cb(null, `installer-${crypto.randomUUID()}${ext}`);
    },
  }),
  limits: { fileSize: INSTALLER_MAX_BYTES, files: 1, fields: 12 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (!INSTALLER_EXTENSIONS.has(ext)) {
      cb(new ApiError(400, 'INSTALLER_TYPE', '仅支持 dmg / pkg / msi / exe / zip / AppImage / deb 安装包'));
      return;
    }
    cb(null, true);
  },
}).single('file');
