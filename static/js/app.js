(function () {
  'use strict';

  const PAGE = document.body.getAttribute('data-page') || 'dashboard';
  const ALLOWED_DOC_EXTS = new Set(['.pdf', '.doc', '.docx', '.txt', '.jpg', '.jpeg', '.png', '.webp']);

  const state = {
    user: null,
    demoMode: true,
    personas: [],
    meta: { categories: [], stations: [], officers: [] },
    analytics: null,
    reports: [],
    scope: 'all',
    currentDossier: null,
    activeDossierTab: 'overview',
    workbenchReportId: null,
    crudTables: [],
    activeCrudTable: new URLSearchParams(window.location.search).get('table') || 'crime_reports',
    crudTablePayload: null,
    crudEditingId: null,
    charts: { category: null, status: null, station: null },
    notifications: [],
    unreadCount: 0,
    documents: [],
    accessibleReports: [],
    maxUploadMb: 16,
    activeDocTab: 'upload',
    docWidgetOpen: false,
    docWidgetCompact: false,
    selectedAnalysisDocId: null,
    selectedVerifyDocId: null,
    activeUploadXhr: null,
  };

  function esc(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(message, type = 'info') {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const colors = {
      info: 'bg-graphite text-ink border-hairline',
      success: 'bg-emerald-container text-success-fg border-emerald-accent/40',
      error: 'bg-crimson-tint text-danger-fg border-crimson/50',
      warn: 'bg-amber-container text-warning-fg border-amber-accent/40',
    };
    const el = document.createElement('div');
    el.className = `sentinel-toast px-4 py-2.5 rounded-lg border shadow-xl font-body text-xs ${colors[type] || colors.info}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => el.remove(), 240);
    }, 3400);
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, options);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
    if (res.status === 401 && PAGE !== 'login') {
      const expired = data && data.code === 'SESSION_EXPIRED';
      window.location.href = expired ? '/login?expired=1' : '/login';
      throw new Error((data && data.error) || 'Authentication required');
    }
    if (!res.ok) {
      const msg = (data && data.error) ? data.error : `Request failed (${res.status})`;
      throw new Error(msg);
    }
    if (data && data.sql_stream && PAGE === 'sql-console') {
      renderSqlStream(data.sql_stream);
    }
    return data;
  }

  function severityBadgeClass(sev) {
    if (sev === 'Critical') return 'bg-light-error-container text-light-on-error-container border border-crimson/30';
    if (sev === 'High') return 'bg-amber-container text-on-amber-container border border-amber-accent/30';
    if (sev === 'Medium') return 'bg-graphite-elevated text-ink border border-hairline';
    return 'bg-surface-card text-ink-muted border border-hairline';
  }

  function statusBadgeClass(st) {
    if (st === 'Resolved' || st === 'Closed') return 'bg-emerald-container text-on-emerald-container border border-emerald-accent/30';
    if (st === 'Pending') return 'bg-amber-container text-on-amber-container border border-amber-accent/30';
    if (st === 'Charge Sheet Filed') return 'bg-crimson-tint text-danger-fg border border-crimson/30';
    return 'bg-teal-container text-on-teal-container border border-teal-accent/30';
  }

  function verificationBadgeClass(v) {
    if (v === 'Verified') return 'bg-emerald-container text-on-emerald-container border border-emerald-accent/30';
    if (v === 'Modified' || v === 'Missing') return 'bg-crimson-tint text-danger-fg border border-crimson/40';
    return 'bg-amber-container text-on-amber-container border border-amber-accent/30';
  }

  // ========================================================================
  // Shared Session, Header Switcher, Notifications & Global Modals
  // ========================================================================
  function applyActiveUserUI() {
    const u = state.user;
    if (!u) return;

    const roleSelect = document.getElementById('role-select');
    if (roleSelect && state.personas.length > 0) {
      roleSelect.innerHTML = state.personas.map((p) => {
        const tag = p.role.toUpperCase();
        const extra = p.badge_number ? ` [${p.badge_number}]` : '';
        return `<option value="${p.user_id}" ${p.user_id === u.user_id ? 'selected' : ''}>${esc(tag)}: ${esc(p.full_name)}${esc(extra)}</option>`;
      }).join('');
    }

    const navPill = document.getElementById('nav-role-pill');
    if (navPill) navPill.textContent = u.role.toUpperCase();

    const gLabel = document.getElementById('global-persona-label');
    const gEmail = document.getElementById('global-persona-email');
    if (gLabel) {
      const sub = u.badge_number
        ? `${u.badge_number} · ${u.station_name || ''}`
        : (u.role === 'admin' ? 'Command HQ' : 'Citizen Portal');
      gLabel.textContent = `${u.full_name} (${u.role.toUpperCase()}) · ${sub}`;
    }
    if (gEmail) gEmail.textContent = u.email;

    const officerRow = document.getElementById('new-fir-officer-row');
    if (officerRow) officerRow.classList.toggle('hidden', u.role === 'citizen');

    const wbNotice = document.getElementById('wb-role-notice');
    if (wbNotice) wbNotice.classList.toggle('hidden', u.role !== 'citizen');

    // Sync nav link & sidebar group visibility on persona switch
    document.querySelectorAll('[data-nav-key], [data-roles]').forEach((el) => {
      const rolesAttr = el.getAttribute('data-roles');
      if (rolesAttr) {
        const allowed = rolesAttr.split(',').includes(u.role);
        if (el.hasAttribute('data-sidebar-group')) {
          el.classList.toggle('hidden', !allowed);
        } else {
          el.classList.toggle('hidden', !allowed);
          el.classList.toggle('flex', allowed && el.tagName !== 'OPTION');
        }
        return;
      }
      const k = el.getAttribute('data-nav-key');
      if (k === 'db-manager' || k === 'admin') el.classList.toggle('hidden', u.role !== 'admin');
      if (k === 'sql-console' || k === 'crime-map') el.classList.toggle('hidden', u.role === 'citizen');
    });
  }

  async function loadSessionAndMeta() {
    const authData = await apiFetch('/api/auth/session');
    state.demoMode = Boolean(authData.demo_mode);
    state.personas = authData.personas || [];
    state.user = authData.user || null;
    if (authData.max_upload_mb) state.maxUploadMb = authData.max_upload_mb;

    if (!authData.authenticated) {
      if (PAGE !== 'login') {
        window.location.href = authData.expired ? '/login?expired=1' : '/login';
      }
      return;
    }

    const metaData = await apiFetch('/api/meta');
    state.meta = metaData;
    applyActiveUserUI();
  }

  async function switchPersona(userId) {
    const data = await apiFetch('/api/auth/switch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: Number(userId) }),
    });
    state.user = data.user;
    if (PAGE === 'login') {
      window.location.href = data.redirect || '/dashboard';
      return;
    }
    if (state.user.role === 'citizen' && (PAGE === 'db-manager' || PAGE === 'sql-console' || PAGE === 'crime-map' || PAGE === 'admin')) {
      window.location.href = '/dashboard';
      return;
    }
    if (state.user.role === 'officer' && (PAGE === 'db-manager' || PAGE === 'admin')) {
      window.location.href = '/dashboard';
      return;
    }
    applyActiveUserUI();
    showToast(`Switched session to ${state.user.full_name} (${state.user.role})`, 'success');
    await Promise.all([refreshActivePage(), loadNotifications(), loadDocuments()]);
  }

  async function performLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Redirect regardless
    }
    window.location.href = '/login';
  }

  // ========================================================================
  // Global Notification Bell System
  // ========================================================================
  async function loadNotifications() {
    if (!state.user || PAGE === 'login') return;
    try {
      const data = await apiFetch('/api/notifications');
      state.notifications = data.notifications || [];
      state.unreadCount = data.unread_count || 0;
      renderNotificationsUI();
    } catch {
      // Ignore transient errors
    }
  }

  function renderNotificationsUI() {
    const badge = document.getElementById('notif-unread-badge');
    const dot = document.getElementById('doc-widget-notif-dot');
    const list = document.getElementById('notif-list');

    if (badge) {
      badge.textContent = state.unreadCount > 99 ? '99+' : String(state.unreadCount);
      badge.classList.toggle('hidden', state.unreadCount === 0);
    }
    if (dot) {
      dot.classList.toggle('hidden', state.unreadCount === 0);
    }

    if (!list) return;
    if (state.notifications.length === 0) {
      list.innerHTML = '<p class="p-5 text-center text-xs text-ink-muted">No notifications in your feed.</p>';
      return;
    }

    const sevColors = {
      critical: 'text-accent-fg',
      warning: 'text-warning-fg',
      success: 'text-success-fg',
      info: 'text-teal-fg',
    };
    const catIcons = {
      sla: 'timer_off',
      fir: 'post_add',
      assignment: 'assignment_ind',
      status: 'sync_alt',
      evidence: 'shield',
      verification: 'gpp_bad',
      analysis: 'manage_search',
      system: 'info',
    };

    list.innerHTML = state.notifications.map((n) => `
      <div class="p-3 hover:bg-graphite-hover transition-colors ${n.is_read ? 'opacity-70' : 'bg-surface-card'}">
        <div class="flex items-start gap-2.5">
          <span class="material-symbols-outlined text-[17px] mt-0.5 ${sevColors[n.severity] || 'text-ink-muted'}" aria-hidden="true">${catIcons[n.category] || 'notifications'}</span>
          <div class="flex-1 min-w-0">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs font-semibold text-ink truncate">${esc(n.title)}</p>
              ${!n.is_read ? `<button type="button" data-mark-read="${n.notification_id}" class="text-[10px] font-mono text-accent-fg hover:underline shrink-0">Read</button>` : ''}
            </div>
            <p class="text-[11.5px] text-ink-muted mt-0.5 leading-snug">${esc(n.message)}</p>
            <p class="font-mono text-[10px] text-ink-dim mt-1">${esc(n.created_at)}</p>
          </div>
        </div>
      </div>
    `).join('');
  }

  function bindGlobalEvents() {
    document.getElementById('role-select')?.addEventListener('change', (e) => {
      switchPersona(e.target.value).catch((err) => showToast(err.message, 'error'));
    });

    document.getElementById('logout-btn')?.addEventListener('click', performLogout);

    // Notification dropdown toggle
    const bellBtn = document.getElementById('notif-bell-btn');
    const dropdown = document.getElementById('notif-dropdown');
    bellBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = dropdown?.classList.contains('hidden');
      dropdown?.classList.toggle('hidden');
      bellBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });

    document.getElementById('notif-read-all-btn')?.addEventListener('click', async () => {
      await apiFetch('/api/notifications/read-all', { method: 'POST' });
      await loadNotifications();
    });

    document.getElementById('notif-clear-all-btn')?.addEventListener('click', async () => {
      await apiFetch('/api/notifications', { method: 'DELETE' });
      await loadNotifications();
    });

    document.addEventListener('click', (e) => {
      if (dropdown && !dropdown.classList.contains('hidden')) {
        if (!dropdown.contains(e.target) && !bellBtn?.contains(e.target)) {
          dropdown.classList.add('hidden');
          bellBtn?.setAttribute('aria-expanded', 'false');
        }
      }
    });

    ['close-dossier-modal', 'close-dossier-footer'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', () => document.getElementById('dossier-modal')?.classList.add('hidden'));
    });
    document.getElementById('close-lightbox-btn')?.addEventListener('click', () => document.getElementById('lightbox-modal')?.classList.add('hidden'));
    document.getElementById('close-doc-preview')?.addEventListener('click', () => document.getElementById('doc-preview-modal')?.classList.add('hidden'));
    ['close-crud-modal', 'cancel-crud-modal'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', () => document.getElementById('crud-row-modal')?.classList.add('hidden'));
    });

    document.addEventListener('click', async (e) => {
      const readBtn = e.target.closest('[data-mark-read]');
      if (readBtn) {
        const nid = readBtn.getAttribute('data-mark-read');
        await apiFetch(`/api/notifications/${nid}/read`, { method: 'POST' });
        await loadNotifications();
        return;
      }

      const inspectBtn = e.target.closest('.inspect-fir-btn');
      if (inspectBtn) {
        const rid = inspectBtn.getAttribute('data-inspect-id');
        if (rid) openDossierById(Number(rid));
        return;
      }

      const tabBtn = e.target.closest('.dossier-tab-btn');
      if (tabBtn) {
        state.activeDossierTab = tabBtn.getAttribute('data-dossier-tab');
        renderDossierModal();
        return;
      }

      const verifyBtn = e.target.closest('.verify-ev-btn');
      if (verifyBtn) {
        const evId = verifyBtn.getAttribute('data-verify-ev');
        try {
          const res = await apiFetch(`/api/evidence/${evId}/verify`);
          const lbl = document.getElementById(`ev-verify-status-${evId}`);
          if (lbl) {
            lbl.textContent = res.verified ? 'HASH MATCHED' : 'TAMPERED / MISSING';
            lbl.className = `font-mono text-[11px] ${res.verified ? 'text-success-fg font-semibold' : 'text-danger-fg font-semibold'}`;
          }
          showToast(res.message, res.verified ? 'success' : 'error');
          await loadNotifications();
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const lbBtn = e.target.closest('.open-lightbox-btn');
      if (lbBtn) {
        document.getElementById('lightbox-img').src = lbBtn.getAttribute('data-img');
        document.getElementById('lightbox-title').textContent = lbBtn.getAttribute('data-title');
        document.getElementById('lightbox-meta').textContent = lbBtn.getAttribute('data-meta');
        document.getElementById('lightbox-hash').textContent = `SHA-256: ${lbBtn.getAttribute('data-hash')}`;
        document.getElementById('lightbox-modal')?.classList.remove('hidden');
      }
    });
  }

  // ========================================================================
  // Shared Dossier Modal (Dark Forensic Theme)
  // ========================================================================
  async function openDossierById(reportId) {
    try {
      const data = await apiFetch(`/api/reports/${reportId}`);
      state.currentDossier = data;
      state.activeDossierTab = 'overview';
      renderDossierModal();
      document.getElementById('dossier-modal')?.classList.remove('hidden');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function renderDossierModal() {
    const d = state.currentDossier;
    if (!d) return;
    const r = d.report;

    document.getElementById('dossier-modal-fir').textContent = `${r.fir_number} · ${r.severity_level} · ${r.ipc_bns_section}`;
    document.getElementById('dossier-modal-title').textContent = r.title;

    const statusBadge = document.getElementById('dossier-modal-status-badge');
    if (statusBadge) {
      statusBadge.textContent = r.status;
      statusBadge.className = `px-2.5 py-0.5 rounded font-label text-label-sm ${statusBadgeClass(r.status)}`;
    }
    const slaBadge = document.getElementById('dossier-modal-sla-badge');
    if (slaBadge) {
      if (r.hours_overdue > 0) {
        slaBadge.textContent = `+${r.hours_overdue}h OVERDUE (${r.sla_hours}h SLA)`;
        slaBadge.className = 'px-2.5 py-0.5 rounded bg-crimson-tint text-danger-fg border border-crimson/30 font-mono text-mono-sm';
      } else {
        slaBadge.textContent = `Within ${r.sla_hours}h SLA`;
        slaBadge.className = 'px-2.5 py-0.5 rounded bg-emerald-container text-on-emerald-container font-mono text-mono-sm';
      }
    }

    const printLink = document.getElementById('dossier-print-link');
    if (printLink) printLink.href = `/reports/${r.report_id}/print`;

    document.querySelectorAll('.dossier-tab-btn').forEach((b) => {
      const active = b.getAttribute('data-dossier-tab') === state.activeDossierTab;
      b.className = active
        ? 'dossier-tab-btn px-3 py-1.5 rounded bg-crimson text-white font-label text-label-sm'
        : 'dossier-tab-btn px-3 py-1.5 rounded bg-graphite-elevated text-ink-muted hover:text-ink font-label text-label-sm';
    });

    const body = document.getElementById('dossier-modal-body');
    const role = state.user?.role || 'citizen';

    if (state.activeDossierTab === 'overview') {
      const canManage = role === 'admin' || role === 'officer';
      const statuses = ['Pending', 'Assigned', 'Under Investigation', 'Charge Sheet Filed', 'Resolved', 'Closed'];
      const officerOpts = '<option value="">-- Unassigned --</option>' + state.meta.officers.map((o) =>
        `<option value="${o.officer_id}" ${o.officer_id === r.assigned_officer_id ? 'selected' : ''}>${esc(o.full_name)} [${esc(o.badge_number)}] · Load ${o.active_case_count}</option>`
      ).join('');

      body.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 bg-surface-well rounded-lg p-4 border border-hairline text-xs">
          <div class="space-y-1.5 text-ink-muted">
            <p><strong class="text-ink">Category:</strong> ${esc(r.category_name)} (${esc(r.ipc_bns_section)})</p>
            <p><strong class="text-ink">Station:</strong> ${esc(r.station_name)} (${esc(r.jurisdiction_area)})</p>
            <p><strong class="text-ink">Location:</strong> ${esc(r.location_address)}</p>
            <p><strong class="text-ink">Incident Date:</strong> <span class="font-mono text-ink">${esc(r.incident_date)}</span></p>
          </div>
          <div class="space-y-1.5 text-ink-muted">
            <p><strong class="text-ink">Reporter:</strong> ${esc(r.reporter_name)} (${esc(r.reporter_email)})</p>
            <p><strong class="text-ink">Assigned Officer:</strong> ${esc(r.officer_name || 'Unassigned')} ${r.badge_number ? `[${esc(r.badge_number)}]` : ''}</p>
            <p><strong class="text-ink">Priority Score:</strong> <span class="font-mono text-ink">${r.priority_score}/100</span></p>
            <p><strong class="text-ink">Filed:</strong> <span class="font-mono text-ink">${esc(r.created_at)}</span></p>
          </div>
        </div>
        <div class="p-4 rounded-lg border border-hairline bg-surface-well">
          <p class="font-label text-[11px] text-teal-accent uppercase mb-1">Incident Narrative</p>
          <p class="text-ink leading-relaxed">${esc(r.description)}</p>
        </div>
        ${canManage ? `
        <form id="dossier-update-form" class="p-4 rounded-lg border border-hairline bg-surface-card space-y-3">
          <p class="font-label text-xs font-semibold text-teal-accent">Officer / Admin Case Action (Fires SQL Triggers)</p>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <select id="dossier-status-select" class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 text-xs">
              ${statuses.map((s) => `<option value="${s}" ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <select id="dossier-officer-select" class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 text-xs">${officerOpts}</select>
          </div>
          <input id="dossier-remarks-input" type="text" placeholder="Add official investigation remarks..." class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 text-xs">
          <div class="flex justify-end">
            <button type="submit" class="px-4 py-1.5 rounded bg-crimson hover:bg-crimson-bright text-white font-label text-xs font-semibold">Update Status &amp; Trigger Audit</button>
          </div>
        </form>` : ''}
      `;

      document.getElementById('dossier-update-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const updated = await apiFetch(`/api/reports/${r.report_id}/status`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              status: document.getElementById('dossier-status-select').value,
              assigned_officer_id: document.getElementById('dossier-officer-select').value || null,
              remarks: document.getElementById('dossier-remarks-input').value.trim(),
            }),
          });
          state.currentDossier = updated;
          renderDossierModal();
          showToast('Case updated & SQL triggers logged', 'success');
          await Promise.all([refreshActivePage(), loadNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } else if (state.activeDossierTab === 'evidence') {
      const evHtml = (d.evidence || []).map((ev) => {
        const isImg = (ev.mime_type || '').startsWith('image/');
        const fileUrl = `/static/${ev.file_path}`;
        return `
          <div class="p-3.5 rounded-lg border border-hairline bg-surface-well flex flex-col sm:flex-row gap-3 justify-between">
            <div class="flex gap-3">
              ${isImg ? `
                <button type="button" class="open-lightbox-btn shrink-0 w-24 h-18 rounded overflow-hidden border border-hairline" data-img="${esc(fileUrl)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)} · ${ev.file_size_kb} KB" data-hash="${esc(ev.sha256_hash)}">
                  <img src="${esc(fileUrl)}" alt="${esc(ev.title)}" class="w-full h-full object-cover">
                </button>` : `
                <a href="${esc(fileUrl)}" target="_blank" class="shrink-0 w-24 h-18 rounded border border-hairline bg-graphite flex flex-col items-center justify-center text-ink">
                  <span class="material-symbols-outlined">description</span>
                  <span class="font-mono text-[10px]">OPEN FILE</span>
                </a>`}
              <div class="space-y-1">
                <p class="font-title text-ink font-semibold">${esc(ev.title)} <span class="px-2 py-0.5 rounded bg-graphite-elevated text-[11px] font-mono text-ink-muted">${esc(ev.evidence_type)}</span></p>
                <p class="text-xs text-ink-muted">${esc(ev.description || ev.original_filename)} · ${ev.file_size_kb} KB</p>
                <p class="font-mono text-[11px] text-teal-accent break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
              </div>
            </div>
            <div class="flex sm:flex-col items-end justify-between gap-2 shrink-0">
              <button type="button" data-verify-ev="${ev.evidence_id}" class="verify-ev-btn px-3 py-1 rounded bg-emerald-container text-on-emerald-container font-label text-xs font-semibold">Verify Integrity Hash</button>
              <span id="ev-verify-status-${ev.evidence_id}" class="font-mono text-[11px]"></span>
            </div>
          </div>`;
      }).join('') || '<p class="text-ink-muted text-xs">No formal evidence exhibits uploaded yet.</p>';

      const docsHtml = (d.documents || []).map((doc) => `
        <div class="p-3 rounded-lg border border-hairline bg-surface-well flex flex-wrap items-center justify-between gap-2 text-xs">
          <div>
            <p class="font-semibold text-ink">${esc(doc.original_filename)} <span class="font-mono text-[10px] px-1.5 py-0.5 rounded ${verificationBadgeClass(doc.verification_status)}">${esc(doc.verification_status)}</span></p>
            <p class="font-mono text-[10.5px] text-ink-muted">${esc(doc.document_category || 'Unanalyzed')} · ${doc.file_size_kb} KB · SHA-256 ${esc(doc.sha256_hash.slice(0, 16))}…</p>
          </div>
          <a href="/api/documents/${doc.document_id}/download" class="px-2.5 py-1 rounded border border-hairline bg-graphite text-ink hover:bg-graphite-hover font-label text-[11px]">Download</a>
        </div>
      `).join('');

      body.innerHTML = `
        <form id="dossier-upload-ev-form" class="p-4 rounded-lg border border-hairline bg-surface-card space-y-2.5" enctype="multipart/form-data">
          <p class="font-label text-xs font-semibold text-teal-accent">Upload Evidence (.jpg, .png, .webp, .pdf)</p>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select name="evidence_type" class="rounded border border-hairline bg-surface-well text-ink px-2 py-1.5 text-xs">
              <option value="Crime Scene Photo">Crime Scene Photo</option>
              <option value="CCTV Footage">CCTV Footage</option>
              <option value="Document">Document</option>
              <option value="Forensic Report">Forensic Report</option>
              <option value="Witness Statement">Witness Statement</option>
            </select>
            <input name="title" type="text" required placeholder="Evidence title..." class="rounded border border-hairline bg-surface-well text-ink px-2 py-1.5 text-xs">
            <input name="file" type="file" required accept=".jpg,.jpeg,.png,.webp,.pdf" class="text-xs font-mono text-ink-muted">
          </div>
          <div class="flex gap-2">
            <input name="description" type="text" placeholder="Optional description..." class="flex-1 rounded border border-hairline bg-surface-well text-ink px-2 py-1.5 text-xs">
            <button type="submit" class="px-4 py-1.5 rounded bg-crimson hover:bg-crimson-bright text-white font-label text-xs font-semibold">Upload &amp; Seal</button>
          </div>
        </form>
        <div class="space-y-2">${evHtml}</div>
        ${docsHtml ? `<div class="pt-2 space-y-2"><p class="font-mono text-[11px] text-accent-fg uppercase">Linked Document Intelligence Records</p>${docsHtml}</div>` : ''}
      `;

      document.getElementById('dossier-upload-ev-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await apiFetch(`/api/reports/${r.report_id}/evidence`, { method: 'POST', body: new FormData(e.target) });
          showToast('Evidence uploaded & SHA-256 sealed', 'success');
          state.currentDossier = await apiFetch(`/api/reports/${r.report_id}`);
          renderDossierModal();
          await Promise.all([refreshActivePage(), loadNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } else if (state.activeDossierTab === 'persons') {
      body.innerHTML = (d.persons || []).map((p) => `
        <div class="p-3.5 rounded-lg border border-hairline bg-surface-well flex justify-between gap-3">
          <div>
            <span class="px-2 py-0.5 rounded bg-graphite-elevated border border-hairline text-ink font-label text-[11px]">${esc(p.person_type)}</span>
            <strong class="ml-2 text-ink">${esc(p.full_name)}</strong>
            <p class="text-xs text-ink-muted mt-1">Marks: ${esc(p.identifying_marks || 'None')} · ${esc(p.statement_or_notes || '')}</p>
          </div>
          <span class="self-start px-2 py-0.5 rounded bg-graphite font-mono text-[11px] text-ink">${esc(p.custody_status)}</span>
        </div>
      `).join('') || '<p class="text-ink-muted text-xs">No suspects or witnesses linked.</p>';
    } else if (state.activeDossierTab === 'logs') {
      const invHtml = (d.investigation_logs || []).map((l) => `
        <div class="p-2.5 rounded border border-hairline bg-surface-well flex flex-wrap justify-between gap-2 text-xs">
          <span class="text-ink"><strong class="text-ink">${esc(l.action_taken)}</strong> (${esc(l.previous_status || 'NEW')} &rarr; ${esc(l.new_status)}) · ${esc(l.officer_name || 'System')} — ${esc(l.remarks || '')}</span>
          <span class="font-mono text-ink-muted">${esc(l.updated_at)}</span>
        </div>`).join('') || '<p class="text-xs text-ink-muted">No investigation logs.</p>';
      const custHtml = (d.custody_logs || []).map((c) => `
        <div class="p-2.5 rounded border border-teal-accent/30 bg-teal-container flex flex-wrap justify-between gap-2 text-xs">
          <span class="text-ink"><strong class="text-on-teal-container">${esc(c.action)}</strong> — ${esc(c.evidence_title)} (${esc(c.handler_name || 'System')}): ${esc(c.remarks || '')}</span>
          <span class="font-mono text-ink-muted">${esc(c.logged_at)}</span>
        </div>`).join('') || '<p class="text-xs text-ink-muted">No custody logs.</p>';
      body.innerHTML = `<div class="space-y-2"><h4 class="font-title font-semibold text-ink">Investigation Audit Trail</h4>${invHtml}</div><div class="space-y-2 pt-2"><h4 class="font-title font-semibold text-ink">Chain of Custody Trail</h4>${custHtml}</div>`;
    }
  }

  // ========================================================================
  // PAGE 1: Dark Forensic Authentication Portal (/login)
  // ========================================================================
  function initLoginPage() {
    renderLoginPersonas();

    const errBox = document.getElementById('auth-error-banner');
    const errText = document.getElementById('auth-error-text');
    const okBox = document.getElementById('auth-success-banner');
    const okText = document.getElementById('auth-success-text');
    const showAuthError = (msg) => {
      okBox?.classList.add('hidden');
      if (errText) errText.textContent = msg;
      errBox?.classList.remove('hidden');
    };
    const showAuthOk = (msg) => {
      errBox?.classList.add('hidden');
      if (okText) okText.textContent = msg;
      okBox?.classList.remove('hidden');
    };

    const loginForm = document.getElementById('auth-login-form');
    const regForm = document.getElementById('auth-register-form');
    const forgotForm = document.getElementById('auth-forgot-form');
    const tabLogin = document.getElementById('auth-tab-login');
    const tabReg = document.getElementById('auth-tab-register');

    const activateLoginTab = () => {
      loginForm?.classList.remove('hidden');
      regForm?.classList.add('hidden');
      forgotForm?.classList.add('hidden');
      if (tabLogin) tabLogin.className = 'py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold transition-colors';
      if (tabReg) tabReg.className = 'py-2 rounded-md text-ink-muted hover:text-ink font-label text-xs font-semibold transition-colors';
    };
    const activateRegTab = () => {
      loginForm?.classList.add('hidden');
      forgotForm?.classList.add('hidden');
      regForm?.classList.remove('hidden');
      if (tabReg) tabReg.className = 'py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold transition-colors';
      if (tabLogin) tabLogin.className = 'py-2 rounded-md text-ink-muted hover:text-ink font-label text-xs font-semibold transition-colors';
    };

    tabLogin?.addEventListener('click', activateLoginTab);
    tabReg?.addEventListener('click', activateRegTab);
    document.getElementById('switch-to-register-link')?.addEventListener('click', activateRegTab);

    document.getElementById('open-forgot-btn')?.addEventListener('click', () => {
      loginForm?.classList.add('hidden');
      regForm?.classList.add('hidden');
      forgotForm?.classList.remove('hidden');
      errBox?.classList.add('hidden');
    });
    document.getElementById('cancel-forgot-btn')?.addEventListener('click', activateLoginTab);

    // Show / Hide Password toggles
    const bindPwToggle = (btnId, inputId, iconId) => {
      document.getElementById(btnId)?.addEventListener('click', () => {
        const inp = document.getElementById(inputId);
        const icon = document.getElementById(iconId);
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        if (icon) icon.textContent = show ? 'visibility_off' : 'visibility';
      });
    };
    bindPwToggle('toggle-login-pw', 'login-password', 'toggle-login-pw-icon');
    bindPwToggle('toggle-reg-pw', 'reg-password', 'toggle-reg-pw-icon');

    loginForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox?.classList.add('hidden');
      const email = document.getElementById('login-email')?.value.trim() || '';
      const password = document.getElementById('login-password')?.value || '';
      const remember = Boolean(document.getElementById('login-remember')?.checked);

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        showAuthError('Enter a valid email address.');
        return;
      }
      if (!password) {
        showAuthError('Password is required.');
        return;
      }

      const btn = document.getElementById('login-submit-btn');
      const spinner = document.getElementById('login-btn-spinner');
      const lbl = document.getElementById('login-btn-label');
      if (btn) btn.disabled = true;
      spinner?.classList.remove('hidden');
      if (lbl) lbl.textContent = 'Authenticating...';

      try {
        const data = await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, remember }),
        });
        showAuthOk(`Authenticated as ${data.user.full_name}. Redirecting to dashboard...`);
        window.location.href = data.redirect || '/dashboard';
      } catch (err) {
        showAuthError(err.message);
        if (btn) btn.disabled = false;
        spinner?.classList.add('hidden');
        if (lbl) lbl.textContent = 'Authenticate & Open Dashboard';
      }
    });

    regForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      errBox?.classList.add('hidden');
      const fullName = document.getElementById('reg-name')?.value.trim() || '';
      const email = document.getElementById('reg-email')?.value.trim() || '';
      const phone = document.getElementById('reg-phone')?.value.trim() || '';
      const password = document.getElementById('reg-password')?.value || '';

      if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 6 || password.length < 6) {
        showAuthError('Complete all fields with a valid email, phone, and password (min 6 characters).');
        return;
      }

      const btn = document.getElementById('reg-submit-btn');
      const spinner = document.getElementById('reg-btn-spinner');
      if (btn) btn.disabled = true;
      spinner?.classList.remove('hidden');

      try {
        const data = await apiFetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ full_name: fullName, email, phone, password }),
        });
        showAuthOk(`Account created for ${data.user.full_name}. Redirecting...`);
        window.location.href = data.redirect || '/dashboard';
      } catch (err) {
        showAuthError(err.message);
        if (btn) btn.disabled = false;
        spinner?.classList.add('hidden');
      }
    });

    forgotForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('forgot-email')?.value.trim() || '';
      try {
        const data = await apiFetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email }),
        });
        showAuthOk(data.message);
        activateLoginTab();
      } catch (err) {
        showAuthError(err.message);
      }
    });
  }

  function renderLoginPersonas() {
    const grid = document.getElementById('login-persona-cards');
    if (!grid) return;
    if (!state.demoMode || state.personas.length === 0) {
      grid.innerHTML = '';
      return;
    }
    grid.innerHTML = state.personas.map((p) => {
      const badgeCls = p.role === 'admin'
        ? 'bg-crimson-tint text-danger-fg border border-crimson/30'
        : (p.role === 'officer' ? 'bg-teal-container text-on-teal-container' : 'bg-amber-container text-on-amber-container');
      return `
        <button type="button" data-quick-persona="${p.user_id}" class="text-left p-2.5 rounded-lg border border-hairline bg-surface-well hover:border-crimson transition-colors">
          <div class="flex items-center justify-between gap-1 mb-1">
            <span class="px-1.5 py-0.5 rounded font-mono text-[10px] uppercase ${badgeCls}">${esc(p.role)}</span>
            <span class="material-symbols-outlined text-[14px] text-ink-muted" aria-hidden="true">login</span>
          </div>
          <p class="font-title text-xs font-semibold text-ink truncate">${esc(p.full_name)}</p>
          <p class="font-mono text-[10px] text-ink-muted truncate">${esc(p.email)}</p>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('[data-quick-persona]').forEach((btn) => {
      btn.addEventListener('click', () => switchPersona(btn.getAttribute('data-quick-persona')).catch((err) => showToast(err.message, 'error')));
    });
  }

  // ========================================================================
  // PAGE 2: Role-Adaptive Overview & Analytics Dashboard (/dashboard)
  // ========================================================================
  function initDashboardPage() {
    const stage = document.getElementById('hero-3d-stage');
    if (stage && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stage.addEventListener('mousemove', (e) => {
        const rect = stage.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        stage.style.transform = `rotateX(${(-y * 5).toFixed(2)}deg) rotateY(${(x * 5).toFixed(2)}deg)`;
      });
      stage.addEventListener('mouseleave', () => { stage.style.transform = 'rotateX(0deg) rotateY(0deg)'; });
    }
    document.getElementById('dash-open-doc-widget')?.addEventListener('click', () => setDocWidgetOpen(true));
    globalThis.SentinelExtra?.bindDashboardFilters?.(() => loadDashboardAnalytics());
    return loadDashboardAnalytics();
  }

  async function loadDashboardAnalytics() {
    const qs = globalThis.SentinelExtra?.getDashboardFilterQuery?.() || '';
    const data = await apiFetch(`/api/analytics${qs ? `?${qs}` : ''}`);
    state.analytics = data;
    const role = state.user?.role || 'citizen';
    const k = data.kpis || {};
    const tc = data.table_counts || {};
    const overdue = data.overdue_count || 0;
    const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

    // Toggle role sections
    document.getElementById('dashboard-admin-view')?.classList.toggle('hidden', role !== 'admin');
    document.getElementById('dashboard-officer-view')?.classList.toggle('hidden', role !== 'officer');
    document.getElementById('dashboard-citizen-view')?.classList.toggle('hidden', role !== 'citizen');
    document.getElementById('dash-staff-matrices')?.classList.toggle('hidden', role === 'citizen');
    document.getElementById('dash-station-chart-card')?.classList.toggle('hidden', role === 'citizen');

    // Hero headline & stage KPIs
    if (role === 'admin') {
      setText('dash-role-eyebrow', 'COMMAND HQ · ADMIN TELEMETRY');
      setText('dash-hero-title', 'Precinct Operations & Integrity Command.');
      setText('dash-hero-subtitle', 'Real-time oversight of crime reports, SLA compliance, officer caseloads, station performance, and SHA-256 document verification.');
    } else if (role === 'officer') {
      setText('dash-role-eyebrow', 'INVESTIGATION DESK · OFFICER BRIEFING');
      setText('dash-hero-title', 'Active Dossiers & SLA Deadlines.');
      setText('dash-hero-subtitle', 'Track assigned investigations, pending precinct intake, critical alerts, evidence verification queues, and statutory SLA timers.');
    } else {
      setText('dash-role-eyebrow', 'CITIZEN PORTAL · CASE TRACKER');
      setText('dash-hero-title', 'My Filed Reports & Case Progress.');
      setText('dash-hero-subtitle', 'Monitor your submitted FIRs, track real-time investigation status updates, and attach verified supporting documents.');
    }

    setText('hero-kpi-total', k.total_firs ?? 0);
    setText('hero-kpi-active', k.active_firs ?? 0);
    setText('hero-kpi-resolved', k.resolved_firs ?? 0);
    setText('hero-kpi-overdue', role === 'citizen' ? (k.pending_firs ?? 0) : overdue);
    setText('hero-kpi-overdue-lbl', role === 'citizen' ? 'Pending Review' : 'SLA Breaches');
    setText('hero-overdue-pill', role === 'citizen' ? `${k.total_firs ?? 0} My Cases` : `${overdue} Overdue`);

    const banner = document.getElementById('sla-alert-banner');
    if (banner) {
      if (role !== 'citizen' && overdue > 0 && data.overdue_cases?.length) {
        banner.classList.remove('hidden');
        const top = data.overdue_cases[0];
        setText('sla-alert-title', `SLA Breach Alert: ${overdue} Unresolved Cases Exceeded Threshold`);
        setText('sla-alert-desc', `Highest breach: ${top.fir_number} (${top.title}) is +${top.hours_overdue}h overdue at ${top.station_name}.`);
      } else {
        banner.classList.add('hidden');
      }
    }

    if (role !== 'citizen' && data.overdue_cases?.length) {
      const top = data.overdue_cases[0];
      setText('hero-top-breach-fir', `${top.fir_number} · ${top.severity_level}`);
      setText('hero-top-breach-title', `${top.title} · ${top.officer_name}`);
      setText('hero-top-breach-hours', `+${top.hours_overdue}h`);
    } else if (role === 'citizen') {
      const latest = data.role_dashboard?.my_firs?.[0];
      setText('hero-top-breach-fir', latest ? `${latest.fir_number} · ${latest.status}` : 'No Submitted FIRs');
      setText('hero-top-breach-title', latest ? latest.title : 'File a new FIR to start case tracking');
      setText('hero-top-breach-hours', latest ? latest.severity_level : '—');
    }

    // Role-specific dashboards
    if (role === 'admin') {
      const evStats = data.evidence_stats || {};
      setText('adm-total-firs', k.total_firs ?? 0);
      setText('adm-pending-firs', k.pending_firs ?? 0);
      setText('adm-active-firs', k.active_firs ?? 0);
      setText('adm-resolved-firs', k.resolved_firs ?? 0);
      setText('adm-critical-firs', k.critical_firs ?? 0);
      setText('adm-sla-violations', overdue);
      setText('adm-total-officers', k.total_officers ?? 0);
      setText('adm-total-stations', k.total_stations ?? tc.police_stations ?? 0);
      setText('adm-verified-docs', evStats.verified_documents ?? 0);
      setText('adm-evidence-total', tc.evidence ?? evStats.total_evidence ?? 0);

      const verEl = document.getElementById('adm-verification-stats');
      if (verEl) {
        verEl.innerHTML = `
          <div class="p-3 rounded-lg bg-surface-well border border-hairline">
            <p class="font-headline text-xl text-ink tabular-nums">${evStats.total_evidence ?? 0}</p>
            <p class="text-[11px] text-ink-muted">Evidence Exhibits</p>
          </div>
          <div class="p-3 rounded-lg bg-surface-well border border-hairline">
            <p class="font-headline text-xl text-ink tabular-nums">${evStats.total_documents ?? 0}</p>
            <p class="text-[11px] text-ink-muted">Intelligence Documents</p>
          </div>
          <div class="p-3 rounded-lg bg-emerald-container border border-emerald-accent/30">
            <p class="font-headline text-xl text-on-emerald-container tabular-nums">${evStats.verified_documents ?? 0}</p>
            <p class="text-[11px] text-success-fg">SHA-256 Verified Docs</p>
          </div>
          <div class="p-3 rounded-lg bg-crimson-tint border border-crimson/30">
            <p class="font-headline text-xl text-danger-fg tabular-nums">${evStats.flagged_documents ?? 0}</p>
            <p class="text-[11px] text-danger-fg">Hash Mismatch / Missing</p>
          </div>
        `;
      }

      const actEl = document.getElementById('adm-system-activity');
      const acts = data.role_dashboard?.recent_activity || [];
      if (actEl) {
        actEl.innerHTML = acts.map((a) => `
          <div class="py-2.5 flex items-start justify-between gap-3 text-xs">
            <div>
              <p class="text-ink"><span class="font-mono text-teal-accent">${esc(a.fir_number)}</span> · ${esc(a.action_taken)}</p>
              <p class="text-ink-muted">${esc(a.previous_status || 'NEW')} &rarr; ${esc(a.new_status)} · ${esc(a.officer_name)}</p>
            </div>
            <span class="font-mono text-[10.5px] text-ink-dim shrink-0">${esc(a.updated_at)}</span>
          </div>
        `).join('') || '<p class="py-4 text-xs text-ink-muted">No recent activity.</p>';
      }
    } else if (role === 'officer') {
      const od = data.role_dashboard || {};
      setText('off-assigned-count', od.assigned_count ?? 0);
      setText('off-pending-count', od.pending_count ?? 0);
      setText('off-critical-count', od.critical_count ?? 0);
      setText('off-awaiting-verify', od.awaiting_verification ?? 0);
      setText('off-workload', od.personal_workload ?? 0);
      setText('off-deadlines-count', (od.deadlines || []).length);

      const dlEl = document.getElementById('off-deadlines-list');
      if (dlEl) {
        const dls = od.deadlines || [];
        dlEl.innerHTML = dls.map((c) => `
          <div class="py-2.5 flex items-center justify-between gap-3 text-xs">
            <div class="min-w-0">
              <div class="flex items-center gap-2">
                <span class="font-mono text-teal-accent">${esc(c.fir_number)}</span>
                <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(c.severity_level)}">${esc(c.severity_level)}</span>
                <span class="font-mono text-[10.5px] text-ink-muted">${esc(c.status)}</span>
              </div>
              <p class="text-ink font-medium truncate mt-0.5">${esc(c.title)}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="font-mono text-[11px] tabular-nums ${c.hours_overdue > 0 ? 'text-danger-fg' : 'text-success-fg'}">
                ${c.hours_overdue > 0 ? `+${c.hours_overdue}h over` : `${c.remaining_hours}h left`}
              </span>
              <button type="button" data-inspect-id="${c.report_id}" class="inspect-fir-btn px-2.5 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Inspect</button>
            </div>
          </div>
        `).join('') || '<p class="py-4 text-xs text-ink-muted">No open assigned deadlines.</p>';
      }

      const oaEl = document.getElementById('off-recent-activity');
      if (oaEl) {
        const acts = od.recent_activity || [];
        oaEl.innerHTML = acts.map((a) => `
          <div class="py-2.5 flex items-start justify-between gap-2 text-xs">
            <div>
              <p class="text-ink"><span class="font-mono text-accent-fg">${esc(a.fir_number)}</span> · ${esc(a.action_taken)}</p>
              <p class="text-ink-muted">${esc(a.remarks || `${a.previous_status} -> ${a.new_status}`)}</p>
            </div>
            <span class="font-mono text-[10px] text-ink-dim shrink-0">${esc(a.updated_at)}</span>
          </div>
        `).join('') || '<p class="py-4 text-xs text-ink-muted">No recent activity.</p>';
      }
    } else {
      const cd = data.role_dashboard || {};
      setText('cit-total-firs', cd.my_firs_count ?? 0);
      setText('cit-active-firs', cd.active_count ?? 0);
      setText('cit-resolved-firs', cd.resolved_count ?? 0);
      setText('cit-docs-count', cd.my_documents_count ?? 0);
      setText('cit-unread-notifs', cd.unread_notifications ?? 0);

      const tracker = document.getElementById('cit-firs-tracker');
      const steps = ['Pending', 'Assigned', 'Under Investigation', 'Charge Sheet Filed', 'Resolved'];
      if (tracker) {
        const myFirs = cd.my_firs || [];
        tracker.innerHTML = myFirs.map((f) => {
          const stepIdx = f.status === 'Closed' ? 4 : Math.max(0, steps.indexOf(f.status));
          const pct = Math.round(((stepIdx + 1) / steps.length) * 100);
          return `
            <div class="p-4 rounded-xl border border-hairline bg-surface-well space-y-2.5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span class="font-mono text-xs text-teal-accent">${esc(f.fir_number)}</span>
                  <span class="ml-2 px-2 py-0.5 rounded font-label text-[10px] ${statusBadgeClass(f.status)}">${esc(f.status)}</span>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" data-inspect-id="${f.report_id}" class="inspect-fir-btn px-2.5 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Open Dossier</button>
                  <a href="/reports/${f.report_id}/print" target="_blank" class="px-2.5 py-1 rounded border border-hairline text-ink-muted hover:text-ink font-label text-[11px]">Receipt</a>
                </div>
              </div>
              <p class="font-title text-sm font-semibold text-ink">${esc(f.title)}</p>
              <p class="text-xs text-ink-muted">${esc(f.station_name)} · Officer: ${esc(f.officer_name || 'Awaiting Assignment')}</p>
              <div class="w-full h-1.5 rounded-full bg-graphite overflow-hidden">
                <div class="h-full bg-crimson-bright rounded-full" style="width: ${pct}%;"></div>
              </div>
            </div>
          `;
        }).join('') || '<p class="text-xs text-ink-muted">You have not filed any FIRs yet. Click "File New FIR" to submit one.</p>';
      }

      const updEl = document.getElementById('cit-updates-list');
      if (updEl) {
        const ups = cd.recent_updates || [];
        updEl.innerHTML = ups.map((u) => `
          <div class="py-3 text-xs space-y-1">
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono text-teal-accent">${esc(u.fir_number)} · ${esc(u.new_status)}</span>
              <span class="font-mono text-[10px] text-ink-dim">${esc(u.updated_at)}</span>
            </div>
            <p class="text-ink font-medium">${esc(u.action_taken)}</p>
            <p class="text-ink-muted">${esc(u.remarks || '')}</p>
          </div>
        `).join('') || '<p class="py-4 text-xs text-ink-muted">No status updates recorded yet.</p>';
      }
    }

    renderDashboardCharts(data);
    globalThis.SentinelExtra?.renderDashboardExtras?.(data);
    if (role !== 'citizen') {
      renderStationMatrix(data);
      renderOfficerLoad(data);
      renderSlaMonitor(data);
    }
  }

  function renderDashboardCharts(data) {
    if (typeof Chart === 'undefined') return;
    const pal = globalThis.SentinelTheme?.getChartPalette?.() || {
      text: '#646B76',
      legend: '#17191F',
      grid: 'rgba(23, 25, 31, 0.08)',
      doughnutBorder: '#FFFFFF',
      tooltipBg: '#FFFFFF',
      tooltipBorder: '#E1E5EB',
      tooltipTitle: '#17191F',
      tooltipBody: '#4B5563',
      catTotal: '#B91C1C',
      catResolved: '#15803D',
      stationBar: '#0F766E',
    };
    const tooltipCfg = {
      backgroundColor: pal.tooltipBg,
      borderColor: pal.tooltipBorder,
      borderWidth: 1,
      titleColor: pal.tooltipTitle,
      bodyColor: pal.tooltipBody,
    };
    Chart.defaults.font.family = '"Raleway", sans-serif';
    Chart.defaults.color = pal.text;

    const catCtx = document.getElementById('chart-category');
    if (catCtx) {
      if (state.charts.category) state.charts.category.destroy();
      const cats = data.by_category || [];
      state.charts.category = new Chart(catCtx, {
        type: 'bar',
        data: {
          labels: cats.map((c) => c.category_name.split(' ')[0]),
          datasets: [
            { label: 'Total', data: cats.map((c) => c.total_cases), backgroundColor: pal.catTotal, borderRadius: 4 },
            { label: 'Resolved', data: cats.map((c) => c.resolved_cases), backgroundColor: pal.catResolved, borderRadius: 4 },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, color: pal.legend } }, tooltip: tooltipCfg },
          scales: {
            x: { grid: { color: pal.grid }, ticks: { color: pal.text } },
            y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { stepSize: 1, color: pal.text } },
          },
        },
      });
    }

    const stCtx = document.getElementById('chart-status');
    if (stCtx) {
      if (state.charts.status) state.charts.status.destroy();
      const sts = data.by_status || [];
      const palette = ['#14B8A6', '#16A34A', '#F59E0B', '#DC2626', '#6366F1', '#6B7280'];
      state.charts.status = new Chart(stCtx, {
        type: 'doughnut',
        data: {
          labels: sts.map((s) => s.status),
          datasets: [{ data: sts.map((s) => s.count), backgroundColor: sts.map((_, i) => palette[i % palette.length]), borderWidth: 2, borderColor: pal.doughnutBorder }],
        },
        options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, color: pal.legend } }, tooltip: tooltipCfg } },
      });
    }

    const stnCtx = document.getElementById('chart-station');
    if (stnCtx && state.user?.role !== 'citizen') {
      if (state.charts.station) state.charts.station.destroy();
      const stns = data.station_stats || [];
      state.charts.station = new Chart(stnCtx, {
        type: 'bar',
        data: {
          labels: stns.map((s) => s.station_name.split(' ')[0]),
          datasets: [{ label: 'Resolution %', data: stns.map((s) => s.resolution_rate_pct), backgroundColor: pal.stationBar, borderRadius: 4 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: tooltipCfg },
          scales: {
            x: { grid: { color: pal.grid }, ticks: { color: pal.text } },
            y: { beginAtZero: true, max: 100, grid: { color: pal.grid }, ticks: { color: pal.text } },
          },
        },
      });
    }
  }

  function renderStationMatrix(data) {
    const tbody = document.getElementById('station-matrix-tbody');
    if (!tbody) return;
    tbody.innerHTML = (data.station_stats || []).map((s) => `
      <tr>
        <td class="py-3 pr-4">
          <p class="font-title text-ink font-semibold">${esc(s.station_name)}</p>
          <p class="text-[11px] text-ink-muted">${esc(s.jurisdiction_area)}</p>
        </td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-ink">${s.total_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums ${s.critical_cases > 0 ? 'text-danger-fg' : 'text-ink-muted'}">${s.critical_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-teal-accent">${s.active_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-success-fg">${s.resolved_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-ink">${s.avg_workload}</td>
        <td class="py-3 pl-4">
          <div class="flex items-center gap-2">
            <div class="w-20 h-1.5 rounded-full bg-surface-code overflow-hidden">
              <div class="h-full ${s.resolution_rate_pct >= 50 ? 'bg-emerald-accent' : 'bg-crimson-bright'} rounded-full" style="width: ${s.resolution_rate_pct}%;"></div>
            </div>
            <span class="font-mono text-[11px] tabular-nums text-ink">${s.resolution_rate_pct}%</span>
          </div>
        </td>
      </tr>
    `).join('');
  }

  function renderOfficerLoad(data) {
    const grid = document.getElementById('officer-load-grid');
    const badge = document.getElementById('officer-count-badge');
    const list = data.officer_load || [];
    if (badge) badge.textContent = `${list.length} Officers`;
    if (!grid) return;
    grid.innerHTML = list.map((o) => `
      <div class="p-3.5 rounded-xl bg-graphite border border-hairline">
        <div class="flex items-center justify-between gap-2 mb-1">
          <span class="font-body text-xs font-semibold text-ink">${esc(o.full_name)}</span>
          <span class="font-mono text-[11px] text-teal-accent">${esc(o.badge_number)}</span>
        </div>
        <p class="font-body text-xs text-ink-muted">${esc(o.station_name)} · <strong class="text-ink">${o.active_case_count} active</strong>, ${o.resolved_count} resolved</p>
      </div>
    `).join('');
  }

  function renderSlaMonitor(data) {
    const listEl = document.getElementById('sla-monitor-list');
    const badge = document.getElementById('sla-monitor-badge');
    const cases = data.overdue_cases || [];
    if (badge) badge.textContent = `${cases.length} Overdue`;
    if (!listEl) return;
    listEl.innerHTML = cases.map((c) => `
      <div class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <div class="flex items-center gap-2">
            <span class="font-mono text-xs text-ink">${esc(c.fir_number)}</span>
            <span class="px-2 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(c.severity_level)}">${esc(c.severity_level)}</span>
            <span class="font-mono text-[11px] text-ink-muted">${esc(c.status)}</span>
          </div>
          <p class="font-title text-sm text-ink mt-0.5">${esc(c.title)}</p>
          <p class="font-body text-xs text-ink-muted">${esc(c.ipc_bns_section)} · ${esc(c.station_name)} · ${esc(c.officer_name)}</p>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <div class="text-left sm:text-right">
            <p class="font-mono text-xs text-danger-fg tabular-nums">+${c.hours_overdue}h</p>
            <p class="font-mono text-[11px] text-ink-muted">${c.sla_hours}h SLA</p>
          </div>
          <button type="button" data-inspect-id="${c.report_id}" class="inspect-fir-btn px-3 py-1 rounded bg-crimson-tint border border-crimson/30 text-danger-fg font-label text-xs">Inspect</button>
        </div>
      </div>
    `).join('') || '<p class="py-4 text-success-fg text-xs">All open cases are within statutory SLA thresholds.</p>';
  }

  // ========================================================================
  // PAGE 3: FIR Directory (/reports)
  // ========================================================================
  function initReportsPage() {
    const stnFilter = document.getElementById('fir-station-filter');
    if (stnFilter) {
      stnFilter.innerHTML = '<option value="ALL">All Stations</option>' +
        state.meta.stations.map((s) => `<option value="${esc(s.station_name)}">${esc(s.station_name)}</option>`).join('');
    }
    const catFilter = document.getElementById('fir-category-filter');
    if (catFilter) {
      catFilter.innerHTML = '<option value="ALL">All Categories</option>' +
        state.meta.categories.map((c) => `<option value="${c.category_id}">${esc(c.category_name)}</option>`).join('');
    }
    const offFilter = document.getElementById('fir-officer-filter');
    if (offFilter) {
      offFilter.innerHTML = '<option value="ALL">All Investigating Officers</option>' +
        state.meta.officers.map((o) => `<option value="${o.officer_id}">${esc(o.full_name)} [${esc(o.badge_number)}]</option>`).join('');
    }
    const urlQ = new URLSearchParams(window.location.search).get('q');
    if (urlQ && document.getElementById('fir-search-input')) {
      document.getElementById('fir-search-input').value = urlQ;
    }

    ['fir-search-input', 'fir-status-filter', 'fir-severity-filter', 'fir-station-filter', 'fir-category-filter', 'fir-officer-filter', 'fir-reporter-filter', 'fir-suspect-filter', 'fir-sort-select', 'fir-date-from', 'fir-date-to'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(id.includes('input') || id.includes('reporter') || id.includes('suspect') ? 'input' : 'change', () => loadReportsTable());
    });
    document.querySelectorAll('.scope-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.getAttribute('data-scope') || 'all';
        document.querySelectorAll('.scope-pill').forEach((b) => {
          const active = b.getAttribute('data-scope') === state.scope;
          b.className = active
            ? 'scope-pill px-3 py-1 rounded bg-crimson text-white font-label text-[11px]'
            : 'scope-pill px-3 py-1 rounded bg-surface-well border border-hairline text-ink-muted font-label text-[11px] hover:text-ink';
        });
        loadReportsTable();
      });
    });
    document.getElementById('reset-filters-btn')?.addEventListener('click', () => {
      document.getElementById('fir-search-input').value = '';
      document.getElementById('fir-status-filter').value = 'ALL';
      document.getElementById('fir-severity-filter').value = 'ALL';
      document.getElementById('fir-station-filter').value = 'ALL';
      if (document.getElementById('fir-category-filter')) document.getElementById('fir-category-filter').value = 'ALL';
      if (document.getElementById('fir-officer-filter')) document.getElementById('fir-officer-filter').value = 'ALL';
      if (document.getElementById('fir-reporter-filter')) document.getElementById('fir-reporter-filter').value = '';
      if (document.getElementById('fir-suspect-filter')) document.getElementById('fir-suspect-filter').value = '';
      if (document.getElementById('fir-sort-select')) document.getElementById('fir-sort-select').value = 'newest';
      document.getElementById('fir-date-from').value = '';
      document.getElementById('fir-date-to').value = '';
      state.scope = 'all';
      loadReportsTable();
    });
    document.getElementById('refresh-workspace-btn')?.addEventListener('click', loadReportsTable);
    return loadReportsTable();
  }

  async function loadReportsTable() {
    const params = new URLSearchParams({
      q: (document.getElementById('fir-search-input')?.value || '').trim(),
      status: document.getElementById('fir-status-filter')?.value || 'ALL',
      severity: document.getElementById('fir-severity-filter')?.value || 'ALL',
      station: document.getElementById('fir-station-filter')?.value || 'ALL',
      category: document.getElementById('fir-category-filter')?.value || 'ALL',
      officer: document.getElementById('fir-officer-filter')?.value || 'ALL',
      reporter: (document.getElementById('fir-reporter-filter')?.value || '').trim(),
      suspect: (document.getElementById('fir-suspect-filter')?.value || '').trim(),
      sort: document.getElementById('fir-sort-select')?.value || 'newest',
      scope: state.scope,
      date_from: document.getElementById('fir-date-from')?.value || '',
      date_to: document.getElementById('fir-date-to')?.value || '',
    });
    const data = await apiFetch(`/api/reports?${params.toString()}`);
    state.reports = data.reports || [];
    const countEl = document.getElementById('fir-record-count');
    if (countEl) countEl.innerHTML = `Showing ${state.reports.length} records via <span class="text-teal-accent">vw_full_fir_summary</span>`;
    const tbody = document.getElementById('fir-workspace-tbody');
    if (!tbody) return;
    if (state.reports.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-10 text-center text-ink-muted">No matching crime reports found.</td></tr>';
      return;
    }
    const role = state.user?.role || 'citizen';
    tbody.innerHTML = state.reports.map((r) => {
      const overdueTag = r.hours_overdue > 0
        ? `<span class="font-mono text-[11px] text-danger-fg">+${r.hours_overdue}h SLA</span>`
        : `<span class="font-mono text-[11px] text-ink-muted">P${r.priority_score}</span>`;
      const officerLabel = r.officer_name
        ? `<span class="text-ink">${esc(r.officer_name)}</span> <span class="font-mono text-[11px] text-ink-muted">[${esc(r.badge_number)}]</span>`
        : '<span class="text-amber-accent font-label text-xs">Unassigned</span>';
      const canEdit = role === 'admin' || role === 'officer' || (role === 'citizen' && Number(r.reporter_id) === Number(state.user?.user_id) && r.status === 'Pending');
      const canDelete = role === 'admin';
      return `
        <tr class="hover:bg-graphite-hover transition-colors">
          <td class="py-3 pr-4">
            <div class="flex flex-col gap-1">
              <span class="font-mono text-xs text-ink font-semibold">${esc(r.fir_number)}</span>
              <div class="flex items-center gap-1.5"><span class="px-1.5 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(r.severity_level)}">${esc(r.severity_level)}</span>${overdueTag}</div>
            </div>
          </td>
          <td class="py-3 px-2"><p class="font-title text-ink font-medium">${esc(r.title)}</p><p class="font-mono text-[11px] text-ink-muted">${esc(r.location_address)} · ${r.evidence_count} evidence · ${r.person_count} persons</p></td>
          <td class="py-3 px-2 text-ink-muted"><p class="font-semibold text-ink">${esc(r.category_name)}</p><p class="font-mono text-[11px]">${esc(r.ipc_bns_section)}</p></td>
          <td class="py-3 px-2 text-ink-muted">${esc(r.station_name)}</td>
          <td class="py-3 px-2 text-ink-muted">${officerLabel}</td>
          <td class="py-3 px-2"><span class="inline-block px-2 py-0.5 rounded font-label text-[11px] ${statusBadgeClass(r.status)}">${esc(r.status)}</span></td>
          <td class="py-3 pl-4 text-right whitespace-nowrap space-x-1">
            <button type="button" data-inspect-id="${r.report_id}" class="inspect-fir-btn px-2.5 py-1 rounded bg-graphite-elevated border border-hairline text-ink font-label text-[11px] hover:border-crimson">Dossier</button>
            ${canEdit ? `<button type="button" data-edit-fir="${r.report_id}" class="px-2.5 py-1 rounded border border-hairline text-teal-accent font-label text-[11px] hover:border-teal-accent">Edit</button>` : ''}
            <a href="/reports/${r.report_id}/print" target="_blank" class="px-2.5 py-1 rounded border border-hairline text-ink-muted font-label text-[11px] hover:text-ink">Print</a>
            ${canDelete ? `<button type="button" data-delete-fir="${r.report_id}" data-fir-num="${esc(r.fir_number)}" class="px-2 py-1 rounded bg-crimson-tint border border-crimson/30 text-danger-fg font-label text-[11px]">Del</button>` : ''}
          </td>
        </tr>`;
    }).join('');
  }

  // ========================================================================
  // PAGE 4: File New FIR (/file-fir)
  // ========================================================================
  function initFileFirPage() {
    const catSel = document.getElementById('new-fir-category');
    if (catSel) {
      catSel.innerHTML = state.meta.categories.map((c) => `<option value="${c.category_id}">${esc(c.category_name)} (${esc(c.ipc_bns_section)} · ${esc(c.severity_level)})</option>`).join('');
    }
    const stnSel = document.getElementById('new-fir-station');
    if (stnSel) {
      stnSel.innerHTML = state.meta.stations.map((s) => `<option value="${s.station_id}">${esc(s.station_name)}</option>`).join('');
    }
    const offSel = document.getElementById('new-fir-officer');
    if (offSel) {
      offSel.innerHTML = '<option value="">-- Leave Pending (Unassigned) --</option>' + state.meta.officers.map((o) => `<option value="${o.officer_id}">${esc(o.full_name)} [${esc(o.badge_number)}] · ${esc(o.station_name)}</option>`).join('');
    }

    const fileInput = document.getElementById('new-fir-ev-file');
    const dropzone = document.getElementById('fir-dropzone');
    const dzLabel = document.getElementById('fir-dropzone-label');
    if (fileInput && dropzone && dzLabel) {
      fileInput.addEventListener('change', () => {
        const count = fileInput.files?.length || 0;
        dzLabel.textContent = count > 0 ? `Attached ${count} file(s): ${Array.from(fileInput.files).map((f) => f.name).join(', ')}` : 'Drag & drop photos, documents or PDFs here, or click to browse';
      });
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('border-crimson-bright'); });
      dropzone.addEventListener('dragleave', () => { dropzone.classList.remove('border-crimson-bright'); });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('border-crimson-bright');
        if (e.dataTransfer.files.length) {
          fileInput.files = e.dataTransfer.files;
          dzLabel.textContent = `Attached ${e.dataTransfer.files.length} file(s): ${Array.from(e.dataTransfer.files).map((f) => f.name).join(', ')}`;
        }
      });
    }

    document.getElementById('page-file-fir-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      globalThis.SentinelExtra?.syncIntakePersonsJson?.();
      try {
        const data = await apiFetch('/api/reports', { method: 'POST', body: new FormData(e.target) });
        const rep = data.report;
        showToast(`Filed ${rep.fir_number} successfully`, 'success');
        e.target.reset();
        globalThis.SentinelExtra?.resetIntakeExtras?.();
        if (dzLabel) dzLabel.textContent = 'Drag & drop photos, documents or PDFs here, or click to browse';

        const receipt = document.getElementById('filed-fir-receipt');
        if (receipt) {
          receipt.classList.remove('hidden');
          document.getElementById('receipt-fir-number').textContent = rep.fir_number;
          document.getElementById('receipt-fir-title').textContent = `${rep.title} · ${rep.station_name}`;
          document.getElementById('receipt-print-link').href = `/reports/${rep.report_id}/print`;
          document.getElementById('receipt-inspect-btn').onclick = () => openDossierById(rep.report_id);
        }
        await Promise.all([loadNotifications(), populateDocumentFirSelectors()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  // ========================================================================
  // PAGE 5: Investigation & Evidence Workbench (/workbench)
  // ========================================================================
  function initWorkbenchPage() {
    document.getElementById('wb-switch-officer-btn')?.addEventListener('click', () => switchPersona(2));
    document.getElementById('wb-queue-search')?.addEventListener('input', renderWorkbenchQueue);

    const offSel = document.getElementById('wb-officer-select');
    if (offSel) {
      offSel.innerHTML = '<option value="">-- Unassigned --</option>' + state.meta.officers.map((o) =>
        `<option value="${o.officer_id}">${esc(o.full_name)} [${esc(o.badge_number)}] · Load ${o.active_case_count}</option>`
      ).join('');
    }

    document.getElementById('wb-status-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.workbenchReportId) return;
      try {
        const updated = await apiFetch(`/api/reports/${state.workbenchReportId}/status`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: document.getElementById('wb-status-select').value,
            assigned_officer_id: document.getElementById('wb-officer-select').value || null,
            remarks: document.getElementById('wb-remarks-input').value.trim(),
          }),
        });
        document.getElementById('wb-remarks-input').value = '';
        showToast('Case updated & SQL triggers executed', 'success');
        await Promise.all([loadSessionAndMeta(), loadWorkbenchQueue(state.workbenchReportId), loadNotifications()]);
        renderWorkbenchCase(updated);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('wb-person-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.workbenchReportId) return;
      try {
        await apiFetch(`/api/reports/${state.workbenchReportId}/persons`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            person_type: document.getElementById('wb-person-type').value,
            full_name: document.getElementById('wb-person-name').value.trim(),
            age: document.getElementById('wb-person-age').value,
            custody_status: document.getElementById('wb-person-custody').value,
            identifying_marks: document.getElementById('wb-person-marks').value.trim(),
            statement_or_notes: document.getElementById('wb-person-notes').value.trim(),
          }),
        });
        e.target.reset();
        showToast('Person registered in suspects_and_witnesses', 'success');
        await selectWorkbenchCase(state.workbenchReportId);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('wb-evidence-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.workbenchReportId) return;
      try {
        await apiFetch(`/api/reports/${state.workbenchReportId}/evidence`, { method: 'POST', body: new FormData(e.target) });
        e.target.reset();
        showToast('Evidence uploaded, SHA-256 sealed, custody log initialized', 'success');
        await Promise.all([selectWorkbenchCase(state.workbenchReportId), loadNotifications()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('wb-custody-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const evId = document.getElementById('wb-custody-ev-id').value;
        await apiFetch(`/api/evidence/${evId}/custody`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: document.getElementById('wb-custody-action').value,
            previous_custodian: document.getElementById('wb-custody-prev-custodian')?.value.trim() || undefined,
            new_custodian: document.getElementById('wb-custody-new-custodian')?.value.trim() || undefined,
            remarks: document.getElementById('wb-custody-remarks').value.trim(),
          }),
        });
        document.getElementById('wb-custody-remarks').value = '';
        if (document.getElementById('wb-custody-prev-custodian')) document.getElementById('wb-custody-prev-custodian').value = '';
        if (document.getElementById('wb-custody-new-custodian')) document.getElementById('wb-custody-new-custodian').value = '';
        showToast('Chain of custody action logged', 'success');
        await selectWorkbenchCase(state.workbenchReportId);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    return loadWorkbenchQueue();
  }

  async function loadWorkbenchQueue(keepId = null) {
    const data = await apiFetch('/api/reports');
    state.reports = data.reports || [];
    renderWorkbenchQueue();
    const targetId = keepId || (state.reports[0] ? state.reports[0].report_id : null);
    if (targetId) await selectWorkbenchCase(targetId);
  }

  function renderWorkbenchQueue() {
    const qEl = document.getElementById('wb-case-queue');
    const cEl = document.getElementById('wb-queue-count');
    const q = (document.getElementById('wb-queue-search')?.value || '').trim().toLowerCase();
    const list = state.reports.filter((r) => !q || (`${r.fir_number} ${r.title}`).toLowerCase().includes(q));
    if (cEl) cEl.textContent = `${list.length} cases`;
    if (!qEl) return;
    qEl.innerHTML = list.map((r) => {
      const active = r.report_id === state.workbenchReportId;
      return `
        <button type="button" data-wb-case="${r.report_id}" class="w-full text-left p-2.5 rounded-lg border transition-colors ${active ? 'border-crimson-bright bg-crimson-tint' : 'border-hairline bg-surface-well hover:border-crimson/50'}">
          <div class="flex items-center justify-between gap-1">
            <span class="font-mono text-[11px] text-ink">${esc(r.fir_number)}</span>
            <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${statusBadgeClass(r.status)}">${esc(r.status)}</span>
          </div>
          <p class="font-title text-xs text-ink truncate mt-0.5">${esc(r.title)}</p>
        </button>`;
    }).join('') || '<p class="text-xs text-ink-muted py-4 text-center">No cases available in queue.</p>';
    qEl.querySelectorAll('[data-wb-case]').forEach((b) => {
      b.addEventListener('click', () => selectWorkbenchCase(Number(b.getAttribute('data-wb-case'))));
    });
  }

  async function selectWorkbenchCase(reportId) {
    state.workbenchReportId = reportId;
    renderWorkbenchQueue();
    const d = await apiFetch(`/api/reports/${reportId}`);
    renderWorkbenchCase(d);
  }

  function renderWorkbenchCase(d) {
    const r = d.report;
    const isCitizen = state.user?.role === 'citizen';
    document.getElementById('wb-fir-meta').textContent = `${r.fir_number} · ${r.severity_level} · ${r.ipc_bns_section} · ${r.station_name}`;
    document.getElementById('wb-fir-title').textContent = r.title;
    document.getElementById('wb-fir-desc').textContent = r.description;
    const sb = document.getElementById('wb-fir-status-badge');
    sb.textContent = r.status;
    sb.className = `px-2.5 py-1 rounded font-label text-xs ${statusBadgeClass(r.status)}`;
    document.getElementById('wb-print-link').href = `/reports/${r.report_id}/print`;
    document.getElementById('wb-status-select').value = r.status;
    document.getElementById('wb-officer-select').value = r.assigned_officer_id || '';

    document.getElementById('wb-status-form')?.classList.toggle('hidden', isCitizen);
    document.getElementById('wb-person-form')?.classList.toggle('hidden', isCitizen);

    document.getElementById('wb-persons-list').innerHTML = (d.persons || []).map((p) => `
      <div class="p-2.5 rounded border border-hairline bg-surface-well flex justify-between text-xs">
        <span class="text-ink"><strong class="text-ink">${esc(p.person_type)}: ${esc(p.full_name)}</strong> (${esc(p.identifying_marks || 'No marks')}) — ${esc(p.statement_or_notes || '')}</span>
        <span class="font-mono px-2 py-0.5 rounded bg-graphite text-ink-muted shrink-0">${esc(p.custody_status)}</span>
      </div>`).join('') || '<p class="text-xs text-ink-muted">No suspects/witnesses recorded yet.</p>';

    document.getElementById('wb-evidence-list').innerHTML = (d.evidence || []).map((ev) => {
      const isImg = (ev.mime_type || '').startsWith('image/');
      const fileUrl = `/static/${ev.file_path}`;
      return `
        <div class="p-3 rounded border border-hairline bg-surface-well flex flex-col sm:flex-row justify-between gap-3">
          <div class="flex gap-3">
            ${isImg ? `<button type="button" class="open-lightbox-btn w-20 h-16 rounded overflow-hidden border border-hairline shrink-0" data-img="${esc(fileUrl)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)}" data-hash="${esc(ev.sha256_hash)}"><img src="${esc(fileUrl)}" class="w-full h-full object-cover" alt="${esc(ev.title)}"></button>` : ''}
            <div class="text-xs space-y-0.5">
              <p class="font-semibold text-ink">#${ev.evidence_id} · ${esc(ev.title)} (${esc(ev.evidence_type)})</p>
              <p class="font-mono text-[11px] text-teal-accent break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
            </div>
          </div>
          <div class="flex sm:flex-col items-end justify-between gap-1 shrink-0">
            <button type="button" data-verify-ev="${ev.evidence_id}" class="verify-ev-btn px-2.5 py-1 rounded bg-emerald-container text-on-emerald-container font-label text-[11px]">Verify Integrity Hash</button>
            <span id="ev-verify-status-${ev.evidence_id}" class="font-mono text-[11px]"></span>
          </div>
        </div>`;
    }).join('') || '<p class="text-xs text-ink-muted">No evidence uploaded yet.</p>';

    const custForm = document.getElementById('wb-custody-form');
    if (custForm) {
      custForm.classList.toggle('hidden', isCitizen || !(d.evidence && d.evidence.length > 0));
      document.getElementById('wb-custody-ev-id').innerHTML = (d.evidence || []).map((ev) => `<option value="${ev.evidence_id}">#${ev.evidence_id} · ${esc(ev.title)}</option>`).join('');
    }

    const invHtml = (d.investigation_logs || []).map((l) => `<div class="p-2.5 rounded border border-hairline bg-surface-well text-xs flex justify-between gap-2"><span class="text-ink"><strong class="text-ink">${esc(l.action_taken)}</strong> (${esc(l.previous_status || 'NEW')} &rarr; ${esc(l.new_status)}) · ${esc(l.remarks || '')}</span><span class="font-mono text-ink-muted shrink-0">${esc(l.updated_at)}</span></div>`).join('');
    const custHtml = (d.custody_logs || []).map((c) => `<div class="p-2.5 rounded border border-teal-accent/30 bg-teal-container text-xs flex justify-between gap-2"><span class="text-ink"><strong class="text-on-teal-container">Custody: ${esc(c.action)}</strong> — ${esc(c.evidence_title)} (${esc(c.handler_name || 'System')}) · ${esc(c.remarks || '')}</span><span class="font-mono text-ink-muted shrink-0">${esc(c.logged_at)}</span></div>`).join('');
    document.getElementById('wb-logs-list').innerHTML = (invHtml + custHtml) || '<p class="text-xs text-ink-muted">No audit logs yet.</p>';
    globalThis.SentinelExtra?.renderWorkbenchExtras?.(d);
  }

  // ========================================================================
  // PAGE 6: Editable SQL Database Manager (/db-manager)
  // ========================================================================
  function initDbManagerPage() {
    document.getElementById('crud-table-select')?.addEventListener('change', (e) => loadCrudTableData(e.target.value));
    document.getElementById('crud-search-input')?.addEventListener('input', () => loadCrudTableData(state.activeCrudTable));
    document.getElementById('crud-refresh-btn')?.addEventListener('click', () => loadCrudTableData(state.activeCrudTable));
    document.getElementById('crud-add-row-btn')?.addEventListener('click', () => openCrudRowModal(null));

    document.addEventListener('click', async (e) => {
      const crudTab = e.target.closest('[data-crud-tab]');
      if (crudTab) { loadCrudTableData(crudTab.getAttribute('data-crud-tab')); return; }
      const editBtn = e.target.closest('[data-crud-edit]');
      if (editBtn) { openCrudRowModal(editBtn.getAttribute('data-crud-edit')); return; }
      const delBtn = e.target.closest('[data-crud-delete]');
      if (delBtn) {
        const pkId = delBtn.getAttribute('data-crud-delete');
        const tname = state.activeCrudTable;
        if (!confirm(`Delete row #${pkId} from ${tname}?`)) return;
        try {
          await apiFetch(`/api/admin/table/${tname}/${pkId}`, { method: 'DELETE' });
          showToast(`Deleted #${pkId} from ${tname}`, 'success');
          await loadCrudRegistry();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    document.getElementById('crud-row-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {};
      document.querySelectorAll('[data-crud-field]').forEach((el) => { payload[el.getAttribute('data-crud-field')] = el.value; });
      const tname = state.activeCrudTable;
      const isEdit = state.crudEditingId !== null;
      try {
        const res = await apiFetch(isEdit ? `/api/admin/table/${tname}/${state.crudEditingId}` : `/api/admin/table/${tname}`, {
          method: isEdit ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        showToast(res.message || 'Committed to database', 'success');
        document.getElementById('crud-row-modal')?.classList.add('hidden');
        await Promise.all([loadCrudRegistry(), loadSessionAndMeta()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    return loadCrudRegistry();
  }

  async function loadCrudRegistry() {
    const data = await apiFetch('/api/admin/tables');
    state.crudTables = data.tables || [];
    if (!state.crudTables.some((t) => t.name === state.activeCrudTable)) {
      state.activeCrudTable = 'crime_reports';
    }
    await loadCrudTableData(state.activeCrudTable);
  }

  function renderCrudTableSelectors() {
    const sel = document.getElementById('crud-table-select');
    const tabs = document.getElementById('crud-table-tabs');
    if (sel) {
      sel.innerHTML = state.crudTables.map((t) => `<option value="${esc(t.name)}" ${t.name === state.activeCrudTable ? 'selected' : ''}>${esc(t.name)} (${t.row_count})</option>`).join('');
    }
    if (tabs) {
      tabs.innerHTML = state.crudTables.map((t) => {
        const active = t.name === state.activeCrudTable;
        return `<button type="button" data-crud-tab="${esc(t.name)}" class="px-2.5 py-1 rounded font-mono text-[11px] transition-colors ${active ? 'bg-crimson text-white' : 'bg-surface-well border border-hairline text-ink-muted hover:text-ink'}">${esc(t.name)} (${t.row_count})</button>`;
      }).join('');
    }
  }

  async function loadCrudTableData(tableName) {
    state.activeCrudTable = tableName;
    const q = (document.getElementById('crud-search-input')?.value || '').trim();
    const data = await apiFetch(`/api/admin/table/${tableName}${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    state.crudTablePayload = data;
    renderCrudTableSelectors();
    const thead = document.getElementById('crud-grid-thead');
    const tbody = document.getElementById('crud-grid-tbody');
    const summary = document.getElementById('crud-row-summary');
    const cols = data.columns || [];
    const rows = data.rows || [];
    const pk = data.pk;
    if (summary) summary.textContent = `Table: ${data.table} · PK: ${pk} · ${rows.length} rows`;
    if (thead) thead.innerHTML = `<tr>${cols.map((c) => `<th class="px-3 py-2 whitespace-nowrap">${esc(c.name)}${c.pk ? ' [PK]' : ''}${c.type === 'fk' ? ' [FK]' : ''}</th>`).join('')}<th class="px-3 py-2 text-right whitespace-nowrap">ACTIONS</th></tr>`;
    if (tbody) {
      tbody.innerHTML = rows.length === 0
        ? `<tr><td colspan="${cols.length + 1}" class="px-4 py-8 text-center text-ink-muted">No rows match in ${esc(data.table)}.</td></tr>`
        : rows.map((row) => {
          const pkVal = row[pk];
          const cells = cols.map((c) => {
            let v = row[c.name];
            if (c.type === 'password' && v) v = '••••••••';
            if (v === null || v === undefined) return '<td class="px-3 py-2 font-mono text-ink-dim italic">NULL</td>';
            const s = String(v);
            return `<td class="px-3 py-2 max-w-[220px] truncate font-mono" title="${esc(s)}">${esc(s.length > 44 ? s.slice(0, 44) + '…' : s)}</td>`;
          }).join('');
          return `<tr class="cursor-pointer">${cells}<td class="px-3 py-2 text-right whitespace-nowrap space-x-1"><button type="button" data-crud-edit="${pkVal}" class="px-2 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Edit</button><button type="button" data-crud-delete="${pkVal}" class="px-2 py-1 rounded bg-crimson-tint border border-crimson/30 text-danger-fg font-label text-[11px]">Delete</button></td></tr>`;
        }).join('');
    }
  }

  function openCrudRowModal(pkId = null) {
    const payload = state.crudTablePayload;
    if (!payload) return;
    state.crudEditingId = pkId;
    const isEdit = pkId !== null;
    const rowObj = isEdit ? (payload.rows || []).find((r) => String(r[payload.pk]) === String(pkId)) : null;

    document.getElementById('crud-modal-subtitle').textContent = `${payload.table.toUpperCase()} · ${isEdit ? `EDIT ${payload.pk} = ${pkId}` : 'INSERT NEW ROW'}`;
    document.getElementById('crud-modal-title').textContent = isEdit ? `Edit ${payload.table} #${pkId}` : `Add Row to ${payload.table}`;

    const fieldsEl = document.getElementById('crud-form-fields');
    fieldsEl.innerHTML = (payload.columns || []).filter((c) => c.editable !== false).map((c) => {
      const val = isEdit && rowObj ? rowObj[c.name] : (c.default !== undefined ? c.default : '');
      const label = `${c.label || c.name}${c.required ? ' *' : ''}${c.type === 'fk' ? ` (FK → ${c.fk_table})` : ''}`;
      if (c.type === 'fk' || c.type === 'enum' || c.type === 'boolean') {
        let optsHtml = c.nullable ? `<option value="" ${val === null || val === '' ? 'selected' : ''}>-- NULL --</option>` : '';
        (c.options || []).forEach((opt) => {
          const ov = typeof opt === 'object' ? opt.value : opt;
          const ol = typeof opt === 'object' ? opt.label : (c.type === 'boolean' ? (opt === 1 ? '1 (True)' : '0 (False)') : opt);
          optsHtml += `<option value="${esc(ov)}" ${String(val) === String(ov) ? 'selected' : ''}>${esc(ol)}</option>`;
        });
        return `<div><label class="block font-label text-[11px] text-ink-muted mb-1">${esc(label)}</label><select data-crud-field="${esc(c.name)}" class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 font-mono text-xs">${optsHtml}</select></div>`;
      }
      if (c.type === 'textarea') {
        return `<div class="sm:col-span-2"><label class="block font-label text-[11px] text-ink-muted mb-1">${esc(label)}</label><textarea data-crud-field="${esc(c.name)}" rows="2" class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 text-xs">${esc(val ?? '')}</textarea></div>`;
      }
      const it = c.type === 'password' ? 'password' : (c.type === 'integer' || c.type === 'real' ? 'number' : (c.type === 'email' ? 'email' : 'text'));
      const ph = isEdit && c.type === 'password' ? 'Leave blank to keep existing hash' : '';
      return `<div><label class="block font-label text-[11px] text-ink-muted mb-1">${esc(label)}</label><input data-crud-field="${esc(c.name)}" type="${it}" ${c.type === 'real' ? 'step="any"' : ''} value="${esc(isEdit && c.type === 'password' ? '' : (val ?? ''))}" placeholder="${esc(ph)}" class="w-full rounded border border-hairline bg-surface-well text-ink px-2.5 py-1.5 font-mono text-xs"></div>`;
    }).join('');
    document.getElementById('crud-row-modal')?.classList.remove('hidden');
  }

  // ========================================================================
  // PAGE 7: Live SQL Console & ER Schema (/sql-console)
  // ========================================================================
  const sqlPresets = {
    sla: "SELECT fir_number, title, severity_level, sla_hours, hours_elapsed, hours_overdue, station_name\nFROM vw_overdue_sla_cases\nORDER BY hours_overdue DESC;",
    dossier: "SELECT cr.fir_number, cr.title, cc.ipc_bns_section, ps.station_name, COALESCE(u.full_name, 'Unassigned') AS officer\nFROM crime_reports cr\nJOIN crime_categories cc ON cr.category_id = cc.category_id\nJOIN police_stations ps ON cr.station_id = ps.station_id\nLEFT JOIN officers o ON cr.assigned_officer_id = o.officer_id\nLEFT JOIN users u ON o.user_id = u.user_id\nORDER BY cr.report_id DESC;",
    station: "SELECT station_name, total_cases, critical_cases, active_cases, resolved_cases, avg_workload, resolution_rate_pct\nFROM vw_station_performance_analytics;",
    audit: "SELECT il.log_id, cr.fir_number, il.previous_status, il.new_status, il.action_taken, il.remarks, il.updated_at\nFROM investigation_logs il\nJOIN crime_reports cr ON il.report_id = cr.report_id\nORDER BY il.log_id DESC;",
    custody: "SELECT c.custody_id, c.evidence_id, e.title, c.handled_by_officer_id, c.action, c.remarks, c.logged_at\nFROM chain_of_custody_logs c\nJOIN evidence e ON c.evidence_id = e.evidence_id\nORDER BY c.custody_id DESC;",
    officer: "SELECT o.officer_id, u.full_name, o.badge_number, ps.station_name, o.active_case_count\nFROM officers o\nJOIN users u ON o.user_id = u.user_id\nJOIN police_stations ps ON o.station_id = ps.station_id\nORDER BY o.active_case_count DESC;",
    documents: "SELECT d.document_id, d.original_filename, d.file_extension, d.file_size_kb, d.verification_status, d.document_category, d.crime_report_id, d.created_at\nFROM documents d\nORDER BY d.document_id DESC;",
  };

  async function initSqlConsolePage() {
    document.querySelectorAll('.sql-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-sql-preset');
        if (!sqlPresets[key]) return;
        document.querySelectorAll('.sql-preset-btn').forEach((b) => {
          b.className = 'sql-preset-btn px-3 py-1 rounded bg-surface-well text-ink-muted border border-hairline font-label text-[11px]';
        });
        btn.className = 'sql-preset-btn px-3 py-1 rounded bg-crimson text-white font-label text-[11px]';
        document.getElementById('sql-query-input').value = sqlPresets[key];
        executeSqlQuery();
      });
    });
    document.getElementById('execute-sql-btn')?.addEventListener('click', executeSqlQuery);
    document.getElementById('sql-output')?.addEventListener('click', (e) => {
      const tr = e.target.closest('tbody tr');
      if (!tr) return;
      document.querySelectorAll('#sql-output tbody tr.is-selected').forEach((el) => {
        if (el !== tr) el.classList.remove('is-selected');
      });
      tr.classList.toggle('is-selected');
    });

    const analytics = await apiFetch('/api/analytics');
    const counts = analytics.table_counts || {};
    document.querySelectorAll('[data-table-count]').forEach((el) => {
      const t = el.getAttribute('data-table-count');
      if (counts[t] !== undefined) el.textContent = `${counts[t]}${t === 'investigation_logs' ? ' rows · 4 Triggers' : ' rows'}`;
    });
    await executeSqlQuery();
  }

  async function executeSqlQuery() {
    const input = document.getElementById('sql-query-input');
    const output = document.getElementById('sql-output');
    const status = document.getElementById('sql-status-label');
    if (!input || !output) return;
    try {
      const data = await apiFetch('/api/sql/query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sql: input.value }),
      });
      if (status) status.textContent = `Returned ${data.row_count} rows in ${data.elapsed_ms}ms · PRAGMA query_only = ON`;
      if (!data.columns?.length) { output.textContent = `Query executed in ${data.elapsed_ms}ms.`; return; }
      const head = data.columns.map((c) => `<th>${esc(c)}</th>`).join('');
      const rows = data.rows.map((r) => `<tr class="cursor-pointer">${r.map((cell) => `<td>${esc(cell === null ? 'NULL' : cell)}</td>`).join('')}</tr>`).join('');
      output.innerHTML = `<table class="sql-result-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
    } catch (err) {
      if (status) status.textContent = 'Query rejected';
      output.innerHTML = `<span class="text-danger-fg">${esc(err.message)}</span>`;
    }
  }

  function renderSqlStream(items) {
    const list = document.getElementById('sql-stream-list');
    const badge = document.getElementById('sql-stream-badge');
    if (!list || !items?.length) return;
    if (badge) badge.textContent = `${items[0].elapsed_ms}ms · ${items[0].row_count} rows`;
    list.innerHTML = items.slice(0, 6).map((it) => `
      <div class="p-2.5 rounded-lg bg-surface-well border border-hairline">
        <div class="flex items-center justify-between text-[10.5px] font-mono mb-1">
          <span class="text-teal-accent font-semibold">${esc(it.label)}</span>
          <span class="text-ink-muted">${it.elapsed_ms}ms · ${it.row_count} rows · ${esc(it.timestamp)}</span>
        </div>
        <pre class="font-mono text-[11px] text-ink whitespace-pre-wrap break-all">${esc(it.sql)}</pre>
      </div>
    `).join('');
  }

  // ========================================================================
  // FLOATING DOCUMENT INTELLIGENCE WORKSPACE (Persistent on Authenticated Pages)
  // ========================================================================
  function setDocWidgetOpen(open, tab = null) {
    const collapsed = document.getElementById('doc-widget-collapsed');
    const expanded = document.getElementById('doc-widget-expanded');
    if (!collapsed || !expanded) return;

    state.docWidgetOpen = open;
    if (open) {
      collapsed.classList.add('hidden');
      expanded.classList.remove('hidden');
      if (tab) switchDocTab(tab);
      else switchDocTab(state.activeDocTab || 'upload');
      populateDocumentFirSelectors();
      loadDocuments();
    } else {
      expanded.classList.add('hidden');
      collapsed.classList.remove('hidden');
    }
  }

  function switchDocTab(tabName) {
    state.activeDocTab = tabName;
    document.querySelectorAll('.doc-tab-btn').forEach((btn) => {
      const active = btn.getAttribute('data-doc-tab') === tabName;
      btn.className = active
        ? 'doc-tab-btn py-2.5 px-1 border-b-2 border-crimson-bright text-ink font-semibold truncate'
        : 'doc-tab-btn py-2.5 px-1 border-b-2 border-transparent text-ink-muted hover:text-ink truncate';
    });
    ['upload', 'documents', 'analysis', 'verify'].forEach((t) => {
      document.getElementById(`doc-panel-${t}`)?.classList.toggle('hidden', t !== tabName);
    });
  }

  async function populateDocumentFirSelectors() {
    if (!state.user || PAGE === 'login') return;
    try {
      const data = await apiFetch('/api/reports');
      const reports = data.reports || [];
      state.accessibleReports = reports;
      const uploadSel = document.getElementById('doc-upload-fir-select');
      const opts = '<option value="">-- Standalone Document (No FIR Linked) --</option>' +
        reports.map((r) => `<option value="${r.report_id}">${esc(r.fir_number)} · ${esc(r.title.slice(0, 32))}</option>`).join('');
      if (uploadSel) uploadSel.innerHTML = opts;
      renderDocumentList();
    } catch {
      // Ignore if unable to populate
    }
  }

  async function loadDocuments() {
    if (!state.user || PAGE === 'login') return;
    try {
      const q = (document.getElementById('doc-list-search')?.value || '').trim();
      const data = await apiFetch(`/api/documents${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      state.documents = data.documents || [];
      if (data.max_upload_mb) {
        state.maxUploadMb = data.max_upload_mb;
        const maxEl = document.getElementById('doc-max-mb-label');
        if (maxEl) maxEl.textContent = String(data.max_upload_mb);
      }

      const subCount = document.getElementById('doc-widget-subcount');
      if (subCount) subCount.textContent = `${state.documents.length} sealed file${state.documents.length === 1 ? '' : 's'}`;

      renderDocumentList();
      renderDocumentSelectors();
    } catch {
      // Ignore
    }
  }

  function renderDocumentSelectors() {
    const aSel = document.getElementById('doc-analysis-select');
    const vSel = document.getElementById('doc-verify-select');
    const opts = '<option value="">Select a document...</option>' +
      state.documents.map((d) => `<option value="${d.document_id}">#${d.document_id} · ${esc(d.original_filename)} (${d.file_size_kb} KB)</option>`).join('');

    if (aSel) {
      const prev = state.selectedAnalysisDocId || aSel.value;
      aSel.innerHTML = opts;
      if (prev && state.documents.some((d) => String(d.document_id) === String(prev))) aSel.value = prev;
    }
    if (vSel) {
      const prev = state.selectedVerifyDocId || vSel.value;
      vSel.innerHTML = opts;
      if (prev && state.documents.some((d) => String(d.document_id) === String(prev))) vSel.value = prev;
    }
  }

  function renderDocumentList() {
    const container = document.getElementById('doc-list-container');
    if (!container) return;
    if (state.documents.length === 0) {
      container.innerHTML = '<div class="rounded-lg border border-hairline bg-surface-card p-4 text-center text-xs text-ink-muted">No documents found. Upload a file in the Upload tab.</div>';
      return;
    }

    const firOptsBase = (state.accessibleReports || []).map((r) => ({
      report_id: r.report_id,
      label: `${r.fir_number} · ${r.title.slice(0, 26)}`,
    }));

    container.innerHTML = state.documents.map((d) => {
      const canDelete = state.user && (state.user.role === 'admin' || Number(d.uploader_id) === Number(state.user.user_id));
      const firSelectHtml = '<option value="">-- Select FIR --</option>' + firOptsBase.map((r) =>
        `<option value="${r.report_id}" ${Number(d.crime_report_id) === Number(r.report_id) ? 'selected' : ''}>${esc(r.label)}</option>`
      ).join('');
      return `
        <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-2">
          <div class="flex items-start justify-between gap-2">
            <div class="min-w-0">
              <p class="font-title text-xs font-semibold text-ink truncate" title="${esc(d.original_filename)}">${esc(d.original_filename)}</p>
              <p class="font-mono text-[10px] text-ink-muted">${esc(d.file_extension.toUpperCase())} · ${d.file_size_kb} KB · ${esc(d.created_at)}</p>
              <p class="font-mono text-[10px] text-ink-dim">By ${esc(d.uploader_name)} ${d.fir_number ? `· <span class="text-teal-accent">${esc(d.fir_number)}</span>` : '· Unlinked'}</p>
            </div>
            <span class="px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${verificationBadgeClass(d.verification_status)}">${esc(d.verification_status)}</span>
          </div>
          <div class="flex flex-wrap items-center gap-1 pt-1 border-t border-hairline/70">
            <button type="button" data-doc-preview="${d.document_id}" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-ink hover:bg-graphite-hover">Preview</button>
            <a href="/api/documents/${d.document_id}/download" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-ink hover:bg-graphite-hover">Download</a>
            <button type="button" data-doc-analyze="${d.document_id}" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-teal-fg hover:underline">Analyze</button>
            <button type="button" data-doc-verify="${d.document_id}" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-success-fg hover:underline">Verify</button>
            <button type="button" data-doc-meta="${d.document_id}" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-ink-muted hover:text-ink">Metadata</button>
            <button type="button" data-doc-toggle-link="${d.document_id}" class="px-2 py-1 rounded bg-surface-well border border-hairline text-[10.5px] text-warning-fg hover:underline">Link FIR</button>
            ${canDelete ? `<button type="button" data-doc-delete="${d.document_id}" class="px-2 py-1 rounded bg-crimson-tint border border-crimson/30 text-[10.5px] text-danger-fg hover:bg-crimson/20">Delete</button>` : ''}
          </div>
          <div id="doc-inline-link-${d.document_id}" class="hidden pt-2 border-t border-hairline/60 flex items-center gap-1.5">
            <select id="doc-inline-fir-${d.document_id}" class="flex-1 rounded border border-hairline bg-surface-well text-ink font-mono text-[10.5px] px-2 py-1">${firSelectHtml}</select>
            <button type="button" data-doc-save-link="${d.document_id}" class="px-2.5 py-1 rounded bg-crimson hover:bg-crimson-bright text-white font-label text-[10.5px] shrink-0">Save Link</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function handleWidgetFileUpload(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    const feedback = document.getElementById('doc-upload-feedback');
    const progWrap = document.getElementById('doc-upload-progress-wrap');
    const progBar = document.getElementById('doc-upload-progress-bar');
    const progPct = document.getElementById('doc-upload-progress-pct');
    const progLabel = document.getElementById('doc-upload-progress-label');
    const stagedEl = document.getElementById('doc-upload-staged');

    const maxBytes = state.maxUploadMb * 1024 * 1024;
    const invalidMsgs = [];
    const validFiles = [];

    for (const f of files) {
      const dotIdx = f.name.lastIndexOf('.');
      const ext = dotIdx >= 0 ? f.name.slice(dotIdx).toLowerCase() : '';
      if (!ALLOWED_DOC_EXTS.has(ext)) {
        invalidMsgs.push(`${f.name}: unsupported format (${ext || 'none'})`);
      } else if (f.size > maxBytes) {
        invalidMsgs.push(`${f.name}: exceeds ${state.maxUploadMb} MB limit`);
      } else if (f.size === 0) {
        invalidMsgs.push(`${f.name}: empty file`);
      } else {
        validFiles.push(f);
      }
    }

    if (stagedEl) {
      stagedEl.innerHTML = validFiles.map((f) => `
        <div class="flex items-center justify-between px-2.5 py-1.5 rounded bg-surface-card border border-hairline text-[11px] font-mono">
          <span class="text-ink truncate">${esc(f.name)}</span>
          <span class="text-ink-muted shrink-0 ml-2">${(f.size / 1024).toFixed(1)} KB</span>
        </div>
      `).join('');
    }

    if (validFiles.length === 0) {
      if (feedback) {
        feedback.className = 'rounded-lg p-2.5 text-xs border border-crimson/40 bg-crimson-tint text-danger-fg';
        feedback.textContent = invalidMsgs.join(' · ') || 'No valid files selected.';
        feedback.classList.remove('hidden');
      }
      return;
    }

    const fd = new FormData();
    validFiles.forEach((f) => fd.append('files', f));
    const firId = document.getElementById('doc-upload-fir-select')?.value;
    if (firId) fd.append('crime_report_id', firId);

    const xhr = new XMLHttpRequest();
    state.activeUploadXhr = xhr;
    xhr.open('POST', '/api/documents/upload', true);

    if (progWrap) progWrap.classList.remove('hidden');
    if (feedback) feedback.classList.add('hidden');
    if (progLabel) progLabel.textContent = `Uploading ${validFiles.length} file${validFiles.length > 1 ? 's' : ''}...`;
    if (progBar) progBar.style.width = '0%';
    if (progPct) progPct.textContent = '0%';

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) {
        const pct = Math.round((ev.loaded / ev.total) * 100);
        if (progBar) progBar.style.width = `${pct}%`;
        if (progPct) progPct.textContent = `${pct}%`;
      }
    };

    xhr.onload = async () => {
      state.activeUploadXhr = null;
      if (progWrap) progWrap.classList.add('hidden');
      let payload = {};
      try { payload = JSON.parse(xhr.responseText); } catch { payload = {}; }

      if (xhr.status >= 200 && xhr.status < 300) {
        const errNote = invalidMsgs.length ? ` (Skipped: ${invalidMsgs.join('; ')})` : '';
        if (feedback) {
          feedback.className = 'rounded-lg p-2.5 text-xs border border-emerald-accent/40 bg-emerald-container text-success-fg';
          feedback.textContent = `Uploaded & SHA-256 sealed ${payload.count} document(s).${errNote}`;
          feedback.classList.remove('hidden');
        }
        showToast(`Sealed ${payload.count} document(s)`, 'success');
        await Promise.all([loadDocuments(), loadNotifications()]);
        if (payload.documents?.[0]) {
          state.selectedAnalysisDocId = payload.documents[0].document_id;
          state.selectedVerifyDocId = payload.documents[0].document_id;
        }
      } else {
        if (feedback) {
          feedback.className = 'rounded-lg p-2.5 text-xs border border-crimson/40 bg-crimson-tint text-danger-fg';
          feedback.textContent = payload.error || `Upload failed (${xhr.status})`;
          feedback.classList.remove('hidden');
        }
        showToast(payload.error || 'Upload failed', 'error');
      }
    };

    xhr.onerror = () => {
      state.activeUploadXhr = null;
      if (progWrap) progWrap.classList.add('hidden');
      showToast('Network error during upload', 'error');
    };

    xhr.onabort = () => {
      state.activeUploadXhr = null;
      if (progWrap) progWrap.classList.add('hidden');
      if (feedback) {
        feedback.className = 'rounded-lg p-2.5 text-xs border border-amber-accent/40 bg-amber-container text-warning-fg';
        feedback.textContent = 'Upload cancelled.';
        feedback.classList.remove('hidden');
      }
    };

    xhr.send(fd);
  }

  async function openDocumentPreview(docId, metadataOnly = false) {
    try {
      const data = await apiFetch(`/api/documents/${docId}`);
      const d = data.document;
      document.getElementById('doc-preview-meta').textContent = `#${d.document_id} · ${d.file_extension.toUpperCase()} · ${d.file_size_kb} KB · ${d.verification_status}`;
      document.getElementById('doc-preview-title').textContent = d.original_filename;
      document.getElementById('doc-preview-download').href = `/api/documents/${d.document_id}/download`;
      const body = document.getElementById('doc-preview-body');

      if (metadataOnly) {
        body.innerHTML = `
          <div class="space-y-2 text-xs font-mono">
            <p><span class="text-ink-muted">Document ID:</span> <span class="text-ink">#${d.document_id}</span></p>
            <p><span class="text-ink-muted">Filename:</span> <span class="text-ink">${esc(d.original_filename)}</span></p>
            <p><span class="text-ink-muted">MIME Type:</span> <span class="text-ink">${esc(d.mime_type)}</span></p>
            <p><span class="text-ink-muted">Size:</span> <span class="text-ink">${d.file_size_bytes} bytes (${d.file_size_kb} KB)</span></p>
            <p><span class="text-ink-muted">Uploader:</span> <span class="text-ink">${esc(d.uploader_name)} (${esc(d.uploader_role)})</span></p>
            <p><span class="text-ink-muted">Associated FIR:</span> <span class="text-teal-accent">${esc(d.fir_number || 'None')}</span></p>
            <p><span class="text-ink-muted">Linked Evidence ID:</span> <span class="text-ink">${d.linked_evidence_id ? `#${d.linked_evidence_id}` : 'None'}</span></p>
            <p><span class="text-ink-muted">Uploaded At:</span> <span class="text-ink">${esc(d.created_at)}</span></p>
            <p class="break-all"><span class="text-ink-muted">SHA-256:</span> <span class="text-success-fg">${esc(d.sha256_hash)}</span></p>
          </div>
        `;
      } else if (d.mime_type.startsWith('image/')) {
        body.innerHTML = `<img src="/api/documents/${d.document_id}/download?inline=1" alt="${esc(d.original_filename)}" class="max-h-[65vh] mx-auto object-contain rounded">`;
      } else if (d.mime_type === 'text/plain') {
        const res = await fetch(`/api/documents/${d.document_id}/download?inline=1`);
        const txt = await res.text();
        body.innerHTML = `<pre class="font-mono text-xs text-ink whitespace-pre-wrap break-words leading-relaxed">${esc(txt.slice(0, 20000))}</pre>`;
      } else if (d.mime_type === 'application/pdf') {
        body.innerHTML = `<iframe src="/api/documents/${d.document_id}/download?inline=1" class="w-full h-[65vh] rounded bg-white" title="PDF Preview"></iframe>`;
      } else {
        body.innerHTML = `
          <div class="p-4 text-xs space-y-2">
            <p class="text-ink font-semibold">Binary Document Format (${esc(d.file_extension.toUpperCase())})</p>
            <p class="text-ink-muted">Inline browser rendering is disabled for ${esc(d.file_extension)}. Use Download or run Document Analysis to inspect extracted text.</p>
            ${d.extracted_text ? `<pre class="mt-2 p-3 rounded bg-graphite border border-hairline font-mono text-[11px] text-ink whitespace-pre-wrap">${esc(d.extracted_text)}</pre>` : ''}
          </div>
        `;
      }
      document.getElementById('doc-preview-modal')?.classList.remove('hidden');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function runDocumentAnalysis(docId) {
    const body = document.getElementById('doc-analysis-body');
    if (!docId) {
      showToast('Select a document first', 'warn');
      return;
    }
    state.selectedAnalysisDocId = docId;
    if (body) body.innerHTML = '<p class="text-xs text-ink-muted p-3">Extracting metadata and text...</p>';

    try {
      const res = await apiFetch(`/api/documents/${docId}/analyze`, { method: 'POST' });
      const a = res.analysis;
      const doc = res.document;

      // Build FIR options for linking directly from Analysis tab
      let firOpts = '<option value="">-- Select FIR to link --</option>';
      try {
        const rData = await apiFetch('/api/reports');
        firOpts += (rData.reports || []).map((r) =>
          `<option value="${r.report_id}" ${doc.crime_report_id === r.report_id ? 'selected' : ''}>${esc(r.fir_number)} · ${esc(r.title.slice(0, 28))}</option>`
        ).join('');
      } catch {
        // Ignore
      }

      const kwHtml = (a.keywords || []).map((k) => `<span class="px-1.5 py-0.5 rounded bg-surface-well border border-hairline font-mono text-[10px] text-ink">${esc(k.term)} (${k.count})</span>`).join(' ') || '<span class="text-ink-dim">None extracted</span>';
      const ent = a.entities || {};
      const refs = a.dates_and_references || {};

      if (body) {
        body.innerHTML = `
          <div class="rounded-lg border border-hairline bg-surface-card p-2.5 text-[11px] text-ink-muted">
            <strong class="text-teal-accent">${esc(a.analysis_engine)}</strong>
            <p class="mt-0.5">External AI service not attached; showing verified file metadata, text extraction, and deterministic entity parsing.</p>
          </div>
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-1.5">
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono text-[10px] text-accent-fg uppercase">Classification</span>
              <span class="font-mono text-[10px] text-ink-muted">${a.metrics?.word_count || 0} words · ${a.metrics?.line_count || 0} lines</span>
            </div>
            <p class="font-title font-semibold text-ink">${esc(a.classification)}</p>
            <p class="text-ink-muted leading-relaxed">${esc(a.summary)}</p>
          </div>
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-1.5">
            <p class="font-mono text-[10px] text-teal-accent uppercase">Keywords</p>
            <div class="flex flex-wrap gap-1">${kwHtml}</div>
          </div>
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-1">
            <p class="font-mono text-[10px] text-teal-accent uppercase">Entities, Dates &amp; References</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">FIR Refs:</strong> ${esc((refs.fir_references || []).join(', ') || 'None')}</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">Legal Secs:</strong> ${esc((refs.legal_sections || []).join(', ') || 'None')}</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">Dates:</strong> ${esc((refs.dates || []).join(', ') || 'None')}</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">Emails/IPs:</strong> ${esc([...(ent.emails || []), ...(ent.ip_addresses || [])].join(', ') || 'None')}</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">Badges/Amounts:</strong> ${esc([...(ent.badges || []), ...(ent.monetary_amounts || [])].join(', ') || 'None')}</p>
            <p class="text-[11px] text-ink-muted"><strong class="text-ink">Names:</strong> ${esc((ent.named_entities || []).slice(0, 6).join(', ') || 'None')}</p>
          </div>
          ${a.extracted_text ? `
          <div class="rounded-lg border border-hairline bg-surface-well p-3 space-y-1">
            <p class="font-mono text-[10px] text-ink-muted uppercase">Extracted Text Excerpt</p>
            <pre class="font-mono text-[10.5px] text-ink whitespace-pre-wrap max-h-28 overflow-y-auto">${esc(a.extracted_text.slice(0, 1400))}</pre>
          </div>` : ''}
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-2">
            <p class="font-mono text-[10px] text-accent-fg uppercase">Link Document to FIR</p>
            <div class="flex gap-2">
              <select id="doc-analysis-fir-select" class="flex-1 rounded border border-hairline bg-surface-well text-ink font-mono text-[11px] px-2 py-1.5">${firOpts}</select>
              <button type="button" id="doc-analysis-link-btn" data-link-doc="${doc.document_id}" class="px-3 py-1.5 rounded bg-crimson hover:bg-crimson-bright text-white font-label text-[11px] font-semibold">Link FIR</button>
            </div>
          </div>
        `;
      }
      await Promise.all([loadDocuments(), loadNotifications()]);
    } catch (err) {
      if (body) body.innerHTML = `<p class="text-xs text-danger-fg p-3">${esc(err.message)}</p>`;
      showToast(err.message, 'error');
    }
  }

  async function runDocumentVerify(docId) {
    const body = document.getElementById('doc-verify-body');
    if (!docId) {
      showToast('Select a document first', 'warn');
      return;
    }
    state.selectedVerifyDocId = docId;
    if (body) body.innerHTML = '<p class="text-xs text-ink-muted p-3">Computing live SHA-256 checksum...</p>';

    try {
      const res = await apiFetch(`/api/documents/${docId}/verify`, { method: 'POST' });
      const custodyHtml = (res.chain_of_custody || []).map((c) => `
        <div class="p-2 rounded bg-surface-well border border-hairline flex justify-between gap-2 text-[10.5px]">
          <span><strong class="text-teal-accent">${esc(c.action)}</strong> · ${esc(c.handler_name)} — ${esc(c.remarks || '')}</span>
          <span class="font-mono text-ink-muted shrink-0">${esc(c.logged_at)}</span>
        </div>
      `).join('') || '<p class="text-[11px] text-ink-muted">No formal evidence custody records linked yet. Associate this document with an FIR to seal into Chain of Custody.</p>';

      if (body) {
        body.innerHTML = `
          <div class="rounded-lg p-3 border ${res.verified ? 'border-emerald-accent/40 bg-emerald-container' : 'border-crimson/40 bg-crimson-tint'}">
            <p class="font-mono text-xs font-semibold ${res.verified ? 'text-on-emerald-container' : 'text-danger-fg'}">
              ${res.verified ? 'CRYPTOGRAPHIC INTEGRITY VERIFIED' : `VERIFICATION ALERT: ${esc(res.verification_status.toUpperCase())}`}
            </p>
            <p class="text-[11px] text-ink mt-0.5">${esc(res.original_filename)} · Uploaded ${esc(res.upload_timestamp)}</p>
          </div>
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-2 font-mono text-[10.5px]">
            <div>
              <p class="text-ink-muted">Original Upload SHA-256:</p>
              <p class="text-ink break-all">${esc(res.original_hash)}</p>
            </div>
            <div>
              <p class="text-ink-muted">Current Disk SHA-256:</p>
              <p class="${res.verified ? 'text-success-fg' : 'text-danger-fg'} break-all">${esc(res.current_hash || 'FILE MISSING ON DISK')}</p>
            </div>
            <div class="flex items-center justify-between pt-1 border-t border-hairline">
              <span class="text-ink-muted">Associated Evidence ID:</span>
              <span class="text-ink">${res.associated_evidence_id ? `#${res.associated_evidence_id}` : 'Unlinked'}</span>
            </div>
          </div>
          <div class="rounded-lg border border-hairline bg-surface-card p-3 space-y-1.5">
            <p class="font-mono text-[10px] text-teal-accent uppercase">Chain of Custody Records</p>
            ${custodyHtml}
          </div>
          <div class="rounded-lg border border-amber-accent/30 bg-amber-container p-2.5 text-[11px] text-warning-fg">
            <strong>Integrity vs. Legal Authenticity:</strong> ${esc(res.integrity_distinction)}
          </div>
        `;
      }
      await Promise.all([loadDocuments(), loadNotifications()]);
    } catch (err) {
      if (body) body.innerHTML = `<p class="text-xs text-danger-fg p-3">${esc(err.message)}</p>`;
      showToast(err.message, 'error');
    }
  }

  function initDocumentWidget() {
    if (PAGE === 'login' || !document.getElementById('doc-intel-widget')) return;

    document.getElementById('doc-widget-expand-main')?.addEventListener('click', () => setDocWidgetOpen(true));
    document.getElementById('doc-widget-expand-btn')?.addEventListener('click', () => setDocWidgetOpen(true));
    document.getElementById('doc-widget-quick-upload')?.addEventListener('click', () => setDocWidgetOpen(true, 'upload'));
    document.getElementById('open-doc-intel-shortcut')?.addEventListener('click', () => setDocWidgetOpen(true));
    document.getElementById('doc-widget-collapse-btn')?.addEventListener('click', () => setDocWidgetOpen(false));
    document.getElementById('doc-widget-refresh-btn')?.addEventListener('click', () => loadDocuments());

    document.getElementById('doc-widget-min-btn')?.addEventListener('click', () => {
      state.docWidgetCompact = !state.docWidgetCompact;
      document.querySelectorAll('.doc-widget-label-wrap').forEach((el) => {
        el.classList.toggle('hidden', state.docWidgetCompact);
      });
    });

    document.querySelectorAll('.doc-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchDocTab(btn.getAttribute('data-doc-tab')));
    });

    // Dropzone & Browse
    const fileInput = document.getElementById('doc-file-input');
    const dropzone = document.getElementById('doc-dropzone');
    document.getElementById('doc-browse-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      fileInput?.click();
    });
    dropzone?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', () => {
      if (fileInput.files?.length) handleWidgetFileUpload(fileInput.files);
      fileInput.value = '';
    });
    dropzone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('border-crimson-bright', 'bg-crimson-tint');
    });
    dropzone?.addEventListener('dragleave', () => {
      dropzone.classList.remove('border-crimson-bright', 'bg-crimson-tint');
    });
    dropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('border-crimson-bright', 'bg-crimson-tint');
      if (e.dataTransfer?.files?.length) handleWidgetFileUpload(e.dataTransfer.files);
    });

    document.getElementById('doc-upload-cancel-btn')?.addEventListener('click', () => {
      if (state.activeUploadXhr) state.activeUploadXhr.abort();
    });

    document.getElementById('doc-list-search')?.addEventListener('input', () => loadDocuments());

    document.getElementById('doc-run-analysis-btn')?.addEventListener('click', () => {
      const docId = document.getElementById('doc-analysis-select')?.value;
      runDocumentAnalysis(docId);
    });
    document.getElementById('doc-run-verify-btn')?.addEventListener('click', () => {
      const docId = document.getElementById('doc-verify-select')?.value;
      runDocumentVerify(docId);
    });

    // Delegated document actions inside widget
    document.getElementById('doc-widget-expanded')?.addEventListener('click', async (e) => {
      const prevBtn = e.target.closest('[data-doc-preview]');
      if (prevBtn) { openDocumentPreview(prevBtn.getAttribute('data-doc-preview'), false); return; }

      const metaBtn = e.target.closest('[data-doc-meta]');
      if (metaBtn) { openDocumentPreview(metaBtn.getAttribute('data-doc-meta'), true); return; }

      const anaBtn = e.target.closest('[data-doc-analyze]');
      if (anaBtn) {
        const id = anaBtn.getAttribute('data-doc-analyze');
        state.selectedAnalysisDocId = id;
        switchDocTab('analysis');
        const sel = document.getElementById('doc-analysis-select');
        if (sel) sel.value = id;
        runDocumentAnalysis(id);
        return;
      }

      const verBtn = e.target.closest('[data-doc-verify]');
      if (verBtn) {
        const id = verBtn.getAttribute('data-doc-verify');
        state.selectedVerifyDocId = id;
        switchDocTab('verify');
        const sel = document.getElementById('doc-verify-select');
        if (sel) sel.value = id;
        runDocumentVerify(id);
        return;
      }

      const delBtn = e.target.closest('[data-doc-delete]');
      if (delBtn) {
        const id = delBtn.getAttribute('data-doc-delete');
        try {
          await apiFetch(`/api/documents/${id}`, { method: 'DELETE' });
          showToast('Document deleted', 'success');
          await Promise.all([loadDocuments(), loadNotifications()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const toggleLinkBtn = e.target.closest('[data-doc-toggle-link]');
      if (toggleLinkBtn) {
        const id = toggleLinkBtn.getAttribute('data-doc-toggle-link');
        if (!state.accessibleReports || state.accessibleReports.length === 0) {
          await populateDocumentFirSelectors();
        }
        document.getElementById(`doc-inline-link-${id}`)?.classList.toggle('hidden');
        return;
      }

      const saveLinkBtn = e.target.closest('[data-doc-save-link]');
      if (saveLinkBtn) {
        const id = saveLinkBtn.getAttribute('data-doc-save-link');
        const firId = document.getElementById(`doc-inline-fir-${id}`)?.value;
        if (!firId) { showToast('Choose an FIR first', 'warn'); return; }
        try {
          const res = await apiFetch(`/api/documents/${id}/associate-fir`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ crime_report_id: Number(firId), register_as_evidence: true }),
          });
          showToast(`Linked document to ${res.fir_number}`, 'success');
          await Promise.all([loadDocuments(), loadNotifications(), refreshActivePage()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const linkBtn = e.target.closest('[data-link-doc]');
      if (linkBtn) {
        const id = linkBtn.getAttribute('data-link-doc');
        const firId = document.getElementById('doc-analysis-fir-select')?.value;
        if (!firId) { showToast('Choose an FIR first', 'warn'); return; }
        try {
          const res = await apiFetch(`/api/documents/${id}/associate-fir`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ crime_report_id: Number(firId), register_as_evidence: true }),
          });
          showToast(`Linked document to ${res.fir_number}`, 'success');
          await Promise.all([loadDocuments(), loadNotifications(), refreshActivePage()]);
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    populateDocumentFirSelectors();
    loadDocuments();
  }

  // ========================================================================
  // Router / Page Bootstrap & Shared Bridge
  // ========================================================================
  async function refreshActivePage() {
    if (PAGE === 'dashboard') return loadDashboardAnalytics();
    if (PAGE === 'reports') return loadReportsTable();
    if (PAGE === 'workbench') return loadWorkbenchQueue(state.workbenchReportId);
    if (PAGE === 'db-manager') return loadCrudRegistry();
    if (PAGE === 'login') return renderLoginPersonas();
    return globalThis.SentinelExtra?.onPageRefresh?.(PAGE);
  }

  globalThis.SentinelBridge = {
    PAGE,
    state,
    esc,
    showToast,
    apiFetch,
    severityBadgeClass,
    statusBadgeClass,
    verificationBadgeClass,
    openDossierById,
    loadNotifications,
    loadSessionAndMeta,
    setDocWidgetOpen,
    refreshActivePage,
    selectWorkbenchCase,
    loadCrudTableData,
    executeSqlQuery,
    loadDocuments,
  };

  async function bootstrap() {
    bindGlobalEvents();
    try {
      await loadSessionAndMeta();
      if (PAGE === 'login') {
        initLoginPage();
        return;
      }
      if (!state.user) return;
      if (new URLSearchParams(window.location.search).get('denied') === '1') {
        showToast('Access restricted for your current role.', 'warn');
        window.history.replaceState({}, '', window.location.pathname);
      }
      initDocumentWidget();
      await loadNotifications();
      if (PAGE === 'dashboard') await initDashboardPage();
      else if (PAGE === 'reports') await initReportsPage();
      else if (PAGE === 'file-fir') initFileFirPage();
      else if (PAGE === 'workbench') await initWorkbenchPage();
      else if (PAGE === 'db-manager') await initDbManagerPage();
      else if (PAGE === 'sql-console') await initSqlConsolePage();
      await globalThis.SentinelExtra?.onPageInit?.(PAGE);
    } catch (err) {
      if (PAGE !== 'login') {
        showToast(`Error: ${err.message}`, 'error');
      }
    }
  }

  bootstrap();
})();
