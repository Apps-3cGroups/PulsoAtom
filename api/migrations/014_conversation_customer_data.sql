CREATE TABLE IF NOT EXISTS conversation_customer_data (
  conversation_id BIGINT UNSIGNED NOT NULL,
  country_code CHAR(2) NOT NULL,
  document_id BIGINT UNSIGNED NOT NULL,
  extraction_version SMALLINT UNSIGNED NOT NULL,
  key_id CHAR(16) NOT NULL,
  identity_encrypted VARBINARY(1024) NULL,
  mobile_encrypted VARBINARY(1024) NULL,
  email_encrypted VARBINARY(1024) NULL,
  processed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (conversation_id, country_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
