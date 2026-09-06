-- Missing accounts required by the supported domestic 7/19 invoice writer.
-- Do not create a partial chart before the empty-database JSON seed runs.
-- Existing labels, IDs and classifications are never changed.
INSERT INTO chart_of_accounts(id,tenant_id,framework,number,name,is_default,show_in_menu,created_at,updated_at)
SELECT gen_random_uuid(),t.tenant_id,'04',v.number,v.name,true,true,now(),now()
FROM (SELECT DISTINCT tenant_id FROM chart_of_accounts WHERE framework='04') t
CROSS JOIN (VALUES
  ('3801','Umsatzsteuer 7%'),
  ('3811','Umsatzsteuer nicht fällig 7%'),
  ('3816','Umsatzsteuer nicht fällig 19%')
) AS v(number,name)
WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts c WHERE c.tenant_id=t.tenant_id AND c.framework='04' AND c.number=v.number)
ON CONFLICT (tenant_id,framework,number) DO NOTHING;
