import type { Row } from '../db';
import { FIXTURE_KEYS, fixtureDemoUrls, type FixtureKey, type Species } from '../fixtures';
import { triggerLabel } from './petpack';
import { fallbackSpeciesLabel } from './species';

export interface UserRow extends Row {
  id: number;
  username: string;
  password_hash: string;
  credits: number;
  status: 'active' | 'banned';
  invited_by_user_id: number | null;
  invite_code_used: string | null;
  created_at: Date;
  updated_at: Date;
  last_login_at: Date | null;
}

export function serializeUser(row: UserRow) {
  return {
    id: Number(row.id),
    username: row.username,
    credits: Number(row.credits),
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

export interface ActionRow extends Row {
  id: number;
  species: string;
  fixture_species: Species;
  action_id: string;
  name: string;
  description: string;
  prompt_zh: string;
  trigger_key: string;
  fixture_key: string;
  frame_credits: number;
  video_credits: number;
  status: 'draft' | 'published';
  sort_order: number;
  created_at: Date;
  updated_at: Date;
  frame_count?: number;
  video_count?: number;
}

/** 面向普通用户的动作信息：不暴露提示词与价格以外的运营字段 */
export function serializePublicAction(row: ActionRow, speciesLabels: Record<string, string> = {}) {
  const fixtureSpecies: Species = row.species === 'dog' ? 'dog' : 'cat';
  const fixtureKey: FixtureKey = (FIXTURE_KEYS as string[]).includes(row.fixture_key)
    ? (row.fixture_key as FixtureKey)
    : 'nest';
  const urls = fixtureDemoUrls(fixtureSpecies, fixtureKey);
  return {
    id: Number(row.id),
    actionId: row.action_id,
    species: row.species,
    speciesLabel: speciesLabels[row.species] ?? fallbackSpeciesLabel(row.species),
    name: row.name,
    description: row.description,
    triggerKey: row.trigger_key,
    triggerLabel: triggerLabel(row.trigger_key),
    frameCredits: Number(row.frame_credits),
    videoCredits: Number(row.video_credits),
    posterUrl: urls.posterUrl,
    previewUrl: urls.previewUrl,
  };
}

export function serializeAdminAction(row: ActionRow, speciesLabels: Record<string, string> = {}) {
  return {
    id: Number(row.id),
    actionId: row.action_id,
    species: row.species,
    speciesLabel: speciesLabels[row.species] ?? fallbackSpeciesLabel(row.species),
    fixtureSpecies: row.fixture_species ?? (row.species === 'dog' ? 'dog' : 'cat'),
    name: row.name,
    description: row.description,
    promptZh: row.prompt_zh,
    triggerKey: row.trigger_key,
    triggerLabel: triggerLabel(row.trigger_key),
    fixtureKey: row.fixture_key,
    frameCredits: Number(row.frame_credits),
    videoCredits: Number(row.video_credits),
    status: row.status,
    sortOrder: Number(row.sort_order),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    frameCount: Number(row.frame_count ?? 0),
    videoCount: Number(row.video_count ?? 0),
  };
}
