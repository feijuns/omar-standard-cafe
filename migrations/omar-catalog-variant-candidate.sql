-- STAGING ONLY. Apply once to old schema (90bc106), after backup and checking
-- PRAGMA table_info for both tables. NOT for fresh schema or repeated execution.
ALTER TABLE order_items ADD COLUMN variant_id TEXT;
CREATE TABLE IF NOT EXISTS deleted_order_items AS
 SELECT id,order_id,product_id,product_name,variant,quantity,unit_price,line_total FROM order_items WHERE 0;
ALTER TABLE deleted_order_items ADD COLUMN variant_id TEXT;
-- Historical rows intentionally remain NULL. Existing names/prices untouched.
