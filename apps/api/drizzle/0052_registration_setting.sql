-- Owner-controlled public registration (per-tenant setting). At most one
-- optional row per tenant; a missing row means closed (registration_open
-- defaults to false). Existing users, invitations and credentials are not
-- touched; the invitation flow stays unchanged.
CREATE TABLE tenant_settings (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  registration_open boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);