export interface User {
  id: number;
  username: string;
  credits: number;
  status: 'active' | 'banned';
  createdAt: string;
}

export interface PublicConfig {
  signupCredits: number;
  inviteRewardCredits: number;
  inviteQuota: number;
  defaultFrameCredits: number;
  defaultVideoCredits: number;
}

export type Species = string;

export interface SpeciesOption {
  key: string;
  label: string;
}

export interface SpeciesListResponse {
  species: SpeciesOption[];
}

export interface PublicAction {
  id: number;
  actionId: string;
  species: Species;
  speciesLabel: string;
  name: string;
  description: string;
  triggerKey: string;
  triggerLabel: string;
  frameCredits: number;
  videoCredits: number;
  posterUrl: string;
  previewUrl: string;
}

export interface Pet {
  id: number;
  name: string;
  species: Species;
  speciesLabel: string;
  refImageUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface Frame {
  id: number;
  petId: number;
  actionId: number;
  fixtureKey: string;
  imageUrl: string;
  creditsCost: number;
  createdAt: string;
}

export interface Video {
  id: number;
  petId: number | null;
  actionId: number | null;
  frameId: number | null;
  status: 'processing' | 'ready' | 'failed';
  progress: number;
  creditsCost: number;
  createdAt: string;
  readyAt: string | null;
  previewUrl: string | null;
  petUrl: string | null;
  petName?: string;
  actionName?: string;
  actionSlug?: string;
  species?: Species;
  speciesLabel?: string;
  fixtureKey?: string;
  durationMs?: number;
  triggerKey?: string;
}

export interface PetResults {
  action: PublicAction;
  frame: Frame | null;
  video: Video | null;
  completedVideo?: Video | null;
}

export interface InviteCodeItem {
  id: number;
  code: string;
  createdAt: string;
  usedAt: string | null;
  usedBy: string | null;
  status: 'unused' | 'used';
}

export interface InvitesResponse {
  quota: number;
  usedQuota: number;
  remaining: number;
  rewardPerInvite: number;
  codes: InviteCodeItem[];
}

export interface LedgerEntry {
  id: number;
  delta: number;
  balanceAfter: number;
  type: string;
  reason: string;
  createdAt: string;
}

export interface LedgerResponse {
  credits: number;
  ledger: LedgerEntry[];
}

export interface CaptchaPayload {
  token: string;
  bg: string;
  piece: string;
  width: number;
  height: number;
  pieceSize: number;
  pieceY: number;
  expiresIn: number;
}

export interface PublicRelease {
  platform: 'mac' | 'win';
  version: string;
  downloadUrl: string;
  notes: string;
  publishedAt: string | null;
}

export interface DownloadsResponse {
  downloads: {
    mac: PublicRelease | null;
    win: PublicRelease | null;
  };
}

export interface AuthResponse {
  user: User;
  config: PublicConfig;
}

export class ApiError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  signal?: AbortSignal;
}

async function parseError(res: Response): Promise<ApiError> {
  let payload: { code?: string; error?: string; details?: Record<string, unknown> } | null = null;
  try {
    if ((res.headers.get('content-type') || '').includes('application/json')) {
      payload = await res.json();
    }
  } catch {
    payload = null;
  }
  return new ApiError(
    res.status,
    payload?.code ?? 'HTTP_ERROR',
    payload?.error ?? `请求失败（${res.status}）`,
    payload?.details,
  );
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, formData, signal } = options;
  const headers: Record<string, string> = {};
  let payload: BodyInit | undefined;
  if (formData) {
    payload = formData;
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: payload,
      credentials: 'include',
      signal,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiError(0, 'NETWORK', '网络连接失败，请检查网络后再试');
  }

  if (!res.ok) throw await parseError(res);
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) return (await res.json()) as T;
  return (await res.blob()) as unknown as T;
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      // 忽略解码失败，退回 ASCII 文件名
    }
  }
  const ascii = /filename="?([^";]+)"?/i.exec(header);
  return ascii?.[1] ?? fallback;
}

/** 通过 Blob 下载受保护的文件（携带会话 Cookie，可读取错误信息） */
export async function downloadFile(path: string, fallbackName: string): Promise<string> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'include' });
  } catch {
    throw new ApiError(0, 'NETWORK', '网络连接失败，请稍后再试');
  }
  if (!res.ok) throw await parseError(res);
  const blob = await res.blob();
  const filename = filenameFromDisposition(res.headers.get('content-disposition'), fallbackName);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  return filename;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 退回到 execCommand
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function speciesLabel(species: Species): string {
  if (species === 'cat') return '猫';
  if (species === 'dog') return '狗';
  return species;
}
