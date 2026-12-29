import crypto from 'node:crypto';
import multer from 'multer';
import sharp from 'sharp';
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

