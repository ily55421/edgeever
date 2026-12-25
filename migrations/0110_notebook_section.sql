ALTER TABLE notebooks ADD COLUMN section TEXT NOT NULL DEFAULT 'notebook'
  CHECK (section IN ('notebook', 'wiki'));
