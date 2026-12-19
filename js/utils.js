/**
 * StockFlow — Shared Utilities
 * Formatting, escaping (XSS safety), CSV export, validation, and notifications.
 */

const inrFormatter = new Intl.NumberFormat('en-IN', {
  style: 'currency',
  currency: 'INR',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const intFormatter = new Intl.NumberFormat('en-IN');

const dateTimeFormatter = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: true,
});

const shortDateFormatter = new Intl.DateTimeFormat('en-IN', {
  day: '2-digit',
  month: 'short',
});

/** Formats a numeric value in INR (₹). */
export function formatCurrency(value) {
  const num = Number(value);
  return inrFormatter.format(Number.isFinite(num) ? num : 0);
}

/** Formats an integer quantity using Indian digit grouping. */
export function formatNumber(value) {
  const num = Number(value);
  return intFormatter.format(Number.isFinite(num) ? num : 0);
}

/** Formats an ISO timestamp into a readable local date & time string. */
export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return dateTimeFormatter.format(date);
}

/** Formats a YYYY-MM-DD key into a short label like "14 Dec". */
export function formatShortDate(dateKey) {
  if (!dateKey) return '';
  const date = new Date(`${dateKey}T00:00:00`);
  if (Number.isNaN(date.getTime())) return dateKey;
  return shortDateFormatter.format(date);
}

/** Converts a Date or ISO timestamp to local YYYY-MM-DD key. */
export function toLocalDateKey(input) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Escapes HTML special characters to prevent XSS when inserting strings into templates. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Determines stock status metadata from quantity and minimum threshold. */
export function getStockStatus(quantity, minStock) {
  const qty = Number(quantity) || 0;
  const min = Number(minStock) || 0;

  if (qty <= 0) {
    return { key: 'out', label: 'Out of Stock', badgeClass: 'badge-out-of-stock' };
  }
  if (qty <= min) {
    return { key: 'low', label: 'Low Stock', badgeClass: 'badge-low-stock' };
  }
  return { key: 'in', label: 'In Stock', badgeClass: 'badge-in-stock' };
}

/** Safely refreshes Lucide icons inside the page or a specific element. */
export function refreshIcons(root = document) {
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons({ root });
  }
}

/** Toggles a loading spinner state on a submit button to prevent double submits. */
export function setButtonLoading(button, isLoading, loadingText = 'Processing...') {
  if (!button) return;

  if (isLoading) {
    if (!button.dataset.originalHtml) {
      button.dataset.originalHtml = button.innerHTML;
    }
    button.disabled = true;
    button.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(loadingText)}</span>`;
  } else {
    button.disabled = false;
    if (button.dataset.originalHtml) {
      button.innerHTML = button.dataset.originalHtml;
      delete button.dataset.originalHtml;
      refreshIcons(button);
    }
  }
}

/** Shows a toast notification. Types: success | error | warning | info */
export function showToast(message, type = 'info', durationMs = 4000) {
  let container = document.getElementById('toast-container');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toast-container';
    container.className = 'toast-container';
    container.setAttribute('aria-live', 'polite');
    document.body.appendChild(container);
  }

  const iconMap = {
    success: 'check-circle-2',
    error: 'alert-circle',
    warning: 'alert-triangle',
    info: 'info',
  };

  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.innerHTML = `
    <i data-lucide="${iconMap[type] || 'info'}"></i>
    <div class="toast-message">${escapeHtml(message)}</div>
    <button type="button" class="toast-close" aria-label="Dismiss notification">&times;</button>
  `;

  container.appendChild(toast);
  refreshIcons(toast);

  const dismiss = () => {
    toast.remove();
  };

  toast.querySelector('.toast-close')?.addEventListener('click', dismiss);

  if (durationMs > 0) {
    window.setTimeout(dismiss, durationMs);
  }
}

/** Neutralizes spreadsheet formula injection and escapes a CSV cell. */
function escapeCsvCell(value) {
  const str = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Downloads an array of rows as a UTF-8 CSV file. */
export function exportToCsv(filename, headers, rows) {
  const csvLines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];

  // Include UTF-8 BOM so Excel renders currency symbols correctly.
  const blob = new Blob([`\uFEFF${csvLines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });

  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

/** Parses a Supabase/PostgreSQL error into a concise user-facing message. */
export function getReadableError(error, fallback = 'Something went wrong. Please try again.') {
  if (!error) return fallback;
  const msg = typeof error === 'string' ? error : error.message || '';

  if (/row-level security/i.test(msg)) {
    return 'Permission denied by database security policy. Please sign in again.';
  }
  if (/duplicate key|already exists/i.test(msg)) {
    return msg || 'A record with the same unique value already exists.';
  }
  if (/fetch|network/i.test(msg)) {
    return 'Network error. Please check your connection and Supabase URL.';
  }
  return msg || fallback;
}

const THEME_STORAGE_KEY = 'stockflow-theme';

/** Returns the currently active theme ('light' or 'dark'). */
export function getCurrentTheme() {
  const attr = document.documentElement.getAttribute('data-theme');
  if (attr === 'dark' || attr === 'light') return attr;
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Ignore storage access errors
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Updates a theme toggle button's icon and accessible label to reflect the current theme. */
function syncThemeButton(button, theme) {
  if (!button) return;
  const isDark = theme === 'dark';
  button.setAttribute('aria-label', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  button.setAttribute('title', isDark ? 'Switch to light mode' : 'Switch to dark mode');
  button.setAttribute('aria-pressed', String(isDark));
  button.innerHTML = `<i data-lucide="${isDark ? 'sun' : 'moon'}"></i>`;
  refreshIcons(button);
}

/** Applies a theme to the document, persists it if requested, and notifies listeners. */
export function applyTheme(theme, { persist = true } = {}) {
  const normalized = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', normalized);

  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage access errors
    }
  }

  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    syncThemeButton(btn, normalized);
  });

  window.dispatchEvent(new CustomEvent('stockflow:themechange', { detail: { theme: normalized } }));
  return normalized;
}

/** Toggles between light and dark themes and persists the choice. */
export function toggleTheme() {
  const next = getCurrentTheme() === 'dark' ? 'light' : 'dark';
  return applyTheme(next, { persist: true });
}

/** Initializes all theme toggle buttons and responds to OS theme changes when unset. */
export function initThemeToggle() {
  const current = getCurrentTheme();
  document.documentElement.setAttribute('data-theme', current);

  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    syncThemeButton(btn, current);
    btn.addEventListener('click', toggleTheme);
  });

  // Follow system preference changes only if the user hasn't picked a theme explicitly
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  if (media && typeof media.addEventListener === 'function') {
    media.addEventListener('change', (event) => {
      let saved = null;
      try {
        saved = localStorage.getItem(THEME_STORAGE_KEY);
      } catch {
        saved = null;
      }
      if (saved !== 'dark' && saved !== 'light') {
        applyTheme(event.matches ? 'dark' : 'light', { persist: false });
      }
    });
  }
}
