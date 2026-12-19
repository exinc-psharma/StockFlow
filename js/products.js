/**
 * StockFlow — Product Management Module
 * Handles active product CRUD (soft delete), search, category/status filters, and modals.
 */

import { supabase } from './supabase.js';
import {
  escapeHtml,
  formatCurrency,
  formatNumber,
  getReadableError,
  getStockStatus,
  refreshIcons,
  setButtonLoading,
  showToast,
} from './utils.js';

let pendingDeleteProduct = null;
let currentViewMode = 'active';
let callbacks = {
  getProducts: () => [],
  getArchivedProducts: () => [],
  getUserRole: () => 'employee',
  onDataChanged: async () => {},
  onQuickRestock: () => {},
};

function isOwner() {
  return callbacks.getUserRole() === 'owner';
}

/** Returns sorted unique categories from active products. */
function getUniqueCategories(products) {
  return [...new Set(products.map((p) => p.category).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );
}

/** Populates the category filter dropdown and modal datalist suggestions. */
export function populateCategoryControls(products) {
  const categories = getUniqueCategories(products);

  const filterSelect = document.getElementById('product-category-filter');
  if (filterSelect) {
    const previousValue = filterSelect.value;
    filterSelect.innerHTML =
      '<option value="">All Categories</option>' +
      categories
        .map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`)
        .join('');
    if (categories.includes(previousValue)) {
      filterSelect.value = previousValue;
    }
  }

  const datalist = document.getElementById('category-suggestions');
  if (datalist) {
    datalist.innerHTML = categories
      .map((cat) => `<option value="${escapeHtml(cat)}"></option>`)
      .join('');
  }
}

/** Filters active products using the current search and dropdown controls. */
function getFilteredProducts(products) {
  const search = (document.getElementById('product-search')?.value || '').trim().toLowerCase();
  const category = document.getElementById('product-category-filter')?.value || '';
  const statusFilter = document.getElementById('product-status-filter')?.value || '';

  return products.filter((product) => {
    if (search) {
      const nameMatch = product.name.toLowerCase().includes(search);
      const skuMatch = product.sku.toLowerCase().includes(search);
      if (!nameMatch && !skuMatch) return false;
    }

    if (category && product.category !== category) {
      return false;
    }

    if (statusFilter) {
      const status = getStockStatus(product.quantity, product.min_stock);
      if (status.key !== statusFilter) return false;
    }

    return true;
  });
}

/** Renders a loading row in the products table. */
export function renderProductsLoading() {
  const tbody = document.getElementById('products-table-body');
  if (!tbody) return;
  tbody.innerHTML = `
    <tr>
      <td colspan="8" class="state-row">
        <span class="spinner" style="color: var(--primary); margin-bottom: 8px;"></span>
        <p>Loading products...</p>
      </td>
    </tr>
  `;
}

/** Renders the products table using current view mode (active/archived) and filters. */
export function renderProductsTable(
  activeProducts = callbacks.getProducts(),
  archivedProducts = callbacks.getArchivedProducts()
) {
  const tbody = document.getElementById('products-table-body');
  const countLabel = document.getElementById('product-count-label');
  const activeCountEl = document.getElementById('active-products-count');
  const archivedCountEl = document.getElementById('archived-products-count');
  if (!tbody) return;

  if (activeCountEl) activeCountEl.textContent = formatNumber(activeProducts.length);
  if (archivedCountEl) archivedCountEl.textContent = formatNumber(archivedProducts.length);

  const owner = isOwner();
  if (!owner && currentViewMode === 'archived') {
    currentViewMode = 'active';
  }

  const isArchivedView = owner && currentViewMode === 'archived';
  const sourceList = isArchivedView ? archivedProducts : activeProducts;

  populateCategoryControls(sourceList);
  const filtered = getFilteredProducts(sourceList);

  if (countLabel) {
    const noun = isArchivedView
      ? filtered.length === 1
        ? 'archived product'
        : 'archived products'
      : filtered.length === 1
        ? 'product'
        : 'products';
    countLabel.textContent =
      filtered.length === sourceList.length
        ? `${filtered.length} ${noun}`
        : `${filtered.length} of ${sourceList.length} ${noun}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="state-row">
          <i data-lucide="${isArchivedView ? 'archive' : 'package-open'}"></i>
          <p>${
            sourceList.length === 0
              ? isArchivedView
                ? 'No archived products'
                : 'No products yet'
              : 'No matching products found'
          }</p>
          <span>${
            sourceList.length === 0
              ? isArchivedView
                ? 'Deactivated products will appear here and can be restored anytime.'
                : 'Click "Add Product" to start building your shop catalog.'
              : 'Try adjusting your search query or filters.'
          }</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  tbody.innerHTML = filtered
    .map((product) => {
      const qty = Number(product.quantity) || 0;
      const price = Number(product.price) || 0;
      const value = qty * price;
      const status = getStockStatus(qty, product.min_stock);
      const rowClass = isArchivedView
        ? ''
        : status.key === 'out'
          ? 'row-out-of-stock'
          : status.key === 'low'
            ? 'row-low-stock'
            : '';

      const statusBadge = isArchivedView
        ? `<span class="badge badge-neutral"><span class="badge-dot"></span>Archived</span>`
        : `<span class="badge ${status.badgeClass}"><span class="badge-dot"></span>${status.label}</span>`;

      const actionButtons = isArchivedView
        ? `
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-action="restore"
            data-id="${escapeHtml(product.id)}"
            title="Restore ${escapeHtml(product.name)}"
          >
            <i data-lucide="rotate-ccw"></i>
            <span>Restore</span>
          </button>
        `
        : owner
          ? `
          <button
            type="button"
            class="btn-icon"
            data-action="stock"
            data-id="${escapeHtml(product.id)}"
            title="Adjust stock"
            aria-label="Adjust stock for ${escapeHtml(product.name)}"
          >
            <i data-lucide="arrow-left-right"></i>
          </button>
          <button
            type="button"
            class="btn-icon"
            data-action="edit"
            data-id="${escapeHtml(product.id)}"
            title="Edit product"
            aria-label="Edit ${escapeHtml(product.name)}"
          >
            <i data-lucide="pencil"></i>
          </button>
          <button
            type="button"
            class="btn-icon danger"
            data-action="delete"
            data-id="${escapeHtml(product.id)}"
            title="Deactivate product"
            aria-label="Deactivate ${escapeHtml(product.name)}"
          >
            <i data-lucide="trash-2"></i>
          </button>
        `
          : `
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-action="stock"
            data-id="${escapeHtml(product.id)}"
            title="Record stock movement for ${escapeHtml(product.name)}"
          >
            <i data-lucide="arrow-left-right"></i>
            <span>Stock</span>
          </button>
        `;

      return `
        <tr class="${rowClass}">
          <td><span class="sku-code">${escapeHtml(product.sku)}</span></td>
          <td>
            <div class="product-cell-name">${escapeHtml(product.name)}</div>
            ${
              product.description
                ? `<div class="product-cell-desc" title="${escapeHtml(product.description)}">${escapeHtml(
                    product.description
                  )}</div>`
                : ''
            }
          </td>
          <td><span class="badge badge-category">${escapeHtml(product.category)}</span></td>
          <td class="text-right tabular">${formatCurrency(price)}</td>
          <td class="text-right tabular">
            <strong>${formatNumber(qty)}</strong>
            <div style="font-size: 11px; color: var(--text-muted);">min ${formatNumber(
              product.min_stock
            )}</div>
          </td>
          <td class="text-right tabular">${formatCurrency(value)}</td>
          <td>${statusBadge}</td>
          <td class="text-right">
            <div class="actions-cell">${actionButtons}</div>
          </td>
        </tr>
      `;
    })
    .join('');

  refreshIcons(tbody);
}

/** Switches between Active Products and Archived Products views (owner-only). */
function switchProductViewMode(mode) {
  if (!isOwner() && mode === 'archived') return;
  currentViewMode = mode === 'archived' ? 'archived' : 'active';
  document.querySelectorAll('[data-product-view]').forEach((btn) => {
    const isActive = btn.getAttribute('data-product-view') === currentViewMode;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
  });
  renderProductsTable();
}

/** Finds an archived product matching the given SKU (case-insensitive). */
function findArchivedBySku(sku) {
  const normalized = String(sku || '').trim().toUpperCase();
  if (!normalized) return null;
  return (
    callbacks
      .getArchivedProducts()
      .find((p) => String(p.sku || '').trim().toUpperCase() === normalized) || null
  );
}

function showProductModalError(message) {
  const el = document.getElementById('product-form-alert');
  if (!el) return;
  el.textContent = message;
  el.classList.remove('hidden');
}

function clearProductModalError() {
  const el = document.getElementById('product-form-alert');
  if (!el) return;
  el.textContent = '';
  el.classList.add('hidden');
}

function openModal(id) {
  document.getElementById(id)?.classList.add('open');
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove('open');
}

/** Opens the Add / Edit product modal (owner-only). Pass a product object to edit. */
export function openProductModal(product = null) {
  if (!isOwner()) {
    showToast('Only the store owner can add or edit products.', 'warning');
    return;
  }
  const form = document.getElementById('product-form');
  const title = document.getElementById('product-modal-title');
  const submitBtn = document.getElementById('product-submit-btn');
  const initialQtyGroup = document.getElementById('product-initial-qty-group');
  const currentQtyGroup = document.getElementById('product-current-qty-group');

  form?.reset();
  clearProductModalError();

  if (product) {
    title.textContent = 'Edit Product';
    submitBtn.textContent = 'Save Changes';

    document.getElementById('product-id-input').value = product.id;
    document.getElementById('product-name-input').value = product.name;
    document.getElementById('product-sku-input').value = product.sku;
    document.getElementById('product-category-input').value = product.category;
    document.getElementById('product-price-input').value = Number(product.price).toFixed(2);
    document.getElementById('product-min-stock-input').value = product.min_stock;
    document.getElementById('product-description-input').value = product.description || '';
    document.getElementById('product-current-qty-display').value = `${formatNumber(
      product.quantity
    )} units`;

    initialQtyGroup?.classList.add('hidden');
    currentQtyGroup?.classList.remove('hidden');
  } else {
    title.textContent = 'Add Product';
    submitBtn.textContent = 'Add Product';

    document.getElementById('product-id-input').value = '';
    document.getElementById('product-initial-qty-input').value = '0';

    initialQtyGroup?.classList.remove('hidden');
    currentQtyGroup?.classList.add('hidden');
  }

  openModal('product-modal');
  document.getElementById('product-name-input')?.focus();
}

/** Opens the soft-delete confirmation modal. */
function openDeleteModal(product) {
  pendingDeleteProduct = product;
  const msg = document.getElementById('delete-modal-message');
  if (msg) {
    msg.innerHTML = `Are you sure you want to deactivate <strong>${escapeHtml(
      product.name
    )}</strong> (<span class="sku-code">${escapeHtml(product.sku)}</span>)?`;
  }
  openModal('delete-modal');
}

/** Validates and submits the Add/Edit product form (owner-only). */
async function handleProductFormSubmit(event) {
  event.preventDefault();
  if (!isOwner()) {
    showProductModalError('Only the store owner can manage products.');
    return;
  }
  clearProductModalError();

  const id = document.getElementById('product-id-input').value.trim();
  const name = document.getElementById('product-name-input').value.trim();
  const sku = document.getElementById('product-sku-input').value.trim().toUpperCase();
  const category = document.getElementById('product-category-input').value.trim();
  const priceRaw = document.getElementById('product-price-input').value;
  const minStockRaw = document.getElementById('product-min-stock-input').value;
  const description = document.getElementById('product-description-input').value.trim();
  const initialQtyRaw = document.getElementById('product-initial-qty-input').value;
  const submitBtn = document.getElementById('product-submit-btn');

  // Client-side validation
  if (name.length < 2) {
    showProductModalError('Product name must be at least 2 characters.');
    return;
  }
  if (sku.length < 2) {
    showProductModalError('SKU must be at least 2 characters.');
    return;
  }
  if (category.length < 2) {
    showProductModalError('Category is required.');
    return;
  }

  const price = Number(priceRaw);
  if (priceRaw === '' || !Number.isFinite(price) || price < 0) {
    showProductModalError('Unit cost must be a non-negative number.');
    return;
  }

  const minStock = Number(minStockRaw);
  if (minStockRaw === '' || !Number.isInteger(minStock) || minStock < 0) {
    showProductModalError('Minimum stock threshold must be a non-negative whole number.');
    return;
  }

  const initialQty = Number(initialQtyRaw || 0);
  if (!id && (!Number.isInteger(initialQty) || initialQty < 0)) {
    showProductModalError('Initial stock quantity must be a non-negative whole number.');
    return;
  }

  // Provide a helpful message if the SKU belongs to an archived product
  const archivedMatch = findArchivedBySku(sku);
  if (archivedMatch && archivedMatch.id !== id) {
    showProductModalError(
      `SKU "${sku}" belongs to the archived product "${archivedMatch.name}". Switch to the Archived Products tab and restore it instead.`
    );
    return;
  }

  setButtonLoading(submitBtn, true, id ? 'Saving...' : 'Adding...');
  try {
    if (id) {
      // Edit product metadata ONLY (quantity is intentionally omitted and blocked by DB grants)
      const { error } = await supabase
        .from('products')
        .update({
          name,
          sku,
          category,
          description: description || null,
          price: Number(price.toFixed(2)),
          min_stock: minStock,
        })
        .eq('id', id);

      if (error) throw error;
      showToast(`Updated "${name}".`, 'success');
    } else {
      // Create product atomically with initial stock logged via record_stock_transaction
      const { error } = await supabase.rpc('create_product_with_initial_stock', {
        p_name: name,
        p_sku: sku,
        p_category: category,
        p_description: description || null,
        p_price: Number(price.toFixed(2)),
        p_min_stock: minStock,
        p_initial_quantity: initialQty,
        p_notes: 'Initial stock on product creation',
      });

      if (error) throw error;
      showToast(
        initialQty > 0
          ? `Added "${name}" with ${formatNumber(initialQty)} opening units.`
          : `Added "${name}" to catalog.`,
        'success'
      );
    }

    closeModal('product-modal');
    await callbacks.onDataChanged();
  } catch (error) {
    const errMsg = error?.message || '';
    const isDuplicateSku =
      error?.code === '23505' || /already exists|duplicate key/i.test(errMsg);
    if (isDuplicateSku) {
      const archived = findArchivedBySku(sku);
      if (archived && archived.id !== id) {
        showProductModalError(
          `SKU "${sku}" belongs to the archived product "${archived.name}". Switch to the Archived Products tab and restore it instead.`
        );
      } else {
        showProductModalError(
          `A product with SKU "${sku}" already exists. If it was previously deactivated, check the Archived Products tab to restore it.`
        );
      }
    } else {
      showProductModalError(getReadableError(error, 'Failed to save product.'));
    }
  } finally {
    setButtonLoading(submitBtn, false);
  }
}

/** Restores an archived product (sets is_active = true) preserving stock & history. */
async function handleRestoreProduct(product, button) {
  if (!isOwner()) {
    showToast('Only the store owner can restore archived products.', 'warning');
    return;
  }
  setButtonLoading(button, true, 'Restoring...');
  try {
    const { error } = await supabase
      .from('products')
      .update({ is_active: true })
      .eq('id', product.id);

    if (error) throw error;

    showToast(
      `Restored "${product.name}" (${formatNumber(product.quantity)} units) to active inventory.`,
      'success'
    );
    await callbacks.onDataChanged();
  } catch (error) {
    showToast(getReadableError(error, 'Failed to restore product.'), 'error');
    setButtonLoading(button, false);
  }
}

/** Performs soft deletion (is_active = false) to preserve historical transactions. */
async function handleConfirmDelete() {
  if (!pendingDeleteProduct) return;
  if (!isOwner()) {
    showToast('Only the store owner can deactivate products.', 'warning');
    return;
  }

  const confirmBtn = document.getElementById('confirm-delete-btn');
  setButtonLoading(confirmBtn, true, 'Deactivating...');

  try {
    const { error } = await supabase
      .from('products')
      .update({ is_active: false })
      .eq('id', pendingDeleteProduct.id);

    if (error) throw error;

    showToast(`Deactivated "${pendingDeleteProduct.name}".`, 'success');
    pendingDeleteProduct = null;
    closeModal('delete-modal');
    await callbacks.onDataChanged();
  } catch (error) {
    showToast(getReadableError(error, 'Failed to deactivate product.'), 'error');
  } finally {
    setButtonLoading(confirmBtn, false);
  }
}

/** Initializes event listeners for the Products section and modals. */
export function initProductsModule(options) {
  callbacks = { ...callbacks, ...options };

  document.getElementById('add-product-btn')?.addEventListener('click', () => {
    openProductModal(null);
  });

  document.getElementById('product-form')?.addEventListener('submit', handleProductFormSubmit);
  document.getElementById('confirm-delete-btn')?.addEventListener('click', handleConfirmDelete);

  // Live filtering
  document.getElementById('product-search')?.addEventListener('input', () => {
    renderProductsTable();
  });
  document.getElementById('product-category-filter')?.addEventListener('change', () => {
    renderProductsTable();
  });
  document.getElementById('product-status-filter')?.addEventListener('change', () => {
    renderProductsTable();
  });
  document.getElementById('product-clear-filters')?.addEventListener('click', () => {
    document.getElementById('product-search').value = '';
    document.getElementById('product-category-filter').value = '';
    document.getElementById('product-status-filter').value = '';
    renderProductsTable();
  });

  // Active / Archived product view toggle
  document.querySelectorAll('[data-product-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchProductViewMode(btn.getAttribute('data-product-view'));
    });
  });

  // Delegated row actions
  document.getElementById('products-table-body')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-action]');
    if (!btn) return;

    const action = btn.getAttribute('data-action');
    const id = btn.getAttribute('data-id');

    if (action === 'restore') {
      const archivedProduct = callbacks.getArchivedProducts().find((p) => p.id === id);
      if (archivedProduct) {
        handleRestoreProduct(archivedProduct, btn);
      }
      return;
    }

    const product = callbacks.getProducts().find((p) => p.id === id);
    if (!product) return;

    if (action === 'edit') {
      openProductModal(product);
    } else if (action === 'delete') {
      openDeleteModal(product);
    } else if (action === 'stock') {
      callbacks.onQuickRestock(product.id, product.quantity <= product.min_stock ? 'IN' : 'OUT');
    }
  });

  // Modal close buttons & backdrop clicks
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      closeModal(btn.getAttribute('data-close-modal'));
    });
  });

  document.querySelectorAll('.modal-overlay').forEach((overlay) => {
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) {
        overlay.classList.remove('open');
      }
    });
  });

  // Close open modal on Escape key
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.modal-overlay.open').forEach((m) => m.classList.remove('open'));
    }
  });
}
