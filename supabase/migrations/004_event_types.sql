-- The original CHECK omitted 'code_run' and 'submission', so every Run and every submission
-- (including test results) was rejected and silently dropped. Live DB had 0 of either.
ALTER TABLE events DROP CONSTRAINT IF EXISTS events_event_type_check;
ALTER TABLE events ADD CONSTRAINT events_event_type_check CHECK (event_type IN (
    'claude_code_event',
    'terminal_output',
    'file_change',
    'command_executed',
    'session_start',
    'session_end',
    'code_run',
    'submission'
));
