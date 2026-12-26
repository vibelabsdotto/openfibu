-- Die Pruefsumme eines Abschlusses rechnet die API. Die Datenbank hat sie beim
-- Speichern noch einmal ueber den ganzen Stand gebildet, das dauerte Sekunden.
ALTER TABLE "closing_records" DROP CONSTRAINT IF EXISTS "closing_records_check1";
--> statement-breakpoint
-- Der Stand liegt unveraenderlich in closing_records. Das Protokoll nennt seine
-- Pruefsumme und wiederholt nicht den Inhalt.
-- Konvergent: voller Zielkoerper, unabhaengig vom vorgefundenen Stand.
CREATE OR REPLACE FUNCTION public.closing_insert_audit()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
 INSERT INTO audit_events(id,tenant_id,actor,action,entity,entity_id,reason,after)
 VALUES(gen_random_uuid(),NEW.tenant_id,COALESCE(to_jsonb(NEW)->>'created_by',NULLIF(current_setting('vibe.actor',true),''),current_user),
 TG_ARGV[0] || '.db.insert',TG_ARGV[0],COALESCE(to_jsonb(NEW)->>'closing_id',to_jsonb(NEW)->>'id')::uuid,
 COALESCE(to_jsonb(NEW)->>'reason',to_jsonb(NEW)->>'note',NULLIF(current_setting('vibe.reason',true),''),'Abschlussvorbereitung'),to_jsonb(NEW)-'content_base64'-'snapshot');
 RETURN NULL;
END;
$function$;
