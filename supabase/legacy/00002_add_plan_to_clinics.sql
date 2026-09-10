-- Add plan column to clinics table
-- Allowed values: 'basic' or 'premium', default 'basic', not null

ALTER TABLE clinics
  ADD COLUMN plan text NOT NULL DEFAULT 'basic'
  CHECK (plan IN ('basic', 'premium'));

-- Existing rows will get 'basic' as default
