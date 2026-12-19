/**
 * StockFlow — Stock Management & Transaction History Module
 * Executes atomic stock movements via Supabase RPC and displays filterable history.
 */

import { supabase } from './supabase.js';
import {
  escapeHtml,
  exportToCsv,
  formatCurrency,
  formatDateTime,
  formatNumber,
  getReadableError,
  getStockStatus,
  refreshIcons,
  setButtonLoading,
  showToast,
  toLocalDateKey,
} from './utils.js';

const STOCK_REASONS = {
  IN: ['Restock', 'Return', 'Adjustment', 'Other'],
  OUT: ['Sale', 'Damaged', 'Adjustment', 'Other'],
};

let callbacks = {
  getProducts: () => [],
  getTransactions: () => [],
  onDataChanged: async () => {},
};

/** Returns the currently selected transaction type ('IN' or 'OUT'). */
function getSelectedType() {
  return document.querySelector('input[name="stock-type"]:checked')?.value || 'IN';
}

/** Updates the Reason dropdown options based on Stock In vs Stock Out. */
function syncReasonOptions() {
  const type = getSelectedType();
  const select = document.getElementById('stock-reason-select');
  if (!select) return;

  const reasons = STOCK_REASONS[type] || STOCK_REASONS.IN;
  const previous = select.value;

  select.innerHTML = reasons
    .map((reason) => `<option value="${escapeHtml(reason)}">${escapeHtml(reason)}</option>`)
    .join('');

  if (reasons.includes(previous)) {
    select.value = previous;
  }
}

/** Populates product dropdowns in both Stock Management and Transaction History. */
export function populateProductSelectors(products, transactions = []) {
  // Stock Management selector (active products only)
  const stockSelect = document.getElementById('stock-product-select');
  if (stockSelect) {
    const previous = stockSelect.value;
    stockSelect.innerHTML =
      '<option value="">Select a product...</option>' +
      products
        .map(
          (p) =>
            `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(
              p.sku
            )}) — Qty: ${formatNumber(p.quantity)}</option>`
        )
        .join('');
    if (products.some((p) => p.id === previous)) {
      stockSelect.value = previous;
    }
  }

  // Transaction History filter (include inactive products that appear in history)
  const txSelect = document.getElementById('tx-product-filter');
  if (txSelect) {
    const previous = txSelect.value;
    const productMap = new Map();

    products.forEach((p) => {
      productMap.set(p.id, `${p.name} (${p.sku})`);
    });
    transactions.forEach((tx) => {
      if (!productMap.has(tx.product_id)) {
        productMap.set(tx.product_id, `${tx.product_name} (Inactive)`);
      }
    });

    const entries = [...productMap.entries()].sort((a, b) => a[1].localeCompare(b[1]));
    txSelect.innerHTML =
      '<option value="">All Products</option>' +
      entries
        .map(([id, label]) => `<option value="${escapeHtml(id)}">${escapeHtml(label)}</option>`)
        .join('');
    if (productMap.has(previous)) {
      txSelect.value = previous;
    }
  }

  updateStockPreview();
}

/** Updates the live "Stock Impact Preview" panel on the Stock Management view. */
export function updateStockPreview() {
  const productId = document.getElementById('stock-product-select')?.value || '';
  const type = getSelectedType();
  const qtyRaw = document.getElementById('stock-quantity-input')?.value || '';
  const qty = Number(qtyRaw);

  const emptyState = document.getElementById('stock-preview-empty');
  const content = document.getElementById('stock-preview-content');
  const warning = document.getElementById('preview-warning');
  const warningText = document.getElementById('preview-warning-text');

  const product = callbacks.getProducts().find((p) => p.id === productId);
  if (!product) {
    emptyState?.classList.remove('hidden');
    content?.classList.add('hidden');
    return;
  }

  emptyState?.classList.add('hidden');
  content?.classList.remove('hidden');

  const currentQty = Number(product.quantity) || 0;
  const validQty = qtyRaw !== '' && Number.isInteger(qty) && qty > 0 ? qty : 0;
  const delta = type === 'IN' ? validQty : -validQty;
  const afterQty = currentQty + delta;

  document.getElementById('preview-product-name').textContent = product.name;
  document.getElementById('preview-product-sku').textContent = product.sku;
  document.getElementById('preview-unit-price').textContent = formatCurrency(product.price);
  document.getElementById('preview-current-qty').textContent = `${formatNumber(currentQty)} units`;
  document.getElementById('preview-min-stock').textContent = `${formatNumber(
    product.min_stock
  )} units`;

  const deltaEl = document.getElementById('preview-delta');
  deltaEl.textContent = validQty > 0 ? `${type === 'IN' ? '+' : '-'}${formatNumber(validQty)}` : '0';
  deltaEl.style.color =
    validQty === 0 ? 'var(--text-muted)' : type === 'IN' ? 'var(--success)' : 'var(--danger)';

  const afterEl = document.getElementById('preview-after-qty');
  afterEl.textContent = `${formatNumber(Math.max(0, afterQty))} units`;
  afterEl.className = 'value tabular';
  if (afterQty < 0) {
    afterEl.textContent = `${formatNumber(afterQty)} units`;
    afterEl.classList.add('negative');
  } else if (validQty > 0) {
    afterEl.classList.add(type === 'IN' ? 'positive' : 'negative');
  }

  const badgeEl = document.getElementById('preview-status-badge');
  const status = getStockStatus(Math.max(0, afterQty), product.min_stock);
  badgeEl.innerHTML = `<span class="badge ${status.badgeClass}"><span class="badge-dot"></span>${status.label}</span>`;

  if (qtyRaw !== '' && (!Number.isInteger(qty) || qty <= 0)) {
    warning?.classList.remove('hidden');
    warningText.textContent = 'Quantity must be a positive whole number.';
  } else if (type === 'OUT' && validQty > currentQty) {
    warning?.classList.remove('hidden');
    warningText.textContent = `Insufficient stock! Only ${formatNumber(
      currentQty
    )} units available.`;
  } else {
    warning?.classList.add('hidden');
  }
}

function showStockAlert(message, type = 'danger') {
  const el = document.getElementById('stock-form-alert');
  if (!el) return;
  el.className = `alert alert-${type}`;
  el.innerHTML = `<i data-lucide="${
    type === 'success' ? 'check-circle-2' : 'alert-circle'
  }"></i><span>${escapeHtml(message)}</span>`;
  el.classList.remove('hidden');
  refreshIcons(el);
}

function clearStockAlert() {
  const el = document.getElementById('stock-form-alert');
  if (!el) return;
  el.classList.add('hidden');
  el.innerHTML = '';
}

/** Pre-selects a product and type when navigating via quick Restock / Adjust button. */
export function prefillStockForm(productId, preferredType = 'IN') {
  const select = document.getElementById('stock-product-select');
  const radio = document.querySelector(`input[name="stock-type"][value="${preferredType}"]`);
  const qtyInput = document.getElementById('stock-quantity-input');

  clearStockAlert();
  if (select && productId) select.value = productId;
  if (radio) radio.checked = true;
  syncReasonOptions();
  updateStockPreview();
  if (qtyInput) qtyInput.focus();
}

/**
 * Invokes the deployed Supabase Edge Function `low-stock-alert` for a product.
 * The Edge Function independently verifies auth and current stock status before
 * submitting the email via Resend.
 */
export async function sendLowStockAlert(productId) {
  const { data, error } = await supabase.functions.invoke('low-stock-alert', {
    body: { product_id: productId },
  });

  if (error) {
    let message = error.message || 'Email notification request failed.';
    if (error.context && typeof error.context.json === 'function') {
      try {
        const body = await error.context.json();
        if (body?.error || body?.message) {
          message = body.error || body.message;
        }
      } catch {
        // Keep original error message if response body is not JSON
      }
    }
    throw new Error(message);
  }

  if (data?.error) {
    throw new Error(data.error);
  }
  if (data?.success === false) {
    throw new Error(data.message || 'Email notification was rejected by the server.');
  }

  return data;
}

/**
 * Checks whether a committed Stock Out transaction crossed a product from above
 * its minimum stock threshold to at or below it, using authoritative DB state.
 * Note: This is frontend duplicate avoidance; true race-free idempotency
 * requires server-side enforcement in PostgreSQL / the Edge Function.
 */
async function maybeSendThresholdAlert(productId, committedTx, fallbackQty) {
  try {
    if (!committedTx || committedTx.type !== 'OUT') return;

    const committedQty = Number(committedTx.quantity ?? fallbackQty);
    if (!Number.isFinite(committedQty) || committedQty <= 0) return;

    // Fetch authoritative post-commit product row from PostgreSQL
    const { data: updatedProduct, error: fetchError } = await supabase
      .from('products')
      .select('id, name, quantity, min_stock, is_active')
      .eq('id', productId)
      .maybeSingle();

    if (fetchError || !updatedProduct || !updatedProduct.is_active) {
      showToast(
        'Stock was updated, but could not verify the low-stock email threshold.',
        'warning',
        5500
      );
      return;
    }

    const newQty = Number(updatedProduct.quantity);
    const minStock = Number(updatedProduct.min_stock);
    const previousQty = newQty + committedQty;

    // Only notify on the exact crossing: previously above threshold -> now at/below
    const crossedThreshold = previousQty > minStock && newQty <= minStock;
    if (!crossedThreshold) return;

    await sendLowStockAlert(updatedProduct.id);
    showToast(
      `Low-stock email notification for "${updatedProduct.name}" was submitted successfully.`,
      'success',
      4500
    );
  } catch (alertError) {
    showToast(
      `Stock was updated, but the low-stock email notification failed: ${getReadableError(
        alertError,
        'Unable to reach email service.'
      )}`,
      'warning',
      6500
    );
  }
}

/** Submits a stock movement to the atomic PostgreSQL RPC function. */
async function handleStockFormSubmit(event) {
  event.preventDefault();
  clearStockAlert();

  const productId = document.getElementById('stock-product-select').value;
  const type = getSelectedType();
  const qtyRaw = document.getElementById('stock-quantity-input').value;
  const reason = document.getElementById('stock-reason-select').value;
  const notes = document.getElementById('stock-notes-input').value.trim();
  const submitBtn = document.getElementById('stock-submit-btn');

  const product = callbacks.getProducts().find((p) => p.id === productId);
  if (!product) {
    showStockAlert('Please select a valid product.', 'danger');
    return;
  }

  const quantity = Number(qtyRaw);
  if (qtyRaw === '' || !Number.isInteger(quantity) || quantity <= 0) {
    showStockAlert('Quantity must be a positive whole number.', 'danger');
    return;
  }

  if (type === 'OUT' && quantity > product.quantity) {
    showStockAlert(
      `Insufficient stock for "${product.name}". Available: ${formatNumber(
        product.quantity
      )}, requested: ${formatNumber(quantity)}.`,
      'danger'
    );
    return;
  }

  setButtonLoading(submitBtn, true, 'Recording...');
  let committedTx = null;

  try {
    const { data, error } = await supabase.rpc('record_stock_transaction', {
      p_product_id: productId,
      p_type: type,
      p_quantity: quantity,
      p_reason: reason,
      p_notes: notes || null,
    });

    if (error) throw error;
    committedTx = data || { type, quantity };

    const actionWord = type === 'IN' ? 'Stock In' : 'Stock Out';
    showToast(`${actionWord} of ${formatNumber(quantity)} units recorded for "${product.name}".`, 'success');
    showStockAlert(
      `${actionWord} recorded successfully. Inventory and analytics have been updated.`,
      'success'
    );

    document.getElementById('stock-quantity-input').value = '';
    document.getElementById('stock-notes-input').value = '';
    await callbacks.onDataChanged();

    // Fire low-stock email check without blocking the committed stock transaction or form reset
    if (committedTx.type === 'OUT') {
      void maybeSendThresholdAlert(productId, committedTx, quantity);
    }
  } catch (error) {
    showStockAlert(getReadableError(error, 'Failed to record stock transaction.'), 'danger');
  } finally {
    setButtonLoading(submitBtn, false);
  }
}

/** Filters transactions according to the Transaction History toolbar. */
function getFilteredTransactions(transactions) {
  const productId = document.getElementById('tx-product-filter')?.value || '';
  const type = document.getElementById('tx-type-filter')?.value || '';
  const reason = document.getElementById('tx-reason-filter')?.value || '';
  const dateFrom = document.getElementById('tx-date-from')?.value || '';
  const dateTo = document.getElementById('tx-date-to')?.value || '';

  return transactions.filter((tx) => {
    if (productId && tx.product_id !== productId) return false;
    if (type && tx.type !== type) return false;
    if (reason && tx.reason !== reason) return false;

    if (dateFrom || dateTo) {
      const txDay = toLocalDateKey(tx.created_at);
      if (dateFrom && txDay < dateFrom) return false;
      if (dateTo && txDay > dateTo) return false;
    }

    return true;
  });
}

/** Renders the Transaction History table (newest first). */
export function renderTransactionsTable(transactions = callbacks.getTransactions()) {
  const tbody = document.getElementById('transactions-table-body');
  const countLabel = document.getElementById('tx-count-label');
  if (!tbody) return;

  const filtered = getFilteredTransactions(transactions);

  if (countLabel) {
    const noun = filtered.length === 1 ? 'transaction' : 'transactions';
    countLabel.textContent =
      filtered.length === transactions.length
        ? `${filtered.length} ${noun}`
        : `${filtered.length} of ${transactions.length} ${noun}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="7" class="state-row">
          <i data-lucide="history"></i>
          <p>${transactions.length === 0 ? 'No transactions recorded yet' : 'No matching transactions'}</p>
          <span>${
            transactions.length === 0
              ? 'Record a Stock In or Stock Out entry to populate the ledger.'
              : 'Try broadening your filters or date range.'
          }</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = filtered
    .map((tx) => {
      const isIn = tx.type === 'IN';
      const performedBy = tx.performed_by_username
        ? escapeHtml(tx.performed_by_username)
        : tx.user_id
          ? '<span style="color: var(--text-muted);">Staff</span>'
          : '<span class="badge badge-neutral">System Seed</span>';

      return `
        <tr>
          <td class="tabular" style="white-space: nowrap;">${formatDateTime(tx.created_at)}</td>
          <td><strong>${escapeHtml(tx.product_name)}</strong></td>
          <td>
            <span class="badge ${isIn ? 'badge-in' : 'badge-out'}">
              <span class="badge-dot"></span>
              ${isIn ? 'Stock In' : 'Stock Out'}
            </span>
          </td>
          <td class="text-right tabular" style="font-weight: 600; color: ${
            isIn ? 'var(--success)' : 'var(--danger)'
          };">
            ${isIn ? '+' : '-'}${formatNumber(tx.quantity)}
          </td>
          <td>${escapeHtml(tx.reason)}</td>
          <td>${performedBy}</td>
          <td class="notes-cell">${tx.notes ? escapeHtml(tx.notes) : '—'}</td>
        </tr>
      `;
    })
    .join('');
}

/** Exports the currently filtered transaction history as CSV. */
function handleExportTransactionsCsv() {
  const filtered = getFilteredTransactions(callbacks.getTransactions());
  if (filtered.length === 0) {
    showToast('No transactions to export for the current filters.', 'warning');
    return;
  }

  const headers = ['Date & Time', 'Product', 'Type', 'Quantity', 'Unit Cost (INR)', 'Reason', 'Performed By', 'Notes'];
  const rows = filtered.map((tx) => [
    formatDateTime(tx.created_at),
    tx.product_name,
    tx.type === 'IN' ? 'Stock In' : 'Stock Out',
    tx.quantity,
    Number(tx.unit_price).toFixed(2),
    tx.reason,
    tx.performed_by_username || (tx.user_id ? 'Staff' : 'System Seed'),
    tx.notes || '',
  ]);

  exportToCsv(`stockflow-transactions-${toLocalDateKey(new Date())}.csv`, headers, rows);
  showToast(`Exported ${filtered.length} transactions to CSV.`, 'success');
}

/** Initializes listeners for Stock Management and Transaction History views. */
export function initTransactionsModule(options) {
  callbacks = { ...callbacks, ...options };

  syncReasonOptions();

  document.querySelectorAll('input[name="stock-type"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      syncReasonOptions();
      updateStockPreview();
    });
  });

  document.getElementById('stock-product-select')?.addEventListener('change', () => {
    clearStockAlert();
    updateStockPreview();
  });

  document.getElementById('stock-quantity-input')?.addEventListener('input', updateStockPreview);

  document.getElementById('stock-reset-btn')?.addEventListener('click', () => {
    document.getElementById('stock-form')?.reset();
    clearStockAlert();
    syncReasonOptions();
    updateStockPreview();
  });

  document.getElementById('stock-form')?.addEventListener('submit', handleStockFormSubmit);

  // Transaction History filter controls
  ['tx-product-filter', 'tx-type-filter', 'tx-reason-filter', 'tx-date-from', 'tx-date-to'].forEach(
    (id) => {
      document.getElementById(id)?.addEventListener('change', () => {
        renderTransactionsTable();
      });
    }
  );

  document.getElementById('tx-clear-filters')?.addEventListener('click', () => {
    document.getElementById('tx-product-filter').value = '';
    document.getElementById('tx-type-filter').value = '';
    document.getElementById('tx-reason-filter').value = '';
    document.getElementById('tx-date-from').value = '';
    document.getElementById('tx-date-to').value = '';
    renderTransactionsTable();
  });

  document.getElementById('tx-export-csv-btn')?.addEventListener('click', handleExportTransactionsCsv);
}
