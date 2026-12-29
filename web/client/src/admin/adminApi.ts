import { api, ApiError } from '../lib/api';

export interface AdminInfo {
  id: number;
  username: string;
}

type CallOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
};

/** 隐藏后台接口统一走 /api/ops-7k3m 前缀 */
export function opsApi<T>(path: string, options: CallOptions = {}): Promise<T> {
  return api<T>(`/api/ops-7k3m${path}`, options);
}

export function isUnauthorized(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

export function errorMessage(error: unknown, fallback = '操作失败，请稍后重试'): string {
  return error instanceof Error ? error.message : fallback;
}

export type Species = string;
export type FixtureSpecies = 'cat' | 'dog';

export interface TriggerOption {
  value: string;
  label: string;
  hint: string;
}

export interface FixtureOption {
  key: string;
  label: string;
  hint: string;
  durationMs: number;
  posterUrl: string;
  previewUrl: string;
}

export interface FixtureGroup {
  species: FixtureSpecies;
  options: FixtureOption[];
}

export interface AdminAction {
  id: number;
  actionId: string;
  species: Species;
  speciesLabel: string;
  fixtureSpecies: FixtureSpecies;
  name: string;
  description: string;
  promptZh: string;
  triggerKey: string;
  triggerLabel: string;
  fixtureKey: string;
  frameCredits: number;
  videoCredits: number;
  status: 'draft' | 'published';
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
  frameCount: number;
  videoCount: number;
}

export interface SpeciesOptionItem {
  value: string;
  label: string;
  status: 'active' | 'disabled';
}

export interface ActionsResponse {
  actions: AdminAction[];
  triggerOptions: TriggerOption[];
  fixtureOptions: FixtureGroup[];
  fixtureKeys: string[];
  speciesOptions: SpeciesOptionItem[];
  defaultCredits: {
    frame: number;
    video: number;
  };
}

export interface CreditsConfig {
  defaultFrameCredits: number;
  defaultVideoCredits: number;
  signupCredits: number;
  inviteRewardCredits: number;
  inviteQuota: number;
}

export interface CreditsConfigResponse {
  config: CreditsConfig;
  actionCount: number;
  publishedActionCount: number;
  actionsUpdated?: number;
}

export interface BailianConfigResponse {
  baseUrl: string;
  apiKeyConfigured: boolean;
  apiKeyMasked: string | null;
  imageModel: string;
  videoModel: string;
  resolution: '480P' | '720P' | '1080P';
  durationSeconds: number;
  audio: boolean;
  promptExtend: boolean;
  watermark: boolean;
}

export interface CommonPromptsResponse {
  video: string;
  negative: string;
}

export interface AiConfigResponse {
  bailian: BailianConfigResponse;
  prompts: CommonPromptsResponse;
}

export interface TestJob {
  id: string;
  status: 'processing' | 'ready' | 'failed';
  progress: number;
  species: Species;
  name: string;
  actionId: string;
  frameReady: boolean;
  frameUrl: string | null;
  videoStatus: 'idle' | 'processing' | 'ready' | 'failed';
  videoUrl: string | null;
  durationMs: number | null;
  promptSnapshot: Record<string, unknown>;
  errorMessage?: string | null;
  failureStage?: 'frame' | 'video' | null;
  createdAt: string;
  readyAt: string | null;
}

export interface AdminUserRow {
  id: number;
  username: string;
  credits: number;
  status: 'active' | 'banned';
  createdAt: string;
  lastLoginAt: string | null;
  inviteCodeUsed: string | null;
  invitedBy: string | null;
  petCount: number;
  frameCount: number;
  videoCount: number;
}

export interface AdminLedgerItem {
  id: number;
  delta: number;
  balanceAfter: number;
  type: string;
  reason: string;
  createdAt: string;
}

export interface AdminUserPet {
  id: number;
  name: string;
  species: Species;
  speciesLabel: string;
  refImageUrl: string;
  createdAt: string;
}

export interface AdminUserInvite {
  id: number;
  code: string;
  createdAt: string;
  usedAt: string | null;
  usedBy: string | null;
}

export interface UsersListResponse {
  items: AdminUserRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface UserDetailResponse {
  user: AdminUserRow;
  ledger: AdminLedgerItem[];
  pets: AdminUserPet[];
  inviteCodes: AdminUserInvite[];
}

export interface AdminInviteItem {
  id: number;
  code: string;
  createdBy: 'user' | 'admin';
  createdAt: string;
  usedAt: string | null;
  ownerUserId: number | null;
  owner: string | null;
  usedBy: string | null;
  status: 'used' | 'unused';
}

export interface InvitesListResponse {
  items: AdminInviteItem[];
  summary: {
    total: number;
    used: number;
    unused: number;
    unusedSystem: number;
    quotaPerUser: number;
    rewardPerInvite: number;
  };
}

export interface OverviewResponse {
  stats: {
    users: number;
    activeUsers: number;
    bannedUsers: number;
    creditsInCirculation: number;
    pets: number;
    frames: number;
    videos: number;
    videosReady: number;
    videosProcessing: number;
    actionsPublished: number;
    actionsTotal: number;
    creditsSpent: number;
    creditsGranted: number;
    invitesTotal: number;
    invitesUsed: number;
    invitesUnusedSystem: number;
  };
  recentUsers: {
    id: number;
    username: string;
    credits: number;
    status: 'active' | 'banned';
    createdAt: string;
  }[];
  recentLedger: {
    id: number;
    username: string;
    delta: number;
    type: string;
    reason: string;
    createdAt: string;
  }[];
  settings: {
    signupCredits: number;
    inviteRewardCredits: number;
    inviteQuota: number;
    defaultFrameCredits: number;
    defaultVideoCredits: number;
  };
}
