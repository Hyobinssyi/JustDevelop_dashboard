-- #46. Expose only the existing route activation time to authenticated server DB roles.
BEGIN;
SET LOCAL search_path = pg_catalog;

DO $access$
DECLARE
  config_table text;
  reader text;
BEGIN
  FOREACH config_table IN ARRAY ARRAY['metal_flow_config', 'implant_flow_config'] LOOP
    -- A project may have the metal route without the later implant migration.
    CONTINUE WHEN to_regclass(format('bandoche.%I', config_table)) IS NULL;
    FOR reader IN SELECT rolname FROM pg_roles WHERE rolname IN ('bandoche_app', 'fabscope_dashboard') LOOP
      EXECUTE format('GRANT SELECT (first_lot_at) ON bandoche.%I TO %I', config_table, reader);
      EXECUTE format('DROP POLICY IF EXISTS %I ON bandoche.%I', reader || '_route_start', config_table);
      EXECUTE format('CREATE POLICY %I ON bandoche.%I FOR SELECT TO %I USING (true)',
                     reader || '_route_start', config_table, reader);
    END LOOP;
  END LOOP;
END
$access$;

COMMIT;
