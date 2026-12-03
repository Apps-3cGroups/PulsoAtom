-- Ejecutar SOLO después de desplegar la retirada de las APIs y detener su trabajador.
-- Respalda las cinco tablas antes de quitarlas. Conserva evaluaciones y auditoría.
-- Se detiene si detecta conversaciones distintas a la prueba conocida o trabajo en curso.
-- Los respaldos se conservan como retired_20261202_live_* y permiten restauración.
-- Ejecutar como script completo en DBeaver (incluye delimitador de procedimiento).
USE dbPulsosAtom;
DELIMITER $$
CREATE PROCEDURE retire_pulso_live_20261202()
BEGIN
  DECLARE source_count INT DEFAULT 0;
  DECLARE backup_count INT DEFAULT 0;
  IF DATABASE() <> 'dbPulsosAtom' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Base inesperada. No se modificó ninguna tabla.';
  END IF;
  SELECT COUNT(*) INTO source_count FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name IN ('live_conversations','live_queue','live_receipts','live_reviews','live_changes');
  IF source_count <> 5 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Se esperan las cinco tablas originales. Revisar el estado antes de continuar.';
  END IF;
  SELECT COUNT(*) INTO backup_count FROM information_schema.tables
    WHERE table_schema = DATABASE() AND table_name IN ('retired_20261202_live_conversations','retired_20261202_live_queue','retired_20261202_live_receipts','retired_20261202_live_reviews','retired_20261202_live_changes');
  IF backup_count <> 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ya hay respaldos. No se sobrescriben; revisar la ejecución anterior.';
  END IF;
  IF EXISTS (SELECT 1 FROM live_conversations WHERE id <> 'live-68b804b6083ddb408b7c0419761948350b2cf30cd8c7a8b4'
    OR COALESCE(JSON_UNQUOTE(JSON_EXTRACT(payload,'$.externalId')), '') <> 'qa-live-20261202T214816Z-05a84c') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Se encontraron chats adicionales. Revisar y respaldar sus datos antes de retirarlos.';
  END IF;
  IF EXISTS (SELECT 1 FROM live_reviews) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Se encontraron revisiones humanas. Se requiere revisar su conservación.';
  END IF;
  IF EXISTS (SELECT 1 FROM live_queue WHERE JSON_UNQUOTE(JSON_EXTRACT(payload,'$.status')) = 'running')
    OR EXISTS (SELECT 1 FROM evaluation_jobs WHERE JSON_EXTRACT(payload,'$.live') IS NOT NULL
      AND JSON_UNQUOTE(JSON_EXTRACT(payload,'$.status')) = 'running') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Existe trabajo en vivo en curso. Detenerlo mediante el despliegue antes de continuar.';
  END IF;
  CREATE TABLE retired_20261202_live_conversations LIKE live_conversations;
  INSERT INTO retired_20261202_live_conversations SELECT * FROM live_conversations;
  CREATE TABLE retired_20261202_live_queue LIKE live_queue;
  INSERT INTO retired_20261202_live_queue SELECT * FROM live_queue;
  CREATE TABLE retired_20261202_live_receipts LIKE live_receipts;
  INSERT INTO retired_20261202_live_receipts SELECT * FROM live_receipts;
  CREATE TABLE retired_20261202_live_reviews LIKE live_reviews;
  INSERT INTO retired_20261202_live_reviews SELECT * FROM live_reviews;
  CREATE TABLE retired_20261202_live_changes LIKE live_changes;
  INSERT INTO retired_20261202_live_changes SELECT * FROM live_changes;
  IF (SELECT COUNT(*) FROM retired_20261202_live_conversations) <> (SELECT COUNT(*) FROM live_conversations) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falló la comprobación del respaldo de live_conversations.';
  END IF;
  IF (SELECT COUNT(*) FROM retired_20261202_live_queue) <> (SELECT COUNT(*) FROM live_queue) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falló la comprobación del respaldo de live_queue.';
  END IF;
  IF (SELECT COUNT(*) FROM retired_20261202_live_receipts) <> (SELECT COUNT(*) FROM live_receipts) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falló la comprobación del respaldo de live_receipts.';
  END IF;
  IF (SELECT COUNT(*) FROM retired_20261202_live_reviews) <> (SELECT COUNT(*) FROM live_reviews) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falló la comprobación del respaldo de live_reviews.';
  END IF;
  IF (SELECT COUNT(*) FROM retired_20261202_live_changes) <> (SELECT COUNT(*) FROM live_changes) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Falló la comprobación del respaldo de live_changes.';
  END IF;
  DROP TABLE live_conversations, live_queue, live_receipts, live_reviews, live_changes;
END$$
DELIMITER ;
CALL retire_pulso_live_20261202();
DROP PROCEDURE retire_pulso_live_20261202;
-- Conservar el registro 009_live_integration.sql en schema_migrations como auditoría.
SELECT table_name FROM information_schema.tables
 WHERE table_schema = DATABASE() AND table_name LIKE 'retired_20261202_live_%'
 ORDER BY table_name;
