/**
 * StockFlow — Reports Module
 * Generates Low-Stock and Stock Value reports with CSV export and print support.
 */

import {
  escapeHtml,
  exportToCsv,
  formatCurrency,
  formatDateTime,
  formatNumber,
  getStockStatus,
  refreshIcons,
  showToast,
  toLocalDateKey,
} from './utils.js';

let activeReport = 'low-stock';
let getProductsFn = () => [];

/** Returns low-stock and out-of-stock active products sorted by severity. */
function getLowStockRows(products) {
  return products
    .filter((p) => (Number(p.quantity) || 0) <= (Number(p.min_stock) || 0))
    .sort((a, b) => {
      const diff = (Number(a.quantity) || 0) - (Number(b.quantity) || 0);
      return diff !== 0 ? diff : a.name.localeCompare(b.name);
    });
}

/** Updates the print header metadata based on active report tab. */
function updatePrintHeader() {
  const titleEl = document.getElementById('print-report-title');
  const metaEl = document.getElementById('print-report-meta');
  if (titleEl) {
    titleEl.textContent =
      activeReport === 'low-stock'
        ? 'StockFlow — Low-Stock Report'
        : 'StockFlow — Stock Value Report';
  }
  if (metaEl) {
    metaEl.textContent = `Generated on ${formatDateTime(new Date().toISOString())}`;
  }
}

/** Renders the Low-Stock Report table and summary strip. */
function renderLowStockReport(products) {
  const rows = getLowStockRows(products);
  const outCount = rows.filter((p) => (Number(p.quantity) || 0) <= 0).length;
  const lowOnlyCount = rows.length - outCount;

  document.getElementById('rpt-low-total').textContent = formatNumber(rows.length);
  document.getElementById('rpt-low-out').textContent = formatNumber(outCount);
  document.getElementById('rpt-low-warning').textContent = formatNumber(lowOnlyCount);

  const tbody = document.getElementById('report-low-stock-body');
  if (!tbody) return;

  if (rows.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="state-row">
          <i data-lucide="check-circle-2" style="color: var(--success);"></i>
          <p>No low-stock items</p>
          <span>All active products are currently above their minimum stock threshold.</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = rows
    .map((p) => {
      const status = getStockStatus(p.quantity, p.min_stock);
      return `
        <tr class="${status.key === 'out' ? 'row-out-of-stock' : 'row-low-stock'}">
          <td><span class="sku-code">${escapeHtml(p.sku)}</span></td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${escapeHtml(p.category)}</td>
          <td class="text-right tabular" style="font-weight: 700; color: ${
            status.key === 'out' ? 'var(--danger)' : 'var(--warning)'
          };">
            ${formatNumber(p.quantity)}
          </td>
          <td class="text-right tabular">${formatNumber(p.min_stock)}</td>
          <td>
            <span class="badge ${status.badgeClass}">
              <span class="badge-dot"></span>
              ${status.label}
            </span>
          </td>
        </tr>
      `;
    })
    .join('');
}

/** Renders the Stock Value Report table, summary strip, and grand total footer. */
function renderStockValueReport(products) {
  const sorted = [...products].sort((a, b) => {
    const valA = (Number(a.quantity) || 0) * (Number(a.price) || 0);
    const valB = (Number(b.quantity) || 0) * (Number(b.price) || 0);
    return valB - valA;
  });

  const totalUnits = sorted.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
  const grandTotal = sorted.reduce(
    (sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.price) || 0),
    0
  );

  document.getElementById('rpt-val-products').textContent = formatNumber(sorted.length);
  document.getElementById('rpt-val-units').textContent = formatNumber(totalUnits);
  document.getElementById('rpt-val-total').textContent = formatCurrency(grandTotal);

  const tbody = document.getElementById('report-stock-value-body');
  const tfoot = document.getElementById('report-stock-value-foot');
  if (!tbody || !tfoot) return;

  if (sorted.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="state-row">
          <i data-lucide="package-open"></i>
          <p>No active products</p>
          <span>Add products to generate a stock valuation report.</span>
        </td>
      </tr>
    `;
    tfoot.innerHTML = '';
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = sorted
    .map((p) => {
      const price = Number(p.price) || 0;
      const qty = Number(p.quantity) || 0;
      const totalVal = price * qty;
      return `
        <tr>
          <td><span class="sku-code">${escapeHtml(p.sku)}</span></td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td>${escapeHtml(p.category)}</td>
          <td class="text-right tabular">${formatCurrency(price)}</td>
          <td class="text-right tabular">${formatNumber(qty)}</td>
          <td class="text-right tabular"><strong>${formatCurrency(totalVal)}</strong></td>
        </tr>
      `;
    })
    .join('');

  tfoot.innerHTML = `
    <tr>
      <td colspan="4">Grand Total (${formatNumber(sorted.length)} active products)</td>
      <td class="text-right tabular">${formatNumber(totalUnits)}</td>
      <td class="text-right tabular" style="color: var(--success);">${formatCurrency(grandTotal)}</td>
    </tr>
  `;
}

/** Switches between Low-Stock Report and Stock Value Report tabs. */
function switchReportTab(tabKey) {
  activeReport = tabKey;
  const isLowStock = tabKey === 'low-stock';

  document.querySelectorAll('[data-report-tab]').forEach((btn) => {
    const isActive = btn.getAttribute('data-report-tab') === tabKey;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });

  document.getElementById('report-panel-low-stock')?.classList.toggle('hidden', !isLowStock);
  document.getElementById('report-panel-stock-value')?.classList.toggle('hidden', isLowStock);
  updatePrintHeader();
}

/** Exports the currently active report as a CSV file. */
function handleExportActiveReport() {
  const products = getProductsFn();
  const dateStamp = toLocalDateKey(new Date());

  if (activeReport === 'low-stock') {
    const rows = getLowStockRows(products);
    if (rows.length === 0) {
      showToast('No low-stock items to export.', 'warning');
      return;
    }

    const headers = [
      'SKU',
      'Product Name',
      'Category',
      'Current Quantity',
      'Minimum Stock Threshold',
      'Stock Status',
    ];
    const data = rows.map((p) => {
      const status = getStockStatus(p.quantity, p.min_stock);
      return [p.sku, p.name, p.category, p.quantity, p.min_stock, status.label];
    });

    exportToCsv(`stockflow-low-stock-report-${dateStamp}.csv`, headers, data);
    showToast(`Exported Low-Stock Report (${rows.length} items).`, 'success');
  } else {
    if (products.length === 0) {
      showToast('No active products to export.', 'warning');
      return;
    }

    const sorted = [...products].sort(
      (a, b) =>
        (Number(b.quantity) || 0) * (Number(b.price) || 0) -
        (Number(a.quantity) || 0) * (Number(a.price) || 0)
    );
    const totalUnits = sorted.reduce((sum, p) => sum + (Number(p.quantity) || 0), 0);
    const grandTotal = sorted.reduce(
      (sum, p) => sum + (Number(p.quantity) || 0) * (Number(p.price) || 0),
      0
    );

    const headers = [
      'SKU',
      'Product Name',
      'Category',
      'Unit Cost (INR)',
      'Current Quantity',
      'Total Stock Value (INR)',
    ];
    const data = sorted.map((p) => {
      const price = Number(p.price) || 0;
      const qty = Number(p.quantity) || 0;
      return [p.sku, p.name, p.category, price.toFixed(2), qty, (price * qty).toFixed(2)];
    });
    data.push(['', 'GRAND TOTAL', '', '', totalUnits, grandTotal.toFixed(2)]);

    exportToCsv(`stockflow-stock-value-report-${dateStamp}.csv`, headers, data);
    showToast(`Exported Stock Value Report (${sorted.length} products).`, 'success');
  }
}

/** Re-renders both report panels whenever inventory data updates. */
export function renderReports(products = getProductsFn()) {
  renderLowStockReport(products);
  renderStockValueReport(products);
  updatePrintHeader();
}

/** Initializes listeners for the Reports view. */
export function initReportsModule({ getProducts }) {
  getProductsFn = getProducts;

  document.querySelectorAll('[data-report-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchReportTab(btn.getAttribute('data-report-tab'));
    });
  });

  document.getElementById('report-export-btn')?.addEventListener('click', handleExportActiveReport);

  document.getElementById('report-print-btn')?.addEventListener('click', () => {
    updatePrintHeader();
    window.print();
  });
}
