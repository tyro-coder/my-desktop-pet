import crypto from 'node:crypto';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { FRAMES_DIR, REFS_DIR, TEST_JOBS_DIR, TMP_DIR, UPLOADS_ROOT, VIDEOS_DIR } from '../env';

const scryptAsync = promisify(crypto.scrypt) as (
  password: crypto.BinaryLike,
  salt: crypto.BinaryLike,
  keylen: number,
  options: crypto.ScryptOptions,
) => Promise<Buffer>;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await scryptAsync(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'hex');
    const expected = Buffer.from(parts[5], 'hex');
    if (!Number.isFinite(N) || !Number.isFinite(r) || !Number.isFinite(p) || expected.length === 0) {
      return false;
    }
    const derived = await scryptAsync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: 64 * 1024 * 1024,
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/** 对邀请码 / 兑换码这类短码生成：去掉易混淆字符 I O 0 1 */
const CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

export function randomCode(length = 4): string {
  let out = '';
  const bytes = crypto.randomBytes(length * 2);
  for (let i = 0; i < length; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

/** 形如 AP-7K4M-9QX2 的一次性邀请码 */
export function generateInviteCode(): string {
  return `AP-${randomCode(4)}-${randomCode(4)}`;
}

/** 形如 RC-7K4M-9QX2-3NPT 的一次性积分兑换码（12 位随机，约 60 bit） */
export function generateRedeemCode(): string {
  return `RC-${randomCode(4)}-${randomCode(4)}-${randomCode(4)}`;
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function hashSessionToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function safeUnlink(filePath: string): void {
  fs.promises.unlink(filePath).catch(() => undefined);
}

export function ensureUploadDirs(): void {
  for (const dir of [UPLOADS_ROOT, REFS_DIR, FRAMES_DIR, VIDEOS_DIR, TEST_JOBS_DIR, TMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function frameImagePath(file: string): string {
  return path.join(FRAMES_DIR, path.basename(file));
}

export function refImagePath(file: string): string {
  return path.join(REFS_DIR, path.basename(file));
}

export function videoPreviewPath(file: string): string {
  return path.join(VIDEOS_DIR, path.basename(file));
}

export function videoCutPath(file: string): string {
  return path.join(VIDEOS_DIR, path.basename(file));
}

export function testJobPath(file: string): string {
  return path.join(TEST_JOBS_DIR, path.basename(file));
}
