CREATE TABLE IF NOT EXISTS fap_shortage_reviews (
  id CHAR(64) CHARACTER SET ascii PRIMARY KEY,
  conversation_id VARCHAR(200) NOT NULL,
  source_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  checked_at DATETIME(3) NOT NULL,
  payload JSON NOT NULL,
  KEY ix_fap_shortage_reviews_source (conversation_id, source_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
