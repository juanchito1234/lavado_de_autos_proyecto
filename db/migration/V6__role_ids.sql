ALTER TABLE role ADD COLUMN id uuid UNIQUE DEFAULT gen_random_uuid() NOT NULL;
