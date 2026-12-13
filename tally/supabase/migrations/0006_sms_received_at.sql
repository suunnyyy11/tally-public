-- When an SMS was received (the phone's timestamp, or the request time). Midnight dedup of a re-forwarded,
-- ref-less SMS compares these receipt times, not when each was processed: a backlog drained together must
-- still count two payments received hours apart. Null for emails and for rows written before this column.
alter table public.processed_emails add column received_at timestamptz;
alter table public.sms_pending add column received_at timestamptz;
