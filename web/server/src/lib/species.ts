import { execute, pool, query, type Row } from '../db';
import { defaultSpeciesPrompts, legacyDefaultSpeciesFrame, type SpeciesPrompts } from './prompt-config';

export const DEFAULT_SPECIES = [
  { key: 'cat', label: '猫' },
  { key: 'dog', label: '狗' },
] as const;

export const SPECIES_KEY_REGEX = /^[a-z][a-z0-9_]{1,23}$/;
export const SPECIES_KEY_MESSAGE = '物种标识需以小写字母开头，仅可包含小写字母、数字与下划线（2–24 位）';
export const SPECIES_LABEL_MAX = 12;

export interface SpeciesRow extends Row {
  id: number;
  species_key: string;
  label: string;
  prompt_subject: string;
  prompt_frame: string;
  prompt_video: string;
  status: 'active' | 'disabled';
  sort_order: number;
  created_at: Date;
  updated_at: Date;
  pet_count?: number;
  action_count?: number;
}

export interface SpeciesOption {
  key: string;
  label: string;
  status: 'active' | 'disabled';
}

export function fallbackSpeciesLabel(key: string): string {
  if (key === 'cat') return '猫';
  if (key === 'dog') return '狗';
  return key;
}

export function serializeSpecies(row: SpeciesRow) {
  const defaults = defaultSpeciesPrompts(row.label);
  return {
    id: Number(row.id),
    key: row.species_key,
    label: row.label,
    subjectPrompt: row.prompt_subject?.trim() || defaults.subject,
    framePrompt: row.prompt_frame?.trim() || defaults.frame,
    videoPrompt: row.prompt_video?.trim() || defaults.video,
    status: row.status,
    sortOrder: Number(row.sort_order),
    petCount: Number(row.pet_count ?? 0),
    actionCount: Number(row.action_count ?? 0),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listSpecies(options: { activeOnly?: boolean } = {}): Promise<SpeciesOption[]> {
  const rows = await query<SpeciesRow>(
    pool,
    `SELECT * FROM species ${options.activeOnly ? "WHERE status = 'active'" : ''}
     ORDER BY sort_order ASC, id ASC`,
  );
  return rows.map((row) => ({ key: row.species_key, label: row.label, status: row.status }));
}

export async function getSpeciesLabelMap(): Promise<Record<string, string>> {
  const rows = await query<SpeciesRow>(pool, 'SELECT species_key, label FROM species');
  const map: Record<string, string> = { cat: '猫', dog: '狗' };
  for (const row of rows) map[row.species_key] = row.label;
  return map;
}

export async function findSpeciesByKey(
  key: string,
): Promise<{ id: number; key: string; label: string; status: 'active' | 'disabled'; prompts: SpeciesPrompts } | undefined> {
  const rows = await query<SpeciesRow>(pool, 'SELECT * FROM species WHERE species_key = ? LIMIT 1', [key]);
  const row = rows[0];
  if (!row) return undefined;
  const defaults = defaultSpeciesPrompts(row.label);
  return {
    id: Number(row.id),
    key: row.species_key,
    label: row.label,
    status: row.status,
    prompts: {
      subject: row.prompt_subject?.trim() || defaults.subject,
      frame: row.prompt_frame?.trim() || defaults.frame,
      video: row.prompt_video?.trim() || defaults.video,
    },
  };
}

/** 按物种读取公共提示词；找不到或为空时按物种名称回退默认模板 */
export async function getSpeciesPrompts(key: string): Promise<SpeciesPrompts> {
  const rows = await query<SpeciesRow>(pool, 'SELECT * FROM species WHERE species_key = ? LIMIT 1', [key]);
  const row = rows[0];
  if (!row) return defaultSpeciesPrompts(fallbackSpeciesLabel(key));
  const defaults = defaultSpeciesPrompts(row.label);
  return {
    subject: row.prompt_subject?.trim() || defaults.subject,
    frame: row.prompt_frame?.trim() || defaults.frame,
    video: row.prompt_video?.trim() || defaults.video,
  };
}

/**
 * 建表并兼容旧库：
 * - 初始写入猫 / 狗两个默认物种；
 * - pets / actions / action_test_jobs 的 species 改为 VARCHAR，支持后台新增物种；
 * - actions / action_test_jobs 增加 fixture_species（演示素材来源，仅 cat / dog）。
 */
export async function ensureSpeciesSchema(): Promise<void> {
  await execute(
    pool,
    `CREATE TABLE IF NOT EXISTS species (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      species_key VARCHAR(32) NOT NULL,
      label VARCHAR(32) NOT NULL,
      prompt_subject TEXT NOT NULL,
      prompt_frame TEXT NOT NULL,
      prompt_video TEXT NOT NULL,
      status ENUM('active','disabled') NOT NULL DEFAULT 'active',
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_species_key (species_key),
      UNIQUE KEY uq_species_label (label)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  );

  // 旧库升级：为 species 表补充按物种维护的公共提示词列
  const promptColumns = await query<Row & { COLUMN_NAME: string }>(
    pool,
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'species'
       AND COLUMN_NAME IN ('prompt_subject', 'prompt_frame', 'prompt_video')`,
  );
  const existingPromptColumns = new Set(promptColumns.map((row) => row.COLUMN_NAME));
  const promptMigrations: [string, string][] = [
    ['prompt_subject', 'ALTER TABLE species ADD COLUMN prompt_subject TEXT NULL AFTER label'],
    ['prompt_frame', 'ALTER TABLE species ADD COLUMN prompt_frame TEXT NULL AFTER prompt_subject'],
    ['prompt_video', 'ALTER TABLE species ADD COLUMN prompt_video TEXT NULL AFTER prompt_frame'],
  ];
  for (const [name, ddl] of promptMigrations) {
    if (!existingPromptColumns.has(name)) await execute(pool, ddl);
  }

  // 兼容从旧库升级时先写入默认物种（新建表时必须同时写入三列非空提示词）
  for (const item of DEFAULT_SPECIES) {
    const prompts = defaultSpeciesPrompts(item.label);
    await execute(
      pool,
      "INSERT IGNORE INTO species (species_key, label, prompt_subject, prompt_frame, prompt_video, status, sort_order) VALUES (?, ?, ?, ?, ?, 'active', ?)",
      [item.key, item.label, prompts.subject, prompts.frame, prompts.video, item.key === 'cat' ? 1 : 2],
    );
  }

  // 为历史物种补齐默认公共提示词
  const speciesRows = await query<SpeciesRow>(pool, 'SELECT * FROM species');
  for (const row of speciesRows) {
    const defaults = defaultSpeciesPrompts(row.label);
    const subject = row.prompt_subject?.trim() || defaults.subject;
    const currentFrame = row.prompt_frame?.trim() || '';
    const frame = !currentFrame || currentFrame === legacyDefaultSpeciesFrame(row.label) ? defaults.frame : currentFrame;
    const video = row.prompt_video?.trim() || defaults.video;
    if (
      subject !== row.prompt_subject ||
      frame !== row.prompt_frame ||
      video !== row.prompt_video
    ) {
      await execute(
        pool,
        'UPDATE species SET prompt_subject = ?, prompt_frame = ?, prompt_video = ? WHERE id = ?',
        [subject, frame, video, row.id],
      );
    }
  }

  // 若由旧库补列而来，再收紧为 NOT NULL
  const nullableColumns = await query<Row & { COLUMN_NAME: string; IS_NULLABLE: string }>(
    pool,
    `SELECT COLUMN_NAME, IS_NULLABLE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'species'
       AND COLUMN_NAME IN ('prompt_subject', 'prompt_frame', 'prompt_video')`,
  );
  for (const col of nullableColumns) {
    if (col.IS_NULLABLE === 'YES') {
      await execute(pool, `ALTER TABLE species MODIFY COLUMN ${col.COLUMN_NAME} TEXT NOT NULL`);
    }
  }

  const enumTables = ['pets', 'actions', 'action_test_jobs'];
  for (const table of enumTables) {
    const columns = await query<Row & { COLUMN_TYPE: string }>(
      pool,
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'species'`,
      [table],
    );
    const type = columns[0]?.COLUMN_TYPE ?? '';
    if (type && type.toLowerCase().startsWith('enum')) {
      await execute(pool, `ALTER TABLE ${table} MODIFY COLUMN species VARCHAR(32) NOT NULL`);
    }
  }

  const fixtureColumns = await query<Row & { TABLE_NAME: string; COLUMN_NAME: string }>(
    pool,
    `SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME IN ('actions', 'action_test_jobs')
       AND COLUMN_NAME = 'fixture_species'`,
  );
  const fixtureSet = new Set(fixtureColumns.map((row) => row.TABLE_NAME));
  if (!fixtureSet.has('actions')) {
    await execute(
      pool,
      "ALTER TABLE actions ADD COLUMN fixture_species ENUM('cat','dog') NOT NULL DEFAULT 'cat' AFTER species",
    );
    await execute(pool, "UPDATE actions SET fixture_species = 'dog' WHERE species = 'dog'");
  }
  if (!fixtureSet.has('action_test_jobs')) {
    await execute(
      pool,
      "ALTER TABLE action_test_jobs ADD COLUMN fixture_species ENUM('cat','dog') NOT NULL DEFAULT 'cat' AFTER fixture_key",
    );
    await execute(pool, "UPDATE action_test_jobs SET fixture_species = 'dog' WHERE species = 'dog'");
  }
}
