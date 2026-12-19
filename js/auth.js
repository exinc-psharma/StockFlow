/**
 * StockFlow — Authentication Module
 *
 * Maps validated, normalized usernames to deterministic synthetic emails so users
 * can sign up and log in using only a username and password via Supabase Auth.
 *
 * Note: Because synthetic email addresses are not real inboxes, standard
 * email-based password recovery cannot be used for these accounts.
 */

import { supabase, isSupabaseConfigured } from './supabase.js';
import { refreshIcons, setButtonLoading, escapeHtml, initThemeToggle } from './utils.js';

const SYNTHETIC_EMAIL_DOMAIN = 'users.stockflow.app';
const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,23}$/;

/** Normalizes a username for case-insensitive uniqueness and email mapping. */
export function normalizeUsername(rawUsername) {
  return String(rawUsername ?? '').trim().toLowerCase();
}

/** Validates a username string. Returns an error message or null if valid. */
export function validateUsername(rawUsername) {
  const value = String(rawUsername ?? '').trim();
  if (!value) return 'Username is required.';
  if (value.length < 3) return 'Username must be at least 3 characters long.';
  if (value.length > 24) return 'Username cannot exceed 24 characters.';
  if (!USERNAME_PATTERN.test(value)) {
    return 'Username must start with a letter or number and contain only letters, numbers, dots, underscores, or hyphens.';
  }
  if (value.includes('..')) {
    return 'Username cannot contain consecutive dots.';
  }
  return null;
}

/** Converts a validated username to its deterministic synthetic email address. */
export function usernameToEmail(rawUsername) {
  const normalized = normalizeUsername(rawUsername);
  return `${normalized}@${SYNTHETIC_EMAIL_DOMAIN}`;
}

/** Extracts the display username from a Supabase user object. */
export function getDisplayUsername(user) {
  if (!user) return 'User';
  const metaUsername = user.user_metadata?.username;
  if (typeof metaUsername === 'string' && metaUsername.trim()) {
    return metaUsername.trim();
  }
  if (typeof user.email === 'string' && user.email.includes('@')) {
    return user.email.split('@')[0];
  }
  return 'User';
}

/** Converts a database role value into a display label. */
export function getRoleLabel(role) {
  if (role === 'owner') return 'Owner';
  if (role === 'employee') return 'Employee';
  return 'Pending Approval';
}

/**
 * Fetches the authenticated user's authoritative profile and role from PostgreSQL.
 * Authorization roles are NEVER read from user_metadata or hardcoded usernames.
 */
export async function fetchCurrentUserProfile() {
  if (!isSupabaseConfigured() || !supabase) {
    throw new Error('Supabase client is not configured.');
  }

  const { data, error } = await supabase.rpc('get_my_profile');
  if (error) {
    const msg = error.message || '';
    if (/could not find the function|get_my_profile/i.test(msg)) {
      throw new Error(
        'RBAC migration has not been applied yet. Run database/rbac_migration.sql in Supabase SQL Editor.'
      );
    }
    throw new Error(msg || 'Failed to verify account role.');
  }

  const role = data?.role;
  const validRole = role === 'owner' || role === 'employee' || role === 'pending' ? role : 'pending';

  return {
    user_id: data?.user_id || null,
    username: data?.username || '',
    role: validRole,
    created_at: data?.created_at || null,
    approved_at: data?.approved_at || null,
  };
}

/** Registers a new user using username + password mapped to synthetic email. */
export async function registerWithUsername(rawUsername, password) {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Supabase is not configured yet. Update js/supabase.js with your Project URL and Anon Key.'
    );
  }

  const trimmedUsername = String(rawUsername ?? '').trim();
  const normalized = normalizeUsername(trimmedUsername);
  const email = usernameToEmail(normalized);

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      data: {
        username: trimmedUsername,
        username_normalized: normalized,
      },
    },
  });

  if (error) {
    const msg = error.message || '';
    if (/already registered|already exists/i.test(msg)) {
      throw new Error(`Username "${trimmedUsername}" is already taken. Please choose another.`);
    }
    throw new Error(msg || 'Registration failed. Please try again.');
  }

  // If Supabase has email confirmation still turned on, session will be null.
  return {
    user: data.user,
    session: data.session,
  };
}

/** Logs in an existing user using username + password. */
export async function loginWithUsername(rawUsername, password) {
  if (!isSupabaseConfigured()) {
    throw new Error(
      'Supabase is not configured yet. Update js/supabase.js with your Project URL and Anon Key.'
    );
  }

  const email = usernameToEmail(rawUsername);
  const { data, error } = await supabase.auth.signInWithPassword({
    email,
    password,
  });

  if (error) {
    const msg = error.message || '';
    if (/invalid login credentials/i.test(msg)) {
      throw new Error('Invalid username or password. Please try again.');
    }
    if (/email not confirmed/i.test(msg)) {
      throw new Error(
        'This account is awaiting email confirmation. Disable "Confirm email" in Supabase Auth settings.'
      );
    }
    throw new Error(msg || 'Unable to sign in. Please try again.');
  }

  return data.session;
}

/** Signs out the current user and clears the persistent session. */
export async function logoutUser() {
  if (!supabase) return;
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw new Error(error.message || 'Failed to sign out.');
  }
}

/** Returns the active Supabase session, or null if unauthenticated. */
export async function getCurrentSession() {
  if (!isSupabaseConfigured() || !supabase) return null;
  const { data, error } = await supabase.auth.getSession();
  if (error) return null;
  return data.session;
}

/**
 * Ensures the dashboard is accessed only by authenticated users.
 * Redirects unauthenticated visitors to index.html.
 */
export async function requireAuth() {
  if (!isSupabaseConfigured()) {
    window.location.replace('index.html?reason=config');
    return null;
  }

  const session = await getCurrentSession();
  if (!session || !session.user) {
    window.location.replace('index.html');
    return null;
  }

  return session;
}

/** Binds show/hide password toggle buttons within a container. */
function initPasswordToggles(root = document) {
  root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = document.getElementById(targetId);
      if (!input) return;

      const isHidden = input.type === 'password';
      input.type = isHidden ? 'text' : 'password';
      btn.setAttribute('aria-label', isHidden ? 'Hide password' : 'Show password');
      btn.setAttribute('aria-pressed', String(isHidden));
      btn.innerHTML = `<i data-lucide="${isHidden ? 'eye-off' : 'eye'}"></i>`;
      refreshIcons(btn);
    });
  });
}

/** Displays a feedback alert inside the auth page card. */
function showAuthAlert(message, type = 'danger') {
  const el = document.getElementById('auth-alert');
  if (!el) return;

  const iconMap = {
    danger: 'alert-circle',
    success: 'check-circle-2',
    warning: 'alert-triangle',
    info: 'info',
  };

  el.className = `alert alert-${type}`;
  el.innerHTML = `
    <i data-lucide="${iconMap[type] || 'info'}"></i>
    <span>${escapeHtml(message)}</span>
  `;
  el.classList.remove('hidden');
  refreshIcons(el);
}

function clearAuthAlert() {
  const el = document.getElementById('auth-alert');
  if (el) {
    el.classList.add('hidden');
    el.innerHTML = '';
  }
}

/** Initializes the login/registration page (index.html). */
export async function initAuthPage() {
  const loginForm = document.getElementById('login-form');
  if (!loginForm) return; // Guard: only run on index.html

  refreshIcons();
  initThemeToggle();
  initPasswordToggles();

  // Check if Supabase credentials are configured
  const configBanner = document.getElementById('config-warning');
  if (!isSupabaseConfigured()) {
    configBanner?.classList.remove('hidden');
  } else {
    // Redirect already-authenticated users straight to the dashboard
    const existingSession = await getCurrentSession();
    if (existingSession?.user) {
      window.location.replace('dashboard.html');
      return;
    }
  }

  // Handle tab switching between Sign In and Create Account
  const tabLogin = document.getElementById('tab-login');
  const tabRegister = document.getElementById('tab-register');
  const registerForm = document.getElementById('register-form');
  const authHeading = document.getElementById('auth-heading');
  const authSubheading = document.getElementById('auth-subheading');

  const switchTab = (mode) => {
    clearAuthAlert();
    const isLogin = mode === 'login';

    tabLogin?.classList.toggle('active', isLogin);
    tabLogin?.setAttribute('aria-selected', String(isLogin));
    tabRegister?.classList.toggle('active', !isLogin);
    tabRegister?.setAttribute('aria-selected', String(!isLogin));

    loginForm.classList.toggle('hidden', !isLogin);
    registerForm?.classList.toggle('hidden', isLogin);

    if (authHeading && authSubheading) {
      if (isLogin) {
        authHeading.textContent = 'Welcome back';
        authSubheading.textContent = 'Sign in with your username to manage shop inventory.';
      } else {
        authHeading.textContent = 'Create an account';
        authSubheading.textContent = 'Register a staff account to access the shared StockFlow inventory.';
      }
    }
  };

  tabLogin?.addEventListener('click', () => switchTab('login'));
  tabRegister?.addEventListener('click', () => switchTab('register'));

  // Handle URL notices (e.g., redirected because config missing or signed out)
  const params = new URLSearchParams(window.location.search);
  if (params.get('reason') === 'config' && !isSupabaseConfigured()) {
    showAuthAlert(
      'Please configure your Supabase URL and Anon Key in js/supabase.js before accessing the dashboard.',
      'warning'
    );
  } else if (params.get('reason') === 'logout') {
    showAuthAlert('You have been signed out successfully.', 'success');
    window.history.replaceState({}, '', 'index.html');
  }

  // Login form submission
  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAuthAlert();

    const usernameInput = document.getElementById('login-username');
    const passwordInput = document.getElementById('login-password');
    const submitBtn = document.getElementById('login-submit');

    const username = usernameInput.value.trim();
    const password = passwordInput.value;

    const usernameError = validateUsername(username);
    if (usernameError) {
      showAuthAlert(usernameError, 'danger');
      usernameInput.focus();
      return;
    }

    if (!password) {
      showAuthAlert('Password is required.', 'danger');
      passwordInput.focus();
      return;
    }

    setButtonLoading(submitBtn, true, 'Signing in...');
    try {
      await loginWithUsername(username, password);
      window.location.replace('dashboard.html');
    } catch (error) {
      showAuthAlert(error.message, 'danger');
      setButtonLoading(submitBtn, false);
    }
  });

  // Registration form submission
  registerForm?.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearAuthAlert();

    const usernameInput = document.getElementById('register-username');
    const passwordInput = document.getElementById('register-password');
    const confirmInput = document.getElementById('register-confirm-password');
    const submitBtn = document.getElementById('register-submit');

    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const confirmPassword = confirmInput.value;

    const usernameError = validateUsername(username);
    if (usernameError) {
      showAuthAlert(usernameError, 'danger');
      usernameInput.focus();
      return;
    }

    if (password.length < 6) {
      showAuthAlert('Password must be at least 6 characters long.', 'danger');
      passwordInput.focus();
      return;
    }

    if (password !== confirmPassword) {
      showAuthAlert('Passwords do not match. Please re-enter them.', 'danger');
      confirmInput.focus();
      return;
    }

    setButtonLoading(submitBtn, true, 'Creating account...');
    try {
      const result = await registerWithUsername(username, password);

      if (result.session) {
        window.location.replace('dashboard.html');
        return;
      }

      // Fallback if email confirmation wasn't disabled yet in Supabase
      registerForm.reset();
      switchTab('login');
      showAuthAlert(
        'Account created! If you cannot sign in yet, ensure "Confirm email" is disabled in Supabase Auth settings.',
        'info'
      );
      setButtonLoading(submitBtn, false);
    } catch (error) {
      showAuthAlert(error.message, 'danger');
      setButtonLoading(submitBtn, false);
    }
  });
}

// Auto-initialize when loaded on index.html
if (document.body?.dataset.page === 'auth') {
  initAuthPage();
}
