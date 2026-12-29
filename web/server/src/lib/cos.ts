import COS from 'cos-nodejs-sdk-v5';
import { env } from '../env';

/**
 * 腾讯云对象存储 COS 配置来自环境变量（.env / 容器 env_file）：
 *   COS_SECRET_ID / COS_SECRET_KEY / COS_REGION / COS_BUCKET / COS_PREFIX
 * 可选：COS_ENDPOINT / COS_PROTOCOL（仅私有化或本地测试环境）。
 * 未配置完整凭证时自动回退本地 server/uploads。
 */

export const COS_DEFAULTS = {
  region: 'ap-guangzhou',
  keyPrefix: 'animapet/',
  protocol: 'https' as 'https' | 'http',
} as const;

export interface CosConfig {
  secretId: string;
  secretKey: string;
  region: string;
  bucket: string;
  keyPrefix: string;
  endpoint: string;
  protocol: 'https' | 'http';
}

export function normalizeCosPrefix(input: string): string {
  let prefix = input.trim().replace(/^\/+/, '');
  if (!prefix) return '';
  if (!prefix.endsWith('/')) prefix += '/';
  return prefix;
}

export function getCosConfig(): CosConfig {
  return {
    secretId: env.cosSecretId,
    secretKey: env.cosSecretKey,
    region: env.cosRegion || COS_DEFAULTS.region,
    bucket: env.cosBucket,
    keyPrefix: normalizeCosPrefix(env.cosKeyPrefix),
    endpoint: env.cosEndpoint,
    protocol: env.cosProtocol,
  };
}

export function isCosConfigured(config: CosConfig = getCosConfig()): boolean {
  return Boolean(config.secretId && config.secretKey && config.region && config.bucket);
}

const clientCache = new Map<string, COS>();

export function getCosClient(config: CosConfig = getCosConfig()): COS {
  const cacheKey = [
    config.secretId,
    config.secretKey,
    config.region,
    config.bucket,
    config.endpoint,
    config.protocol,
  ].join('|');
  const cached = clientCache.get(cacheKey);
  if (cached) return cached;
  if (clientCache.size > 8) clientCache.clear();
  const options: ConstructorParameters<typeof COS>[0] = {
    SecretId: config.secretId,
    SecretKey: config.secretKey,
    Protocol: config.protocol,
    Timeout: 180_000,
    FileParallelLimit: 1,
    ChunkParallelLimit: 1,
  };
  // 私有化 / 本地模拟 COS 时允许指定自定义请求域名；腾讯云公有云保持默认虚拟主机域名
  if (config.endpoint) {
    options.Domain = config.endpoint;
    options.CompatibilityMode = true;
  }
  const client = new COS(options);
  clientCache.set(cacheKey, client);
  return client;
}
