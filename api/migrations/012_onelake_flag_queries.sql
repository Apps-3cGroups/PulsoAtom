CREATE TABLE IF NOT EXISTS onelake_flag_queries (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  conversation_id VARCHAR(200) NOT NULL,
  source_hash CHAR(64) CHARACTER SET ascii NOT NULL,
  started_at DATETIME(3) NOT NULL,
  payload JSON NOT NULL,
  KEY ix_onelake_flag_source (conversation_id, source_hash, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
