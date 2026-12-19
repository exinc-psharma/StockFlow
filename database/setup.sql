-- =============================================================================
-- StockFlow — Inventory Management System
-- Complete Supabase PostgreSQL Setup Script
-- =============================================================================
-- How to run:
--   1. Open your Supabase project dashboard.
--   2. Go to SQL Editor -> New query.
--   3. Paste this entire script and click "Run".
--
-- Safety notes:
--   - Uses CREATE TABLE IF NOT EXISTS / CREATE OR REPLACE (no DROP TABLE).
--   - Seed data is inserted idempotently (safe to run multiple times).
--   - Enables Row Level Security (RLS) on all application tables.
--   - All stock quantity mutations go through SECURITY DEFINER RPC functions.
-- =============================================================================

-- Ensure pgcrypto is available for gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- =============================================================================
-- 1. TABLES
-- =============================================================================

-- Shared shop inventory products table
CREATE TABLE IF NOT EXISTS public.products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  sku text NOT NULL CHECK (char_length(trim(sku)) BETWEEN 2 AND 40),
  category text NOT NULL CHECK (char_length(trim(category)) BETWEEN 2 AND 60),
  description text CHECK (description IS NULL OR char_length(description) <= 500),
  price numeric(12, 2) NOT NULL CHECK (price >= 0),
  quantity integer NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock integer NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT products_sku_unique UNIQUE (sku)
);

-- Case-insensitive unique index on normalized SKU
CREATE UNIQUE INDEX IF NOT EXISTS idx_products_sku_upper
  ON public.products (upper(trim(sku)));

-- Helpful query indexes for filtering and sorting
CREATE INDEX IF NOT EXISTS idx_products_active
  ON public.products (is_active);

CREATE INDEX IF NOT EXISTS idx_products_category
  ON public.products (category)
  WHERE is_active = true;

-- Immutable stock movement ledger
CREATE TABLE IF NOT EXISTS public.stock_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES public.products (id) ON DELETE RESTRICT,
  user_id uuid NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  performed_by_username text NULL,
  product_name text NOT NULL,
  type text NOT NULL CHECK (type IN ('IN', 'OUT')),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  reason text NOT NULL CHECK (reason IN ('Sale', 'Restock', 'Damaged', 'Return', 'Adjustment', 'Other')),
  notes text CHECK (notes IS NULL OR char_length(notes) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stock_transactions_reason_matches_type CHECK (
    (type = 'IN'  AND reason IN ('Restock', 'Return', 'Adjustment', 'Other')) OR
    (type = 'OUT' AND reason IN ('Sale', 'Damaged', 'Adjustment', 'Other'))
  )
);

-- Indexes for analytics, filtering, and newest-first history
CREATE INDEX IF NOT EXISTS idx_stock_tx_created_at
  ON public.stock_transactions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_stock_tx_product_id
  ON public.stock_transactions (product_id);

CREATE INDEX IF NOT EXISTS idx_stock_tx_type_reason
  ON public.stock_transactions (type, reason);

-- =============================================================================
-- 2. UPDATED_AT TRIGGER & NORMALIZATION TRIGGER
-- =============================================================================

CREATE OR REPLACE FUNCTION public.handle_product_before_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.name := trim(NEW.name);
  NEW.sku := upper(trim(NEW.sku));
  NEW.category := trim(NEW.category);

  IF NEW.description IS NOT NULL THEN
    NEW.description := NULLIF(trim(NEW.description), '');
  END IF;

  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_before_write ON public.products;
CREATE TRIGGER trg_products_before_write
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_product_before_write();

-- =============================================================================
-- 3. ROW LEVEL SECURITY (RLS) & LEAST-PRIVILEGE GRANTS
-- =============================================================================

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transactions ENABLE ROW LEVEL SECURITY;

-- Remove any default broad privileges
REVOKE ALL ON TABLE public.products FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.stock_transactions FROM PUBLIC, anon, authenticated;

-- Products: authenticated users share one inventory.
-- Direct writes to `quantity` are intentionally NOT granted.
GRANT SELECT ON TABLE public.products TO authenticated;
GRANT INSERT (name, sku, category, description, price, min_stock) ON TABLE public.products TO authenticated;
GRANT UPDATE (name, sku, category, description, price, min_stock, is_active) ON TABLE public.products TO authenticated;

-- Stock transactions: read-only for clients; inserts happen strictly via RPC.
GRANT SELECT ON TABLE public.stock_transactions TO authenticated;

-- Recreate policies idempotently
DROP POLICY IF EXISTS "products_select_authenticated" ON public.products;
CREATE POLICY "products_select_authenticated"
  ON public.products
  FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "products_insert_authenticated" ON public.products;
CREATE POLICY "products_insert_authenticated"
  ON public.products
  FOR INSERT
  TO authenticated
  WITH CHECK (quantity = 0);

DROP POLICY IF EXISTS "products_update_authenticated" ON public.products;
CREATE POLICY "products_update_authenticated"
  ON public.products
  FOR UPDATE
  TO authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "stock_transactions_select_authenticated" ON public.stock_transactions;
CREATE POLICY "stock_transactions_select_authenticated"
  ON public.stock_transactions
  FOR SELECT
  TO authenticated
  USING (true);

-- =============================================================================
-- 4. ATOMIC RPC FUNCTIONS
-- =============================================================================

-- Atomically updates product quantity (with row lock) and logs the transaction.
CREATE OR REPLACE FUNCTION public.record_stock_transaction(
  p_product_id uuid,
  p_type text,
  p_quantity integer,
  p_reason text,
  p_notes text DEFAULT NULL
)
RETURNS public.stock_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_username text;
  v_type text;
  v_reason text;
  v_notes text;
  v_product public.products%ROWTYPE;
  v_new_quantity integer;
  v_tx public.stock_transactions%ROWTYPE;
BEGIN
  -- 1. Verify caller is authenticated
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to record stock transactions.'
      USING ERRCODE = '42501';
  END IF;

  -- 2. Validate inputs
  IF p_product_id IS NULL THEN
    RAISE EXCEPTION 'Product is required.'
      USING ERRCODE = '22023';
  END IF;

  v_type := upper(trim(coalesce(p_type, '')));
  IF v_type NOT IN ('IN', 'OUT') THEN
    RAISE EXCEPTION 'Invalid transaction type. Must be IN or OUT.'
      USING ERRCODE = '22023';
  END IF;

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be a positive whole number.'
      USING ERRCODE = '22023';
  END IF;

  v_reason := trim(coalesce(p_reason, ''));
  IF v_type = 'IN' AND v_reason NOT IN ('Restock', 'Return', 'Adjustment', 'Other') THEN
    RAISE EXCEPTION 'Invalid reason "%" for Stock In.', v_reason
      USING ERRCODE = '22023';
  END IF;

  IF v_type = 'OUT' AND v_reason NOT IN ('Sale', 'Damaged', 'Adjustment', 'Other') THEN
    RAISE EXCEPTION 'Invalid reason "%" for Stock Out.', v_reason
      USING ERRCODE = '22023';
  END IF;

  v_notes := NULLIF(trim(coalesce(p_notes, '')), '');
  IF v_notes IS NOT NULL AND char_length(v_notes) > 500 THEN
    RAISE EXCEPTION 'Notes cannot exceed 500 characters.'
      USING ERRCODE = '22023';
  END IF;

  -- 3. Lock the target product row to prevent race conditions
  SELECT *
    INTO v_product
    FROM public.products
   WHERE id = p_product_id
     AND is_active = true
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Product not found or has been deactivated.'
      USING ERRCODE = 'P0002';
  END IF;

  -- 4. Prevent stock-out quantities exceeding available stock
  IF v_type = 'OUT' THEN
    IF v_product.quantity < p_quantity THEN
      RAISE EXCEPTION 'Insufficient stock for "%". Available: %, requested: %.',
        v_product.name, v_product.quantity, p_quantity
        USING ERRCODE = '22023';
    END IF;
    v_new_quantity := v_product.quantity - p_quantity;
  ELSE
    v_new_quantity := v_product.quantity + p_quantity;
  END IF;

  -- Capture operator username snapshot from Supabase Auth metadata
  SELECT coalesce(
    NULLIF(trim(u.raw_user_meta_data ->> 'username'), ''),
    NULLIF(split_part(u.email, '@', 1), '')
  )
    INTO v_username
    FROM auth.users u
   WHERE u.id = v_user_id;

  -- 5. Update product quantity
  UPDATE public.products
     SET quantity = v_new_quantity,
         updated_at = pg_catalog.now()
   WHERE id = v_product.id;

  -- 6. Insert historical transaction record
  INSERT INTO public.stock_transactions (
    product_id,
    user_id,
    performed_by_username,
    product_name,
    type,
    quantity,
    unit_price,
    reason,
    notes
  )
  VALUES (
    v_product.id,
    v_user_id,
    v_username,
    v_product.name,
    v_type,
    p_quantity,
    v_product.price,
    v_reason,
    v_notes
  )
  RETURNING * INTO v_tx;

  RETURN v_tx;
END;
$$;

-- Secure execution privileges for record_stock_transaction
REVOKE ALL ON FUNCTION public.record_stock_transaction(uuid, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_stock_transaction(uuid, text, integer, text, text) TO authenticated;

-- Creates a product and routes any initial stock through record_stock_transaction
CREATE OR REPLACE FUNCTION public.create_product_with_initial_stock(
  p_name text,
  p_sku text,
  p_category text,
  p_description text DEFAULT NULL,
  p_price numeric DEFAULT 0,
  p_min_stock integer DEFAULT 0,
  p_initial_quantity integer DEFAULT 0,
  p_notes text DEFAULT 'Initial stock on product creation'
)
RETURNS public.products
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_product public.products%ROWTYPE;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to add products.'
      USING ERRCODE = '42501';
  END IF;

  IF p_name IS NULL OR char_length(trim(p_name)) < 2 THEN
    RAISE EXCEPTION 'Product name must be at least 2 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF p_sku IS NULL OR char_length(trim(p_sku)) < 2 THEN
    RAISE EXCEPTION 'SKU must be at least 2 characters.'
      USING ERRCODE = '22023';
  END IF;

  IF p_category IS NULL OR char_length(trim(p_category)) < 2 THEN
    RAISE EXCEPTION 'Category is required.'
      USING ERRCODE = '22023';
  END IF;

  IF p_price IS NULL OR p_price < 0 THEN
    RAISE EXCEPTION 'Unit cost cannot be negative.'
      USING ERRCODE = '22023';
  END IF;

  IF p_min_stock IS NULL OR p_min_stock < 0 THEN
    RAISE EXCEPTION 'Minimum stock threshold cannot be negative.'
      USING ERRCODE = '22023';
  END IF;

  IF p_initial_quantity IS NULL OR p_initial_quantity < 0 THEN
    RAISE EXCEPTION 'Initial stock quantity cannot be negative.'
      USING ERRCODE = '22023';
  END IF;

  -- Insert with quantity = 0 first; initial stock is recorded via ledger RPC
  INSERT INTO public.products (
    name,
    sku,
    category,
    description,
    price,
    quantity,
    min_stock,
    is_active
  )
  VALUES (
    trim(p_name),
    upper(trim(p_sku)),
    trim(p_category),
    NULLIF(trim(coalesce(p_description, '')), ''),
    p_price,
    0,
    p_min_stock,
    true
  )
  RETURNING * INTO v_product;

  IF p_initial_quantity > 0 THEN
    PERFORM public.record_stock_transaction(
      v_product.id,
      'IN',
      p_initial_quantity,
      'Restock',
      coalesce(NULLIF(trim(coalesce(p_notes, '')), ''), 'Initial stock on product creation')
    );

    SELECT * INTO v_product
      FROM public.products
     WHERE id = v_product.id;
  END IF;

  RETURN v_product;
EXCEPTION
  WHEN unique_violation THEN
    RAISE EXCEPTION 'A product with SKU "%" already exists.', upper(trim(coalesce(p_sku, '')))
      USING ERRCODE = '23505';
END;
$$;

-- Secure execution privileges for create_product_with_initial_stock
REVOKE ALL ON FUNCTION public.create_product_with_initial_stock(text, text, text, text, numeric, integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_product_with_initial_stock(text, text, text, text, numeric, integer, integer, text) TO authenticated;

-- =============================================================================
-- 5. IDEMPOTENT SAMPLE DATA (Indian Retail Shop, INR Pricing)
-- =============================================================================
-- Inserts 15 products across 6 categories and 68 historical transactions
-- distributed over the last 30 days. Only runs if none of the seed SKUs exist,
-- preventing duplicate seed transactions when re-executed.
-- Stock quantities are computed directly from the seeded transactions so the
-- ledger and inventory levels are guaranteed to match.
-- =============================================================================

DO $$
DECLARE
  v_seed_exists boolean;
  v_tx record;
  v_pid uuid;
  v_pname text;
  v_pprice numeric(12, 2);
BEGIN
  SELECT EXISTS (
    SELECT 1
      FROM public.products
     WHERE upper(sku) IN (
       'GRC-001', 'GRC-002', 'GRC-003', 'GRC-004',
       'BEV-001', 'BEV-002', 'BEV-003',
       'DRY-001', 'DRY-002',
       'PRC-001', 'PRC-002',
       'HSH-001', 'HSH-002',
       'SNK-001', 'SNK-002'
     )
  ) INTO v_seed_exists;

  IF v_seed_exists THEN
    RAISE NOTICE 'StockFlow seed data already exists; skipping seed insert.';
    RETURN;
  END IF;

  -- Insert 15 products with initial quantity = 0 (updated from transactions below)
  INSERT INTO public.products (sku, name, category, description, price, quantity, min_stock, is_active, created_at)
  VALUES
    ('GRC-001', 'India Gate Basmati Rice (5 kg)',        'Groceries',      'Aged long-grain basmati rice family pack',          520.00, 0, 10, true, now() - interval '30 days'),
    ('GRC-002', 'Aashirvaad Whole Wheat Atta (10 kg)',   'Groceries',      'Chakki fresh whole wheat flour',                    445.00, 0,  8, true, now() - interval '30 days'),
    ('GRC-003', 'Fortune Sunlite Sunflower Oil (1 L)',   'Groceries',      'Refined sunflower cooking oil pouch',               148.00, 0, 15, true, now() - interval '30 days'),
    ('GRC-004', 'Tata Sampann Toor Dal (1 kg)',          'Groceries',      'Unpolished protein-rich arhar dal',                 165.00, 0, 12, true, now() - interval '30 days'),
    ('BEV-001', 'Tata Tea Gold (500 g)',                 'Beverages',      'Assam tea blend with gently rolled leaves',         295.00, 0, 10, true, now() - interval '30 days'),
    ('BEV-002', 'Nescafe Classic Instant Coffee (100 g)','Beverages',      'Rich roast instant coffee glass jar',               360.00, 0,  8, true, now() - interval '30 days'),
    ('BEV-003', 'Real Fruit Power Mango Juice (1 L)',    'Beverages',      'Chilled mango fruit beverage tetra pack',           115.00, 0, 12, true, now() - interval '30 days'),
    ('DRY-001', 'Amul Taaza Toned Milk (1 L)',           'Dairy & Bakery', 'Long-life UHT toned milk tetra pack',                72.00, 0, 20, true, now() - interval '30 days'),
    ('DRY-002', 'Amul Pasteurised Butter (500 g)',       'Dairy & Bakery', 'Salted table butter family block',                  285.00, 0, 10, true, now() - interval '30 days'),
    ('PRC-001', 'Dettol Original Bath Soap (Pack of 4)', 'Personal Care',  'Germ protection bathing soap multipack',            155.00, 0, 12, true, now() - interval '30 days'),
    ('PRC-002', 'Colgate Strong Teeth Toothpaste (200 g)','Personal Care', 'Amino shakti cavity protection toothpaste',         135.00, 0, 10, true, now() - interval '30 days'),
    ('HSH-001', 'Surf Excel Quick Wash Detergent (1 kg)','Household',      'Quick wash stain removal laundry powder',           160.00, 0, 10, true, now() - interval '30 days'),
    ('HSH-002', 'Vim Lemon Dishwash Gel (500 ml)',       'Household',      'Concentrated lemon dishwashing liquid bottle',      118.00, 0, 10, true, now() - interval '30 days'),
    ('SNK-001', 'Parle-G Gold Biscuits (Pack of 12)',    'Snacks',         'Classic glucose biscuit retail multipack',          120.00, 0, 15, true, now() - interval '30 days'),
    ('SNK-002', 'Haldiram''s Aloo Bhujia (400 g)',       'Snacks',         'Crispy spiced potato sev snack pouch',              112.00, 0, 12, true, now() - interval '30 days');

  -- Insert 68 historical seed transactions (user_id = NULL indicates system seed)
  FOR v_tx IN
    SELECT * FROM (VALUES
      -- GRC-001 -> Final qty: 14 (In Stock)
      ('GRC-001', 'IN',  40, 'Restock',    'Opening wholesale stock delivery',         28, '09:30'),
      ('GRC-001', 'OUT',  8, 'Sale',       'Weekend household orders',                 22, '14:15'),
      ('GRC-001', 'OUT',  6, 'Sale',       'Counter sales',                            15, '17:40'),
      ('GRC-001', 'OUT',  7, 'Sale',       'Monthly grocery billing',                   8, '12:20'),
      ('GRC-001', 'OUT',  5, 'Sale',       'Evening retail sales',                      3, '18:50'),

      -- GRC-002 -> Final qty: 6 (LOW STOCK: <= 8)
      ('GRC-002', 'IN',  25, 'Restock',    'Distributor delivery #A402',               27, '10:00'),
      ('GRC-002', 'OUT',  7, 'Sale',       'Retail counter billing',                   19, '16:10'),
      ('GRC-002', 'OUT',  6, 'Sale',       'Local apartment orders',                   11, '11:45'),
      ('GRC-002', 'OUT',  6, 'Sale',       'Evening counter sales',                     2, '19:05'),

      -- GRC-003 -> Final qty: 29 (In Stock)
      ('GRC-003', 'IN',  50, 'Restock',    'Opening oil crate delivery',               29, '09:15'),
      ('GRC-003', 'OUT', 12, 'Sale',       'Bulk kitchen orders',                      24, '13:30'),
      ('GRC-003', 'OUT', 10, 'Sale',       'Weekend retail sales',                     16, '18:00'),
      ('GRC-003', 'OUT', 11, 'Sale',       'Mid-month demand',                          6, '15:25'),
      ('GRC-003', 'IN',  12, 'Restock',    'Quick replenishment batch',                 1, '10:15'),

      -- GRC-004 -> Final qty: 0 (OUT OF STOCK)
      ('GRC-004', 'IN',  30, 'Restock',    'Opening pulses shipment',                  26, '09:45'),
      ('GRC-004', 'OUT', 10, 'Sale',       'Retail grocery sales',                     18, '14:50'),
      ('GRC-004', 'OUT',  8, 'Sale',       'Family ration purchases',                   9, '12:10'),
      ('GRC-004', 'OUT', 12, 'Sale',       'Sold out last batch - reorder pending',     4, '17:20'),

      -- BEV-001 -> Final qty: 22 (In Stock)
      ('BEV-001', 'IN',  35, 'Restock',    'Opening tea carton stock',                 28, '10:30'),
      ('BEV-001', 'OUT',  9, 'Sale',       'Morning retail sales',                     20, '11:20'),
      ('BEV-001', 'OUT',  8, 'Sale',       'Office pantry bulk order',                 12, '15:10'),
      ('BEV-001', 'OUT',  6, 'Sale',       'Counter billing',                           5, '16:45'),
      ('BEV-001', 'IN',  10, 'Restock',    'Distributor restock',                       2, '09:50'),

      -- BEV-002 -> Final qty: 5 (LOW STOCK: <= 8)
      ('BEV-002', 'IN',  20, 'Restock',    'Opening coffee jar delivery',              25, '10:10'),
      ('BEV-002', 'OUT',  6, 'Sale',       'Retail sales',                             17, '14:00'),
      ('BEV-002', 'OUT',  5, 'Sale',       'Regular customer billing',                 10, '18:20'),
      ('BEV-002', 'OUT',  4, 'Sale',       'Afternoon walk-in sales',                   3, '15:35'),

      -- BEV-003 -> Final qty: 14 (In Stock)
      ('BEV-003', 'IN',  48, 'Restock',    'Four cases delivered',                     27, '11:00'),
      ('BEV-003', 'OUT', 14, 'Sale',       'Weekend family purchases',                 21, '17:10'),
      ('BEV-003', 'OUT', 10, 'Sale',       'Party catering order',                     13, '13:45'),
      ('BEV-003', 'OUT',  8, 'Sale',       'Counter sales',                             5, '19:15'),
      ('BEV-003', 'OUT',  2, 'Damaged',    'Leaking cartons removed from shelf',        1, '12:00'),

      -- DRY-001 -> Final qty: 24 (In Stock, Top Seller: 72 sold)
      ('DRY-001', 'IN',  60, 'Restock',    'Opening dairy crate delivery',             29, '08:00'),
      ('DRY-001', 'OUT', 20, 'Sale',       'High daily milk sales',                    23, '10:40'),
      ('DRY-001', 'OUT', 18, 'Sale',       'Neighborhood orders',                      14, '09:55'),
      ('DRY-001', 'IN',  36, 'Restock',    'Mid-month Amul distributor supply',        10, '08:15'),
      ('DRY-001', 'OUT', 22, 'Sale',       'Weekend demand spike',                      4, '11:30'),
      ('DRY-001', 'OUT', 12, 'Sale',       'Morning counter billing',                   1, '09:20'),

      -- DRY-002 -> Final qty: 7 (LOW STOCK: <= 10)
      ('DRY-002', 'IN',  24, 'Restock',    'Chilled dairy shipment',                   26, '08:30'),
      ('DRY-002', 'OUT',  7, 'Sale',       'Bakery & home orders',                     19, '12:50'),
      ('DRY-002', 'OUT',  6, 'Sale',       'Retail counter sales',                     11, '17:05'),
      ('DRY-002', 'OUT',  4, 'Sale',       'Evening retail billing',                    3, '18:10'),

      -- PRC-001 -> Final qty: 18 (In Stock)
      ('PRC-001', 'IN',  40, 'Restock',    'FMCG distributor delivery',                28, '11:30'),
      ('PRC-001', 'OUT',  8, 'Sale',       'Household hygiene orders',                 20, '16:25'),
      ('PRC-001', 'OUT',  9, 'Sale',       'Monthly billing',                          12, '14:10'),
      ('PRC-001', 'IN',   2, 'Return',     'Unopened multipack customer return',        6, '13:05'),
      ('PRC-001', 'OUT',  7, 'Sale',       'Counter sales',                             2, '17:45'),

      -- PRC-002 -> Final qty: 14 (In Stock)
      ('PRC-002', 'IN',  30, 'Restock',    'Personal care stock arrival',              25, '11:45'),
      ('PRC-002', 'OUT',  8, 'Sale',       'Counter sales',                            16, '15:20'),
      ('PRC-002', 'OUT',  7, 'Sale',       'Weekend grocery orders',                    7, '18:30'),
      ('PRC-002', 'OUT',  1, 'Adjustment', 'Shelf count audit correction',              2, '20:00'),

      -- HSH-001 -> Final qty: 9 (LOW STOCK: <= 10)
      ('HSH-001', 'IN',  32, 'Restock',    'Opening detergent stock',                  29, '10:50'),
      ('HSH-001', 'OUT',  9, 'Sale',       'Monthly household restocks',               21, '14:35'),
      ('HSH-001', 'OUT',  8, 'Sale',       'Counter sales',                            13, '16:50'),
      ('HSH-001', 'OUT',  6, 'Sale',       'Walk-in retail billing',                    4, '18:05'),

      -- HSH-002 -> Final qty: 18 (In Stock)
      ('HSH-002', 'IN',  36, 'Restock',    'Household supplies crate',                 27, '12:00'),
      ('HSH-002', 'OUT',  7, 'Sale',       'Kitchen supplies billing',                 18, '15:40'),
      ('HSH-002', 'OUT',  6, 'Sale',       'Retail counter sales',                      9, '17:15'),
      ('HSH-002', 'OUT',  5, 'Sale',       'Evening retail orders',                     1, '19:10'),

      -- SNK-001 -> Final qty: 23 (In Stock)
      ('SNK-001', 'IN',  60, 'Restock',    'Wholesale biscuit cartons',                28, '12:30'),
      ('SNK-001', 'OUT', 15, 'Sale',       'High snack counter demand',                22, '16:00'),
      ('SNK-001', 'OUT', 12, 'Sale',       'Tea-stall bulk purchase',                  14, '11:15'),
      ('SNK-001', 'OUT', 11, 'Sale',       'Evening walk-in sales',                     7, '17:55'),
      ('SNK-001', 'IN',   1, 'Return',     'Sealed pack returned after exchange',       2, '14:20'),

      -- SNK-002 -> Final qty: 21 (In Stock)
      ('SNK-002', 'IN',  45, 'Restock',    'Namkeen distributor batch',                26, '13:00'),
      ('SNK-002', 'OUT', 10, 'Sale',       'Weekend snack sales',                      17, '18:40'),
      ('SNK-002', 'OUT',  8, 'Sale',       'Family packs billed',                       8, '16:30'),
      ('SNK-002', 'OUT',  6, 'Sale',       'Counter sales',                             3, '19:30')
    ) AS t(sku, tx_type, tx_qty, tx_reason, tx_notes, days_ago, time_str)
  LOOP
    SELECT id, name, price
      INTO v_pid, v_pname, v_pprice
      FROM public.products
     WHERE sku = v_tx.sku;

    INSERT INTO public.stock_transactions (
      product_id,
      user_id,
      performed_by_username,
      product_name,
      type,
      quantity,
      unit_price,
      reason,
      notes,
      created_at
    )
    VALUES (
      v_pid,
      NULL,
      NULL,
      v_pname,
      v_tx.tx_type,
      v_tx.tx_qty,
      v_pprice,
      v_tx.tx_reason,
      v_tx.tx_notes,
      (current_date - v_tx.days_ago) + v_tx.time_str::time
    );
  END LOOP;

  -- Reconcile products.quantity strictly from the seeded ledger
  UPDATE public.products p
     SET quantity = coalesce(s.net_qty, 0),
         updated_at = now()
    FROM (
      SELECT product_id,
             sum(CASE WHEN type = 'IN' THEN quantity ELSE -quantity END)::integer AS net_qty
        FROM public.stock_transactions
       GROUP BY product_id
    ) s
   WHERE p.id = s.product_id
     AND p.sku IN (
       'GRC-001', 'GRC-002', 'GRC-003', 'GRC-004',
       'BEV-001', 'BEV-002', 'BEV-003',
       'DRY-001', 'DRY-002',
       'PRC-001', 'PRC-002',
       'HSH-001', 'HSH-002',
       'SNK-001', 'SNK-002'
     );

  RAISE NOTICE 'StockFlow seed data inserted successfully (15 products, 68 transactions).';
END;
$$;
