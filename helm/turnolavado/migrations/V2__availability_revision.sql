ALTER TABLE tenant ADD COLUMN revision bigint NOT NULL DEFAULT 1;
CREATE INDEX capacity_day ON capacity_slot(tenant_id,date,start_time);
CREATE INDEX notification_due ON notification(tenant_id,run_at) WHERE sent_at IS NULL;
ALTER TABLE payment ADD COLUMN refunded_cents integer NOT NULL DEFAULT 0;
