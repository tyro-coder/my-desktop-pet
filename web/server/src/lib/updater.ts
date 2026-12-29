import fs from 'node:fs';
import http from 'node:http';
import { env } from '../env';

/**
 * 网页一键更新服务客户端：
 * app 容器通过挂载的 Unix Socket 与宿主机上的 animapet-updater（systemd）通信，
 * 由宿主机更新服务执行 deploy/update.sh（git pull + 备份 + 重建并重启容器）。
 * 未安装更新服务时所有方法都会抛出 UpdaterUnavailableError，后台页面展示安装引导。
 */

export class UpdaterUnavailableError extends Error {
  constructor(message = '更新服务暂不可用') {
    super(message);
    this.name = 'UpdaterUnavailableError';
  }
}

export class UpdaterHttpError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'UpdaterHttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function updaterConfigured(): boolean {
  return Boolean(env.updaterToken && env.updaterSocket && fs.existsSync(env.updaterSocket));
}

export async function updaterRequest<T = unknown>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  timeoutMs = 8000,
): Promise<T> {
  if (!env.updaterToken) {
    throw new UpdaterUnavailableError('尚未配置更新服务令牌');
  }
  if (!env.updaterSocket || !fs.existsSync(env.updaterSocket)) {
    throw new UpdaterUnavailableError('尚未安装或未启动更新服务');
  }

  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finishReject = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const req = http.request(
      {
        socketPath: env.updaterSocket,
        path,
        method,
        headers: {
          'X-Updater-Token': env.updaterToken,
          Accept: 'application/json',
          ...(payload
            ? {
                'Content-Type': 'application/json',
                'Content-Length': String(payload.length),
              }
            : {}),
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > 2 * 1024 * 1024) {
            req.destroy(new Error('更新服务响应过大'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (error) => finishReject(new Error(`读取更新服务响应失败：${error.message}`)));
        res.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks).toString('utf8');
          let data: unknown = null;
          if (text) {
            try {
              data = JSON.parse(text);
            } catch {
              finishReject(new Error('更新服务返回了无法解析的内容'));
              return;
            }
          }
          const status = res.statusCode ?? 502;
          if (status >= 200 && status < 300) {
            settled = true;
            resolve(data as T);
            return;
          }
          const record = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
          const message =
            typeof record.error === 'string'
              ? record.error
              : typeof record.message === 'string'
                ? record.message
                : `更新服务返回异常（${status}）`;
          finishReject(
            new UpdaterHttpError(
              status,
              typeof record.code === 'string' ? record.code : 'UPDATER_ERROR',
              message,
              record.details,
            ),
          );
        });
      },
    );

    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', (error: NodeJS.ErrnoException) => {
      if (error.message === 'timeout') {
        finishReject(new UpdaterHttpError(504, 'UPDATER_TIMEOUT', '更新服务响应超时，请稍后重试'));
        return;
      }
      if (error.code === 'ENOENT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK') {
        finishReject(new UpdaterUnavailableError('无法连接宿主机更新服务'));
        return;
      }
      finishReject(new Error(`调用更新服务失败：${error.message}`));
    });

    if (payload) req.write(payload);
    req.end();
  });
}
