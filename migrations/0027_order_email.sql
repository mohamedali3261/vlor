-- Optional customer email so order status updates can be emailed; existing rows stay NULL.
ALTER TABLE orders ADD COLUMN customer_email TEXT;
