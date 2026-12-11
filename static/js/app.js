(function () {
  'use strict';

  const PAGE = document.body.getAttribute('data-page') || 'dashboard';

  const state = {
    user: null,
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
<<<<<<< HEAD
      info: 'bg-light-primary text-light-on-primary border-light-primary',
      success: 'bg-emerald-accent text-white border-emerald-accent',
      error: 'bg-light-error text-white border-light-error',
      warn: 'bg-amber-accent text-white border-amber-accent',
    };
    const el = document.createElement('div');
    el.className = `sentinel-toast px-gutter-md py-gutter-sm rounded-lg border shadow-lg font-body text-body-md ${colors[type] || colors.info}`;
=======
      info: 'bg-sidebar text-on-sidebar border-sidebar',
      success: 'bg-emerald text-white border-emerald',
      error: 'bg-light-error text-white border-light-error',
      warn: 'bg-amber text-white border-amber',
    };
    const el = document.createElement('div');
    el.className = `sentinel-toast px-gutter-md py-gutter-sm rounded border shadow-lg font-body text-body-md ${colors[type] || colors.info}`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
<<<<<<< HEAD
      setTimeout(() => el.remove(), 240);
=======
      setTimeout(() => el.remove(), 220);
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    }, 3400);
  }

  async function apiFetch(url, options = {}) {
    const res = await fetch(url, options);
    const contentType = res.headers.get('content-type') || '';
    const data = contentType.includes('application/json') ? await res.json() : await res.text();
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
    if (sev === 'Critical') return 'bg-light-error-container text-light-on-error-container';
    if (sev === 'High') return 'bg-amber-container text-on-amber-container';
<<<<<<< HEAD
    if (sev === 'Medium') return 'bg-light-secondary-container text-light-on-secondary-container';
    return 'bg-light-surface-container-high text-light-on-surface-variant';
=======
    if (sev === 'Medium') return 'bg-light-primary-container text-light-on-primary-container';
    return 'bg-light-secondary-container text-light-on-secondary-container';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
  }

  function statusBadgeClass(st) {
    if (st === 'Resolved' || st === 'Closed') return 'bg-emerald-container text-on-emerald-container';
    if (st === 'Pending') return 'bg-amber-container text-on-amber-container';
<<<<<<< HEAD
    if (st === 'Charge Sheet Filed') return 'bg-light-secondary-container text-light-primary';
    return 'bg-teal-container text-on-teal-container';
  }

  // ========================================================================
  // Shared Session, Header Switcher & Global Modals
=======
    if (st === 'Charge Sheet Filed') return 'bg-light-primary-container text-light-on-primary-container';
    return 'bg-light-secondary-container text-light-on-secondary-container';
  }

  // ========================================================================
  // Shared Session, Header/Sidebar Switcher & Global Modals
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
<<<<<<< HEAD
    if (navPill) navPill.textContent = u.role.toUpperCase();

    const gLabel = document.getElementById('global-persona-label');
    const gEmail = document.getElementById('global-persona-email');
    if (gLabel) {
      const sub = u.badge_number ? `${u.badge_number} · ${u.station_name || ''}` : (u.role === 'admin' ? 'Command HQ' : 'Citizen Portal');
      gLabel.textContent = `${u.full_name} (${u.role.toUpperCase()}) · ${sub}`;
    }
    if (gEmail) gEmail.textContent = u.email;
=======
    if (navPill) {
      const label = u.role.charAt(0).toUpperCase() + u.role.slice(1);
      navPill.textContent = label;
    }

    const gLabel = document.getElementById('global-persona-label');
    if (gLabel) {
      gLabel.textContent = `${u.full_name} · Verified`;
    }
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27

    const officerRow = document.getElementById('new-fir-officer-row');
    if (officerRow) officerRow.classList.toggle('hidden', u.role === 'citizen');

    const wbNotice = document.getElementById('wb-role-notice');
    if (wbNotice) wbNotice.classList.toggle('hidden', u.role !== 'citizen');
  }

  async function loadSessionAndMeta() {
    const [authData, metaData] = await Promise.all([
      apiFetch('/api/auth/session'),
      apiFetch('/api/meta'),
    ]);
    state.user = authData.user;
    state.personas = authData.personas || [];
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
    applyActiveUserUI();
    showToast(`Switched to ${state.user.full_name} (${state.user.role})`, 'success');
    await refreshActivePage();
  }

  function bindGlobalEvents() {
<<<<<<< HEAD
=======
    // Mobile sidebar drawer
    const sidebar = document.getElementById('app-sidebar');
    const backdrop = document.getElementById('sidebar-backdrop');
    document.getElementById('mobile-menu-btn')?.addEventListener('click', () => {
      sidebar?.classList.remove('-translate-x-full');
      backdrop?.classList.remove('hidden');
    });
    backdrop?.addEventListener('click', () => {
      sidebar?.classList.add('-translate-x-full');
      backdrop?.classList.add('hidden');
    });

    // Global Top Bar FIR search
    document.getElementById('global-search-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = (document.getElementById('global-fir-search')?.value || '').trim();
      if (PAGE === 'reports') {
        const localInput = document.getElementById('fir-search-input');
        if (localInput) {
          localInput.value = q;
          loadReportsTable();
        }
      } else {
        window.location.href = `/reports${q ? `?q=${encodeURIComponent(q)}` : ''}`;
      }
    });

>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    document.getElementById('role-select')?.addEventListener('change', (e) => {
      switchPersona(e.target.value).catch((err) => showToast(err.message, 'error'));
    });

    ['close-dossier-modal', 'close-dossier-footer'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', () => document.getElementById('dossier-modal')?.classList.add('hidden'));
    });
    document.getElementById('close-lightbox-btn')?.addEventListener('click', () => document.getElementById('lightbox-modal')?.classList.add('hidden'));
    ['close-crud-modal', 'cancel-crud-modal'].forEach((id) => {
      document.getElementById(id)?.addEventListener('click', () => document.getElementById('crud-row-modal')?.classList.add('hidden'));
    });

    document.addEventListener('click', async (e) => {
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
<<<<<<< HEAD
            lbl.className = `font-mono text-[11px] ${res.verified ? 'text-emerald-accent font-semibold' : 'text-light-error font-semibold'}`;
=======
            lbl.className = `font-mono text-[11px] ${res.verified ? 'text-on-emerald-container font-semibold' : 'text-light-error font-semibold'}`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          }
          showToast(res.message, res.verified ? 'success' : 'error');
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
  // Shared Dossier Modal
  // ========================================================================
  async function openDossierById(reportId) {
    const data = await apiFetch(`/api/reports/${reportId}`);
    state.currentDossier = data;
    state.activeDossierTab = 'overview';
    renderDossierModal();
    document.getElementById('dossier-modal')?.classList.remove('hidden');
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
      statusBadge.className = `px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm ${statusBadgeClass(r.status)}`;
    }
    const slaBadge = document.getElementById('dossier-modal-sla-badge');
    if (slaBadge) {
      if (r.hours_overdue > 0) {
        slaBadge.textContent = `+${r.hours_overdue}h OVERDUE (${r.sla_hours}h SLA)`;
        slaBadge.className = 'px-gutter-sm py-gutter-xs rounded-full bg-light-error-container text-light-on-error-container font-mono text-mono-sm';
      } else {
        slaBadge.textContent = `Within ${r.sla_hours}h SLA`;
        slaBadge.className = 'px-gutter-sm py-gutter-xs rounded-full bg-emerald-container text-on-emerald-container font-mono text-mono-sm';
      }
    }

    const printLink = document.getElementById('dossier-print-link');
    if (printLink) printLink.href = `/reports/${r.report_id}/print`;

    document.querySelectorAll('.dossier-tab-btn').forEach((b) => {
      const active = b.getAttribute('data-dossier-tab') === state.activeDossierTab;
      b.className = active
<<<<<<< HEAD
        ? 'dossier-tab-btn px-gutter-md py-gutter-xs rounded-full bg-light-primary text-light-on-primary font-label text-label-sm'
        : 'dossier-tab-btn px-gutter-md py-gutter-xs rounded-full bg-light-surface-container-low text-light-on-surface-variant font-label text-label-sm';
=======
        ? 'dossier-tab-btn px-gutter-md py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-sm'
        : 'dossier-tab-btn px-gutter-md py-gutter-xs rounded bg-light-surface-container-low text-light-on-surface-variant font-label text-label-sm';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
<<<<<<< HEAD
        <div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-md bg-light-surface-container-low rounded-lg p-gutter-md border border-light-outline-variant">
=======
        <div class="grid grid-cols-1 md:grid-cols-2 gap-gutter-md bg-light-background rounded p-gutter-md border border-light-outline-variant">
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          <div class="space-y-1">
            <p><strong>Category:</strong> ${esc(r.category_name)} (${esc(r.ipc_bns_section)})</p>
            <p><strong>Station:</strong> ${esc(r.station_name)} (${esc(r.jurisdiction_area)})</p>
            <p><strong>Location:</strong> ${esc(r.location_address)}</p>
            <p><strong>Incident Date:</strong> <span class="font-mono text-mono-sm">${esc(r.incident_date)}</span></p>
          </div>
          <div class="space-y-1">
            <p><strong>Reporter:</strong> ${esc(r.reporter_name)} (${esc(r.reporter_email)})</p>
            <p><strong>Assigned Officer:</strong> ${esc(r.officer_name || 'Unassigned')} ${r.badge_number ? `[${esc(r.badge_number)}]` : ''}</p>
            <p><strong>Priority Score:</strong> ${r.priority_score}/100</p>
            <p><strong>Filed:</strong> <span class="font-mono text-mono-sm">${esc(r.created_at)}</span></p>
          </div>
        </div>
<<<<<<< HEAD
        <div class="p-gutter-md rounded-lg border border-light-outline-variant bg-white">
=======
        <div class="p-gutter-md rounded border border-light-outline-variant bg-white">
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          <p class="font-label text-label-sm text-light-primary mb-1">Incident Narrative</p>
          <p class="text-light-on-surface leading-relaxed">${esc(r.description)}</p>
        </div>
        ${canManage ? `
<<<<<<< HEAD
        <form id="dossier-update-form" class="p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low space-y-gutter-sm">
          <p class="font-label text-label-sm text-teal-accent">Officer / Admin Case Action (Fires SQL Triggers)</p>
=======
        <form id="dossier-update-form" class="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low space-y-gutter-sm">
          <p class="font-label text-label-sm text-light-primary">Officer / Admin Case Action (Fires SQL Triggers)</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-gutter-sm">
            <select id="dossier-status-select" class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 text-body-md">
              ${statuses.map((s) => `<option value="${s}" ${s === r.status ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
            <select id="dossier-officer-select" class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 text-body-md">${officerOpts}</select>
          </div>
          <input id="dossier-remarks-input" type="text" placeholder="Add official investigation remarks..." class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 text-body-md">
          <div class="flex justify-end">
            <button type="submit" class="px-gutter-md py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-sm">Update Status &amp; Trigger Audit</button>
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
          await refreshActivePage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } else if (state.activeDossierTab === 'evidence') {
      const evHtml = (d.evidence || []).map((ev) => {
        const isImg = (ev.mime_type || '').startsWith('image/');
        const fileUrl = `/static/${ev.file_path}`;
        return `
<<<<<<< HEAD
          <div class="p-gutter-md rounded-lg border border-light-outline-variant bg-white flex flex-col sm:flex-row gap-gutter-md justify-between">
=======
          <div class="p-gutter-md rounded border border-light-outline-variant bg-white flex flex-col sm:flex-row gap-gutter-md justify-between">
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
            <div class="flex gap-gutter-md">
              ${isImg ? `
                <button type="button" class="open-lightbox-btn shrink-0 w-28 h-20 rounded overflow-hidden border border-light-outline-variant" data-img="${esc(fileUrl)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)} · ${ev.file_size_kb} KB" data-hash="${esc(ev.sha256_hash)}">
                  <img src="${esc(fileUrl)}" alt="${esc(ev.title)}" class="w-full h-full object-cover">
                </button>` : `
                <a href="${esc(fileUrl)}" target="_blank" class="shrink-0 w-28 h-20 rounded border border-light-outline-variant flex flex-col items-center justify-center text-light-primary">
                  <span class="material-symbols-outlined">description</span>
                  <span class="font-mono text-[10px]">OPEN FILE</span>
                </a>`}
              <div class="space-y-1">
<<<<<<< HEAD
                <p class="font-title text-light-primary font-semibold">${esc(ev.title)} <span class="px-2 py-0.5 rounded-full bg-light-secondary-container text-xs">${esc(ev.evidence_type)}</span></p>
                <p class="text-xs text-light-on-surface-variant">${esc(ev.description || ev.original_filename)} · ${ev.file_size_kb} KB</p>
                <p class="font-mono text-[11px] text-teal-accent break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
=======
                <p class="font-title text-light-on-surface font-semibold">${esc(ev.title)} <span class="px-2 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container text-xs">${esc(ev.evidence_type)}</span></p>
                <p class="text-xs text-light-on-surface-variant">${esc(ev.description || ev.original_filename)} · ${ev.file_size_kb} KB</p>
                <p class="font-mono text-[11px] text-on-emerald-container break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
              </div>
            </div>
            <div class="flex sm:flex-col items-end justify-between gap-2 shrink-0">
              <button type="button" data-verify-ev="${ev.evidence_id}" class="verify-ev-btn px-3 py-1 rounded bg-emerald-container text-on-emerald-container font-label text-label-sm">Verify Integrity Hash</button>
              <span id="ev-verify-status-${ev.evidence_id}" class="font-mono text-[11px]"></span>
            </div>
          </div>`;
      }).join('') || '<p class="text-light-on-surface-variant">No evidence uploaded yet.</p>';

      body.innerHTML = `
<<<<<<< HEAD
        <form id="dossier-upload-ev-form" class="p-gutter-md rounded-lg border border-light-outline-variant bg-light-surface-container-low space-y-2" enctype="multipart/form-data">
          <p class="font-label text-label-sm text-teal-accent">Upload Evidence (.jpg, .png, .webp, .pdf)</p>
=======
        <form id="dossier-upload-ev-form" class="p-gutter-md rounded border border-light-outline-variant bg-light-surface-container-low space-y-2" enctype="multipart/form-data">
          <p class="font-label text-label-sm text-light-primary">Upload Evidence (.jpg, .png, .webp, .pdf)</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select name="evidence_type" class="rounded border border-light-outline-variant bg-white px-2 py-1 text-body-md">
              <option value="Crime Scene Photo">Crime Scene Photo</option>
              <option value="CCTV Footage">CCTV Footage</option>
              <option value="Document">Document</option>
              <option value="Forensic Report">Forensic Report</option>
              <option value="Witness Statement">Witness Statement</option>
            </select>
            <input name="title" type="text" required placeholder="Evidence title..." class="rounded border border-light-outline-variant bg-white px-2 py-1 text-body-md">
            <input name="file" type="file" required accept=".jpg,.jpeg,.png,.webp,.pdf" class="text-xs font-mono">
          </div>
          <div class="flex gap-2">
            <input name="description" type="text" placeholder="Optional description..." class="flex-1 rounded border border-light-outline-variant bg-white px-2 py-1 text-body-md">
            <button type="submit" class="px-4 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm">Upload &amp; Seal</button>
          </div>
        </form>
        <div class="space-y-2">${evHtml}</div>
      `;

      document.getElementById('dossier-upload-ev-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await apiFetch(`/api/reports/${r.report_id}/evidence`, { method: 'POST', body: new FormData(e.target) });
          showToast('Evidence uploaded & SHA-256 sealed', 'success');
          state.currentDossier = await apiFetch(`/api/reports/${r.report_id}`);
          renderDossierModal();
          await refreshActivePage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    } else if (state.activeDossierTab === 'persons') {
      body.innerHTML = (d.persons || []).map((p) => `
<<<<<<< HEAD
        <div class="p-gutter-md rounded-lg border border-light-outline-variant bg-white flex justify-between gap-2">
          <div>
            <span class="px-2 py-0.5 rounded-full bg-light-secondary-container text-light-primary font-label text-label-sm">${esc(p.person_type)}</span>
            <strong class="ml-2 text-light-primary">${esc(p.full_name)}</strong>
            <p class="text-xs text-light-on-surface-variant mt-1">Marks: ${esc(p.identifying_marks || 'None')} · ${esc(p.statement_or_notes || '')}</p>
          </div>
          <span class="self-start px-2 py-0.5 rounded-full bg-light-surface-container font-mono text-mono-sm">${esc(p.custody_status)}</span>
=======
        <div class="p-gutter-md rounded border border-light-outline-variant bg-white flex justify-between gap-2">
          <div>
            <span class="px-2 py-0.5 rounded-full bg-light-primary-container text-light-on-primary-container font-label text-label-sm">${esc(p.person_type)}</span>
            <strong class="ml-2 text-light-on-surface">${esc(p.full_name)}</strong>
            <p class="text-xs text-light-on-surface-variant mt-1">Marks: ${esc(p.identifying_marks || 'None')} · ${esc(p.statement_or_notes || '')}</p>
          </div>
          <span class="self-start px-2 py-0.5 rounded-full bg-light-surface-container-low font-mono text-mono-sm">${esc(p.custody_status)}</span>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
        </div>
      `).join('') || '<p class="text-light-on-surface-variant">No suspects or witnesses linked.</p>';
    } else if (state.activeDossierTab === 'logs') {
      const invHtml = (d.investigation_logs || []).map((l) => `
        <div class="p-2 rounded border border-light-outline-variant bg-white flex justify-between text-xs">
          <span><strong>${esc(l.action_taken)}</strong> (${esc(l.previous_status || 'NEW')} &rarr; ${esc(l.new_status)}) · ${esc(l.officer_name || 'System')} — ${esc(l.remarks || '')}</span>
          <span class="font-mono text-light-on-surface-variant">${esc(l.updated_at)}</span>
        </div>`).join('') || '<p class="text-xs text-light-on-surface-variant">No investigation logs.</p>';
      const custHtml = (d.custody_logs || []).map((c) => `
        <div class="p-2 rounded border border-light-outline-variant bg-white flex justify-between text-xs">
          <span><strong>${esc(c.action)}</strong> — ${esc(c.evidence_title)} (${esc(c.handler_name || 'System')}): ${esc(c.remarks || '')}</span>
          <span class="font-mono text-light-on-surface-variant">${esc(c.logged_at)}</span>
        </div>`).join('') || '<p class="text-xs text-light-on-surface-variant">No custody logs.</p>';
<<<<<<< HEAD
      body.innerHTML = `<div class="space-y-2"><h4 class="font-title font-semibold text-light-primary">Investigation Audit Trail</h4>${invHtml}</div><div class="space-y-2 pt-2"><h4 class="font-title font-semibold text-light-primary">Chain of Custody Trail</h4>${custHtml}</div>`;
=======
      body.innerHTML = `<div class="space-y-2"><h4 class="font-title font-semibold text-light-on-surface">Investigation Audit Trail</h4>${invHtml}</div><div class="space-y-2 pt-2"><h4 class="font-title font-semibold text-light-on-surface">Chain of Custody Trail</h4>${custHtml}</div>`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    }
  }

  // ========================================================================
  // PAGE 1: Login & Role Switcher (/login)
  // ========================================================================
  function initLoginPage() {
    renderLoginPersonas();
    document.getElementById('auth-tab-login')?.addEventListener('click', () => {
      document.getElementById('auth-login-form')?.classList.remove('hidden');
      document.getElementById('auth-register-form')?.classList.add('hidden');
<<<<<<< HEAD
      document.getElementById('auth-tab-login').className = 'flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm';
      document.getElementById('auth-tab-register').className = 'flex-1 py-2 rounded text-light-on-surface-variant font-label text-label-sm';
=======
      document.getElementById('auth-tab-login').className = 'flex-1 py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-sm';
      document.getElementById('auth-tab-register').className = 'flex-1 py-gutter-xs rounded text-light-on-surface-variant font-label text-label-sm';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    });
    document.getElementById('auth-tab-register')?.addEventListener('click', () => {
      document.getElementById('auth-login-form')?.classList.add('hidden');
      document.getElementById('auth-register-form')?.classList.remove('hidden');
<<<<<<< HEAD
      document.getElementById('auth-tab-register').className = 'flex-1 py-2 rounded bg-light-primary text-light-on-primary font-label text-label-sm';
      document.getElementById('auth-tab-login').className = 'flex-1 py-2 rounded text-light-on-surface-variant font-label text-label-sm';
=======
      document.getElementById('auth-tab-register').className = 'flex-1 py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-sm';
      document.getElementById('auth-tab-login').className = 'flex-1 py-gutter-xs rounded text-light-on-surface-variant font-label text-label-sm';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    });

    document.getElementById('auth-login-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await apiFetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: document.getElementById('login-email').value,
            password: document.getElementById('login-password').value,
          }),
        });
        state.user = data.user;
        applyActiveUserUI();
        renderLoginPersonas();
        showToast(`Signed in as ${state.user.full_name}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('auth-register-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            full_name: document.getElementById('reg-name').value,
            email: document.getElementById('reg-email').value,
            phone: document.getElementById('reg-phone').value,
            password: document.getElementById('reg-password').value,
          }),
        });
        await loadSessionAndMeta();
        renderLoginPersonas();
        showToast(`Registered & signed in as ${state.user.full_name}`, 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  function renderLoginPersonas() {
    const grid = document.getElementById('login-persona-cards');
    if (!grid) return;
    const featured = state.personas.slice(0, 8);
    grid.innerHTML = featured.map((p) => {
      const isActive = state.user && p.user_id === state.user.user_id;
<<<<<<< HEAD
      const badgeCls = p.role === 'admin' ? 'bg-light-error-container text-light-on-error-container' : (p.role === 'officer' ? 'bg-teal-container text-on-teal-container' : 'bg-amber-container text-on-amber-container');
      return `
        <button type="button" data-quick-persona="${p.user_id}" class="text-left p-gutter-md rounded-xl border transition-all ${isActive ? 'border-light-primary bg-light-secondary-container/40 ring-2 ring-light-primary/20' : 'border-light-outline-variant bg-light-surface-container-low hover:border-light-primary'}">
          <div class="flex items-center justify-between gap-2 mb-1">
            <span class="px-2 py-0.5 rounded-full font-mono text-mono-sm ${badgeCls}">${esc(p.role.toUpperCase())}</span>
            ${isActive ? '<span class="font-mono text-mono-sm text-emerald-accent font-semibold">ACTIVE</span>' : ''}
          </div>
          <p class="font-title text-title-lg text-light-primary">${esc(p.full_name)}</p>
=======
      const badgeCls = p.role === 'admin' ? 'bg-light-error-container text-light-on-error-container' : (p.role === 'officer' ? 'bg-light-primary-container text-light-on-primary-container' : 'bg-amber-container text-on-amber-container');
      return `
        <button type="button" data-quick-persona="${p.user_id}" class="text-left p-gutter-md rounded border transition-all ${isActive ? 'border-light-primary bg-light-primary-container/25 ring-2 ring-light-primary/20' : 'border-light-outline-variant bg-light-background hover:border-light-primary'}">
          <div class="flex items-center justify-between gap-2 mb-1">
            <span class="px-2 py-0.5 rounded-full font-mono text-mono-sm ${badgeCls}">${esc(p.role.toUpperCase())}</span>
            ${isActive ? '<span class="font-mono text-mono-sm text-on-emerald-container font-semibold">ACTIVE</span>' : ''}
          </div>
          <p class="font-title text-title-lg text-light-on-surface">${esc(p.full_name)}</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
          <p class="font-mono text-mono-sm text-light-on-surface-variant">${esc(p.email)}</p>
          <p class="text-xs text-light-on-surface-variant mt-1">${esc(p.badge_number ? `${p.badge_number} · ${p.station_name}` : 'Citizen Portal User')}</p>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('[data-quick-persona]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await switchPersona(btn.getAttribute('data-quick-persona'));
        renderLoginPersonas();
      });
    });
  }

  // ========================================================================
  // PAGE 2: Overview & Analytics Dashboard (/dashboard)
  // ========================================================================
  function initDashboardPage() {
<<<<<<< HEAD
    const stage = document.getElementById('hero-3d-stage');
    if (stage && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      stage.addEventListener('mousemove', (e) => {
        const rect = stage.getBoundingClientRect();
        const x = (e.clientX - rect.left) / rect.width - 0.5;
        const y = (e.clientY - rect.top) / rect.height - 0.5;
        stage.style.transform = `rotateX(${(-y * 7).toFixed(2)}deg) rotateY(${(x * 7).toFixed(2)}deg)`;
      });
      stage.addEventListener('mouseleave', () => { stage.style.transform = 'rotateX(0deg) rotateY(0deg)'; });
    }
=======
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    return loadDashboardAnalytics();
  }

  async function loadDashboardAnalytics() {
    const data = await apiFetch('/api/analytics');
    state.analytics = data;
    const k = data.kpis || {};
    const tc = data.table_counts || {};
    const overdue = data.overdue_count || 0;
    const setText = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };

<<<<<<< HEAD
    setText('hero-kpi-total', k.total_firs ?? 0);
    setText('hero-kpi-active', k.active_firs ?? 0);
    setText('hero-kpi-resolved', k.resolved_firs ?? 0);
    setText('hero-kpi-overdue', overdue);
    setText('hero-overdue-pill', `${overdue} Overdue`);

=======
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    setText('kpi-total-firs', k.total_firs ?? 0);
    setText('kpi-pending', k.pending_firs ?? 0);
    setText('kpi-active', k.active_firs ?? 0);
    setText('kpi-resolved', k.resolved_firs ?? 0);
    setText('kpi-breaches', overdue);
    setText('kpi-evidence', tc.evidence ?? 0);
    setText('kpi-persons', tc.suspects_and_witnesses ?? 0);

    const banner = document.getElementById('sla-alert-banner');
    if (banner) {
      if (overdue > 0 && data.overdue_cases?.length) {
        banner.classList.remove('hidden');
        const top = data.overdue_cases[0];
        setText('sla-alert-title', `SLA Breach Alert: ${overdue} Unresolved Cases Exceeded Threshold`);
        setText('sla-alert-desc', `Highest breach: ${top.fir_number} (${top.title}) is +${top.hours_overdue}h overdue at ${top.station_name}.`);
      } else {
        banner.classList.add('hidden');
      }
    }

<<<<<<< HEAD
    if (data.overdue_cases?.length) {
      const top = data.overdue_cases[0];
      setText('hero-top-breach-fir', `${top.fir_number} · ${top.severity_level}`);
      setText('hero-top-breach-title', `${top.title} · ${top.officer_name}`);
      setText('hero-top-breach-hours', `+${top.hours_overdue}h`);
    }

=======
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    renderDashboardCharts(data);
    renderStationMatrix(data);
    renderOfficerLoad(data);
    renderSlaMonitor(data);
  }

  function renderDashboardCharts(data) {
    if (typeof Chart === 'undefined') return;
<<<<<<< HEAD
    Chart.defaults.font.family = '"Raleway", sans-serif';
    Chart.defaults.color = '#44474E';
=======
    Chart.defaults.font.family = '"Inter", sans-serif';
    Chart.defaults.color = '#475569';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27

    const catCtx = document.getElementById('chart-category');
    if (catCtx) {
      if (state.charts.category) state.charts.category.destroy();
      const cats = data.by_category || [];
      state.charts.category = new Chart(catCtx, {
        type: 'bar',
        data: {
          labels: cats.map((c) => c.category_name.split(' ')[0]),
          datasets: [
<<<<<<< HEAD
            { label: 'Total', data: cats.map((c) => c.total_cases), backgroundColor: '#0F766E', borderRadius: 4 },
            { label: 'Resolved', data: cats.map((c) => c.resolved_cases), backgroundColor: '#047857', borderRadius: 4 },
          ],
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } },
=======
            { label: 'Total', data: cats.map((c) => c.total_cases), backgroundColor: '#1E40AF', borderRadius: 4 },
            { label: 'Resolved', data: cats.map((c) => c.resolved_cases), backgroundColor: '#059669', borderRadius: 4 },
          ],
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } }, scales: { y: { beginAtZero: true, ticks: { stepSize: 1 } } } },
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
      });
    }

    const stCtx = document.getElementById('chart-status');
    if (stCtx) {
      if (state.charts.status) state.charts.status.destroy();
      const sts = data.by_status || [];
<<<<<<< HEAD
      const palette = ['#0F766E', '#047857', '#B45309', '#002046', '#996F3A', '#565F70'];
=======
      const palette = ['#1E40AF', '#059669', '#D97706', '#0F172A', '#64748B', '#DC2626'];
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
      state.charts.status = new Chart(stCtx, {
        type: 'doughnut',
        data: {
          labels: sts.map((s) => s.status),
          datasets: [{ data: sts.map((s) => s.count), backgroundColor: sts.map((_, i) => palette[i % palette.length]), borderWidth: 2, borderColor: '#FFFFFF' }],
        },
<<<<<<< HEAD
        options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 } } } } },
=======
        options: { responsive: true, maintainAspectRatio: false, cutout: '62%', plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } } } },
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
      });
    }

    const stnCtx = document.getElementById('chart-station');
    if (stnCtx) {
      if (state.charts.station) state.charts.station.destroy();
      const stns = data.station_stats || [];
      state.charts.station = new Chart(stnCtx, {
        type: 'bar',
        data: {
          labels: stns.map((s) => s.station_name.split(' ')[0]),
<<<<<<< HEAD
          datasets: [{ label: 'Resolution %', data: stns.map((s) => s.resolution_rate_pct), backgroundColor: '#002046', borderRadius: 4 }],
=======
          datasets: [{ label: 'Resolution %', data: stns.map((s) => s.resolution_rate_pct), backgroundColor: '#0F172A', borderRadius: 4 }],
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
        },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { y: { beginAtZero: true, max: 100 } } },
      });
    }
  }

  function renderStationMatrix(data) {
    const tbody = document.getElementById('station-matrix-tbody');
    if (!tbody) return;
    tbody.innerHTML = (data.station_stats || []).map((s) => `
      <tr>
        <td class="py-3 pr-4">
<<<<<<< HEAD
          <p class="font-title text-light-primary">${esc(s.station_name)}</p>
          <p class="text-label-sm text-light-on-surface-variant">${esc(s.jurisdiction_area)}</p>
        </td>
        <td class="py-3 px-2 text-right font-mono tabular-nums">${s.total_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums ${s.critical_cases > 0 ? 'text-light-error' : ''}">${s.critical_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-teal-accent">${s.active_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-emerald-accent">${s.resolved_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums">${s.avg_workload}</td>
        <td class="py-3 pl-4">
          <div class="flex items-center gap-2">
            <div class="w-20 h-2 rounded-full bg-light-surface-container-high overflow-hidden">
              <div class="h-full ${s.resolution_rate_pct >= 50 ? 'bg-emerald-accent' : 'bg-teal-accent'} rounded-full" style="width: ${s.resolution_rate_pct}%;"></div>
=======
          <p class="font-title text-light-on-surface">${esc(s.station_name)}</p>
          <p class="text-label-sm text-light-on-surface-variant">${esc(s.jurisdiction_area)}</p>
        </td>
        <td class="py-3 px-2 text-right font-mono tabular-nums">${s.total_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums ${s.critical_cases > 0 ? 'text-light-error font-semibold' : ''}">${s.critical_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-light-primary">${s.active_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums text-emerald">${s.resolved_cases}</td>
        <td class="py-3 px-2 text-right font-mono tabular-nums">${s.avg_workload}</td>
        <td class="py-3 pl-4">
          <div class="flex items-center gap-2">
            <div class="w-20 h-2 rounded-full bg-light-surface-container-low overflow-hidden">
              <div class="h-full ${s.resolution_rate_pct >= 50 ? 'bg-emerald' : 'bg-light-primary'} rounded-full" style="width: ${s.resolution_rate_pct}%;"></div>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
            </div>
            <span class="font-mono text-mono-sm tabular-nums">${s.resolution_rate_pct}%</span>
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
<<<<<<< HEAD
      <div class="p-gutter-md rounded-xl bg-light-surface-container-lowest border border-light-outline-variant cinema-shadow">
        <div class="flex items-center justify-between gap-2 mb-1">
          <span class="font-body text-label-lg text-light-primary">${esc(o.full_name)}</span>
          <span class="font-mono text-mono-sm text-teal-accent">${esc(o.badge_number)}</span>
        </div>
        <p class="font-body text-body-md text-light-on-surface-variant">${esc(o.station_name)} · <strong class="text-light-primary">${o.active_case_count} active</strong>, ${o.resolved_count} resolved</p>
=======
      <div class="p-gutter-md rounded-md bg-light-surface-container-lowest border border-light-outline-variant">
        <div class="flex items-center justify-between gap-2 mb-1">
          <span class="font-label text-label-lg text-light-on-surface">${esc(o.full_name)}</span>
          <span class="font-mono text-mono-sm text-light-primary">${esc(o.badge_number)}</span>
        </div>
        <p class="font-body text-body-md text-light-on-surface-variant">${esc(o.station_name)} · <strong class="text-light-on-surface">${o.active_case_count} active</strong>, ${o.resolved_count} resolved</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
            <span class="font-mono text-mono-md text-light-primary">${esc(c.fir_number)}</span>
            <span class="px-2 py-0.5 rounded-full font-label text-label-sm ${severityBadgeClass(c.severity_level)}">${esc(c.severity_level)}</span>
            <span class="font-mono text-mono-sm text-light-on-surface-variant">${esc(c.status)}</span>
          </div>
          <p class="font-title text-body-lg text-light-on-surface mt-0.5">${esc(c.title)}</p>
          <p class="font-body text-body-md text-light-on-surface-variant">${esc(c.ipc_bns_section)} · ${esc(c.station_name)} · ${esc(c.officer_name)}</p>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <div class="text-left sm:text-right">
            <p class="font-mono text-mono-md text-light-error tabular-nums">+${c.hours_overdue}h</p>
            <p class="font-mono text-mono-sm text-light-on-surface-variant">${c.sla_hours}h SLA</p>
          </div>
          <button type="button" data-inspect-id="${c.report_id}" class="inspect-fir-btn px-3 py-1 rounded bg-light-error-container text-light-on-error-container font-label text-label-sm">Inspect</button>
        </div>
      </div>
<<<<<<< HEAD
    `).join('') || '<p class="py-4 text-emerald-accent">All open cases are within statutory SLA thresholds.</p>';
=======
    `).join('') || '<p class="py-4 text-on-emerald-container">All open cases are within statutory SLA thresholds.</p>';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
  }

  // ========================================================================
  // PAGE 3: FIR Directory (/reports)
  // ========================================================================
  function initReportsPage() {
<<<<<<< HEAD
=======
    const urlQ = new URLSearchParams(window.location.search).get('q');
    if (urlQ) {
      const inp = document.getElementById('fir-search-input');
      const gInp = document.getElementById('global-fir-search');
      if (inp) inp.value = urlQ;
      if (gInp) gInp.value = urlQ;
    }

>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    const stnFilter = document.getElementById('fir-station-filter');
    if (stnFilter) {
      stnFilter.innerHTML = '<option value="ALL">All Stations</option>' +
        state.meta.stations.map((s) => `<option value="${esc(s.station_name)}">${esc(s.station_name)}</option>`).join('');
    }
    ['fir-search-input', 'fir-status-filter', 'fir-severity-filter', 'fir-station-filter', 'fir-date-from', 'fir-date-to'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener(id === 'fir-search-input' ? 'input' : 'change', () => loadReportsTable());
    });
    document.querySelectorAll('.scope-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.getAttribute('data-scope') || 'all';
        document.querySelectorAll('.scope-pill').forEach((b) => {
          const active = b.getAttribute('data-scope') === state.scope;
          b.className = active
<<<<<<< HEAD
            ? 'scope-pill px-gutter-md py-gutter-xs rounded-full bg-light-primary text-light-on-primary font-label text-label-sm'
            : 'scope-pill px-gutter-md py-gutter-xs rounded-full bg-light-surface-container-lowest border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm';
=======
            ? 'scope-pill px-gutter-sm py-gutter-xs rounded bg-light-primary text-light-on-primary font-label text-label-sm'
            : 'scope-pill px-gutter-sm py-gutter-xs rounded border border-light-outline-variant bg-light-background text-light-on-surface-variant font-label text-label-sm';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
        });
        loadReportsTable();
      });
    });
    document.getElementById('reset-filters-btn')?.addEventListener('click', () => {
      document.getElementById('fir-search-input').value = '';
      document.getElementById('fir-status-filter').value = 'ALL';
      document.getElementById('fir-severity-filter').value = 'ALL';
      document.getElementById('fir-station-filter').value = 'ALL';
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
      scope: state.scope,
      date_from: document.getElementById('fir-date-from')?.value || '',
      date_to: document.getElementById('fir-date-to')?.value || '',
    });
    const data = await apiFetch(`/api/reports?${params.toString()}`);
    state.reports = data.reports || [];
    const countEl = document.getElementById('fir-record-count');
<<<<<<< HEAD
    if (countEl) countEl.innerHTML = `Showing ${state.reports.length} records via <span class="text-teal-accent">vw_full_fir_summary</span>`;
=======
    if (countEl) countEl.innerHTML = `Showing ${state.reports.length} records via <span class="text-light-primary">vw_full_fir_summary</span>`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    const tbody = document.getElementById('fir-workspace-tbody');
    if (!tbody) return;
    if (state.reports.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="py-10 text-center text-light-on-surface-variant">No matching crime reports found.</td></tr>';
      return;
    }
    tbody.innerHTML = state.reports.map((r) => {
      const overdueTag = r.hours_overdue > 0 ? `<span class="font-mono text-mono-sm text-light-error">+${r.hours_overdue}h SLA</span>` : `<span class="font-mono text-mono-sm text-light-on-surface-variant">P${r.priority_score}</span>`;
<<<<<<< HEAD
      const officerLabel = r.officer_name ? `${esc(r.officer_name)} <span class="font-mono text-mono-sm text-light-on-surface-variant">[${esc(r.badge_number)}]</span>` : '<span class="text-amber-accent font-label text-label-sm">Unassigned</span>';
      return `
        <tr class="hover:bg-light-surface-container-low/50">
          <td class="py-3 pr-4">
            <div class="flex flex-col gap-1">
              <span class="font-mono text-mono-md text-light-primary">${esc(r.fir_number)}</span>
=======
      const officerLabel = r.officer_name ? `${esc(r.officer_name)} <span class="font-mono text-mono-sm text-light-on-surface-variant">[${esc(r.badge_number)}]</span>` : '<span class="text-amber font-label text-label-sm">Unassigned</span>';
      return `
        <tr class="hover:bg-light-background/80">
          <td class="py-3 pr-4">
            <div class="flex flex-col gap-1">
              <span class="font-mono text-mono-md text-light-primary font-semibold">${esc(r.fir_number)}</span>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
              <div class="flex items-center gap-1"><span class="px-2 py-0.5 rounded-full font-label text-label-sm ${severityBadgeClass(r.severity_level)}">${esc(r.severity_level)}</span>${overdueTag}</div>
            </div>
          </td>
          <td class="py-3 px-2"><p class="font-title text-light-on-surface">${esc(r.title)}</p><p class="font-mono text-mono-sm text-light-on-surface-variant">${esc(r.location_address)} · ${r.evidence_count} evidence · ${r.person_count} persons</p></td>
          <td class="py-3 px-2 text-light-on-surface-variant"><p class="font-semibold text-light-on-surface">${esc(r.category_name)}</p><p class="font-mono text-mono-sm">${esc(r.ipc_bns_section)}</p></td>
          <td class="py-3 px-2 text-light-on-surface-variant">${esc(r.station_name)}</td>
          <td class="py-3 px-2 text-light-on-surface-variant">${officerLabel}</td>
          <td class="py-3 px-2"><span class="inline-block px-2 py-0.5 rounded-full font-label text-label-sm ${statusBadgeClass(r.status)}">${esc(r.status)}</span></td>
          <td class="py-3 pl-4 text-right whitespace-nowrap space-x-1">
<<<<<<< HEAD
            <button type="button" data-inspect-id="${r.report_id}" class="inspect-fir-btn px-3 py-1 rounded bg-light-surface-container-low border border-light-outline-variant text-light-primary font-label text-label-sm hover:bg-light-secondary-container">Dossier</button>
=======
            <button type="button" data-inspect-id="${r.report_id}" class="inspect-fir-btn px-3 py-1 rounded bg-light-background border border-light-outline-variant text-light-primary font-label text-label-sm hover:bg-light-primary-container">Dossier</button>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
            <a href="/reports/${r.report_id}/print" target="_blank" class="px-2 py-1 rounded border border-light-outline-variant text-light-on-surface-variant font-label text-label-sm hover:text-light-primary">Print</a>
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
<<<<<<< HEAD
        dzLabel.textContent = fileInput.files[0] ? `Attached: ${fileInput.files[0].name}` : 'Drag & drop photo/PDF here, or click to browse';
      });
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('border-teal-accent', 'bg-teal-container/20'); });
      dropzone.addEventListener('dragleave', () => { dropzone.classList.remove('border-teal-accent', 'bg-teal-container/20'); });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('border-teal-accent', 'bg-teal-container/20');
=======
        dzLabel.textContent = fileInput.files[0] ? `Attached: ${fileInput.files[0].name}` : 'Drag & drop evidence files here';
      });
      dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('border-light-primary', 'bg-light-primary-container/20'); });
      dropzone.addEventListener('dragleave', () => { dropzone.classList.remove('border-light-primary', 'bg-light-primary-container/20'); });
      dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('border-light-primary', 'bg-light-primary-container/20');
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
        if (e.dataTransfer.files.length) {
          fileInput.files = e.dataTransfer.files;
          dzLabel.textContent = `Attached: ${e.dataTransfer.files[0].name}`;
        }
      });
    }

    document.getElementById('page-file-fir-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const data = await apiFetch('/api/reports', { method: 'POST', body: new FormData(e.target) });
        const rep = data.report;
        showToast(`Filed ${rep.fir_number} successfully`, 'success');
<<<<<<< HEAD
        e.target.reset();
        if (dzLabel) dzLabel.textContent = 'Drag & drop photo/PDF here, or click to browse';
=======
        const msgEl = document.getElementById('submit-fir-msg');
        if (msgEl) msgEl.textContent = `Assigned ${rep.fir_number} · Database & SHA-256 evidence sealed.`;

        e.target.reset();
        if (dzLabel) dzLabel.textContent = 'Drag & drop evidence files here';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27

        const receipt = document.getElementById('filed-fir-receipt');
        if (receipt) {
          receipt.classList.remove('hidden');
          document.getElementById('receipt-fir-number').textContent = rep.fir_number;
          document.getElementById('receipt-fir-title').textContent = `${rep.title} · ${rep.station_name}`;
          document.getElementById('receipt-print-link').href = `/reports/${rep.report_id}/print`;
          document.getElementById('receipt-inspect-btn').onclick = () => openDossierById(rep.report_id);
        }
<<<<<<< HEAD
=======

        // Refresh attached evidence preview if dossier has evidence
        const dossier = await apiFetch(`/api/reports/${rep.report_id}`);
        if (dossier.evidence && dossier.evidence.length > 0) {
          const prev = document.getElementById('file-fir-evidence-preview');
          if (prev) {
            prev.innerHTML = dossier.evidence.map((ev) => `
              <div class="p-gutter-sm rounded border border-light-outline-variant flex items-center justify-between gap-gutter-sm">
                <div class="flex items-center gap-gutter-sm">
                  ${(ev.mime_type || '').startsWith('image/') ? `<img src="/static/${esc(ev.file_path)}" alt="${esc(ev.title)}" class="w-12 h-10 object-cover rounded-sm border border-light-outline-variant">` : '<span class="material-symbols-outlined text-light-primary">description</span>'}
                  <div>
                    <p class="font-label text-label-lg text-light-on-surface">${esc(ev.original_filename)}</p>
                    <p class="font-mono text-mono-sm text-on-emerald-container">SHA-256: ${esc(ev.sha256_hash.slice(0, 12))}...${esc(ev.sha256_hash.slice(-6))}</p>
                  </div>
                </div>
                <span class="px-gutter-sm py-gutter-xs rounded-full bg-emerald-container text-on-emerald-container font-label text-label-sm">Verified</span>
              </div>`).join('');
          }
        }
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
        await loadSessionAndMeta();
        await loadWorkbenchQueue(state.workbenchReportId);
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
        await selectWorkbenchCase(state.workbenchReportId);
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
            remarks: document.getElementById('wb-custody-remarks').value.trim(),
          }),
        });
        document.getElementById('wb-custody-remarks').value = '';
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
<<<<<<< HEAD
        <button type="button" data-wb-case="${r.report_id}" class="w-full text-left p-gutter-sm rounded-lg border transition-colors ${active ? 'border-light-primary bg-light-secondary-container/50' : 'border-light-outline-variant bg-light-surface-container-low hover:border-light-primary'}">
          <div class="flex items-center justify-between gap-1">
            <span class="font-mono text-mono-sm text-light-primary">${esc(r.fir_number)}</span>
=======
        <button type="button" data-wb-case="${r.report_id}" class="w-full text-left p-gutter-sm rounded border transition-colors ${active ? 'border-light-primary bg-light-primary-container/30' : 'border-light-outline-variant bg-light-background hover:border-light-primary'}">
          <div class="flex items-center justify-between gap-1">
            <span class="font-mono text-mono-sm text-light-primary font-semibold">${esc(r.fir_number)}</span>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
            <span class="px-2 py-0.5 rounded-full font-label text-[10px] ${statusBadgeClass(r.status)}">${esc(r.status)}</span>
          </div>
          <p class="font-title text-body-md text-light-on-surface truncate mt-0.5">${esc(r.title)}</p>
        </button>`;
    }).join('');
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
    document.getElementById('wb-fir-meta').textContent = `${r.fir_number} · ${r.severity_level} · ${r.ipc_bns_section} · ${r.station_name}`;
    document.getElementById('wb-fir-title').textContent = r.title;
    document.getElementById('wb-fir-desc').textContent = r.description;
    const sb = document.getElementById('wb-fir-status-badge');
    sb.textContent = r.status;
<<<<<<< HEAD
    sb.className = `px-3 py-1 rounded-full font-label text-label-sm ${statusBadgeClass(r.status)}`;
=======
    sb.className = `px-gutter-sm py-gutter-xs rounded-full font-label text-label-sm ${statusBadgeClass(r.status)}`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    document.getElementById('wb-print-link').href = `/reports/${r.report_id}/print`;
    document.getElementById('wb-status-select').value = r.status;
    document.getElementById('wb-officer-select').value = r.assigned_officer_id || '';

    document.getElementById('wb-persons-list').innerHTML = (d.persons || []).map((p) => `
<<<<<<< HEAD
      <div class="p-2 rounded border border-light-outline-variant bg-light-surface-container-low flex justify-between text-xs">
        <span><strong>${esc(p.person_type)}: ${esc(p.full_name)}</strong> (${esc(p.identifying_marks || 'No marks')}) — ${esc(p.statement_or_notes || '')}</span>
        <span class="font-mono px-2 py-0.5 rounded bg-white">${esc(p.custody_status)}</span>
=======
      <div class="p-2 rounded border border-light-outline-variant bg-light-background flex justify-between text-xs">
        <span><strong>${esc(p.person_type)}: ${esc(p.full_name)}</strong> (${esc(p.identifying_marks || 'No marks')}) — ${esc(p.statement_or_notes || '')}</span>
        <span class="font-mono px-2 py-0.5 rounded bg-white border border-light-outline-variant">${esc(p.custody_status)}</span>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
      </div>`).join('') || '<p class="text-xs text-light-on-surface-variant">No suspects/witnesses recorded yet.</p>';

    document.getElementById('wb-evidence-list').innerHTML = (d.evidence || []).map((ev) => {
      const isImg = (ev.mime_type || '').startsWith('image/');
      const fileUrl = `/static/${ev.file_path}`;
      return `
<<<<<<< HEAD
        <div class="p-3 rounded border border-light-outline-variant bg-light-surface-container-low flex flex-col sm:flex-row justify-between gap-3">
          <div class="flex gap-3">
            ${isImg ? `<button type="button" class="open-lightbox-btn w-20 h-16 rounded overflow-hidden border border-light-outline-variant shrink-0" data-img="${esc(fileUrl)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)}" data-hash="${esc(ev.sha256_hash)}"><img src="${esc(fileUrl)}" class="w-full h-full object-cover" alt="${esc(ev.title)}"></button>` : ''}
            <div class="text-xs space-y-0.5">
              <p class="font-semibold text-light-primary">#${ev.evidence_id} · ${esc(ev.title)} (${esc(ev.evidence_type)})</p>
              <p class="font-mono text-[11px] text-teal-accent break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
=======
        <div class="p-3 rounded border border-light-outline-variant bg-light-background flex flex-col sm:flex-row justify-between gap-3">
          <div class="flex gap-3">
            ${isImg ? `<button type="button" class="open-lightbox-btn w-20 h-16 rounded overflow-hidden border border-light-outline-variant shrink-0" data-img="${esc(fileUrl)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)}" data-hash="${esc(ev.sha256_hash)}"><img src="${esc(fileUrl)}" class="w-full h-full object-cover" alt="${esc(ev.title)}"></button>` : ''}
            <div class="text-xs space-y-0.5">
              <p class="font-semibold text-light-on-surface">#${ev.evidence_id} · ${esc(ev.title)} (${esc(ev.evidence_type)})</p>
              <p class="font-mono text-[11px] text-on-emerald-container break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
            </div>
          </div>
          <div class="flex sm:flex-col items-end justify-between gap-1 shrink-0">
            <button type="button" data-verify-ev="${ev.evidence_id}" class="verify-ev-btn px-2.5 py-1 rounded bg-emerald-container text-on-emerald-container font-label text-[11px]">Verify Integrity Hash</button>
            <span id="ev-verify-status-${ev.evidence_id}" class="font-mono text-[11px]"></span>
          </div>
        </div>`;
    }).join('') || '<p class="text-xs text-light-on-surface-variant">No evidence uploaded yet.</p>';

    const custForm = document.getElementById('wb-custody-form');
    if (custForm) {
      custForm.classList.toggle('hidden', !(d.evidence && d.evidence.length > 0));
      document.getElementById('wb-custody-ev-id').innerHTML = (d.evidence || []).map((ev) => `<option value="${ev.evidence_id}">#${ev.evidence_id} · ${esc(ev.title)}</option>`).join('');
    }

    const invHtml = (d.investigation_logs || []).map((l) => `<div class="p-2 rounded border border-light-outline-variant text-xs flex justify-between"><span><strong>${esc(l.action_taken)}</strong> (${esc(l.previous_status || 'NEW')} &rarr; ${esc(l.new_status)}) · ${esc(l.remarks || '')}</span><span class="font-mono">${esc(l.updated_at)}</span></div>`).join('');
<<<<<<< HEAD
    const custHtml = (d.custody_logs || []).map((c) => `<div class="p-2 rounded border border-teal-accent/30 bg-teal-container/20 text-xs flex justify-between"><span><strong>Custody: ${esc(c.action)}</strong> — ${esc(c.evidence_title)} (${esc(c.handler_name || 'System')}) · ${esc(c.remarks || '')}</span><span class="font-mono">${esc(c.logged_at)}</span></div>`).join('');
=======
    const custHtml = (d.custody_logs || []).map((c) => `<div class="p-2 rounded border border-emerald/30 bg-emerald-container/40 text-xs flex justify-between"><span><strong>Custody: ${esc(c.action)}</strong> — ${esc(c.evidence_title)} (${esc(c.handler_name || 'System')}) · ${esc(c.remarks || '')}</span><span class="font-mono">${esc(c.logged_at)}</span></div>`).join('');
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
    document.getElementById('wb-logs-list').innerHTML = (invHtml + custHtml) || '<p class="text-xs text-light-on-surface-variant">No audit logs yet.</p>';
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
        showToast(res.message || 'Committed to SQLite', 'success');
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
<<<<<<< HEAD
        return `<button type="button" data-crud-tab="${esc(t.name)}" class="px-3 py-1 rounded-full font-mono text-mono-sm transition-colors ${active ? 'bg-light-primary text-light-on-primary' : 'bg-light-surface-container-low border border-light-outline-variant text-light-on-surface-variant hover:text-light-primary'}">${esc(t.name)} (${t.row_count})</button>`;
=======
        return `<button type="button" data-crud-tab="${esc(t.name)}" class="px-3 py-1 rounded font-mono text-mono-sm transition-colors ${active ? 'bg-light-primary text-light-on-primary' : 'bg-light-background border border-light-outline-variant text-light-on-surface-variant hover:text-light-primary'}">${esc(t.name)} (${t.row_count})</button>`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
        ? `<tr><td colspan="${cols.length + 1}" class="px-4 py-8 text-center text-light-on-surface-variant">No rows match in ${esc(data.table)}.</td></tr>`
        : rows.map((row) => {
          const pkVal = row[pk];
          const cells = cols.map((c) => {
            let v = row[c.name];
            if (c.type === 'password' && v) v = '••••••••';
            if (v === null || v === undefined) return '<td class="px-3 py-2 font-mono text-light-outline italic">NULL</td>';
            const s = String(v);
            return `<td class="px-3 py-2 max-w-[220px] truncate font-mono" title="${esc(s)}">${esc(s.length > 44 ? s.slice(0, 44) + '…' : s)}</td>`;
          }).join('');
<<<<<<< HEAD
          return `<tr class="hover:bg-light-surface-container-low/60">${cells}<td class="px-3 py-2 text-right whitespace-nowrap space-x-1"><button type="button" data-crud-edit="${pkVal}" class="px-2 py-1 rounded bg-light-secondary-container text-light-primary font-label text-[11px]">Edit</button><button type="button" data-crud-delete="${pkVal}" class="px-2 py-1 rounded bg-light-error-container text-light-on-error-container font-label text-[11px]">Delete</button></td></tr>`;
=======
          return `<tr class="hover:bg-light-background/80">${cells}<td class="px-3 py-2 text-right whitespace-nowrap space-x-1"><button type="button" data-crud-edit="${pkVal}" class="px-2 py-1 rounded bg-light-primary-container text-light-on-primary-container font-label text-[11px]">Edit</button><button type="button" data-crud-delete="${pkVal}" class="px-2 py-1 rounded bg-light-error-container text-light-on-error-container font-label text-[11px]">Delete</button></td></tr>`;
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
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
        return `<div><label class="block font-label text-label-sm text-light-on-surface-variant mb-1">${esc(label)}</label><select data-crud-field="${esc(c.name)}" class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 font-mono text-mono-sm">${optsHtml}</select></div>`;
      }
      if (c.type === 'textarea') {
        return `<div class="sm:col-span-2"><label class="block font-label text-label-sm text-light-on-surface-variant mb-1">${esc(label)}</label><textarea data-crud-field="${esc(c.name)}" rows="2" class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 text-body-md">${esc(val ?? '')}</textarea></div>`;
      }
      const it = c.type === 'password' ? 'password' : (c.type === 'integer' || c.type === 'real' ? 'number' : (c.type === 'email' ? 'email' : 'text'));
      const ph = isEdit && c.type === 'password' ? 'Leave blank to keep existing hash' : '';
      return `<div><label class="block font-label text-label-sm text-light-on-surface-variant mb-1">${esc(label)}</label><input data-crud-field="${esc(c.name)}" type="${it}" ${c.type === 'real' ? 'step="any"' : ''} value="${esc(isEdit && c.type === 'password' ? '' : (val ?? ''))}" placeholder="${esc(ph)}" class="w-full rounded border border-light-outline-variant bg-white px-2 py-1.5 font-mono text-mono-sm"></div>`;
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
  };

  async function initSqlConsolePage() {
    document.querySelectorAll('.sql-preset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-sql-preset');
        if (!sqlPresets[key]) return;
        document.querySelectorAll('.sql-preset-btn').forEach((b) => {
<<<<<<< HEAD
          b.className = 'sql-preset-btn px-3 py-1 rounded-full bg-light-surface-container-low text-light-on-surface-variant border border-light-outline-variant font-label text-label-sm';
        });
        btn.className = 'sql-preset-btn px-3 py-1 rounded-full bg-light-primary text-light-on-primary font-label text-label-sm';
=======
          b.className = 'sql-preset-btn px-3 py-1 rounded bg-light-surface-container-low text-light-on-surface-variant border border-light-outline-variant font-label text-label-sm';
        });
        btn.className = 'sql-preset-btn px-3 py-1 rounded bg-light-primary text-light-on-primary font-label text-label-sm';
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
        document.getElementById('sql-query-input').value = sqlPresets[key];
        executeSqlQuery();
      });
    });
    document.getElementById('execute-sql-btn')?.addEventListener('click', executeSqlQuery);

    const analytics = await apiFetch('/api/analytics');
    const counts = analytics.table_counts || {};
    document.querySelectorAll('[data-table-count]').forEach((el) => {
      const t = el.getAttribute('data-table-count');
      if (counts[t] !== undefined) el.textContent = `${counts[t]}${t === 'investigation_logs' ? ' rows · 4 Triggers Active' : ' rows'}`;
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
      const head = data.columns.map((c) => `<th class="px-2 py-1 text-left border-b border-light-outline-variant">${esc(c)}</th>`).join('');
      const rows = data.rows.map((r) => `<tr class="border-b border-light-outline-variant/50">${r.map((cell) => `<td class="px-2 py-1 whitespace-nowrap">${esc(cell === null ? 'NULL' : cell)}</td>`).join('')}</tr>`).join('');
      output.innerHTML = `<table class="w-full text-left font-mono text-mono-sm"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table>`;
    } catch (err) {
      if (status) status.textContent = 'Query rejected';
      output.innerHTML = `<span class="text-light-error">${esc(err.message)}</span>`;
    }
  }

  function renderSqlStream(items) {
    const list = document.getElementById('sql-stream-list');
    const badge = document.getElementById('sql-stream-badge');
    if (!list || !items?.length) return;
    if (badge) badge.textContent = `${items[0].elapsed_ms}ms · ${items[0].row_count} rows`;
    list.innerHTML = items.slice(0, 6).map((it) => `
<<<<<<< HEAD
      <div class="p-gutter-sm rounded-lg bg-light-surface-container border border-light-outline-variant">
        <div class="flex items-center justify-between text-[11px] font-mono mb-1">
          <span class="text-teal-accent font-semibold">${esc(it.label)}</span>
          <span class="text-light-on-surface-variant">${it.elapsed_ms}ms · ${it.row_count} rows · ${esc(it.timestamp)}</span>
        </div>
        <pre class="font-mono text-[11px] text-light-primary whitespace-pre-wrap break-all">${esc(it.sql)}</pre>
=======
      <div class="p-gutter-sm rounded bg-light-background border border-light-outline-variant">
        <div class="flex items-center justify-between text-[11px] font-mono mb-1">
          <span class="text-light-primary font-semibold">${esc(it.label)}</span>
          <span class="text-light-on-surface-variant">${it.elapsed_ms}ms · ${it.row_count} rows · ${esc(it.timestamp)}</span>
        </div>
        <pre class="font-mono text-[11px] text-light-on-surface whitespace-pre-wrap break-all">${esc(it.sql)}</pre>
>>>>>>> 310b411540a787d90e2ffcc39d2471d6f0532d27
      </div>
    `).join('');
  }

  // ========================================================================
  // Router / Page Bootstrap
  // ========================================================================
  async function refreshActivePage() {
    if (PAGE === 'dashboard') return loadDashboardAnalytics();
    if (PAGE === 'reports') return loadReportsTable();
    if (PAGE === 'workbench') return loadWorkbenchQueue(state.workbenchReportId);
    if (PAGE === 'db-manager') return loadCrudRegistry();
    if (PAGE === 'login') return renderLoginPersonas();
    return null;
  }

  async function bootstrap() {
    bindGlobalEvents();
    try {
      await loadSessionAndMeta();
      if (PAGE === 'login') await initLoginPage();
      else if (PAGE === 'dashboard') await initDashboardPage();
      else if (PAGE === 'reports') await initReportsPage();
      else if (PAGE === 'file-fir') initFileFirPage();
      else if (PAGE === 'workbench') await initWorkbenchPage();
      else if (PAGE === 'db-manager') await initDbManagerPage();
      else if (PAGE === 'sql-console') await initSqlConsolePage();
    } catch (err) {
      showToast(`Error: ${err.message}`, 'error');
    }
  }

  bootstrap();
})();
