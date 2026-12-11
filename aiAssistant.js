import { GoogleGenAI, Type } from '@google/genai';
import {
  dbStore,
  getFullFirSummary,
  getOverdueSlaCases,
  getStationPerformanceAnalytics,
} from './db.js';

const MODEL_NAME = 'gemini-4-hydrogen';

function getGeminiClient() {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function isGeminiConfigured() {
  return Boolean(String(process.env.GEMINI_API_KEY || '').trim());
}

export async function enhanceDocumentAnalysisWithGemini(docRecord, buffer, baseAnalysis) {
  const ai = getGeminiClient();
  if (!ai) {
    return {
      ...baseAnalysis,
      ai_available: false,
      ai_notice:
        'LLM synthesis unavailable (GEMINI_API_KEY not configured on server). Displaying deterministic container metadata and local text extraction only.',
    };
  }

  const ext = String(docRecord.file_extension || '').toLowerCase();
  const isImage = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext);
  const needsPdfVision = ext === '.pdf' && (!baseAnalysis.extracted_text || baseAnalysis.extracted_text.length < 80);

  const schemaConfig = {
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        ocr_or_extracted_text: { type: Type.STRING, description: 'Full clean extracted text or OCR transcription from the file.' },
        classification: { type: Type.STRING, description: 'Forensic document category classification.' },
        summary: { type: Type.STRING, description: 'Concise factual forensic summary grounded strictly in document text.' },
        keywords: { type: Type.ARRAY, items: { type: Type.STRING } },
        named_entities: { type: Type.ARRAY, items: { type: Type.STRING } },
        dates: { type: Type.ARRAY, items: { type: Type.STRING } },
        fir_references: { type: Type.ARRAY, items: { type: Type.STRING } },
        legal_sections: { type: Type.ARRAY, items: { type: Type.STRING } },
      },
    },
  };

  try {
    let contents;
    if (isImage || (needsPdfVision && buffer.length <= 6 * 1024 * 1024)) {
      contents = {
        parts: [
          {
            inlineData: {
              mimeType: docRecord.mime_type || (isImage ? 'image/png' : 'application/pdf'),
              data: buffer.toString('base64'),
            },
          },
          {
            text: `Perform strict forensic document OCR and structured metadata extraction on "${docRecord.original_filename}". Only report facts directly visible in the attachment. Do not invent names, hashes, or guilt determinations.`,
          },
        ],
      };
    } else {
      const sampleText = String(baseAnalysis.extracted_text || '').slice(0, 12000);
      if (!sampleText) {
        return {
          ...baseAnalysis,
          ai_available: true,
          ai_notice: 'No extractable text stream found for language model processing.',
        };
      }
      contents = `Analyze this forensic document "${docRecord.original_filename}" and return structured JSON strictly grounded in the text below:\n\n${sampleText}`;
    }

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents,
      config: {
        systemInstruction:
          'You are SentinelDB Document Intelligence. Extract factual OCR/text, entities, dates, and statutory references strictly from the provided content. Never speculate or determine guilt.',
        ...schemaConfig,
      },
    });

    const parsed = JSON.parse((response.text || '{}').trim());
    const mergedText = parsed.ocr_or_extracted_text && parsed.ocr_or_extracted_text.trim().length > (baseAnalysis.extracted_text || '').length
      ? parsed.ocr_or_extracted_text.trim().slice(0, 14000)
      : baseAnalysis.extracted_text;

    const mergedKeywords = Array.isArray(parsed.keywords) && parsed.keywords.length > 0
      ? parsed.keywords.slice(0, 10).map((term) => ({ term: String(term), count: 1 }))
      : baseAnalysis.keywords;

    return {
      ...baseAnalysis,
      analysis_engine: `Gemini Forensic Document Engine (${MODEL_NAME}) + Deterministic Parser`,
      ai_available: true,
      classification: parsed.classification || baseAnalysis.classification,
      summary: parsed.summary || baseAnalysis.summary,
      extracted_text: mergedText,
      keywords: mergedKeywords,
      entities: {
        ...baseAnalysis.entities,
        named_entities: Array.isArray(parsed.named_entities) && parsed.named_entities.length
          ? parsed.named_entities.slice(0, 12)
          : baseAnalysis.entities.named_entities,
      },
      dates_and_references: {
        dates: Array.isArray(parsed.dates) && parsed.dates.length ? parsed.dates.slice(0, 10) : baseAnalysis.dates_and_references.dates,
        fir_references: Array.isArray(parsed.fir_references) && parsed.fir_references.length
          ? parsed.fir_references
          : baseAnalysis.dates_and_references.fir_references,
        legal_sections: Array.isArray(parsed.legal_sections) && parsed.legal_sections.length
          ? parsed.legal_sections
          : baseAnalysis.dates_and_references.legal_sections,
      },
    };
  } catch (err) {
    return {
      ...baseAnalysis,
      ai_available: false,
      ai_error: err.message || 'Upstream AI analysis request failed',
      ai_notice: `AI analysis error (${err.message || 'unavailable'}). Deterministic local extraction returned instead.`,
    };
  }
}

function buildRoleScopedContext(user, query, options = {}) {
  const allReports = getFullFirSummary();
  const scopedReports = user.role === 'citizen'
    ? allReports.filter((r) => Number(r.reporter_id) === Number(user.user_id))
    : allReports;

  const scopedReportIds = new Set(scopedReports.map((r) => r.report_id));
  const scopedDocs = dbStore.documents.filter((d) =>
    user.role !== 'citizen'
      ? true
      : Number(d.uploader_id) === Number(user.user_id) || (d.crime_report_id && scopedReportIds.has(d.crime_report_id))
  );

  const scopedEvidence = dbStore.evidence.filter((e) => scopedReportIds.has(e.report_id));
  const scopedPersons = user.role === 'citizen'
    ? []
    : dbStore.suspects_and_witnesses.filter((p) => scopedReportIds.has(p.report_id));

  const q = String(query || '').toLowerCase();
  const tokens = q.split(/\s+/).filter((t) => t.length >= 2);

  // Match relevant FIRs
  const matchedReports = scopedReports.filter((r) => {
    if (options.report_id && r.report_id === Number(options.report_id)) return true;
    if (q.includes('critical') && r.severity_level === 'Critical') return true;
    if (q.includes('unresolved') && !['Resolved', 'Closed'].includes(r.status)) return true;
    if (q.includes('overdue') || q.includes('sla')) return r.hours_overdue > 0;
    const hay = `${r.fir_number} ${r.title} ${r.description} ${r.category_name} ${r.station_name} ${r.officer_name || ''} ${r.status} ${r.severity_level}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });

  const directFirMatches = (matchedReports.length ? matchedReports : scopedReports.slice(0, 6)).slice(0, 8);

  const matchedPersons = scopedPersons.filter((p) => {
    const hay = `${p.full_name} ${p.person_type} ${p.custody_status} ${p.statement_or_notes || ''}`.toLowerCase();
    return tokens.some((t) => hay.includes(t));
  });

  const personFirIds = new Set(matchedPersons.map((p) => p.report_id));
  for (const r of scopedReports) {
    if (personFirIds.has(r.report_id) && !directFirMatches.some((m) => m.report_id === r.report_id)) {
      directFirMatches.push(r);
    }
  }

  let focusDoc = null;
  if (options.document_id) {
    focusDoc = scopedDocs.find((d) => d.document_id === Number(options.document_id)) || null;
  }

  const matchedEvidence = scopedEvidence.filter((e) => {
    const logs = dbStore.chain_of_custody_logs.filter((c) => c.evidence_id === e.evidence_id);
    const verified = logs.some((c) => c.action === 'Verified');
    if (q.includes('awaiting') || q.includes('unverified')) return !verified;
    return tokens.some((t) => `${e.title} ${e.evidence_type} ${e.original_filename}`.toLowerCase().includes(t));
  });

  const stations = user.role === 'citizen' ? dbStore.police_stations : getStationPerformanceAnalytics();
  const overdue = user.role === 'citizen' ? [] : getOverdueSlaCases();
  const officers = user.role === 'citizen'
    ? []
    : dbStore.officers.map((o) => {
        const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
        const st = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
        return {
          officer_id: o.officer_id,
          name: u.full_name || '',
          badge_number: o.badge_number,
          rank: o.rank,
          station_name: st.station_name || '',
          active_case_count: o.active_case_count,
        };
      });

  return {
    reports: directFirMatches,
    all_scoped_count: scopedReports.length,
    evidence: (matchedEvidence.length ? matchedEvidence : scopedEvidence.slice(0, 6)).slice(0, 8),
    persons: matchedPersons.slice(0, 8),
    documents: (focusDoc ? [focusDoc] : scopedDocs.slice(0, 6)).map((d) => ({
      document_id: d.document_id,
      original_filename: d.original_filename,
      crime_report_id: d.crime_report_id,
      verification_status: d.verification_status,
      document_category: d.document_category,
      extracted_summary: d.extracted_summary,
      extracted_text: String(d.extracted_text || '').slice(0, 3500),
    })),
    stations,
    overdue,
    officers,
  };
}

function buildDeterministicSearchSummary(user, query, ctx) {
  const lines = [];
  const sources = [];

  if (ctx.reports.length > 0) {
    lines.push(`Matched FIR Records (${ctx.reports.length} shown of ${ctx.all_scoped_count} authorized):`);
    for (const r of ctx.reports.slice(0, 5)) {
      lines.push(
        `• ${r.fir_number}: ${r.title} [${r.status} · ${r.severity_level}] — ${r.station_name}` +
        (r.hours_overdue > 0 ? ` (SLA overdue +${r.hours_overdue}h)` : '')
      );
      sources.push({ type: 'FIR', id: r.report_id, label: `${r.fir_number} — ${r.title}`, href: `/reports?q=${encodeURIComponent(r.fir_number)}` });
    }
  } else {
    lines.push(`No authorized FIR records matched "${query}".`);
  }

  if (user.role !== 'citizen' && ctx.stations.length > 0) {
    const busiest = ctx.stations.slice().sort((a, b) => (b.active_cases || 0) - (a.active_cases || 0))[0];
    if (busiest) {
      lines.push(
        `\nPrecinct Workload Highlight: ${busiest.station_name} currently handles ${busiest.active_cases} active cases (${busiest.total_cases} total, ${busiest.resolution_rate_pct}% resolved).`
      );
      sources.push({ type: 'STATION', id: busiest.station_id, label: busiest.station_name, href: '/operations' });
    }
  }

  if (ctx.evidence.length > 0) {
    lines.push(`\nEvidence Exhibits (${ctx.evidence.length}):`);
    for (const e of ctx.evidence.slice(0, 4)) {
      const verified = dbStore.chain_of_custody_logs.some((c) => c.evidence_id === e.evidence_id && c.action === 'Verified');
      lines.push(`• EV-${e.evidence_id}: ${e.title} (${verified ? 'Custody Verified' : 'Awaiting Lab/Officer Verification'})`);
      sources.push({ type: 'EVIDENCE', id: e.evidence_id, label: `EV-${e.evidence_id} · ${e.title}`, href: '/evidence' });
    }
  }

  if (ctx.documents.length > 0) {
    for (const d of ctx.documents.slice(0, 3)) {
      sources.push({ type: 'DOCUMENT', id: d.document_id, label: `DOC-${d.document_id} · ${d.original_filename}` });
    }
  }

  return {
    text: lines.join('\n'),
    sources,
  };
}

export async function runForensicAssistantQuery(user, query, options = {}) {
  const ctx = buildRoleScopedContext(user, query, options);
  const det = buildDeterministicSearchSummary(user, query, ctx);
  const ai = getGeminiClient();

  const disclaimer =
    'AI-generated analytical summary grounded strictly in authorized SentinelDB records. Conclusions are advisory only and do not establish guilt or execute database changes.';

  if (!ai) {
    return {
      ai_available: false,
      model: null,
      answer:
        `[Structured Record Search — LLM key not configured on server]\n\n${det.text}\n\nNote: Live natural-language AI synthesis activates automatically when GEMINI_API_KEY is supplied on the server.`,
      sources: det.sources,
      disclaimer,
      role_scope: user.role,
    };
  }

  const promptPayload = {
    caller_role: user.role,
    question: query,
    authorized_firs: ctx.reports.map((r) => ({
      report_id: r.report_id,
      fir_number: r.fir_number,
      title: r.title,
      category: r.category_name,
      ipc_bns: r.ipc_bns_section,
      severity: r.severity_level,
      status: r.status,
      station: r.station_name,
      officer: r.officer_name || 'Unassigned',
      hours_overdue: r.hours_overdue,
      description: r.description,
    })),
    authorized_evidence: ctx.evidence.map((e) => ({
      evidence_id: e.evidence_id,
      report_id: e.report_id,
      title: e.title,
      type: e.evidence_type,
      sha256_prefix: String(e.sha256_hash).slice(0, 16),
      verified_in_custody: dbStore.chain_of_custody_logs.some((c) => c.evidence_id === e.evidence_id && c.action === 'Verified'),
    })),
    authorized_documents: ctx.documents,
    suspects_and_witnesses: ctx.persons,
    station_stats: ctx.stations,
    overdue_sla_cases: ctx.overdue.slice(0, 6),
    officers: ctx.officers,
  };

  const response = await ai.models.generateContent({
    model: MODEL_NAME,
    contents: `Answer the investigator/citizen question strictly using only the authorized JSON records below. Always cite exact FIR numbers, Evidence IDs, Document IDs, or Station names. Never invent records, guilt verdicts, or external facts.\n\nQuestion: ${query}\n\nAuthorized Context:\n${JSON.stringify(promptPayload)}`,
    config: {
      systemInstruction:
        'You are the SentinelDB AI Forensic Assistant. Summarize, correlate, and answer questions based strictly on the provided authorized records. Explicitly distinguish observed database facts from analytical suggestions. Keep responses structured, concise, and professional.',
    },
  });

  return {
    ai_available: true,
    model: MODEL_NAME,
    answer: (response.text || '').trim() || det.text,
    sources: det.sources,
    disclaimer,
    role_scope: user.role,
  };
}
