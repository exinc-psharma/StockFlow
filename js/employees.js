/**
 * StockFlow — Owner-Only Employee Management Module
 * Lists registered accounts, approves pending users, and revokes employee access
 * via secure PostgreSQL RPCs (`list_user_profiles`, `set_user_role`).
 */

import { supabase } from './supabase.js';
import {
  escapeHtml,
  formatDateTime,
  formatNumber,
  getReadableError,
  refreshIcons,
  setButtonLoading,
  showToast,
} from './utils.js';

let pendingRevokeUser = null;
let callbacks = {
  getProfiles: () => [],
  getCurrentUserId: () => null,
  onProfilesChanged: async () => {},
};

/** Renders role badge markup for a user profile. */
function renderRoleBadge(role) {
  if (role === 'owner') {
    return `<span class="badge badge-owner"><span class="badge-dot"></span>Owner</span>`;
  }
  if (role === 'employee') {
    return `<span class="badge badge-employee"><span class="badge-dot"></span>Employee</span>`;
  }
  return `<span class="badge badge-pending"><span class="badge-dot"></span>Pending</span>`;
}

/** Updates sidebar pending-approval badge and summary metrics. */
function updateSummaryAndBadge(profiles) {
  const pendingCount = profiles.filter((p) => p.role === 'pending').length;
  const employeeCount = profiles.filter((p) => p.role === 'employee').length;
  const ownerCount = profiles.filter((p) => p.role === 'owner').length;

  const pendingEl = document.getElementById('emp-count-pending');
  const employeeEl = document.getElementById('emp-count-employee');
  const ownerEl = document.getElementById('emp-count-owner');
  if (pendingEl) pendingEl.textContent = formatNumber(pendingCount);
  if (employeeEl) employeeEl.textContent = formatNumber(employeeCount);
  if (ownerEl) ownerEl.textContent = formatNumber(ownerCount);

  const badge = document.getElementById('sidebar-pending-users-badge');
  if (badge) {
    badge.textContent = formatNumber(pendingCount);
    badge.classList.toggle('hidden', pendingCount === 0);
  }
}

/** Renders the Employee Management table (owner-only view). */
export function renderEmployeesTable(profiles = callbacks.getProfiles()) {
  updateSummaryAndBadge(profiles);

  const tbody = document.getElementById('employees-table-body');
  if (!tbody) return;

  if (profiles.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="5" class="state-row">
          <i data-lucide="users"></i>
          <p>No user accounts found</p>
          <span>Registered staff accounts will appear here for review.</span>
        </td>
      </tr>
    `;
    refreshIcons(tbody);
    return;
  }

  const currentUserId = callbacks.getCurrentUserId();

  tbody.innerHTML = profiles
    .map((profile) => {
      const isSelf = profile.user_id === currentUserId;
      const isOwner = profile.role === 'owner';
      const isPending = profile.role === 'pending';

      let actionHtml = '<span style="font-size: 12px; color: var(--text-muted);">Protected</span>';
      if (isOwner) {
        actionHtml = `<span style="font-size: 12px; color: var(--text-muted);">${
          isSelf ? 'Current Owner' : 'Owner'
        }</span>`;
      } else if (isPending) {
        actionHtml = `
          <button
            type="button"
            class="btn btn-success btn-sm"
            data-emp-action="approve"
            data-user-id="${escapeHtml(profile.user_id)}"
          >
            <i data-lucide="user-check"></i>
            <span>Approve</span>
          </button>
        `;
      } else {
        actionHtml = `
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            data-emp-action="revoke"
            data-user-id="${escapeHtml(profile.user_id)}"
          >
            <i data-lucide="user-x"></i>
            <span>Revoke Access</span>
          </button>
        `;
      }

      return `
        <tr class="${isPending ? 'row-low-stock' : ''}">
          <td>
            <strong>${escapeHtml(profile.username)}</strong>
            ${
              isSelf
                ? ' <span class="badge badge-neutral" style="margin-left: 6px;">You</span>'
                : ''
            }
          </td>
          <td>${renderRoleBadge(profile.role)}</td>
          <td class="tabular" style="white-space: nowrap;">${formatDateTime(profile.created_at)}</td>
          <td class="tabular" style="white-space: nowrap;">${
            profile.approved_at ? formatDateTime(profile.approved_at) : '—'
          }</td>
          <td class="text-right">${actionHtml}</td>
        </tr>
      `;
    })
    .join('');

  refreshIcons(tbody);
}

/** Approves a pending user as an Employee via the database RPC. */
async function handleApproveUser(profile, button) {
  setButtonLoading(button, true, 'Approving...');
  try {
    const { error } = await supabase.rpc('set_user_role', {
      p_target_user_id: profile.user_id,
      p_new_role: 'employee',
    });

    if (error) throw error;

    showToast(`Approved "${profile.username}" as an Employee.`, 'success');
    await callbacks.onProfilesChanged();
  } catch (error) {
    showToast(getReadableError(error, 'Failed to approve user.'), 'error');
    setButtonLoading(button, false);
  }
}

/** Opens the confirmation dialog before revoking an approved employee. */
function openRevokeModal(profile) {
  pendingRevokeUser = profile;
  const msgEl = document.getElementById('revoke-modal-message');
  if (msgEl) {
    msgEl.innerHTML = `Are you sure you want to revoke access for <strong>${escapeHtml(
      profile.username
    )}</strong>?`;
  }
  document.getElementById('revoke-modal')?.classList.add('open');
}

/** Confirms revoking an employee back to pending status via database RPC. */
async function handleConfirmRevoke() {
  if (!pendingRevokeUser) return;
  const target = pendingRevokeUser;
  const confirmBtn = document.getElementById('confirm-revoke-btn');

  setButtonLoading(confirmBtn, true, 'Revoking...');
  try {
    const { error } = await supabase.rpc('set_user_role', {
      p_target_user_id: target.user_id,
      p_new_role: 'pending',
    });

    if (error) throw error;

    document.getElementById('revoke-modal')?.classList.remove('open');
    pendingRevokeUser = null;
    showToast(`Revoked access for "${target.username}".`, 'success');
    await callbacks.onProfilesChanged();
  } catch (error) {
    showToast(getReadableError(error, 'Failed to revoke access.'), 'error');
  } finally {
    setButtonLoading(confirmBtn, false);
  }
}

/** Initializes listeners for the Owner-only Employee Management section. */
export function initEmployeesModule(options) {
  callbacks = { ...callbacks, ...options };

  document.getElementById('employees-table-body')?.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-emp-action]');
    if (!btn) return;

    const action = btn.getAttribute('data-emp-action');
    const userId = btn.getAttribute('data-user-id');
    const profile = callbacks.getProfiles().find((p) => p.user_id === userId);
    if (!profile) return;

    if (action === 'approve') {
      handleApproveUser(profile, btn);
    } else if (action === 'revoke') {
      openRevokeModal(profile);
    }
  });

  document.getElementById('confirm-revoke-btn')?.addEventListener('click', handleConfirmRevoke);
}
