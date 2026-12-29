import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { ADMIN_BASE, CLIENT_DIST_DIR, env } from './env';
import { ensureFixtures } from './fixtures';
import { attachSession } from './lib/auth';
import { ensureCaptchaColumns } from './lib/captcha';
import { resumePendingGenerations } from './lib/generation';
import { ensureGenerationSchema } from './lib/generation-schema';
import { ah, ApiError, errorHandler } from './lib/http';
import { ensureActionPromptSchema } from './lib/prompt-config';
import { ensureRedeemSchema } from './lib/redeem';
import { ensureReleaseSchema } from './lib/releases';
import { ensureSpeciesSchema } from './lib/species';
import { ensureUploadDirs } from './lib/security';
import { resetTempDir, sendStoredMedia } from './lib/storage';
import { adminRouter } from './routes/admin';
import { authRouter } from './routes/auth';
import { publicRouter } from './routes/public';
import { studioRouter } from './routes/studio';

const app = express();
app.disable('x-powered-by');
if (env.trustProxy) app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(attachSession);

/* ------------------------------- API 路由 --------------------------------- */

app.use('/api', publicRouter);
app.use('/api/auth', authRouter);
// 隐藏后台挂在 studioRouter 之前，避免用户态 requireUser 拦截后台请求
app.use(`/api/${ADMIN_BASE}`, adminRouter);
app.use('/api', studioRouter);

// 私有媒体：参考照片、首帧与后台测试产物需登录用户或管理员会话；
// 配置 COS 后返回 302 跳转到 COS 签名地址，由对象存储直接提供下载流量；未配置时回退本地 uploads。
app.use('/media', (req: Request, res: Response, next: NextFunction) => {
  if (!req.user && !req.admin) {
    res.status(401).json({ error: '请先登录后再访问', code: 'UNAUTHENTICATED' });
    return;
  }
  next();
});
app.get(
  '/media/object',
  ah(async (req, res) => {
    const key = typeof req.query.key === 'string' ? req.query.key.trim() : '';
    if (!key || key.length > 512) throw new ApiError(404, 'FILE_NOT_FOUND', '文件不存在');
    await sendStoredMedia(res, key, {
      expires: 3600,
      cacheControl: 'private, max-age=3600',
    });
  }),
);
app.use('/media', (_req: Request, res: Response) => {
  res.status(404).json({ error: '文件不存在', code: 'NOT_FOUND' });
});

// 未匹配的 API 统一返回 JSON 404，不泄漏内部路由信息
app.use('/api', (_req, res) => {
  res.status(404).json({ error: '接口不存在', code: 'NOT_FOUND' });
});

/* ----------------------------- 静态前端（生产） ----------------------------- */

const indexHtml = path.join(CLIENT_DIST_DIR, 'index.html');
if (fs.existsSync(indexHtml)) {
  app.use(
    express.static(CLIENT_DIST_DIR, {
      index: false,
      maxAge: '1h',
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (/\.(webm|png|jpg|jpeg|webp|svg|woff2?)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'public, max-age=604800');
        }
      },
    }),
  );
  // SPA fallback：首页、/studio、/login、/register 以及受保护的隐藏后台路径共用同一份 index.html
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/media')) {
      next();
      return;
    }
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(indexHtml);
  });
}

app.use(errorHandler);

/* --------------------------------- 启动 ---------------------------------- */

async function bootstrap(): Promise<void> {
  ensureUploadDirs();
  resetTempDir();
  ensureFixtures();
  try {
    await ensureCaptchaColumns();
    await ensureSpeciesSchema();
    await ensureRedeemSchema();
    await ensureGenerationSchema();
    await ensureReleaseSchema();
    await ensureActionPromptSchema();
  } catch (error) {
    console.warn(
      '[animapet] 数据表结构检查失败（如尚未初始化数据库，请先执行 npm run db:seed）：',
      error instanceof Error ? error.message : error,
    );
  }
  const server = app.listen(env.port, () => {
    console.log(`[animapet] API 已启动：http://127.0.0.1:${env.port}（${env.nodeEnv}）`);
    void resumePendingGenerations();
    if (fs.existsSync(indexHtml)) {
      console.log(`[animapet] 已托管前端构建产物：${CLIENT_DIST_DIR}`);
    } else {
      console.log('[animapet] 未发现 client/dist，开发时请访问 Vite 前端 http://localhost:5173');
    }
  });
  server.on('error', (error) => {
    console.error('[animapet] 服务启动失败：', error.message);
    process.exitCode = 1;
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

bootstrap().catch((error) => {
  console.error('[animapet] 启动异常：', error);
  process.exit(1);
});
