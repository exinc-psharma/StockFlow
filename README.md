# StockFlow — Inventory Management System

**StockFlow** is a full-stack, browser-based inventory management system designed for small retail shops to replace paper stock registers with real-time stock tracking, atomic inventory updates, automated low-stock alerts, interactive analytics, and exportable reports.

Built with vanilla HTML5, CSS3, ES-module JavaScript, Chart.js, Lucide Icons, and **Supabase** (Authentication + PostgreSQL with Row Level Security and RPC functions) — with zero build step required.

---

## Table of Contents

1. [Problem Statement](#problem-statement)
2. [Features](#features)
3. [Technology Stack](#technology-stack)
4. [System Architecture & Project Structure](#system-architecture--project-structure)
5. [Database Schema](#database-schema)
6. [Supabase Setup Instructions](#supabase-setup-instructions)
7. [Configuring Frontend Credentials](#configuring-frontend-credentials)
8. [Running Locally](#running-locally)
9. [Authentication Workflow](#authentication-workflow)
10. [Stock Transaction Workflow](#stock-transaction-workflow)
11. [Analytics Calculation Logic](#analytics-calculation-logic)
12. [Security Measures](#security-measures)
13. [Role-Based Access Control (RBAC)](#role-based-access-control-rbac)
14. [Low-Stock Email Alerts (Resend & Edge Function)](#low-stock-email-alerts-resend--edge-function)
15. [Technical Concepts Explained (Assessment Prep)](#technical-concepts-explained-assessment-prep)
16. [Testing Checklist](#testing-checklist)
17. [Current Limitations](#current-limitations)
18. [Future Improvements](#future-improvements)

---

## Problem Statement

A small retail shop keeps its stock records in a manual register. As a result, it frequently runs out of fast-moving items unexpectedly and spends excessive time tallying stock values and sales reports.

StockFlow solves this by providing:
- Individual staff login accounts accessing one shared shop inventory.
- Full product CRUD and controlled Stock In / Stock Out recording.
- Low-stock and stock valuation reports with CSV export and print support.
- A live analytics dashboard backed by PostgreSQL and pre-seeded with realistic Indian retail data (INR).

---

## Features

- **Username & Password Authentication**
  - Sign in and register with username, password, and confirm password.
  - Show/hide password toggle, inline validation, meaningful errors, and loading states.
  - Persistent sessions, automatic redirects, and logout.
- **Overview & Analytics Console**
  - 4 live KPI cards: *Total Products*, *Total Stock Units*, *Total Stock Value (₹)*, *Low Stock Items*.
  - 3 interactive Chart.js charts: *Top 5 Selling Products* (bar), *Stock by Category* (doughnut), *Stock In vs Stock Out* (grouped bar with 7D / 30D toggle).
  - *Low-Stock Alerts* table with quick Restock shortcut and *Recent Transactions* table.
  - Last-updated timestamp and manual Refresh button.
- **Product Management**
  - Add products via modal (optional initial stock is automatically logged as a `Restock` transaction).
  - Edit product details via prefilled modal (stock quantity is read-only to protect audit integrity).
  - Soft-delete (`is_active = false`) with confirmation modal so historical transactions remain preserved.
  - Search by name or SKU, filter by category and stock status, live count, loading and empty states.
- **Stock Management**
  - Dedicated Stock In / Stock Out form with dynamic reason options.
  - Live *Stock Impact Preview* showing current stock, delta, expected stock after, resulting status, and insufficient-stock warning.
  - Calls the atomic PostgreSQL RPC `record_stock_transaction`.
- **Transaction History**
  - Immutable audit ledger sorted newest-first with green (`Stock In`) and red (`Stock Out`) badges.
  - Filters by product, type, reason, and date range, plus CSV export.
- **Reports**
  - **Low-Stock Report**: Highlights out-of-stock (`qty = 0`) and low-stock (`0 < qty <= min_stock`) items.
  - **Stock Value Report**: Shows unit cost, available quantity, line value, and grand total in INR.
  - One-click **CSV Export** and **Print Report** layout for both reports.
- **Low-Stock Email Alerts (Resend + Supabase Edge Function):**
  - Automatic notification after committed Stock Out transactions when a product crosses from above `min_stock` to at or below `min_stock`.
  - Manual email alert button on each row of the **Low-Stock Alerts** table with confirmation modal and non-blocking error handling.
- **Dark Mode, Archived Products & Realtime Sync:**
  - Light/dark theme toggle persisted in `localStorage` with zero-flicker startup and live Chart.js theming.
  - Active / Archived product view toggle with one-click Restore and duplicate-SKU guidance.
  - Supabase Realtime sync across browser sessions with a topbar Live / Connecting / Disconnected indicator and automatic permission revalidation.
- **Doughnut Chart Total:** Displays total available stock units centered inside the *Stock by Category* doughnut ring via a custom Chart.js plugin.

---

## Technology Stack

- **Frontend:** HTML5, CSS3, Vanilla JavaScript (ES Modules)
- **Backend / Database:** Supabase Auth + Supabase PostgreSQL
- **SDK & Libraries (CDN):**
  - `@supabase/supabase-js` v2
  - `Chart.js` v4
  - `Lucide` icons
  - Google Fonts (`Inter`)

No React, Next.js, TypeScript, Tailwind, Express, MongoDB, or build tools are used.

---

## System Architecture & Project Structure

```
StockFlow/
├── index.html          # Login & Registration page
├── dashboard.html      # Single-page dashboard shell (all 5 sections + modals)
├── css/
│   └── style.css       # Complete design system, responsive layout, print styles
├── js/
│   ├── supabase.js     # Supabase client initialization & config check
│   ├── auth.js         # Username→email mapping, login, register, logout, route guard
│   ├── app.js          # Main controller, shared state, data loading, navigation
│   ├── products.js     # Product CRUD, filters, modals, soft delete
│   ├── transactions.js # Stock In/Out RPC form, live preview, filterable history
│   ├── analytics.js    # KPI calculations, Chart.js lifecycle, overview tables
│   ├── reports.js      # Low-stock & Stock value reports, CSV export, print trigger
│   ├── employees.js    # Owner-only Employee Management (approve/revoke accounts)
│   └── utils.js        # INR formatting, date formatting, XSS escaping, toasts, CSV
├── database/
│   ├── setup.sql       # Base schema, RLS, RPCs, and idempotent seed data
│   └── rbac_migration.sql # Incremental RBAC migration (user_profiles, role guards, RPCs)
├── README.md
└── .gitignore
```

```
Browser (HTML + CSS + ES Modules)
   │
   ├── Auth calls ───────────────► Supabase Auth (email/password sessions)
   ├── Read / metadata writes ───► PostgREST API ──► RLS + Column Grants ──► products / stock_transactions
   └── Stock & initial creation ─► PostgreSQL RPC (SECURITY DEFINER + FOR UPDATE row lock)
```

---

## Database Schema

### `public.products`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key, `gen_random_uuid()` |
| `name` | `text` | Required, 2–120 chars |
| `sku` | `text` | Required, unique (case-insensitive index on `upper(trim(sku))`) |
| `category` | `text` | Required, 2–60 chars |
| `description` | `text` | Optional, max 500 chars |
| `price` | `numeric(12,2)` | Required, `>= 0` (unit cost in INR) |
| `quantity` | `integer` | Default `0`, `>= 0` (writable only via RPC) |
| `min_stock` | `integer` | Default `0`, `>= 0` (low-stock threshold) |
| `is_active` | `boolean` | Default `true` (soft delete sets `false`) |
| `created_at` | `timestamptz` | Default `now()` |
| `updated_at` | `timestamptz` | Auto-updated via trigger |

### `public.stock_transactions`
| Column | Type | Constraints / Notes |
| --- | --- | --- |
| `id` | `uuid` | Primary key |
| `product_id` | `uuid` | FK → `public.products(id)` (`ON DELETE RESTRICT`) |
| `user_id` | `uuid` | Nullable FK → `auth.users(id)` (`NULL` for system seed) |
| `performed_by_username` | `text` | Historical username snapshot (nullable) |
| `product_name` | `text` | Historical product name snapshot |
| `type` | `text` | `'IN'` or `'OUT'` |
| `quantity` | `integer` | Positive integer (`> 0`) |
| `unit_price` | `numeric(12,2)` | Historical unit cost snapshot (`>= 0`) |
| `reason` | `text` | `IN`: Restock/Return/Adjustment/Other; `OUT`: Sale/Damaged/Adjustment/Other |
| `notes` | `text` | Optional, max 500 chars |
| `created_at` | `timestamptz` | Default `now()` |

### Prepopulated Seed Data
- **15 Indian retail shop products** priced in INR across **6 categories** (*Groceries*, *Beverages*, *Dairy & Bakery*, *Personal Care*, *Household*, *Snacks*).
- **4 low-stock products** (`0 < qty <= min_stock`) and **1 out-of-stock product** (`qty = 0`).
- **68 historical stock transactions** distributed across the last 30 days (`Sale`, `Restock`, `Damaged`, `Return`, `Adjustment`).
- Seed quantities are reconciled directly from the inserted transactions so ledger totals exactly match current stock.
- `database/setup.sql` uses no `DROP TABLE` statements and guards seed insertion so re-running it will not duplicate seed records.

---

## Supabase Setup Instructions

1. Log in to your **Supabase** project (`StockFlow`).
2. Go to **Authentication → Providers → Email** and verify **Confirm email** is **disabled**.
3. Open **SQL Editor → New query**.
4. Copy the entire contents of `database/setup.sql`, paste it into the editor, and click **Run**.
5. Confirm that the query finishes cleanly with a notice:
   `StockFlow seed data inserted successfully (15 products, 68 transactions).`
6. Go to **Project Settings → API** (or **API Keys**) and copy:
   - **Project URL** (looks like `https://<project-ref>.supabase.co`)
   - **Publishable / `anon` key** (never copy the `service_role` / secret key into frontend code).

---

## Configuring Frontend Credentials

Open `js/supabase.js` and replace the two placeholder strings:

```js
export const SUPABASE_URL = 'https://your-project-ref.supabase.co';
export const SUPABASE_ANON_KEY = 'your-publishable-or-anon-key';
```

---

## Running Locally

Because StockFlow uses ES modules (`type="module"`), serve it over HTTP rather than opening `index.html` via `file://`.

**Option 1 — VS Code Live Server**
1. Open the `stockflow` folder in VS Code.
2. Right-click `index.html` → **Open with Live Server**.

**Option 2 — Python static server**
```bash
python -m http.server 5500
```
Then visit `http://localhost:5500/index.html`.

---

## Authentication Workflow

Supabase Auth natively authenticates email/password accounts. To provide a clean **username + password** experience without a custom password table:

1. Input validation checks username format (`3–24` chars, starts with alphanumeric, allows letters, digits, `.`, `_`, `-`; no consecutive dots).
2. The username is normalized (`trim().toLowerCase()`) for case-insensitive uniqueness.
3. The same deterministic mapping is applied during both registration and login:
   ```text
   normalizedUsername + "@users.stockflow.app"
   ```
   Example: `Shop_Admin` → `shop_admin@users.stockflow.app`.
4. The original trimmed username is stored in Supabase user metadata (`raw_user_meta_data.username`) and displayed in the sidebar and transaction ledger.
5. Authenticated sessions persist across refreshes; `dashboard.html` redirects unauthenticated users back to `index.html`, and `index.html` redirects signed-in users to `dashboard.html`.
6. All registered users share the **same single shop inventory**.

> **Limitation:** Because synthetic email addresses (`@users.stockflow.app`) do not correspond to real inboxes, standard email-based password recovery cannot be used for these accounts.

---

## Stock Transaction Workflow

1. User selects a product, chooses **Stock In** or **Stock Out**, enters a positive whole number, selects a valid reason, and optionally adds notes.
2. The UI displays a live **Stock Impact Preview** and blocks obvious invalid or insufficient-stock submissions.
3. On submit, the app calls:
   ```js
   supabase.rpc('record_stock_transaction', {
     p_product_id, p_type, p_quantity, p_reason, p_notes
   });
   ```
4. Inside PostgreSQL (`record_stock_transaction`):
   - Verifies `auth.uid()` is present.
   - Validates product, type, reason/type pairing, quantity (`> 0`), and notes length.
   - Locks the product row using `SELECT ... FOR UPDATE` to prevent race conditions.
   - Rejects stock-out requests exceeding current available stock.
   - Updates `products.quantity` and inserts the snapshot record into `stock_transactions` inside **one atomic transaction**.
5. On success, the dashboard reloads fresh state from Supabase and updates Inventory, KPIs, Charts, Transactions, and Reports together.

When a **new product** is added with an initial quantity `> 0`, `create_product_with_initial_stock` inserts the product at `quantity = 0` and routes the opening units through `record_stock_transaction` as an `IN` / `Restock` entry.

---

## Analytics Calculation Logic

All metrics are computed strictly in real time from Supabase query results (zero hardcoded values):

- **Total Products** = count of active products (`is_active = true`).
- **Total Stock Units** = sum of `quantity` across active products.
- **Total Stock Value** = sum of `quantity × price` across active products (formatted in INR).
- **Low Stock Items** = count of active products where `quantity <= min_stock` (with a sub-label counting `quantity = 0`).
- **Top 5 Selling Products** = sum of `quantity` from `OUT` transactions with `reason = 'Sale'`, grouped by product, sorted descending, limited to 5.
- **Stock by Category** = sum of current active `quantity` grouped by `category`.
- **Stock In vs Stock Out** = daily sum of `IN` and `OUT` quantities across a continuous 7-day or 30-day local date axis.

Chart.js instances are cleanly `.destroy()`ed before being re-created on refresh or timeframe changes.

---

## Security Measures

- **No custom password table:** User credentials are managed strictly by Supabase Auth.
- **No service role key in frontend:** Only the publishable/anon key is placed in `js/supabase.js`.
- **Row Level Security (RLS):** Enabled on both `products` and `stock_transactions`. Unauthenticated (`anon`) callers are completely blocked.
- **Least-privilege column grants:** `authenticated` users cannot `INSERT` with a custom `quantity`, cannot `UPDATE` `quantity`, cannot `DELETE` products, and have read-only (`SELECT`) access on `stock_transactions`.
- **Safe `SECURITY DEFINER` RPCs:** Both RPC functions use `SET search_path = ''`, fully schema-qualified table names, `REVOKE ALL ... FROM PUBLIC, anon`, and `GRANT EXECUTE ... TO authenticated`.
- **XSS protection:** All dynamic user/database values rendered into HTML pass through `escapeHtml()`.
- **CSV formula injection protection:** Exported cells starting with `=`, `+`, `-`, `@`, `\t`, or `\r` are safely prefixed.

---

## Role-Based Access Control (RBAC)

StockFlow enforces three account states backed by `public.user_profiles` (linked to `auth.users(id)`):

| Capability | Owner | Employee | Pending |
| --- | :---: | :---: | :---: |
| View dashboard, KPIs, charts & reports | Yes | Yes | No |
| View active products & transaction history | Yes | Yes | No |
| View archived products & restore | Yes | No | No |
| Add, edit, and archive (soft-delete) products | Yes | No | No |
| Record Stock In / Stock Out | Yes | Yes | No |
| Export CSV reports & print | Yes | Yes | No |
| Automatic threshold-crossing email alerts | Yes | Yes | No |
| Manual low-stock email alerts | Yes | No | No |
| Approve pending users / revoke employee access | Yes | No | No |

### Applying the RBAC Migration

1. Run `database/setup.sql` first if setting up a fresh project (skip on an already populated database).
2. Open **Supabase → SQL Editor → New query**.
3. Review and execute **`database/rbac_migration.sql`**.
   - Wrapped in `BEGIN ... COMMIT`.
   - Creates `public.user_profiles` and backfills all existing `auth.users`.
   - Assigns the initial owner (`Prateek`) and approved employee (`employee01`) strictly inside PostgreSQL.
   - Adds trigger `on_auth_user_created_profile` so every future registration starts as `pending`.
   - Adds `guard_user_profiles` trigger + advisory lock in `set_user_role` to prevent removing/demoting the last owner.
   - Uses non-recursive `SECURITY DEFINER` helpers (`get_current_user_role`, `is_approved_user`, `is_owner`).
   - Updates RLS policies on `products` and `stock_transactions` and adds explicit role checks inside `record_stock_transaction` and `create_product_with_initial_stock`.

> **Security note:** Frontend JavaScript hides unauthorized buttons for better UX, but authorization is enforced in PostgreSQL RLS, column grants, and `SECURITY DEFINER` RPCs. Usernames and `user_metadata` are **never** used for authorization decisions.

### Edge Function Authorization Note (`low-stock-alert`)

Because the deployed `low-stock-alert` Edge Function currently validates only `supabase.auth.getUser(token)` and product low-stock status, the frontend restriction on manual alerts must be paired with a backend role check inside the Edge Function so that:
- **Pending** users cannot invoke `low-stock-alert` directly via API.
- **Employees** can trigger **automatic** threshold-crossing alerts (only when `low_stock_alert_active` / crossing is validated server-side), while **manual** alerts require `role = 'owner'`.

---

## Realtime Synchronization

StockFlow subscribes to PostgreSQL changes on `public.products` and `public.stock_transactions` using Supabase Realtime (for approved **Owner** and **Employee** accounts only):

- **Debounced refresh (`500ms`):** Batches rapid database events into a single refresh using the existing `loadInventoryData()` pipeline, updating KPIs, charts, product tables, low-stock alerts, transaction history, and reports.
- **Overlap & stale protection:** Prevents concurrent refreshes (queuing at most one follow-up fetch) and discards out-of-order responses using a sequence counter.
- **Non-disruptive UI:** Preserves the selected section, search text, filters, 7D/30D chart range, theme, active form inputs, and open modals. Realtime events **never** trigger Resend email notifications.
- **Live connection indicator:** Displays `Live` (green), `Connecting` (amber), or `Disconnected` (red) beside the manual **Refresh** fallback button.
- **Access revalidation & cleanup:** Tears down channels on logout / `SIGNED_OUT` / `beforeunload`, revalidates the user's authoritative role via `get_my_profile()` on reconnect, manual Refresh, tab focus, and every `30s`. If an employee is revoked to `pending`, cached inventory is immediately cleared and the **Account Approval Pending** screen is displayed.

> **Prerequisite:** Enable Realtime replication for `public.products` and `public.stock_transactions` in Supabase (`ALTER PUBLICATION supabase_realtime ADD TABLE public.products, public.stock_transactions;`).

---

## Low-Stock Email Alerts (Resend & Edge Function)

StockFlow integrates with **Resend** exclusively through a deployed Supabase Edge Function named `low-stock-alert`. No Resend credentials or email addresses are stored in frontend code.

### Architecture

```
Browser (StockFlow UI)
   │  supabase.functions.invoke('low-stock-alert', { body: { product_id } })
   ▼
Supabase Edge Function: low-stock-alert
   │  1. Validates caller JWT via supabase.auth.getUser(token)
   │  2. Fetches product from PostgreSQL & verifies low-stock status
   │  3. Submits formatted email via Resend REST API
   ▼
Resend API ──► Recipient inbox (ALERT_TO_EMAIL)
```

- **Legacy JWT verification:** Disabled at the gateway level because the Edge Function performs explicit user authentication with `supabase.auth.getUser(token)`.

### Configured Supabase Secrets (Names Only)

| Secret Name | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Authenticates outbound requests to Resend from the Edge Function (never exposed to clients). |
| `ALERT_FROM_EMAIL` | Verified sender address (or Resend testing sender). |
| `ALERT_TO_EMAIL` | Destination inbox that receives low-stock alerts. |

### Automatic Threshold-Crossing Logic

Because `record_stock_transaction` returns the committed `stock_transactions` row (not `previous_quantity` / `new_quantity`), the frontend determines threshold crossings after commit using authoritative database state:

1. Commit `record_stock_transaction` RPC and capture `committedTx.quantity` / `committedTx.type`.
2. Refresh dashboard data immediately so UI updates never wait on email latency.
3. For `OUT` transactions, query the authoritative post-commit row from `public.products` (`quantity`, `min_stock`, `is_active`).
4. Derive `previousQty = updatedProduct.quantity + committedQty`.
5. Invoke `low-stock-alert` **only** when:
   ```text
   previousQty > min_stock  AND  updatedProduct.quantity <= min_stock
   ```
6. Products that were already at or below `min_stock` do **not** trigger repeated automatic alerts. Once restocked above `min_stock`, a later crossing triggers a new email.

### Email Failure Handling

- Email submission runs asynchronously after the stock transaction commits and never rolls back or blocks inventory updates.
- **API success:** Displays a toast stating the low-stock email notification was *submitted successfully* (API acceptance does not guarantee inbox delivery).
- **API failure:** Displays a non-blocking warning toast stating the stock was updated while the email notification failed.

### Manual Email Notifications

Each row in the Overview **Low-Stock Alerts** table includes a mail icon button with a descriptive tooltip:
- Clicking opens a confirmation modal displaying the product name, SKU, current stock, and threshold.
- Confirming disables the button (with spinner) while the Edge Function executes, then displays a success or error toast.

### Testing Sender & Duplicate-Prevention Limitations

- **Resend testing sender:** Using Resend's default onboarding sender typically restricts delivery to the verified account email address until a custom sending domain is verified in Resend.
- **Frontend duplicate avoidance vs. server-side duplicate prevention:**
  - The current integration implements **frontend threshold-crossing detection**, which avoids repeat alerts during normal single-operator use in the UI.
  - However, the deployed Edge Function does **not** currently enforce server-side idempotency or rate limiting. Direct API calls, simultaneous stock-out transactions from multiple tabs/users, or repeated manual clicks can still submit duplicate emails.
  - True duplicate prevention requires a database migration (e.g., an alert event/cooldown column or table plus atomic RPC checks) and rate limiting inside `low-stock-alert`.

---

## Technical Concepts Explained (Assessment Prep)

- **Row Level Security (RLS):** A PostgreSQL feature that enforces per-row access policies directly in the database. Even if someone calls the Supabase REST API directly with the anon key, RLS blocks unauthenticated requests to `products` and `stock_transactions`.
- **RPC (Remote Procedure Call):** A PostgreSQL function exposed via Supabase (`supabase.rpc(...)`). Instead of trusting the browser to do `UPDATE quantity` and `INSERT transaction` separately, the client calls `record_stock_transaction` and lets the database perform all checks and mutations safely.
- **Atomic Database Transactions:** Every statement inside a PostgreSQL function runs inside one transaction. If inserting the transaction record fails for any reason, the quantity update is rolled back automatically — either both succeed or both fail. Combined with `FOR UPDATE` row locking, two staff members selling the last items simultaneously cannot corrupt stock counts.
- **Username Auth Mapping:** Supabase Auth requires email/password by default. Mapping normalized usernames deterministically to `username@users.stockflow.app` delivers simple username login while retaining Supabase's secure password hashing, JWT sessions, and RLS integration.

---

## Testing Checklist

- [ ] Register a new user account and confirm auto sign-in to `dashboard.html`.
- [ ] Log out and verify unauthenticated access to `dashboard.html` redirects to `index.html`.
- [ ] Log back in with different username casing (e.g., `Admin` vs `admin`) to confirm case-insensitive login.
- [ ] Verify seeded 15 products, 68 transactions, KPI cards, and all 3 Chart.js charts render immediately.
- [ ] Add a new product with initial stock > 0 and verify it appears in Products **and** creates a `Restock` transaction.
- [ ] Edit a product's name/price/threshold and confirm stock quantity cannot be edited directly.
- [ ] Soft-delete a product and confirm it disappears from Products while its past transactions remain in History.
- [ ] Record a **Stock In** transaction and verify quantity, KPIs, and charts update.
- [ ] Record a **Stock Out** transaction and verify quantity decreases and `Sale` updates Top 5 Selling chart.
- [ ] Attempt a **Stock Out** exceeding available quantity and verify both UI and DB reject it.
- [ ] Test negative/zero/non-integer quantity validation.
- [ ] Filter Transaction History by product, type, reason, and date range; test CSV export.
- [ ] Switch between Low-Stock Report and Stock Value Report, verify grand total, export both CSVs, and test Print view.
- [ ] Refresh the page and verify all changes persist.
- [ ] Check responsive mobile layout and verify zero browser console errors.
- [ ] Stock-out crossing from above `min_stock` to `<= min_stock` triggers one automatic `low-stock-alert` request and shows a submission toast.
- [ ] Stock-out on a product already `<= min_stock` does **not** trigger another automatic alert.
- [ ] Restocking above `min_stock` and then crossing back down triggers a new automatic alert.
- [ ] Manual mail icon button on **Low-Stock Alerts** requires confirmation, disables while sending, and displays clear success/error feedback.
- [ ] **RBAC — Owner (`Prateek`):** Sidebar shows `Owner`, **Employees** tab is visible, product CRUD + Archived/Restore + manual mail icon all work.
- [ ] **RBAC — Employee (`employee01`):** Sidebar shows `Employee`, **Employees** tab / Add Product / Edit / Archive / Archived tab / manual mail icon are hidden; Stock In/Out, Reports, CSV export, and automatic threshold-crossing emails work.
- [ ] **RBAC — Pending (new user):** Newly registered user sees the **Account Approval Pending** screen with **Check Approval Status** and **Logout**, and cannot read `products` or `stock_transactions` even via console queries.
- [ ] **RBAC — Approve & Revoke:** Owner approves a pending user (becomes `Employee`), verifies access works after clicking **Check Approval Status**; then revokes access (reverts to `Pending`) and verifies access is immediately blocked.
- [ ] **RBAC — Direct API Escalation:** As an Employee or Pending user, verify direct `supabase.rpc('set_user_role', ...)`, `supabase.rpc('create_product_with_initial_stock', ...)`, and `supabase.from('products').update(...)` calls are rejected by PostgreSQL with permission errors.
- [ ] **Realtime Sync:** With Owner and Employee open in separate windows, record a stock movement or edit a product in one window and verify the **Live** indicator is green and the second window updates automatically within ~1s without resetting filters, active view, open modals, or theme — and without triggering duplicate email notifications.
- [ ] **Realtime Revocation:** While an Employee is signed in, revoke their access from the Owner's **Employees** view and verify the Employee window clears cached inventory and switches to **Account Approval Pending** on the next revalidation (≤30s, tab focus, or Refresh).

---

## Current Limitations

- Synthetic email accounts (`@users.stockflow.app`) cannot use standard email-based password reset.
- Single-shop shared inventory (no multi-branch / multi-tenant isolation).
- Transaction list loads all rows into memory on refresh, which is fast for small/medium shops (hundreds to a few thousand transactions) but would need server-side pagination for very large histories.
- No automated barcode scanning or supplier purchase-order workflow.
- Live Supabase integration can only be verified after pasting your project credentials into `js/supabase.js` and executing `database/setup.sql`.

---

## Future Improvements

- Role-based access control (Admin vs Cashier permissions).
- Server-side pagination and date-range aggregation views for large datasets.
- Admin-controlled password reset edge function.
- Supplier management and automated purchase order drafts for low-stock items.
- Barcode scanner input and GST invoice / receipt integration.
