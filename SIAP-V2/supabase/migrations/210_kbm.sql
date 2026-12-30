-- Additive SIAP KBM upgrade. Run in a transaction as the owner, never as runtime.
SET LOCAL search_path = siap_v2, pg_catalog;
SELECT pg_advisory_xact_lock(203162402);
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK(role IN ('admin','principal','teacher','attendance','library','subject_teacher','piket'));
CREATE TABLE IF NOT EXISTS kbm_config (
 id INTEGER PRIMARY KEY CHECK(id=1),
 latitude DOUBLE PRECISION NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude DOUBLE PRECISION NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 radius INTEGER NOT NULL CHECK(radius BETWEEN 20 AND 500),
 accuracy INTEGER NOT NULL CHECK(accuracy BETWEEN 10 AND 150)
);
CREATE TABLE IF NOT EXISTS kbm_rooms (
 id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, code TEXT NOT NULL UNIQUE,
 active BOOLEAN NOT NULL DEFAULT TRUE
);
CREATE TABLE IF NOT EXISTS kbm_sessions (
 id TEXT PRIMARY KEY, teacher_id INTEGER NOT NULL REFERENCES users(id),
 teacher_name TEXT NOT NULL, class_name TEXT NOT NULL, room_id TEXT NOT NULL REFERENCES kbm_rooms(id),
 room_name TEXT NOT NULL, subject TEXT NOT NULL, period TEXT NOT NULL, day TEXT NOT NULL,
 starts TEXT NOT NULL, ends TEXT NOT NULL, cancelled BOOLEAN NOT NULL DEFAULT FALSE,
 CHECK(starts < ends)
);
CREATE INDEX IF NOT EXISTS kbm_sessions_day ON kbm_sessions(day,teacher_id);
CREATE TABLE IF NOT EXISTS kbm_events (
 session_id TEXT NOT NULL REFERENCES kbm_sessions(id),
 phase TEXT NOT NULL CHECK(phase IN ('in','mid','out')),
 recorded_at TEXT NOT NULL, location_result TEXT NOT NULL CHECK(location_result IN ('within','outside','uncertain','unavailable')),
 qr_ok BOOLEAN NOT NULL, early BOOLEAN NOT NULL, note TEXT NOT NULL,
 PRIMARY KEY(session_id,phase)
);
CREATE TABLE IF NOT EXISTS kbm_reviews (
 id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES kbm_sessions(id),
 reviewer_id INTEGER NOT NULL REFERENCES users(id), reviewer_name TEXT NOT NULL,
 reviewed_at TEXT NOT NULL, outcome TEXT NOT NULL CHECK(outcome IN ('confirmed','excused','followup')),
 note TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS kbm_reviews_session ON kbm_reviews(session_id,reviewed_at);
REVOKE ALL ON kbm_config,kbm_rooms,kbm_sessions,kbm_events,kbm_reviews FROM PUBLIC;
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='siap_runtime') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON kbm_config,kbm_rooms,kbm_sessions,kbm_events,kbm_reviews TO siap_runtime;
 END IF;
END $$;
