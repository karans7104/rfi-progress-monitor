/**
 * Database schema. Chainage is stored as whole metres from the start of the package
 * (12+300 -> 12300). Every range is half-open [from_m, to_m), so 10+000..10+500 and
 * 10+500..11+000 touch but do not overlap, and length = to_m - from_m.
 */
export const STATUSES_HOLDING_RANGE = `('SUBMITTED','SCHEDULED','INSPECTED','APPROVED','PARTLY_APPROVED')`;

export const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE IF NOT EXISTS schema_migrations (
  version INT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','contractor','engineer','pm')),
  company TEXT,
  pw_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role <> 'contractor' OR company IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS packages (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  start_m INT NOT NULL DEFAULT 0,
  end_m INT NOT NULL DEFAULT 20000,
  contractor_company TEXT NOT NULL,
  CHECK (start_m >= 0 AND end_m > start_m)
);

CREATE TABLE IF NOT EXISTS package_engineers (
  package_id INT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (package_id, user_id)
);

-- Layer order, bottom (seq 1) to top.
CREATE TABLE IF NOT EXISTS layers (
  id SERIAL PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  seq INT NOT NULL,
  CONSTRAINT layers_seq_unique UNIQUE (seq) DEFERRABLE INITIALLY DEFERRED
);

-- Variant A: hours to wait after a layer is approved before the next layer can be requested.
CREATE TABLE IF NOT EXISTS curing_times (
  layer_id INT PRIMARY KEY REFERENCES layers(id) ON DELETE CASCADE,
  hours INT NOT NULL DEFAULT 0 CHECK (hours >= 0)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rfi_counters (
  package_id INT NOT NULL REFERENCES packages(id),
  layer_id INT NOT NULL REFERENCES layers(id),
  last_seq INT NOT NULL,
  PRIMARY KEY (package_id, layer_id)
);

CREATE TABLE IF NOT EXISTS rfis (
  id SERIAL PRIMARY KEY,
  rfi_number TEXT NOT NULL,          -- PKG-1/GSB/0042 (shared by all revisions)
  revision INT NOT NULL DEFAULT 0,   -- 0 = original, 1 = R1 ...
  package_id INT NOT NULL REFERENCES packages(id),
  layer_id INT NOT NULL REFERENCES layers(id),
  from_m INT NOT NULL,
  to_m INT NOT NULL,
  requested_from_m INT NOT NULL,     -- range originally asked for (before a partial approval)
  requested_to_m INT NOT NULL,
  status TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by INT NOT NULL REFERENCES users(id),
  submitted_at TIMESTAMPTZ,
  scheduled_for TIMESTAMPTZ,
  scheduled_by INT REFERENCES users(id),
  inspected_at TIMESTAMPTZ,
  inspected_by INT REFERENCES users(id),
  inspection_notes TEXT,
  decided_at TIMESTAMPTZ,
  decided_by INT REFERENCES users(id),
  decision_reason TEXT,
  revoked_at TIMESTAMPTZ,
  revoked_by INT REFERENCES users(id),
  revoke_reason TEXT,
  at_risk BOOLEAN NOT NULL DEFAULT false,
  at_risk_reason TEXT,
  parent_id INT REFERENCES rfis(id),
  superseded_by INT REFERENCES rfis(id),
  version INT NOT NULL DEFAULT 1,    -- optimistic lock: every change bumps it
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT rfis_number_rev_unique UNIQUE (rfi_number, revision),
  CONSTRAINT rfis_range_valid CHECK (to_m > from_m AND from_m >= 0),
  CONSTRAINT rfis_status_valid CHECK (status IN
    ('DRAFT','SUBMITTED','SCHEDULED','INSPECTED','APPROVED','REJECTED','PARTLY_APPROVED','REVOKED')),
  -- Two open or approved RFIs for the same layer may never overlap. Enforced by the database
  -- itself, so even two simultaneous requests cannot both get in.
  CONSTRAINT rfis_no_overlap EXCLUDE USING gist (
    package_id WITH =, layer_id WITH =, int4range(from_m, to_m) WITH &&
  ) WHERE (status IN ${STATUSES_HOLDING_RANGE})
);
CREATE INDEX IF NOT EXISTS rfis_pkg_layer_idx ON rfis (package_id, layer_id, status);

-- Planned km per layer per month (incremental; the dashboard makes it cumulative).
CREATE TABLE IF NOT EXISTS monthly_plans (
  package_id INT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  layer_id INT NOT NULL REFERENCES layers(id) ON DELETE CASCADE,
  month DATE NOT NULL,
  planned_km NUMERIC(8,3) NOT NULL CHECK (planned_km >= 0),
  uploaded_by INT REFERENCES users(id),
  uploaded_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (package_id, layer_id, month)
);

-- Append-only audit trail: who, what, old value, new value, when.
CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL,
  user_id INT,
  user_name TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  old_value JSONB,
  new_value JSONB
);
CREATE INDEX IF NOT EXISTS audit_entity_idx ON audit_log (entity, entity_id);

CREATE OR REPLACE FUNCTION audit_log_is_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS audit_log_no_change ON audit_log;
CREATE TRIGGER audit_log_no_change BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_log_is_append_only();
DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log;
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_log_is_append_only();

INSERT INTO schema_migrations (version) VALUES (1) ON CONFLICT DO NOTHING;
`;
