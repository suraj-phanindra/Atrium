-- Apply only after the code that polls /api/sessions/:id/feed and the candidate-safe
-- /api/sessions?id= is deployed: older builds read these tables with the anon key.
-- After this, the public anon key can read and write nothing; every table goes through
-- server routes using the service role (passkey-gated for interviewer data).
DROP POLICY IF EXISTS "anon read sessions" ON sessions;
DROP POLICY IF EXISTS "anon read events"   ON events;
DROP POLICY IF EXISTS "anon read insights" ON insights;
