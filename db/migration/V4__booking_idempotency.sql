ALTER TABLE booking ADD COLUMN request_key text;
CREATE UNIQUE INDEX booking_request ON booking(tenant_id,client_id,request_key) WHERE request_key IS NOT NULL;
