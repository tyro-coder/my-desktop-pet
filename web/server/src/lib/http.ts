import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError, type ZodTypeAny, type z } from 'zod';

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/** 包装异步路由，把 rejection 交给统一错误处理 */
export function ah(
  fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown,
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
}

export function parseWith<S extends ZodTypeAny>(schema: S, input: unknown): z.infer<S> {
  const result = schema.safeParse(input);
  if (!result.success) {
    const issue = result.error.issues[0];
    const message = issue?.message || '提交的内容不符合要求';
    throw new ApiError(400, 'VALIDATION', message);
  }
  return result.data;
}

export function parseId(value: unknown, label = 'ID'): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0 || id > Number.MAX_SAFE_INTEGER) {
    throw new ApiError(400, 'BAD_ID', `${label} 不正确`);
  }
  return id;
}

export function formatZodError(error: ZodError): string {
  return error.issues[0]?.message ?? '提交的内容不符合要求';
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;

  if (error instanceof ApiError) {
    res.status(error.status).json({
      error: error.message,
      code: error.code,
      ...(error.details !== undefined ? { details: error.details } : {}),
    });
    return;
  }

  // multer 上传错误
  const multerErr = error as { code?: string; name?: string; status?: number; type?: string };
  if (multerErr?.name === 'MulterError') {
    const isReleaseUpload = req.path.includes('/releases/');
    const map: Record<string, { status: number; message: string }> = isReleaseUpload
      ? {
          LIMIT_FILE_SIZE: { status: 413, message: '安装包不能超过 500MB，请压缩或拆分后再上传' },
          LIMIT_UNEXPECTED_FILE: { status: 400, message: '一次只能上传一个安装包文件' },
          LIMIT_FILE_COUNT: { status: 400, message: '一次只能上传一个安装包文件' },
        }
      : {
          LIMIT_FILE_SIZE: { status: 413, message: '照片不能超过 8MB，请压缩后再试' },
          LIMIT_UNEXPECTED_FILE: { status: 400, message: '一次只能上传一张参考照片' },
          LIMIT_FILE_COUNT: { status: 400, message: '一次只能上传一张参考照片' },
        };
    const hit =
      map[multerErr.code ?? ''] ?? {
        status: 400,
        message: isReleaseUpload ? '安装包上传失败，请重试' : '照片上传失败，请重试',
      };
    res.status(hit.status).json({ error: hit.message, code: isReleaseUpload ? 'INSTALLER_UPLOAD_FAILED' : 'UPLOAD_FAILED' });
    return;
  }

  // JSON 解析失败
  if (multerErr?.type === 'entity.parse.failed' || multerErr?.status === 400) {
    res.status(400).json({ error: '请求格式不正确', code: 'BAD_REQUEST' });
    return;
  }
  if (multerErr?.type === 'entity.too.large') {
    res.status(413).json({ error: '请求内容过大', code: 'TOO_LARGE' });
    return;
  }

  // 静态文件 404 等带 status 的错误
  if (typeof multerErr?.status === 'number' && multerErr.status >= 400 && multerErr.status < 500) {
    if (req.path.startsWith('/api/')) {
      res.status(multerErr.status).json({ error: '资源不存在', code: 'NOT_FOUND' });
    } else {
      res.status(multerErr.status).type('text/plain').send('Not Found');
    }
    return;
  }

  // MySQL 唯一键冲突（如并发注册同名账号）
  if ((error as { code?: string })?.code === 'ER_DUP_ENTRY') {
    res.status(409).json({ error: '记录已存在，请刷新后重试', code: 'CONFLICT' });
    return;
  }

  if ((error as { code?: string })?.code?.startsWith('ER_')) {
    console.error('[mysql]', error);
    res.status(500).json({ error: '数据服务暂时不可用，请稍后再试', code: 'DB_ERROR' });
    return;
  }

  console.error('[server]', error);
  res.status(500).json({ error: '服务器开小差了，请稍后再试', code: 'INTERNAL' });
}
