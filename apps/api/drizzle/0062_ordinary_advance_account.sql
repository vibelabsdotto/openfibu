-- Add the missing domestic 7% advance account without changing existing accounts.
-- Accounting roles and tax behavior remain API-owned.
INSERT INTO chart_of_accounts (id, tenant_id, framework, number, name, is_default, show_in_menu)
SELECT gen_random_uuid(), t.id, '04', '3260', 'Erhaltene Anzahlungen 7% USt', true, true
FROM tenants t
ON CONFLICT (tenant_id, framework, number) DO NOTHING;
