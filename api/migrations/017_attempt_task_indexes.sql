-- Online and restartable. The worker uses a JSON lookup until the index is present.
SET SESSION lock_wait_timeout = 10;
SET @pulso_attempt_ddl = IF(EXISTS(SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='evaluation_attempts' AND COLUMN_NAME='task_key'), 'SELECT 1', 'ALTER TABLE evaluation_attempts ADD COLUMN task_key VARCHAR(200) GENERATED ALWAYS AS (JSON_UNQUOTE(JSON_EXTRACT(payload, ''$.taskId''))) VIRTUAL, ALGORITHM=INPLACE, LOCK=NONE');
PREPARE pulso_attempt_stmt FROM @pulso_attempt_ddl;
EXECUTE pulso_attempt_stmt;
DEALLOCATE PREPARE pulso_attempt_stmt;
SET @pulso_attempt_ddl = IF(EXISTS(SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='evaluation_attempts' AND INDEX_NAME='ix_attempts_task'), 'SELECT 1', 'ALTER TABLE evaluation_attempts ADD INDEX ix_attempts_task (task_key, sequence_id), ALGORITHM=INPLACE, LOCK=NONE');
PREPARE pulso_attempt_stmt FROM @pulso_attempt_ddl;
EXECUTE pulso_attempt_stmt;
DEALLOCATE PREPARE pulso_attempt_stmt;
