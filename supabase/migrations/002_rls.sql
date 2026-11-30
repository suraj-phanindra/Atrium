-- The browser holds the public anon key. Without RLS, that key can insert sessions and
-- challenges directly and start sandboxes without the interviewer passkey.
-- Server routes use the service-role key, which bypasses RLS, so they are unaffected.
ALTER TABLE challenges    ENABLE ROW LEVEL SECURITY;
ALTER TABLE rubrics       ENABLE ROW LEVEL SECURITY;
ALTER TABLE sessions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE events        ENABLE ROW LEVEL SECURITY;
ALTER TABLE insights      ENABLE ROW LEVEL SECURITY;

-- The candidate and dashboard pages read these three (queries + realtime) with the anon key.
-- Read-only: no insert/update/delete policies, so anon writes are denied.
CREATE POLICY "anon read sessions" ON sessions FOR SELECT TO anon USING (true);
CREATE POLICY "anon read events"   ON events   FOR SELECT TO anon USING (true);
CREATE POLICY "anon read insights" ON insights FOR SELECT TO anon USING (true);
