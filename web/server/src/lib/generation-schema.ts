import { execute, pool, query, type Row } from '../db';

/**
 * 真实生成链路所需的表结构升级（幂等）。
 * - frames 增加 green-screen 源文件、状态与错误信息；
 * - videos 增加任务进度、服务商任务号、预览/打包文件与时长；
 * - action_test_jobs 增加进度、失败状态与测试结果文件；
 * - credit_ledger 增加 refund（生成失败自动退款）。
 */
const COLUMN_MIGRATIONS: { table: string; column: string; ddl: string }[] = [
  {
    table: 'frames',
    column: 'source_file',
    ddl: "ALTER TABLE frames ADD COLUMN source_file VARCHAR(255) NOT NULL DEFAULT '' AFTER image_file",
  },
  {
    table: 'frames',
    column: 'status',
    ddl: "ALTER TABLE frames ADD COLUMN status ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing' AFTER source_file",
  },
  {
    table: 'frames',
    column: 'error_message',
    ddl: 'ALTER TABLE frames ADD COLUMN error_message VARCHAR(500) NULL AFTER status',
  },
  {
    table: 'videos',
    column: 'progress',
    ddl: 'ALTER TABLE videos ADD COLUMN progress TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER status',
  },
  {
    table: 'videos',
    column: 'provider_task_id',
    ddl: 'ALTER TABLE videos ADD COLUMN provider_task_id VARCHAR(128) NULL AFTER progress',
  },
  {
    table: 'videos',
    column: 'output_file',
    ddl: "ALTER TABLE videos ADD COLUMN output_file VARCHAR(255) NOT NULL DEFAULT '' AFTER provider_task_id",
  },
  {
    table: 'videos',
    column: 'cut_file',
    ddl: "ALTER TABLE videos ADD COLUMN cut_file VARCHAR(255) NOT NULL DEFAULT '' AFTER output_file",
  },
  {
    table: 'videos',
    column: 'pack_file',
    ddl: "ALTER TABLE videos ADD COLUMN pack_file VARCHAR(255) NOT NULL DEFAULT '' AFTER cut_file",
  },
  {
    table: 'videos',
    column: 'duration_ms',
    ddl: 'ALTER TABLE videos ADD COLUMN duration_ms INT NULL AFTER cut_file',
  },
  {
    table: 'videos',
    column: 'key_color',
    ddl: "ALTER TABLE videos ADD COLUMN key_color VARCHAR(16) NOT NULL DEFAULT '0x00FF00' AFTER duration_ms",
  },
  {
    table: 'videos',
    column: 'error_message',
    ddl: 'ALTER TABLE videos ADD COLUMN error_message VARCHAR(500) NULL AFTER key_color',
  },
  {
    table: 'action_test_jobs',
    column: 'progress',
    ddl: 'ALTER TABLE action_test_jobs ADD COLUMN progress TINYINT UNSIGNED NOT NULL DEFAULT 0 AFTER status',
  },
  {
    table: 'action_test_jobs',
    column: 'provider_task_id',
    ddl: 'ALTER TABLE action_test_jobs ADD COLUMN provider_task_id VARCHAR(128) NULL AFTER progress',
  },
  {
    table: 'action_test_jobs',
    column: 'frame_file',
    ddl: "ALTER TABLE action_test_jobs ADD COLUMN frame_file VARCHAR(255) NOT NULL DEFAULT '' AFTER provider_task_id",
  },
  {
    table: 'action_test_jobs',
    column: 'source_file',
    ddl: "ALTER TABLE action_test_jobs ADD COLUMN source_file VARCHAR(255) NOT NULL DEFAULT '' AFTER frame_file",
  },
  {
    table: 'action_test_jobs',
    column: 'video_file',
    ddl: "ALTER TABLE action_test_jobs ADD COLUMN video_file VARCHAR(255) NOT NULL DEFAULT '' AFTER source_file",
  },
  {
    table: 'action_test_jobs',
    column: 'cut_file',
    ddl: "ALTER TABLE action_test_jobs ADD COLUMN cut_file VARCHAR(255) NOT NULL DEFAULT '' AFTER video_file",
  },
  {
    table: 'action_test_jobs',
    column: 'duration_ms',
    ddl: 'ALTER TABLE action_test_jobs ADD COLUMN duration_ms INT NULL AFTER cut_file',
  },
  {
    table: 'action_test_jobs',
    column: 'error_message',
    ddl: 'ALTER TABLE action_test_jobs ADD COLUMN error_message VARCHAR(500) NULL AFTER duration_ms',
  },
];

let ensured = false;

export async function ensureGenerationSchema(): Promise<void> {
  if (ensured) return;
  try {
    for (const item of COLUMN_MIGRATIONS) {
      const rows = await query<Row & { total: number }>(
        pool,
        `SELECT COUNT(*) AS total FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
        [item.table, item.column],
      );
      if (Number(rows[0]?.total ?? 0) === 0) {
        await execute(pool, item.ddl);
      }
    }

    const [jobStatus] = await query<Row & { COLUMN_TYPE: string }>(
      pool,
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'action_test_jobs' AND COLUMN_NAME = 'status'`,
    );
    if (jobStatus && !jobStatus.COLUMN_TYPE.includes("'failed'")) {
      await execute(
        pool,
        "ALTER TABLE action_test_jobs MODIFY COLUMN status ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing'",
      );
    }

    const [ledgerType] = await query<Row & { COLUMN_TYPE: string }>(
      pool,
      `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'credit_ledger' AND COLUMN_NAME = 'type'`,
    );
    if (ledgerType && !ledgerType.COLUMN_TYPE.includes("'refund'")) {
      await execute(
        pool,
        "ALTER TABLE credit_ledger MODIFY COLUMN type ENUM('signup','invite_reward','frame','video','admin_adjust','redeem','refund') NOT NULL",
      );
    }
    ensured = true;
  } catch (error) {
    // 表结构可能尚未创建；下次调用时重试
    ensured = false;
    throw error;
  }
}
