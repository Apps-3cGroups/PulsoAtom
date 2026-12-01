CREATE TABLE IF NOT EXISTS advisor_mappings (
  id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
  country_code CHAR(2) CHARACTER SET ascii NOT NULL,
  atom_advisor_id VARCHAR(20) CHARACTER SET ascii NULL,
  atom_advisor_name VARCHAR(255) NULL,
  fa_username VARCHAR(128) COLLATE utf8mb4_0900_ai_ci NOT NULL,
  fa_user_key VARCHAR(128) COLLATE utf8mb4_bin NULL,
  active BOOLEAN NOT NULL DEFAULT FALSE,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_by VARCHAR(128) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_advisor_mappings_atom (atom_advisor_id),
  UNIQUE KEY uq_advisor_mappings_fa_username (country_code, fa_username),
  UNIQUE KEY uq_advisor_mappings_fa_key (country_code, fa_user_key),
  CONSTRAINT chk_advisor_mappings_active CHECK (active = FALSE OR atom_advisor_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
