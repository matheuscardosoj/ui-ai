-- Add password support to users
ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT;
-- Optional: backfill existing users with a dummy hash or leave NULL.
-- We will treat NULL password_hash as 'no credential set' and require registration.
