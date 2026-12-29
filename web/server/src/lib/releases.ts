import { execute, pool, type Row } from '../db';

export const RELEASE_PLATFORMS = ['mac', 'win'] as const;
export type ReleasePlatform = (typeof RELEASE_PLATFORMS)[number];
export const RELEASE_VERSION_MAX = 32;
export const RELEASE_URL_MAX = 500;
export const RELEASE_NOTES_MAX = 200;

export interface ReleaseRow extends Row {
  id: number;
  platform: ReleasePlatform;
  version: string;
  download_url: string;
  notes: string;
  status: 'draft' | 'published';
  created_by_admin_id: number | null;
  published_at: Date | null;
  created_at: Date;
  updated_at: Date;
  created_by?: string | null;
}

export function serializeAdminRelease(row: ReleaseRow) {
  return {
    id: Number(row.id),
    platform: row.platform,
    version: row.version,
    downloadUrl: row.download_url,
    notes: row.notes ?? '',
    status: row.status,
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    createdBy: row.created_by ?? null,
  };
}

export function serializePublicRelease(row: ReleaseRow) {
  return {
    platform: row.platform,
    version: row.version,
    downloadUrl: row.download_url,
    notes: row.notes ?? '',
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
  };
}

/** 桌面端安装包版本表（每个平台同一时间最多一个当前发布版本） */
export async function ensureReleaseSchema(): Promise<void> {
  await execute(
    pool,
    `CREATE TABLE IF NOT EXISTS app_releases (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      platform ENUM('mac','win') NOT NULL,
      version VARCHAR(32) NOT NULL,
      download_url VARCHAR(500) NOT NULL,
      notes VARCHAR(255) NOT NULL DEFAULT '',
      status ENUM('draft','published') NOT NULL DEFAULT 'draft',
      created_by_admin_id BIGINT UNSIGNED NULL,
      published_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_release_platform_version (platform, version),
      KEY idx_release_platform_status (platform, status, id),
      CONSTRAINT fk_release_admin FOREIGN KEY (created_by_admin_id) REFERENCES admins(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  );
}
