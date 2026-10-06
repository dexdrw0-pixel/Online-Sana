-- =============================================================================
-- sana.sqlite — Sana Clinic Dashboard — LOCAL SQLite schema
-- -----------------------------------------------------------------------------
-- Single-file baseline replacing supabase/migrations/* + provision.js.
-- Idempotent (IF NOT EXISTS) so `openDatabase()` can run it on every boot.
--
-- Type mapping vs the old PostgreSQL schema (see migration plan, Phase 1):
--   uuid            -> TEXT            (crypto.randomUUID() in application code)
--   jsonb           -> TEXT            (JSON.stringify/parse at the app boundary)
--   timestamptz     -> TEXT ISO-8601 UTC  (YYYY-MM-DDTHH:MM:SS.sssZ)
--   date            -> TEXT (YYYY-MM-DD)
--   time            -> TEXT (HH:MM:SS)
--   numeric (money) -> INTEGER cents   (price, amount_paid, amount, unit_price,
--                                       subtotal, unit_cost => x100)
--   numeric (qty)   -> REAL            (quantity_on_hand, quantity_change,
--                                       reorder_threshold, plan_items.quantity)
--   boolean         -> INTEGER 0/1
--   bigint          -> INTEGER
--
-- RLS policies are omitted (the app role was the table owner, which bypasses
-- them anyway); access control lives in the main-process IPC / LAN layer).
-- =============================================================================

-- ── App users (replaces Supabase auth.users) ────────────────────────────────
CREATE TABLE IF NOT EXISTS app_users (
    id            TEXT PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    owner_name    TEXT,
    phone         TEXT,
    is_active     INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── Sessions (opaque bearer tokens for the IPC/LAN auth layer) ─────────────
CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx    ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);

-- ── Clinics (multi-tenant root; license_id links to the Supabase license) ──
CREATE TABLE IF NOT EXISTS clinics (
    id                   TEXT PRIMARY KEY,
    user_id              TEXT UNIQUE REFERENCES app_users(id),
    name                 TEXT NOT NULL,
    phone                TEXT,
    address              TEXT,
    business_hours_open  TEXT,
    business_hours_close TEXT,
    instagram_handle     TEXT,
    facebook_page        TEXT,
    logo_url             TEXT,
    is_active            INTEGER NOT NULL DEFAULT 0,
    created_at           TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    owner_name           TEXT,
    plan                 TEXT NOT NULL DEFAULT 'basic' CHECK (plan IN ('basic','premium')),
    email                TEXT,
    ai_webhook_url       TEXT,
    currency             TEXT NOT NULL DEFAULT 'DZD',
    slot_buffer_minutes  INTEGER NOT NULL DEFAULT 10,
    license_id           TEXT UNIQUE
);

-- ── Patients ────────────────────────────────────────────────────────────────
-- name_search: ASCII-folded (lowercase + diacritics stripped) copy of `name`,
-- populated at write time so SQLite LIKE finds accented French names (é, à, ç)
-- even when the query is typed without accents. See db/converters.js foldForSearch.
CREATE TABLE IF NOT EXISTS patients (
    id           TEXT PRIMARY KEY,
    clinic_id    TEXT NOT NULL REFERENCES clinics(id),
    name         TEXT NOT NULL,
    phone_number TEXT,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    notes        TEXT,
    name_search  TEXT NOT NULL DEFAULT ''
);

-- ── Doctors ─────────────────────────────────────────────────────────────────
-- working_hours: JSON text { open, close, daysOff[] } (stringify/parse at boundary).
CREATE TABLE IF NOT EXISTS doctors (
    id            TEXT PRIMARY KEY,
    clinic_id     TEXT NOT NULL REFERENCES clinics(id),
    name          TEXT NOT NULL,
    specialty     TEXT,
    phone         TEXT,
    is_active     INTEGER NOT NULL DEFAULT 1,
    color         TEXT,
    working_hours TEXT
);

-- ── Services (price stored in cents) ────────────────────────────────────────
CREATE TABLE IF NOT EXISTS services (
    id        TEXT PRIMARY KEY,
    clinic_id TEXT NOT NULL REFERENCES clinics(id),
    name      TEXT NOT NULL,
    price     INTEGER NOT NULL DEFAULT 0,
    duration  INTEGER NOT NULL DEFAULT 30
);

-- ── Appointments ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS appointments (
    id                TEXT PRIMARY KEY,
    clinic_id         TEXT NOT NULL REFERENCES clinics(id),
    doctor_id         TEXT REFERENCES doctors(id),
    patient_id        TEXT REFERENCES patients(id),
    appointment_date  TEXT NOT NULL,  -- YYYY-MM-DD
    appointment_time  TEXT NOT NULL,  -- HH:MM:SS
    status            TEXT NOT NULL DEFAULT 'Booked',
    service_requested TEXT,
    price             INTEGER NOT NULL DEFAULT 0,
    amount_paid       INTEGER NOT NULL DEFAULT 0,
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    reminder_sent     INTEGER NOT NULL DEFAULT 0,
    completed_at      TEXT,
    canceled_at       TEXT
);

-- ── Payments: single source of truth for money movement ─────────────────────
-- Each row is one received payment against exactly one owner (an appointment or
-- a treatment plan). Balances are derived; amount is stored in cents.
-- voided_at > now() = soft-voided (kept for audit, excluded from all sums).
CREATE TABLE IF NOT EXISTS payments (
    id             TEXT PRIMARY KEY,
    clinic_id      TEXT NOT NULL REFERENCES clinics(id),
    patient_id     TEXT,
    owner_type     TEXT NOT NULL CHECK (owner_type IN ('appointment','treatment_plan')),
    owner_id       TEXT NOT NULL,
    appointment_id TEXT,
    amount         INTEGER NOT NULL DEFAULT 0,
    method         TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','transfer')),
    note           TEXT NOT NULL DEFAULT '',
    paid_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    created_by     TEXT,
    created_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    voided_at      TEXT
);

-- ── Treatment plans ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS treatment_plans (
    id          TEXT PRIMARY KEY,
    patient_id  TEXT NOT NULL REFERENCES patients(id),
    clinic_id   TEXT NOT NULL REFERENCES clinics(id),
    doctor_id   TEXT REFERENCES doctors(id),
    diagnosis   TEXT NOT NULL,
    procedures  TEXT,
    status      TEXT NOT NULL DEFAULT 'In Progress',
    notes       TEXT,
    created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    status_time TEXT,
    approved_by TEXT,
    approved_at TEXT,
    updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── Treatment plan line items ───────────────────────────────────────────────
-- quantity/discount_pct are legacy (always written 1 / 0); unit_price + subtotal
-- are the money fields (cents).
CREATE TABLE IF NOT EXISTS treatment_plan_items (
    id           TEXT PRIMARY KEY,
    plan_id      TEXT NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
    description  TEXT NOT NULL DEFAULT '',
    quantity     REAL NOT NULL DEFAULT 1,
    unit_price   INTEGER NOT NULL DEFAULT 0,
    discount_pct REAL NOT NULL DEFAULT 0,
    subtotal     INTEGER NOT NULL DEFAULT 0,
    sort_order   INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── Treatment plan status history (audit trail) ─────────────────────────────
CREATE TABLE IF NOT EXISTS treatment_plan_status_history (
    id          TEXT PRIMARY KEY,
    plan_id     TEXT NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status   TEXT NOT NULL,
    changed_by  TEXT,
    changed_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    note        TEXT NOT NULL DEFAULT ''
);

-- ── Patient notes ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS patient_notes (
    id        TEXT PRIMARY KEY,
    patient_id TEXT NOT NULL REFERENCES patients(id),
    clinic_id  TEXT NOT NULL REFERENCES clinics(id),
    doctor_id  TEXT REFERENCES doctors(id),
    note_text  TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── Patient files (rows in DB, bytes on disk under data/patient_files/) ─────
CREATE TABLE IF NOT EXISTS patient_files (
    id              TEXT PRIMARY KEY,
    patient_id      TEXT REFERENCES patients(id),
    clinic_id       TEXT NOT NULL REFERENCES clinics(id),
    file_url        TEXT NOT NULL DEFAULT '',
    file_type       TEXT NOT NULL DEFAULT '',
    file_size_bytes INTEGER NOT NULL DEFAULT 0,
    uploaded_by     TEXT REFERENCES doctors(id),
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    file_name       TEXT NOT NULL DEFAULT '',
    stored_name     TEXT NOT NULL DEFAULT ''
);

-- ── Inventory ───────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS inventory_items (
    id                TEXT PRIMARY KEY,
    clinic_id         TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
    name              TEXT NOT NULL,
    category          TEXT,
    unit              TEXT NOT NULL DEFAULT 'unit',
    quantity_on_hand  REAL NOT NULL DEFAULT 0,
    reorder_threshold REAL NOT NULL DEFAULT 0,
    unit_cost         INTEGER,
    supplier          TEXT,
    expiry_date       TEXT,  -- YYYY-MM-DD
    created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS inventory_transactions (
    id              TEXT PRIMARY KEY,
    clinic_id       TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
    item_id         TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    change_type     TEXT NOT NULL CHECK (change_type IN ('restock','usage','adjustment','waste')),
    quantity_change REAL NOT NULL,
    note            TEXT,
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── AI chat sessions ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS conversations (
    id         TEXT PRIMARY KEY,
    clinic_id  TEXT NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
    title      TEXT NOT NULL DEFAULT 'New conversation',
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    user_id    TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
    channel    TEXT NOT NULL DEFAULT 'dashboard'
);

-- metadata: JSON text (default '{}')
CREATE TABLE IF NOT EXISTS chat_messages (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role            TEXT NOT NULL CHECK (role IN ('user','assistant','system','tool')),
    content         TEXT NOT NULL DEFAULT '',
    metadata        TEXT NOT NULL DEFAULT '{}',
    created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- ── Indexes (parity with the old migration set) ─────────────────────────────
CREATE INDEX IF NOT EXISTS idx_appointments_clinic_date_time ON appointments  (clinic_id, appointment_date, appointment_time);
CREATE INDEX IF NOT EXISTS idx_appointments_doctor_date       ON appointments  (doctor_id, appointment_date);
CREATE INDEX IF NOT EXISTS idx_appointments_patient_clinic    ON appointments  (patient_id, clinic_id);
CREATE INDEX IF NOT EXISTS appointments_patient_created_idx   ON appointments  (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS appointments_doctor_day_idx        ON appointments  (clinic_id, doctor_id, appointment_date, appointment_time);

CREATE INDEX IF NOT EXISTS idx_chat_messages_conversation_id  ON chat_messages (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_conversations_clinic_id        ON conversations (clinic_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_clinic_user      ON conversations (clinic_id, user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_doctors_clinic_active          ON doctors       (clinic_id, is_active);

CREATE INDEX IF NOT EXISTS payments_owner_idx                 ON payments      (clinic_id, owner_type, owner_id);
CREATE INDEX IF NOT EXISTS payments_patient_idx               ON payments      (clinic_id, patient_id, paid_at DESC);
CREATE INDEX IF NOT EXISTS payments_voided_idx                ON payments      (clinic_id, owner_type, owner_id, voided_at);

CREATE INDEX IF NOT EXISTS idx_patient_files_patient          ON patient_files (patient_id, clinic_id);
CREATE INDEX IF NOT EXISTS patient_files_patient_idx          ON patient_files (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_patient_notes_patient          ON patient_notes (patient_id, clinic_id);
CREATE INDEX IF NOT EXISTS patient_notes_patient_idx          ON patient_notes (clinic_id, patient_id, created_at DESC);

CREATE INDEX IF NOT EXISTS patients_clinic_search             ON patients     (clinic_id, name_search);
CREATE INDEX IF NOT EXISTS idx_patients_clinic_name           ON patients     (clinic_id, lower(name));
CREATE INDEX IF NOT EXISTS idx_patients_clinic_phone          ON patients     (clinic_id, phone_number);

CREATE INDEX IF NOT EXISTS idx_services_clinic_name           ON services     (clinic_id, lower(name));

CREATE INDEX IF NOT EXISTS treatment_plan_items_plan_idx      ON treatment_plan_items (plan_id, sort_order);
CREATE INDEX IF NOT EXISTS treatment_plan_status_history_plan_idx ON treatment_plan_status_history (plan_id, changed_at DESC);
CREATE INDEX IF NOT EXISTS idx_treatment_plans_patient        ON treatment_plans (patient_id, clinic_id);
CREATE INDEX IF NOT EXISTS treatment_plans_patient_idx        ON treatment_plans (clinic_id, patient_id, created_at DESC);

-- ── Triggers ────────────────────────────────────────────────────────────────
-- Ported from migration 00001: apply_inventory_transaction + conversation
-- timestamp. `now()` becomes strftime('%Y-%m-%dT%H:%M:%fZ','now') so the stored
-- TEXT stays in the same ISO-8601 UTC format the application writes.

-- 1. inventory_transactions INSERT adjusts inventory_items.quantity_on_hand.
CREATE TRIGGER IF NOT EXISTS trg_apply_inventory_transaction
AFTER INSERT ON inventory_transactions
FOR EACH ROW
BEGIN
    UPDATE inventory_items
       SET quantity_on_hand = quantity_on_hand + NEW.quantity_change,
           updated_at       = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = NEW.item_id;
END;

-- 2. chat_messages INSERT bumps conversations.updated_at.
CREATE TRIGGER IF NOT EXISTS on_chat_message_insert
AFTER INSERT ON chat_messages
FOR EACH ROW
BEGIN
    UPDATE conversations
       SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
     WHERE id = NEW.conversation_id;
END;