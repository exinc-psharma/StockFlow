/**
 * StockFlow — Main Dashboard Controller
 * Coordinates authentication guard, Supabase data loading, navigation, and modules.
 */

import { supabase } from './supabase.js';
import {
  fetchCurrentUserProfile,
  getDisplayUsername,
  getRoleLabel,
  logoutUser,
  requireAuth,
} from './auth.js';
import {
  formatDateTime,
  getReadableError,
  initThemeToggle,
  refreshIcons,
  setButtonLoading,
  showToast,
} from './utils.js';
import { initProductsModule, renderProductsLoading, renderProductsTable } from './products.js';
import {
  initTransactionsModule,
  populateProductSelectors,
  prefillStockForm,
  renderTransactionsTable,
} from './transactions.js';
import { initAnalyticsModule, renderAnalytics } from './analytics.js';
import { initReportsModule, renderReports } from './reports.js';
import { initEmployeesModule, renderEmployeesTable } from './employees.js';

const VIEW_TITLES = {
  overview: 'Overview',
  products: 'Products',
  stock: 'Stock Management',
  transactions: 'Transactions',
  reports: 'Reports',
  employees: 'Employee Management',
};

const REALTIME_DEBOUNCE_MS = 500;
const ROLE_REVALIDATE_INTERVAL_MS = 30000;

const state = {
  products: [],
  archivedProducts: [],
  transactions: [],
  userProfiles: [],
  currentUserId: null,
  userRole: 'pending',
  username: 'User',
  activeView: 'overview',
};

const syncState = {
  channel: null,
  hasSubscribedOnce: false,
  intentionalClose: false,
  debounceTimer: null,
  roleCheckTimer: null,
  isLoading: false,
  queuedRefresh: false,
  loadSeq: 0,
  lastAppliedSeq: 0,
  isRevalidating: false,
  employeesInitialized: false,
};

function isOwner() {
  return state.userRole === 'owner';
}

function isApproved() {
  return state.userRole === 'owner' || state.userRole === 'employee';
}

/** Updates the topbar Realtime connection status pill. */
function setRealtimeStatus(status, tooltip = null) {
  const el = document.getElementById('realtime-status');
  const textEl = document.getElementById('realtime-status-text');
  if (!el || !textEl) return;

  const config = {
    live: { label: 'Live', defaultTitle: 'Realtime sync active' },
    connecting: { label: 'Connecting', defaultTitle: 'Connecting to Realtime sync...' },
    disconnected: {
      label: 'Disconnected',
      defaultTitle: 'Realtime disconnected — use Refresh to sync',
    },
  };
  const info = config[status] || config.disconnected;

  el.classList.remove('live', 'connecting', 'disconnected');
  el.classList.add(status in config ? status : 'disconnected');
  textEl.textContent = info.label;
  el.setAttribute('title', tooltip || info.defaultTitle);
}

/** Removes active Realtime channels and stops background timers. */
function cleanupRealtimeAndTimers() {
  syncState.intentionalClose = true;

  if (syncState.debounceTimer) {
    window.clearTimeout(syncState.debounceTimer);
    syncState.debounceTimer = null;
  }

  if (syncState.roleCheckTimer) {
    window.clearInterval(syncState.roleCheckTimer);
    syncState.roleCheckTimer = null;
  }

  syncState.queuedRefresh = false;

  if (syncState.channel && supabase) {
    const channelToRemove = syncState.channel;
    syncState.channel = null;
    try {
      void supabase.removeChannel(channelToRemove);
    } catch {
      // Ignore cleanup errors during teardown
    }
  }

  syncState.hasSubscribedOnce = false;
  setRealtimeStatus('disconnected', 'Realtime sync stopped');
}

/** Clears cached inventory state and UI tables immediately upon access revocation. */
function clearInventoryStateAndDom() {
  state.products = [];
  state.archivedProducts = [];
  state.transactions = [];
  state.userProfiles = [];

  // Close any open modals so revoked users cannot submit stale forms
  document.querySelectorAll('.modal-overlay.open').forEach((m) => m.classList.remove('open'));

  // Clear rendered tables and reset KPI displays
  [
    'products-table-body',
    'transactions-table-body',
    'overview-low-stock-body',
    'overview-recent-tx-body',
    'report-low-stock-body',
    'report-stock-value-body',
    'report-stock-value-foot',
    'employees-table-body',
  ].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '';
  });

  const stockSelect = document.getElementById('stock-product-select');
  if (stockSelect) stockSelect.innerHTML = '<option value="">Select a product...</option>';

  const updatedEl = document.getElementById('last-updated-value');
  if (updatedEl) updatedEl.textContent = '—';
}

/** Revokes dashboard access immediately and displays the pending approval screen. */
function handleAccessRevoked(username) {
  cleanupRealtimeAndTimers();
  state.userRole = 'pending';
  state.username = username || state.username;
  clearInventoryStateAndDom();

  showPendingApprovalScreen({
    username: state.username,
    message:
      'Your access has been revoked by the store owner. Inventory data has been cleared until your account is re-approved.',
    isError: true,
  });
}

/** Ensures Owner-only Employee Management listeners are bound at most once. */
function ensureEmployeesModuleInitialized() {
  if (syncState.employeesInitialized || !isOwner()) return;
  syncState.employeesInitialized = true;
  initEmployeesModule({
    getProfiles: () => state.userProfiles,
    getCurrentUserId: () => state.currentUserId,
    onProfilesChanged: () => loadUserProfiles(),
  });
}

/**
 * Revalidates the signed-in user's authoritative role from PostgreSQL.
 * Returns true if the caller remains approved (owner or employee), false otherwise.
 */
async function revalidateUserAccess({ silent = true } = {}) {
  if (syncState.isRevalidating) return isApproved();
  syncState.isRevalidating = true;

  try {
    const latest = await fetchCurrentUserProfile();
    const prevRole = state.userRole;

    if (latest.role !== 'owner' && latest.role !== 'employee') {
      handleAccessRevoked(latest.username || state.username);
      return false;
    }

    if (latest.username) {
      state.username = latest.username;
      const usernameEl = document.getElementById('current-username');
      if (usernameEl) usernameEl.textContent = state.username;
    }

    if (latest.role !== prevRole) {
      state.userRole = latest.role;
      applyRoleUI(state.userRole);

      if (isOwner()) {
        ensureEmployeesModuleInitialized();
        await loadUserProfiles();
      } else {
        state.userProfiles = [];
        if (state.activeView === 'employees') {
          navigateTo('overview');
        }
      }

      if (!silent) {
        showToast(`Your account role was updated to ${getRoleLabel(state.userRole)}.`, 'info');
      }
    }

    return true;
  } catch (error) {
    // Only revoke on explicit authorization failures; ignore transient network blips
    const msg = error?.message || '';
    if (/not found|authentication required|permission|denied/i.test(msg)) {
      handleAccessRevoked(state.username);
      return false;
    }
    if (!silent) {
      showToast(getReadableError(error, 'Unable to verify account permissions.'), 'warning');
    }
    return isApproved();
  } finally {
    syncState.isRevalidating = false;
  }
}

/** Debounces Realtime change events (~500ms) to avoid redundant DB reads. */
function scheduleRealtimeRefresh() {
  if (!isApproved()) return;

  if (syncState.debounceTimer) {
    window.clearTimeout(syncState.debounceTimer);
  }

  syncState.debounceTimer = window.setTimeout(() => {
    syncState.debounceTimer = null;
    if (!isApproved()) return;
    void loadInventoryData({ silentError: true });
  }, REALTIME_DEBOUNCE_MS);
}

/** Subscribes approved users to Realtime changes on products and stock_transactions. */
function setupRealtimeSubscription() {
  if (!isApproved() || !supabase) return;

  // Tear down any previous channel cleanly without flashing disconnected state
  if (syncState.channel) {
    syncState.intentionalClose = true;
    try {
      void supabase.removeChannel(syncState.channel);
    } catch {
      // Ignore cleanup errors
    }
    syncState.channel = null;
  }

  syncState.intentionalClose = false;
  setRealtimeStatus('connecting');

  const channel = supabase
    .channel('stockflow-inventory-sync')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'products' },
      () => scheduleRealtimeRefresh()
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'stock_transactions' },
      () => scheduleRealtimeRefresh()
    )
    .subscribe((status) => {
      if (syncState.intentionalClose || syncState.channel !== channel) return;

      if (status === 'SUBSCRIBED') {
        const isReconnect = syncState.hasSubscribedOnce;
        syncState.hasSubscribedOnce = true;
        setRealtimeStatus('live', 'Connected — changes sync automatically');

        if (isReconnect) {
          void (async () => {
            const allowed = await revalidateUserAccess({ silent: false });
            if (allowed) {
              await loadInventoryData({ silentError: true });
            }
          })();
        }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        setRealtimeStatus(
          'disconnected',
          'Realtime disconnected — click Refresh to sync latest data'
        );
      }
    });

  syncState.channel = channel;
}

/** Starts periodic role revalidation and tab-visibility checks. */
function startRoleRevalidation() {
  if (syncState.roleCheckTimer) {
    window.clearInterval(syncState.roleCheckTimer);
  }

  syncState.roleCheckTimer = window.setInterval(() => {
    if (!isApproved() || document.hidden) return;
    void revalidateUserAccess({ silent: false });
  }, ROLE_REVALIDATE_INTERVAL_MS);
}

/** Closes the mobile navigation drawer. */
function closeMobileSidebar() {
  document.getElementById('sidebar')?.classList.remove('open');
  document.getElementById('sidebar-backdrop')?.classList.remove('open');
}

/** Opens the mobile navigation drawer. */
function openMobileSidebar() {
  document.getElementById('sidebar')?.classList.add('open');
  document.getElementById('sidebar-backdrop')?.classList.add('open');
}

/** Applies frontend visibility strictly from the database-verified role. */
function applyRoleUI(role) {
  const owner = role === 'owner';

  document.querySelectorAll('[data-owner-only]').forEach((el) => {
    if (el.classList.contains('view-section')) {
      if (!owner) el.classList.remove('active');
    } else {
      el.classList.toggle('hidden', !owner);
    }
  });

  const subtitle = document.getElementById('products-section-subtitle');
  if (subtitle) {
    subtitle.textContent = owner
      ? 'Add, edit, search, archive, and restore shop products. Use Stock Management to change quantities.'
      : 'View, search, and filter active shop products. Use Stock Management to record stock movements.';
  }

  const roleLabel = document.getElementById('user-role-label');
  if (roleLabel) {
    roleLabel.textContent = getRoleLabel(role);
  }
}

/** Switches the active single-page dashboard section. */
function navigateTo(viewKey) {
  if (!VIEW_TITLES[viewKey]) return;
  if (viewKey === 'employees' && !isOwner()) {
    showToast('Only the store owner can access Employee Management.', 'warning');
    return;
  }
  state.activeView = viewKey;

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === viewKey);
  });

  document.querySelectorAll('.view-section').forEach((section) => {
    section.classList.toggle('active', section.id === `view-${viewKey}`);
  });

  const titleEl = document.getElementById('page-title');
  if (titleEl) titleEl.textContent = VIEW_TITLES[viewKey];

  closeMobileSidebar();
  window.scrollTo({ top: 0, behavior: 'auto' });

  // Re-render analytics when returning to Overview so charts size cleanly
  if (viewKey === 'overview') {
    renderAnalytics(state.products, state.transactions);
  } else if (viewKey === 'employees' && isOwner()) {
    renderEmployeesTable(state.userProfiles);
  }
}

/** Fetches all user profiles for Owner-only Employee Management. */
async function loadUserProfiles() {
  if (!isOwner()) return;
  const { data, error } = await supabase.rpc('list_user_profiles');
  if (error) {
    showToast(getReadableError(error, 'Failed to load user accounts.'), 'error', 5000);
    return;
  }
  state.userProfiles = data || [];
  renderEmployeesTable(state.userProfiles);
}

/** Jumps directly to Stock Management with a product pre-selected. */
function handleQuickRestock(productId, preferredType = 'IN') {
  navigateTo('stock');
  prefillStockForm(productId, preferredType);
}

/**
 * Fetches active/archived products and transactions from Supabase.
 * Guards against overlapping calls and stale out-of-order responses while
 * preserving active view, search/filters, theme, open modals, and form drafts.
 * Note: Never triggers email alerts (alerts are only sent by explicit user actions).
 */
async function loadInventoryData({ showRefreshFeedback = false, silentError = false } = {}) {
  if (!isApproved()) return;

  const refreshBtn = document.getElementById('refresh-data-btn');
  if (showRefreshFeedback) {
    setButtonLoading(refreshBtn, true, 'Refreshing...');
    const allowed = await revalidateUserAccess({ silent: false });
    if (!allowed) {
      setButtonLoading(refreshBtn, false);
      return;
    }
  }

  // Prevent overlapping requests; queue one follow-up fetch when the active one finishes
  if (syncState.isLoading) {
    syncState.queuedRefresh = true;
    if (showRefreshFeedback) {
      setButtonLoading(refreshBtn, false);
    }
    return;
  }

  syncState.isLoading = true;
  const seq = (syncState.loadSeq += 1);

  try {
    const [productsRes, txRes] = await Promise.all([
      supabase
        .from('products')
        .select('*')
        .order('name', { ascending: true }),
      supabase
        .from('stock_transactions')
        .select('*')
        .order('created_at', { ascending: false }),
    ]);

    if (productsRes.error) throw productsRes.error;
    if (txRes.error) throw txRes.error;

    // Drop stale responses or results arriving after access was revoked
    if (!isApproved() || seq < syncState.lastAppliedSeq) return;
    syncState.lastAppliedSeq = seq;

    const allProducts = productsRes.data || [];
    state.products = allProducts.filter((p) => p.is_active === true);
    state.archivedProducts = allProducts.filter((p) => p.is_active === false);
    state.transactions = txRes.data || [];

    // Update every module from the single source of truth (analytics/reports use active only)
    renderProductsTable(state.products, state.archivedProducts);
    populateProductSelectors(state.products, state.transactions);
    renderTransactionsTable(state.transactions);
    renderAnalytics(state.products, state.transactions);
    renderReports(state.products);

    if (isOwner()) {
      await loadUserProfiles();
    }

    const updatedEl = document.getElementById('last-updated-value');
    if (updatedEl) {
      updatedEl.textContent = formatDateTime(new Date().toISOString());
    }

    if (showRefreshFeedback) {
      showToast('Dashboard data refreshed.', 'success', 2500);
    }
  } catch (error) {
    if (!silentError) {
      showToast(getReadableError(error, 'Failed to load inventory data.'), 'error', 5000);
    }
  } finally {
    syncState.isLoading = false;
    if (showRefreshFeedback) {
      setButtonLoading(refreshBtn, false);
    }

    // Drain at most one queued refresh if changes arrived while fetching
    if (syncState.queuedRefresh && isApproved()) {
      syncState.queuedRefresh = false;
      void loadInventoryData({ silentError: true });
    }
  }
}

/** Binds global sidebar, topbar, and auth state listeners. */
function bindShellEvents() {
  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.getAttribute('data-view'));
    });
  });

  document.querySelectorAll('[data-goto-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      navigateTo(btn.getAttribute('data-goto-view'));
    });
  });

  document.getElementById('menu-toggle-btn')?.addEventListener('click', openMobileSidebar);
  document.getElementById('sidebar-close-btn')?.addEventListener('click', closeMobileSidebar);
  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileSidebar);

  document.getElementById('refresh-data-btn')?.addEventListener('click', () => {
    loadInventoryData({ showRefreshFeedback: true });
  });

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    const logoutBtn = document.getElementById('logout-btn');
    setButtonLoading(logoutBtn, true, 'Signing out...');
    cleanupRealtimeAndTimers();
    try {
      await logoutUser();
      window.location.replace('index.html?reason=logout');
    } catch (error) {
      showToast(getReadableError(error, 'Failed to sign out.'), 'error');
      setButtonLoading(logoutBtn, false);
      if (isApproved()) {
        setupRealtimeSubscription();
        startRoleRevalidation();
      }
    }
  });

  // Revalidate permissions and catch missed updates when user returns to this tab
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !isApproved()) return;
    void (async () => {
      const allowed = await revalidateUserAccess({ silent: false });
      if (allowed) {
        scheduleRealtimeRefresh();
      }
    })();
  });

  window.addEventListener('beforeunload', () => {
    cleanupRealtimeAndTimers();
  });
}

/** Shows the dedicated Pending Approval gate screen without loading inventory data. */
function showPendingApprovalScreen({ username, message = null, isError = false }) {
  document.getElementById('page-loader')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.add('hidden');

  const screen = document.getElementById('pending-approval-screen');
  screen?.classList.remove('hidden');

  const usernameEl = document.getElementById('pending-username');
  if (usernameEl) usernameEl.textContent = username;

  const alertEl = document.getElementById('pending-screen-alert');
  if (alertEl) {
    if (message) {
      alertEl.textContent = message;
      alertEl.className = `alert ${isError ? 'alert-danger' : 'alert-info'}`;
      alertEl.classList.remove('hidden');
    } else {
      alertEl.classList.add('hidden');
    }
  }

  refreshIcons(screen);

  const checkBtn = document.getElementById('pending-check-status-btn');
  if (checkBtn && !checkBtn.dataset.bound) {
    checkBtn.dataset.bound = 'true';
    checkBtn.addEventListener('click', async () => {
      setButtonLoading(checkBtn, true, 'Checking...');
      try {
        const latest = await fetchCurrentUserProfile();
        if (latest.role === 'owner' || latest.role === 'employee') {
          window.location.reload();
          return;
        }
        showPendingApprovalScreen({
          username: latest.username || username,
          message: 'Your account is still pending approval by the store owner.',
          isError: false,
        });
      } catch (error) {
        showPendingApprovalScreen({
          username,
          message: getReadableError(error, 'Unable to check approval status right now.'),
          isError: true,
        });
      } finally {
        setButtonLoading(checkBtn, false);
      }
    });
  }

  const logoutBtn = document.getElementById('pending-logout-btn');
  if (logoutBtn && !logoutBtn.dataset.bound) {
    logoutBtn.dataset.bound = 'true';
    logoutBtn.addEventListener('click', async () => {
      setButtonLoading(logoutBtn, true, 'Signing out...');
      try {
        await logoutUser();
        window.location.replace('index.html?reason=logout');
      } catch (error) {
        showToast(getReadableError(error, 'Failed to sign out.'), 'error');
        setButtonLoading(logoutBtn, false);
      }
    });
  }
}

/** Bootstraps the authenticated dashboard application. */
async function initDashboard() {
  refreshIcons();
  initThemeToggle();

  const session = await requireAuth();
  if (!session) return; // Redirecting to login page

  const fallbackUsername = getDisplayUsername(session.user);
  state.currentUserId = session.user.id;

  // Verify authoritative role from PostgreSQL before showing dashboard or fetching inventory
  let profile;
  try {
    profile = await fetchCurrentUserProfile();
  } catch (error) {
    showPendingApprovalScreen({
      username: fallbackUsername,
      message: getReadableError(error, 'Unable to verify your account permissions.'),
      isError: true,
    });
    return;
  }

  state.userRole = profile.role;
  state.username = profile.username || fallbackUsername;

  // Pending accounts never access inventory data or dashboard controls
  if (state.userRole !== 'owner' && state.userRole !== 'employee') {
    showPendingApprovalScreen({ username: state.username });
    return;
  }

  // Populate current user details in sidebar
  document.getElementById('current-username').textContent = state.username;
  document.getElementById('user-avatar').textContent = state.username.slice(0, 1).toUpperCase();
  applyRoleUI(state.userRole);

  // Reveal dashboard shell
  document.getElementById('page-loader')?.classList.add('hidden');
  document.getElementById('pending-approval-screen')?.classList.add('hidden');
  document.getElementById('app-shell')?.classList.remove('hidden');

  // Wire feature modules
  initProductsModule({
    getProducts: () => state.products,
    getArchivedProducts: () => state.archivedProducts,
    getUserRole: () => state.userRole,
    onDataChanged: () => loadInventoryData(),
    onQuickRestock: handleQuickRestock,
  });

  initTransactionsModule({
    getProducts: () => state.products,
    getTransactions: () => state.transactions,
    onDataChanged: () => loadInventoryData(),
  });

  initAnalyticsModule({
    getProducts: () => state.products,
    getTransactions: () => state.transactions,
    getUserRole: () => state.userRole,
    onQuickRestock: handleQuickRestock,
  });

  initReportsModule({
    getProducts: () => state.products,
  });

  if (isOwner()) {
    ensureEmployeesModuleInitialized();
  }

  bindShellEvents();
  refreshIcons();

  // React to session expiry/sign-out from another tab
  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      cleanupRealtimeAndTimers();
      window.location.replace('index.html');
    }
  });

  renderProductsLoading();
  await loadInventoryData();

  // Establish Realtime sync & periodic role revalidation only for approved users
  setupRealtimeSubscription();
  startRoleRevalidation();
}

initDashboard();
