-- Schema and temporal history setup for Temporal Social

-- Enable extensions if available (optional)
-- CREATE EXTENSION IF NOT EXISTS pgcrypto; -- for gen_random_uuid(), if needed

-- Users table
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Users history (audit log style)
CREATE TABLE IF NOT EXISTS users_history (
  hist_id BIGSERIAL PRIMARY KEY,
  id BIGINT NOT NULL,
  username TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE','DELETE'))
);

-- Posts table
CREATE TABLE IF NOT EXISTS posts (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Posts history (audit log style)
CREATE TABLE IF NOT EXISTS posts_history (
  hist_id BIGSERIAL PRIMARY KEY,
  id BIGINT NOT NULL,
  user_id BIGINT NOT NULL,
  content TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  operation TEXT NOT NULL CHECK (operation IN ('INSERT','UPDATE','DELETE'))
);

-- Functions to log history
CREATE OR REPLACE FUNCTION trg_users_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_users_history()
RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    INSERT INTO users_history (id, username, created_at, updated_at, changed_at, operation)
    VALUES (NEW.id, NEW.username, NEW.created_at, NEW.updated_at, now(), 'INSERT');
    RETURN NEW;
  ELSIF (TG_OP = 'UPDATE') THEN
    INSERT INTO users_history (id, username, created_at, updated_at, changed_at, operation)
    VALUES (OLD.id, OLD.username, OLD.created_at, OLD.updated_at, now(), 'UPDATE');
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO users_history (id, username, created_at, updated_at, changed_at, operation)
    VALUES (OLD.id, OLD.username, OLD.created_at, OLD.updated_at, now(), 'DELETE');
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_posts_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION trg_posts_history()
RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'INSERT') THEN
    INSERT INTO posts_history (id, user_id, content, created_at, updated_at, changed_at, operation)
    VALUES (NEW.id, NEW.user_id, NEW.content, NEW.created_at, NEW.updated_at, now(), 'INSERT');
    RETURN NEW;
  ELSIF (TG_OP = 'UPDATE') THEN
    INSERT INTO posts_history (id, user_id, content, created_at, updated_at, changed_at, operation)
    VALUES (OLD.id, OLD.user_id, OLD.content, OLD.created_at, OLD.updated_at, now(), 'UPDATE');
    RETURN NEW;
  ELSIF (TG_OP = 'DELETE') THEN
    INSERT INTO posts_history (id, user_id, content, created_at, updated_at, changed_at, operation)
    VALUES (OLD.id, OLD.user_id, OLD.content, OLD.created_at, OLD.updated_at, now(), 'DELETE');
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

-- Triggers
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'users_set_updated_at'
  ) THEN
    CREATE TRIGGER users_set_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION trg_users_set_updated_at();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'users_history_trigger'
  ) THEN
    CREATE TRIGGER users_history_trigger
    AFTER INSERT OR UPDATE OR DELETE ON users
    FOR EACH ROW EXECUTE FUNCTION trg_users_history();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'posts_set_updated_at'
  ) THEN
    CREATE TRIGGER posts_set_updated_at
    BEFORE UPDATE ON posts
    FOR EACH ROW EXECUTE FUNCTION trg_posts_set_updated_at();
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'posts_history_trigger'
  ) THEN
    CREATE TRIGGER posts_history_trigger
    AFTER INSERT OR UPDATE OR DELETE ON posts
    FOR EACH ROW EXECUTE FUNCTION trg_posts_history();
  END IF;
END $$;
