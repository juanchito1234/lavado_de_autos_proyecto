-- In a maintenance transaction, set app.tenant_id and acquire the same tenant lock
-- as the online command handler. Personal identifiers such as plates stay in the
-- privacy-managed table. Restore schedule, price and status from immutable events.
WITH latest AS (
 SELECT DISTINCT ON (booking_id) booking_id,payload FROM booking_event ORDER BY booking_id,version DESC
)
UPDATE booking b SET start_time=(l.payload->>'start_time')::timestamptz,
 end_time=(l.payload->>'end_time')::timestamptz,
 price_cents=(l.payload->>'price_cents')::integer,
 fee_cents=(l.payload->>'fee_cents')::integer,status=l.payload->>'status'
FROM latest l WHERE b.id=l.booking_id;
