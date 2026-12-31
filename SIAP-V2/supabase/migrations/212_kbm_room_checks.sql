-- Additive SIAP room confirmation upgrade. Run as schema owner in a transaction.
SET LOCAL search_path = siap_v2, pg_catalog;
SELECT pg_advisory_xact_lock(203162402);
CREATE TABLE IF NOT EXISTS kbm_room_checks (
 id TEXT PRIMARY KEY,
 session_id TEXT NOT NULL REFERENCES kbm_sessions(id),
 issuer_id INTEGER NOT NULL REFERENCES users(id),
 issuer_name TEXT NOT NULL,
 issued_at TEXT NOT NULL,
 expires_at TEXT NOT NULL,
 token_hash TEXT NOT NULL CHECK(length(token_hash)=64),
 verified_at TEXT,
 location_result TEXT CHECK(location_result IN ('within','outside','uncertain','unavailable')),
 CHECK(issued_at < expires_at),
 CHECK((verified_at IS NULL AND location_result IS NULL) OR
       (verified_at IS NOT NULL AND location_result IS NOT NULL AND verified_at >= issued_at AND verified_at < expires_at))
);
CREATE INDEX IF NOT EXISTS kbm_room_checks_session ON kbm_room_checks(session_id,issued_at);
-- Private schema plus explicit grants; RLS is defense in depth.
ALTER TABLE kbm_room_checks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS kbm_room_checks_runtime ON kbm_room_checks;
-- Runtime role is created after schema on a fresh restore. Only the
-- explicitly granted runtime role can use this policy, not web/API roles.
CREATE POLICY kbm_room_checks_runtime ON kbm_room_checks
 FOR ALL TO PUBLIC
 USING (current_user = 'siap_runtime')
 WITH CHECK (current_user = 'siap_runtime');
REVOKE ALL ON kbm_room_checks FROM PUBLIC;
DO $$ DECLARE r TEXT; BEGIN
 FOREACH r IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname=r) THEN
   EXECUTE format('REVOKE ALL ON kbm_room_checks FROM %I',r);
  END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='siap_runtime') THEN
  GRANT SELECT,INSERT,UPDATE,DELETE ON kbm_room_checks TO siap_runtime;
 END IF;
END $$;
