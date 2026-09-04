-- BU-Schlüssel-Typ für Import-Kategorisierung (P0-06).
-- Werte aus src/seed/tax_keys.json: USt, VSt, §13b, UStfrei, steuerfrei, keine.
ALTER TABLE tax_keys ADD COLUMN IF NOT EXISTS tax_type text;
