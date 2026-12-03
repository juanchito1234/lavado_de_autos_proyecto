CREATE TABLE report_subscription(tenant_id uuid,user_id uuid,last_month date,PRIMARY KEY(tenant_id,user_id),FOREIGN KEY(tenant_id,user_id) REFERENCES app_user);
ALTER TABLE report_subscription ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_subscription FORCE ROW LEVEL SECURITY;
CREATE POLICY isolate ON report_subscription USING(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid) WITH CHECK(tenant_id=nullif(current_setting('app.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON report_subscription TO lavadero_app;
DO $$ BEGIN
 IF to_regclass('public.flyway_schema_history') IS NOT NULL THEN REVOKE ALL ON flyway_schema_history FROM lavadero_app; END IF;
END $$;
