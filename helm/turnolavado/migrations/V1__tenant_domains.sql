-- Run as schema owner. Application connections use an unprivileged login.
CREATE TABLE tenant_registry(id uuid PRIMARY KEY);
CREATE TABLE tenant(tenant_id uuid PRIMARY KEY REFERENCES tenant_registry, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), status text DEFAULT 'ACTIVE');
CREATE TABLE role(name text PRIMARY KEY);
INSERT INTO role VALUES ('OWNER'),('ADMIN'),('EMPLOYEE'),('CLIENT');
CREATE TABLE app_user(tenant_id uuid REFERENCES tenant, id uuid DEFAULT gen_random_uuid(), telegram_id text, full_name text, email text, password_hash text, active boolean DEFAULT true, version int DEFAULT 1, consent_hash text, consent_at timestamptz, promotions boolean DEFAULT false, PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,telegram_id), UNIQUE(tenant_id,email));
CREATE TABLE user_role(tenant_id uuid,user_id uuid,name text REFERENCES role, PRIMARY KEY(tenant_id,user_id), FOREIGN KEY(tenant_id,user_id) REFERENCES app_user);
CREATE TABLE refresh_session(tenant_id uuid,user_id uuid, digest text PRIMARY KEY,expires_at timestamptz NOT NULL, FOREIGN KEY(tenant_id,user_id) REFERENCES app_user);
CREATE TABLE service_catalog(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),name text NOT NULL,description text DEFAULT '',default_duration_min int CHECK(default_duration_min BETWEEN 1 AND 1440),active boolean DEFAULT true,PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,name));
CREATE TABLE vehicle_type(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),type text NOT NULL,PRIMARY KEY(tenant_id,id),UNIQUE(tenant_id,type));
CREATE TABLE pricing(tenant_id uuid,service_id uuid,vehicle_type_id uuid,price_cents int CHECK(price_cents>0),PRIMARY KEY(tenant_id,service_id,vehicle_type_id),FOREIGN KEY(tenant_id,service_id) REFERENCES service_catalog, FOREIGN KEY(tenant_id,vehicle_type_id) REFERENCES vehicle_type);
CREATE TABLE schedule(tenant_id uuid REFERENCES tenant,day_of_week int CHECK(day_of_week BETWEEN 0 AND 6),open_time time,close_time time,max_positions int CHECK(max_positions>=0),max_staff int CHECK(max_staff>=0),PRIMARY KEY(tenant_id,day_of_week),CHECK(open_time<close_time));
CREATE TABLE capacity_slot(tenant_id uuid REFERENCES tenant,date date,start_time time,end_time time,max_positions int CHECK(max_positions>=0),max_staff int CHECK(max_staff>=0),PRIMARY KEY(tenant_id,date,start_time),CHECK(start_time<end_time));
CREATE TABLE booking(tenant_id uuid,id uuid DEFAULT gen_random_uuid(),client_id uuid,service_id uuid,vehicle_type_id uuid,plate text NOT NULL,start_time timestamptz,end_time timestamptz,status text CHECK(status IN ('PENDING','CONFIRMED','IN_PROGRESS','COMPLETED','CANCELLED')),price_cents int,fee_cents int DEFAULT 0,created_at timestamptz DEFAULT now(),PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,client_id) REFERENCES app_user,FOREIGN KEY(tenant_id,service_id,vehicle_type_id) REFERENCES pricing,CHECK(start_time<end_time));
CREATE INDEX booking_time ON booking(tenant_id,start_time,end_time);
CREATE TABLE booking_event(tenant_id uuid,booking_id uuid,version int,event text,payload jsonb,created_at timestamptz DEFAULT now(),PRIMARY KEY(tenant_id,booking_id,version));
CREATE TABLE payment(tenant_id uuid,booking_id uuid,id uuid DEFAULT gen_random_uuid(),provider_tx_id text,url text,status text NOT NULL,amount_cents int NOT NULL,intent text,PRIMARY KEY(tenant_id,id),FOREIGN KEY(tenant_id,booking_id) REFERENCES booking);
CREATE UNIQUE INDEX one_active_payment ON payment(tenant_id,booking_id) WHERE status NOT IN ('FAILED','EXPIRED');
CREATE TABLE outbox(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),topic text,event text,payload jsonb,published_at timestamptz,created_at timestamptz DEFAULT now(),PRIMARY KEY(tenant_id,id));
CREATE INDEX pending_events ON outbox(tenant_id,created_at) WHERE published_at IS NULL;
CREATE TABLE notification(tenant_id uuid REFERENCES tenant,key text,chat text,body text,run_at timestamptz DEFAULT now(),sent_at timestamptz,booking_id uuid,reminder boolean DEFAULT false,attempts int DEFAULT 0,PRIMARY KEY(tenant_id,key));
CREATE TABLE report_request(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),requested_by uuid,object_key text,created_at timestamptz DEFAULT now(),PRIMARY KEY(tenant_id,id));
CREATE TABLE audit_log(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),user_id uuid,role text,action text,entity text,entity_id uuid,timestamp timestamptz DEFAULT now(),PRIMARY KEY(tenant_id,id));
CREATE INDEX audit_time ON audit_log(tenant_id,timestamp);
CREATE TABLE incident(tenant_id uuid REFERENCES tenant,id uuid DEFAULT gen_random_uuid(),description text,created_at timestamptz DEFAULT now(),reference text,filed_at timestamptz,PRIMARY KEY(tenant_id,id));
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['tenant','app_user','user_role','refresh_session','service_catalog','vehicle_type','pricing','schedule','capacity_slot','booking','booking_event','payment','outbox','notification','report_request','audit_log','incident'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY isolate ON %I USING (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id = nullif(current_setting(''app.tenant_id'',true),'''')::uuid)',t);
 END LOOP;
END $$;
GRANT USAGE ON SCHEMA public TO lavadero_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO lavadero_app;
REVOKE UPDATE,DELETE ON booking_event,tenant_registry FROM lavadero_app;
REVOKE INSERT,UPDATE,DELETE ON role FROM lavadero_app;
