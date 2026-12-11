import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';
import {
  TABLE_REGISTRY,
  dbStore,
  getFullFirSummary,
  getOverdueSlaCases,
  getPersistenceStatus,
  getStationPerformanceAnalytics,
  nowTimestamp,
} from './db.js';

export const REPORT_TYPES = [
  { key: 'individual_fir', label: 'Individual FIR Report', staffOnly: false, supportsReportId: true },
  { key: 'complete_dossier', label: 'Complete Case Dossier', staffOnly: false, supportsReportId: true },
  { key: 'monthly_crime', label: 'Monthly Crime Report', staffOnly: true },
  { key: 'annual_crime', label: 'Annual Crime Report', staffOnly: true },
  { key: 'station_performance', label: 'Station Performance Report', staffOnly: true },
  { key: 'officer_workload', label: 'Officer Workload Report', staffOnly: true },
  { key: 'evidence_inventory', label: 'Evidence Inventory Report', staffOnly: false },
  { key: 'chain_of_custody', label: 'Chain of Custody Report', staffOnly: true },
  { key: 'sla_breach', label: 'SLA Breach Report', staffOnly: true },
  { key: 'investigation_activity', label: 'Investigation Activity Report', staffOnly: true },
  { key: 'document_inventory', label: 'Document Inventory Report', staffOnly: false },
  { key: 'database_statistics', label: 'Database Statistics Report', staffOnly: true },
];

function applyFilters(rows, filters = {}) {
  let out = rows;
  if (filters.station_id && filters.station_id !== 'ALL') {
    out = out.filter((r) => Number(r.station_id) === Number(filters.station_id));
  }
  if (filters.category_id && filters.category_id !== 'ALL') {
    out = out.filter((r) => Number(r.category_id) === Number(filters.category_id));
  }
  if (filters.severity && filters.severity !== 'ALL') {
    out = out.filter((r) => String(r.severity_level || '') === String(filters.severity));
  }
  if (filters.status && filters.status !== 'ALL') {
    out = out.filter((r) => String(r.status || '') === String(filters.status));
  }
  if (filters.date_from) {
    out = out.filter((r) => String(r.created_at || r.collected_at || r.logged_at || r.updated_at || '').slice(0, 10) >= filters.date_from);
  }
  if (filters.date_to) {
    out = out.filter((r) => String(r.created_at || r.collected_at || r.logged_at || r.updated_at || '').slice(0, 10) <= filters.date_to);
  }
  return out;
}

export function buildReportDataset(reportType, user, filters = {}) {
  const meta = REPORT_TYPES.find((t) => t.key === reportType);
  if (!meta) {
    const err = new Error(`Unsupported report type '${reportType}'`);
    err.status = 400;
    throw err;
  }
  if (meta.staffOnly && user.role === 'citizen') {
    const err = new Error('Access denied: this operational report requires Officer or Admin clearance.');
    err.status = 403;
    throw err;
  }

  const generatedAt = nowTimestamp();
  const allFirs = getFullFirSummary();
  const userFirs = user.role === 'citizen' ? allFirs.filter((r) => r.reporter_id === user.user_id) : allFirs;
  const userFirIds = new Set(userFirs.map((r) => r.report_id));

  let columns = [];
  let rows = [];
  let title = meta.label;
  let subtitle = `Generated ${generatedAt} by ${user.full_name} (${user.role.toUpperCase()})`;

  if (reportType === 'individual_fir' || reportType === 'complete_dossier') {
    const targetId = filters.report_id ? Number(filters.report_id) : (userFirs[0] ? userFirs[0].report_id : null);
    const fir = userFirs.find((r) => r.report_id === targetId);
    if (!fir) {
      const err = new Error('No accessible FIR found for this report.');
      err.status = 404;
      throw err;
    }
    title = `${meta.label} — ${fir.fir_number}`;
    subtitle = `${fir.title} · Status: ${fir.status} · Severity: ${fir.severity_level} · Precinct: ${fir.station_name}`;
    columns = ['section', 'record_id', 'detail_title', 'attribute_1', 'attribute_2', 'timestamp'];

    rows.push({
      section: 'FIR SUMMARY',
      record_id: fir.fir_number,
      detail_title: fir.title,
      attribute_1: `${fir.category_name} (${fir.ipc_bns_section})`,
      attribute_2: `${fir.status} | Officer: ${fir.officer_name || 'Unassigned'} | Priority ${fir.priority_score}`,
      timestamp: fir.created_at,
    });
    rows.push({
      section: 'INCIDENT BRIEF',
      record_id: `REP-${fir.report_id}`,
      detail_title: fir.location_address,
      attribute_1: fir.description,
      attribute_2: `SLA ${fir.sla_hours}h (Overdue: ${fir.hours_overdue}h)`,
      timestamp: fir.incident_date,
    });

    if (reportType === 'complete_dossier') {
      dbStore.suspects_and_witnesses
        .filter((p) => p.report_id === fir.report_id)
        .forEach((p) => {
          rows.push({
            section: 'PERSON',
            record_id: `PER-${p.person_id}`,
            detail_title: `${p.person_type}: ${p.full_name}`,
            attribute_1: `Custody: ${p.custody_status}`,
            attribute_2: p.statement_or_notes || p.identifying_marks || '-',
            timestamp: p.added_at,
          });
        });

      dbStore.evidence
        .filter((e) => e.report_id === fir.report_id)
        .forEach((e) => {
          rows.push({
            section: 'EVIDENCE',
            record_id: `EV-${e.evidence_id}`,
            detail_title: `${e.evidence_type}: ${e.title}`,
            attribute_1: `${e.original_filename} (${e.file_size_kb} KB)`,
            attribute_2: `SHA-256: ${e.sha256_hash}`,
            timestamp: e.collected_at,
          });
        });

      dbStore.documents
        .filter((d) => d.crime_report_id === fir.report_id)
        .forEach((d) => {
          rows.push({
            section: 'DOCUMENT',
            record_id: `DOC-${d.document_id}`,
            detail_title: d.original_filename,
            attribute_1: `${d.document_category || 'General'} (${d.verification_status})`,
            attribute_2: `SHA-256: ${d.sha256_hash}`,
            timestamp: d.created_at,
          });
        });

      dbStore.investigation_logs
        .filter((l) => l.report_id === fir.report_id)
        .forEach((l) => {
          rows.push({
            section: 'AUDIT LOG',
            record_id: `LOG-${l.log_id}`,
            detail_title: l.action_taken,
            attribute_1: `${l.previous_status || '-'} -> ${l.new_status}`,
            attribute_2: l.remarks || '-',
            timestamp: l.updated_at,
          });
        });
    }
  } else if (reportType === 'monthly_crime' || reportType === 'annual_crime') {
    const filtered = applyFilters(allFirs, filters);
    const bucketMap = new Map();
    for (const r of filtered) {
      const period = reportType === 'monthly_crime'
        ? String(r.created_at).slice(0, 7)
        : String(r.created_at).slice(0, 4);
      const key = `${period}::${r.category_name}`;
      if (!bucketMap.has(key)) {
        bucketMap.set(key, {
          period,
          category_name: r.category_name,
          severity_level: r.severity_level,
          total_cases: 0,
          critical_or_high: 0,
          resolved_cases: 0,
          overdue_cases: 0,
        });
      }
      const b = bucketMap.get(key);
      b.total_cases += 1;
      if (['Critical', 'High'].includes(r.severity_level)) b.critical_or_high += 1;
      if (['Resolved', 'Closed'].includes(r.status)) b.resolved_cases += 1;
      if (r.hours_overdue > 0) b.overdue_cases += 1;
    }
    columns = ['period', 'category_name', 'severity_level', 'total_cases', 'critical_or_high', 'resolved_cases', 'overdue_cases'];
    rows = Array.from(bucketMap.values()).sort((a, b) => b.period.localeCompare(a.period) || b.total_cases - a.total_cases);
  } else if (reportType === 'station_performance') {
    columns = ['station_id', 'station_name', 'jurisdiction_area', 'total_cases', 'critical_cases', 'active_cases', 'resolved_cases', 'pending_cases', 'avg_workload', 'resolution_rate_pct'];
    rows = getStationPerformanceAnalytics();
    if (filters.station_id && filters.station_id !== 'ALL') {
      rows = rows.filter((s) => s.station_id === Number(filters.station_id));
    }
  } else if (reportType === 'officer_workload') {
    columns = ['officer_id', 'badge_number', 'full_name', 'rank', 'specialization', 'station_name', 'active_case_count', 'resolved_cases'];
    rows = dbStore.officers
      .map((o) => {
        const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
        const ps = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
        const resolved = dbStore.crime_reports.filter((cr) => cr.assigned_officer_id === o.officer_id && ['Resolved', 'Closed'].includes(cr.status)).length;
        return {
          officer_id: o.officer_id,
          badge_number: o.badge_number,
          full_name: u.full_name || '',
          rank: o.rank,
          specialization: o.specialization,
          station_id: o.station_id,
          station_name: ps.station_name || '',
          active_case_count: o.active_case_count,
          resolved_cases: resolved,
        };
      })
      .filter((o) => !filters.station_id || filters.station_id === 'ALL' || o.station_id === Number(filters.station_id));
  } else if (reportType === 'evidence_inventory') {
    columns = ['evidence_id', 'fir_number', 'title', 'evidence_type', 'original_filename', 'file_size_kb', 'sha256_hash', 'collected_at'];
    rows = dbStore.evidence
      .filter((e) => user.role !== 'citizen' || userFirIds.has(e.report_id))
      .map((e) => {
        const fir = allFirs.find((r) => r.report_id === e.report_id) || {};
        return {
          ...e,
          fir_number: fir.fir_number || `#${e.report_id}`,
          station_id: fir.station_id,
          category_id: fir.category_id,
          severity_level: fir.severity_level,
        };
      });
    rows = applyFilters(rows, filters);
  } else if (reportType === 'chain_of_custody') {
    columns = ['custody_id', 'evidence_id', 'evidence_title', 'action', 'previous_custodian', 'new_custodian', 'remarks', 'logged_at'];
    rows = dbStore.chain_of_custody_logs
      .map((c) => {
        const ev = dbStore.evidence.find((e) => e.evidence_id === c.evidence_id) || {};
        return {
          custody_id: c.custody_id,
          evidence_id: c.evidence_id,
          evidence_title: ev.title || `EV-${c.evidence_id}`,
          action: c.action,
          previous_custodian: c.previous_custodian || '-',
          new_custodian: c.new_custodian || '-',
          remarks: c.remarks || '-',
          logged_at: c.logged_at,
        };
      })
      .sort((a, b) => b.custody_id - a.custody_id);
  } else if (reportType === 'sla_breach') {
    columns = ['fir_number', 'title', 'category_name', 'severity_level', 'status', 'station_name', 'officer_name', 'sla_hours', 'hours_elapsed', 'hours_overdue'];
    rows = applyFilters(getOverdueSlaCases(), filters);
  } else if (reportType === 'investigation_activity') {
    columns = ['log_id', 'fir_number', 'action_taken', 'previous_status', 'new_status', 'officer_name', 'remarks', 'updated_at'];
    rows = dbStore.investigation_logs
      .map((l) => {
        const rep = allFirs.find((r) => r.report_id === l.report_id) || {};
        const off = l.officer_id ? dbStore.officers.find((o) => o.officer_id === l.officer_id) : null;
        const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
        return {
          log_id: l.log_id,
          fir_number: rep.fir_number || `#${l.report_id}`,
          action_taken: l.action_taken,
          previous_status: l.previous_status || '-',
          new_status: l.new_status,
          officer_name: ou ? ou.full_name : 'System Trigger',
          remarks: l.remarks || '-',
          updated_at: l.updated_at,
          station_id: rep.station_id,
          category_id: rep.category_id,
          severity_level: rep.severity_level,
        };
      })
      .sort((a, b) => b.log_id - a.log_id);
    rows = applyFilters(rows, filters);
  } else if (reportType === 'document_inventory') {
    columns = ['document_id', 'original_filename', 'file_extension', 'file_size_kb', 'verification_status', 'document_category', 'sha256_hash', 'created_at'];
    rows = dbStore.documents
      .filter((d) => user.role !== 'citizen' || Number(d.uploader_id) === Number(user.user_id) || (d.crime_report_id && userFirIds.has(d.crime_report_id)))
      .map((d) => ({
        document_id: d.document_id,
        original_filename: d.original_filename,
        file_extension: d.file_extension,
        file_size_kb: d.file_size_kb,
        verification_status: d.verification_status,
        document_category: d.document_category || 'Unclassified',
        sha256_hash: d.sha256_hash,
        created_at: d.created_at,
      }));
  } else if (reportType === 'database_statistics') {
    const pStatus = getPersistenceStatus();
    columns = ['table_name', 'primary_key', 'row_count', 'storage_mode', 'last_persisted_at'];
    rows = Object.entries(TABLE_REGISTRY).map(([name, spec]) => ({
      table_name: name,
      primary_key: spec.pk,
      row_count: (dbStore[name] || []).length,
      storage_mode: pStatus.mode,
      last_persisted_at: pStatus.last_persisted_at || generatedAt,
    }));
  }

  return {
    report_type: reportType,
    title,
    subtitle,
    generated_at: generatedAt,
    generated_by: user.full_name,
    columns,
    rows,
  };
}

function escapeCsvCell(v) {
  const s = String(v ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function renderReportCsv(dataset) {
  const lines = [];
  lines.push(`# ${dataset.title}`);
  lines.push(`# ${dataset.subtitle}`);
  lines.push(dataset.columns.map(escapeCsvCell).join(','));
  for (const row of dataset.rows) {
    lines.push(dataset.columns.map((c) => escapeCsvCell(row[c])).join(','));
  }
  return Buffer.from(lines.join('\r\n'), 'utf8');
}

export function renderReportXlsx(dataset) {
  const cleanRows = dataset.rows.map((r) => {
    const o = {};
    for (const c of dataset.columns) o[c] = r[c] ?? '';
    return o;
  });
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.json_to_sheet(cleanRows.length ? cleanRows : [Object.fromEntries(dataset.columns.map((c) => [c, 'No records']))]);
  const metaSheet = XLSX.utils.json_to_sheet([
    { Field: 'Report Title', Value: dataset.title },
    { Field: 'Summary', Value: dataset.subtitle },
    { Field: 'Generated At', Value: dataset.generated_at },
    { Field: 'Generated By', Value: dataset.generated_by },
    { Field: 'Row Count', Value: dataset.rows.length },
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Report Data');
  XLSX.utils.book_append_sheet(wb, metaSheet, 'Metadata');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

export function renderReportPdf(dataset) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40, bufferPages: true });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    // Header band
    doc.rect(0, 0, doc.page.width, 76).fill('#090B0F');
    doc.fillColor('#DC2626').fontSize(10).text('SENTINELDB · FORENSIC INTELLIGENCE REPORT', 40, 22);
    doc.fillColor('#FFFFFF').fontSize(16).text(dataset.title, 40, 38, { width: doc.page.width - 80 });

    doc.moveDown(2.4);
    doc.fillColor('#374151').fontSize(9).text(dataset.subtitle);
    doc.text(`Total Rows: ${dataset.rows.length} · Timestamp: ${dataset.generated_at} UTC`);
    doc.moveDown(0.8);
    doc.moveTo(40, doc.y).lineTo(doc.page.width - 40, doc.y).strokeColor('#CBD5E1').stroke();
    doc.moveDown(0.8);

    if (dataset.rows.length === 0) {
      doc.fillColor('#4B5563').fontSize(11).text('No records matched the selected filter parameters.');
    } else {
      dataset.rows.forEach((row, idx) => {
        if (doc.y > doc.page.height - 95) {
          doc.addPage();
        }
        doc.fillColor('#991B1B').fontSize(9.5).text(`Record #${idx + 1}`, { continued: false });
        for (const col of dataset.columns) {
          const val = String(row[col] ?? '-').slice(0, 260);
          doc.fillColor('#111827').fontSize(8.5).text(`${col.toUpperCase()}: `, { continued: true });
          doc.fillColor('#374151').text(val);
        }
        doc.moveDown(0.5);
        doc.moveTo(40, doc.y).lineTo(doc.page.width - 40, doc.y).strokeColor('#E5E7EB').stroke();
        doc.moveDown(0.45);
      });
    }

    doc.end();
  });
}
