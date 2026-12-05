-- Jobcerta Setup: its own schema and role. Setup never reads or writes another app's tables; it
-- stages here and commits through each master app's import API (docs/APP-CONTRACTS.md).
-- Run once as the database owner. Re-running is refused by the migration record.
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'setup_app') THEN
    CREATE ROLE setup_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
  END IF;
END $$;

CREATE SCHEMA setup;
REVOKE ALL ON SCHEMA setup FROM PUBLIC;

CREATE TABLE setup.schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO setup.schema_migrations (name) VALUES ('001-setup-foundation.sql');

-- The firm. Its id is THE firm id across the whole suite (decision 5 Dec 2026): Setup creates it and
-- registers the same id with every app (Quoting's company, the timesheet's client, HR, Finance, MIS).
CREATE TABLE setup.firms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> '' AND length(name) <= 200),
  legal_name text CHECK (length(legal_name) <= 200),
  company_number text CHECK (company_number ~ '^[A-Z0-9]{8}$'),
  vat_number text CHECK (vat_number ~ '^GB[0-9]{9}([0-9]{3})?$'),
  cis_registered boolean NOT NULL DEFAULT false,
  year_start_month integer NOT NULL DEFAULT 4 CHECK (year_start_month BETWEEN 1 AND 12),
  pay_frequency text NOT NULL DEFAULT 'weekly' CHECK (pay_frequency IN ('weekly', 'fortnightly', 'four_weekly', 'monthly')),
  apps text[] NOT NULL DEFAULT ARRAY['hr', 'timesheet', 'scheduling', 'quoting', 'finance', 'mis'],
  run_by text NOT NULL DEFAULT 'self' CHECK (run_by IN ('self', 'service')),
  owner_email text NOT NULL CHECK (owner_email = lower(owner_email) AND owner_email LIKE '%_@_%'),
  status text NOT NULL DEFAULT 'setting_up' CHECK (status IN ('setting_up', 'live')),
  went_live_at timestamptz,
  -- Staging copies are deleted 30 days after go-live (decision 5 Dec 2026).
  purge_after date GENERATED ALWAYS AS ((went_live_at AT TIME ZONE 'UTC')::date + 30) STORED,
  purged_at timestamptz,
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1
);

-- Each app the firm has been registered with, and what it answered.
CREATE TABLE setup.firm_apps (
  firm_id uuid NOT NULL REFERENCES setup.firms(id),
  app text NOT NULL CHECK (app IN ('hr', 'timesheet', 'scheduling', 'quoting', 'finance', 'mis', 'signin')),
  registered_at timestamptz,
  error text,
  PRIMARY KEY (firm_id, app)
);

-- One batch per phase: every file uploaded for that phase is added to it and the whole batch is
-- re-matched and re-checked, so a person in Xero and in the template becomes one record.
CREATE TABLE setup.batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id uuid NOT NULL REFERENCES setup.firms(id),
  phase text NOT NULL CHECK (phase IN ('people', 'quoting')),
  -- Files as uploaded: name, source, sheet, column mapping, columns dropped (bank), row count.
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Cleaned rows from every file (people) or the parsed workbook (quoting). Bank details never reach here.
  staged jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Fixes typed in Setup, by record ref and field. They survive a re-upload.
  fixes jsonb NOT NULL DEFAULT '{}'::jsonb,
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE (firm_id, phase)
);

-- One row per person, rate or kit after matching and checking: what it is, where it came from, what
-- is wrong with it and what happened to it. "Nothing silently lost": every source row ends in one of
-- these outcomes.
CREATE TABLE setup.records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  firm_id uuid NOT NULL REFERENCES setup.firms(id),
  batch_id uuid NOT NULL REFERENCES setup.batches(id),
  kind text NOT NULL CHECK (kind IN ('person', 'rate', 'kit')),
  ref text NOT NULL,
  label text NOT NULL,
  data jsonb NOT NULL,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  problems jsonb NOT NULL DEFAULT '[]'::jsonb,
  outcome text NOT NULL CHECK (outcome IN ('new', 'merge', 'failed', 'skipped', 'committed', 'commit_failed')),
  skip_reason text,
  target_id text,
  commit_error text,
  committed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (firm_id, kind, ref)
);
CREATE INDEX records_batch ON setup.records (batch_id, kind);

-- Every downstream copy a committed record should produce (one HR person: a timesheet worker and a
-- sign-in), and whether Verify found it.
CREATE TABLE setup.traces (
  record_id uuid NOT NULL REFERENCES setup.records(id) ON DELETE CASCADE,
  firm_id uuid NOT NULL REFERENCES setup.firms(id),
  app text NOT NULL,
  expected text NOT NULL,
  status text NOT NULL DEFAULT 'expected' CHECK (status IN ('expected', 'present', 'missing', 'different')),
  detail text,
  checked_at timestamptz,
  PRIMARY KEY (record_id, app, expected)
);

-- Column mappings remembered per firm and file layout, so the next Xero export maps itself.
CREATE TABLE setup.column_maps (
  firm_id uuid NOT NULL REFERENCES setup.firms(id),
  layout text NOT NULL,
  mapping jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (firm_id, layout)
);

-- Append-only log of what Setup did and who did it.
CREATE TABLE setup.events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  firm_id uuid REFERENCES setup.firms(id),
  at timestamptz NOT NULL DEFAULT now(),
  actor text NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE FUNCTION setup.events_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'setup.events is append-only'; END $$;
CREATE TRIGGER events_append_only BEFORE UPDATE OR DELETE ON setup.events FOR EACH ROW EXECUTE FUNCTION setup.events_append_only();

GRANT USAGE ON SCHEMA setup TO setup_app;
GRANT SELECT, INSERT, UPDATE ON setup.firms, setup.firm_apps, setup.batches, setup.column_maps TO setup_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON setup.records, setup.traces TO setup_app;
GRANT SELECT, INSERT ON setup.events TO setup_app;
GRANT DELETE ON setup.batches, setup.column_maps TO setup_app;

COMMIT;
