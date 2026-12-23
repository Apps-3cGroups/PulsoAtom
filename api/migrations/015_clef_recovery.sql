CREATE TABLE IF NOT EXISTS clef_recovery_queue (
  seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  task_id VARCHAR(128) CHARACTER SET ascii NOT NULL UNIQUE,
  selection JSON NOT NULL,
  state VARCHAR(16) CHARACTER SET ascii NOT NULL DEFAULT 'waiting',
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  reason VARCHAR(48) CHARACTER SET ascii NULL,
  available_at DATETIME(3) NOT NULL,
  finished_at DATETIME(3) NULL,
  KEY ix_clef_waiting (state, available_at, seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
