/**
 * StockFlow — Analytics Console Module
 * Calculates KPIs, renders Chart.js visualizations, and populates overview tables
 * strictly from live Supabase records.
 */

import {
  escapeHtml,
  formatCurrency,
  formatDateTime,
  formatNumber,
  formatShortDate,
  getCurrentTheme,
  getReadableError,
  getStockStatus,
  refreshIcons,
  setButtonLoading,
  showToast,
  toLocalDateKey,
} from './utils.js';
import { sendLowStockAlert } from './transactions.js';

let chartInstances = {
  topSelling: null,
  categoryDist: null,
  stockMovement: null,
};

let currentMovementDays = 30;
let pendingAlertProduct = null;
const sendingAlertIds = new Set();
let callbacks = {
  getProducts: () => [],
  getTransactions: () => [],
  getUserRole: () => 'employee',
  onQuickRestock: () => {},
};

function isOwner() {
  return callbacks.getUserRole() === 'owner';
}

const CATEGORY_COLORS = [
  '#4f46e5',
  '#0ea5e9',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
];

/** Returns theme-matched colors for Chart.js text, legends, grids, and tooltips. */
function getChartThemeColors() {
  const isDark = getCurrentTheme() === 'dark';
  return isDark
    ? {
        textPrimary: '#f1f5f9',
        textSecondary: '#cbd5e1',
        textMuted: '#94a3b8',
        grid: '#24324d',
        sliceBorder: '#111a2e',
        tooltipBg: '#0f172a',
        tooltipBorder: '#334563',
        tooltipTitle: '#f8fafc',
        tooltipBody: '#e2e8f0',
      }
    : {
        textPrimary: '#0f172a',
        textSecondary: '#334155',
        textMuted: '#64748b',
        grid: '#e2e8f0',
        sliceBorder: '#ffffff',
        tooltipBg: '#0f172a',
        tooltipBorder: '#0f172a',
        tooltipTitle: '#f8fafc',
        tooltipBody: '#e2e8f0',
      };
}

/** Custom Chart.js plugin rendering total stock units inside the doughnut ring. */
const centerTotalUnitsPlugin = {
  id: 'centerTotalUnits',
  afterDraw(chart, _args, pluginOptions) {
    if (!pluginOptions || pluginOptions.total === undefined) return;
    const meta = chart.getDatasetMeta(0);
    if (!meta || !meta.data || meta.data.length === 0) return;

    const { ctx } = chart;
    const { x, y } = meta.data[0];
    const colors = getChartThemeColors();
    const totalText = formatNumber(pluginOptions.total);
    const labelText = pluginOptions.label || 'Total Units';

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.font = '700 24px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = colors.textPrimary;
    ctx.fillText(totalText, x, y - 9);

    ctx.font = '500 12px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.fillStyle = colors.textMuted;
    ctx.fillText(labelText, x, y + 14);

    ctx.restore();
  },
};

/** Destroys a Chart.js instance safely before redrawing. */
function destroyChart(key) {
  if (chartInstances[key]) {
    chartInstances[key].destroy();
    chartInstances[key] = null;
  }
}

/** Updates the 4 top KPI cards and sidebar low-stock badge. */
function renderKpis(products) {
  const totalProducts = products.length;
  const totalUnits = products.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
  const totalValue = products.reduce(
    (sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.price) || 0),
    0
  );
  const lowStockItems = products.filter((p) => (Number(p.quantity) || 0) <= (Number(p.min_stock) || 0));
  const outOfStockCount = products.filter((p) => (Number(p.quantity) || 0) <= 0).length;
  const categoryCount = new Set(products.map((p) => p.category).filter(Boolean)).size;

  document.getElementById('kpi-total-products').textContent = formatNumber(totalProducts);
  document.getElementById('kpi-total-units').textContent = formatNumber(totalUnits);
  document.getElementById('kpi-categories-meta').textContent = `Across ${categoryCount} ${
    categoryCount === 1 ? 'category' : 'categories'
  }`;
  document.getElementById('kpi-stock-value').textContent = formatCurrency(totalValue);
  document.getElementById('kpi-low-stock').textContent = formatNumber(lowStockItems.length);
  document.getElementById('kpi-out-of-stock-meta').textContent = `${formatNumber(
    outOfStockCount
  )} out of stock`;

  const lowStockCard = document.getElementById('kpi-low-stock-card');
  lowStockCard?.classList.toggle('kpi-alert', lowStockItems.length > 0);

  const badge = document.getElementById('sidebar-low-stock-badge');
  if (badge) {
    badge.textContent = formatNumber(lowStockItems.length);
    badge.classList.toggle('hidden', lowStockItems.length === 0);
  }
}

/** Truncates long labels for clean bar chart axes. */
function truncateLabel(text, maxLength = 22) {
  const str = String(text || '');
  return str.length > maxLength ? `${str.slice(0, maxLength - 1)}…` : str;
}

/** Renders the Top 5 Selling Products horizontal bar chart. */
function renderTopSellingChart(products, transactions) {
  const canvas = document.getElementById('chart-top-selling');
  const emptyEl = document.getElementById('empty-chart-top-selling');
  if (!canvas || typeof window.Chart === 'undefined') return;

  destroyChart('topSelling');

  // Map latest product name if still active; fall back to historical snapshot name
  const nameById = new Map(products.map((p) => [p.id, p.name]));
  const salesTotals = new Map();

  transactions.forEach((tx) => {
    if (tx.type === 'OUT' && tx.reason === 'Sale') {
      const key = tx.product_id || tx.product_name;
      const existing = salesTotals.get(key) || {
        name: nameById.get(tx.product_id) || tx.product_name,
        units: 0,
      };
      existing.units += Number(tx.quantity) || 0;
      salesTotals.set(key, existing);
    }
  });

  const top5 = [...salesTotals.values()].sort((a, b) => b.units - a.units).slice(0, 5);

  if (top5.length === 0) {
    canvas.classList.add('hidden');
    emptyEl?.classList.remove('hidden');
    return;
  }

  canvas.classList.remove('hidden');
  emptyEl?.classList.add('hidden');
  const theme = getChartThemeColors();

  chartInstances.topSelling = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: top5.map((item) => truncateLabel(item.name, 26)),
      datasets: [
        {
          label: 'Units Sold',
          data: top5.map((item) => item.units),
          backgroundColor: '#6366f1',
          hoverBackgroundColor: '#4f46e5',
          borderRadius: 6,
          barPercentage: 0.62,
        },
      ],
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          borderColor: theme.tooltipBorder,
          borderWidth: 1,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          callbacks: {
            title: (items) => top5[items[0].dataIndex]?.name || items[0].label,
            label: (ctx) => ` ${formatNumber(ctx.raw)} units sold`,
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: { precision: 0, color: theme.textMuted },
          grid: { color: theme.grid },
        },
        y: {
          ticks: { color: theme.textSecondary, font: { size: 12 } },
          grid: { display: false },
        },
      },
    },
  });
}

/** Renders the Stock Distribution by Category doughnut chart. */
function renderCategoryChart(products) {
  const canvas = document.getElementById('chart-category-dist');
  const emptyEl = document.getElementById('empty-chart-category');
  if (!canvas || typeof window.Chart === 'undefined') return;

  destroyChart('categoryDist');

  const categoryTotals = new Map();
  products.forEach((p) => {
    const qty = Number(p.quantity) || 0;
    if (qty > 0) {
      categoryTotals.set(p.category, (categoryTotals.get(p.category) || 0) + qty);
    }
  });

  const entries = [...categoryTotals.entries()].sort((a, b) => b[1] - a[1]);

  if (entries.length === 0) {
    canvas.classList.add('hidden');
    emptyEl?.classList.remove('hidden');
    return;
  }

  canvas.classList.remove('hidden');
  emptyEl?.classList.add('hidden');

  const totalUnits = entries.reduce((sum, [, units]) => sum + units, 0);
  const theme = getChartThemeColors();

  chartInstances.categoryDist = new window.Chart(canvas, {
    type: 'doughnut',
    plugins: [centerTotalUnitsPlugin],
    data: {
      labels: entries.map(([cat]) => cat),
      datasets: [
        {
          data: entries.map(([, units]) => units),
          backgroundColor: entries.map((_, i) => CATEGORY_COLORS[i % CATEGORY_COLORS.length]),
          borderWidth: 2,
          borderColor: theme.sliceBorder,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '64%',
      plugins: {
        centerTotalUnits: {
          total: totalUnits,
          label: 'Total Units',
        },
        legend: {
          position: 'right',
          labels: {
            boxWidth: 12,
            boxHeight: 12,
            padding: 12,
            color: theme.textSecondary,
            font: { size: 12 },
          },
        },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          borderColor: theme.tooltipBorder,
          borderWidth: 1,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          callbacks: {
            label: (ctx) => {
              const val = Number(ctx.raw) || 0;
              const pct = totalUnits > 0 ? ((val / totalUnits) * 100).toFixed(1) : '0.0';
              return ` ${ctx.label}: ${formatNumber(val)} units (${pct}%)`;
            },
          },
        },
      },
    },
  });
}

/** Renders the Stock In vs Stock Out grouped bar chart over 7 or 30 days. */
function renderStockMovementChart(transactions, days = currentMovementDays) {
  const canvas = document.getElementById('chart-stock-movement');
  const emptyEl = document.getElementById('empty-chart-movement');
  const subtitle = document.getElementById('movement-subtitle');
  if (!canvas || typeof window.Chart === 'undefined') return;

  if (subtitle) {
    subtitle.textContent = `Daily unit movement over the last ${days} days`;
  }

  destroyChart('stockMovement');

  // Build continuous local date buckets ending today
  const buckets = new Map();
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = toLocalDateKey(d);
    buckets.set(key, { inQty: 0, outQty: 0 });
  }

  let hasMovement = false;
  transactions.forEach((tx) => {
    const dayKey = toLocalDateKey(tx.created_at);
    const bucket = buckets.get(dayKey);
    if (!bucket) return;

    const qty = Number(tx.quantity) || 0;
    if (qty > 0) hasMovement = true;
    if (tx.type === 'IN') {
      bucket.inQty += qty;
    } else if (tx.type === 'OUT') {
      bucket.outQty += qty;
    }
  });

  if (!hasMovement) {
    canvas.classList.add('hidden');
    emptyEl?.classList.remove('hidden');
    return;
  }

  canvas.classList.remove('hidden');
  emptyEl?.classList.add('hidden');

  const keys = [...buckets.keys()];
  const labels = keys.map((k) => formatShortDate(k));
  const inSeries = keys.map((k) => buckets.get(k).inQty);
  const outSeries = keys.map((k) => buckets.get(k).outQty);
  const theme = getChartThemeColors();

  chartInstances.stockMovement = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        {
          label: 'Stock In',
          data: inSeries,
          backgroundColor: 'rgba(16, 185, 129, 0.85)',
          hoverBackgroundColor: '#059669',
          borderRadius: 4,
          maxBarThickness: 18,
        },
        {
          label: 'Stock Out',
          data: outSeries,
          backgroundColor: 'rgba(239, 68, 68, 0.82)',
          hoverBackgroundColor: '#dc2626',
          borderRadius: 4,
          maxBarThickness: 18,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: {
          position: 'top',
          align: 'end',
          labels: { boxWidth: 12, boxHeight: 12, color: theme.textSecondary, font: { size: 12 } },
        },
        tooltip: {
          backgroundColor: theme.tooltipBg,
          borderColor: theme.tooltipBorder,
          borderWidth: 1,
          titleColor: theme.tooltipTitle,
          bodyColor: theme.tooltipBody,
          callbacks: {
            label: (ctx) => ` ${ctx.dataset.label}: ${formatNumber(ctx.raw)} units`,
          },
        },
      },
      scales: {
        x: {
          ticks: {
            color: theme.textMuted,
            font: { size: 11 },
            maxRotation: 0,
            autoSkip: true,
            maxTicksLimit: days === 7 ? 7 : 10,
          },
          grid: { display: false },
        },
        y: {
          beginAtZero: true,
          ticks: { precision: 0, color: theme.textMuted },
          grid: { color: theme.grid },
        },
      },
    },
  });
}

/** Renders the Low-Stock Alerts compact table on Overview. */
function renderOverviewLowStock(products) {
  const tbody = document.getElementById('overview-low-stock-body');
  if (!tbody) return;

  const alerts = products
    .filter((p) => (Number(p.quantity) || 0) <= (Number(p.min_stock) || 0))
    .sort((a, b) => (Number(a.quantity) || 0) - (Number(b.quantity) || 0));

  if (alerts.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="4" class="state-row" style="padding: 28px 16px;">
          <i data-lucide="check-circle-2" style="color: var(--success);"></i>
          <p>All products are sufficiently stocked</p>
          <span>No items are at or below their minimum threshold.</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = alerts
    .map((p) => {
      const status = getStockStatus(p.quantity, p.min_stock);
      return `
        <tr class="${status.key === 'out' ? 'row-out-of-stock' : 'row-low-stock'}">
          <td>
            <div class="product-cell-name">${escapeHtml(p.name)}</div>
            <div style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(p.sku)}</div>
          </td>
          <td class="text-right tabular">
            <strong style="color: ${status.key === 'out' ? 'var(--danger)' : 'inherit'};">
              ${formatNumber(p.quantity)}
            </strong>
            <span style="color: var(--text-muted);">/ ${formatNumber(p.min_stock)}</span>
          </td>
          <td>
            <span class="badge ${status.badgeClass}">
              <span class="badge-dot"></span>
              ${status.label}
            </span>
          </td>
          <td class="text-right">
            <div class="actions-cell">
              ${
                isOwner()
                  ? `
              <button
                type="button"
                class="btn-icon alert-mail-btn"
                data-alert-id="${escapeHtml(p.id)}"
                title="Send low-stock email alert for ${escapeHtml(p.name)}"
                aria-label="Send low-stock email alert for ${escapeHtml(p.name)}"
                ${sendingAlertIds.has(p.id) ? 'disabled' : ''}
              >
                ${
                  sendingAlertIds.has(p.id)
                    ? '<span class="spinner" aria-hidden="true"></span>'
                    : '<i data-lucide="mail"></i>'
                }
              </button>`
                  : ''
              }
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-restock-id="${escapeHtml(p.id)}"
              >
                Restock
              </button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  refreshIcons(tbody);
}

/** Opens confirmation modal before sending a manual low-stock alert email (owner-only). */
function openEmailAlertModal(product) {
  if (!isOwner()) {
    showToast('Only the store owner can send manual low-stock email alerts.', 'warning');
    return;
  }
  pendingAlertProduct = product;
  const msgEl = document.getElementById('email-alert-modal-message');
  if (msgEl) {
    msgEl.innerHTML = `Send a low-stock email alert for <strong>${escapeHtml(
      product.name
    )}</strong> (<span class="sku-code">${escapeHtml(
      product.sku
    )}</span>)? Current stock is <strong>${formatNumber(
      product.quantity
    )}</strong> (minimum threshold: <strong>${formatNumber(product.min_stock)}</strong>).`;
  }
  document.getElementById('email-alert-modal')?.classList.add('open');
}

/** Sends a manual low-stock email notification after user confirmation (owner-only). */
async function handleConfirmEmailAlert() {
  if (!pendingAlertProduct) return;
  if (!isOwner()) {
    showToast('Only the store owner can send manual low-stock email alerts.', 'warning');
    return;
  }

  const product = pendingAlertProduct;
  const confirmBtn = document.getElementById('confirm-email-alert-btn');

  sendingAlertIds.add(product.id);
  renderOverviewLowStock(callbacks.getProducts());
  setButtonLoading(confirmBtn, true, 'Sending...');

  try {
    await sendLowStockAlert(product.id);
    document.getElementById('email-alert-modal')?.classList.remove('open');
    pendingAlertProduct = null;
    showToast(
      `Low-stock email notification for "${product.name}" was submitted successfully.`,
      'success',
      4500
    );
  } catch (error) {
    showToast(
      `Failed to submit low-stock email notification for "${product.name}": ${getReadableError(
        error,
        'Unable to reach email service.'
      )}`,
      'error',
      6000
    );
  } finally {
    sendingAlertIds.delete(product.id);
    setButtonLoading(confirmBtn, false);
    renderOverviewLowStock(callbacks.getProducts());
  }
}

/** Renders the Recent Transactions compact table on Overview. */
function renderOverviewRecentTransactions(transactions) {
  const tbody = document.getElementById('overview-recent-tx-body');
  if (!tbody) return;

  const recent = transactions.slice(0, 8);
  if (recent.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="state-row" style="padding: 28px 16px;">
          <i data-lucide="history"></i>
          <p>No recent transactions</p>
          <span>Stock movements will appear here as they are recorded.</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = recent
    .map((tx) => {
      const isIn = tx.type === 'IN';
      return `
        <tr>
          <td style="font-weight: 500;">${escapeHtml(tx.product_name)}</td>
          <td>
            <span class="badge ${isIn ? 'badge-in' : 'badge-out'}">${isIn ? 'IN' : 'OUT'}</span>
          </td>
          <td class="text-right tabular" style="font-weight: 600; color: ${
            isIn ? 'var(--success)' : 'var(--danger)'
          };">
            ${isIn ? '+' : '-'}${formatNumber(tx.quantity)}
          </td>
          <td>${escapeHtml(tx.reason)}</td>
          <td class="tabular" style="white-space: nowrap; font-size: 12px; color: var(--text-muted);">
            ${formatDateTime(tx.created_at)}
          </td>
        </tr>
      `;
    })
    .join('');
}

/** Refreshes all KPI cards, charts, and Overview tables. */
export function renderAnalytics(products, transactions) {
  renderKpis(products);
  renderTopSellingChart(products, transactions);
  renderCategoryChart(products);
  renderStockMovementChart(transactions, currentMovementDays);
  renderOverviewLowStock(products);
  renderOverviewRecentTransactions(transactions);
}

/** Initializes listeners inside the Overview & Analytics console. */
export function initAnalyticsModule(options) {
  callbacks = { ...callbacks, ...options };

  // 7 Days / 30 Days movement toggle
  document.querySelectorAll('[data-movement-days]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const days = Number(btn.getAttribute('data-movement-days')) || 30;
      currentMovementDays = days;

      document.querySelectorAll('[data-movement-days]').forEach((b) => {
        b.classList.toggle('active', b === btn);
      });

      renderStockMovementChart(callbacks.getTransactions(), days);
    });
  });

  // Delegated actions from low-stock alert rows (Restock + Manual Email Alert)
  document.getElementById('overview-low-stock-body')?.addEventListener('click', (event) => {
    const restockBtn = event.target.closest('button[data-restock-id]');
    if (restockBtn) {
      callbacks.onQuickRestock(restockBtn.getAttribute('data-restock-id'), 'IN');
      return;
    }

    const alertBtn = event.target.closest('button[data-alert-id]');
    if (alertBtn && !alertBtn.disabled) {
      const productId = alertBtn.getAttribute('data-alert-id');
      const product = callbacks.getProducts().find((p) => p.id === productId);
      if (product && !sendingAlertIds.has(product.id)) {
        openEmailAlertModal(product);
      }
    }
  });

  document
    .getElementById('confirm-email-alert-btn')
    ?.addEventListener('click', handleConfirmEmailAlert);

  // Re-render all charts with updated colors when theme changes
  window.addEventListener('stockflow:themechange', () => {
    renderTopSellingChart(callbacks.getProducts(), callbacks.getTransactions());
    renderCategoryChart(callbacks.getProducts());
    renderStockMovementChart(callbacks.getTransactions(), currentMovementDays);
  });
}
