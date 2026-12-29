import type { Row } from '../db';

export interface VideoRowLike extends Row {
  id: number | string;
  user_id: number | string;
  pet_id: number | string;
  action_id: number | string;
  frame_id: number | string;
  fixture_key?: string;
  status: 'processing' | 'ready' | 'failed';
  progress?: number;
  output_file?: string;
  cut_file?: string;
  duration_ms?: number | null;
  key_color?: string;
  error_message?: string | null;
  credits_cost: number;
  created_at: Date;
  ready_at: Date | null;
  elapsed_us?: number | string;
  pet_name?: string;
  action_name?: string;
  action_slug?: string;
  species?: string;
  species_label?: string;
  fixture_species?: string;
  trigger_key?: string;
}

export interface SerializedVideo {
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
  species?: string;
  speciesLabel?: string;
  durationMs?: number;
  triggerKey?: string;
}

export function serializeVideo(row: VideoRowLike): SerializedVideo {
  const ready = row.status === 'ready';
  const progress =
    row.status === 'ready'
      ? 100
      : row.status === 'processing'
        ? Math.max(0, Math.min(99, Number(row.progress ?? 0)))
        : 0;
  return {
    id: Number(row.id),
    petId: row.pet_id != null ? Number(row.pet_id) : null,
    actionId: row.action_id != null ? Number(row.action_id) : null,
    frameId: row.frame_id != null ? Number(row.frame_id) : null,
    status: row.status,
    progress,
    creditsCost: Number(row.credits_cost),
    createdAt: row.created_at.toISOString(),
    readyAt: row.ready_at ? row.ready_at.toISOString() : null,
    // 视频只提供站内流式预览地址；不提供任何静态文件路径或视频下载地址
    previewUrl: ready ? `/api/videos/${row.id}/preview` : null,
    petUrl: ready ? `/api/videos/${row.id}/pet` : null,
    ...(row.pet_name ? { petName: row.pet_name } : {}),
    ...(row.action_name ? { actionName: row.action_name } : {}),
    ...(row.action_slug ? { actionSlug: row.action_slug } : {}),
    ...(row.species ? { species: row.species } : {}),
    ...(row.species_label ? { speciesLabel: row.species_label } : {}),
    ...(ready && row.duration_ms != null ? { durationMs: Number(row.duration_ms) } : {}),
    ...(row.trigger_key ? { triggerKey: row.trigger_key } : {}),
  };
}
