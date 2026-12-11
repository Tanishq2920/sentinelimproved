(function () {
  'use strict';

  const STORAGE_KEY = 'sentineldb_theme';
  const VALID_PREFS = new Set(['light', 'dark', 'system']);
  const mql = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

  function normalizePref(val) {
    return VALID_PREFS.has(val) ? val : 'system';
  }

  function getPreference() {
    try {
      return normalizePref(localStorage.getItem(STORAGE_KEY) || 'system');
    } catch {
      return 'system';
    }
  }

  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    return mql && mql.matches ? 'dark' : 'light';
  }

  function getResolvedTheme() {
    return resolveTheme(getPreference());
  }

  function getCssVar(name, fallback) {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  }

  function getChartPalette() {
    const isDark = getResolvedTheme() === 'dark';
    return isDark
      ? {
          isDark: true,
          text: '#A1A1AA',
          legend: '#F5F5F5',
          grid: 'rgba(255, 255, 255, 0.07)',
          doughnutBorder: '#171C24',
          tooltipBg: '#1D2430',
          tooltipBorder: '#2A303A',
          tooltipTitle: '#F5F5F5',
          tooltipBody: '#D4D4D8',
          intakeLine: '#DC2626',
          intakeFill: 'rgba(220, 38, 38, 0.18)',
          resolvedLine: '#16A34A',
          resolvedFill: 'rgba(22, 163, 74, 0.14)',
          catTotal: '#C62828',
          catResolved: '#16A34A',
          stationBar: '#14B8A6',
        }
      : {
          isDark: false,
          text: '#646B76',
          legend: '#17191F',
          grid: 'rgba(23, 25, 31, 0.08)',
          doughnutBorder: '#FFFFFF',
          tooltipBg: '#FFFFFF',
          tooltipBorder: '#E1E5EB',
          tooltipTitle: '#17191F',
          tooltipBody: '#4B5563',
          intakeLine: '#B91C1C',
          intakeFill: 'rgba(185, 28, 28, 0.12)',
          resolvedLine: '#15803D',
          resolvedFill: 'rgba(21, 128, 61, 0.12)',
          catTotal: '#B91C1C',
          catResolved: '#15803D',
          stationBar: '#0F766E',
        };
  }

  function syncCharts() {
    if (typeof globalThis.Chart === 'undefined') return;
    const p = getChartPalette();
    const Chart = globalThis.Chart;
    Chart.defaults.color = p.text;
    if (Chart.defaults.plugins?.legend?.labels) {
      Chart.defaults.plugins.legend.labels.color = p.legend;
    }

    const instances = Chart.instances ? Object.values(Chart.instances) : [];
    instances.forEach((chart) => {
      if (!chart || !chart.options) return;
      if (chart.options.plugins?.legend?.labels) {
        chart.options.plugins.legend.labels.color = p.legend;
      }
      if (!chart.options.plugins) chart.options.plugins = {};
      chart.options.plugins.tooltip = Object.assign({}, chart.options.plugins.tooltip || {}, {
        backgroundColor: p.tooltipBg,
        borderColor: p.tooltipBorder,
        borderWidth: 1,
        titleColor: p.tooltipTitle,
        bodyColor: p.tooltipBody,
      });

      if (chart.options.scales) {
        Object.keys(chart.options.scales).forEach((axisKey) => {
          const axis = chart.options.scales[axisKey];
          if (!axis) return;
          if (axis.grid) axis.grid.color = p.grid;
          if (axis.ticks) axis.ticks.color = p.text;
        });
      }

      if (chart.config?.type === 'doughnut' && chart.data?.datasets) {
        chart.data.datasets.forEach((ds) => {
          ds.borderColor = p.doughnutBorder;
        });
      }

      if (chart.canvas?.id === 'chart-monthly-trends' && chart.data?.datasets?.length >= 2) {
        chart.data.datasets[0].borderColor = p.intakeLine;
        chart.data.datasets[0].backgroundColor = p.intakeFill;
        chart.data.datasets[1].borderColor = p.resolvedLine;
        chart.data.datasets[1].backgroundColor = p.resolvedFill;
      }

      if (chart.canvas?.id === 'chart-category' && chart.data?.datasets?.length >= 2) {
        chart.data.datasets[0].backgroundColor = p.catTotal;
        chart.data.datasets[1].backgroundColor = p.catResolved;
      }

      if (chart.canvas?.id === 'chart-station' && chart.data?.datasets?.length >= 1) {
        chart.data.datasets[0].backgroundColor = p.stationBar;
      }

      chart.update('none');
    });
  }

  function syncThemeControls(resolved, pref) {
    const isDark = resolved === 'dark';
    const nextLabel = isDark ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    const activeText = pref === 'system'
      ? `${isDark ? 'Dark' : 'Light'} (Auto)`
      : (isDark ? 'Dark Mode' : 'Light Mode');

    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      const iconEl = btn.querySelector('[data-theme-icon]');
      const labelEl = btn.querySelector('[data-theme-label]');
      // Sun icon in Dark Mode, Moon icon in Light Mode
      if (iconEl) iconEl.textContent = isDark ? 'light_mode' : 'dark_mode';
      if (labelEl) labelEl.textContent = activeText;
      btn.setAttribute('title', `Active: ${activeText} — ${nextLabel}`);
      btn.setAttribute('aria-label', `Active: ${activeText} — ${nextLabel}`);
    });

    document.querySelectorAll('[data-theme-choice]').forEach((card) => {
      const choice = card.getAttribute('data-theme-choice');
      const selected = choice === pref;
      card.setAttribute('aria-pressed', selected ? 'true' : 'false');
      card.classList.toggle('border-crimson', selected);
      card.classList.toggle('bg-crimson-tint', selected);
      card.classList.toggle('border-hairline', !selected);
      card.classList.toggle('bg-surface-well', !selected);
      const badge = card.querySelector('[data-theme-check]');
      if (badge) badge.classList.toggle('hidden', !selected);
    });

    const activeBadge = document.getElementById('settings-active-theme-badge');
    if (activeBadge) {
      activeBadge.textContent = `${resolved.toUpperCase()} (${pref === 'system' ? 'SYSTEM DEFAULT' : 'MANUAL'})`;
    }
  }

  function applyTheme(pref, emitEvent = true) {
    const normalized = normalizePref(pref);
    const resolved = resolveTheme(normalized);
    const root = document.documentElement;
    root.setAttribute('data-theme', resolved);
    root.setAttribute('data-theme-pref', normalized);
    root.classList.toggle('dark', resolved === 'dark');
    root.style.colorScheme = resolved;

    syncThemeControls(resolved, normalized);
    syncCharts();

    if (emitEvent) {
      window.dispatchEvent(new CustomEvent('sentinel:themechange', {
        detail: { theme: resolved, preference: normalized },
      }));
    }
    return resolved;
  }

  function setPreference(pref) {
    const normalized = normalizePref(pref);
    try {
      localStorage.setItem(STORAGE_KEY, normalized);
    } catch {
      // Ignore storage failures
    }
    return applyTheme(normalized, true);
  }

  function toggle() {
    const current = getResolvedTheme();
    return setPreference(current === 'dark' ? 'light' : 'dark');
  }

  function bindControls() {
    document.addEventListener('click', (e) => {
      const toggleBtn = e.target.closest('[data-theme-toggle]');
      if (toggleBtn) {
        toggle();
        return;
      }

      const choiceBtn = e.target.closest('[data-theme-choice]');
      if (choiceBtn) {
        setPreference(choiceBtn.getAttribute('data-theme-choice'));
        return;
      }

      if (e.target.closest('#user-settings-open-btn')) {
        syncThemeControls(getResolvedTheme(), getPreference());
        document.getElementById('user-settings-modal')?.classList.remove('hidden');
        return;
      }

      if (e.target.closest('#close-user-settings-modal') || e.target.closest('#close-user-settings-footer')) {
        document.getElementById('user-settings-modal')?.classList.add('hidden');
      }
    });

    if (mql) {
      const onSystemChange = () => {
        if (getPreference() === 'system') {
          applyTheme('system', true);
        }
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onSystemChange);
      } else if (typeof mql.addListener === 'function') {
        mql.addListener(onSystemChange);
      }
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    const pref = getPreference();
    applyTheme(pref, false);
    requestAnimationFrame(() => {
      document.documentElement.classList.add('theme-ready');
    });
  });

  bindControls();

  globalThis.SentinelTheme = {
    getPreference,
    getResolvedTheme,
    setPreference,
    toggle,
    getChartPalette,
    getCssVar,
    syncCharts,
  };
})();
