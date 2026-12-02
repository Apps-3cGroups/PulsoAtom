CREATE TABLE IF NOT EXISTS fap_automatic_checks (
  id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
  payload JSON NOT NULL,
  available_at DATETIME(3) NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  completed_at DATETIME(3) NULL,
  KEY ix_fap_automatic_ready (completed_at, available_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
