import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const BASE_DIR = __dirname;
export const EVIDENCE_UPLOAD_DIR = path.join(BASE_DIR, 'static', 'uploads', 'evidence');
export const DOCUMENT_UPLOAD_DIR = path.join(BASE_DIR, 'uploads', 'documents');
export const DATA_DIR = path.join(BASE_DIR, 'data');
export const SNAPSHOT_FILE = path.join(DATA_DIR, 'sentineldb_snapshot.json');
export const MAX_DOCUMENT_UPLOAD_MB = Math.max(1, Number(process.env.SENTINELDB_MAX_UPLOAD_MB || 16));
export const MAX_DOCUMENT_UPLOAD_BYTES = MAX_DOCUMENT_UPLOAD_MB * 1024 * 1024;
export const ALLOWED_DOCUMENT_EXTENSIONS = new Set([
  '.pdf',
  '.doc',
  '.docx',
  '.txt',
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
]);
export const RECENT_SQL_STREAM = [];

export function recordSql(label, sql, elapsedMs, rowCount) {
  RECENT_SQL_STREAM.unshift({
    label,
    sql: String(sql).replace(/\s+/g, ' ').trim(),
    raw_sql: String(sql).trim(),
    elapsed_ms: Number(elapsedMs.toFixed(3)),
    row_count: rowCount,
    timestamp: new Date().toTimeString().slice(0, 8),
  });
  if (RECENT_SQL_STREAM.length > 15) {
    RECENT_SQL_STREAM.length = 15;
  }
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(storedHash, password) {
  if (!storedHash || !password) return false;
  if (storedHash.startsWith('scrypt:')) {
    const parts = storedHash.split(':');
    if (parts.length !== 3) return false;
    const [, salt, hex] = parts;
    const derived = crypto.scryptSync(String(password), salt, 32);
    const expected = Buffer.from(hex, 'hex');
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }
  return false;
}

export function daysAgo(days) {
  const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

export function nowTimestamp() {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

// ============================================================================
// Pure Node.js Forensic Sample PNG Generator (Zero native dependencies)
// ============================================================================
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function createForensicPng(filepath, accentRgb) {
  const width = 480;
  const height = 280;
  const raw = Buffer.alloc((1 + width * 3) * height);

  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 3);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x++) {
      let r = 14;
      let g = 17;
      let b = 23;

      if (y < 38) {
        r = 18; g = 22; b = 30;
      } else if (y < 42) {
        [r, g, b] = accentRgb;
      } else if (y >= height - 22) {
        r = 18; g = 22; b = 30;
      } else if (x >= 16 && x <= width - 16 && y >= 52 && y <= height - 32) {
        r = 11; g = 13; b = 18;
        if (x % 40 === 0 || y % 30 === 0) {
          r = 28; g = 34; b = 46;
        }
        const inReticleBorder =
          ((x >= 44 && x <= 210 && (y === 82 || y === 83 || y === 198 || y === 199)) ||
           (y >= 82 && y <= 199 && (x === 44 || x === 45 || x === 209 || x === 210)));
        if (inReticleBorder) {
          [r, g, b] = accentRgb;
        } else if (x >= 44 && x <= 145 && y >= 68 && y <= 82) {
          [r, g, b] = accentRgb;
        }
        if (x >= 228 && x <= width - 28 && y >= 72 && y <= height - 48) {
          r = 22; g = 26; b = 36;
          if (x === 228 || x === width - 28 || y === 72 || y === height - 48) {
            r = 52; g = 60; b = 78;
          } else if (x >= 242 && x <= width - 46 && (y % 18 >= 4 && y % 18 <= 9) && y >= 86 && y <= 190) {
            r = y < 104 ? 220 : 148;
            g = y < 104 ? 38 : 163;
            b = y < 104 ? 38 : 184;
          }
        }
      }

      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw);
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const pngBuf = Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);

  fs.mkdirSync(path.dirname(filepath), { recursive: true });
  fs.writeFileSync(filepath, pngBuf);
  const sha256 = crypto.createHash('sha256').update(pngBuf).digest('hex');
  const sizeKb = Number((pngBuf.length / 1024.0).toFixed(2));
  return { sha256, sizeKb };
}

// ============================================================================
// File Content & Magic-Byte Validation + Deterministic Document Analysis
// ============================================================================
export function validateUploadedFileContent(buffer, ext, allowedSet = ALLOWED_DOCUMENT_EXTENSIONS) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new Error('Uploaded file is empty.');
  }
  const normalizedExt = String(ext || '').toLowerCase();
  if (!allowedSet.has(normalizedExt)) {
    throw new Error(`Unsupported file extension '${normalizedExt}'. Allowed: ${Array.from(allowedSet).sort().join(', ')}`);
  }

  // Reject executable magic signatures regardless of extension
  const isMzExe = buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
  const isElfExe = buffer.length >= 4 && buffer[0] === 0x7f && buffer[1] === 0x45 && buffer[2] === 0x4c && buffer[3] === 0x46;
  const isMachO = buffer.length >= 4 && (
    (buffer[0] === 0xcf && buffer[1] === 0xfa && buffer[2] === 0xed && buffer[3] === 0xfe) ||
    (buffer[0] === 0xfe && buffer[1] === 0xed && buffer[2] === 0xfa && buffer[3] === 0xce)
  );
  if (isMzExe || isElfExe || isMachO) {
    throw new Error('Executable binary content is strictly prohibited.');
  }

  if (normalizedExt === '.pdf') {
    const head = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
    if (!head.includes('%PDF-')) {
      throw new Error('File content does not match PDF signature (%PDF-).');
    }
    return 'application/pdf';
  }

  if (normalizedExt === '.png') {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    if (buffer.length < 24 || !buffer.subarray(0, 8).equals(sig)) {
      throw new Error('File content does not match PNG signature.');
    }
    return 'image/png';
  }

  if (normalizedExt === '.jpg' || normalizedExt === '.jpeg') {
    if (buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
      throw new Error('File content does not match JPEG signature.');
    }
    return 'image/jpeg';
  }

  if (normalizedExt === '.webp') {
    if (
      buffer.length < 12 ||
      buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
      buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
    ) {
      throw new Error('File content does not match WEBP RIFF container signature.');
    }
    return 'image/webp';
  }

  if (normalizedExt === '.doc') {
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const headStr = buffer.subarray(0, Math.min(16, buffer.length)).toString('utf8');
    const isOle = buffer.length >= 8 && buffer.subarray(0, 8).equals(ole);
    const isRtf = headStr.startsWith('{\\rtf');
    const isXmlWord = headStr.trimStart().startsWith('<?xml');
    if (!isOle && !isRtf && !isXmlWord) {
      throw new Error('File content does not match legacy DOC/RTF signature.');
    }
    return 'application/msword';
  }

  if (normalizedExt === '.docx') {
    const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && (buffer[2] === 0x03 || buffer[2] === 0x05);
    if (!isZip) {
      throw new Error('File content does not match DOCX OpenXML archive signature.');
    }
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }

  if (normalizedExt === '.txt') {
    if (buffer.includes(0x00)) {
      throw new Error('Binary NUL bytes detected inside plain text document.');
    }
    const sample = buffer.subarray(0, Math.min(4096, buffer.length));
    let nonPrintable = 0;
    for (let i = 0; i < sample.length; i++) {
      const b = sample[i];
      if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
        nonPrintable++;
      }
    }
    if (sample.length > 0 && nonPrintable / sample.length > 0.1) {
      throw new Error('File content contains too many binary control characters for .txt format.');
    }
    return 'text/plain';
  }

  return 'application/octet-stream';
}

function decodeXmlEntities(str) {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

function extractTextFromZipDocx(buffer) {
  // Parse ZIP local file headers to locate word/document.xml
  let offset = 0;
  while (offset + 30 <= buffer.length) {
    const sig = buffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const compression = buffer.readUInt16LE(offset + 8);
    const compSize = buffer.readUInt32LE(offset + 18);
    const nameLen = buffer.readUInt16LE(offset + 26);
    const extraLen = buffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const fileName = buffer.subarray(nameStart, nameStart + nameLen).toString('utf8');
    if (compSize > 0 && dataStart + compSize <= buffer.length) {
      if (fileName === 'word/document.xml') {
        const compSlice = buffer.subarray(dataStart, dataStart + compSize);
        let xmlBuf = compSlice;
        if (compression === 8) {
          xmlBuf = zlib.inflateRawSync(compSlice);
        }
        const xmlText = xmlBuf
          .toString('utf8')
          .replace(/<\/w:p>/g, '\n')
          .replace(/<w:tab\/>/g, '\t')
          .replace(/<[^>]+>/g, ' ')
          .replace(/[ \t]+/g, ' ')
          .replace(/\n\s+/g, '\n')
          .trim();
        return decodeXmlEntities(xmlText);
      }
      offset = dataStart + compSize;
    } else {
      break;
    }
  }
  // Fallback: scan for ASCII strings if data descriptors were used
  return '';
}

function extractTextFromPdf(buffer) {
  const latin = buffer.toString('latin1');
  const pageMatches = latin.match(/\/Type\s*\/Page\b/g);
  const pageCount = pageMatches ? pageMatches.length : 1;

  const chunks = [];
  // Extract uncompressed literal strings inside (...) near Tj / TJ operators
  const streamRegex = /stream\r?\n([\s\S]*?)endstream/g;
  let sm;
  while ((sm = streamRegex.exec(latin)) !== null && chunks.join(' ').length < 24000) {
    let content = sm[1];
    try {
      const inflated = zlib.inflateSync(Buffer.from(content, 'latin1'));
      content = inflated.toString('latin1');
    } catch {
      // Stream may already be uncompressed text or another filter
    }
    const textMatches = content.match(/\(([^()\\]{2,200})\)\s*(?:Tj|'|")/g) || [];
    for (const tm of textMatches) {
      const inner = tm.replace(/^\(/, '').replace(/\)\s*(?:Tj|'|")$/, '');
      const clean = inner.replace(/[^\x20-\x7E]/g, ' ').trim();
      if (clean.length >= 2) chunks.push(clean);
    }
    const tjArrayMatches = content.match(/\[([\s\S]{2,500}?)\]\s*TJ/g) || [];
    for (const arr of tjArrayMatches) {
      const innerParts = arr.match(/\(([^()\\]{1,120})\)/g) || [];
      const joined = innerParts.map((p) => p.slice(1, -1).replace(/[^\x20-\x7E]/g, '')).join('');
      if (joined.trim().length >= 2) chunks.push(joined.trim());
    }
  }

  // Also grab direct parenthesized text if stream filters were absent
  if (chunks.length === 0) {
    const direct = latin.match(/\(([A-Za-z0-9 ,.;:/\-@#()]{6,180})\)/g) || [];
    for (const d of direct.slice(0, 60)) {
      chunks.push(d.slice(1, -1));
    }
  }

  const versionMatch = /^%PDF-(\d\.\d)/.exec(latin);
  return {
    text: chunks.join(' ').replace(/\s+/g, ' ').trim(),
    pdfVersion: versionMatch ? versionMatch[1] : '1.x',
    pageCount,
  };
}

function parseImageMetadata(buffer, ext) {
  try {
    if (ext === '.png' && buffer.length >= 24) {
      return {
        format: 'PNG',
        width: buffer.readUInt32BE(16),
        height: buffer.readUInt32BE(20),
        bit_depth: buffer[24],
      };
    }
    if ((ext === '.jpg' || ext === '.jpeg') && buffer.length > 4) {
      let i = 2;
      while (i + 9 < buffer.length) {
        if (buffer[i] !== 0xff) break;
        const marker = buffer[i + 1];
        const segLen = buffer.readUInt16BE(i + 2);
        if (marker === 0xc0 || marker === 0xc2) {
          return {
            format: 'JPEG',
            height: buffer.readUInt16BE(i + 5),
            width: buffer.readUInt16BE(i + 7),
          };
        }
        if (segLen < 2) break;
        i += 2 + segLen;
      }
      return { format: 'JPEG' };
    }
    if (ext === '.webp') {
      return { format: 'WEBP' };
    }
  } catch {
    return { format: ext.replace('.', '').toUpperCase() };
  }
  return {};
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'that', 'with', 'this', 'from', 'have', 'were', 'been',
  'was', 'are', 'not', 'but', 'into', 'under', 'about', 'after', 'before',
  'between', 'which', 'their', 'there', 'they', 'them', 'when', 'where',
  'what', 'also', 'than', 'then', 'only', 'such', 'upon', 'will', 'would',
  'could', 'should', 'during', 'through', 'using', 'report', 'case', 'document',
]);

export function analyzeDocumentBuffer(docRecord, buffer) {
  const ext = String(docRecord.file_extension || path.extname(docRecord.original_filename || '')).toLowerCase();
  let extractedText = '';
  const technicalMetadata = {
    original_filename: docRecord.original_filename,
    file_extension: ext,
    mime_type: docRecord.mime_type,
    file_size_bytes: docRecord.file_size_bytes,
    file_size_kb: docRecord.file_size_kb,
    sha256_hash: docRecord.sha256_hash,
  };

  if (ext === '.txt') {
    extractedText = buffer.toString('utf8').replace(/\r\n/g, '\n').trim();
  } else if (ext === '.docx') {
    extractedText = extractTextFromZipDocx(buffer);
    technicalMetadata.container = 'OpenXML ZIP Archive';
  } else if (ext === '.doc') {
    const head = buffer.subarray(0, 16).toString('utf8');
    if (head.startsWith('{\\rtf')) {
      extractedText = buffer.toString('utf8').replace(/\\[a-z]+\d*\s?/gi, ' ').replace(/[{}]/g, ' ').replace(/\s+/g, ' ').trim();
    } else {
      const asciiRuns = buffer.toString('latin1').match(/[A-Za-z0-9 ,.;:/\-@#()]{6,}/g) || [];
      extractedText = asciiRuns.slice(0, 120).join(' ').replace(/\s+/g, ' ').trim();
    }
    technicalMetadata.container = 'Legacy Word Document';
  } else if (ext === '.pdf') {
    const pdfInfo = extractTextFromPdf(buffer);
    extractedText = pdfInfo.text;
    technicalMetadata.pdf_version = pdfInfo.pdfVersion;
    technicalMetadata.estimated_pages = pdfInfo.pageCount;
  } else if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    const imgMeta = parseImageMetadata(buffer, ext);
    Object.assign(technicalMetadata, imgMeta);
    extractedText = `Visual raster exhibit (${imgMeta.format || ext.toUpperCase()}${imgMeta.width ? `, ${imgMeta.width}x${imgMeta.height}px` : ''}). Deterministic parser extracted container metadata; optical character recognition (OCR) requires an external vision model.`;
  }

  const trimmedText = extractedText.slice(0, 12000);
  const words = trimmedText.match(/[A-Za-z0-9_-]{3,}/g) || [];
  const lines = trimmedText ? trimmedText.split(/\n+/).length : 0;

  // Keyword frequency
  const freq = new Map();
  for (const rawW of words) {
    const w = rawW.toLowerCase();
    if (STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    freq.set(w, (freq.get(w) || 0) + 1);
  }
  const keywords = Array.from(freq.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([term, count]) => ({ term, count }));

  // Entities & Forensic Identifiers
  const emails = Array.from(new Set(trimmedText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g) || [])).slice(0, 10);
  const phones = Array.from(new Set(trimmedText.match(/(?:\+?\d{1,3}[-\s]?)?\d{5}[-\s]?\d{5}/g) || [])).slice(0, 10);
  const ips = Array.from(new Set(trimmedText.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || [])).slice(0, 10);
  const badges = Array.from(new Set(trimmedText.match(/\bBDG-\d{3,6}\b/gi) || [])).slice(0, 10);
  const amounts = Array.from(new Set(trimmedText.match(/(?:₹|Rs\.?|INR|USD|\$|BTC)\s?\d+(?:[.,]\d+)?(?:\s?[A-Za-z]{1,4})?/gi) || [])).slice(0, 10);
  const namedEntities = Array.from(new Set(trimmedText.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}\b/g) || [])).slice(0, 12);

  // Dates & Statutory / Case References
  const dates = Array.from(
    new Set(
      trimmedText.match(
        /\b(?:\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?|\d{2}\/\d{2}\/\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4})\b/gi
      ) || []
    )
  ).slice(0, 10);
  const firRefs = Array.from(new Set(trimmedText.match(/\bFIR-\d{4}-\d{3,5}\b/gi) || []));
  const legalRefs = Array.from(
    new Set(trimmedText.match(/\b(?:IPC|BNS|IT Act|CrPC|BNSS)\s*(?:Sec\.?|Section)?\s*\d+(?:\([A-Za-z0-9]+\))?/gi) || [])
  );

  // Classification
  const lower = `${docRecord.original_filename} ${trimmedText}`.toLowerCase();
  let classification = 'General Case Attachment';
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    classification = 'Photographic / Visual Exhibit';
  } else if (/ransomware|malware|vpn|ip|packet|firewall|telemetry|sim-swap|crypto/.test(lower)) {
    classification = 'Digital & Cyber Forensics Telemetry';
  } else if (/wire|transfer|bank|invoice|fraud|ledger|payment|account|btc/.test(lower)) {
    classification = 'Financial & Wire Fraud Record';
  } else if (/witness|statement|testimony|deposition|affidavit|complainant/.test(lower)) {
    classification = 'Witness / Victim Statement';
  } else if (/fir-|charge sheet|warrant|forensic|autopsy|ballistics|custody/.test(lower)) {
    classification = 'Official Investigation & Forensic Dossier';
  }

  // Summary
  let summary = '';
  if (['.jpg', '.jpeg', '.png', '.webp'].includes(ext)) {
    summary = extractedText;
  } else if (trimmedText.length > 0) {
    const sentences = trimmedText.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 15);
    if (sentences.length > 0) {
      summary = sentences.slice(0, 3).join(' ').slice(0, 460);
    } else {
      summary = trimmedText.slice(0, 420);
    }
    if (trimmedText.length > summary.length) summary += '…';
  } else {
    summary = `No selectable plain text stream detected inside ${docRecord.original_filename}. File container metadata and SHA-256 digest were verified successfully.`;
  }

  return {
    analysis_engine: 'Deterministic Forensic Extractor (Metadata, Text & Pattern Engine)',
    ai_available: false,
    classification,
    summary,
    extracted_text: trimmedText,
    metrics: {
      word_count: words.length,
      char_count: trimmedText.length,
      line_count: lines,
    },
    keywords,
    entities: {
      emails,
      phones,
      ip_addresses: ips,
      badges,
      monetary_amounts: amounts,
      named_entities: namedEntities,
    },
    dates_and_references: {
      dates,
      fir_references: firRefs,
      legal_sections: legalRefs,
    },
    technical_metadata: technicalMetadata,
    analyzed_at: nowTimestamp(),
  };
}

// ============================================================================
// Table Registry (9 Original 3NF Tables + 10th Documents Table)
// ============================================================================
export const TABLE_REGISTRY = {
  users: {
    pk: 'user_id',
    order_by: 'user_id ASC',
    columns: [
      { name: 'user_id', type: 'integer', pk: true, editable: false },
      { name: 'full_name', type: 'text', required: true },
      { name: 'email', type: 'email', required: true },
      { name: 'phone', type: 'text', required: true },
      { name: 'password_hash', type: 'password', required: true, label: 'Password / Hash' },
      { name: 'role', type: 'enum', options: ['citizen', 'officer', 'admin'], required: true },
      { name: 'is_verified', type: 'boolean', options: [1, 0], required: true, default: 1 },
      { name: 'created_at', type: 'datetime', editable: false },
    ],
  },
  police_stations: {
    pk: 'station_id',
    order_by: 'station_id ASC',
    columns: [
      { name: 'station_id', type: 'integer', pk: true, editable: false },
      { name: 'station_name', type: 'text', required: true },
      { name: 'jurisdiction_area', type: 'text', required: true },
      { name: 'latitude', type: 'real', required: true },
      { name: 'longitude', type: 'real', required: true },
      { name: 'contact_number', type: 'text', required: true },
      { name: 'city', type: 'text', required: true },
    ],
  },
  officers: {
    pk: 'officer_id',
    order_by: 'officer_id ASC',
    columns: [
      { name: 'officer_id', type: 'integer', pk: true, editable: false },
      { name: 'user_id', type: 'fk', fk_table: 'users', required: true },
      { name: 'badge_number', type: 'text', required: true },
      { name: 'rank', type: 'text', required: true },
      { name: 'specialization', type: 'text', required: true },
      { name: 'station_id', type: 'fk', fk_table: 'police_stations', required: true },
      { name: 'active_case_count', type: 'integer', required: true, default: 0 },
    ],
  },
  crime_categories: {
    pk: 'category_id',
    order_by: 'category_id ASC',
    columns: [
      { name: 'category_id', type: 'integer', pk: true, editable: false },
      { name: 'category_name', type: 'text', required: true },
      { name: 'ipc_bns_section', type: 'text', required: true },
      { name: 'severity_level', type: 'enum', options: ['Low', 'Medium', 'High', 'Critical'], required: true },
      { name: 'sla_hours', type: 'integer', required: true },
    ],
  },
  crime_reports: {
    pk: 'report_id',
    order_by: 'report_id DESC',
    columns: [
      { name: 'report_id', type: 'integer', pk: true, editable: false },
      { name: 'fir_number', type: 'text', required: true },
      { name: 'reporter_id', type: 'fk', fk_table: 'users', required: true },
      { name: 'category_id', type: 'fk', fk_table: 'crime_categories', required: true },
      { name: 'station_id', type: 'fk', fk_table: 'police_stations', required: true },
      { name: 'assigned_officer_id', type: 'fk', fk_table: 'officers', nullable: true, required: false },
      { name: 'title', type: 'text', required: true },
      { name: 'description', type: 'textarea', required: true },
      { name: 'incident_date', type: 'datetime', required: true },
      { name: 'location_address', type: 'text', required: true },
      { name: 'latitude', type: 'real', nullable: true },
      { name: 'longitude', type: 'real', nullable: true },
      { name: 'is_anonymous', type: 'boolean', options: [0, 1], required: true, default: 0 },
      { name: 'priority_score', type: 'integer', required: true, default: 50 },
      {
        name: 'status',
        type: 'enum',
        options: ['Pending', 'Assigned', 'Under Investigation', 'Charge Sheet Filed', 'Resolved', 'Closed'],
        required: true,
        default: 'Pending',
      },
      { name: 'created_at', type: 'datetime', editable: false },
      { name: 'updated_at', type: 'datetime', editable: false },
    ],
  },
  suspects_and_witnesses: {
    pk: 'person_id',
    order_by: 'person_id DESC',
    columns: [
      { name: 'person_id', type: 'integer', pk: true, editable: false },
      { name: 'report_id', type: 'fk', fk_table: 'crime_reports', required: true },
      { name: 'person_type', type: 'enum', options: ['Suspect', 'Witness', 'Victim'], required: true },
      { name: 'full_name', type: 'text', required: true },
      { name: 'age', type: 'integer', nullable: true },
      { name: 'gender', type: 'text', nullable: true },
      { name: 'identifying_marks', type: 'text', nullable: true },
      { name: 'statement_or_notes', type: 'textarea', nullable: true },
      { name: 'custody_status', type: 'enum', options: ['At Large', 'Detained', 'Cleared', 'N/A'], required: true, default: 'N/A' },
      { name: 'added_at', type: 'datetime', editable: false },
    ],
  },
  evidence: {
    pk: 'evidence_id',
    order_by: 'evidence_id DESC',
    columns: [
      { name: 'evidence_id', type: 'integer', pk: true, editable: false },
      { name: 'report_id', type: 'fk', fk_table: 'crime_reports', required: true },
      { name: 'uploaded_by_user_id', type: 'fk', fk_table: 'users', required: true },
      {
        name: 'evidence_type',
        type: 'enum',
        options: ['Crime Scene Photo', 'CCTV Footage', 'Document', 'Forensic Report', 'Witness Statement'],
        required: true,
      },
      { name: 'title', type: 'text', required: true },
      { name: 'description', type: 'textarea', nullable: true },
      { name: 'file_path', type: 'text', required: true },
      { name: 'original_filename', type: 'text', required: true },
      { name: 'file_size_kb', type: 'real', required: true, default: 0 },
      { name: 'mime_type', type: 'text', required: true, default: 'application/octet-stream' },
      { name: 'sha256_hash', type: 'text', required: true },
      { name: 'collected_at', type: 'datetime', editable: false },
    ],
  },
  chain_of_custody_logs: {
    pk: 'custody_id',
    order_by: 'custody_id DESC',
    columns: [
      { name: 'custody_id', type: 'integer', pk: true, editable: false },
      { name: 'evidence_id', type: 'fk', fk_table: 'evidence', required: true },
      { name: 'handled_by_officer_id', type: 'fk', fk_table: 'officers', nullable: true },
      {
        name: 'action',
        type: 'enum',
        options: ['Collected', 'Uploaded', 'Verified', 'Transferred to Lab', 'Transferred to Laboratory', 'Received from Laboratory', 'Archived'],
        required: true,
      },
      { name: 'previous_custodian', type: 'text', nullable: true },
      { name: 'new_custodian', type: 'text', nullable: true },
      { name: 'remarks', type: 'textarea', nullable: true },
      { name: 'logged_at', type: 'datetime', editable: false },
    ],
  },
  investigation_logs: {
    pk: 'log_id',
    order_by: 'log_id DESC',
    columns: [
      { name: 'log_id', type: 'integer', pk: true, editable: false },
      { name: 'report_id', type: 'fk', fk_table: 'crime_reports', required: true },
      { name: 'officer_id', type: 'fk', fk_table: 'officers', nullable: true },
      { name: 'previous_status', type: 'text', nullable: true },
      { name: 'new_status', type: 'text', required: true },
      { name: 'action_taken', type: 'text', required: true },
      { name: 'remarks', type: 'textarea', nullable: true },
      { name: 'updated_at', type: 'datetime', editable: false },
    ],
  },
  documents: {
    pk: 'document_id',
    order_by: 'document_id DESC',
    columns: [
      { name: 'document_id', type: 'integer', pk: true, editable: false },
      { name: 'uploader_id', type: 'fk', fk_table: 'users', required: true },
      { name: 'crime_report_id', type: 'fk', fk_table: 'crime_reports', nullable: true, required: false },
      { name: 'linked_evidence_id', type: 'fk', fk_table: 'evidence', nullable: true, required: false },
      { name: 'original_filename', type: 'text', required: true },
      { name: 'stored_filename', type: 'text', required: true },
      { name: 'file_extension', type: 'text', required: true },
      { name: 'mime_type', type: 'text', required: true },
      { name: 'file_size_bytes', type: 'integer', required: true, default: 0 },
      { name: 'file_size_kb', type: 'real', required: true, default: 0 },
      { name: 'sha256_hash', type: 'text', required: true },
      { name: 'verification_status', type: 'enum', options: ['Verified', 'Modified', 'Missing', 'Pending'], required: true, default: 'Verified' },
      { name: 'document_category', type: 'text', nullable: true },
      { name: 'extracted_summary', type: 'textarea', nullable: true },
      { name: 'extracted_text', type: 'textarea', nullable: true },
      { name: 'analysis_json', type: 'textarea', nullable: true },
      { name: 'analyzed_at', type: 'datetime', nullable: true },
      { name: 'created_at', type: 'datetime', editable: false },
      { name: 'updated_at', type: 'datetime', editable: false },
    ],
  },
};

// ============================================================================
// Relational 3NF Store + Operational Stores + Atomic Snapshot Persistence
// ============================================================================
export const dbStore = {
  police_stations: [],
  crime_categories: [],
  users: [],
  officers: [],
  crime_reports: [],
  suspects_and_witnesses: [],
  evidence: [],
  chain_of_custody_logs: [],
  investigation_logs: [],
  documents: [],
  notifications: [],
  audit_events: [],
  investigation_tasks: [],
  failed_logins: [],
  sla_escalations: [],
  system_settings: {
    max_upload_mb: MAX_DOCUMENT_UPLOAD_MB,
    sla_warning_threshold_pct: 75,
    duplicate_similarity_threshold: 0.42,
    allow_anonymous_reporting: true,
    require_verification_badge: true,
    updated_at: null,
  },
  sequences: {
    police_stations: 0,
    crime_categories: 0,
    users: 0,
    officers: 0,
    crime_reports: 0,
    suspects_and_witnesses: 0,
    evidence: 0,
    chain_of_custody_logs: 0,
    investigation_logs: 0,
    documents: 0,
    notifications: 0,
    audit_events: 0,
    investigation_tasks: 0,
    failed_logins: 0,
    sla_escalations: 0,
  },
};

let initialized = false;
let lastPersistedAt = null;
let persistenceMode = 'snapshot';

export function nextId(tableName) {
  dbStore.sequences[tableName] = (dbStore.sequences[tableName] || 0) + 1;
  return dbStore.sequences[tableName];
}

export function persistDatabase() {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${SNAPSHOT_FILE}.tmp`;
    const payload = {
      version: 2,
      saved_at: nowTimestamp(),
      engine: 'SentinelDB 3NF Relational Store + Atomic JSON Snapshot',
      data: dbStore,
    };
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, SNAPSHOT_FILE);
    lastPersistedAt = payload.saved_at;
    persistenceMode = 'snapshot';
    return true;
  } catch (err) {
    persistenceMode = `fallback (${err.message})`;
    return false;
  }
}

export function getPersistenceStatus() {
  return {
    mode: persistenceMode,
    snapshot_exists: fs.existsSync(SNAPSHOT_FILE),
    snapshot_size_kb: fs.existsSync(SNAPSHOT_FILE)
      ? Number((fs.statSync(SNAPSHOT_FILE).size / 1024).toFixed(2))
      : 0,
    last_persisted_at: lastPersistedAt,
    note: 'Relational records execute in memory and persist atomically to a server snapshot across restarts.',
  };
}

export function addAuditEvent({
  actorUserId = null,
  actorName = 'System',
  actorRole = 'system',
  eventCategory = 'system',
  action,
  entityType = null,
  entityId = null,
  summary,
  details = null,
  ipAddress = null,
  createdAt = null,
}) {
  const row = {
    audit_id: nextId('audit_events'),
    actor_user_id: actorUserId,
    actor_name: actorName,
    actor_role: actorRole,
    event_category: eventCategory,
    action,
    entity_type: entityType,
    entity_id: entityId,
    summary,
    details_json: details ? JSON.stringify(details) : null,
    ip_address: ipAddress,
    created_at: createdAt || nowTimestamp(),
  };
  dbStore.audit_events.unshift(row);
  if (dbStore.audit_events.length > 400) {
    dbStore.audit_events.length = 400;
  }
  return row;
}

export function recordFailedLogin(email, ipAddress, reason = 'Invalid credentials') {
  const row = {
    attempt_id: nextId('failed_logins'),
    email: String(email || '').slice(0, 120),
    ip_address: String(ipAddress || 'unknown').slice(0, 64),
    reason: String(reason).slice(0, 160),
    attempted_at: nowTimestamp(),
  };
  dbStore.failed_logins.unshift(row);
  if (dbStore.failed_logins.length > 200) {
    dbStore.failed_logins.length = 200;
  }
  addAuditEvent({
    actorUserId: null,
    actorName: email || 'Unknown',
    actorRole: 'anonymous',
    eventCategory: 'auth',
    action: 'FAILED_LOGIN',
    entityType: 'users',
    summary: `Failed authentication attempt for ${email || 'unspecified email'} (${reason})`,
    ipAddress,
  });
  persistDatabase();
  return row;
}

export function addNotification({
  category = 'system',
  severity = 'info',
  title,
  message,
  targetRole = 'all',
  recipientUserId = null,
  relatedReportId = null,
  relatedDocumentId = null,
  createdAt = null,
}) {
  const item = {
    notification_id: nextId('notifications'),
    category,
    severity,
    title,
    message,
    target_role: targetRole,
    recipient_user_id: recipientUserId,
    related_report_id: relatedReportId,
    related_document_id: relatedDocumentId,
    read_by_user_ids: [],
    dismissed_by_user_ids: [],
    created_at: createdAt || nowTimestamp(),
  };
  dbStore.notifications.unshift(item);
  if (dbStore.notifications.length > 80) {
    dbStore.notifications.length = 80;
  }
  return item;
}

export function getNotificationsForUser(user) {
  if (!user) return [];
  const uid = user.user_id;
  const role = user.role;
  const userReportIds = new Set(
    dbStore.crime_reports
      .filter((r) => (role === 'citizen' ? r.reporter_id === uid : role === 'officer' ? r.assigned_officer_id === user.officer_id : true))
      .map((r) => r.report_id)
  );

  return dbStore.notifications
    .filter((n) => {
      if (n.dismissed_by_user_ids.includes(uid)) return false;
      if (n.recipient_user_id !== null) return n.recipient_user_id === uid;
      if (role === 'admin') return n.target_role === 'all' || n.target_role === 'admin' || n.target_role === 'staff';
      if (role === 'officer') {
        if (n.target_role === 'all' || n.target_role === 'officer' || n.target_role === 'staff') {
          if (n.related_report_id && !userReportIds.has(n.related_report_id) && n.category !== 'fir' && n.category !== 'sla') {
            return false;
          }
          return true;
        }
        return false;
      }
      if (role === 'citizen') {
        if (n.target_role === 'citizen') {
          return !n.related_report_id || userReportIds.has(n.related_report_id);
        }
        return false;
      }
      return false;
    })
    .map((n) => ({
      notification_id: n.notification_id,
      category: n.category,
      severity: n.severity,
      title: n.title,
      message: n.message,
      related_report_id: n.related_report_id,
      related_document_id: n.related_document_id,
      is_read: n.read_by_user_ids.includes(uid),
      created_at: n.created_at,
    }));
}

// Trigger simulation: trg_audit_case_updates, trg_increment_officer_load, trg_decrement_officer_load
export function applyReportUpdateWithTriggers(report, nextStatus, nextOfficerId, customTimestamp = null) {
  const oldStatus = report.status;
  const oldOfficer = report.assigned_officer_id;
  const statusChanged = oldStatus !== nextStatus;
  const officerChanged = oldOfficer !== nextOfficerId;

  if (!statusChanged && !officerChanged) return;

  const ts = customTimestamp || nowTimestamp();
  const isClosed = (s) => s === 'Resolved' || s === 'Closed';

  // trg_increment_officer_load
  if (
    nextOfficerId !== null &&
    !isClosed(nextStatus) &&
    (oldOfficer === null || oldOfficer !== nextOfficerId || isClosed(oldStatus))
  ) {
    const incOff = dbStore.officers.find((o) => o.officer_id === nextOfficerId);
    if (incOff) incOff.active_case_count += 1;
  }

  // trg_decrement_officer_load
  if (
    oldOfficer !== null &&
    !isClosed(oldStatus) &&
    (isClosed(nextStatus) || nextOfficerId === null || nextOfficerId !== oldOfficer)
  ) {
    const decOff = dbStore.officers.find((o) => o.officer_id === oldOfficer);
    if (decOff) decOff.active_case_count = Math.max(0, decOff.active_case_count - 1);
  }

  // trg_audit_case_updates
  let actionTaken = 'Status Transition';
  if (officerChanged && !statusChanged) actionTaken = 'Officer Reassignment';
  else if (officerChanged && statusChanged) actionTaken = 'Officer Assigned & Status Updated';

  const remarks = officerChanged
    ? `Auto-logged by trg_audit_case_updates (officer_id ${oldOfficer ?? 'NULL'} -> ${nextOfficerId ?? 'NULL'})`
    : `Auto-logged by trg_audit_case_updates (${oldStatus} -> ${nextStatus})`;

  dbStore.investigation_logs.push({
    log_id: nextId('investigation_logs'),
    report_id: report.report_id,
    officer_id: nextOfficerId ?? oldOfficer ?? null,
    previous_status: oldStatus,
    new_status: nextStatus,
    action_taken: actionTaken,
    remarks,
    updated_at: ts,
  });

  report.status = nextStatus;
  report.assigned_officer_id = nextOfficerId;
  report.updated_at = ts;
}

// Trigger simulation: trg_evidence_custody_init
export function insertEvidenceWithTrigger(evData, customCustodyTimestamp = null) {
  const ev = {
    evidence_id: nextId('evidence'),
    report_id: Number(evData.report_id),
    uploaded_by_user_id: Number(evData.uploaded_by_user_id),
    evidence_type: evData.evidence_type,
    title: evData.title,
    description: evData.description ?? null,
    file_path: evData.file_path,
    original_filename: evData.original_filename,
    file_size_kb: Number(evData.file_size_kb || 0),
    mime_type: evData.mime_type || 'application/octet-stream',
    sha256_hash: evData.sha256_hash,
    collected_at: evData.collected_at || nowTimestamp(),
  };
  dbStore.evidence.push(ev);

  const report = dbStore.crime_reports.find((r) => r.report_id === ev.report_id);
  const uploaderUser = dbStore.users.find((u) => u.user_id === ev.uploaded_by_user_id);
  const uploaderOfficer = dbStore.officers.find((o) => o.user_id === ev.uploaded_by_user_id);
  const firstOfficer = dbStore.officers[0];
  const handlerOfficerId =
    (report && report.assigned_officer_id) ||
    (uploaderOfficer && uploaderOfficer.officer_id) ||
    (firstOfficer && firstOfficer.officer_id) ||
    null;
  const handlerObj = handlerOfficerId ? dbStore.officers.find((o) => o.officer_id === handlerOfficerId) : null;
  const handlerUser = handlerObj ? dbStore.users.find((u) => u.user_id === handlerObj.user_id) : null;

  dbStore.chain_of_custody_logs.push({
    custody_id: nextId('chain_of_custody_logs'),
    evidence_id: ev.evidence_id,
    handled_by_officer_id: handlerOfficerId,
    action: 'Uploaded',
    previous_custodian: uploaderUser ? uploaderUser.full_name : 'Complainant / Intake',
    new_custodian: handlerUser ? `${handlerUser.full_name} [${handlerObj.badge_number}]` : 'Precinct Evidence Locker',
    remarks: `Auto-initialized by trg_evidence_custody_init (SHA-256: ${String(ev.sha256_hash).slice(0, 16)}...)`,
    logged_at: customCustodyTimestamp || ev.collected_at,
  });

  return ev;
}

export function insertDocumentRecord(docData) {
  const ts = docData.created_at || nowTimestamp();
  const doc = {
    document_id: nextId('documents'),
    uploader_id: Number(docData.uploader_id),
    crime_report_id: docData.crime_report_id ? Number(docData.crime_report_id) : null,
    linked_evidence_id: docData.linked_evidence_id ? Number(docData.linked_evidence_id) : null,
    original_filename: docData.original_filename,
    stored_filename: docData.stored_filename,
    file_extension: docData.file_extension,
    mime_type: docData.mime_type,
    file_size_bytes: Number(docData.file_size_bytes || 0),
    file_size_kb: Number(docData.file_size_kb || 0),
    sha256_hash: docData.sha256_hash,
    verification_status: docData.verification_status || 'Verified',
    document_category: docData.document_category || null,
    extracted_summary: docData.extracted_summary || null,
    extracted_text: docData.extracted_text || null,
    analysis_json: docData.analysis_json || null,
    analyzed_at: docData.analyzed_at || null,
    created_at: ts,
    updated_at: docData.updated_at || ts,
  };
  dbStore.documents.push(doc);
  return doc;
}

function seedBaselineData() {
  // Reset all arrays cleanly
  for (const key of Object.keys(dbStore)) {
    if (Array.isArray(dbStore[key])) dbStore[key] = [];
  }
  for (const key of Object.keys(dbStore.sequences)) {
    dbStore.sequences[key] = 0;
  }

  // 1. Police Stations (4)
  dbStore.police_stations = [
    { station_id: 1, station_name: 'Central Metro Precinct', jurisdiction_area: 'Downtown Core & Financial District', latitude: 28.6139, longitude: 77.209, contact_number: '+91-11-2301-4400', city: 'Metro City' },
    { station_id: 2, station_name: 'Cyber & Tech Crime Unit', jurisdiction_area: 'Silicon Corridor & University Zone', latitude: 28.545, longitude: 77.1926, contact_number: '+91-11-2659-8800', city: 'Metro City' },
    { station_id: 3, station_name: 'Northgate Division Station', jurisdiction_area: 'Northgate Suburbs & Central Transit', latitude: 28.698, longitude: 77.215, contact_number: '+91-11-2765-3300', city: 'Metro City' },
    { station_id: 4, station_name: 'Harborview Maritime Precinct', jurisdiction_area: 'Port Terminal & East Waterfront', latitude: 28.582, longitude: 77.289, contact_number: '+91-11-2244-9100', city: 'Metro City' },
  ];
  dbStore.sequences.police_stations = 4;

  // 2. Crime Categories (7)
  dbStore.crime_categories = [
    { category_id: 1, category_name: 'Cybercrime', ipc_bns_section: 'IT Act Sec 66 / BNS 318', severity_level: 'Critical', sla_hours: 24 },
    { category_id: 2, category_name: 'Armed Robbery & Burglary', ipc_bns_section: 'BNS Sec 309 / 331', severity_level: 'High', sla_hours: 48 },
    { category_id: 3, category_name: 'Assault & Battery', ipc_bns_section: 'BNS Sec 115 / 118', severity_level: 'High', sla_hours: 48 },
    { category_id: 4, category_name: 'Financial Fraud', ipc_bns_section: 'BNS Sec 318 / 316', severity_level: 'Medium', sla_hours: 72 },
    { category_id: 5, category_name: 'Vehicle Theft', ipc_bns_section: 'BNS Sec 303(2)', severity_level: 'Medium', sla_hours: 72 },
    { category_id: 6, category_name: 'Vandalism & Property Damage', ipc_bns_section: 'BNS Sec 324', severity_level: 'Low', sla_hours: 96 },
    { category_id: 7, category_name: 'Missing Persons', ipc_bns_section: 'BNS Sec 137 / 140', severity_level: 'Critical', sla_hours: 12 },
  ];
  dbStore.sequences.crime_categories = 7;

  // 3. Users (17)
  const adminHash = hashPassword('Admin@123');
  const officerHash = hashPassword('Officer@123');
  const citizenHash = hashPassword('Citizen@123');

  dbStore.users = [
    { user_id: 1, full_name: 'Commissioner Vikram Rathore', email: 'v.rathore@sentineldb.gov', phone: '+91-98100-00001', password_hash: adminHash, role: 'admin', is_verified: 1, created_at: daysAgo(180) },
    { user_id: 2, full_name: 'Insp. Arjun Mehta', email: 'arjun.mehta@sentineldb.gov', phone: '+91-98100-10001', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(160) },
    { user_id: 3, full_name: 'Det. Ananya Sharma', email: 'ananya.sharma@sentineldb.gov', phone: '+91-98100-10002', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(155) },
    { user_id: 4, full_name: 'Det. Claire Chen', email: 'claire.chen@sentineldb.gov', phone: '+91-98100-10003', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(150) },
    { user_id: 5, full_name: 'Sgt. Elena Rostova', email: 'elena.rostova@sentineldb.gov', phone: '+91-98100-10004', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(140) },
    { user_id: 6, full_name: 'SI Kabir Deshmukh', email: 'kabir.deshmukh@sentineldb.gov', phone: '+91-98100-10005', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(130) },
    { user_id: 7, full_name: 'Insp. Rohan Verma', email: 'rohan.verma@sentineldb.gov', phone: '+91-98100-10006', password_hash: officerHash, role: 'officer', is_verified: 1, created_at: daysAgo(120) },
    { user_id: 8, full_name: 'Aarav Patel', email: 'aarav.patel@gmail.com', phone: '+91-98201-11001', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(90) },
    { user_id: 9, full_name: 'Priya Nair', email: 'priya.nair@gmail.com', phone: '+91-98201-11002', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(85) },
    { user_id: 10, full_name: 'Siddharth Malhotra', email: 'siddharth.m@outlook.com', phone: '+91-98201-11003', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(80) },
    { user_id: 11, full_name: 'Meera Krishnan', email: 'meera.k@yahoo.com', phone: '+91-98201-11004', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(75) },
    { user_id: 12, full_name: 'Devansh Gupta', email: 'devansh.gupta@gmail.com', phone: '+91-98201-11005', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(70) },
    { user_id: 13, full_name: 'Nisha Kulkarni', email: 'nisha.kulkarni@gmail.com', phone: '+91-98201-11006', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(60) },
    { user_id: 14, full_name: 'Raghavendra Rao', email: 'raghav.rao@proton.me', phone: '+91-98201-11007', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(55) },
    { user_id: 15, full_name: 'Tanya Sengupta', email: 'tanya.sengupta@gmail.com', phone: '+91-98201-11008', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(45) },
    { user_id: 16, full_name: 'Karanveer Singh', email: 'karanveer.s@gmail.com', phone: '+91-98201-11009', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(40) },
    { user_id: 17, full_name: 'Zoya Merchant', email: 'zoya.merchant@icloud.com', phone: '+91-98201-11010', password_hash: citizenHash, role: 'citizen', is_verified: 1, created_at: daysAgo(35) },
  ];
  dbStore.sequences.users = 17;

  // 4. Officers (6)
  dbStore.officers = [
    { officer_id: 1, user_id: 2, badge_number: 'BDG-1042', rank: 'Inspector', specialization: 'Violent & Organized Crime', station_id: 1, active_case_count: 0 },
    { officer_id: 2, user_id: 3, badge_number: 'BDG-2088', rank: 'Detective', specialization: 'Network & Ransomware Ops', station_id: 2, active_case_count: 0 },
    { officer_id: 3, user_id: 4, badge_number: 'BDG-3051', rank: 'Detective', specialization: 'Digital Forensics & Crypto', station_id: 2, active_case_count: 0 },
    { officer_id: 4, user_id: 5, badge_number: 'BDG-4019', rank: 'Sergeant', specialization: 'Vehicle & Transit Theft', station_id: 3, active_case_count: 0 },
    { officer_id: 5, user_id: 6, badge_number: 'BDG-5064', rank: 'Sub-Inspector', specialization: 'Maritime & Field Patrol', station_id: 4, active_case_count: 0 },
    { officer_id: 6, user_id: 7, badge_number: 'BDG-6012', rank: 'Inspector', specialization: 'Economic & Banking Crimes', station_id: 1, active_case_count: 0 },
  ];
  dbStore.sequences.officers = 6;

  // 5. Crime Reports (12)
  dbStore.crime_reports = [
    { report_id: 1, fir_number: 'FIR-2026-0101', reporter_id: 8, category_id: 1, station_id: 2, assigned_officer_id: null, title: 'Corporate Ransomware Intrusion on FinTech', description: 'Encrypted production ledger servers at ApexPay FinTech via compromised VPN gateway; ransom demand of 4.2 BTC received.', incident_date: daysAgo(29), location_address: 'Tower B, Silicon Corridor Tech Park', latitude: 28.5458, longitude: 77.1931, is_anonymous: 0, priority_score: 98, status: 'Pending', created_at: daysAgo(29), updated_at: daysAgo(29) },
    { report_id: 2, fir_number: 'FIR-2026-0102', reporter_id: 9, category_id: 2, station_id: 1, assigned_officer_id: null, title: 'Armed Jewelry Store Break-In at Meridian Plaza', description: 'Three masked individuals shattered display vaults after disabling perimeter alarm sensors; gold ornaments worth 85L stolen.', incident_date: daysAgo(27), location_address: '14 Meridian Plaza, Downtown Core', latitude: 28.6145, longitude: 77.2082, is_anonymous: 0, priority_score: 92, status: 'Pending', created_at: daysAgo(27), updated_at: daysAgo(27) },
    { report_id: 3, fir_number: 'FIR-2026-0103', reporter_id: 10, category_id: 4, station_id: 1, assigned_officer_id: null, title: 'Unauthorized Wire Transfer via Spoofed CFO Email', description: 'Business email compromise redirected vendor settlement invoice of 18.4L to an offshore mule account.', incident_date: daysAgo(25), location_address: '92 Financial District Avenue', latitude: 28.6122, longitude: 77.211, is_anonymous: 0, priority_score: 76, status: 'Pending', created_at: daysAgo(25), updated_at: daysAgo(25) },
    { report_id: 4, fir_number: 'FIR-2026-0104', reporter_id: 11, category_id: 5, station_id: 3, assigned_officer_id: null, title: 'Midnight SUV Theft from Northgate Commuter Lot', description: 'White Toyota Fortuner (DL-09-CX-4418) stolen between 00:30 and 02:15 using relay key amplification.', incident_date: daysAgo(23), location_address: 'Northgate Metro Parking Bay 4', latitude: 28.6984, longitude: 77.2155, is_anonymous: 0, priority_score: 68, status: 'Pending', created_at: daysAgo(23), updated_at: daysAgo(23) },
    { report_id: 5, fir_number: 'FIR-2026-0105', reporter_id: 12, category_id: 3, station_id: 4, assigned_officer_id: null, title: 'Dockside Warehouse Altercation & Aggravated Assault', description: 'Night-shift supervisor assaulted near Berth 7 cargo shed resulting in fractured clavicle; two suspects fled toward East Gate.', incident_date: daysAgo(20), location_address: 'Berth 7 Cargo Shed, Port Terminal', latitude: 28.5831, longitude: 77.2899, is_anonymous: 0, priority_score: 86, status: 'Pending', created_at: daysAgo(20), updated_at: daysAgo(20) },
    { report_id: 6, fir_number: 'FIR-2026-0106', reporter_id: 13, category_id: 6, station_id: 3, assigned_officer_id: null, title: 'Municipal Substation Boundary Wall Vandalism', description: 'Perimeter transformer housing and CCTV poles defaced and damaged overnight along Transit Corridor.', incident_date: daysAgo(18), location_address: 'Sector 9 Substation, Northgate', latitude: 28.6951, longitude: 77.2122, is_anonymous: 1, priority_score: 35, status: 'Pending', created_at: daysAgo(18), updated_at: daysAgo(18) },
    { report_id: 7, fir_number: 'FIR-2026-0107', reporter_id: 14, category_id: 1, station_id: 2, assigned_officer_id: null, title: 'SIM-Swap Identity Hijack & Crypto Wallet Drain', description: 'Mobile carrier SIM ported without authorization at 03:10; hardware 2FA bypassed and exchange holdings transferred.', incident_date: daysAgo(15), location_address: 'University Innovation Incubator, Block C', latitude: 28.5462, longitude: 77.1912, is_anonymous: 0, priority_score: 95, status: 'Pending', created_at: daysAgo(15), updated_at: daysAgo(15) },
    { report_id: 8, fir_number: 'FIR-2026-0108', reporter_id: 15, category_id: 2, station_id: 1, assigned_officer_id: null, title: 'Late-Night Commercial Warehouse Burglary', description: 'High-value server blades stolen from bonded electronics depot after cutting rear shutter padlock.', incident_date: daysAgo(14), location_address: 'Plot 21, Central Industrial Enclave', latitude: 28.6161, longitude: 77.2054, is_anonymous: 0, priority_score: 81, status: 'Pending', created_at: daysAgo(14), updated_at: daysAgo(14) },
    { report_id: 9, fir_number: 'FIR-2026-0109', reporter_id: 16, category_id: 7, station_id: 4, assigned_officer_id: null, title: 'Missing Ferry Commuter Last Seen at East Waterfront', description: 'Commuter aged 24 failed to disembark at Pier 3; personal backpack recovered near boarding ramp.', incident_date: daysAgo(11), location_address: 'Pier 3 Ferry Terminal, East Waterfront', latitude: 28.581, longitude: 77.2914, is_anonymous: 0, priority_score: 99, status: 'Pending', created_at: daysAgo(11), updated_at: daysAgo(11) },
    { report_id: 10, fir_number: 'FIR-2026-0110', reporter_id: 17, category_id: 4, station_id: 2, assigned_officer_id: null, title: 'Deepfake Voice Impersonation Wire Fraud', description: 'Synthetic voice clone mimicking managing partner authorized emergency liquidity transfer of 12.5L.', incident_date: daysAgo(8), location_address: 'Cyber Hub Suites, Phase II', latitude: 28.5441, longitude: 77.1945, is_anonymous: 0, priority_score: 84, status: 'Pending', created_at: daysAgo(8), updated_at: daysAgo(8) },
    { report_id: 11, fir_number: 'FIR-2026-0111', reporter_id: 8, category_id: 5, station_id: 3, assigned_officer_id: null, title: 'Electric Scooter Fleet Theft from Transit Hub', description: 'Four commercial delivery e-scooters stripped of GPS trackers and loaded onto flatbed van.', incident_date: daysAgo(5), location_address: 'Northgate Transit Hub, Gate 2', latitude: 28.6992, longitude: 77.2169, is_anonymous: 0, priority_score: 62, status: 'Pending', created_at: daysAgo(5), updated_at: daysAgo(5) },
    { report_id: 12, fir_number: 'FIR-2026-0112', reporter_id: 9, category_id: 6, station_id: 1, assigned_officer_id: null, title: 'Heritage Fountain Plaza Glass Canopy Damage', description: 'Tempered skylight panels shattered by projectile debris during late-evening gathering.', incident_date: daysAgo(2), location_address: 'Heritage Fountain Plaza, Downtown Core', latitude: 28.615, longitude: 77.2098, is_anonymous: 0, priority_score: 40, status: 'Pending', created_at: daysAgo(2), updated_at: daysAgo(2) },
  ];
  dbStore.sequences.crime_reports = 12;

  const transitions = [
    [1, 2, 'Under Investigation', daysAgo(28)],
    [2, 1, 'Under Investigation', daysAgo(26)],
    [3, 6, 'Under Investigation', daysAgo(24)],
    [3, 6, 'Resolved', daysAgo(10)],
    [4, 4, 'Assigned', daysAgo(22)],
    [5, 5, 'Charge Sheet Filed', daysAgo(12)],
    [6, 4, 'Under Investigation', daysAgo(17)],
    [6, 4, 'Resolved', daysAgo(6)],
    [7, 3, 'Under Investigation', daysAgo(14)],
    [8, 1, 'Under Investigation', daysAgo(13)],
    [8, 1, 'Closed', daysAgo(4)],
    [9, 5, 'Under Investigation', daysAgo(10)],
    [10, 2, 'Resolved', daysAgo(3)],
  ];
  for (const [rid, oid, st, ts] of transitions) {
    const rep = dbStore.crime_reports.find((r) => r.report_id === rid);
    if (rep) applyReportUpdateWithTriggers(rep, st, oid, ts);
  }

  // 6. Suspects & Witnesses (10)
  dbStore.suspects_and_witnesses = [
    { person_id: 1, report_id: 1, person_type: 'Suspect', full_name: 'Unknown Threat Actor ("Krypt0Vex")', age: null, gender: 'Unknown', identifying_marks: 'Tor exit node fingerprint & SSH key reuse', statement_or_notes: 'Suspected eastern European ransomware affiliate linked to VPN brute-force.', custody_status: 'At Large', added_at: daysAgo(27) },
    { person_id: 2, report_id: 1, person_type: 'Witness', full_name: 'Rishabh Kapoor', age: 34, gender: 'Male', identifying_marks: 'None', statement_or_notes: 'Lead DevOps Engineer; spotted anomalous SMB lateral movement at 02:14 UTC.', custody_status: 'N/A', added_at: daysAgo(28) },
    { person_id: 3, report_id: 2, person_type: 'Suspect', full_name: 'Vikrant "Vicky" Solanki', age: 29, gender: 'Male', identifying_marks: 'Crescent scar above left eyebrow, 5ft 10in', statement_or_notes: 'Identified from Meridian Plaza exterior ANPR & pawnshop tipoff.', custody_status: 'Detained', added_at: daysAgo(21) },
    { person_id: 4, report_id: 2, person_type: 'Witness', full_name: 'Harish Bansal', age: 52, gender: 'Male', identifying_marks: 'None', statement_or_notes: 'Night security guard; confirmed 3 suspects arrived in dark sedan without plates.', custody_status: 'N/A', added_at: daysAgo(26) },
    { person_id: 5, report_id: 4, person_type: 'Suspect', full_name: 'Unidentified Relay Crew (2 Males)', age: null, gender: 'Male', identifying_marks: 'Hooded windbreakers, handheld RF booster', statement_or_notes: 'Captured on Bay 4 thermal camera.', custody_status: 'At Large', added_at: daysAgo(21) },
    { person_id: 6, report_id: 5, person_type: 'Suspect', full_name: 'Mahesh Yadav', age: 38, gender: 'Male', identifying_marks: 'Anchor tattoo on right forearm', statement_or_notes: 'Former dock contractor; detained at East Gate checkpoint.', custody_status: 'Detained', added_at: daysAgo(18) },
    { person_id: 7, report_id: 5, person_type: 'Victim', full_name: 'Suresh Nair', age: 46, gender: 'Male', identifying_marks: 'Bandaged left shoulder', statement_or_notes: 'Warehouse shift supervisor treated at Port General Hospital.', custody_status: 'N/A', added_at: daysAgo(19) },
    { person_id: 8, report_id: 7, person_type: 'Witness', full_name: 'Neha Kulkarni', age: 28, gender: 'Female', identifying_marks: 'None', statement_or_notes: 'Colleague who noticed victim messaging app session termination.', custody_status: 'N/A', added_at: daysAgo(13) },
    { person_id: 9, report_id: 9, person_type: 'Victim', full_name: 'Arjunveer Gill', age: 24, gender: 'Male', identifying_marks: 'Silver wristwatch, navy windbreaker', statement_or_notes: 'Last scanned boarding pass at Pier 3 turnstile at 19:42.', custody_status: 'N/A', added_at: daysAgo(11) },
    { person_id: 10, report_id: 9, person_type: 'Witness', full_name: 'Capt. Dinesh Rao', age: 49, gender: 'Male', identifying_marks: 'None', statement_or_notes: 'Ferry master; noted heavy fog near East Waterfront channel.', custody_status: 'N/A', added_at: daysAgo(10) },
  ];
  dbStore.sequences.suspects_and_witnesses = 10;

  // 7. Evidence (3 sample PNGs + triggers)
  const samples = [
    {
      filename: 'sample_ransomware_telemetry.png',
      accent: [185, 28, 28],
      report_id: 1,
      uploaded_by_user_id: 3,
      evidence_type: 'Forensic Report',
      title: 'VPN Gateway Intrusion Telemetry Snapshot',
      description: 'Captured firewall packet trace and lateral SMB authentication spike on production node.',
    },
    {
      filename: 'sample_cctv_meridian_plaza.png',
      accent: [13, 148, 136],
      report_id: 2,
      uploaded_by_user_id: 2,
      evidence_type: 'Crime Scene Photo',
      title: 'Meridian Plaza Vault Entrance CCTV Still',
      description: 'High-contrast frame showing suspect entry vector and shattered display glass.',
    },
    {
      filename: 'sample_anpr_northgate_suv.png',
      accent: [217, 119, 6],
      report_id: 4,
      uploaded_by_user_id: 5,
      evidence_type: 'CCTV Footage',
      title: 'ANPR Exit Gate Vehicle Capture',
      description: 'Automated number plate recognition frame captured 4 minutes after relay theft.',
    },
  ];

  for (const s of samples) {
    const outPath = path.join(EVIDENCE_UPLOAD_DIR, s.filename);
    const { sha256, sizeKb } = createForensicPng(outPath, s.accent);
    insertEvidenceWithTrigger({
      report_id: s.report_id,
      uploaded_by_user_id: s.uploaded_by_user_id,
      evidence_type: s.evidence_type,
      title: s.title,
      description: s.description,
      file_path: `uploads/evidence/${s.filename}`,
      original_filename: s.filename,
      file_size_kb: sizeKb,
      mime_type: 'image/png',
      sha256_hash: sha256,
      collected_at: daysAgo(5),
    });
  }

  dbStore.chain_of_custody_logs.push(
    {
      custody_id: nextId('chain_of_custody_logs'),
      evidence_id: 1,
      handled_by_officer_id: 2,
      action: 'Verified',
      previous_custodian: 'Precinct Evidence Locker',
      new_custodian: 'Det. Ananya Sharma [BDG-2088]',
      remarks: 'SHA-256 forensic checksum verified by Cyber Lab',
      logged_at: daysAgo(4),
    },
    {
      custody_id: nextId('chain_of_custody_logs'),
      evidence_id: 2,
      handled_by_officer_id: 1,
      action: 'Transferred to Laboratory',
      previous_custodian: 'Insp. Arjun Mehta [BDG-1042]',
      new_custodian: 'Central Ballistics & Video Enhancement Wing',
      remarks: 'Sent to Central Ballistics & Video Enhancement Wing',
      logged_at: daysAgo(3),
    }
  );

  // 8. Seed Initial Forensic Documents (10th Table: documents)
  const seedDocs = [
    {
      uploader_id: 8,
      crime_report_id: 1,
      linked_evidence_id: 1,
      original_filename: 'apexpay_vpn_incident_statement.txt',
      stored_filename: 'seed_doc_apexpay_statement.txt',
      ext: '.txt',
      mime_type: 'text/plain',
      content: Buffer.from(
        `SENTINELDB INCIDENT BRIEF — FIR-2026-0101\n` +
        `Date: 2026-03-14 02:14 UTC\n` +
        `Complainant: Aarav Patel (aarav.patel@gmail.com, +91-98201-11001)\n` +
        `Primary Witness: Rishabh Kapoor, Lead DevOps Engineer\n` +
        `Statutory Reference: IT Act Sec 66 / BNS 318\n\n` +
        `Summary: Unauthorized VPN gateway authentication originated from IP 185.220.101.44 before lateral SMB movement encrypted production ledger nodes. Threat actor demanded 4.2 BTC ransom within 48 hours. Assigned investigator Det. Ananya Sharma (BDG-2088).`,
        'utf8'
      ),
      created_at: daysAgo(6),
    },
    {
      uploader_id: 2,
      crime_report_id: 2,
      linked_evidence_id: 2,
      original_filename: 'meridian_plaza_forensic_inventory.txt',
      stored_filename: 'seed_doc_meridian_inventory.txt',
      ext: '.txt',
      mime_type: 'text/plain',
      content: Buffer.from(
        `CENTRAL METRO PRECINCT — EVIDENCE INVENTORY (FIR-2026-0102)\n` +
        `Investigating Officer: Insp. Arjun Mehta (BDG-1042)\n` +
        `Incident Location: 14 Meridian Plaza, Downtown Core\n` +
        `Date Logged: 2026-03-18\n` +
        `Legal Section: BNS Sec 309 / 331\n\n` +
        `Detained suspect Vikrant Solanki apprehended following ANPR plate trace. Stolen gold ornaments estimated at ₹85L. Night guard Harish Bansal provided signed witness deposition confirming three masked suspects.`,
        'utf8'
      ),
      created_at: daysAgo(4),
    },
    {
      uploader_id: 1,
      crime_report_id: 9,
      linked_evidence_id: null,
      original_filename: 'harborview_pier3_commuter_log.txt',
      stored_filename: 'seed_doc_pier3_log.txt',
      ext: '.txt',
      mime_type: 'text/plain',
      content: Buffer.from(
        `HARBORVIEW MARITIME PRECINCT — PRIORITY SLA CASE FIR-2026-0109\n` +
        `Officer Assigned: SI Kabir Deshmukh (BDG-5064)\n` +
        `Subject: Arjunveer Gill (Missing Persons, BNS Sec 137 / 140)\n` +
        `Date: 2026-03-22 19:42\n\n` +
        `Turnstile telemetry confirms boarding pass scan at Pier 3 Ferry Terminal. Capt. Dinesh Rao reported low visibility fog along East Waterfront channel. Backpack recovered near south ramp.`,
        'utf8'
      ),
      created_at: daysAgo(2),
    },
  ];

  for (const sd of seedDocs) {
    const dest = path.join(DOCUMENT_UPLOAD_DIR, sd.stored_filename);
    fs.writeFileSync(dest, sd.content);
    const sha256 = crypto.createHash('sha256').update(sd.content).digest('hex');
    const sizeBytes = sd.content.length;
    const sizeKb = Number((sizeBytes / 1024).toFixed(2));
    const baseRecord = {
      original_filename: sd.original_filename,
      file_extension: sd.ext,
      mime_type: sd.mime_type,
      file_size_bytes: sizeBytes,
      file_size_kb: sizeKb,
      sha256_hash: sha256,
    };
    const analysis = analyzeDocumentBuffer(baseRecord, sd.content);
    insertDocumentRecord({
      uploader_id: sd.uploader_id,
      crime_report_id: sd.crime_report_id,
      linked_evidence_id: sd.linked_evidence_id,
      original_filename: sd.original_filename,
      stored_filename: sd.stored_filename,
      file_extension: sd.ext,
      mime_type: sd.mime_type,
      file_size_bytes: sizeBytes,
      file_size_kb: sizeKb,
      sha256_hash: sha256,
      verification_status: 'Verified',
      document_category: analysis.classification,
      extracted_summary: analysis.summary,
      extracted_text: analysis.extracted_text,
      analysis_json: JSON.stringify(analysis),
      analyzed_at: analysis.analyzed_at,
      created_at: sd.created_at,
      updated_at: sd.created_at,
    });
  }

  // 9. Seed Investigation Tasks & Deadlines
  dbStore.investigation_tasks = [
    {
      task_id: nextId('investigation_tasks'),
      report_id: 1,
      assigned_officer_id: 2,
      created_by_user_id: 1,
      title: 'Correlate VPN gateway egress IPs with Tor exit relay logs',
      priority: 'Critical',
      due_at: daysAgo(-1),
      status: 'In Progress',
      notes: 'Waiting on Cyber Cell PCAP mirror decryption.',
      created_at: daysAgo(5),
      updated_at: daysAgo(2),
    },
    {
      task_id: nextId('investigation_tasks'),
      report_id: 2,
      assigned_officer_id: 1,
      created_by_user_id: 2,
      title: 'Subpoena ANPR toll plaza frames along North-South expressway',
      priority: 'High',
      due_at: daysAgo(-2),
      status: 'Open',
      notes: 'Verify dark sedan getaway plate match.',
      created_at: daysAgo(4),
      updated_at: daysAgo(4),
    },
    {
      task_id: nextId('investigation_tasks'),
      report_id: 9,
      assigned_officer_id: 5,
      created_by_user_id: 1,
      title: 'Review Pier 3 maritime radar sweep and CCTV turnstile log',
      priority: 'Critical',
      due_at: daysAgo(-1),
      status: 'In Progress',
      notes: 'High priority missing person SLA response.',
      created_at: daysAgo(2),
      updated_at: daysAgo(1),
    },
    {
      task_id: nextId('investigation_tasks'),
      report_id: 5,
      assigned_officer_id: 5,
      created_by_user_id: 1,
      title: 'Compile medical trauma report for Berth 7 charge sheet filing',
      priority: 'High',
      due_at: daysAgo(1),
      status: 'Completed',
      notes: 'Uploaded to precinct dossier.',
      created_at: daysAgo(8),
      updated_at: daysAgo(3),
    },
  ];

  // 10. Seed Initial Audit Events
  dbStore.audit_events = [
    {
      audit_id: nextId('audit_events'),
      actor_user_id: 1,
      actor_name: 'Commissioner Vikram Rathore',
      actor_role: 'admin',
      event_category: 'admin',
      action: 'SYSTEM_INIT',
      entity_type: 'database',
      entity_id: null,
      summary: 'Initialized SentinelDB 3NF Relational Schema with 4 Triggers & 3 Analytical Views',
      details_json: null,
      ip_address: '127.0.0.1',
      created_at: daysAgo(6),
    },
    {
      audit_id: nextId('audit_events'),
      actor_user_id: 3,
      actor_name: 'Det. Ananya Sharma',
      actor_role: 'officer',
      event_category: 'evidence',
      action: 'EVIDENCE_VERIFIED',
      entity_type: 'evidence',
      entity_id: 1,
      summary: 'Verified SHA-256 digest for VPN Gateway Intrusion Telemetry Snapshot (FIR-2026-0101)',
      details_json: null,
      ip_address: '127.0.0.1',
      created_at: daysAgo(4),
    },
    {
      audit_id: nextId('audit_events'),
      actor_user_id: 2,
      actor_name: 'Insp. Arjun Mehta',
      actor_role: 'officer',
      event_category: 'custody',
      action: 'CUSTODY_TRANSFER',
      entity_type: 'evidence',
      entity_id: 2,
      summary: 'Transferred Meridian Plaza Vault Entrance CCTV Still to Central Ballistics Lab',
      details_json: null,
      ip_address: '127.0.0.1',
      created_at: daysAgo(3),
    },
    {
      audit_id: nextId('audit_events'),
      actor_user_id: 8,
      actor_name: 'Aarav Patel',
      actor_role: 'citizen',
      event_category: 'document',
      action: 'DOCUMENT_UPLOAD',
      entity_type: 'documents',
      entity_id: 1,
      summary: 'Uploaded apexpay_vpn_incident_statement.txt linked to FIR-2026-0101',
      details_json: null,
      ip_address: '127.0.0.1',
      created_at: daysAgo(6),
    },
  ];

  // 11. Seed Initial Role-Aware Notifications
  const overdue = getOverdueSlaCases();
  if (overdue.length > 0) {
    const top = overdue[0];
    addNotification({
      category: 'sla',
      severity: 'critical',
      title: `SLA Breach Alert: ${top.fir_number}`,
      message: `${top.title} has exceeded its ${top.sla_hours}h SLA window by +${top.hours_overdue}h at ${top.station_name}.`,
      targetRole: 'staff',
      relatedReportId: top.report_id,
      createdAt: daysAgo(1),
    });
  }
  addNotification({
    category: 'assignment',
    severity: 'warning',
    title: 'Active Investigation Assigned: FIR-2026-0102',
    message: 'Armed Jewelry Store Break-In at Meridian Plaza assigned to Insp. Arjun Mehta [BDG-1042].',
    targetRole: 'officer',
    recipientUserId: 2,
    relatedReportId: 2,
    createdAt: daysAgo(2),
  });
  addNotification({
    category: 'evidence',
    severity: 'info',
    title: 'Forensic Telemetry Sealed',
    message: 'VPN Gateway Intrusion Telemetry Snapshot verified via SHA-256 for FIR-2026-0101.',
    targetRole: 'citizen',
    relatedReportId: 1,
    createdAt: daysAgo(2),
  });
  addNotification({
    category: 'status',
    severity: 'info',
    title: 'Investigation Active: FIR-2026-0101',
    message: 'Det. Ananya Sharma updated status of Corporate Ransomware Intrusion on FinTech to Under Investigation.',
    targetRole: 'citizen',
    relatedReportId: 1,
    createdAt: daysAgo(3),
  });
}

export function initDatabase() {
  if (initialized) return;
  initialized = true;

  fs.mkdirSync(EVIDENCE_UPLOAD_DIR, { recursive: true });
  fs.mkdirSync(DOCUMENT_UPLOAD_DIR, { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  let loadedFromDisk = false;
  if (fs.existsSync(SNAPSHOT_FILE)) {
    try {
      const raw = JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
      const d = raw && raw.data;
      if (d && Array.isArray(d.users) && Array.isArray(d.crime_reports) && Array.isArray(d.police_stations)) {
        for (const key of Object.keys(dbStore)) {
          if (key === 'sequences' || key === 'system_settings') continue;
          if (Array.isArray(d[key])) dbStore[key] = d[key];
        }
        if (d.system_settings && typeof d.system_settings === 'object') {
          Object.assign(dbStore.system_settings, d.system_settings);
        }
        if (d.sequences && typeof d.sequences === 'object') {
          Object.assign(dbStore.sequences, d.sequences);
        }
        lastPersistedAt = raw.saved_at || nowTimestamp();
        loadedFromDisk = true;
      }
    } catch {
      loadedFromDisk = false;
    }
  }

  if (!loadedFromDisk) {
    seedBaselineData();
    persistDatabase();
  }
}

export function resetDatabaseToSeed() {
  seedBaselineData();
  persistDatabase();
  return getPersistenceStatus();
}

export function restoreDatabaseSnapshot(rawPayload) {
  const d = rawPayload && rawPayload.data ? rawPayload.data : rawPayload;
  if (!d || !Array.isArray(d.users) || !Array.isArray(d.police_stations) || !Array.isArray(d.crime_reports)) {
    throw new Error('Invalid SentinelDB snapshot payload: required relational tables are missing.');
  }
  for (const key of Object.keys(dbStore)) {
    if (key === 'sequences' || key === 'system_settings') continue;
    if (Array.isArray(d[key])) dbStore[key] = d[key];
  }
  if (d.system_settings && typeof d.system_settings === 'object') {
    Object.assign(dbStore.system_settings, d.system_settings);
  }
  if (d.sequences && typeof d.sequences === 'object') {
    Object.assign(dbStore.sequences, d.sequences);
  }
  persistDatabase();
  return getPersistenceStatus();
}

// ============================================================================
// Analytical Views
// ============================================================================
export function getFullFirSummary() {
  return dbStore.crime_reports.map((cr) => {
    const ru = dbStore.users.find((u) => u.user_id === cr.reporter_id) || {};
    const cc = dbStore.crime_categories.find((c) => c.category_id === cr.category_id) || {};
    const ps = dbStore.police_stations.find((s) => s.station_id === cr.station_id) || {};
    const off = cr.assigned_officer_id ? dbStore.officers.find((o) => o.officer_id === cr.assigned_officer_id) : null;
    const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;

    const evidenceCount = dbStore.evidence.filter((e) => e.report_id === cr.report_id).length;
    const personCount = dbStore.suspects_and_witnesses.filter((sw) => sw.report_id === cr.report_id).length;
    const documentCount = dbStore.documents.filter((d) => d.crime_report_id === cr.report_id).length;

    const createdMs = new Date(cr.created_at.replace(' ', 'T') + 'Z').getTime();
    const hoursElapsedRaw = Math.max(0, (Date.now() - createdMs) / 3600000);
    const hoursElapsed = Number(hoursElapsedRaw.toFixed(1));
    const slaHours = cc.sla_hours || 24;
    const isClosed = cr.status === 'Resolved' || cr.status === 'Closed';
    const hoursOverdue = !isClosed && hoursElapsedRaw > slaHours ? Number((hoursElapsedRaw - slaHours).toFixed(1)) : 0.0;

    return {
      report_id: cr.report_id,
      fir_number: cr.fir_number,
      title: cr.title,
      description: cr.description,
      incident_date: cr.incident_date,
      location_address: cr.location_address,
      latitude: cr.latitude,
      longitude: cr.longitude,
      is_anonymous: cr.is_anonymous,
      priority_score: cr.priority_score,
      status: cr.status,
      created_at: cr.created_at,
      updated_at: cr.updated_at,
      reporter_id: cr.reporter_id,
      reporter_name: cr.is_anonymous === 1 ? 'Anonymous Citizen' : (ru.full_name || 'Unknown'),
      reporter_email: cr.is_anonymous === 1 ? 'redacted@anonymous.local' : (ru.email || ''),
      category_id: cr.category_id,
      category_name: cc.category_name || '',
      ipc_bns_section: cc.ipc_bns_section || '',
      severity_level: cc.severity_level || 'Medium',
      sla_hours: slaHours,
      station_id: cr.station_id,
      station_name: ps.station_name || '',
      jurisdiction_area: ps.jurisdiction_area || '',
      city: ps.city || '',
      assigned_officer_id: cr.assigned_officer_id,
      officer_name: ou ? ou.full_name : null,
      badge_number: off ? off.badge_number : null,
      officer_rank: off ? off.rank : null,
      evidence_count: evidenceCount,
      person_count: personCount,
      document_count: documentCount,
      hours_elapsed: hoursElapsed,
      hours_overdue: hoursOverdue,
    };
  });
}

export function getStationPerformanceAnalytics() {
  const summaries = getFullFirSummary();
  return dbStore.police_stations.map((ps) => {
    const cases = summaries.filter((c) => c.station_id === ps.station_id);
    const total = cases.length;
    const critical = cases.filter((c) => c.severity_level === 'Critical').length;
    const active = cases.filter((c) => ['Assigned', 'Under Investigation', 'Charge Sheet Filed'].includes(c.status)).length;
    const resolved = cases.filter((c) => ['Resolved', 'Closed'].includes(c.status)).length;
    const pending = cases.filter((c) => c.status === 'Pending').length;
    const stOfficers = dbStore.officers.filter((o) => o.station_id === ps.station_id);
    const avgWorkload = stOfficers.length
      ? Number((stOfficers.reduce((acc, o) => acc + o.active_case_count, 0) / stOfficers.length).toFixed(2))
      : 0.0;
    const resPct = total === 0 ? 0.0 : Number(((resolved * 100.0) / total).toFixed(1));

    return {
      station_id: ps.station_id,
      station_name: ps.station_name,
      jurisdiction_area: ps.jurisdiction_area,
      city: ps.city,
      total_cases: total,
      critical_cases: critical,
      active_cases: active,
      resolved_cases: resolved,
      pending_cases: pending,
      avg_workload: avgWorkload,
      resolution_rate_pct: resPct,
    };
  });
}

export function getOverdueSlaCases() {
  return getFullFirSummary()
    .filter((c) => !['Resolved', 'Closed'].includes(c.status) && c.hours_elapsed > c.sla_hours)
    .map((c) => ({
      report_id: c.report_id,
      fir_number: c.fir_number,
      title: c.title,
      status: c.status,
      category_name: c.category_name,
      ipc_bns_section: c.ipc_bns_section,
      severity_level: c.severity_level,
      sla_hours: c.sla_hours,
      hours_elapsed: c.hours_elapsed,
      hours_overdue: c.hours_overdue,
      station_id: c.station_id,
      station_name: c.station_name,
      assigned_officer_id: c.assigned_officer_id,
      officer_name: c.officer_name || 'Unassigned',
      created_at: c.created_at,
    }))
    .sort((a, b) => b.hours_overdue - a.hours_overdue);
}

// ============================================================================
// Geospatial, Duplicate FIR & Related Case Helpers
// ============================================================================
export function haversineKm(lat1, lon1, lat2, lon2) {
  if ([lat1, lon1, lat2, lon2].some((v) => v === null || v === undefined || Number.isNaN(Number(v)))) {
    return null;
  }
  const toRad = (deg) => (Number(deg) * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(Number(lat2) - Number(lat1));
  const dLon = toRad(Number(lon2) - Number(lon1));
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return Number((2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))).toFixed(2));
}

export function recommendPoliceStation(lat, lon) {
  return dbStore.police_stations
    .map((ps) => ({
      station_id: ps.station_id,
      station_name: ps.station_name,
      jurisdiction_area: ps.jurisdiction_area,
      contact_number: ps.contact_number,
      latitude: ps.latitude,
      longitude: ps.longitude,
      distance_km: haversineKm(lat, lon, ps.latitude, ps.longitude),
    }))
    .sort((a, b) => (a.distance_km ?? 9999) - (b.distance_km ?? 9999));
}

function tokenSet(str) {
  return new Set(
    String(str || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
  );
}

export function detectSimilarReports({ title = '', description = '', category_id = null, station_id = null, latitude = null, longitude = null, excludeReportId = null }) {
  const inputTokens = tokenSet(`${title} ${description}`);
  const threshold = dbStore.system_settings?.duplicate_similarity_threshold || 0.35;
  const summaries = getFullFirSummary();
  const matches = [];

  for (const r of summaries) {
    if (excludeReportId && r.report_id === Number(excludeReportId)) continue;
    const candTokens = tokenSet(`${r.title} ${r.description}`);
    let overlap = 0;
    for (const tok of inputTokens) {
      if (candTokens.has(tok)) overlap++;
    }
    const union = new Set([...inputTokens, ...candTokens]).size || 1;
    let score = overlap / union;
    const sameCat = category_id && Number(category_id) === r.category_id;
    const sameStation = station_id && Number(station_id) === r.station_id;
    if (sameCat) score += 0.12;
    if (sameStation) score += 0.08;
    const distKm = (latitude && longitude && r.latitude && r.longitude)
      ? haversineKm(latitude, longitude, r.latitude, r.longitude)
      : null;
    if (distKm !== null && distKm <= 2.5) score += 0.15;

    if (score >= threshold || overlap >= 3) {
      matches.push({
        report_id: r.report_id,
        fir_number: r.fir_number,
        title: r.title,
        status: r.status,
        severity_level: r.severity_level,
        station_name: r.station_name,
        category_name: r.category_name,
        similarity_pct: Math.min(99, Math.round(score * 100)),
        distance_km: distKm,
        created_at: r.created_at,
      });
    }
  }
  return matches.sort((a, b) => b.similarity_pct - a.similarity_pct).slice(0, 5);
}

export function findRelatedReports(reportId) {
  const base = getFullFirSummary().find((r) => r.report_id === Number(reportId));
  if (!base) return [];
  const basePeople = new Set(
    dbStore.suspects_and_witnesses
      .filter((p) => p.report_id === base.report_id)
      .map((p) => p.full_name.toLowerCase())
  );
  const similar = detectSimilarReports({
    title: base.title,
    description: base.description,
    category_id: base.category_id,
    station_id: base.station_id,
    latitude: base.latitude,
    longitude: base.longitude,
    excludeReportId: base.report_id,
  });

  const all = getFullFirSummary();
  const seen = new Set(similar.map((s) => s.report_id));
  for (const r of all) {
    if (r.report_id === base.report_id || seen.has(r.report_id)) continue;
    const sharesPerson = dbStore.suspects_and_witnesses.some(
      (p) => p.report_id === r.report_id && basePeople.has(p.full_name.toLowerCase())
    );
    if (sharesPerson || r.category_id === base.category_id) {
      similar.push({
        report_id: r.report_id,
        fir_number: r.fir_number,
        title: r.title,
        status: r.status,
        severity_level: r.severity_level,
        station_name: r.station_name,
        category_name: r.category_name,
        similarity_pct: sharesPerson ? 88 : 48,
        reason: sharesPerson ? 'Shared suspect/witness entity' : `Same statutory category (${base.category_name})`,
        created_at: r.created_at,
      });
      seen.add(r.report_id);
    }
  }
  return similar.slice(0, 6);
}

// ============================================================================
// Triggers, Views & Schema Metadata for Explorer UI
// ============================================================================
export const TRIGGER_DEFINITIONS = [
  {
    name: 'trg_audit_case_updates',
    table: 'crime_reports',
    timing: 'AFTER UPDATE (status OR assigned_officer_id)',
    purpose: 'Appends an immutable status transition / officer reassignment entry into investigation_logs automatically.',
  },
  {
    name: 'trg_increment_officer_load',
    table: 'officers',
    timing: 'AFTER ASSIGN / REOPEN',
    purpose: 'Increments assigned officer active_case_count when an open case is assigned or reopened.',
  },
  {
    name: 'trg_decrement_officer_load',
    table: 'officers',
    timing: 'AFTER RESOLVE / CLOSE / UNASSIGN',
    purpose: 'Decrements officer active_case_count atomically when a case closes or transfers away.',
  },
  {
    name: 'trg_evidence_custody_init',
    table: 'evidence',
    timing: 'AFTER INSERT ON evidence',
    purpose: 'Initializes the first immutable chain_of_custody_logs record with the uploaded SHA-256 digest and initial custodian.',
  },
];

export const VIEW_DEFINITIONS = [
  {
    name: 'vw_full_fir_summary',
    sql: 'SELECT cr.*, cc.category_name, cc.severity_level, cc.sla_hours, ps.station_name, off.badge_number, COUNT(evidence), COUNT(persons) FROM crime_reports cr JOIN ...',
    description: 'Enriched FIR summary joining reporter, category SLA, station jurisdiction, officer badge, evidence count, and elapsed SLA metrics.',
  },
  {
    name: 'vw_station_performance_analytics',
    sql: 'SELECT ps.station_id, ps.station_name, COUNT(cr.report_id) AS total_cases, AVG(off.active_case_count), resolution_rate_pct FROM police_stations ps LEFT JOIN ...',
    description: 'Aggregated precinct caseload, critical incident count, average officer workload, and resolution percentage.',
  },
  {
    name: 'vw_overdue_sla_cases',
    sql: "SELECT * FROM vw_full_fir_summary WHERE status NOT IN ('Resolved', 'Closed') AND hours_elapsed > sla_hours ORDER BY hours_overdue DESC",
    description: 'Real-time SLA violation monitor comparing active elapsed time against category sla_hours thresholds.',
  },
];

