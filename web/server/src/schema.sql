-- 小宠 Animapet · Web 平台数据库结构（MySQL 8）
-- 所有 DATETIME 均按 UTC 存储（MySQL 服务器 default-time-zone=+00:00）

CREATE TABLE IF NOT EXISTS admins (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_admins_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  credits INT NOT NULL DEFAULT 0,
  status ENUM('active','banned') NOT NULL DEFAULT 'active',
  invited_by_user_id BIGINT UNSIGNED NULL,
  invite_code_used VARCHAR(32) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  last_login_at DATETIME(3) NULL,
  UNIQUE KEY uq_users_username (username),
  KEY idx_users_invited_by (invited_by_user_id),
  CONSTRAINT fk_users_inviter FOREIGN KEY (invited_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id CHAR(64) NOT NULL PRIMARY KEY,
  principal ENUM('user','admin') NOT NULL,
  principal_id BIGINT UNSIGNED NOT NULL,
  ip VARCHAR(64) NULL,
  user_agent VARCHAR(255) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  KEY idx_sessions_principal (principal, principal_id),
  KEY idx_sessions_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS settings (
  name VARCHAR(64) NOT NULL PRIMARY KEY,
  value VARCHAR(255) NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS invite_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(32) NOT NULL,
  owner_user_id BIGINT UNSIGNED NULL,
  created_by ENUM('user','admin') NOT NULL,
  used_by_user_id BIGINT UNSIGNED NULL,
  used_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_invite_code (code),
  KEY idx_invite_owner (owner_user_id),
  KEY idx_invite_used_by (used_by_user_id),
  CONSTRAINT fk_invite_owner FOREIGN KEY (owner_user_id) REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT fk_invite_used_by FOREIGN KEY (used_by_user_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS species (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS actions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  species VARCHAR(32) NOT NULL,
  fixture_species ENUM('cat','dog') NOT NULL DEFAULT 'cat',
  action_id VARCHAR(64) NOT NULL,
  name VARCHAR(40) NOT NULL,
  description VARCHAR(255) NOT NULL DEFAULT '',
  prompt_zh TEXT NOT NULL,
  trigger_key VARCHAR(32) NOT NULL DEFAULT 'manual',
  fixture_key VARCHAR(16) NOT NULL,
  frame_credits INT NOT NULL DEFAULT 2,
  video_credits INT NOT NULL DEFAULT 18,
  status ENUM('draft','published') NOT NULL DEFAULT 'published',
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_actions_species_action (species, action_id),
  KEY idx_actions_species_status (species, status, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS pets (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  species VARCHAR(32) NOT NULL,
  ref_image VARCHAR(255) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  KEY idx_pets_user (user_id),
  CONSTRAINT fk_pets_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS frames (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  pet_id BIGINT UNSIGNED NOT NULL,
  action_id BIGINT UNSIGNED NOT NULL,
  fixture_key VARCHAR(16) NOT NULL DEFAULT 'nest',
  image_file VARCHAR(255) NOT NULL DEFAULT '',
  source_file VARCHAR(255) NOT NULL DEFAULT '',
  status ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing',
  error_message VARCHAR(500) NULL,
  credits_cost INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_frames_lookup (pet_id, action_id, id),
  KEY idx_frames_status (status),
  CONSTRAINT fk_frames_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_frames_pet FOREIGN KEY (pet_id) REFERENCES pets(id) ON DELETE CASCADE,
  CONSTRAINT fk_frames_action FOREIGN KEY (action_id) REFERENCES actions(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS videos (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  pet_id BIGINT UNSIGNED NOT NULL,
  action_id BIGINT UNSIGNED NOT NULL,
  frame_id BIGINT UNSIGNED NOT NULL,
  fixture_key VARCHAR(16) NOT NULL DEFAULT 'nest',
  status ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing',
  progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  provider_task_id VARCHAR(128) NULL,
  output_file VARCHAR(255) NOT NULL DEFAULT '',
  cut_file VARCHAR(255) NOT NULL DEFAULT '',
  pack_file VARCHAR(255) NOT NULL DEFAULT '',
  duration_ms INT NULL,
  key_color VARCHAR(16) NOT NULL DEFAULT '0x00FF00',
  error_message VARCHAR(500) NULL,
  credits_cost INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ready_at DATETIME(3) NULL,
  KEY idx_videos_lookup (pet_id, action_id, id),
  KEY idx_videos_status (status, created_at),
  CONSTRAINT fk_videos_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
  CONSTRAINT fk_videos_pet FOREIGN KEY (pet_id) REFERENCES pets(id) ON DELETE CASCADE,
  CONSTRAINT fk_videos_action FOREIGN KEY (action_id) REFERENCES actions(id) ON DELETE RESTRICT,
  CONSTRAINT fk_videos_frame FOREIGN KEY (frame_id) REFERENCES frames(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS credit_ledger (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  delta INT NOT NULL,
  balance_after INT NOT NULL,
  type ENUM('signup','invite_reward','frame','video','admin_adjust','redeem','refund') NOT NULL,
  reason VARCHAR(255) NOT NULL,
  ref_type VARCHAR(24) NULL,
  ref_id BIGINT UNSIGNED NULL,
  admin_id BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_ledger_user (user_id, id),
  CONSTRAINT fk_ledger_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS captchas (
  id CHAR(36) NOT NULL PRIMARY KEY,
  target_x INT NOT NULL,
  piece_y INT NOT NULL,
  scope VARCHAR(16) NOT NULL DEFAULT 'public',
  ip VARCHAR(64) NULL,
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  verified_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_captchas_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS redeem_codes (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS app_releases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  platform ENUM('mac','win') NOT NULL,
  version VARCHAR(32) NOT NULL,
  download_url VARCHAR(500) NOT NULL DEFAULT '',
  file_key VARCHAR(500) NOT NULL DEFAULT '',
  file_name VARCHAR(255) NOT NULL DEFAULT '',
  file_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
  file_type VARCHAR(100) NOT NULL DEFAULT '',
  notes VARCHAR(255) NOT NULL DEFAULT '',
  status ENUM('draft','published') NOT NULL DEFAULT 'draft',
  created_by_admin_id BIGINT UNSIGNED NULL,
  published_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_release_platform_version (platform, version),
  KEY idx_release_platform_status (platform, status, id),
  CONSTRAINT fk_release_admin FOREIGN KEY (created_by_admin_id) REFERENCES admins(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS action_test_jobs (
  id CHAR(36) NOT NULL PRIMARY KEY,
  admin_id BIGINT UNSIGNED NOT NULL,
  species VARCHAR(32) NOT NULL,
  fixture_species ENUM('cat','dog') NOT NULL DEFAULT 'cat',
  fixture_key VARCHAR(16) NOT NULL DEFAULT 'nest',
  action_name VARCHAR(80) NOT NULL,
  action_slug VARCHAR(64) NOT NULL DEFAULT '',
  prompt_snapshot JSON NOT NULL,
  status ENUM('processing','ready','failed') NOT NULL DEFAULT 'processing',
  progress TINYINT UNSIGNED NOT NULL DEFAULT 0,
  provider_task_id VARCHAR(128) NULL,
  frame_file VARCHAR(255) NOT NULL DEFAULT '',
  source_file VARCHAR(255) NOT NULL DEFAULT '',
  video_file VARCHAR(255) NOT NULL DEFAULT '',
  cut_file VARCHAR(255) NOT NULL DEFAULT '',
  duration_ms INT NULL,
  error_message VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ready_at DATETIME(3) NULL,
  KEY idx_test_jobs_admin (admin_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
