-- =============================================================================
-- StockFlow — Role-Based Access Control (RBAC) Migration
-- =============================================================================
-- How to run:
--   1. Review this entire script carefully.
--   2. Open your Supabase project -> SQL Editor -> New query.
--   3. Paste this script and click "Run".
--
-- Safety notes:
--   - Wrapped in a single transaction (BEGIN ... COMMIT).
--   - Preserves all existing products, users, and stock_transactions.
--   - Does NOT drop any existing tables or reset/reseed data.
--   - Never trusts user_metadata for authorization roles.
--   - Uses SECURITY DEFINER helper functions to prevent recursive RLS policies.
--   - Protects the last owner account from accidental demotion or deletion.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. USER PROFILES TABLE (Source of Truth for Roles)
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.user_profiles (
  user_id uuid PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  username text NOT NULL CHECK (char_length(trim(username)) BETWEEN 1 AND 60),
  role text NOT NULL DEFAULT 'pending' CHECK (role IN ('owner', 'employee', 'pending')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz NULL,
  approved_by uuid NULL REFERENCES auth.users (id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_user_profiles_role
  ON public.user_profiles (role);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_profiles_username_lower
  ON public.user_profiles (lower(trim(username)));

-- =============================================================================
-- 2. ROLE INTEGRITY & LAST-OWNER PROTECTION TRIGGER
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_user_profiles()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_other_owners integer;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.username := trim(NEW.username);
    NEW.updated_at := pg_catalog.now();

    -- Prevent demoting the last remaining owner
    IF OLD.role = 'owner' AND NEW.role <> 'owner' THEN
      SELECT count(*)
        INTO v_other_owners
        FROM public.user_profiles
       WHERE role = 'owner'
         AND user_id <> OLD.user_id;

      IF v_other_owners = 0 THEN
        RAISE EXCEPTION 'Cannot remove or demote the last owner account.'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- Prevent deleting the last remaining owner
    IF OLD.role = 'owner' THEN
      SELECT count(*)
        INTO v_other_owners
        FROM public.user_profiles
       WHERE role = 'owner'
         AND user_id <> OLD.user_id;

      IF v_other_owners = 0 THEN
        RAISE EXCEPTION 'Cannot delete the last owner account.'
          USING ERRCODE = '22023';
      END IF;
    END IF;

    RETURN OLD;
  END IF;

  NEW.username := trim(NEW.username);
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_profiles_guard ON public.user_profiles;
CREATE TRIGGER trg_user_profiles_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.user_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_user_profiles();

-- =============================================================================
-- 3. NON-RECURSIVE ROLE HELPER FUNCTIONS
-- =============================================================================
-- Because these are SECURITY DEFINER with search_path = '', calling them inside
-- RLS policies avoids infinite recursion on public.user_profiles.

CREATE OR REPLACE FUNCTION public.get_current_user_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    (SELECT p.role FROM public.user_profiles p WHERE p.user_id = auth.uid()),
    CASE WHEN auth.uid() IS NULL THEN NULL ELSE 'pending' END
  );
$$;

CREATE OR REPLACE FUNCTION public.is_approved_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(public.get_current_user_role() IN ('owner', 'employee'), false);
$$;

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(public.get_current_user_role() = 'owner', false);
$$;

REVOKE ALL ON FUNCTION public.get_current_user_role() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_approved_user() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_owner() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_current_user_role() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_approved_user() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_owner() TO authenticated;

-- =============================================================================
-- 4. AUTO-ASSIGN "pending" TO NEWLY REGISTERED USERS
-- =============================================================================

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_username text;
BEGIN
  -- Username is for display only; authorization role is ALWAYS hardcoded 'pending'.
  v_username := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'username'), ''),
    NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
    'user_' || left(NEW.id::text, 8)
  );

  INSERT INTO public.user_profiles (user_id, username, role)
  VALUES (NEW.id, left(v_username, 60), 'pending')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_profile ON auth.users;
CREATE TRIGGER on_auth_user_created_profile
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_auth_user();

-- =============================================================================
-- 5. BACKFILL EXISTING USERS & ASSIGN INITIAL OWNER / EMPLOYEE
-- =============================================================================

INSERT INTO public.user_profiles (user_id, username, role, created_at)
SELECT
  u.id,
  left(
    COALESCE(
      NULLIF(trim(u.raw_user_meta_data ->> 'username'), ''),
      NULLIF(split_part(COALESCE(u.email, ''), '@', 1), ''),
      'user_' || left(u.id::text, 8)
    ),
    60
  ) AS username,
  'pending' AS role,
  COALESCE(u.created_at, now())
FROM auth.users u
ON CONFLICT (user_id) DO NOTHING;

-- Assign initial owner (Prateek) using database user_profiles record
UPDATE public.user_profiles
   SET role = 'owner',
       approved_at = COALESCE(approved_at, now()),
       updated_at = now()
 WHERE user_id = 'c0305e72-10d3-4629-8540-246c4d806c95';

-- Assign initial approved employee (employee01)
UPDATE public.user_profiles
   SET role = 'employee',
       approved_at = COALESCE(approved_at, now()),
       updated_at = now()
 WHERE user_id = '14586b07-e55d-41c5-890d-f71e4f8dbc2f';

-- Verify bootstrap assignments and emit clear notices
DO $$
DECLARE
  v_owner_count integer;
  v_employee_count integer;
  v_pending_count integer;
BEGIN
  SELECT count(*) INTO v_owner_count FROM public.user_profiles WHERE role = 'owner';
  SELECT count(*) INTO v_employee_count FROM public.user_profiles WHERE role = 'employee';
  SELECT count(*) INTO v_pending_count FROM public.user_profiles WHERE role = 'pending';

  IF v_owner_count = 0 THEN
    RAISE EXCEPTION 'RBAC migration aborted: user "Prateek" was not found to assign as initial owner. Verify the username in auth.users before running this migration.';
  END IF;

  RAISE NOTICE 'StockFlow RBAC backfill complete — Owners: %, Employees: %, Pending: %',
    v_owner_count, v_employee_count, v_pending_count;

  IF NOT EXISTS (
    SELECT 1 FROM public.user_profiles WHERE lower(trim(username)) = 'employee01'
  ) THEN
    RAISE NOTICE 'Notice: account "employee01" was not found during backfill.';
  END IF;
END;
$$;

-- =============================================================================
-- 6. RLS & GRANTS FOR user_profiles, products, AND stock_transactions
-- =============================================================================

ALTER TABLE public.user_profiles ENABLE ROW LEVEL SECURITY;

-- user_profiles: read-only for clients; all role writes go strictly via RPC.
REVOKE ALL ON TABLE public.user_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.user_profiles TO authenticated;

DROP POLICY IF EXISTS "user_profiles_select_self_or_owner" ON public.user_profiles;
CREATE POLICY "user_profiles_select_self_or_owner"
  ON public.user_profiles
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() OR public.is_owner());

-- products: keep least-privilege column grants (no direct writes to quantity or DELETE)
REVOKE ALL ON TABLE public.products FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.products TO authenticated;
GRANT INSERT (name, sku, category, description, price, min_stock) ON TABLE public.products TO authenticated;
GRANT UPDATE (name, sku, category, description, price, min_stock, is_active) ON TABLE public.products TO authenticated;

DROP POLICY IF EXISTS "products_select_authenticated" ON public.products;
DROP POLICY IF EXISTS "products_select_by_role" ON public.products;
CREATE POLICY "products_select_by_role"
  ON public.products
  FOR SELECT
  TO authenticated
  USING (
    public.is_owner()
    OR (public.get_current_user_role() = 'employee' AND is_active = true)
  );

DROP POLICY IF EXISTS "products_insert_authenticated" ON public.products;
DROP POLICY IF EXISTS "products_insert_owner_only" ON public.products;
CREATE POLICY "products_insert_owner_only"
  ON public.products
  FOR INSERT
  TO authenticated
  WITH CHECK (public.is_owner() AND quantity = 0);

DROP POLICY IF EXISTS "products_update_authenticated" ON public.products;
DROP POLICY IF EXISTS "products_update_owner_only" ON public.products;
CREATE POLICY "products_update_owner_only"
  ON public.products
  FOR UPDATE
  TO authenticated
  USING (public.is_owner())
  WITH CHECK (public.is_owner());

-- stock_transactions: read-only for approved users (owner + employee); pending blocked.
REVOKE ALL ON TABLE public.stock_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.stock_transactions TO authenticated;

DROP POLICY IF EXISTS "stock_transactions_select_authenticated" ON public.stock_transactions;
DROP POLICY IF EXISTS "stock_transactions_select_approved" ON public.stock_transactions;
CREATE POLICY "stock_transactions_select_approved"
  ON public.stock_transactions
  FOR SELECT
  TO authenticated
  USING (public.is_approved_user());

-- =============================================================================
-- 7. UPDATE EXISTING INVENTORY RPC FUNCTIONS WITH EXPLICIT ROLE CHECKS
-- =============================================================================

-- record_stock_transaction: allowed for Owner and Approved Employee (Pending blocked).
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
  -- 1. Verify caller is authenticated AND approved (owner or employee)
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to record stock transactions.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_approved_user() THEN
    RAISE EXCEPTION 'Account approval is required to record stock transactions.'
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

  -- Capture operator username snapshot for audit display
  SELECT COALESCE(
    (SELECT p.username FROM public.user_profiles p WHERE p.user_id = v_user_id),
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

REVOKE ALL ON FUNCTION public.record_stock_transaction(uuid, text, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_stock_transaction(uuid, text, integer, text, text) TO authenticated;

-- create_product_with_initial_stock: Owner-only.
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

  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the store owner can add new products.'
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

REVOKE ALL ON FUNCTION public.create_product_with_initial_stock(text, text, text, text, numeric, integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_product_with_initial_stock(text, text, text, text, numeric, integer, integer, text) TO authenticated;

-- =============================================================================
-- 8. USER & ROLE MANAGEMENT RPCs
-- =============================================================================

-- Returns the authenticated caller's own profile & authoritative role.
CREATE OR REPLACE FUNCTION public.get_my_profile()
RETURNS public.user_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id uuid;
  v_profile public.user_profiles%ROWTYPE;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  SELECT *
    INTO v_profile
    FROM public.user_profiles
   WHERE user_id = v_user_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN v_profile;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_profile() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_profile() TO authenticated;

-- Lists all user profiles for Owner-only Employee Management screen.
CREATE OR REPLACE FUNCTION public.list_user_profiles()
RETURNS SETOF public.user_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the store owner can view all user accounts.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT *
    FROM public.user_profiles
   ORDER BY
     CASE role
       WHEN 'pending' THEN 1
       WHEN 'owner' THEN 2
       ELSE 3
     END,
     created_at ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_user_profiles() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_user_profiles() TO authenticated;

-- Owner-only role change (approve pending -> employee, revoke employee -> pending).
-- Strictly prevents self-approval, non-owner calls, and demoting the last owner.
CREATE OR REPLACE FUNCTION public.set_user_role(
  p_target_user_id uuid,
  p_new_role text
)
RETURNS public.user_profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller_id uuid;
  v_role text;
  v_target public.user_profiles%ROWTYPE;
  v_other_owners integer;
  v_updated public.user_profiles%ROWTYPE;
BEGIN
  v_caller_id := auth.uid();
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required.'
      USING ERRCODE = '42501';
  END IF;

  IF NOT public.is_owner() THEN
    RAISE EXCEPTION 'Only the store owner can change user roles.'
      USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.'
      USING ERRCODE = '22023';
  END IF;

  v_role := lower(trim(coalesce(p_new_role, '')));
  IF v_role NOT IN ('owner', 'employee', 'pending') THEN
    RAISE EXCEPTION 'Invalid role "%". Must be owner, employee, or pending.', v_role
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent owner role changes to protect last-owner invariant
  PERFORM pg_catalog.pg_advisory_xact_lock(7812345);

  SELECT *
    INTO v_target
    FROM public.user_profiles
   WHERE user_id = p_target_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile not found.'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_target.role = 'owner' AND v_role <> 'owner' THEN
    SELECT count(*)
      INTO v_other_owners
      FROM public.user_profiles
     WHERE role = 'owner'
       AND user_id <> v_target.user_id;

    IF v_other_owners = 0 THEN
      RAISE EXCEPTION 'Cannot remove or demote the last owner account.'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.user_profiles
     SET role = v_role,
         approved_at = CASE
           WHEN v_role IN ('owner', 'employee') THEN COALESCE(approved_at, pg_catalog.now())
           ELSE NULL
         END,
         approved_by = CASE
           WHEN v_role IN ('owner', 'employee') THEN v_caller_id
           ELSE NULL
         END,
         updated_at = pg_catalog.now()
   WHERE user_id = p_target_user_id
   RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public.set_user_role(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_role(uuid, text) TO authenticated;

COMMIT;
