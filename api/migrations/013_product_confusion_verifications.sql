CREATE TABLE IF NOT EXISTS product_confusion_verifications (
  id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
  conversation_id VARCHAR(200) NOT NULL,
  source_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  payload JSON NOT NULL,
  result JSON NULL,
  available_at DATETIME(3) NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii NULL,
  attempts INT UNSIGNED NOT NULL DEFAULT 0,
  completed_at DATETIME(3) NULL,
  KEY ix_product_confusion_ready (completed_at, available_at, id),
  KEY ix_product_confusion_source (conversation_id, source_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
