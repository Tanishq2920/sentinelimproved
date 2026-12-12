import { GoogleGenAI, Type } from '@google/genai';
import {
  dbStore,
  getFullFirSummary,
  getOverdueSlaCases,
  getStationPerformanceAnalytics,
  recordSql,
} from './db.js';

const MODEL_NAME = 'gemini-4-hydrogen';
const TIMEZONE = 'Asia/Kolkata';

const MONTH_MAP = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const MONTH_NAMES = [
  '',
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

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

// ============================================================================
// Document Intelligence Gemini Enhancement (Preserved)
// ============================================================================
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

// ============================================================================
// Asia/Kolkata (IST) Date & Timestamp Utilities
// ============================================================================
function pad2(n) {
  return String(n).padStart(2, '0');
}

function getIstTodayParts(now = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = fmt.formatToParts(now);
  const year = Number(parts.find((p) => p.type === 'year')?.value);
  const month = Number(parts.find((p) => p.type === 'month')?.value);
  const day = Number(parts.find((p) => p.type === 'day')?.value);
  return {
    year,
    month,
    day,
    ymd: `${year}-${pad2(month)}-${pad2(day)}`,
  };
}

function makeValidYmd(year, month, day) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function addDaysYmd(ymd, delta) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + delta));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

function getWeekdayMon0(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun..6=Sat
  return (dow + 6) % 7; // 0=Mon..6=Sun
}

function formatReadableDate(ymd) {
  if (!ymd) return '';
  const [y, m, d] = ymd.split('-').map(Number);
  return `${d} ${MONTH_NAMES[m]} ${y}`;
}

export function toIstDateStr(rawTimestamp) {
  if (!rawTimestamp) return null;
  const s = String(rawTimestamp).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    // Stored by db.js nowTimestamp()/daysAgo() in UTC
    const dt = new Date(s.replace(' ', 'T') + 'Z');
    if (Number.isNaN(dt.getTime())) return s.slice(0, 10);
    return getIstTodayParts(dt).ymd;
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) {
    // Local datetime-local input without TZ -> preserve IST calendar date
    return s.slice(0, 10);
  }
  const dt = new Date(s);
  if (Number.isNaN(dt.getTime())) return null;
  return getIstTodayParts(dt).ymd;
}

function toIstDateTimeDisplay(rawTimestamp) {
  if (!rawTimestamp) return '—';
  const s = String(rawTimestamp).trim();
  let dt;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) {
    dt = new Date(s.replace(' ', 'T') + 'Z');
  } else {
    dt = new Date(s);
  }
  if (Number.isNaN(dt.getTime())) return s.slice(0, 19);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(dt);
  const get = (t) => parts.find((p) => p.type === t)?.value || '00';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')} IST`;
}

// ============================================================================
// Step 1: Write / Mutation Guard (Strict Read-Only Enforcement)
// ============================================================================
function detectWriteAttempt(question) {
  const q = String(question || '').trim();
  if (!q) return false;
  if (/\b(insert\s+into|update\s+[a-z_]+\s+set|delete\s+from|drop\s+(table|database|view)|truncate\s+table|alter\s+table|create\s+table|replace\s+into)\b/i.test(q)) {
    return true;
  }
  if (/^(please\s+)?(delete|remove|drop|erase|truncate|alter|insert|add|create|modify|edit|change|close|resolve|reopen)\s+(all\s+|the\s+|this\s+|a\s+|new\s+)?(fir|case|cases|firs|record|records|evidence|suspect|witness|officer|user|database|table|row|entry)/i.test(q)) {
    return true;
  }
  if (/^(please\s+)?update\s+(fir|case|evidence|officer|record|status|the\s+status)/i.test(q)) {
    return true;
  }
  if (/\b(change|set|mark|update)\s+(fir[-\s]?\d{4}[-\s]?\d+|case\s+#?\d+)\s+(status\s+)?(to|as)\b/i.test(q)) {
    return true;
  }
  return false;
}

// ============================================================================
// Step 2: Deterministic Date Extraction & Ambiguity/Validation Layer
// ============================================================================
const MONTH_PATTERN = 'january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec';

function parseSingleDateToken(raw, fallbackYear) {
  const s = String(raw || '').trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;

  // ISO YYYY-MM-DD
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    const ymd = makeValidYmd(m[1], m[2], m[3]);
    return ymd ? { ymd, year: Number(m[1]) } : { invalid: true, raw: s };
  }

  // DD Month [YYYY]
  m = s.match(new RegExp(`^(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?$`, 'i'));
  if (m) {
    const d = Number(m[1]);
    const mo = MONTH_MAP[m[2].toLowerCase()];
    const y = m[3] ? Number(m[3]) : fallbackYear;
    const ymd = makeValidYmd(y, mo, d);
    return ymd ? { ymd, year: y, hadExplicitYear: Boolean(m[3]) } : { invalid: true, raw: s };
  }

  // Month DD [YYYY]
  m = s.match(new RegExp(`^(${MONTH_PATTERN})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+(\\d{4}))?$`, 'i'));
  if (m) {
    const mo = MONTH_MAP[m[1].toLowerCase()];
    const d = Number(m[2]);
    const y = m[3] ? Number(m[3]) : fallbackYear;
    const ymd = makeValidYmd(y, mo, d);
    return ymd ? { ymd, year: y, hadExplicitYear: Boolean(m[3]) } : { invalid: true, raw: s };
  }

  // DD/MM/YYYY or MM/DD/YYYY (also hyphen except ISO/FIR)
  m = s.match(/^(\d{1,2})[\/](\d{1,2})[\/](\d{4})$/);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = Number(m[3]);
    if (a > 12 && b >= 1 && b <= 12) {
      const ymd = makeValidYmd(y, b, a);
      return ymd ? { ymd, year: y, hadExplicitYear: true } : { invalid: true, raw: s };
    }
    if (b > 12 && a >= 1 && a <= 12) {
      const ymd = makeValidYmd(y, a, b);
      return ymd ? { ymd, year: y, hadExplicitYear: true } : { invalid: true, raw: s };
    }
    if (a === b && a >= 1 && a <= 12) {
      const ymd = makeValidYmd(y, a, a);
      return ymd ? { ymd, year: y, hadExplicitYear: true } : { invalid: true, raw: s };
    }
    if (a >= 1 && a <= 12 && b >= 1 && b <= 12) {
      return {
        ambiguous: true,
        raw: s,
        clarification: `The numeric date "${s}" is ambiguous (it could mean ${a} ${MONTH_NAMES[b]} ${y} or ${b} ${MONTH_NAMES[a]} ${y}). Please specify the month name, e.g., "${a} ${MONTH_NAMES[b]} ${y}".`,
      };
    }
    return { invalid: true, raw: s };
  }

  return null;
}

export function extractDateSpec(question, now = new Date()) {
  const ist = getIstTodayParts(now);
  const q = String(question || '').trim();
  // Strip FIR numbers like FIR-2026-0101 so 2026 doesn't confuse date parsing
  const cleaned = q.replace(/\bFIR[- ]\d{4}[- ]\d+\b/gi, ' ').replace(/\s+/g, ' ').trim();
  const low = cleaned.toLowerCase();

  // 1. Check slash dates without year e.g. "10/11" or "05/06"
  const shortSlash = cleaned.match(/(?:^|\s)(\d{1,2}\/\d{1,2})(?=$|\s|[?.!,])/);
  if (shortSlash) {
    return {
      needs_clarification: true,
      invalid_date: false,
      date_range: null,
      clarification_message: `The date "${shortSlash[1]}" is ambiguous without a month name and year. Please clarify using a full date such as "10 November ${ist.year}".`,
    };
  }

  // 2. Check vague/incomplete day-only references like "on the 5th" or "on 12th" (no month)
  const dayOnlyMatch = cleaned.match(new RegExp(`\\bon\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s+(?:${MONTH_PATTERN}))`, 'i'));
  if (dayOnlyMatch) {
    return {
      needs_clarification: true,
      invalid_date: false,
      date_range: null,
      clarification_message: `The date "on the ${dayOnlyMatch[1]}..." does not specify a month or year. Please clarify which month and year you mean (e.g., "${dayOnlyMatch[1]} ${MONTH_NAMES[ist.month]} ${ist.year}").`,
    };
  }

  // 3. Check ambiguous full numeric slash dates DD/MM/YYYY vs MM/DD/YYYY (unless part of range handled below)
  const slashFullMatches = [...cleaned.matchAll(/\b(\d{1,2}\/\d{1,2}\/\d{4})\b/g)];
  for (const sm of slashFullMatches) {
    const res = parseSingleDateToken(sm[1], ist.year);
    if (res?.ambiguous) {
      return {
        needs_clarification: true,
        invalid_date: false,
        date_range: null,
        clarification_message: res.clarification,
      };
    }
    if (res?.invalid) {
      return {
        needs_clarification: false,
        invalid_date: true,
        date_range: null,
        error_message: `Invalid calendar date "${sm[1]}". Please provide a valid calendar date.`,
      };
    }
  }

  // 4. Two-month comparison: e.g. "Compare crime reports from October and November" / "October 2026 vs November 2026"
  const compareRegex = new RegExp(
    `\\b(${MONTH_PATTERN})(?:\\s+(\\d{4}))?\\s+(?:and|vs\\.?|versus|to)\\s+(${MONTH_PATTERN})(?:\\s+(\\d{4}))?\\b`,
    'i'
  );
  const cmpMatch = cleaned.match(compareRegex);
  if (cmpMatch && /\b(compare|comparison|versus|vs|difference|between)\b/i.test(low)) {
    const m1 = MONTH_MAP[cmpMatch[1].toLowerCase()];
    const m2 = MONTH_MAP[cmpMatch[3].toLowerCase()];
    const y2 = cmpMatch[4] ? Number(cmpMatch[4]) : (cmpMatch[2] ? Number(cmpMatch[2]) : ist.year);
    const y1 = cmpMatch[2] ? Number(cmpMatch[2]) : y2;

    const from1 = `${y1}-${pad2(m1)}-01`;
    const to1 = `${y1}-${pad2(m1)}-${pad2(daysInMonth(y1, m1))}`;
    const from2 = `${y2}-${pad2(m2)}-01`;
    const to2 = `${y2}-${pad2(m2)}-${pad2(daysInMonth(y2, m2))}`;

    const minFrom = from1 <= from2 ? from1 : from2;
    const maxTo = to1 >= to2 ? to1 : to2;

    return {
      mode: 'compare_months',
      months: [
        { year: y1, month: m1, from: from1, to: to1, label: `${MONTH_NAMES[m1]} ${y1}` },
        { year: y2, month: m2, from: from2, to: to2, label: `${MONTH_NAMES[m2]} ${y2}` },
      ],
      date_range: {
        from: minFrom,
        to: maxTo,
        label: `${MONTH_NAMES[m1]} ${y1} vs ${MONTH_NAMES[m2]} ${y2}`,
        timezone: TIMEZONE,
      },
      needs_clarification: false,
      invalid_date: false,
    };
  }

  // 5. Explicit date ranges: "between A and B" or "from A to B"
  const singleDateTokenPat = `(?:\\b\\d{4}-\\d{1,2}-\\d{1,2}\\b|\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${MONTH_PATTERN})(?:\\s+\\d{4})?\\b|\\b(?:${MONTH_PATTERN})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4}\\b)?|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{4}\\b)`;
  const rangeBetweenRe = new RegExp(`(?:between|from)\\s+(${singleDateTokenPat})\\s+(?:and|to|through|until|-)\\s+(${singleDateTokenPat})`, 'i');
  const rangeDashRe = new RegExp(`(${singleDateTokenPat})\\s+(?:to|until|through)\\s+(${singleDateTokenPat})`, 'i');
  const rangeMatch = cleaned.match(rangeBetweenRe) || cleaned.match(rangeDashRe);

  if (rangeMatch) {
    const rawA = rangeMatch[1];
    const rawB = rangeMatch[2];
    const yearInB = rawB.match(/\b(\d{4})\b/)?.[1];
    const yearInA = rawA.match(/\b(\d{4})\b/)?.[1];
    const sharedYear = Number(yearInB || yearInA || ist.year);

    const parsedA = parseSingleDateToken(rawA, sharedYear);
    const parsedB = parseSingleDateToken(rawB, sharedYear);

    if (parsedA?.invalid || parsedB?.invalid) {
      const bad = parsedA?.invalid ? rawA : rawB;
      return {
        needs_clarification: false,
        invalid_date: true,
        date_range: null,
        error_message: `Invalid calendar date "${bad}" in date range. Please enter valid calendar dates.`,
      };
    }
    if (parsedA?.ambiguous || parsedB?.ambiguous) {
      return {
        needs_clarification: true,
        invalid_date: false,
        date_range: null,
        clarification_message: (parsedA?.ambiguous ? parsedA.clarification : parsedB.clarification),
      };
    }
    if (parsedA?.ymd && parsedB?.ymd) {
      if (parsedA.ymd > parsedB.ymd) {
        return {
          needs_clarification: false,
          invalid_date: true,
          date_range: null,
          error_message: `Invalid date range: start date (${parsedA.ymd}) is after end date (${parsedB.ymd}).`,
        };
      }
      return {
        mode: 'range',
        date_range: {
          from: parsedA.ymd,
          to: parsedB.ymd,
          label: `${formatReadableDate(parsedA.ymd)} to ${formatReadableDate(parsedB.ymd)}`,
          timezone: TIMEZONE,
        },
        needs_clarification: false,
        invalid_date: false,
      };
    }
  }

  // 6. Specific single explicit date (ISO, DD Month YYYY, Month DD YYYY, DD/MM/YYYY)
  const singleDateRe = new RegExp(`(${singleDateTokenPat})`, 'i');
  const singleMatch = cleaned.match(singleDateRe);
  if (singleMatch) {
    const parsed = parseSingleDateToken(singleMatch[1], ist.year);
    if (parsed?.invalid) {
      return {
        needs_clarification: false,
        invalid_date: true,
        date_range: null,
        error_message: `Invalid calendar date "${singleMatch[1]}". Please provide a valid calendar date.`,
      };
    }
    if (parsed?.ambiguous) {
      return {
        needs_clarification: true,
        invalid_date: false,
        date_range: null,
        clarification_message: parsed.clarification,
      };
    }
    if (parsed?.ymd) {
      return {
        mode: 'single_date',
        date_range: {
          from: parsed.ymd,
          to: parsed.ymd,
          label: formatReadableDate(parsed.ymd),
          timezone: TIMEZONE,
        },
        needs_clarification: false,
        invalid_date: false,
      };
    }
  }

  // 7. Month + Year or Named Month: e.g. "November 2026", "from October"
  const monthYearRe = new RegExp(`\\b(${MONTH_PATTERN})(?:\\s+(\\d{4}))?\\b`, 'i');
  const myMatch = cleaned.match(monthYearRe);
  // Note: "May" can be a modal verb ("may have", "how may i") — only treat "may" as month if capitalized or preceded by preposition/year
  if (myMatch) {
    const rawMon = myMatch[1];
    const hasYear = Boolean(myMatch[2]);
    const precedingWord = cleaned.slice(0, myMatch.index).trim().split(/\s+/).pop()?.toLowerCase() || '';
    const isMayVerb = rawMon.toLowerCase() === 'may' && !hasYear && !['in', 'from', 'for', 'of', 'during', 'month'].includes(precedingWord) && rawMon !== 'May';
    if (!isMayVerb) {
      const m = MONTH_MAP[rawMon.toLowerCase()];
      const y = hasYear ? Number(myMatch[2]) : ist.year;
      const from = `${y}-${pad2(m)}-01`;
      const to = `${y}-${pad2(m)}-${pad2(daysInMonth(y, m))}`;
      return {
        mode: 'month',
        date_range: {
          from,
          to,
          label: `${MONTH_NAMES[m]} ${y}`,
          timezone: TIMEZONE,
        },
        needs_clarification: false,
        invalid_date: false,
      };
    }
  }

  // 8. Relative Periods in Asia/Kolkata
  if (/\btoday(?:'s|s)?\b/i.test(low)) {
    return {
      mode: 'relative',
      date_range: { from: ist.ymd, to: ist.ymd, label: `Today (${formatReadableDate(ist.ymd)})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\byesterday(?:'s|s)?\b/i.test(low)) {
    const yest = addDaysYmd(ist.ymd, -1);
    return {
      mode: 'relative',
      date_range: { from: yest, to: yest, label: `Yesterday (${formatReadableDate(yest)})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\bthis\s+week\b/i.test(low)) {
    const monOffset = getWeekdayMon0(ist.ymd);
    const mon = addDaysYmd(ist.ymd, -monOffset);
    const sun = addDaysYmd(mon, 6);
    return {
      mode: 'relative',
      date_range: { from: mon, to: sun, label: `This Week (${mon} to ${sun})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\blast\s+week\b/i.test(low)) {
    const monOffset = getWeekdayMon0(ist.ymd);
    const thisMon = addDaysYmd(ist.ymd, -monOffset);
    const lastMon = addDaysYmd(thisMon, -7);
    const lastSun = addDaysYmd(thisMon, -1);
    return {
      mode: 'relative',
      date_range: { from: lastMon, to: lastSun, label: `Last Week (${lastMon} to ${lastSun})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\bthis\s+month\b/i.test(low)) {
    const from = `${ist.year}-${pad2(ist.month)}-01`;
    const to = `${ist.year}-${pad2(ist.month)}-${pad2(daysInMonth(ist.year, ist.month))}`;
    return {
      mode: 'relative',
      date_range: { from, to, label: `This Month (${MONTH_NAMES[ist.month]} ${ist.year})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\blast\s+month\b/i.test(low)) {
    const prevM = ist.month === 1 ? 12 : ist.month - 1;
    const prevY = ist.month === 1 ? ist.year - 1 : ist.year;
    const from = `${prevY}-${pad2(prevM)}-01`;
    const to = `${prevY}-${pad2(prevM)}-${pad2(daysInMonth(prevY, prevM))}`;
    return {
      mode: 'relative',
      date_range: { from, to, label: `Last Month (${MONTH_NAMES[prevM]} ${prevY})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\bthis\s+year\b/i.test(low)) {
    return {
      mode: 'relative',
      date_range: { from: `${ist.year}-01-01`, to: `${ist.year}-12-31`, label: `This Year (${ist.year})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }
  if (/\blast\s+year\b/i.test(low)) {
    const ly = ist.year - 1;
    return {
      mode: 'relative',
      date_range: { from: `${ly}-01-01`, to: `${ly}-12-31`, label: `Last Year (${ly})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }

  const lastNDays = low.match(/\b(?:last|past)\s+(\d{1,3})\s+days?\b/);
  if (lastNDays) {
    const n = Math.max(1, Math.min(365, Number(lastNDays[1])));
    const from = addDaysYmd(ist.ymd, -(n - 1));
    return {
      mode: 'relative',
      date_range: { from, to: ist.ymd, label: `Last ${n} Days (${from} to ${ist.ymd})`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }

  // Ambiguous weekday / holiday / vague phrases like "last Friday", "around last holiday", "earlier this spring"
  if (/\b(last\s+(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|next\s+(?:week|month|friday)|some\s+day|sometime\s+earlier|last\s+holiday|few\s+weeks\s+ago)\b/i.test(low)) {
    return {
      needs_clarification: true,
      invalid_date: false,
      date_range: null,
      clarification_message:
        'Your date reference is ambiguous. Could you specify an exact calendar date (e.g., "10 December 2026"), a specific date range (e.g., "between 1 December and 10 December 2026"), or a standard period ("today", "yesterday", "this week", "this month")?',
    };
  }

  // Explicit 4-digit year e.g. "in 2026"
  const yearOnly = low.match(/\b(?:in|year|for|during)\s+(20\d{2})\b/);
  if (yearOnly) {
    const y = Number(yearOnly[1]);
    return {
      mode: 'year',
      date_range: { from: `${y}-01-01`, to: `${y}-12-31`, label: `Year ${y}`, timezone: TIMEZONE },
      needs_clarification: false,
      invalid_date: false,
    };
  }

  return {
    mode: 'none',
    date_range: null,
    needs_clarification: false,
    invalid_date: false,
  };
}

// ============================================================================
// Step 3: Entity, Operation & Filter Extraction
// ============================================================================
function extractFilters(question, options = {}) {
  const low = String(question || '').toLowerCase();

  // Explicit FIR reference
  const firRefMatch = String(question || '').match(/\b(FIR-\d{4}-\d+)\b/i);
  const firNumber = firRefMatch ? firRefMatch[1].toUpperCase() : null;

  // Status filter
  let statusFilter = null;
  if (/\bpending\b/i.test(low)) statusFilter = 'Pending';
  else if (/\bunder\s+investigation\b/i.test(low)) statusFilter = 'Under Investigation';
  else if (/\bcharge\s*sheet(?:\s+filed)?\b/i.test(low)) statusFilter = 'Charge Sheet Filed';
  else if (/\bresolved\b/i.test(low)) statusFilter = 'Resolved';
  else if (/\bclosed\b/i.test(low)) statusFilter = 'Closed';
  else if (/\b(?:open|active|unresolved)\b/i.test(low)) statusFilter = 'ACTIVE_ONLY';
  else if (/\bstatus\s+(?:is\s+)?assigned\b|\bassigned\s+cases\b/i.test(low)) statusFilter = 'Assigned';

  const assignedToOfficerFlag = /\bassigned\s+to\b|\bofficer\s+assignments\b/i.test(low);

  // Severity filter
  let severityFilter = null;
  if (/\bcritical\b/i.test(low)) severityFilter = 'Critical';
  else if (/\bhigh\s+(?:severity|priority)\b|\bhigh-severity\b/i.test(low)) severityFilter = 'High';
  else if (/\bmedium\s+(?:severity|priority)\b/i.test(low)) severityFilter = 'Medium';
  else if (/\blow\s+(?:severity|priority)\b/i.test(low)) severityFilter = 'Low';

  // Category filter matched dynamically from dbStore.crime_categories
  let categoryFilter = null;
  for (const cat of dbStore.crime_categories) {
    const cname = cat.category_name.toLowerCase();
    if (low.includes(cname)) {
      categoryFilter = cat;
      break;
    }
  }
  if (!categoryFilter) {
    const aliases = [
      ['cyber', 'Cybercrime'],
      ['robbery', 'Armed Robbery'],
      ['fraud', 'Fraud'],
      ['theft', 'Vehicle Theft'],
      ['assault', 'Assault'],
      ['vandalism', 'Vandalism'],
      ['missing', 'Missing Persons'],
    ];
    for (const [kw, name] of aliases) {
      if (new RegExp(`\\b${kw}`, 'i').test(low)) {
        categoryFilter = dbStore.crime_categories.find((c) => c.category_name.toLowerCase().includes(name.toLowerCase())) || null;
        if (categoryFilter) break;
      }
    }
  }

  // Station filter matched dynamically from dbStore.police_stations
  let stationFilter = null;
  for (const st of dbStore.police_stations) {
    const full = st.station_name.toLowerCase();
    const short = full.replace(/\s+police\s+station$/i, '').trim();
    if (low.includes(full) || (short.length >= 4 && low.includes(short))) {
      stationFilter = st;
      break;
    }
  }

  // Officer filter matched dynamically from dbStore.officers + dbStore.users
  let officerFilter = null;
  for (const off of dbStore.officers) {
    const u = dbStore.users.find((x) => x.user_id === off.user_id);
    if (!u) continue;
    const fullName = u.full_name.toLowerCase();
    const badge = off.badge_number.toLowerCase();
    const nameParts = fullName.split(/\s+/).filter((p) => p.length >= 4);
    if (low.includes(fullName) || low.includes(badge) || nameParts.some((p) => new RegExp(`\\b${p}\\b`, 'i').test(low))) {
      officerFilter = {
        officer_id: off.officer_id,
        user_id: off.user_id,
        full_name: u.full_name,
        badge_number: off.badge_number,
        rank: off.rank,
      };
      break;
    }
  }

  return {
    report_id: options.report_id ? Number(options.report_id) : null,
    document_id: options.document_id ? Number(options.document_id) : null,
    fir_number: firNumber,
    status: statusFilter,
    assignedOnly: assignedToOfficerFlag,
    severity: severityFilter,
    category: categoryFilter,
    station: stationFilter,
    officer: officerFilter,
  };
}

function detectEntityAndOperation(question, dateSpec, filters) {
  const low = String(question || '').toLowerCase();

  let operation = 'list';
  if (dateSpec.mode === 'compare_months' || /\b(compare|comparison|vs\.?|versus)\b/i.test(low)) {
    operation = 'compare';
  } else if (/^\s*how\s+many\b|\b(count|total\s+number\s+of|number\s+of)\b/i.test(low)) {
    operation = 'count';
  } else if (/\b(monthly\s+(?:crime\s+)?stat(?:istic)?s?|crime\s+statistics|breakdown|analytics|summary\s+by\s+month)\b/i.test(low)) {
    operation = 'stats';
  }

  if (/\b(overdue|sla\s+breach|sla\s+violation|past\s+sla)\b/i.test(low)) {
    return { entity: 'overdue', operation };
  }
  if (/\b(chain\s+of\s+custody|custody\s+log|custody\s+transfer)\b/i.test(low)) {
    return { entity: 'chain_of_custody_logs', operation };
  }
  if (/\b(investigation\s+log|investigations?|case\s+updates?|status\s+updates?)\b/i.test(low)) {
    return { entity: 'investigation_logs', operation };
  }
  if (/\b(evidence|exhibits?|forensic\s+files?|sha[-\s]?256)\b/i.test(low)) {
    return { entity: 'evidence', operation };
  }
  if (/\b(suspects?|witness(?:es)?|victims?)\b/i.test(low)) {
    return { entity: 'suspects_and_witnesses', operation };
  }
  if (/\b(station\s+(?:performance|analytics|stats|statistics|workload)|precinct\s+workload|which\s+station)\b/i.test(low)) {
    return { entity: 'police_stations', operation: 'stats' };
  }
  if (/\b(officer\s+workload|list\s+officers|show\s+officers|officers\s+on\s+duty)\b/i.test(low) && !/\b(cases?|firs?|crimes?|investigations?)\b/i.test(low)) {
    return { entity: 'officers', operation };
  }
  if (/\b(uploaded\s+documents?|documents?|doc-\d+)\b/i.test(low) || filters.document_id) {
    if (!/\b(fir|firs|crime|crimes|case|cases|evidence|investigation)\b/i.test(low)) {
      return { entity: 'documents', operation };
    }
  }
  if (operation === 'stats' && !dateSpec.date_range) {
    return { entity: 'statistics', operation: 'stats' };
  }

  return { entity: 'crime_reports', operation };
}

function inDateRange(rawTs, dateRange) {
  if (!dateRange) return true;
  const ymd = toIstDateStr(rawTs);
  if (!ymd) return false;
  return ymd >= dateRange.from && ymd <= dateRange.to;
}

// ============================================================================
// Step 4: Role-Scoped Structured Database Query Executor
// ============================================================================
function executeStructuredDbQuery(user, question, dateSpec, filters, entity, operation) {
  const t0 = performance.now();
  const isCitizen = user.role === 'citizen';
  const allReports = getFullFirSummary();
  const scopedReports = isCitizen
    ? allReports.filter((r) => Number(r.reporter_id) === Number(user.user_id))
    : allReports;
  const scopedReportIds = new Set(scopedReports.map((r) => r.report_id));

  // RBAC block for restricted entities for citizens
  if (isCitizen && ['suspects_and_witnesses', 'officers', 'overdue'].includes(entity)) {
    const labelMap = {
      suspects_and_witnesses: 'suspect and witness intelligence',
      officers: 'internal officer caseload rosters',
      overdue: 'internal SLA breach monitoring',
    };
    return {
      restricted: true,
      entity,
      operation,
      records: [],
      columns: [],
      total: 0,
      sources: [],
      table_sources: [],
      comparison: null,
      answer: `Access restricted: Citizen accounts are not authorized to query ${labelMap[entity] || entity}. You can query your own filed FIRs, linked evidence exhibits, or station directories.`,
    };
  }

  // Helper to apply common FIR filters
  const matchesReportFilters = (r) => {
    if (filters.report_id && Number(r.report_id) !== filters.report_id) return false;
    if (filters.fir_number && String(r.fir_number).toUpperCase() !== filters.fir_number) return false;
    if (filters.status === 'ACTIVE_ONLY' && ['Resolved', 'Closed'].includes(r.status)) return false;
    if (filters.status && filters.status !== 'ACTIVE_ONLY' && r.status !== filters.status) return false;
    if (filters.severity && r.severity_level !== filters.severity) return false;
    if (filters.category && Number(r.category_id) !== Number(filters.category.category_id)) return false;
    if (filters.station && Number(r.station_id) !== Number(filters.station.station_id)) return false;
    if (filters.officer && Number(r.assigned_officer_id) !== Number(filters.officer.officer_id)) return false;
    if (filters.assignedOnly && !r.assigned_officer_id) return false;
    return true;
  };

  let records = [];
  let columns = [];
  let sources = [];
  let tableSources = [];
  let comparison = null;
  let answer = '';

  // -------------------------------------------------------------------------
  // A. Compare Months (e.g., October vs November)
  // -------------------------------------------------------------------------
  if (operation === 'compare' && dateSpec.mode === 'compare_months') {
    const [mA, mB] = dateSpec.months;
    const baseFiltered = scopedReports.filter(matchesReportFilters);
    const listA = baseFiltered.filter((r) => inDateRange(r.created_at, mA));
    const listB = baseFiltered.filter((r) => inDateRange(r.created_at, mB));
    const delta = listB.length - listA.length;
    const pctChange = listA.length === 0 ? (listB.length > 0 ? 100 : 0) : Number(((delta / listA.length) * 100).toFixed(1));

    const summarize = (list, m) => {
      const catCounts = {};
      let resolved = 0;
      let pending = 0;
      let critical = 0;
      for (const r of list) {
        catCounts[r.category_name] = (catCounts[r.category_name] || 0) + 1;
        if (['Resolved', 'Closed'].includes(r.status)) resolved++;
        if (r.status === 'Pending') pending++;
        if (r.severity_level === 'Critical') critical++;
      }
      const topCat = Object.entries(catCounts).sort((a, b) => b[1] - a[1])[0];
      return {
        period: m.label,
        from: m.from,
        to: m.to,
        total_cases: list.length,
        pending_cases: pending,
        resolved_cases: resolved,
        critical_cases: critical,
        top_category: topCat ? `${topCat[0]} (${topCat[1]})` : 'None',
      };
    };

    const sumA = summarize(listA, mA);
    const sumB = summarize(listB, mB);
    comparison = {
      period_a: sumA,
      period_b: sumB,
      delta,
      pct_change: pctChange,
      trend: delta > 0 ? 'increase' : delta < 0 ? 'decrease' : 'unchanged',
    };

    const combined = [...listA, ...listB].sort((x, y) => String(y.created_at).localeCompare(String(x.created_at)));
    records = combined.map((r) => ({
      report_id: r.report_id,
      fir_number: r.fir_number,
      title: r.title,
      category: r.category_name,
      report_date: toIstDateStr(r.created_at),
      status: r.status,
      severity: r.severity_level,
      assigned_officer: r.officer_name || 'Unassigned',
      station: r.station_name,
    }));
    columns = [
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'title', label: 'Title' },
      { key: 'category', label: 'Category' },
      { key: 'report_date', label: 'Report Date (IST)' },
      { key: 'status', label: 'Status' },
      { key: 'assigned_officer', label: 'Officer' },
      { key: 'station', label: 'Station' },
    ];
    sources = combined.slice(0, 8).map((r) => ({
      type: 'FIR',
      id: r.report_id,
      label: `${r.fir_number} — ${r.title}`,
      href: `/reports?q=${encodeURIComponent(r.fir_number)}`,
    }));
    tableSources = ['crime_reports', 'crime_categories', 'police_stations', 'officers'];

    if (combined.length === 0) {
      answer = `No matching records were found for the specified date range (${mA.label} vs ${mB.label}).`;
    } else {
      const dirWord = delta > 0 ? `an increase of ${delta} (+${pctChange}%)` : delta < 0 ? `a decrease of ${Math.abs(delta)} (${pctChange}%)` : 'no change (0)';
      answer =
        `Comparison between ${mA.label} and ${mB.label} (${TIMEZONE}):\n` +
        `• ${mA.label}: ${sumA.total_cases} FIR(s) (Pending: ${sumA.pending_cases}, Resolved: ${sumA.resolved_cases}, Top category: ${sumA.top_category})\n` +
        `• ${mB.label}: ${sumB.total_cases} FIR(s) (Pending: ${sumB.pending_cases}, Resolved: ${sumB.resolved_cases}, Top category: ${sumB.top_category})\n` +
        `• Period-over-period delta: ${dirWord}. Total combined records: ${combined.length}.`;
    }

    recordSql(
      'AI Assistant: Monthly Comparison',
      `SELECT cr.fir_number, cc.category_name, cr.status, cr.created_at FROM crime_reports cr JOIN crime_categories cc ON cr.category_id = cc.category_id WHERE cr.created_at BETWEEN '${mA.from}' AND '${mB.to}'`,
      performance.now() - t0,
      combined.length
    );

    return {
      restricted: false,
      entity: 'crime_reports',
      operation: 'compare',
      records,
      columns,
      total: records.length,
      sources,
      table_sources: tableSources,
      comparison,
      answer,
    };
  }

  // -------------------------------------------------------------------------
  // B. Monthly Crime Statistics (Aggregate View)
  // -------------------------------------------------------------------------
  if (entity === 'statistics' || (operation === 'stats' && entity === 'crime_reports' && !dateSpec.date_range)) {
    const baseFiltered = scopedReports.filter(matchesReportFilters);
    const monthBuckets = new Map();
    for (const r of baseFiltered) {
      const ymd = toIstDateStr(r.created_at);
      if (!ymd) continue;
      const ym = ymd.slice(0, 7);
      if (!monthBuckets.has(ym)) {
        const [yy, mm] = ym.split('-').map(Number);
        monthBuckets.set(ym, {
          month_key: ym,
          month_label: `${MONTH_NAMES[mm]} ${yy}`,
          total_firs: 0,
          pending: 0,
          active_investigation: 0,
          resolved_closed: 0,
          critical_high: 0,
        });
      }
      const b = monthBuckets.get(ym);
      b.total_firs++;
      if (r.status === 'Pending') b.pending++;
      else if (['Resolved', 'Closed'].includes(r.status)) b.resolved_closed++;
      else b.active_investigation++;
      if (['Critical', 'High'].includes(r.severity_level)) b.critical_high++;
    }

    records = Array.from(monthBuckets.values()).sort((a, b) => b.month_key.localeCompare(a.month_key));
    columns = [
      { key: 'month_label', label: 'Month (IST)' },
      { key: 'total_firs', label: 'Total FIRs' },
      { key: 'pending', label: 'Pending' },
      { key: 'active_investigation', label: 'In Progress' },
      { key: 'resolved_closed', label: 'Resolved/Closed' },
      { key: 'critical_high', label: 'Critical/High' },
    ];
    tableSources = ['crime_reports', 'crime_categories'];
    const totalCases = baseFiltered.length;
    answer = totalCases === 0
      ? 'No matching records were found in your authorized scope.'
      : `Monthly Crime Statistics across ${totalCases} authorized FIR(s) (grouped in ${TIMEZONE}):\n` +
        records.map((r) => `• ${r.month_label}: ${r.total_firs} total (${r.pending} Pending, ${r.active_investigation} Active, ${r.resolved_closed} Resolved/Closed, ${r.critical_high} Critical/High)`).join('\n');

    recordSql(
      'AI Assistant: Monthly Statistics',
      'SELECT strftime(\'%Y-%m\', created_at) AS month_key, COUNT(*) AS total_firs FROM crime_reports GROUP BY month_key ORDER BY month_key DESC',
      performance.now() - t0,
      records.length
    );

    return {
      restricted: false,
      entity: 'statistics',
      operation: 'stats',
      records,
      columns,
      total: totalCases,
      sources: [],
      table_sources: tableSources,
      comparison: null,
      answer,
    };
  }

  // -------------------------------------------------------------------------
  // C. Overdue SLA Cases
  // -------------------------------------------------------------------------
  if (entity === 'overdue') {
    let list = getOverdueSlaCases().filter((c) => {
      if (dateSpec.date_range && !inDateRange(c.created_at, dateSpec.date_range)) return false;
      if (filters.station && Number(c.station_id) !== Number(filters.station.station_id)) return false;
      if (filters.officer && Number(c.assigned_officer_id) !== Number(filters.officer.officer_id)) return false;
      if (filters.severity && c.severity_level !== filters.severity) return false;
      return true;
    });

    records = list.map((c) => ({
      report_id: c.report_id,
      fir_number: c.fir_number,
      title: c.title,
      category: c.category_name,
      status: c.status,
      severity: c.severity_level,
      hours_overdue: c.hours_overdue,
      sla_hours: c.sla_hours,
      assigned_officer: c.officer_name || 'Unassigned',
      station: c.station_name,
      report_date: toIstDateStr(c.created_at),
    }));
    columns = [
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'title', label: 'Title' },
      { key: 'status', label: 'Status' },
      { key: 'severity', label: 'Severity' },
      { key: 'hours_overdue', label: 'Overdue (hrs)' },
      { key: 'assigned_officer', label: 'Officer' },
      { key: 'station', label: 'Station' },
    ];
    sources = list.slice(0, 8).map((c) => ({
      type: 'FIR',
      id: c.report_id,
      label: `${c.fir_number} (+${c.hours_overdue}h SLA)`,
      href: `/reports?q=${encodeURIComponent(c.fir_number)}`,
    }));
    tableSources = ['vw_overdue_sla_cases', 'crime_reports', 'crime_categories', 'officers'];

    if (records.length === 0) {
      answer = dateSpec.date_range
        ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).`
        : 'No overdue SLA cases were found matching the specified criteria.';
    } else {
      answer = `Found ${records.length} overdue SLA case(s) exceeding statutory category SLA hours` +
        (dateSpec.date_range ? ` within ${dateSpec.date_range.label}` : '') +
        `:\n` +
        records.slice(0, 5).map((r) => `• ${r.fir_number}: ${r.title} [${r.status} · +${r.hours_overdue}h overdue · ${r.assigned_officer}]`).join('\n');
    }

    recordSql(
      'AI Assistant: Overdue SLA View',
      'SELECT fir_number, title, status, severity_level, hours_overdue, officer_name, station_name FROM vw_overdue_sla_cases ORDER BY hours_overdue DESC',
      performance.now() - t0,
      records.length
    );

    return { restricted: false, entity, operation, records, columns, total: records.length, sources, table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // D. Investigation Logs
  // -------------------------------------------------------------------------
  if (entity === 'investigation_logs') {
    const reportMap = new Map(scopedReports.map((r) => [r.report_id, r]));
    const logs = dbStore.investigation_logs
      .filter((log) => {
        if (!scopedReportIds.has(log.report_id)) return false;
        const rep = reportMap.get(log.report_id);
        if (filters.report_id && log.report_id !== filters.report_id) return false;
        if (filters.fir_number && rep?.fir_number?.toUpperCase() !== filters.fir_number) return false;
        if (filters.officer && Number(log.officer_id) !== Number(filters.officer.officer_id)) return false;
        if (filters.station && rep && Number(rep.station_id) !== Number(filters.station.station_id)) return false;
        if (dateSpec.date_range && !inDateRange(log.updated_at, dateSpec.date_range)) return false;
        return true;
      })
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

    records = logs.map((log) => {
      const rep = reportMap.get(log.report_id) || {};
      const off = dbStore.officers.find((o) => o.officer_id === log.officer_id);
      const offUser = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        log_id: log.log_id,
        report_id: log.report_id,
        fir_number: rep.fir_number || `FIR#${log.report_id}`,
        title: rep.title || '',
        action_taken: log.action_taken,
        status_transition: `${log.previous_status || '—'} → ${log.new_status}`,
        officer: offUser ? `${offUser.full_name} (${off.badge_number})` : 'System / Unassigned',
        updated_date: toIstDateStr(log.updated_at),
        updated_at_ist: toIstDateTimeDisplay(log.updated_at),
        remarks: log.remarks,
      };
    });
    columns = [
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'action_taken', label: 'Action Taken' },
      { key: 'status_transition', label: 'Status Change' },
      { key: 'officer', label: 'Officer' },
      { key: 'updated_date', label: 'Updated (IST)' },
    ];
    const seenFirs = new Set();
    sources = [];
    for (const r of records) {
      if (r.report_id && !seenFirs.has(r.report_id)) {
        seenFirs.add(r.report_id);
        sources.push({ type: 'FIR', id: r.report_id, label: `${r.fir_number} — ${r.title}`, href: `/reports?q=${encodeURIComponent(r.fir_number)}` });
        if (sources.length >= 6) break;
      }
    }
    tableSources = ['investigation_logs', 'crime_reports', 'officers', 'users'];

    if (records.length === 0) {
      answer = dateSpec.date_range
        ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).`
        : 'No matching investigation logs were found in your authorized scope.';
    } else if (operation === 'count') {
      answer = `There are ${records.length} investigation update(s)` + (dateSpec.date_range ? ` recorded during ${dateSpec.date_range.label} (${TIMEZONE}).` : '.');
    } else {
      answer = `Found ${records.length} investigation update(s)` +
        (dateSpec.date_range ? ` between ${dateSpec.date_range.from} and ${dateSpec.date_range.to} (${TIMEZONE})` : '') +
        `:\n` +
        records.slice(0, 5).map((r) => `• ${r.fir_number} (${r.updated_date}): ${r.action_taken} [${r.status_transition}] — ${r.officer}`).join('\n');
    }

    recordSql(
      'AI Assistant: Investigation Logs',
      `SELECT il.log_id, cr.fir_number, il.action_taken, il.new_status, il.updated_at FROM investigation_logs il JOIN crime_reports cr ON il.report_id = cr.report_id ORDER BY il.updated_at DESC`,
      performance.now() - t0,
      records.length
    );

    return { restricted: false, entity, operation, records, columns, total: records.length, sources, table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // E. Evidence Exhibits
  // -------------------------------------------------------------------------
  if (entity === 'evidence') {
    const reportMap = new Map(scopedReports.map((r) => [r.report_id, r]));
    const evList = dbStore.evidence
      .filter((ev) => {
        if (!scopedReportIds.has(ev.report_id)) return false;
        const rep = reportMap.get(ev.report_id);
        if (filters.report_id && ev.report_id !== filters.report_id) return false;
        if (filters.fir_number && rep?.fir_number?.toUpperCase() !== filters.fir_number) return false;
        if (filters.station && rep && Number(rep.station_id) !== Number(filters.station.station_id)) return false;
        if (filters.officer && rep && Number(rep.assigned_officer_id) !== Number(filters.officer.officer_id)) return false;
        if (dateSpec.date_range && !inDateRange(ev.collected_at, dateSpec.date_range)) return false;
        if (/\bawaiting|unverified\b/i.test(question)) {
          const verified = dbStore.chain_of_custody_logs.some((c) => c.evidence_id === ev.evidence_id && c.action === 'Verified');
          if (verified) return false;
        }
        return true;
      })
      .sort((a, b) => String(b.collected_at).localeCompare(String(a.collected_at)));

    records = evList.map((ev) => {
      const rep = reportMap.get(ev.report_id) || {};
      const uploader = dbStore.users.find((u) => u.user_id === ev.uploaded_by_user_id);
      const verified = dbStore.chain_of_custody_logs.some((c) => c.evidence_id === ev.evidence_id && c.action === 'Verified');
      return {
        evidence_id: ev.evidence_id,
        report_id: ev.report_id,
        fir_number: rep.fir_number || `FIR#${ev.report_id}`,
        title: ev.title,
        evidence_type: ev.evidence_type,
        collected_date: toIstDateStr(ev.collected_at),
        custody_status: verified ? 'Verified' : 'Logged / Pending Verification',
        sha256_prefix: String(ev.sha256_hash || '').slice(0, 16),
        uploaded_by: uploader ? uploader.full_name : 'Unknown',
      };
    });
    columns = [
      { key: 'evidence_id', label: 'ID' },
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'title', label: 'Exhibit Title' },
      { key: 'evidence_type', label: 'Type' },
      { key: 'collected_date', label: 'Uploaded (IST)' },
      { key: 'custody_status', label: 'Custody' },
    ];
    sources = evList.slice(0, 8).map((ev) => ({
      type: 'EVIDENCE',
      id: ev.evidence_id,
      label: `EV-${ev.evidence_id} · ${ev.title}`,
      href: '/evidence',
    }));
    tableSources = ['evidence', 'crime_reports', 'chain_of_custody_logs', 'users'];

    if (records.length === 0) {
      answer = dateSpec.date_range
        ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).`
        : 'No matching evidence exhibits were found in your authorized scope.';
    } else if (operation === 'count') {
      answer = `Found ${records.length} evidence exhibit(s)` + (dateSpec.date_range ? ` uploaded during ${dateSpec.date_range.label} (${TIMEZONE}).` : '.');
    } else {
      answer = `Found ${records.length} evidence exhibit(s)` +
        (dateSpec.date_range ? ` for ${dateSpec.date_range.label} (${TIMEZONE})` : '') +
        `:\n` +
        records.slice(0, 5).map((r) => `• EV-${r.evidence_id} (${r.fir_number}): ${r.title} [${r.evidence_type} · ${r.custody_status} · ${r.collected_date}]`).join('\n');
    }

    recordSql(
      'AI Assistant: Evidence Query',
      'SELECT e.evidence_id, cr.fir_number, e.title, e.evidence_type, e.collected_at FROM evidence e JOIN crime_reports cr ON e.report_id = cr.report_id ORDER BY e.collected_at DESC',
      performance.now() - t0,
      records.length
    );

    return { restricted: false, entity, operation, records, columns, total: records.length, sources, table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // F. Chain of Custody Logs
  // -------------------------------------------------------------------------
  if (entity === 'chain_of_custody_logs') {
    const evMap = new Map(dbStore.evidence.map((e) => [e.evidence_id, e]));
    const reportMap = new Map(scopedReports.map((r) => [r.report_id, r]));
    const logs = dbStore.chain_of_custody_logs
      .filter((c) => {
        const ev = evMap.get(c.evidence_id);
        if (!ev || !scopedReportIds.has(ev.report_id)) return false;
        if (filters.report_id && ev.report_id !== filters.report_id) return false;
        if (dateSpec.date_range && !inDateRange(c.logged_at, dateSpec.date_range)) return false;
        return true;
      })
      .sort((a, b) => String(b.logged_at).localeCompare(String(a.logged_at)));

    records = logs.map((c) => {
      const ev = evMap.get(c.evidence_id) || {};
      const rep = reportMap.get(ev.report_id) || {};
      return {
        custody_id: c.custody_id,
        evidence_id: c.evidence_id,
        fir_number: rep.fir_number || `FIR#${ev.report_id}`,
        exhibit_title: ev.title || `EV-${c.evidence_id}`,
        action: c.action,
        new_custodian: c.new_custodian,
        logged_date: toIstDateStr(c.logged_at),
      };
    });
    columns = [
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'exhibit_title', label: 'Exhibit' },
      { key: 'action', label: 'Custody Action' },
      { key: 'new_custodian', label: 'Custodian' },
      { key: 'logged_date', label: 'Logged (IST)' },
    ];
    tableSources = ['chain_of_custody_logs', 'evidence', 'crime_reports'];
    answer = records.length === 0
      ? (dateSpec.date_range ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).` : 'No matching custody logs were found.')
      : `Found ${records.length} chain-of-custody log(s):\n` +
        records.slice(0, 5).map((r) => `• EV-${r.evidence_id} (${r.fir_number}): ${r.action} -> ${r.new_custodian} (${r.logged_date})`).join('\n');

    return { restricted: false, entity, operation, records, columns, total: records.length, sources: [], table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // G. Suspects & Witnesses (Officer/Admin Only)
  // -------------------------------------------------------------------------
  if (entity === 'suspects_and_witnesses') {
    const reportMap = new Map(scopedReports.map((r) => [r.report_id, r]));
    const low = question.toLowerCase();
    const typeFilter = /\bsuspects?\b/.test(low) && !/\bwitness/.test(low)
      ? 'Suspect'
      : /\bwitness(?:es)?\b/.test(low) && !/\bsuspect/.test(low)
        ? 'Witness'
        : /\bvictims?\b/.test(low)
          ? 'Victim'
          : null;

    const people = dbStore.suspects_and_witnesses
      .filter((p) => {
        if (!scopedReportIds.has(p.report_id)) return false;
        const rep = reportMap.get(p.report_id);
        if (filters.report_id && p.report_id !== filters.report_id) return false;
        if (filters.fir_number && rep?.fir_number?.toUpperCase() !== filters.fir_number) return false;
        if (typeFilter && p.person_type !== typeFilter) return false;
        if (dateSpec.date_range && !inDateRange(p.added_at, dateSpec.date_range)) return false;
        return true;
      })
      .sort((a, b) => String(b.added_at).localeCompare(String(a.added_at)));

    records = people.map((p) => {
      const rep = reportMap.get(p.report_id) || {};
      return {
        person_id: p.person_id,
        report_id: p.report_id,
        fir_number: rep.fir_number || `FIR#${p.report_id}`,
        full_name: p.full_name,
        person_type: p.person_type,
        custody_status: p.custody_status,
        added_date: toIstDateStr(p.added_at),
      };
    });
    columns = [
      { key: 'fir_number', label: 'FIR Number' },
      { key: 'full_name', label: 'Full Name' },
      { key: 'person_type', label: 'Role' },
      { key: 'custody_status', label: 'Custody Status' },
      { key: 'added_date', label: 'Added (IST)' },
    ];
    tableSources = ['suspects_and_witnesses', 'crime_reports'];
    answer = records.length === 0
      ? (dateSpec.date_range ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).` : 'No matching suspect/witness records were found.')
      : `Found ${records.length} suspect/witness record(s):\n` +
        records.slice(0, 5).map((r) => `• ${r.full_name} (${r.person_type} · ${r.custody_status}) linked to ${r.fir_number}`).join('\n');

    return { restricted: false, entity, operation, records, columns, total: records.length, sources: [], table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // H. Officers Roster & Workload (Officer/Admin Only)
  // -------------------------------------------------------------------------
  if (entity === 'officers') {
    const officers = dbStore.officers
      .map((o) => {
        const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
        const st = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
        return {
          officer_id: o.officer_id,
          full_name: u.full_name || 'Unknown',
          badge_number: o.badge_number,
          rank: o.rank,
          specialization: o.specialization,
          station_id: o.station_id,
          station: st.station_name || '',
          active_case_count: o.active_case_count,
        };
      })
      .filter((o) => {
        if (filters.officer && o.officer_id !== filters.officer.officer_id) return false;
        if (filters.station && Number(o.station_id) !== Number(filters.station.station_id)) return false;
        return true;
      })
      .sort((a, b) => b.active_case_count - a.active_case_count);

    records = officers.map(({ station_id: _sid, ...rest }) => rest);
    columns = [
      { key: 'badge_number', label: 'Badge' },
      { key: 'full_name', label: 'Officer' },
      { key: 'rank', label: 'Rank' },
      { key: 'specialization', label: 'Specialization' },
      { key: 'station', label: 'Station' },
      { key: 'active_case_count', label: 'Active Cases' },
    ];
    tableSources = ['officers', 'users', 'police_stations'];
    answer = records.length === 0
      ? 'No matching officers were found.'
      : `Officer Workload Summary (${records.length} officer(s)):\n` +
        records.map((o) => `• ${o.rank} ${o.full_name} (${o.badge_number}) — ${o.station}: ${o.active_case_count} active case(s)`).join('\n');

    return { restricted: false, entity, operation, records, columns, total: records.length, sources: [], table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // I. Police Station Performance Analytics
  // -------------------------------------------------------------------------
  if (entity === 'police_stations') {
    const stats = getStationPerformanceAnalytics().filter((st) =>
      filters.station ? Number(st.station_id) === Number(filters.station.station_id) : true
    );
    records = stats.map((st) => ({
      station_id: st.station_id,
      station_name: st.station_name,
      city: st.city,
      total_cases: st.total_cases,
      active_cases: st.active_cases,
      pending_cases: st.pending_cases,
      resolved_cases: st.resolved_cases,
      resolution_rate_pct: `${st.resolution_rate_pct}%`,
    }));
    columns = [
      { key: 'station_name', label: 'Police Station' },
      { key: 'total_cases', label: 'Total' },
      { key: 'active_cases', label: 'Active' },
      { key: 'pending_cases', label: 'Pending' },
      { key: 'resolved_cases', label: 'Resolved' },
      { key: 'resolution_rate_pct', label: 'Resolution %' },
    ];
    sources = stats.slice(0, 5).map((st) => ({
      type: 'STATION',
      id: st.station_id,
      label: st.station_name,
      href: '/operations',
    }));
    tableSources = ['vw_station_performance_analytics', 'police_stations', 'crime_reports'];
    answer = `Police Station Performance (${records.length} station(s)):\n` +
      stats.map((s) => `• ${s.station_name}: ${s.total_cases} total, ${s.active_cases} active, ${s.resolution_rate_pct}% resolved`).join('\n');

    return { restricted: false, entity, operation, records, columns, total: records.length, sources, table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // J. Uploaded Documents
  // -------------------------------------------------------------------------
  if (entity === 'documents') {
    const docs = dbStore.documents
      .filter((d) => {
        if (isCitizen && Number(d.uploader_id) !== Number(user.user_id) && !(d.crime_report_id && scopedReportIds.has(d.crime_report_id))) {
          return false;
        }
        if (filters.document_id && Number(d.document_id) !== filters.document_id) return false;
        if (filters.report_id && Number(d.crime_report_id) !== filters.report_id) return false;
        if (dateSpec.date_range && !inDateRange(d.created_at, dateSpec.date_range)) return false;
        return true;
      })
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

    records = docs.map((d) => ({
      document_id: d.document_id,
      original_filename: d.original_filename,
      category: d.document_category,
      verification_status: d.verification_status,
      linked_report_id: d.crime_report_id || 'Unlinked',
      uploaded_date: toIstDateStr(d.created_at),
      summary: d.extracted_summary,
    }));
    columns = [
      { key: 'document_id', label: 'Doc ID' },
      { key: 'original_filename', label: 'Filename' },
      { key: 'category', label: 'Category' },
      { key: 'verification_status', label: 'Integrity' },
      { key: 'uploaded_date', label: 'Uploaded (IST)' },
    ];
    sources = docs.slice(0, 6).map((d) => ({ type: 'DOCUMENT', id: d.document_id, label: `DOC-${d.document_id} · ${d.original_filename}` }));
    tableSources = ['documents'];
    answer = records.length === 0
      ? (dateSpec.date_range ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).` : 'No matching documents were found in your authorized scope.')
      : `Found ${records.length} authorized document(s):\n` +
        records.slice(0, 5).map((r) => `• DOC-${r.document_id}: ${r.original_filename} [${r.category} · ${r.verification_status}] — ${r.summary || 'No summary'}`).join('\n');

    return { restricted: false, entity, operation, records, columns, total: records.length, sources, table_sources: tableSources, comparison: null, answer };
  }

  // -------------------------------------------------------------------------
  // K. Default Primary Entity: Crime Reports / FIRs
  // -------------------------------------------------------------------------
  const assignedInDateRangeIds = new Set();
  if (filters.assignedOnly && dateSpec.date_range) {
    for (const log of dbStore.investigation_logs) {
      if (inDateRange(log.updated_at, dateSpec.date_range) && /assign|reopen|status/i.test(log.action_taken)) {
        assignedInDateRangeIds.add(log.report_id);
      }
    }
  }

  let matchedReports = scopedReports.filter((r) => {
    if (!matchesReportFilters(r)) return false;
    if (dateSpec.date_range) {
      if (filters.assignedOnly) {
        const createdIn = inDateRange(r.created_at, dateSpec.date_range);
        const updatedIn = inDateRange(r.updated_at, dateSpec.date_range);
        const logIn = assignedInDateRangeIds.has(r.report_id);
        if (!createdIn && !updatedIn && !logIn) return false;
      } else {
        const createdIn = inDateRange(r.created_at, dateSpec.date_range);
        if (!createdIn) return false;
      }
    }
    return true;
  });

  // If no explicit date/structured filters were extracted, check keyword/topic search against FIRs & suspects
  const hasExplicitFilter = Boolean(
    dateSpec.date_range ||
    filters.report_id ||
    filters.fir_number ||
    filters.status ||
    filters.assignedOnly ||
    filters.severity ||
    filters.category ||
    filters.station ||
    filters.officer
  );

  if (!hasExplicitFilter) {
    const tokens = String(question || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !['the', 'and', 'for', 'with', 'show', 'find', 'all', 'firs', 'fir', 'cases', 'case', 'crimes', 'crime', 'reports', 'report', 'what', 'which', 'are', 'how', 'many', 'summarize', 'list', 'give', 'tell'].includes(t));

    if (tokens.length > 0) {
      matchedReports = matchedReports.filter((r) => {
        const hay = `${r.fir_number} ${r.title} ${r.description} ${r.category_name} ${r.ipc_bns_section} ${r.station_name} ${r.officer_name || ''} ${r.status} ${r.severity_level}`.toLowerCase();
        return tokens.some((t) => hay.includes(t));
      });
    }
  }

  matchedReports = matchedReports.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  records = matchedReports.map((r) => ({
    report_id: r.report_id,
    fir_number: r.fir_number,
    title: r.title,
    category: r.category_name,
    ipc_bns_section: r.ipc_bns_section,
    report_date: toIstDateStr(r.created_at),
    status: r.status,
    severity: r.severity_level,
    assigned_officer: r.officer_name || 'Unassigned',
    station: r.station_name,
    evidence_count: r.evidence_count,
  }));
  columns = [
    { key: 'fir_number', label: 'FIR Number' },
    { key: 'title', label: 'Title' },
    { key: 'category', label: 'Category' },
    { key: 'report_date', label: 'Report Date (IST)' },
    { key: 'status', label: 'Status' },
    { key: 'assigned_officer', label: 'Officer' },
    { key: 'station', label: 'Station' },
  ];
  sources = matchedReports.slice(0, 8).map((r) => ({
    type: 'FIR',
    id: r.report_id,
    label: `${r.fir_number} — ${r.title}`,
    href: `/reports?q=${encodeURIComponent(r.fir_number)}`,
  }));
  tableSources = ['crime_reports', 'crime_categories', 'police_stations', 'officers'];

  if (records.length === 0) {
    answer = dateSpec.date_range
      ? `No matching records were found for the specified date range (${dateSpec.date_range.label}).`
      : 'No matching records were found in your authorized scope.';
  } else if (operation === 'count') {
    answer = `${records.length} FIR / crime report(s) match your criteria` +
      (dateSpec.date_range ? ` for ${dateSpec.date_range.label} (${TIMEZONE}).` : '.') +
      `\n` +
      records.slice(0, 5).map((r) => `• ${r.fir_number} (${r.report_date}): ${r.title} [${r.status}]`).join('\n');
  } else {
    const scopeNotes = [];
    if (filters.status) scopeNotes.push(`Status: ${filters.status === 'ACTIVE_ONLY' ? 'Active/Unresolved' : filters.status}`);
    if (filters.officer) scopeNotes.push(`Officer: ${filters.officer.full_name}`);
    if (filters.station) scopeNotes.push(`Station: ${filters.station.station_name}`);
    if (filters.category) scopeNotes.push(`Category: ${filters.category.category_name}`);
    if (dateSpec.date_range) scopeNotes.push(`Period: ${dateSpec.date_range.label} (${TIMEZONE})`);

    answer = `Found ${records.length} matching FIR record(s)` +
      (scopeNotes.length ? ` (${scopeNotes.join(' · ')})` : '') +
      `:\n` +
      records.slice(0, 5).map((r) => `• ${r.fir_number}: ${r.title} [${r.status} · ${r.severity}] — ${r.station} (${r.report_date})`).join('\n');
  }

  recordSql(
    'AI Assistant: FIR Query',
    `SELECT cr.fir_number, cr.title, cc.category_name, cr.status, ps.station_name, cr.created_at FROM crime_reports cr JOIN crime_categories cc ON cr.category_id = cc.category_id JOIN police_stations ps ON cr.station_id = ps.station_id ORDER BY cr.created_at DESC`,
    performance.now() - t0,
    records.length
  );

  return {
    restricted: false,
    entity: 'crime_reports',
    operation,
    records,
    columns,
    total: records.length,
    sources,
    table_sources: tableSources,
    comparison: null,
    answer,
  };
}

// ============================================================================
// Unified Database-Aware AI Assistant Entry Point
// ============================================================================
export async function runDatabaseAssistantQuery(user, question, options = {}) {
  const cleanQuestion = String(question || '').trim();
  const disclaimer =
    'Grounded strictly in authorized SentinelDB relational records (Asia/Kolkata IST). Read-only analytical output; never fabricates records or executes mutations.';

  if (detectWriteAttempt(cleanQuestion)) {
    return {
      success: false,
      read_only_blocked: true,
      needs_clarification: false,
      invalid_date: false,
      entity: null,
      operation: 'blocked_write',
      date_range: null,
      total: 0,
      records: [],
      columns: [],
      comparison: null,
      sources: [],
      table_sources: [],
      ai_available: false,
      model: null,
      role_scope: user.role,
      answer:
        'Read-only policy enforced: The AI Forensic Assistant cannot create, modify, update, or delete database records. Use the authorized FIR, Workbench, or Operations workflows to submit changes.',
      disclaimer,
    };
  }

  // Step 2: Deterministic date extraction & validation
  const dateSpec = extractDateSpec(cleanQuestion, options.now || new Date());
  if (dateSpec.invalid_date) {
    return {
      success: false,
      needs_clarification: false,
      invalid_date: true,
      entity: null,
      operation: 'validation_error',
      date_range: null,
      total: 0,
      records: [],
      columns: [],
      comparison: null,
      sources: [],
      table_sources: [],
      ai_available: false,
      model: null,
      role_scope: user.role,
      answer: dateSpec.error_message || 'Invalid calendar date detected. Please verify the day, month, and year and try again.',
      disclaimer,
    };
  }

  if (dateSpec.needs_clarification) {
    return {
      success: true,
      needs_clarification: true,
      invalid_date: false,
      entity: null,
      operation: 'clarification',
      date_range: null,
      total: 0,
      records: [],
      columns: [],
      comparison: null,
      sources: [],
      table_sources: [],
      ai_available: false,
      model: null,
      role_scope: user.role,
      answer: dateSpec.clarification_message,
      disclaimer,
    };
  }

  // Steps 3-8: Extract filters, identify entity & operation, execute role-scoped query
  const filters = extractFilters(cleanQuestion, options);
  const { entity, operation } = detectEntityAndOperation(cleanQuestion, dateSpec, filters);
  const queryResult = executeStructuredDbQuery(user, cleanQuestion, dateSpec, filters, entity, operation);

  const baseResponse = {
    success: !queryResult.restricted,
    needs_clarification: false,
    invalid_date: false,
    restricted: Boolean(queryResult.restricted),
    entity: queryResult.entity,
    operation: queryResult.operation,
    date_range: dateSpec.date_range || null,
    total: queryResult.total,
    records: queryResult.records,
    columns: queryResult.columns,
    comparison: queryResult.comparison,
    sources: queryResult.sources,
    table_sources: queryResult.table_sources,
    ai_available: false,
    model: null,
    role_scope: user.role,
    answer: queryResult.answer,
    disclaimer,
  };

  // Optional Gemini narrative polish strictly grounded in retrieved DB records
  const ai = getGeminiClient();
  if (!ai || queryResult.restricted || queryResult.total === 0) {
    return baseResponse;
  }

  try {
    const groundedPayload = {
      caller_role: user.role,
      timezone: TIMEZONE,
      question: cleanQuestion,
      entity: queryResult.entity,
      operation: queryResult.operation,
      date_range: dateSpec.date_range || null,
      total_matching_records: queryResult.total,
      comparison: queryResult.comparison,
      records_sample: queryResult.records.slice(0, 25),
    };

    const response = await ai.models.generateContent({
      model: MODEL_NAME,
      contents: `Summarize the exact retrieved SentinelDB database records below to answer the user's question. Cite the exact total (${queryResult.total}) and exact FIR numbers/IDs/dates from the JSON. Never invent, extrapolate, or alter any record or statistic.\n\nQuestion: ${cleanQuestion}\n\nVerified Database Results:\n${JSON.stringify(groundedPayload)}`,
      config: {
        systemInstruction:
          'You are the SentinelDB Database-Aware AI Forensic Assistant. Present concise, factual summaries strictly grounded in the provided verified database JSON. Never fabricate FIR numbers, names, dates, counts, or legal verdicts.',
      },
    });

    const aiText = (response.text || '').trim();
    if (aiText) {
      return {
        ...baseResponse,
        ai_available: true,
        model: MODEL_NAME,
        answer: aiText,
      };
    }
  } catch {
    // Clean deterministic fallback if Gemini upstream is unavailable
  }

  return baseResponse;
}

// Preserve backward-compatible export used by /api/ai/assist
export async function runForensicAssistantQuery(user, query, options = {}) {
  return runDatabaseAssistantQuery(user, query, options);
}
