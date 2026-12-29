import path from 'node:path';
import dotenv from 'dotenv';

/** web/server（src 与 dist 均向上两级到 web/server） */
export const SERVER_ROOT = path.resolve(__dirname, '..');
export const WEB_ROOT = path.resolve(SERVER_ROOT, '..');
export const REPO_ROOT = path.resolve(WEB_ROOT, '..');

// 优先读取 web/.env，其次 web/server/.env；不覆盖已存在的环境变量
dotenv.config({ path: path.join(WEB_ROOT, '.env'), quiet: true });
dotenv.config({ path: path.join(SERVER_ROOT, '.env'), quiet: true });

const int = (value: string | undefined, fallback: number): number => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  isProd: process.env.NODE_ENV === 'production',
  port: int(process.env.PORT, 8787),
  mysqlHost: process.env.MYSQL_HOST ?? '127.0.0.1',
  mysqlPort: int(process.env.MYSQL_PORT, 3317),
  mysqlDatabase: process.env.MYSQL_DATABASE ?? 'animapet',
  mysqlUser: process.env.MYSQL_USER ?? 'animapet',
  mysqlPassword: process.env.MYSQL_PASSWORD ?? 'animapet_pass',
  cookieSecure: process.env.COOKIE_SECURE === '1',
  trustProxy: process.env.TRUST_PROXY === '1',
  adminUsername: process.env.ADMIN_USERNAME ?? 'kevin',
  adminPassword: process.env.ADMIN_PASSWORD ?? '26.11&23Admin',
  bootstrapInviteCode: (process.env.BOOTSTRAP_INVITE_CODE ?? '').trim(),
  bailianPollIntervalMs: Math.max(300, int(process.env.BAILIAN_POLL_INTERVAL_MS, 2500)),
  bailianPollTimeoutMs: Math.max(30_000, int(process.env.BAILIAN_POLL_TIMEOUT_MS, 15 * 60 * 1000)),
  bailianRequestTimeoutMs: Math.max(10_000, int(process.env.BAILIAN_REQUEST_TIMEOUT_MS, 180_000)),
  mediaConcurrency: Math.max(1, Math.min(4, int(process.env.MEDIA_CONCURRENCY, 1))),
  ffmpegPath: process.env.FFMPEG_PATH ?? 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH ?? 'ffprobe',
  cosSecretId: (process.env.COS_SECRET_ID ?? '').trim(),
  cosSecretKey: (process.env.COS_SECRET_KEY ?? '').trim(),
  cosRegion: (process.env.COS_REGION ?? 'ap-guangzhou').trim(),
  cosBucket: (process.env.COS_BUCKET ?? '').trim(),
  cosKeyPrefix: (process.env.COS_PREFIX ?? 'animapet/').trim(),
  cosEndpoint: (process.env.COS_ENDPOINT ?? '').trim(),
  cosProtocol: process.env.COS_PROTOCOL === 'http' ? ('http' as const) : ('https' as const),
  // 网页一键更新：app 容器通过挂载的 Unix Socket 调用宿主机 animapet-updater 服务
  updaterSocket: (process.env.UPDATER_SOCKET ?? '/run/animapet-updater/updater.sock').trim(),
  updaterToken: (process.env.UPDATER_TOKEN ?? '').trim(),
};

export const ADMIN_BASE = 'ops-7k3m';

export const UPLOADS_ROOT = path.join(SERVER_ROOT, 'uploads');
export const REFS_DIR = path.join(UPLOADS_ROOT, 'refs');
export const FRAMES_DIR = path.join(UPLOADS_ROOT, 'frames');
export const VIDEOS_DIR = path.join(UPLOADS_ROOT, 'videos');
export const TEST_JOBS_DIR = path.join(UPLOADS_ROOT, 'test-jobs');
export const TMP_DIR = path.join(UPLOADS_ROOT, 'tmp');
export const FIXTURES_DIR = path.join(SERVER_ROOT, 'fixtures');
export const CLIENT_DIST_DIR = path.join(WEB_ROOT, 'client', 'dist');
