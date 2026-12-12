(function () {
  'use strict';

  const B = () => globalThis.SentinelBridge;
  const extraCharts = { severity: null, monthly: null };
  const dashFilters = { range: 'all', date_from: '', date_to: '', station_id: 'ALL', category_id: 'ALL', severity: 'ALL', status: 'ALL' };
  const sqlHistory = [];
  let crudPage = 1;
  let crudSortCol = '';
  let crudSortDir = 'asc';
  let crimeMapInstance = null;
  let crimeMapTileLayer = null;
  let crimeMapMarkersLayer = null;
  let crimeMapHeatLayer = null;
  let crimeMapStationsLayer = null;
  let lastCrimeMapData = null;
  let crimeMapVisualRenderer = null;
  let intakeMapInstance = null;
  let intakeTileLayer = null;
  let intakeMarker = null;
  let selectedReportType = 'individual_fir';
  let dbmsCache = null;
  const pageRefreshers = {};

  function getMapTileUrl() {
    const isDark = globalThis.SentinelTheme?.getResolvedTheme?.() === 'dark';
    return isDark
      ? 'https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png'
      : 'https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png';
  }

  function val(id) {
    return document.getElementById(id)?.value ?? '';
  }

  // ========================================================================
  // 1. SIDEBAR DRAWER, TOP SEARCH & FLOATING AI ASSISTANT WIDGET
  // ========================================================================
  function initSidebarAndTopbar() {
    const sidebar = document.getElementById('sentinel-sidebar');
    const backdrop = document.getElementById('sentinel-mobile-backdrop');
    const toggleSidebar = (open) => {
      if (!sidebar || !backdrop) return;
      sidebar.classList.toggle('hidden', !open);
      sidebar.classList.toggle('flex', open);
      backdrop.classList.toggle('hidden', !open);
    };
    document.getElementById('sidebar-mobile-toggle')?.addEventListener('click', () => toggleSidebar(true));
    document.getElementById('sidebar-mobile-close')?.addEventListener('click', () => toggleSidebar(false));
    backdrop?.addEventListener('click', () => toggleSidebar(false));

    document.getElementById('global-topbar-search')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const q = val('global-fir-quick-search').trim();
      if (!q) return;
      window.location.href = `/reports?q=${encodeURIComponent(q)}`;
    });

    document.getElementById('sidebar-open-doc-btn')?.addEventListener('click', () => {
      toggleSidebar(false);
      setAiWidgetOpen(false);
      B().setDocWidgetOpen(true);
    });
    document.getElementById('sidebar-open-ai-btn')?.addEventListener('click', () => {
      toggleSidebar(false);
      B().setDocWidgetOpen(false);
      setAiWidgetOpen(true);
    });
    document.getElementById('open-ai-assist-shortcut')?.addEventListener('click', () => {
      B().setDocWidgetOpen(false);
      setAiWidgetOpen(true);
    });
  }

  function setAiWidgetOpen(open) {
    const panel = document.getElementById('ai-assistant-widget');
    const collapsedDock = document.getElementById('doc-widget-collapsed');
    if (!panel) return;
    if (open) {
      B().setDocWidgetOpen(false);
      panel.classList.remove('hidden');
      collapsedDock?.classList.add('hidden');
      populateAiContextSelectors();
      refreshAiStatus();
    } else {
      panel.classList.add('hidden');
      collapsedDock?.classList.remove('hidden');
    }
  }

  async function refreshAiStatus() {
    const sub = document.getElementById('ai-status-subtitle');
    if (!sub) return;
    try {
      const s = await B().apiFetch('/api/ai/status');
      sub.textContent = s.ai_available
        ? `Gemini Active (${s.model}) · Role-scoped`
        : 'Key unconfigured · Structured search fallback active';
    } catch {
      sub.textContent = 'Advisory intelligence · Role-scoped context';
    }
  }

  async function populateAiContextSelectors() {
    const { state, apiFetch, esc } = B();
    const firSel = document.getElementById('ai-context-fir');
    const docSel = document.getElementById('ai-context-doc');
    try {
      const rData = state.accessibleReports?.length ? { reports: state.accessibleReports } : await apiFetch('/api/reports');
      const reports = rData.reports || [];
      if (firSel) {
        const cur = firSel.value;
        firSel.innerHTML = '<option value="">All Accessible Cases</option>' +
          reports.map((r) => `<option value="${r.report_id}">${esc(r.fir_number)} · ${esc(r.title.slice(0, 26))}</option>`).join('');
        if (cur) firSel.value = cur;
      }
      const docs = state.documents?.length ? state.documents : ((await apiFetch('/api/documents')).documents || []);
      if (docSel) {
        const cur = docSel.value;
        docSel.innerHTML = '<option value="">No Specific Document</option>' +
          docs.map((d) => `<option value="${d.document_id}">#${d.document_id} · ${esc(d.original_filename.slice(0, 26))}</option>`).join('');
        if (cur) docSel.value = cur;
      }
    } catch {
      // Ignore context fetch issues
    }
  }

  function initAiWidget() {
    const panel = document.getElementById('ai-assistant-widget');
    if (!panel) return;
    document.getElementById('ai-widget-open-btn')?.addEventListener('click', () => setAiWidgetOpen(true));
    document.getElementById('ai-widget-close-btn')?.addEventListener('click', () => setAiWidgetOpen(false));
    document.querySelectorAll('.ai-prompt-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById('ai-prompt-input');
        if (inp) inp.value = btn.getAttribute('data-ai-prompt') || '';
        document.getElementById('ai-assist-form')?.requestSubmit();
      });
    });

    document.getElementById('ai-assist-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const { apiFetch, esc, showToast } = B();
      const inp = document.getElementById('ai-prompt-input');
      const messages = document.getElementById('ai-chat-messages');
      const sendBtn = document.getElementById('ai-send-btn');
      const prompt = (inp?.value || '').trim();
      if (!prompt || !messages) return;

      messages.insertAdjacentHTML('beforeend', `<div class="ml-8 rounded-lg bg-crimson/15 border border-crimson/40 p-2.5 text-ink">${esc(prompt)}</div>`);
      if (inp) inp.value = '';
      if (sendBtn) { sendBtn.disabled = true; sendBtn.textContent = '...'; }

      const loadingId = `ai-loading-${Date.now()}`;
      messages.insertAdjacentHTML('beforeend', `
        <div id="${loadingId}" class="mr-3 rounded-lg border border-hairline bg-surface-card p-3 flex items-center gap-2 text-ink-muted font-mono text-[11px]">
          <span class="material-symbols-outlined text-[15px] text-teal-fg animate-spin" aria-hidden="true">progress_activity</span>
          <span>Querying authorized SentinelDB tables (IST)...</span>
        </div>
      `);
      messages.scrollTop = messages.scrollHeight;

      try {
        const reportId = val('ai-context-fir') ? Number(val('ai-context-fir')) : null;
        const documentId = val('ai-context-doc') ? Number(val('ai-context-doc')) : null;
        const res = await apiFetch('/api/assistant/query', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: prompt, query: prompt, prompt, report_id: reportId, document_id: documentId }),
        });

        document.getElementById(loadingId)?.remove();

        const refsHtml = (res.sources || []).map((s) => {
          if (s.type === 'FIR') {
            return `<button type="button" data-inspect-id="${s.id}" class="inspect-fir-btn px-2 py-0.5 rounded bg-surface-well border border-hairline font-mono text-[10px] text-teal-fg hover:border-teal-accent">${esc(s.label)}</button>`;
          }
          if (s.href) {
            return `<a href="${esc(s.href)}" class="px-2 py-0.5 rounded bg-surface-well border border-hairline font-mono text-[10px] text-ink-muted hover:text-ink">${esc(s.label)}</a>`;
          }
          return `<span class="px-2 py-0.5 rounded bg-surface-well border border-hairline font-mono text-[10px] text-ink-muted">${esc(s.label)}</span>`;
        }).join(' ');

        const dateRangeHtml = res.date_range
          ? `<div class="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-ink-muted">
               <span class="px-1.5 py-0.5 rounded bg-surface-well border border-hairline text-ink">RANGE: ${esc(res.date_range.from)} &rarr; ${esc(res.date_range.to)} (${esc(res.date_range.timezone || 'Asia/Kolkata')})</span>
               <span class="px-1.5 py-0.5 rounded bg-surface-well border border-hairline text-teal-fg">${Number(res.total || 0)} RECORD(S)</span>
             </div>`
          : `<div class="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-ink-muted">
               <span class="px-1.5 py-0.5 rounded bg-surface-well border border-hairline text-teal-fg">${Number(res.total || 0)} RECORD(S)</span>
               ${(res.table_sources || []).length ? `<span class="px-1.5 py-0.5 rounded bg-surface-well border border-hairline">TABLES: ${esc(res.table_sources.join(', '))}</span>` : ''}
             </div>`;

        let comparisonHtml = '';
        if (res.comparison && res.comparison.period_a && res.comparison.period_b) {
          const a = res.comparison.period_a;
          const b = res.comparison.period_b;
          comparisonHtml = `
            <div class="grid grid-cols-2 gap-2 pt-1">
              <div class="rounded border border-hairline bg-surface-well p-2 font-mono text-[10px]">
                <div class="text-ink-muted uppercase">${esc(a.period)}</div>
                <div class="text-sm font-semibold text-ink">${Number(a.total_cases)} FIR(s)</div>
                <div class="text-ink-dim">Pending: ${Number(a.pending_cases)} · Resolved: ${Number(a.resolved_cases)}</div>
              </div>
              <div class="rounded border border-hairline bg-surface-well p-2 font-mono text-[10px]">
                <div class="text-ink-muted uppercase">${esc(b.period)}</div>
                <div class="text-sm font-semibold text-ink">${Number(b.total_cases)} FIR(s)</div>
                <div class="text-ink-dim">Delta: ${res.comparison.delta >= 0 ? '+' : ''}${res.comparison.delta} (${res.comparison.pct_change}%)</div>
              </div>
            </div>
          `;
        }

        let tableHtml = '';
        const cols = Array.isArray(res.columns) ? res.columns : [];
        const recs = Array.isArray(res.records) ? res.records : [];
        if (cols.length > 0 && recs.length > 0) {
          const displayRows = recs.slice(0, 25);
          const thead = cols.map((c) => `<th class="px-2 py-1.5 text-left font-mono text-[9.5px] uppercase text-ink-muted whitespace-nowrap">${esc(c.label)}</th>`).join('');
          const tbody = displayRows.map((row) => {
            const tds = cols.map((c) => {
              const rawVal = row[c.key] ?? '—';
              if (c.key === 'fir_number' && row.report_id) {
                return `<td class="px-2 py-1.5 font-mono text-[10px] whitespace-nowrap"><button type="button" data-inspect-id="${Number(row.report_id)}" class="inspect-fir-btn text-teal-fg hover:underline font-semibold">${esc(rawVal)}</button></td>`;
              }
              return `<td class="px-2 py-1.5 text-[10.5px] text-ink max-w-[160px] truncate" title="${esc(rawVal)}">${esc(rawVal)}</td>`;
            }).join('');
            return `<tr class="border-t border-hairline/60 hover:bg-surface-well/60">${tds}</tr>`;
          }).join('');

          tableHtml = `
            <div class="max-h-52 overflow-auto rounded-md border border-hairline bg-graphite">
              <table class="sentinel-table w-full border-collapse">
                <thead class="bg-surface-well sticky top-0"><tr>${thead}</tr></thead>
                <tbody>${tbody}</tbody>
              </table>
              ${recs.length > 25 ? `<div class="px-2 py-1 font-mono text-[9.5px] text-ink-dim border-t border-hairline">Showing top 25 of ${recs.length} matching rows.</div>` : ''}
            </div>
          `;
        }

        let cardClass = 'border-amber-accent/40 bg-ai-fallback';
        let badgeLabel = 'DATABASE QUERY ENGINE';
        let titleColor = 'text-warning-fg';
        if (res.invalid_date || res.read_only_blocked || res.restricted) {
          cardClass = 'border-crimson/50 bg-crimson-tint';
          badgeLabel = res.invalid_date ? 'DATE VALIDATION' : res.read_only_blocked ? 'READ-ONLY GUARD' : 'ACCESS RESTRICTED';
          titleColor = 'text-danger-fg';
        } else if (res.needs_clarification) {
          cardClass = 'border-amber-accent/50 bg-surface-card';
          badgeLabel = 'CLARIFICATION NEEDED';
          titleColor = 'text-warning-fg';
        } else if (res.ai_available) {
          cardClass = 'border-teal-accent/40 bg-surface-card';
          badgeLabel = `LIVE AI + DB (${res.model || 'gemini'})`;
          titleColor = 'text-teal-fg';
        }

        messages.insertAdjacentHTML('beforeend', `
          <div class="mr-2 rounded-lg border ${cardClass} p-3 space-y-2">
            <div class="flex items-center justify-between gap-2 font-mono text-[10px]">
              <span class="${titleColor} font-semibold">${esc(badgeLabel)}</span>
              <span class="text-ink-dim uppercase">${esc(res.entity || 'assistant')}</span>
            </div>
            ${!res.invalid_date && !res.needs_clarification && !res.read_only_blocked && !res.restricted ? dateRangeHtml : ''}
            <div class="text-ink whitespace-pre-wrap leading-relaxed">${esc(res.answer)}</div>
            ${comparisonHtml}
            ${tableHtml}
            ${refsHtml ? `<div class="flex flex-wrap gap-1 pt-1 border-t border-hairline/70">${refsHtml}</div>` : ''}
            <p class="font-mono text-[9.5px] text-ink-dim">${esc(res.disclaimer || 'Grounded strictly in SentinelDB records.')}</p>
          </div>
        `);
      } catch (err) {
        document.getElementById(loadingId)?.remove();
        showToast(err.message, 'error');
        messages.insertAdjacentHTML('beforeend', `<div class="rounded-lg border border-crimson/40 bg-crimson-tint p-2.5 text-danger-fg">${esc(err.message)}</div>`);
      } finally {
        if (sendBtn) { sendBtn.disabled = false; sendBtn.textContent = 'Ask'; }
        messages.scrollTop = messages.scrollHeight;
      }
    });
  }

  // ========================================================================
  // 2. DASHBOARD FILTERS, ADDITIONAL CHARTS & LIVE STREAMS
  // ========================================================================
  function bindDashboardFilters(onReload) {
    const { state, esc } = B();
    const stnSel = document.getElementById('dash-filter-station');
    if (stnSel) {
      stnSel.innerHTML = '<option value="ALL">All Police Stations</option>' +
        (state.meta.stations || []).map((s) => `<option value="${s.station_id}">${esc(s.station_name)}</option>`).join('');
    }
    const catSel = document.getElementById('dash-filter-category');
    if (catSel) {
      catSel.innerHTML = '<option value="ALL">All Crime Categories</option>' +
        (state.meta.categories || []).map((c) => `<option value="${c.category_id}">${esc(c.category_name)}</option>`).join('');
    }

    document.querySelectorAll('.dash-range-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        dashFilters.range = btn.getAttribute('data-dash-range') || 'all';
        document.querySelectorAll('.dash-range-btn').forEach((b) => {
          const active = b.getAttribute('data-dash-range') === dashFilters.range;
          b.className = active
            ? 'dash-range-btn px-2.5 py-1 rounded bg-crimson text-white font-mono text-[11px]'
            : 'dash-range-btn px-2.5 py-1 rounded bg-surface-well border border-hairline text-ink-muted hover:text-ink font-mono text-[11px]';
        });
        onReload();
      });
    });

    const syncAndReload = () => {
      dashFilters.date_from = val('dash-date-from');
      dashFilters.date_to = val('dash-date-to');
      dashFilters.station_id = val('dash-filter-station') || 'ALL';
      dashFilters.category_id = val('dash-filter-category') || 'ALL';
      dashFilters.severity = val('dash-filter-severity') || 'ALL';
      dashFilters.status = val('dash-filter-status') || 'ALL';
      onReload();
    };
    ['dash-date-from', 'dash-date-to', 'dash-filter-station', 'dash-filter-category', 'dash-filter-severity', 'dash-filter-status'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', syncAndReload);
    });

    document.getElementById('dash-filter-reset')?.addEventListener('click', () => {
      Object.assign(dashFilters, { range: 'all', date_from: '', date_to: '', station_id: 'ALL', category_id: 'ALL', severity: 'ALL', status: 'ALL' });
      ['dash-date-from', 'dash-date-to'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
      ['dash-filter-station', 'dash-filter-category', 'dash-filter-severity', 'dash-filter-status'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = 'ALL'; });
      document.querySelectorAll('.dash-range-btn').forEach((b) => {
        const active = b.getAttribute('data-dash-range') === 'all';
        b.className = active
          ? 'dash-range-btn px-2.5 py-1 rounded bg-crimson text-white font-mono text-[11px]'
          : 'dash-range-btn px-2.5 py-1 rounded bg-surface-well border border-hairline text-ink-muted hover:text-ink font-mono text-[11px]';
      });
      onReload();
    });
  }

  function getDashboardFilterQuery() {
    const p = new URLSearchParams();
    Object.entries(dashFilters).forEach(([k, v]) => {
      if (v && v !== 'ALL' && v !== 'all') p.set(k, v);
    });
    return p.toString();
  }

  function renderDashboardExtras(data) {
    const { esc, severityBadgeClass, statusBadgeClass, verificationBadgeClass } = B();

    if (typeof Chart !== 'undefined') {
      const pal = globalThis.SentinelTheme?.getChartPalette?.() || {
        text: '#646B76', legend: '#17191F', grid: 'rgba(23,25,31,0.08)', doughnutBorder: '#FFFFFF',
        tooltipBg: '#FFFFFF', tooltipBorder: '#E1E5EB', tooltipTitle: '#17191F', tooltipBody: '#4B5563',
        intakeLine: '#B91C1C', intakeFill: 'rgba(185,28,28,0.12)', resolvedLine: '#15803D', resolvedFill: 'rgba(21,128,61,0.12)',
      };
      const tooltipCfg = {
        backgroundColor: pal.tooltipBg,
        borderColor: pal.tooltipBorder,
        borderWidth: 1,
        titleColor: pal.tooltipTitle,
        bodyColor: pal.tooltipBody,
      };
      const sevCtx = document.getElementById('chart-severity');
      if (sevCtx) {
        if (extraCharts.severity) extraCharts.severity.destroy();
        const sevs = data.by_severity || [];
        const sevColors = { Critical: '#DC2626', High: '#F59E0B', Medium: '#0EA5E9', Low: '#16A34A' };
        extraCharts.severity = new Chart(sevCtx, {
          type: 'doughnut',
          data: {
            labels: sevs.map((s) => s.severity_level),
            datasets: [{ data: sevs.map((s) => s.count), backgroundColor: sevs.map((s) => sevColors[s.severity_level] || '#6B7280'), borderWidth: 2, borderColor: pal.doughnutBorder }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '62%',
            plugins: {
              legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, color: pal.legend } },
              tooltip: tooltipCfg,
            },
          },
        });
      }

      const monCtx = document.getElementById('chart-monthly-trends');
      if (monCtx) {
        if (extraCharts.monthly) extraCharts.monthly.destroy();
        const mons = data.monthly_trends || [];
        extraCharts.monthly = new Chart(monCtx, {
          type: 'line',
          data: {
            labels: mons.map((m) => m.month),
            datasets: [
              { label: 'FIR Intake', data: mons.map((m) => m.total), borderColor: pal.intakeLine, backgroundColor: pal.intakeFill, fill: true, tension: 0.3 },
              { label: 'Resolved', data: mons.map((m) => m.resolved), borderColor: pal.resolvedLine, backgroundColor: pal.resolvedFill, fill: true, tension: 0.3 },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
              legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 10 }, color: pal.legend } },
              tooltip: tooltipCfg,
            },
            scales: {
              x: { grid: { color: pal.grid }, ticks: { color: pal.text } },
              y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { stepSize: 1, color: pal.text } },
            },
          },
        });
      }
    }

    const rfEl = document.getElementById('dash-recent-firs');
    if (rfEl) {
      rfEl.innerHTML = (data.recent_firs || []).map((r) => `
        <div class="py-2.5 flex items-center justify-between gap-2 text-xs">
          <div class="min-w-0">
            <div class="flex items-center gap-1.5">
              <span class="font-mono text-teal-fg">${esc(r.fir_number)}</span>
              <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(r.severity_level)}">${esc(r.severity_level)}</span>
            </div>
            <p class="text-ink truncate mt-0.5">${esc(r.title)}</p>
          </div>
          <button type="button" data-inspect-id="${r.report_id}" class="inspect-fir-btn px-2 py-1 rounded bg-graphite-elevated border border-hairline text-[10.5px] text-ink hover:bg-graphite-hover shrink-0">Dossier</button>
        </div>
      `).join('') || '<p class="py-4 text-xs text-ink-muted">No matching FIRs.</p>';
    }

    const leEl = document.getElementById('dash-latest-evidence');
    if (leEl) {
      leEl.innerHTML = (data.latest_evidence || []).map((ev) => `
        <div class="py-2.5 flex items-center justify-between gap-2 text-xs">
          <div class="min-w-0">
            <p class="text-ink font-medium truncate">#${ev.evidence_id} · ${esc(ev.title)}</p>
            <p class="font-mono text-[10.5px] text-ink-muted truncate">${esc(ev.fir_number)} · ${esc(ev.evidence_type)} · ${esc(ev.sha256_hash.slice(0, 14))}…</p>
          </div>
          <span class="px-1.5 py-0.5 rounded font-mono text-[10px] shrink-0 ${verificationBadgeClass('Verified')}">SHA SEALED</span>
        </div>
      `).join('') || '<p class="py-4 text-xs text-ink-muted">No evidence uploads in scope.</p>';
    }

    const tlEl = document.getElementById('dash-investigation-timeline');
    if (tlEl) {
      tlEl.innerHTML = (data.investigation_timeline || []).map((l) => `
        <div class="py-2.5 flex items-start justify-between gap-2 text-xs">
          <div class="min-w-0">
            <p class="text-ink"><span class="font-mono text-teal-fg">${esc(l.fir_number)}</span> · ${esc(l.action_taken)}</p>
            <p class="text-ink-muted truncate">${esc(l.previous_status || 'NEW')} &rarr; <span class="px-1 rounded ${statusBadgeClass(l.new_status)}">${esc(l.new_status)}</span> · ${esc(l.officer_name)}</p>
          </div>
          <span class="font-mono text-[10px] text-ink-dim shrink-0">${esc(l.updated_at.slice(5, 16))}</span>
        </div>
      `).join('') || '<p class="py-4 text-xs text-ink-muted">No timeline entries in scope.</p>';
    }

    const contactsEl = document.getElementById('cit-emergency-contacts');
    if (contactsEl) {
      contactsEl.innerHTML = (data.station_contacts || []).map((s) => `
        <div class="p-2.5 rounded-lg bg-surface-well border border-hairline flex items-center justify-between gap-2">
          <div>
            <p class="font-semibold text-ink">${esc(s.station_name)}</p>
            <p class="text-[11px] text-ink-muted">${esc(s.jurisdiction_area)} · ${esc(s.city)}</p>
          </div>
          <span class="font-mono text-[11px] text-teal-fg shrink-0">${esc(s.contact_number)}</span>
        </div>
      `).join('');
    }
  }

  // ========================================================================
  // 3. AUTHORIZED FIR EDITING & ADMIN DELETE IN REPORTS DIRECTORY
  // ========================================================================
  function initEditDeleteFirModals() {
    const { apiFetch, showToast, state, esc, refreshActivePage } = B();

    document.getElementById('close-edit-fir-modal')?.addEventListener('click', () => document.getElementById('edit-fir-modal')?.classList.add('hidden'));
    document.getElementById('cancel-edit-fir-modal')?.addEventListener('click', () => document.getElementById('edit-fir-modal')?.classList.add('hidden'));

    document.addEventListener('click', async (e) => {
      const editBtn = e.target.closest('[data-edit-fir]');
      if (editBtn) {
        const reportId = editBtn.getAttribute('data-edit-fir');
        try {
          const data = await apiFetch(`/api/reports/${reportId}`);
          const r = data.report;
          document.getElementById('edit-fir-id').value = r.report_id;
          document.getElementById('edit-fir-modal-sub').textContent = `${r.fir_number} · ${r.status.toUpperCase()}`;
          document.getElementById('edit-fir-title').value = r.title || '';
          document.getElementById('edit-fir-desc').value = r.description || '';
          document.getElementById('edit-fir-address').value = r.location_address || '';
          document.getElementById('edit-fir-date').value = r.incident_date || '';
          document.getElementById('edit-fir-lat').value = r.latitude ?? '';
          document.getElementById('edit-fir-lng').value = r.longitude ?? '';

          const catSel = document.getElementById('edit-fir-category');
          if (catSel) {
            catSel.innerHTML = (state.meta.categories || []).map((c) => `<option value="${c.category_id}" ${c.category_id === r.category_id ? 'selected' : ''}>${esc(c.category_name)}</option>`).join('');
          }
          const stnSel = document.getElementById('edit-fir-station');
          if (stnSel) {
            stnSel.innerHTML = (state.meta.stations || []).map((s) => `<option value="${s.station_id}" ${s.station_id === r.station_id ? 'selected' : ''}>${esc(s.station_name)}</option>`).join('');
          }
          document.getElementById('edit-fir-modal')?.classList.remove('hidden');
        } catch (err) {
          showToast(err.message, 'error');
        }
        return;
      }

      const delBtn = e.target.closest('[data-delete-fir]');
      if (delBtn) {
        const rid = delBtn.getAttribute('data-delete-fir');
        const firNum = delBtn.getAttribute('data-fir-num') || `#${rid}`;
        if (!confirm(`Permanently delete ${firNum} and its cascade-linked exhibits/logs?`)) return;
        try {
          await apiFetch(`/api/reports/${rid}`, { method: 'DELETE' });
          showToast(`Deleted ${firNum}`, 'success');
          await refreshActivePage();
        } catch (err) {
          showToast(err.message, 'error');
        }
      }
    });

    document.getElementById('edit-fir-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rid = val('edit-fir-id');
      try {
        await apiFetch(`/api/reports/${rid}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: val('edit-fir-title').trim(),
            description: val('edit-fir-desc').trim(),
            category_id: Number(val('edit-fir-category')),
            station_id: Number(val('edit-fir-station')),
            location_address: val('edit-fir-address').trim(),
            incident_date: val('edit-fir-date').trim(),
            latitude: val('edit-fir-lat'),
            longitude: val('edit-fir-lng'),
          }),
        });
        document.getElementById('edit-fir-modal')?.classList.add('hidden');
        showToast('FIR updated & audit logged', 'success');
        await refreshActivePage();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  // ========================================================================
  // 4. FILE FIR ENHANCEMENTS (MAP PICKER, STATION MATCH, DUPLICATES, PERSONS)
  // ========================================================================
  function initFileFirExtras() {
    const { apiFetch, state, esc, openDossierById } = B();

    // Coordinate picker map
    const mapEl = document.getElementById('intake-coord-map');
    const latInput = document.getElementById('new-fir-lat');
    const lngInput = document.getElementById('new-fir-lng');
    const updateCoord = (lat, lng) => {
      if (latInput) latInput.value = Number(lat).toFixed(4);
      if (lngInput) lngInput.value = Number(lng).toFixed(4);
      if (intakeMarker && intakeMapInstance) intakeMarker.setLatLng([lat, lng]);
    };

    if (mapEl && typeof globalThis.L !== 'undefined') {
      intakeMapInstance = globalThis.L.map(mapEl).setView([19.076, 72.8777], 11);
      intakeTileLayer = globalThis.L.tileLayer(getMapTileUrl(), {
        attribution: '&copy; OpenStreetMap &copy; CARTO',
        maxZoom: 18,
      }).addTo(intakeMapInstance);
      intakeMarker = globalThis.L.marker([19.076, 72.8777]).addTo(intakeMapInstance);
      (state.meta.stations || []).forEach((s) => {
        globalThis.L.circleMarker([s.latitude, s.longitude], { radius: 6, color: '#14B8A6', fillColor: '#14B8A6', fillOpacity: 0.7 }).bindPopup(`<strong>${esc(s.station_name)}</strong>`).addTo(intakeMapInstance);
      });
      intakeMapInstance.on('click', (e) => {
        updateCoord(e.latlng.lat, e.latlng.lng);
        recommendNearestStation(e.latlng.lat, e.latlng.lng);
      });
    } else if (mapEl) {
      mapEl.innerHTML = '<div class="p-4 text-xs text-ink-muted flex items-center justify-between"><span>Interactive map tiles unavailable in offline mode; enter coordinates directly or click Auto-Match Nearest.</span></div>';
    }

    async function recommendNearestStation(lat, lng) {
      try {
        const res = await apiFetch(`/api/stations/recommend?lat=${encodeURIComponent(lat)}&lng=${encodeURIComponent(lng)}`);
        if (res.recommended) {
          const sel = document.getElementById('new-fir-station');
          if (sel) sel.value = String(res.recommended.station_id);
          const note = document.getElementById('recommend-station-note');
          if (note) {
            note.textContent = `Matched ${res.recommended.station_name} (${res.recommended.distance_km} km from pinned location)`;
            note.classList.remove('hidden');
          }
        }
      } catch {
        // Ignore
      }
    }

    document.getElementById('recommend-station-btn')?.addEventListener('click', () => {
      recommendNearestStation(val('new-fir-lat') || 19.076, val('new-fir-lng') || 72.8777);
    });

    // Live duplicate FIR detection
    let dupTimer = null;
    const runDupCheck = () => {
      clearTimeout(dupTimer);
      dupTimer = setTimeout(async () => {
        const title = val('new-fir-title').trim();
        const desc = val('new-fir-description').trim();
        if (title.length < 5 && desc.length < 10) return;
        try {
          const res = await apiFetch('/api/reports/check-duplicate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              title,
              description: desc,
              category_id: val('new-fir-category') || null,
              station_id: val('new-fir-station') || null,
              latitude: val('new-fir-lat'),
              longitude: val('new-fir-lng'),
            }),
          });
          const box = document.getElementById('fir-duplicate-alert');
          const list = document.getElementById('fir-duplicate-list');
          if (!box || !list) return;
          if ((res.matches || []).length === 0) {
            box.classList.add('hidden');
            return;
          }
          list.innerHTML = res.matches.map((m) => `
            <div class="flex items-center justify-between gap-2 p-2 rounded bg-surface-well border border-amber-accent/30">
              <span class="text-ink"><strong class="font-mono text-warning-fg">${esc(m.fir_number)}</strong> · ${esc(m.title)} (${m.score}% match · ${esc(m.status)})</span>
              <button type="button" data-dup-open="${m.report_id}" class="px-2 py-0.5 rounded bg-graphite border border-hairline text-ink hover:bg-graphite-hover font-mono text-[10.5px]">Inspect</button>
            </div>
          `).join('');
          list.querySelectorAll('[data-dup-open]').forEach((b) => {
            b.addEventListener('click', () => openDossierById(Number(b.getAttribute('data-dup-open'))));
          });
          box.classList.remove('hidden');
        } catch {
          // Ignore silent duplicate check errors
        }
      }, 450);
    };
    ['new-fir-title', 'new-fir-description', 'new-fir-category'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', runDupCheck);
    });
    document.getElementById('dismiss-dup-alert')?.addEventListener('click', () => document.getElementById('fir-duplicate-alert')?.classList.add('hidden'));

    // Multi-file display
    document.getElementById('new-fir-ev-file')?.addEventListener('change', (e) => {
      const staged = document.getElementById('fir-staged-files');
      if (!staged) return;
      staged.innerHTML = Array.from(e.target.files || []).map((f) =>
        `<div class="flex justify-between px-2.5 py-1 rounded bg-graphite border border-hairline text-[11px] font-mono"><span>${esc(f.name)}</span><span class="text-ink-muted">${(f.size / 1024).toFixed(1)} KB</span></div>`
      ).join('');
    });

    // Dynamic initial suspects/witnesses rows
    document.getElementById('add-intake-person-btn')?.addEventListener('click', () => {
      const container = document.getElementById('intake-persons-container');
      if (!container) return;
      const row = document.createElement('div');
      row.className = 'intake-person-row grid grid-cols-1 sm:grid-cols-5 gap-2 p-2.5 rounded-lg bg-graphite border border-hairline text-xs';
      row.innerHTML = `
        <select data-ip="person_type" class="rounded border border-hairline bg-surface-well text-ink px-2 py-1">
          <option value="Suspect">Suspect</option>
          <option value="Witness">Witness</option>
          <option value="Victim">Victim</option>
        </select>
        <input data-ip="full_name" type="text" placeholder="Full Name" class="rounded border border-hairline bg-surface-well text-ink px-2 py-1">
        <select data-ip="custody_status" class="rounded border border-hairline bg-surface-well text-ink px-2 py-1">
          <option value="At Large">At Large</option>
          <option value="Detained">Detained</option>
          <option value="N/A">N/A</option>
        </select>
        <input data-ip="statement_or_notes" type="text" placeholder="Identifying info / note" class="rounded border border-hairline bg-surface-well text-ink px-2 py-1">
        <button type="button" class="remove-ip-row px-2 py-1 rounded border border-crimson/30 text-danger-fg font-mono text-[10.5px]">Remove</button>
      `;
      row.querySelector('.remove-ip-row')?.addEventListener('click', () => row.remove());
      container.appendChild(row);
    });
  }

  function syncIntakePersonsJson() {
    const rows = Array.from(document.querySelectorAll('.intake-person-row')).map((row) => ({
      person_type: row.querySelector('[data-ip="person_type"]')?.value || 'Witness',
      full_name: (row.querySelector('[data-ip="full_name"]')?.value || '').trim(),
      custody_status: row.querySelector('[data-ip="custody_status"]')?.value || 'N/A',
      statement_or_notes: (row.querySelector('[data-ip="statement_or_notes"]')?.value || '').trim(),
    })).filter((p) => p.full_name);
    const hidden = document.getElementById('new-fir-persons-json');
    if (hidden) hidden.value = JSON.stringify(rows);
  }

  function resetIntakeExtras() {
    const c = document.getElementById('intake-persons-container');
    if (c) c.innerHTML = '';
    const s = document.getElementById('fir-staged-files');
    if (s) s.innerHTML = '';
    const h = document.getElementById('new-fir-persons-json');
    if (h) h.value = '[]';
    document.getElementById('fir-duplicate-alert')?.classList.add('hidden');
  }

  // ========================================================================
  // 5. WORKBENCH ENHANCEMENTS (TASKS, PIPELINE, HANDOVER, RELATED, PERF)
  // ========================================================================
  function initWorkbenchExtras() {
    const { state, apiFetch, showToast, esc, selectWorkbenchCase, loadSessionAndMeta, loadNotifications } = B();

    const taskOffSel = document.getElementById('wb-task-officer');
    if (taskOffSel) {
      taskOffSel.innerHTML = '<option value="">-- Assignee (Optional) --</option>' +
        (state.meta.officers || []).map((o) => `<option value="${o.officer_id}">${esc(o.full_name)} [${esc(o.badge_number)}]</option>`).join('');
    }

    document.getElementById('wb-quick-handover-btn')?.addEventListener('click', async () => {
      if (!state.workbenchReportId) return;
      const targetOff = val('wb-officer-select') || null;
      const remarks = val('wb-remarks-input').trim() || 'Formal investigation handover logged via Workbench.';
      try {
        await apiFetch(`/api/reports/${state.workbenchReportId}/status`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: targetOff ? 'Assigned' : val('wb-status-select'),
            assigned_officer_id: targetOff,
            remarks: `[HANDOVER] ${remarks}`,
          }),
        });
        document.getElementById('wb-remarks-input').value = '';
        showToast('Formal officer handover completed', 'success');
        await Promise.all([loadSessionAndMeta(), selectWorkbenchCase(state.workbenchReportId), loadNotifications()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('wb-task-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.workbenchReportId) return;
      try {
        await apiFetch('/api/tasks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            report_id: state.workbenchReportId,
            title: val('wb-task-title').trim(),
            priority: val('wb-task-priority'),
            assigned_officer_id: val('wb-task-officer') || null,
            due_at: val('wb-task-due') || null,
          }),
        });
        e.target.reset();
        showToast('Investigation task assigned', 'success');
        await Promise.all([selectWorkbenchCase(state.workbenchReportId), loadNotifications()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('wb-tasks-list')?.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-toggle-task]');
      if (!btn) return;
      const tid = btn.getAttribute('data-toggle-task');
      const nextStatus = btn.getAttribute('data-next-status');
      try {
        await apiFetch(`/api/tasks/${tid}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: nextStatus }),
        });
        showToast(`Task marked ${nextStatus}`, 'success');
        await selectWorkbenchCase(state.workbenchReportId);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Focus scrolling from sidebar query parameter
    const focus = new URLSearchParams(window.location.search).get('focus');
    if (focus === 'persons') document.getElementById('wb-persons-section')?.scrollIntoView({ behavior: 'smooth' });
    if (focus === 'timeline') document.getElementById('wb-timeline-section')?.scrollIntoView({ behavior: 'smooth' });
  }

  function renderWorkbenchExtras(d) {
    const { state, esc, statusBadgeClass, selectWorkbenchCase } = B();
    const r = d.report;
    const isCitizen = state.user?.role === 'citizen';

    // 1. Progress Pipeline
    const stages = ['Pending', 'Assigned', 'Under Investigation', 'Charge Sheet Filed', 'Resolved', 'Closed'];
    const curIdx = stages.indexOf(r.status);
    const pipe = document.getElementById('wb-progress-pipeline');
    if (pipe) {
      pipe.innerHTML = stages.map((st, idx) => {
        const done = idx <= curIdx;
        const current = idx === curIdx;
        return `
          <div class="px-2 py-1.5 rounded border text-center font-mono text-[10px] ${current ? 'bg-crimson text-white border-crimson-bright font-semibold' : (done ? 'bg-emerald-container text-on-emerald-container border-emerald-accent/30' : 'bg-surface-well text-ink-dim border-hairline')}">
            ${esc(st)}
          </div>`;
      }).join('');
    }

    // 2. Tasks List
    document.getElementById('wb-task-form')?.classList.toggle('hidden', isCitizen);
    const tasks = d.tasks || [];
    const tcEl = document.getElementById('wb-tasks-count');
    if (tcEl) tcEl.textContent = `${tasks.length} task${tasks.length === 1 ? '' : 's'}`;
    const tlEl = document.getElementById('wb-tasks-list');
    if (tlEl) {
      tlEl.innerHTML = tasks.map((t) => {
        const done = t.status === 'Completed';
        return `
          <div class="p-2.5 rounded-lg border border-hairline bg-surface-well flex flex-wrap items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <p class="font-medium ${done ? 'line-through text-ink-muted' : 'text-ink'}">${esc(t.title)}</p>
              <p class="font-mono text-[10.5px] text-ink-muted">${esc(t.priority)} · ${esc(t.officer_name || 'Unassigned')} · Due ${esc((t.due_at || '').slice(0, 16))}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="px-2 py-0.5 rounded font-mono text-[10px] ${done ? 'bg-emerald-container text-on-emerald-container' : 'bg-amber-container text-on-amber-container'}">${esc(t.status)}</span>
              ${!isCitizen ? `<button type="button" data-toggle-task="${t.task_id}" data-next-status="${done ? 'In Progress' : 'Completed'}" class="px-2.5 py-1 rounded bg-graphite border border-hairline text-ink font-label text-[10.5px] hover:border-teal-accent">${done ? 'Reopen' : 'Complete'}</button>` : ''}
            </div>
          </div>`;
      }).join('') || '<p class="text-xs text-ink-muted">No investigative tasks logged for this FIR.</p>';
    }

    // 3. Related Cases
    const relEl = document.getElementById('wb-related-list');
    if (relEl) {
      relEl.innerHTML = (d.related_cases || []).map((rel) => `
        <button type="button" data-wb-jump="${rel.report_id}" class="w-full text-left p-2.5 rounded-lg border border-hairline bg-surface-well hover:border-teal-accent/60 transition-colors">
          <div class="flex items-center justify-between gap-2">
            <span class="font-mono text-[11px] text-teal-fg">${esc(rel.fir_number)}</span>
            <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${statusBadgeClass(rel.status)}">${esc(rel.status)}</span>
          </div>
          <p class="text-ink truncate mt-0.5">${esc(rel.title)}</p>
          <p class="font-mono text-[10px] text-ink-dim">${esc(rel.reason)} · ${esc(rel.station_name)}</p>
        </button>
      `).join('') || '<p class="text-ink-muted">No cross-linked cases detected.</p>';
      relEl.querySelectorAll('[data-wb-jump]').forEach((b) => {
        b.addEventListener('click', () => selectWorkbenchCase(Number(b.getAttribute('data-wb-jump'))));
      });
    }

    // 4. Officer Performance Summary
    const perfEl = document.getElementById('wb-performance-stats');
    if (perfEl) {
      const myOff = (state.meta.officers || []).find((o) => Number(o.user_id) === Number(state.user?.user_id)) || state.meta.officers?.[0];
      const totalQueue = state.reports.length;
      const resolvedQueue = state.reports.filter((x) => x.status === 'Resolved' || x.status === 'Closed').length;
      const overdueQueue = state.reports.filter((x) => x.hours_overdue > 0).length;
      perfEl.innerHTML = `
        <div class="p-2.5 rounded bg-surface-well border border-hairline">
          <p class="font-headline text-lg text-ink tabular-nums">${myOff ? myOff.active_case_count : totalQueue}</p>
          <p class="text-[10.5px] text-ink-muted">${myOff ? esc(myOff.badge_number) + ' Active' : 'Visible Active'}</p>
        </div>
        <div class="p-2.5 rounded bg-surface-well border border-hairline">
          <p class="font-headline text-lg text-success-fg tabular-nums">${totalQueue ? Math.round((resolvedQueue / totalQueue) * 100) : 0}%</p>
          <p class="text-[10.5px] text-ink-muted">Clearance Rate</p>
        </div>
        <div class="p-2.5 rounded bg-surface-well border border-hairline">
          <p class="font-headline text-lg text-danger-fg tabular-nums">${overdueQueue}</p>
          <p class="text-[10.5px] text-ink-muted">SLA Overdue</p>
        </div>
        <div class="p-2.5 rounded bg-surface-well border border-hairline">
          <p class="font-headline text-lg text-teal-fg tabular-nums">${tasks.filter((t) => t.status !== 'Completed').length}</p>
          <p class="text-[10.5px] text-ink-muted">Open Tasks (FIR)</p>
        </div>
      `;
    }
  }

  // ========================================================================
  // 6. DB MANAGER PAGINATION & SORTING HELPERS
  // ========================================================================
  function applyDbManagerPaginationAndSort() {
    const { state, esc } = B();
    const thead = document.getElementById('crud-grid-thead');
    const tbody = document.getElementById('crud-grid-tbody');
    if (!thead || !tbody || !state.crudTablePayload) return;

    const payload = state.crudTablePayload;
    const cols = payload.columns || [];
    const pk = payload.pk;
    let rows = [...(payload.rows || [])];

    if (crudSortCol) {
      rows.sort((a, b) => {
        const av = a[crudSortCol] ?? '';
        const bv = b[crudSortCol] ?? '';
        if (typeof av === 'number' && typeof bv === 'number') return crudSortDir === 'asc' ? av - bv : bv - av;
        return crudSortDir === 'asc' ? String(av).localeCompare(String(bv)) : String(bv).localeCompare(String(av));
      });
    }

    const pageSize = Number(val('crud-page-size') || 25);
    const totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    if (crudPage > totalPages) crudPage = totalPages;
    if (crudPage < 1) crudPage = 1;
    const slice = rows.slice((crudPage - 1) * pageSize, crudPage * pageSize);

    thead.innerHTML = `<tr>${cols.map((c) => {
      const arrow = crudSortCol === c.name ? (crudSortDir === 'asc' ? ' ▲' : ' ▼') : '';
      return `<th data-crud-sort="${esc(c.name)}" class="px-3 py-2 whitespace-nowrap cursor-pointer hover:text-ink select-none">${esc(c.name)}${c.pk ? ' [PK]' : ''}${c.type === 'fk' ? ' [FK]' : ''}${arrow}</th>`;
    }).join('')}<th class="px-3 py-2 text-right whitespace-nowrap">ACTIONS</th></tr>`;

    tbody.innerHTML = slice.length === 0
      ? `<tr><td colspan="${cols.length + 1}" class="px-4 py-8 text-center text-ink-muted">No rows match in ${esc(payload.table)}.</td></tr>`
      : slice.map((row) => {
        const pkVal = row[pk];
        const cells = cols.map((c) => {
          let v = row[c.name];
          if (c.type === 'password' && v) v = '••••••••';
          if (v === null || v === undefined) return '<td class="px-3 py-2 font-mono text-ink-dim italic">NULL</td>';
          const s = String(v);
          return `<td class="px-3 py-2 max-w-[220px] truncate font-mono text-ink" title="${esc(s)}">${esc(s.length > 44 ? s.slice(0, 44) + '…' : s)}</td>`;
        }).join('');
        return `<tr class="cursor-pointer">${cells}<td class="px-3 py-2 text-right whitespace-nowrap space-x-1"><button type="button" data-crud-edit="${pkVal}" class="px-2 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Edit</button><button type="button" data-crud-delete="${pkVal}" class="px-2 py-1 rounded bg-crimson-tint border border-crimson/30 text-danger-fg hover:bg-crimson hover:text-white font-label text-[11px]">Delete</button></td></tr>`;
      }).join('');

    const sortLbl = document.getElementById('crud-sort-indicator');
    if (sortLbl) sortLbl.textContent = crudSortCol ? `Sorted by ${crudSortCol} (${crudSortDir.toUpperCase()})` : 'Sort: Default PK Order';
    const pageLbl = document.getElementById('crud-page-label');
    if (pageLbl) pageLbl.textContent = `Page ${crudPage} of ${totalPages} (${rows.length} rows)`;
    const prevBtn = document.getElementById('crud-prev-page');
    const nextBtn = document.getElementById('crud-next-page');
    if (prevBtn) prevBtn.disabled = crudPage <= 1;
    if (nextBtn) nextBtn.disabled = crudPage >= totalPages;
  }

  function initDbManagerExtras() {
    document.getElementById('crud-page-size')?.addEventListener('change', () => { crudPage = 1; applyDbManagerPaginationAndSort(); });
    document.getElementById('crud-prev-page')?.addEventListener('click', () => { crudPage -= 1; applyDbManagerPaginationAndSort(); });
    document.getElementById('crud-next-page')?.addEventListener('click', () => { crudPage += 1; applyDbManagerPaginationAndSort(); });

    document.getElementById('crud-grid-thead')?.addEventListener('click', (e) => {
      const th = e.target.closest('[data-crud-sort]');
      if (!th) return;
      const col = th.getAttribute('data-crud-sort');
      if (crudSortCol === col) crudSortDir = crudSortDir === 'asc' ? 'desc' : 'asc';
      else { crudSortCol = col; crudSortDir = 'asc'; }
      applyDbManagerPaginationAndSort();
    });

    // Observe tbody updates from app.js to apply pagination automatically + highlight clicked rows
    const tbody = document.getElementById('crud-grid-tbody');
    if (tbody) {
      tbody.addEventListener('click', (e) => {
        if (e.target.closest('button, a')) return;
        const tr = e.target.closest('tr');
        if (!tr) return;
        const already = tr.classList.contains('is-selected');
        tbody.querySelectorAll('tr.is-selected').forEach((r) => r.classList.remove('is-selected'));
        if (!already) tr.classList.add('is-selected');
      });

      let mutating = false;
      const obs = new MutationObserver(() => {
        if (mutating) return;
        mutating = true;
        applyDbManagerPaginationAndSort();
        setTimeout(() => { mutating = false; }, 0);
      });
      obs.observe(tbody, { childList: true });
    }
  }

  // ========================================================================
  // 7. SQL CONSOLE & DBMS ARCHITECTURE EXPLORER
  // ========================================================================
  async function initSqlConsoleExtras() {
    const { apiFetch, esc, showToast } = B();

    const switchDbmsTab = (tab) => {
      document.querySelectorAll('.dbms-tab-btn').forEach((b) => {
        const active = b.getAttribute('data-dbms-tab') === tab;
        b.className = active
          ? 'dbms-tab-btn px-3.5 py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold'
          : 'dbms-tab-btn px-3.5 py-2 rounded-md bg-graphite border border-hairline text-ink-muted hover:text-ink font-label text-xs font-semibold';
      });
      ['sql', 'er', 'triggers', 'audit', 'edu'].forEach((t) => {
        document.getElementById(`dbms-panel-${t}`)?.classList.toggle('hidden', t !== tab);
      });
      if (tab === 'er') renderErSvgDiagram();
      if (tab === 'triggers' || tab === 'audit' || tab === 'edu') loadDbmsOverview();
    };

    document.querySelectorAll('.dbms-tab-btn').forEach((b) => {
      b.addEventListener('click', () => switchDbmsTab(b.getAttribute('data-dbms-tab')));
    });

    // Record query history whenever Execute is clicked
    document.getElementById('execute-sql-btn')?.addEventListener('click', () => {
      const q = val('sql-query-input').trim();
      if (!q) return;
      sqlHistory.unshift({ sql: q, at: new Date().toLocaleTimeString() });
      if (sqlHistory.length > 10) sqlHistory.pop();
      const hl = document.getElementById('sql-history-list');
      if (hl) {
        hl.innerHTML = sqlHistory.map((h, i) => `
          <button type="button" data-hist-idx="${i}" class="w-full text-left p-2 rounded border border-hairline bg-surface-well hover:border-teal-accent/60">
            <span class="text-ink-dim">[${esc(h.at)}]</span> <span class="sql-editor-text">${esc(h.sql.replace(/\s+/g, ' ').slice(0, 90))}</span>
          </button>
        `).join('');
        hl.querySelectorAll('[data-hist-idx]').forEach((btn) => {
          btn.addEventListener('click', () => {
            const item = sqlHistory[Number(btn.getAttribute('data-hist-idx'))];
            if (item) document.getElementById('sql-query-input').value = item.sql;
          });
        });
      }
    });

    document.getElementById('sql-export-csv-btn')?.addEventListener('click', () => {
      const tbl = document.querySelector('#sql-output table');
      if (!tbl) { showToast('Execute a SELECT query first', 'warn'); return; }
      const lines = Array.from(tbl.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.children).map((td) => `"${td.textContent.replace(/"/g, '""')}"`).join(',')
      );
      const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `sentineldb_sql_${Date.now()}.csv`;
      a.click();
    });

    document.getElementById('dbms-audit-search')?.addEventListener('input', () => renderAuditExplorer());

    // 1NF -> 2NF -> 3NF Lab
    const nfContent = {
      '1NF': {
        title: 'First Normal Form (1NF) — Atomic Values & No Repeating Groups',
        desc: 'Raw unnormalized intake forms mix comma-separated suspects, station addresses, and evidence files in one row. 1NF enforces atomic single-value columns and assigns a Primary Key.',
        sample: 'RAW_FIR(report_id PK, fir_no, title, suspects="Rohan, Ajay", station_name, station_phone, ipc_section, category_sla)',
      },
      '2NF': {
        title: 'Second Normal Form (2NF) — Eliminate Partial Dependencies',
        desc: 'Repeatable entities like suspects_and_witnesses, evidence exhibits, and investigation_logs are separated into child tables referencing report_id PK via Foreign Keys with ON DELETE CASCADE.',
        sample: 'crime_reports(report_id PK, ...) ← FK suspects_and_witnesses(person_id PK, report_id FK) · FK evidence(evidence_id PK, report_id FK)',
      },
      '3NF': {
        title: 'Third Normal Form (3NF) — Eliminate Transitive Dependencies',
        desc: 'Transitive attributes (station_phone depends on station_id; ipc_bns_section & sla_hours depend on category_id; user identity separated from officer badge load) live in lookup tables.',
        sample: 'crime_reports → police_stations(station_id) · crime_categories(category_id) · officers(officer_id) → users(user_id) + documents(document_id)',
      },
    };
    const renderNf = (step) => {
      document.querySelectorAll('.nf-step-btn').forEach((b) => {
        const active = b.getAttribute('data-nf-step') === step;
        b.className = active
          ? 'nf-step-btn px-2.5 py-1 rounded bg-crimson text-white font-mono text-[11px]'
          : 'nf-step-btn px-2.5 py-1 rounded bg-surface-well border border-hairline text-ink-muted hover:text-ink font-mono text-[11px]';
      });
      const info = nfContent[step] || nfContent['1NF'];
      const v = document.getElementById('dbms-nf-viewer');
      if (v) {
        v.innerHTML = `
          <div class="p-3 rounded-lg bg-surface-well border border-hairline space-y-2">
            <p class="font-title font-semibold text-ink">${esc(info.title)}</p>
            <p class="text-ink-muted leading-relaxed">${esc(info.desc)}</p>
            <pre class="p-2.5 rounded bg-surface-code border border-hairline font-mono text-[11px] text-teal-fg whitespace-pre-wrap">${esc(info.sample)}</pre>
          </div>
        `;
      }
    };
    document.querySelectorAll('.nf-step-btn').forEach((b) => b.addEventListener('click', () => renderNf(b.getAttribute('data-nf-step'))));
    renderNf('1NF');

    // Simulated ACID Trace
    document.getElementById('acid-sim-commit-btn')?.addEventListener('click', () => {
      const log = document.getElementById('acid-sim-log');
      if (log) {
        log.textContent = [
          '[SIMULATED EDUCATIONAL TRACE — Real writes remain atomic via persistDatabase()]',
          '1. BEGIN TRANSACTION (Isolation Level: SERIALIZABLE)',
          '2. SAVEPOINT sp_assign_case',
          '3. CHECK FK: assigned_officer_id=2 EXISTS in officers ✓',
          '4. UPDATE crime_reports SET status="Assigned", assigned_officer_id=2 WHERE report_id=101 ✓',
          '5. TRIGGER trg_increment_officer_load → officers[2].active_case_count += 1 ✓',
          '6. TRIGGER trg_audit_case_updates → INSERT INTO investigation_logs ✓',
          '7. COMMIT + Atomic temp-file rename snapshot write ✓',
        ].join('\n');
      }
    });
    document.getElementById('acid-sim-rollback-btn')?.addEventListener('click', () => {
      const log = document.getElementById('acid-sim-log');
      if (log) {
        log.textContent = [
          '[SIMULATED EDUCATIONAL TRACE — Demonstrating Constraint Rollback]',
          '1. BEGIN TRANSACTION',
          '2. SAVEPOINT sp_assign_case',
          '3. UPDATE crime_reports SET assigned_officer_id=9999 WHERE report_id=101',
          '4. CONSTRAINT VIOLATION: FOREIGN KEY constraint failed (officers.officer_id=9999 does not exist)',
          '5. ROLLBACK TO SAVEPOINT sp_assign_case — 0 partial mutations applied!',
          '6. Officer caseloads & investigation_logs remain 100% consistent ✓',
        ].join('\n');
      }
    });

    // Conceptual Index Benchmark
    const runBench = () => {
      const n = Number(val('bench-row-scale') || 50000);
      const seqOps = n;
      const btreeHops = Math.ceil(Math.log2(n));
      const el = document.getElementById('index-bench-result');
      if (el) {
        el.innerHTML = `
          <div class="p-3 rounded bg-surface-well border border-hairline flex justify-between">
            <span class="text-danger-fg font-mono">Sequential Table Scan (O(N))</span>
            <span class="font-mono text-ink">${seqOps.toLocaleString()} row comparisons</span>
          </div>
          <div class="p-3 rounded bg-emerald-container border border-emerald-accent/30 flex justify-between">
            <span class="text-on-emerald-container font-mono">B-Tree Index Lookup on UNIQUE fir_number (O(log N))</span>
            <span class="font-mono text-ink font-semibold">~${btreeHops} tree page hops</span>
          </div>
        `;
      }
    };
    document.getElementById('run-index-bench-btn')?.addEventListener('click', runBench);
    runBench();

    async function loadDbmsOverview() {
      try {
        dbmsCache = await apiFetch('/api/dbms/overview');
        const tEl = document.getElementById('dbms-triggers-list');
        if (tEl) {
          tEl.innerHTML = (dbmsCache.triggers || []).map((t) => `
            <div class="p-3 rounded-lg bg-surface-well border border-hairline space-y-1">
              <div class="flex items-center justify-between">
                <span class="font-mono text-xs font-semibold text-teal-fg">${esc(t.name)}</span>
                <span class="font-mono text-[10px] text-ink-muted">${esc(t.timing)} · ${esc(t.table)}</span>
              </div>
              <p class="text-xs text-ink-muted">${esc(t.description)}</p>
            </div>
          `).join('');
        }
        const vEl = document.getElementById('dbms-views-list');
        if (vEl) {
          vEl.innerHTML = (dbmsCache.views || []).map((v) => `
            <div class="p-3 rounded-lg bg-surface-well border border-hairline space-y-1.5">
              <div class="flex items-center justify-between">
                <span class="font-mono text-xs font-semibold text-accent-fg">${esc(v.name)}</span>
                <button type="button" data-run-view="${esc(v.name)}" class="px-2 py-0.5 rounded bg-crimson text-white font-mono text-[10px]">Query View</button>
              </div>
              <p class="text-xs text-ink-muted">${esc(v.description)}</p>
              <p class="font-mono text-[10px] text-ink-dim">Columns: ${esc((v.columns || []).join(', '))}</p>
            </div>
          `).join('');
          vEl.querySelectorAll('[data-run-view]').forEach((btn) => {
            btn.addEventListener('click', () => {
              const vName = btn.getAttribute('data-run-view');
              document.getElementById('sql-query-input').value = `SELECT * FROM ${vName};`;
              switchDbmsTab('sql');
              B().executeSqlQuery();
            });
          });
        }
        renderAuditExplorer();
        const ps = dbmsCache.persistence || {};
        const pEl = document.getElementById('dbms-persistence-status');
        if (pEl) {
          pEl.innerHTML = `
            <div class="p-3 rounded bg-surface-well border border-hairline space-y-1.5">
              <p><span class="text-ink-muted">Persistence Mode:</span> <span class="text-success-fg">${esc(ps.mode || 'Atomic JSON Snapshot')}</span></p>
              <p><span class="text-ink-muted">Last Synced At:</span> <span class="text-ink">${esc(ps.last_persisted_at || 'Startup')}</span></p>
              <p><span class="text-ink-muted">Total Commits Written:</span> <span class="text-teal-fg">${ps.save_count ?? 0}</span></p>
              <p><span class="text-ink-muted">Snapshot Size:</span> <span class="text-ink">${ps.snapshot_size_kb ?? 0} KB</span></p>
              <p><span class="text-ink-muted">File Present on Disk:</span> <span class="text-ink">${ps.snapshot_exists ? 'YES (Verified)' : 'Pending'}</span></p>
            </div>
          `;
        }
      } catch {
        // Ignore
      }
    }

    function renderAuditExplorer() {
      const list = document.getElementById('dbms-audit-events-list');
      if (!list || !dbmsCache) return;
      const q = val('dbms-audit-search').trim().toLowerCase();
      const rows = (dbmsCache.audit_events || []).filter((e) =>
        !q || `${e.action} ${e.entity_type} ${e.entity_id ?? ''} ${e.actor_name} ${e.summary || e.details || ''}`.toLowerCase().includes(q)
      );
      list.innerHTML = rows.map((a) => `
        <div class="py-2.5 flex flex-wrap items-start justify-between gap-2">
          <div>
            <span class="font-mono text-teal-fg font-semibold">${esc(a.action)}</span>
            <span class="font-mono text-ink-dim ml-2">${esc(a.entity_type)} ${a.entity_id !== null && a.entity_id !== undefined ? '#' + esc(a.entity_id) : ''}</span>
            <p class="text-ink-muted mt-0.5">${esc(a.summary || a.details || '')} · Actor: <span class="text-ink">${esc(a.actor_name)}</span> (${esc(a.actor_role)})</p>
          </div>
          <span class="font-mono text-[10.5px] text-ink-dim shrink-0">${esc(a.created_at)}</span>
        </div>
      `).join('') || '<p class="py-6 text-center text-ink-muted">No matching audit events.</p>';
    }

    function renderErSvgDiagram() {
      const box = document.getElementById('er-svg-diagram');
      if (!box) return;
      const isDark = globalThis.SentinelTheme?.getResolvedTheme?.() === 'dark';
      const svgColors = isDark
        ? {
            edge: '#3D4759',
            cardFill: '#171C24',
            headFill: '#1D2430',
            defaultStroke: '#2A303A',
            accentStroke: '#C62828',
            titleFill: '#F5F5F5',
            pkFill: '#2DD4BF',
            fkFill: '#A1A1AA',
          }
        : {
            edge: '#B8C2D1',
            cardFill: '#FFFFFF',
            headFill: '#F0F2F5',
            defaultStroke: '#CBD2DC',
            accentStroke: '#B91C1C',
            titleFill: '#17191F',
            pkFill: '#0F766E',
            fkFill: '#646B76',
          };
      const entities = [
        { name: 'users', x: 30, y: 30, pk: 'user_id', fk: 'role, email (UQ)' },
        { name: 'police_stations', x: 30, y: 150, pk: 'station_id', fk: 'lat, lng, city' },
        { name: 'crime_categories', x: 30, y: 270, pk: 'category_id', fk: 'ipc_bns, sla_hours' },
        { name: 'officers', x: 270, y: 90, pk: 'officer_id', fk: 'FK user_id, station_id' },
        { name: 'crime_reports', x: 520, y: 150, pk: 'report_id', fk: 'FK reporter, cat, stn, off' },
        { name: 'suspects_and_witnesses', x: 780, y: 30, pk: 'person_id', fk: 'FK report_id (CASCADE)' },
        { name: 'investigation_logs', x: 780, y: 130, pk: 'log_id', fk: 'FK report_id, officer_id' },
        { name: 'evidence', x: 780, y: 230, pk: 'evidence_id', fk: 'FK report_id, sha256' },
        { name: 'documents', x: 520, y: 310, pk: 'document_id', fk: 'FK uploader, report, ev' },
        { name: 'chain_of_custody_logs', x: 780, y: 330, pk: 'custody_id', fk: 'FK evidence_id (CASCADE)' },
      ];
      const edges = [
        [190, 65, 270, 115],
        [190, 185, 270, 130],
        [190, 185, 520, 185],
        [190, 305, 520, 200],
        [190, 65, 520, 170],
        [430, 125, 520, 180],
        [680, 175, 780, 65],
        [680, 185, 780, 165],
        [680, 195, 780, 265],
        [600, 225, 600, 310],
        [860, 305, 860, 330],
      ];
      box.innerHTML = `
        <svg viewBox="0 0 980 410" class="w-full min-w-[760px] h-auto">
          ${edges.map(([x1, y1, x2, y2]) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${svgColors.edge}" stroke-width="1.6" stroke-dasharray="4 3"/>`).join('')}
          ${entities.map((e) => `
            <a href="/db-manager?table=${e.name}">
              <g class="cursor-pointer">
                <rect x="${e.x}" y="${e.y}" width="175" height="68" rx="8" fill="${svgColors.cardFill}" stroke="${e.name === 'documents' || e.name === 'crime_reports' ? svgColors.accentStroke : svgColors.defaultStroke}" stroke-width="1.5"/>
                <rect x="${e.x}" y="${e.y}" width="175" height="22" rx="8" fill="${svgColors.headFill}"/>
                <text x="${e.x + 10}" y="${e.y + 15}" fill="${svgColors.titleFill}" font-family="Spline Sans Mono, monospace" font-size="11" font-weight="600">${e.name}</text>
                <text x="${e.x + 10}" y="${e.y + 39}" fill="${svgColors.pkFill}" font-family="Spline Sans Mono, monospace" font-size="10">PK ${e.pk}</text>
                <text x="${e.x + 10}" y="${e.y + 56}" fill="${svgColors.fkFill}" font-family="Spline Sans Mono, monospace" font-size="9.5">${e.fk}</text>
              </g>
            </a>
          `).join('')}
        </svg>
      `;
    }

    pageRefreshers.erDiagram = renderErSvgDiagram;
    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (urlTab && ['sql', 'er', 'triggers', 'audit', 'edu'].includes(urlTab)) {
      switchDbmsTab(urlTab);
    }
  }

  // ========================================================================
  // 8. DEDICATED EVIDENCE REPOSITORY & CHAIN OF CUSTODY (/evidence)
  // ========================================================================
  async function initEvidencePage() {
    const { apiFetch, esc, showToast, state, openDossierById } = B();
    let evidenceData = { evidence: [], custody_logs: [] };

    const switchEvTab = (tab) => {
      document.querySelectorAll('.ev-tab-btn').forEach((b) => {
        const active = b.getAttribute('data-ev-tab') === tab;
        b.className = active
          ? 'ev-tab-btn px-3.5 py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold'
          : 'ev-tab-btn px-3.5 py-2 rounded-md bg-graphite border border-hairline text-ink-muted hover:text-ink font-label text-xs font-semibold';
      });
      ['repo', 'custody', 'verify'].forEach((t) => {
        document.getElementById(`ev-panel-${t}`)?.classList.toggle('hidden', t !== tab);
      });
    };
    document.querySelectorAll('.ev-tab-btn').forEach((b) => b.addEventListener('click', () => switchEvTab(b.getAttribute('data-ev-tab'))));

    async function loadEvidenceRepo() {
      const q = val('ev-search-input').trim();
      const type = val('ev-type-filter') || 'ALL';
      const qs = new URLSearchParams();
      if (q) qs.set('q', q);
      if (type !== 'ALL') qs.set('type', type);
      evidenceData = await apiFetch(`/api/evidence?${qs.toString()}`);
      const items = evidenceData.evidence || [];
      const sum = document.getElementById('ev-count-summary');
      if (sum) sum.textContent = `${items.length} exhibits · ${(evidenceData.custody_logs || []).length} custody logs`;

      const custForm = document.getElementById('ev-page-custody-form');
      if (custForm) custForm.classList.toggle('hidden', state.user?.role === 'citizen');
      const custSel = document.getElementById('ev-cust-select');
      if (custSel) {
        custSel.innerHTML = items.map((ev) => `<option value="${ev.evidence_id}">#${ev.evidence_id} · ${esc(ev.title)} (${esc(ev.fir_number)})</option>`).join('');
      }

      const grid = document.getElementById('ev-repo-grid');
      if (grid) {
        grid.innerHTML = items.map((ev) => {
          const isImg = (ev.mime_type || '').startsWith('image/');
          const url = `/static/${ev.file_path}`;
          return `
            <div class="bg-graphite rounded-xl border border-hairline p-4 cinema-shadow flex flex-col sm:flex-row justify-between gap-4">
              <div class="flex gap-3 min-w-0">
                ${isImg
                  ? `<button type="button" class="open-lightbox-btn w-20 h-20 rounded-lg overflow-hidden border border-hairline shrink-0" data-img="${esc(url)}" data-title="${esc(ev.title)}" data-meta="${esc(ev.evidence_type)} · ${ev.file_size_kb} KB" data-hash="${esc(ev.sha256_hash)}"><img src="${esc(url)}" alt="${esc(ev.title)}" class="w-full h-full object-cover"></button>`
                  : `<a href="${esc(url)}" target="_blank" class="w-20 h-20 rounded-lg border border-hairline bg-surface-well flex flex-col items-center justify-center shrink-0 text-ink-muted hover:text-ink"><span class="material-symbols-outlined">description</span><span class="font-mono text-[10px]">OPEN</span></a>`}
                <div class="min-w-0 space-y-1 text-xs">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <span class="font-mono text-teal-fg">${esc(ev.fir_number)}</span>
                    <span class="px-2 py-0.5 rounded bg-graphite-elevated border border-hairline font-mono text-[10px] text-ink">${esc(ev.evidence_type)}</span>
                  </div>
                  <p class="font-title text-sm font-semibold text-ink truncate">${esc(ev.title)}</p>
                  <p class="text-ink-muted truncate">${esc(ev.original_filename)} · ${ev.file_size_kb} KB · By ${esc(ev.uploader_name)}</p>
                  <p class="font-mono text-[10.5px] text-teal-fg break-all">SHA-256: ${esc(ev.sha256_hash)}</p>
                </div>
              </div>
              <div class="flex sm:flex-col items-end justify-between gap-2 shrink-0">
                <button type="button" data-verify-ev="${ev.evidence_id}" class="verify-ev-btn px-3 py-1 rounded bg-emerald-container text-on-emerald-container font-label text-[11px] font-semibold">Verify SHA-256</button>
                <span id="ev-verify-status-${ev.evidence_id}" class="font-mono text-[10.5px]"></span>
                <button type="button" data-ev-open-fir="${ev.report_id}" class="px-2.5 py-1 rounded border border-hairline text-ink-muted hover:text-ink hover:bg-graphite-hover font-label text-[11px]">Inspect FIR</button>
              </div>
            </div>`;
        }).join('') || '<p class="text-xs text-ink-muted p-6 bg-graphite rounded-xl border border-hairline">No forensic exhibits match the current filter.</p>';
        grid.querySelectorAll('[data-ev-open-fir]').forEach((b) => {
          b.addEventListener('click', () => openDossierById(Number(b.getAttribute('data-ev-open-fir'))));
        });
      }

      const ledger = document.getElementById('ev-custody-ledger');
      if (ledger) {
        ledger.innerHTML = (evidenceData.custody_logs || []).map((c) => `
          <div class="py-3 flex flex-wrap items-start justify-between gap-2">
            <div>
              <p class="text-ink"><span class="px-2 py-0.5 rounded bg-teal-container text-on-teal-container font-mono text-[10.5px] mr-1.5">${esc(c.action)}</span> <strong>${esc(c.evidence_title)}</strong> (${esc(c.fir_number)})</p>
              <p class="text-ink-muted mt-1">
                Custodian Flow: <span class="text-ink">${esc(c.previous_custodian || 'Intake')}</span> &rarr; <span class="text-teal-fg">${esc(c.new_custodian || c.handler_name)}</span> · ${esc(c.remarks || '')}
              </p>
            </div>
            <span class="font-mono text-[10.5px] text-ink-dim shrink-0">${esc(c.logged_at)}</span>
          </div>
        `).join('') || '<p class="py-6 text-center text-ink-muted">No custody events logged.</p>';
      }

      const verifyWrap = document.getElementById('ev-verify-table-wrap');
      if (verifyWrap) {
        verifyWrap.innerHTML = items.map((ev) => `
          <div class="p-3 rounded-lg bg-surface-well border border-hairline flex flex-wrap items-center justify-between gap-3">
            <div class="min-w-0">
              <p class="text-ink font-semibold">#${ev.evidence_id} · ${esc(ev.title)} (${esc(ev.fir_number)})</p>
              <p class="font-mono text-[10.5px] text-ink-muted break-all">Recorded Digest: ${esc(ev.sha256_hash)}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span id="ev-batch-status-${ev.evidence_id}" class="font-mono text-[11px] text-ink-muted">Pending audit</span>
              <button type="button" data-batch-verify="${ev.evidence_id}" class="px-3 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Verify</button>
            </div>
          </div>
        `).join('');
        verifyWrap.querySelectorAll('[data-batch-verify]').forEach((b) => {
          b.addEventListener('click', async () => {
            const id = b.getAttribute('data-batch-verify');
            const res = await apiFetch(`/api/evidence/${id}/verify`);
            const st = document.getElementById(`ev-batch-status-${id}`);
            if (st) {
              st.textContent = res.verified ? 'HASH MATCHED ✓' : 'TAMPERED / MISSING';
              st.className = `font-mono text-[11px] ${res.verified ? 'text-success-fg font-semibold' : 'text-danger-fg font-semibold'}`;
            }
          });
        });
      }
    }

    document.getElementById('ev-search-input')?.addEventListener('input', loadEvidenceRepo);
    document.getElementById('ev-type-filter')?.addEventListener('change', loadEvidenceRepo);
    document.getElementById('ev-refresh-btn')?.addEventListener('click', loadEvidenceRepo);
    document.getElementById('ev-verify-all-btn')?.addEventListener('click', async () => {
      for (const ev of (evidenceData.evidence || [])) {
        try {
          const res = await apiFetch(`/api/evidence/${ev.evidence_id}/verify`);
          const st = document.getElementById(`ev-batch-status-${ev.evidence_id}`);
          if (st) {
            st.textContent = res.verified ? 'HASH MATCHED ✓' : 'TAMPERED / MISSING';
            st.className = `font-mono text-[11px] ${res.verified ? 'text-success-fg font-semibold' : 'text-danger-fg font-semibold'}`;
          }
        } catch {
          // Ignore single item
        }
      }
      showToast('Batch SHA-256 verification finished', 'success');
    });

    document.getElementById('ev-page-custody-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const evId = val('ev-cust-select');
      if (!evId) return;
      try {
        await apiFetch(`/api/evidence/${evId}/custody`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: val('ev-cust-action'),
            previous_custodian: val('ev-cust-prev').trim() || undefined,
            new_custodian: val('ev-cust-new').trim() || undefined,
            remarks: val('ev-cust-remarks').trim(),
          }),
        });
        document.getElementById('ev-cust-remarks').value = '';
        showToast('Chain of custody transfer logged', 'success');
        await loadEvidenceRepo();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (urlTab && ['repo', 'custody', 'verify'].includes(urlTab)) switchEvTab(urlTab);
    pageRefreshers.evidence = loadEvidenceRepo;
    await loadEvidenceRepo();
  }

  // ========================================================================
  // 9. GEOGRAPHICAL CRIME MAP (/crime-map) — LEAFLET + CANVAS FALLBACK
  // ========================================================================
  async function initCrimeMapPage() {
    const { apiFetch, state, esc, severityBadgeClass, openDossierById } = B();

    const catSel = document.getElementById('map-filter-category');
    if (catSel) catSel.innerHTML = '<option value="ALL">All Categories</option>' + state.meta.categories.map((c) => `<option value="${c.category_id}">${esc(c.category_name)}</option>`).join('');
    const stnSel = document.getElementById('map-filter-station');
    if (stnSel) stnSel.innerHTML = '<option value="ALL">All Stations</option>' + state.meta.stations.map((s) => `<option value="${s.station_id}">${esc(s.station_name)}</option>`).join('');
    const offSel = document.getElementById('map-filter-officer');
    if (offSel) offSel.innerHTML = '<option value="ALL">All Officers</option>' + state.meta.officers.map((o) => `<option value="${o.officer_id}">${esc(o.full_name)}</option>`).join('');

    const mapCanvas = document.getElementById('crime-map-canvas');
    const engineBadge = document.getElementById('map-engine-badge');
    const useLeaflet = typeof globalThis.L !== 'undefined';

    if (useLeaflet && mapCanvas) {
      crimeMapInstance = globalThis.L.map(mapCanvas).setView([19.076, 72.8777], 11);
      crimeMapTileLayer = globalThis.L.tileLayer(getMapTileUrl(), {
        attribution: '&copy; OpenStreetMap &copy; CARTO',
        maxZoom: 18,
      }).addTo(crimeMapInstance);
      crimeMapHeatLayer = globalThis.L.layerGroup().addTo(crimeMapInstance);
      crimeMapStationsLayer = globalThis.L.layerGroup().addTo(crimeMapInstance);
      crimeMapMarkersLayer = typeof globalThis.L.markerClusterGroup === 'function'
        ? globalThis.L.markerClusterGroup({
            iconCreateFunction: (cluster) => globalThis.L.divIcon({
              html: `<div>${cluster.getChildCount()}</div>`,
              className: 'sentinel-cluster-icon',
              iconSize: [34, 34],
            }),
          }).addTo(crimeMapInstance)
        : globalThis.L.layerGroup().addTo(crimeMapInstance);
      if (engineBadge) engineBadge.textContent = 'LEAFLET + CLUSTERS';
    } else if (engineBadge) {
      engineBadge.textContent = 'CANVAS SPATIAL GRID';
    }

    function renderCrimeMapVisuals(data) {
      if (!data) return;
      const incidents = data.incidents || [];
      const stations = data.stations || [];
      const countEl = document.getElementById('map-incident-count');
      if (countEl) countEl.textContent = `${incidents.length} mapped`;

      const isDark = globalThis.SentinelTheme?.getResolvedTheme?.() === 'dark';
      const sevHex = { Critical: '#DC2626', High: '#F59E0B', Medium: '#0EA5E9', Low: '#16A34A' };
      const showClusters = document.getElementById('map-toggle-clusters')?.checked !== false;
      const showHeat = document.getElementById('map-toggle-heat')?.checked !== false;
      const showStations = document.getElementById('map-toggle-stations')?.checked !== false;

      if (useLeaflet && crimeMapInstance) {
        crimeMapMarkersLayer.clearLayers();
        crimeMapHeatLayer.clearLayers();
        crimeMapStationsLayer.clearLayers();

        if (showStations) {
          stations.forEach((s) => {
            globalThis.L.circle([s.latitude, s.longitude], { radius: 2600, color: isDark ? '#14B8A6' : '#0F766E', weight: 1, fillOpacity: 0.06 }).addTo(crimeMapStationsLayer);
            globalThis.L.circleMarker([s.latitude, s.longitude], { radius: 7, color: isDark ? '#2DD4BF' : '#0F766E', fillColor: isDark ? '#14B8A6' : '#0F766E', fillOpacity: 0.95 })
              .bindPopup(`<strong>${esc(s.station_name)}</strong><br/>${esc(s.jurisdiction_area)}<br/>Cases: ${s.total_cases} · Contact: ${esc(s.contact_number)}`)
              .addTo(crimeMapStationsLayer);
          });
        }
        if (showHeat) {
          (data.hotspots || []).forEach((h) => {
            const cnt = Number(h.incident_count || 0);
            const crit = Number(h.critical_or_high || 0);
            if (cnt > 0) {
              globalThis.L.circle([h.lat, h.lng], {
                radius: Math.min(3800, 900 + cnt * 450),
                color: '#DC2626',
                weight: 0,
                fillColor: crit > 0 ? '#DC2626' : '#F59E0B',
                fillOpacity: Math.min(0.32, 0.1 + cnt * 0.04),
              }).addTo(crimeMapHeatLayer);
            }
          });
        }
        if (showClusters) {
          incidents.forEach((m) => {
            const color = (m.status === 'Resolved' || m.status === 'Closed') ? '#16A34A' : (sevHex[m.severity_level] || '#0EA5E9');
            const marker = globalThis.L.circleMarker([m.latitude, m.longitude], {
              radius: m.severity_level === 'Critical' ? 9 : 7,
              color: isDark ? '#ffffff' : '#17191F',
              weight: 1.5,
              fillColor: color,
              fillOpacity: 0.92,
            });
            marker.bindPopup(`
              <div style="min-width:200px">
                <p style="font-family:monospace;font-size:11px;color:var(--teal-text);margin:0">${esc(m.fir_number)} · ${esc(m.severity_level)}</p>
                <p style="font-weight:600;margin:4px 0;color:var(--text-primary)">${esc(m.title)}</p>
                <p style="font-size:11px;color:var(--text-secondary);margin:0 0 6px">${esc(m.category_name)} · ${esc(m.status)}</p>
                <button type="button" data-map-inspect="${m.report_id}" style="background:#B91C1C;color:#fff;border:none;padding:4px 8px;border-radius:4px;font-size:11px;cursor:pointer">Open FIR Dossier</button>
              </div>
            `);
            marker.on('popupopen', () => {
              document.querySelector(`[data-map-inspect="${m.report_id}"]`)?.addEventListener('click', () => openDossierById(m.report_id));
            });
            crimeMapMarkersLayer.addLayer(marker);
          });
        }
      } else if (mapCanvas) {
        // Offline / Headless Spatial Canvas Grid Fallback
        mapCanvas.innerHTML = '<canvas id="spatial-fallback-canvas" class="w-full h-full"></canvas>';
        const cvs = document.getElementById('spatial-fallback-canvas');
        if (cvs) {
          cvs.width = mapCanvas.clientWidth || 720;
          cvs.height = mapCanvas.clientHeight || 540;
          const ctx = cvs.getContext('2d');
          ctx.fillStyle = isDark ? '#0B0D10' : '#F0F2F5';
          ctx.fillRect(0, 0, cvs.width, cvs.height);

          // Subtle spatial grid lines
          ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.045)' : 'rgba(23,25,31,0.06)';
          ctx.lineWidth = 1;
          for (let gx = 40; gx < cvs.width; gx += 40) {
            ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, cvs.height); ctx.stroke();
          }
          for (let gy = 40; gy < cvs.height; gy += 40) {
            ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(cvs.width, gy); ctx.stroke();
          }

          const allPts = [...incidents.map((i) => ({ lat: i.latitude, lng: i.longitude })), ...stations.map((s) => ({ lat: s.latitude, lng: s.longitude }))];
          const minLat = Math.min(...allPts.map((p) => p.lat), 18.9);
          const maxLat = Math.max(...allPts.map((p) => p.lat), 19.25);
          const minLng = Math.min(...allPts.map((p) => p.lng), 72.8);
          const maxLng = Math.max(...allPts.map((p) => p.lng), 73.05);
          const proj = (lat, lng) => ({
            x: 48 + ((lng - minLng) / Math.max(0.01, maxLng - minLng)) * (cvs.width - 96),
            y: cvs.height - 48 - ((lat - minLat) / Math.max(0.01, maxLat - minLat)) * (cvs.height - 96),
          });
          stations.forEach((s) => {
            const p = proj(s.latitude, s.longitude);
            ctx.fillStyle = isDark ? '#14B8A6' : '#0F766E';
            ctx.fillRect(p.x - 5, p.y - 5, 10, 10);
            ctx.fillStyle = isDark ? '#A1A1AA' : '#4B5563';
            ctx.font = '10px monospace';
            ctx.fillText(s.station_name, p.x + 8, p.y + 3);
          });
          incidents.forEach((m) => {
            const p = proj(m.latitude, m.longitude);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
            ctx.fillStyle = sevHex[m.severity_level] || '#0EA5E9';
            ctx.fill();
            ctx.strokeStyle = isDark ? '#ffffff' : '#17191F';
            ctx.stroke();
          });
        }
      }

      const hsEl = document.getElementById('map-hotspot-summary');
      if (hsEl) {
        hsEl.innerHTML = (data.hotspots || []).map((h) => `
          <div class="p-2.5 rounded-lg bg-surface-well border border-hairline flex items-center justify-between gap-2">
            <div>
              <p class="font-semibold text-ink">${esc(h.station_name)}</p>
              <p class="font-mono text-[10.5px] text-ink-muted">${h.critical_or_high ?? 0} high/critical</p>
            </div>
            <span class="px-2 py-0.5 rounded bg-crimson-tint text-danger-fg font-mono text-[11px] tabular-nums">${h.incident_count ?? 0} incidents</span>
          </div>
        `).join('') || '<p class="text-xs text-ink-muted">No hotspot clusters match filters.</p>';
      }

      const listEl = document.getElementById('map-incidents-list');
      if (listEl) {
        listEl.innerHTML = incidents.map((m) => `
          <div class="p-2.5 rounded-lg bg-surface-well border border-hairline flex items-start justify-between gap-2">
            <div class="min-w-0">
              <div class="flex items-center gap-1.5">
                <span class="font-mono text-teal-fg">${esc(m.fir_number)}</span>
                <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(m.severity_level)}">${esc(m.severity_level)}</span>
              </div>
              <p class="text-ink font-medium truncate mt-0.5">${esc(m.title)}</p>
              <p class="font-mono text-[10px] text-ink-dim">${esc(m.location_address)} (${m.latitude}, ${m.longitude})</p>
            </div>
            <button type="button" data-inspect-id="${m.report_id}" class="inspect-fir-btn px-2 py-1 rounded bg-graphite border border-hairline text-ink hover:bg-graphite-hover font-label text-[10.5px] shrink-0">View</button>
          </div>
        `).join('') || '<p class="text-ink-muted">No incidents match filter bounds.</p>';
      }
    }

    crimeMapVisualRenderer = renderCrimeMapVisuals;

    async function loadMapData() {
      const params = new URLSearchParams({
        category: val('map-filter-category') || 'ALL',
        severity: val('map-filter-severity') || 'ALL',
        status: val('map-filter-status') || 'ALL',
        station: val('map-filter-station') || 'ALL',
        officer: val('map-filter-officer') || 'ALL',
        date_from: val('map-date-from'),
        date_to: val('map-date-to'),
      });
      const data = await apiFetch(`/api/crime-map?${params.toString()}`);
      lastCrimeMapData = data;
      renderCrimeMapVisuals(data);
    }

    ['map-filter-category', 'map-filter-severity', 'map-filter-status', 'map-filter-station', 'map-filter-officer', 'map-date-from', 'map-date-to', 'map-toggle-clusters', 'map-toggle-heat', 'map-toggle-stations'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', loadMapData);
    });
    document.getElementById('map-filter-reset')?.addEventListener('click', () => {
      ['map-filter-category', 'map-filter-severity', 'map-filter-status', 'map-filter-station', 'map-filter-officer'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = 'ALL'; });
      ['map-date-from', 'map-date-to'].forEach((id) => { const el = document.getElementById(id); if (el) el.value = ''; });
      loadMapData();
    });
    document.getElementById('map-reset-view-btn')?.addEventListener('click', () => {
      if (crimeMapInstance) crimeMapInstance.setView([19.076, 72.8777], 11);
    });

    pageRefreshers['crime-map'] = loadMapData;
    await loadMapData();
  }

  // ========================================================================
  // 10. OPERATIONS: SLA, OFFICERS & STATIONS (/operations)
  // ========================================================================
  async function initOperationsPage() {
    const { apiFetch, state, esc, showToast, severityBadgeClass, loadSessionAndMeta } = B();

    const switchOpsTab = (tab) => {
      document.querySelectorAll('.ops-tab-btn').forEach((b) => {
        const active = b.getAttribute('data-ops-tab') === tab;
        b.className = active
          ? 'ops-tab-btn px-3.5 py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold'
          : 'ops-tab-btn px-3.5 py-2 rounded-md bg-graphite border border-hairline text-ink-muted hover:text-ink font-label text-xs font-semibold';
      });
      ['sla', 'officers', 'stations'].forEach((t) => {
        document.getElementById(`ops-panel-${t}`)?.classList.toggle('hidden', t !== tab);
      });
    };
    document.querySelectorAll('.ops-tab-btn').forEach((b) => b.addEventListener('click', () => switchOpsTab(b.getAttribute('data-ops-tab'))));

    const offStnSel = document.getElementById('ops-off-station');
    if (offStnSel) {
      offStnSel.innerHTML = (state.meta.stations || []).map((s) => `<option value="${s.station_id}">${esc(s.station_name)}</option>`).join('');
    }

    async function loadOperations() {
      const data = await apiFetch('/api/operations/overview');
      const role = state.user?.role || 'citizen';

      if (role !== 'citizen') {
        const overdue = data.overdue_cases || [];
        const ob = document.getElementById('ops-overdue-badge');
        if (ob) ob.textContent = `${overdue.length} Overdue`;

        const oList = document.getElementById('ops-overdue-list');
        if (oList) {
          oList.innerHTML = overdue.map((c) => `
            <div class="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
              <div>
                <div class="flex items-center gap-2">
                  <span class="font-mono text-ink font-semibold">${esc(c.fir_number)}</span>
                  <span class="px-1.5 py-0.5 rounded font-label text-[10px] ${severityBadgeClass(c.severity_level)}">${esc(c.severity_level)}</span>
                  <span class="font-mono text-danger-fg tabular-nums">+${c.hours_overdue}h over ${c.sla_hours}h SLA</span>
                </div>
                <p class="text-ink mt-0.5">${esc(c.title)}</p>
                <p class="text-ink-muted">${esc(c.station_name)} · Officer: ${esc(c.officer_name)}</p>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button type="button" data-inspect-id="${c.report_id}" class="inspect-fir-btn px-2.5 py-1 rounded bg-graphite-elevated border border-hairline text-ink hover:bg-graphite-hover font-label text-[11px]">Inspect</button>
                <button type="button" data-escalate-fir="${c.report_id}" class="px-3 py-1 rounded bg-crimson hover:bg-crimson-bright text-white font-label text-[11px] font-semibold">Escalate SLA</button>
              </div>
            </div>
          `).join('') || '<p class="py-6 text-success-fg text-xs">Zero overdue SLA cases.</p>';
          oList.querySelectorAll('[data-escalate-fir]').forEach((b) => {
            b.addEventListener('click', async () => {
              const rid = Number(b.getAttribute('data-escalate-fir'));
              try {
                await apiFetch('/api/sla/escalate', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ report_id: rid, reason: 'Operational escalation via SLA Operations Desk' }),
                });
                showToast('SLA escalation logged & Command notified', 'success');
                await loadOperations();
              } catch (err) {
                showToast(err.message, 'error');
              }
            });
          });
        }

        const appList = document.getElementById('ops-approaching-list');
        if (appList) {
          appList.innerHTML = (data.warning_cases || []).map((a) => {
            const leftHrs = Math.max(0, Number(((a.sla_hours || 0) - (a.hours_elapsed || 0)).toFixed(1)));
            return `
            <div class="py-2.5 flex items-center justify-between gap-2">
              <div class="min-w-0">
                <span class="font-mono text-warning-fg">${esc(a.fir_number)}</span>
                <p class="text-ink truncate">${esc(a.title)}</p>
              </div>
              <span class="font-mono text-warning-fg shrink-0">${leftHrs}h left</span>
            </div>`;
          }).join('') || '<p class="py-4 text-ink-muted">No cases within approaching warning window.</p>';
        }

        const escList = document.getElementById('ops-escalations-list');
        if (escList) {
          escList.innerHTML = (data.escalations || []).map((e) => `
            <div class="py-2.5 space-y-0.5">
              <div class="flex justify-between font-mono text-[10.5px]">
                <span class="text-accent-fg">${esc(e.fir_number)}</span>
                <span class="text-ink-dim">${esc(e.created_at)}</span>
              </div>
              <p class="text-ink">${esc(e.reason)}</p>
              <p class="text-ink-muted">Escalated by ${esc(e.escalated_by_name)}</p>
            </div>
          `).join('') || '<p class="py-4 text-ink-muted">No SLA escalations recorded yet.</p>';
        }

        const offBody = document.getElementById('ops-officers-tbody');
        if (offBody) {
          offBody.innerHTML = (data.officers || []).map((o) => `
            <tr>
              <td class="py-3 pr-3"><p class="font-semibold text-ink">${esc(o.full_name)}</p><p class="text-[11px] text-ink-muted">${esc(o.rank)} · ${esc(o.email)}</p></td>
              <td class="py-3 px-2 font-mono text-teal-fg">${esc(o.badge_number)}</td>
              <td class="py-3 px-2 text-ink-muted">${esc(o.station_name)}</td>
              <td class="py-3 px-2 text-right font-mono text-ink tabular-nums">${o.active_case_count}</td>
              <td class="py-3 px-2 text-right font-mono text-success-fg tabular-nums">${o.resolved_count ?? 0}</td>
              <td class="py-3 pl-2 text-right font-mono text-[11px] text-ink">${esc(o.availability_status || 'On Duty')}</td>
            </tr>
          `).join('');
        }
      }

      const stGrid = document.getElementById('ops-stations-grid');
      if (stGrid) {
        stGrid.innerHTML = (data.stations || []).map((s) => `
          <div class="bg-graphite rounded-xl border border-hairline p-4 cinema-shadow space-y-2 text-xs">
            <div class="flex items-start justify-between gap-2">
              <div>
                <h3 class="font-title text-sm font-semibold text-ink">${esc(s.station_name)}</h3>
                <p class="text-ink-muted">${esc(s.jurisdiction_area)} · ${esc(s.city)}</p>
              </div>
              <span class="font-mono text-[11px] text-teal-fg shrink-0">${esc(s.contact_number)}</span>
            </div>
            <div class="grid grid-cols-3 gap-2 pt-2 border-t border-hairline font-mono text-[11px]">
              <div><span class="text-ink-dim block">CASES</span><strong class="text-ink">${s.total_cases}</strong></div>
              <div><span class="text-ink-dim block">ACTIVE</span><strong class="text-teal-fg">${s.active_cases}</strong></div>
              <div><span class="text-ink-dim block">OFFICERS</span><strong class="text-ink">${s.officers_count ?? 0}</strong></div>
            </div>
            <p class="font-mono text-[10px] text-ink-dim">GPS: ${s.latitude}, ${s.longitude}</p>
          </div>
        `).join('');
      }
    }

    document.getElementById('ops-refresh-btn')?.addEventListener('click', loadOperations);

    document.getElementById('ops-add-officer-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/officers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            full_name: val('ops-off-name').trim(),
            email: val('ops-off-email').trim(),
            phone: val('ops-off-phone').trim(),
            badge_number: val('ops-off-badge').trim(),
            rank: val('ops-off-rank'),
            specialization: val('ops-off-spec').trim() || 'General Investigation',
            station_id: Number(val('ops-off-station')),
          }),
        });
        e.target.reset();
        showToast('Officer commissioned successfully', 'success');
        await Promise.all([loadSessionAndMeta(), loadOperations()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('ops-add-station-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/stations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            station_name: val('ops-stn-name').trim(),
            jurisdiction_area: val('ops-stn-jurisdiction').trim(),
            city: val('ops-stn-city').trim(),
            contact_number: val('ops-stn-contact').trim(),
            latitude: Number(val('ops-stn-lat')),
            longitude: Number(val('ops-stn-lng')),
          }),
        });
        e.target.reset();
        showToast('Police station registered', 'success');
        await Promise.all([loadSessionAndMeta(), loadOperations()]);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (state.user?.role === 'citizen') switchOpsTab('stations');
    else if (urlTab && ['sla', 'officers', 'stations'].includes(urlTab)) switchOpsTab(urlTab);
    pageRefreshers.operations = async () => {
      if (state.user?.role === 'citizen') switchOpsTab('stations');
      await loadOperations();
    };
    await loadOperations();
  }

  // ========================================================================
  // 11. REPORTS & EXPORT CENTER (/reports-center)
  // ========================================================================
  async function initReportsCenterPage() {
    const { apiFetch, state, esc } = B();

    const stnSel = document.getElementById('rc-filter-station');
    if (stnSel) {
      stnSel.innerHTML = '<option value="ALL">All Stations</option>' +
        state.meta.stations.map((s) => `<option value="${s.station_id}">${esc(s.station_name)}</option>`).join('');
    }

    let types = [];
    const typesList = document.getElementById('rc-types-list');
    const renderTypeButtons = () => {
      if (!typesList) return;
      typesList.innerHTML = types.map((t) => {
        const active = t.key === selectedReportType;
        return `<button type="button" data-rc-type="${esc(t.key)}" class="w-full text-left px-3 py-2 rounded-lg text-xs font-label transition-colors ${active ? 'bg-crimson text-white font-semibold' : 'bg-surface-well border border-hairline text-ink-muted hover:text-ink'}">${esc(t.label)}</button>`;
      }).join('');
      typesList.querySelectorAll('[data-rc-type]').forEach((b) => {
        b.addEventListener('click', () => {
          selectedReportType = b.getAttribute('data-rc-type');
          renderTypeButtons();
          loadPreview();
        });
      });
    };

    const getQuery = () => {
      const p = new URLSearchParams({ type: selectedReportType });
      if (val('rc-filter-station') && val('rc-filter-station') !== 'ALL') p.set('station_id', val('rc-filter-station'));
      if (val('rc-filter-status') && val('rc-filter-status') !== 'ALL') p.set('status', val('rc-filter-status'));
      if (val('rc-date-from')) p.set('date_from', val('rc-date-from'));
      if (val('rc-date-to')) p.set('date_to', val('rc-date-to'));
      return p;
    };

    async function loadPreview() {
      const p = getQuery();
      const data = await apiFetch(`/api/reports-center/preview?${p.toString()}`);
      const titleEl = document.getElementById('rc-active-title');
      const badgeEl = document.getElementById('rc-row-badge');
      const thead = document.getElementById('rc-preview-thead');
      const tbody = document.getElementById('rc-preview-tbody');
      const cols = data.columns || [];
      const rows = data.rows || [];
      if (titleEl) titleEl.textContent = data.title || selectedReportType;
      if (badgeEl) badgeEl.textContent = `${rows.length} rows`;
      if (thead) thead.innerHTML = `<tr>${cols.map((c) => `<th class="px-3 py-2 whitespace-nowrap">${esc(c)}</th>`).join('')}</tr>`;
      if (tbody) {
        tbody.innerHTML = rows.length === 0
          ? `<tr><td colspan="${Math.max(1, cols.length)}" class="px-4 py-8 text-center text-ink-muted">No rows match selected report criteria.</td></tr>`
          : rows.map((r) => `<tr>${cols.map((c) => `<td class="px-3 py-2 font-mono text-[11px] text-ink max-w-[240px] truncate">${esc(r[c] ?? '')}</td>`).join('')}</tr>`).join('');
      }
    }

    async function loadReportCenter() {
      const typesPayload = await apiFetch('/api/reports-center/types');
      types = typesPayload.report_types || [];
      if (types.length && !types.some((t) => t.key === selectedReportType)) {
        selectedReportType = types[0].key;
      }
      renderTypeButtons();
      await loadPreview();
    }

    ['rc-filter-station', 'rc-filter-status', 'rc-date-from', 'rc-date-to'].forEach((id) => {
      document.getElementById(id)?.addEventListener('change', loadPreview);
    });

    const triggerDownload = (format) => {
      const p = getQuery();
      p.set('format', format);
      window.location.href = `/api/reports-center/export?${p.toString()}`;
    };
    document.getElementById('rc-export-pdf-btn')?.addEventListener('click', () => triggerDownload('pdf'));
    document.getElementById('rc-export-xlsx-btn')?.addEventListener('click', () => triggerDownload('xlsx'));
    document.getElementById('rc-export-csv-btn')?.addEventListener('click', () => triggerDownload('csv'));

    pageRefreshers['reports-center'] = loadReportCenter;
    await loadReportCenter();
  }

  // ========================================================================
  // 12. ADMIN CONTROL PANEL (/admin)
  // ========================================================================
  async function initAdminPage() {
    const { apiFetch, esc, showToast } = B();

    const switchAdmTab = (tab) => {
      document.querySelectorAll('.adm-tab-btn').forEach((b) => {
        const active = b.getAttribute('data-adm-tab') === tab;
        b.className = active
          ? 'adm-tab-btn px-3.5 py-2 rounded-md bg-crimson text-white font-label text-xs font-semibold'
          : 'adm-tab-btn px-3.5 py-2 rounded-md bg-graphite border border-hairline text-ink-muted hover:text-ink font-label text-xs font-semibold';
      });
      ['users', 'security', 'settings'].forEach((t) => {
        document.getElementById(`adm-panel-${t}`)?.classList.toggle('hidden', t !== tab);
      });
    };
    document.querySelectorAll('.adm-tab-btn').forEach((b) => b.addEventListener('click', () => switchAdmTab(b.getAttribute('data-adm-tab'))));

    async function loadAdminOverview() {
      const data = await apiFetch('/api/admin/overview');
      const uBody = document.getElementById('adm-users-tbody');
      if (uBody) {
        uBody.innerHTML = (data.users || []).map((u) => `
          <tr>
            <td class="py-2.5 pr-3"><strong class="text-ink">#${u.user_id} · ${esc(u.full_name)}</strong><p class="font-mono text-[10.5px] text-ink-muted">${esc(u.phone)}</p></td>
            <td class="py-2.5 px-2 font-mono text-ink">${esc(u.email)}</td>
            <td class="py-2.5 px-2">
              <select data-user-role="${u.user_id}" class="rounded border border-hairline bg-surface-well text-ink font-mono text-[11px] px-2 py-1">
                <option value="admin" ${u.role === 'admin' ? 'selected' : ''}>admin</option>
                <option value="officer" ${u.role === 'officer' ? 'selected' : ''}>officer</option>
                <option value="citizen" ${u.role === 'citizen' ? 'selected' : ''}>citizen</option>
              </select>
            </td>
            <td class="py-2.5 px-2 font-mono">${u.is_verified ? '<span class="text-success-fg">Verified</span>' : '<span class="text-warning-fg">Pending</span>'}</td>
            <td class="py-2.5 px-2 font-mono text-[11px] text-ink-muted">${esc(u.created_at)}</td>
            <td class="py-2.5 pl-2 text-right">
              <button type="button" data-toggle-verify="${u.user_id}" data-next-verify="${u.is_verified ? 0 : 1}" class="px-2.5 py-1 rounded border border-hairline bg-graphite-elevated text-ink hover:bg-graphite-hover font-label text-[11px]">${u.is_verified ? 'Suspend' : 'Verify'}</button>
            </td>
          </tr>
        `).join('');

        uBody.querySelectorAll('[data-user-role]').forEach((sel) => {
          sel.addEventListener('change', async () => {
            await apiFetch(`/api/admin/users/${sel.getAttribute('data-user-role')}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ role: sel.value }),
            });
            showToast('User role updated & audit logged', 'success');
            await loadAdminOverview();
          });
        });

        uBody.querySelectorAll('[data-toggle-verify]').forEach((btn) => {
          btn.addEventListener('click', async () => {
            await apiFetch(`/api/admin/users/${btn.getAttribute('data-toggle-verify')}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ is_verified: Number(btn.getAttribute('data-next-verify')) }),
            });
            showToast('Verification status updated', 'success');
            await loadAdminOverview();
          });
        });
      }

      const rbac = document.getElementById('adm-rbac-tbody');
      if (rbac) {
        const matrix = [
          ['Dashboard & Role Analytics', 'Full Global', 'Assigned + Precinct', 'Own FIRs'],
          ['FIR Create / Edit / Delete', 'Create / Edit / Delete', 'Create / Edit Assigned', 'Create / Edit Own Pending'],
          ['Investigation Workbench & Custody', 'Full Control', 'Full Control', 'Read-Only Own Cases'],
          ['Geographical Crime Map & Operations', 'Full + CRUD', 'Full Read + Escalate', 'Stations Directory Only'],
          ['Database Manager & Snapshots', 'Full Read/Write/Backup', 'No Access', 'No Access'],
        ];
        rbac.innerHTML = matrix.map(([cap, a, o, c]) => `
          <tr>
            <td class="py-2 pr-4 font-semibold text-ink">${esc(cap)}</td>
            <td class="py-2 px-3 font-mono text-accent-fg">${esc(a)}</td>
            <td class="py-2 px-3 font-mono text-teal-fg">${esc(o)}</td>
            <td class="py-2 px-3 font-mono text-ink-muted">${esc(c)}</td>
          </tr>
        `).join('');
      }

      const fc = document.getElementById('adm-failed-count');
      if (fc) fc.textContent = String((data.failed_logins || []).length);
      const fl = document.getElementById('adm-failed-logins-list');
      if (fl) {
        fl.innerHTML = (data.failed_logins || []).map((f) => `
          <div class="py-2 flex justify-between gap-2">
            <div>
              <p class="text-danger-fg font-mono">${esc(f.email)}</p>
              <p class="text-ink-muted">${esc(f.reason)} · IP ${esc(f.ip_address || f.ip || 'local')}</p>
            </div>
            <span class="font-mono text-[10.5px] text-ink-dim shrink-0">${esc(f.attempted_at)}</span>
          </div>
        `).join('') || '<p class="py-4 text-ink-muted">Zero failed authentication attempts recorded.</p>';
      }

      const al = document.getElementById('adm-audit-log-list');
      if (al) {
        al.innerHTML = (data.audit_events || []).map((a) => `
          <div class="py-2 flex justify-between gap-2">
            <div>
              <p class="text-ink"><span class="font-mono text-teal-fg">${esc(a.action)}</span> · ${esc(a.summary || a.details || '')}</p>
              <p class="text-ink-muted">${esc(a.actor_name)} (${esc(a.actor_role)})</p>
            </div>
            <span class="font-mono text-[10.5px] text-ink-dim shrink-0">${esc(a.created_at)}</span>
          </div>
        `).join('');
      }

      const st = data.system_settings || {};
      if (document.getElementById('set-max-upload')) document.getElementById('set-max-upload').value = st.max_upload_mb ?? 16;
      if (document.getElementById('set-sla-warn-pct')) document.getElementById('set-sla-warn-pct').value = st.sla_warning_threshold_pct ?? 75;
      if (document.getElementById('set-dup-threshold')) document.getElementById('set-dup-threshold').value = st.duplicate_similarity_threshold ?? 0.42;
      if (document.getElementById('set-allow-anon')) document.getElementById('set-allow-anon').checked = Boolean(st.allow_anonymous_reporting);

      const ps = data.persistence || {};
      const pEl = document.getElementById('adm-persistence-info');
      if (pEl) {
        pEl.innerHTML = `
          <p><span class="text-ink">Storage Engine:</span> ${esc(ps.mode)}</p>
          <p><span class="text-ink">Snapshot Path:</span> /data/sentineldb_snapshot.json (${ps.snapshot_size_kb} KB)</p>
          <p><span class="text-ink">Last Persisted:</span> ${esc(ps.last_persisted_at || 'Startup')} (${ps.save_count} writes)</p>
        `;
      }
    }

    document.getElementById('adm-refresh-btn')?.addEventListener('click', loadAdminOverview);
    document.getElementById('adm-settings-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiFetch('/api/admin/settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            max_upload_mb: Number(val('set-max-upload')),
            sla_warning_threshold_pct: Number(val('set-sla-warn-pct')),
            duplicate_similarity_threshold: Number(val('set-dup-threshold')),
            allow_anonymous_reporting: Boolean(document.getElementById('set-allow-anon')?.checked),
          }),
        });
        showToast('System settings saved & persisted', 'success');
        await loadAdminOverview();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('adm-reset-seed-btn')?.addEventListener('click', async () => {
      if (!confirm('Reset all relational tables back to initial forensic seed data?')) return;
      try {
        await apiFetch('/api/admin/reset-seed', { method: 'POST' });
        showToast('Database reset to clean baseline', 'success');
        await loadAdminOverview();
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('adm-restore-btn')?.addEventListener('click', async () => {
      const fileInp = document.getElementById('adm-restore-file');
      const file = fileInp?.files?.[0];
      if (!file) { showToast('Choose a snapshot .json file first', 'warn'); return; }
      try {
        const text = await file.text();
        const json = JSON.parse(text);
        await apiFetch('/api/admin/restore', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(json),
        });
        showToast('Database restored from snapshot', 'success');
        await loadAdminOverview();
      } catch (err) {
        showToast(`Restore failed: ${err.message}`, 'error');
      }
    });

    const urlTab = new URLSearchParams(window.location.search).get('tab');
    if (urlTab && ['users', 'security', 'settings'].includes(urlTab)) switchAdmTab(urlTab);
    pageRefreshers.admin = loadAdminOverview;
    await loadAdminOverview();
  }

  // ========================================================================
  // PUBLIC HOOK EXPORT
  // ========================================================================
  async function onPageInit(page) {
    initSidebarAndTopbar();
    initAiWidget();
    initEditDeleteFirModals();

    window.addEventListener('sentinel:themechange', () => {
      const tileUrl = getMapTileUrl();
      if (intakeTileLayer && typeof intakeTileLayer.setUrl === 'function') {
        intakeTileLayer.setUrl(tileUrl);
      }
      if (crimeMapTileLayer && typeof crimeMapTileLayer.setUrl === 'function') {
        crimeMapTileLayer.setUrl(tileUrl);
      }
      if (typeof crimeMapVisualRenderer === 'function' && lastCrimeMapData) {
        crimeMapVisualRenderer(lastCrimeMapData);
      }
      if (typeof pageRefreshers.erDiagram === 'function') {
        pageRefreshers.erDiagram();
      }
    });

    if (page === 'file-fir') initFileFirExtras();
    else if (page === 'workbench') initWorkbenchExtras();
    else if (page === 'db-manager') initDbManagerExtras();
    else if (page === 'sql-console') await initSqlConsoleExtras();
    else if (page === 'evidence') await initEvidencePage();
    else if (page === 'crime-map') await initCrimeMapPage();
    else if (page === 'operations') await initOperationsPage();
    else if (page === 'reports-center') await initReportsCenterPage();
    else if (page === 'admin') await initAdminPage();
  }

  async function onPageRefresh(page) {
    if (typeof pageRefreshers[page] === 'function') {
      return pageRefreshers[page]();
    }
    return null;
  }

  globalThis.SentinelExtra = {
    bindDashboardFilters,
    getDashboardFilterQuery,
    renderDashboardExtras,
    syncIntakePersonsJson,
    resetIntakeExtras,
    renderWorkbenchExtras,
    onPageInit,
    onPageRefresh,
  };
})();
