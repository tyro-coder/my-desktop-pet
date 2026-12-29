import { execute, pool, query, type Row } from '../db';

export const REDEEM_BATCH_LIMIT = 50;
export const REDEEM_CREDITS_MAX = 100000;
export const REDEEM_BATCH_MAX_LENGTH = 60;

/** 统一兑换码输入：去掉空白并转大写，便于用户粘贴带空格或小写的兑换码 */
export function normalizeRedeemCode(input: string): string {
  return input.replace(/\s+/g, '').toUpperCase();
}

/** 兼容旧库 / 空库：确保兑换码表与积分流水 redeem 类型存在（幂等） */
export async function ensureRedeemSchema(): Promise<void> {
  await execute(
    pool,
    `CREATE TABLE IF NOT EXISTS redeem_codes (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      code VARCHAR(32) NOT NULL,
      credits INT NOT NULL,
      batch VARCHAR(60) NOT NULL DEFAULT '',
      status ENUM('draft','published') NOT NULL DEFAULT 'draft',
      used_by_user_id BIGINT UNSIGNED NULL,
      used_at DATETIME(3) NULL,
      created_by_admin_id BIGINT UNSIGNED NULL,
      published_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY uq_redeem_code (code),
      KEY idx_redeem_status (status, id),
      KEY idx_redeem_used_by (used_by_user_id),
      KEY idx_redeem_batch (batch),
      CONSTRAINT fk_redeem_used_by FOREIGN KEY (used_by_user_id) REFERENCES users(id) ON DELETE SET NULL,
      CONSTRAINT fk_redeem_admin FOREIGN KEY (created_by_admin_id) REFERENCES admins(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci`,
  );

  const rows = await query<Row & { COLUMN_TYPE: string }>(
    pool,
    `SELECT COLUMN_TYPE FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'credit_ledger' AND COLUMN_NAME = 'type'`,
  );
  const columnType = rows[0]?.COLUMN_TYPE ?? '';
  if (columnType && !columnType.includes("'redeem'")) {
    await execute(
      pool,
      "ALTER TABLE credit_ledger MODIFY COLUMN type ENUM('signup','invite_reward','frame','video','admin_adjust','redeem','refund') NOT NULL",
    );
  }
}
