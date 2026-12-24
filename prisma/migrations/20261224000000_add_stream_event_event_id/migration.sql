ALTER TABLE "stream_events" ADD COLUMN IF NOT EXISTS "event_id" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS "stream_events_event_id_key" ON "stream_events"("event_id");
