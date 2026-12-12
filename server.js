import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import session from 'express-session';
import multer from 'multer';

import {
  ALLOWED_DOCUMENT_EXTENSIONS,
  BASE_DIR,
  DOCUMENT_UPLOAD_DIR,
  EVIDENCE_UPLOAD_DIR,
  MAX_DOCUMENT_UPLOAD_BYTES,
  MAX_DOCUMENT_UPLOAD_MB,
  RECENT_SQL_STREAM,
  TABLE_REGISTRY,
  TRIGGER_DEFINITIONS,
  VIEW_DEFINITIONS,
  addAuditEvent,
  addNotification,
  analyzeDocumentBuffer,
  applyReportUpdateWithTriggers,
  dbStore,
  detectSimilarReports,
  findRelatedReports,
  getFullFirSummary,
  getNotificationsForUser,
  getOverdueSlaCases,
  getPersistenceStatus,
  getStationPerformanceAnalytics,
  hashPassword,
  initDatabase,
  insertDocumentRecord,
  insertEvidenceWithTrigger,
  nextId,
  nowTimestamp,
  persistDatabase,
  recommendPoliceStation,
  recordFailedLogin,
  recordSql,
  resetDatabaseToSeed,
  restoreDatabaseSnapshot,
  validateUploadedFileContent,
  verifyPassword,
} from './db.js';
import { executeReadOnlySql } from './sqlEngine.js';
import { enhanceDocumentAnalysisWithGemini, isGeminiConfigured, runDatabaseAssistantQuery } from './aiAssistant.js';
import { REPORT_TYPES, buildReportDataset, renderReportCsv, renderReportPdf, renderReportXlsx } from './reportExporter.js';

initDatabase();

const app = express();
const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const IS_DEMO_MODE = !IS_PRODUCTION;
const SESSION_SECRET = process.env.SENTINELDB_SECRET_KEY || crypto.randomBytes(32).toString('hex');
const IDLE_SESSION_MS = 2 * 60 * 60 * 1000;
const REMEMBER_SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const EVIDENCE_ALLOWED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.pdf', '.doc', '.docx', '.txt']);
const VALID_REPORT_STATUSES = new Set([
  'Pending',
  'Assigned',
  'Under Investigation',
  'Charge Sheet Filed',
  'Resolved',
  'Closed',
]);

app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(BASE_DIR, 'views'));

// Security headers (preserve iframe embed compatibility for preview)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: true }));
app.use(
  session({
    name: 'sentineldb.sid',
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: 'auto',
      maxAge: IDLE_SESSION_MS,
    },
  })
);

// Adapt cookie SameSite dynamically for HTTPS iframe previews vs local HTTP
app.use((req, res, next) => {
  if (req.session) {
    req.session.cookie.sameSite = req.secure ? 'none' : 'lax';
  }
  next();
});

// Rate limiting buckets (auth failure protection + API burst guard)
const authFailBuckets = new Map();
const apiRateBuckets = new Map();

function getClientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.ip || '127.0.0.1').split(',')[0].trim();
}

function checkLoginRateLimit(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const entry = authFailBuckets.get(ip);
  if (entry && entry.resetAt > now && entry.failures >= 8) {
    return res.status(429).json({
      error: 'Too many failed authentication attempts. Wait 60 seconds before retrying.',
      code: 'RATE_LIMITED',
    });
  }
  if (!entry || entry.resetAt <= now) {
    authFailBuckets.set(ip, { failures: 0, resetAt: now + 60 * 1000 });
  }
  return next();
}

function recordIpLoginFailure(req) {
  const ip = getClientIp(req);
  const now = Date.now();
  const entry = authFailBuckets.get(ip);
  if (!entry || entry.resetAt <= now) {
    authFailBuckets.set(ip, { failures: 1, resetAt: now + 60 * 1000 });
  } else {
    entry.failures += 1;
  }
}

function resetIpLoginFailure(req) {
  authFailBuckets.delete(getClientIp(req));
}

app.use('/api/', (req, res, next) => {
  const ip = getClientIp(req);
  const now = Date.now();
  let bucket = apiRateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    bucket = { count: 0, resetAt: now + 60 * 1000 };
    apiRateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  if (bucket.count > 600) {
    return res.status(429).json({ error: 'API rate limit exceeded. Please pause briefly.' });
  }

  // Same-origin / CSRF guard for cookie-authenticated state-changing browser requests
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    const expectedHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    if (origin && expectedHost) {
      try {
        const originHost = new URL(origin).host;
        if (originHost !== expectedHost && !req.headers['x-requested-with']) {
          return res.status(403).json({ error: 'Cross-origin request rejected by CSRF guard.' });
        }
      } catch {
        return res.status(403).json({ error: 'Invalid Origin header.' });
      }
    }
  }
  return next();
});

app.use('/static', express.static(path.join(BASE_DIR, 'static')));

const evidenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_UPLOAD_BYTES, files: 10 },
});

const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_UPLOAD_BYTES, files: 10 },
});

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'document')).replace(/[^a-zA-Z0-9._-]/g, '_');
  return base || 'document';
}

function resolveConfinedPath(baseDir, filename) {
  const safeBase = path.resolve(baseDir);
  const safeName = path.basename(String(filename || ''));
  if (!safeName || safeName === '.' || safeName === '..') {
    throw new Error('Invalid file reference');
  }
  const resolved = path.resolve(safeBase, safeName);
  if (!resolved.startsWith(safeBase + path.sep)) {
    throw new Error('Path traversal rejected');
  }
  return resolved;
}

function saveUploadedEvidence(fileObj) {
  if (!fileObj || !fileObj.originalname) {
    throw new Error('No file provided');
  }
  const origName = sanitizeFilename(fileObj.originalname);
  const ext = path.extname(origName).toLowerCase();
  const validatedMime = validateUploadedFileContent(fileObj.buffer, ext, EVIDENCE_ALLOWED_EXTENSIONS);

  fs.mkdirSync(EVIDENCE_UPLOAD_DIR, { recursive: true });
  const storedName = `${crypto.randomBytes(6).toString('hex')}_${origName}`;
  const destPath = resolveConfinedPath(EVIDENCE_UPLOAD_DIR, storedName);
  fs.writeFileSync(destPath, fileObj.buffer);

  const sha256Hash = crypto.createHash('sha256').update(fileObj.buffer).digest('hex');
  const sizeKb = Number((fileObj.buffer.length / 1024.0).toFixed(2));
  return {
    file_path: `uploads/evidence/${storedName}`,
    original_filename: origName,
    file_size_kb: sizeKb,
    mime_type: validatedMime,
    sha256_hash: sha256Hash,
  };
}

function saveUploadedDocumentFile(fileObj) {
  if (!fileObj || !fileObj.originalname) {
    throw new Error('No file provided');
  }
  const origName = sanitizeFilename(fileObj.originalname);
  const ext = path.extname(origName).toLowerCase();
  const validatedMime = validateUploadedFileContent(fileObj.buffer, ext, ALLOWED_DOCUMENT_EXTENSIONS);

  fs.mkdirSync(DOCUMENT_UPLOAD_DIR, { recursive: true });
  const storedName = `${crypto.randomBytes(8).toString('hex')}_${origName}`;
  const destPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, storedName);
  fs.writeFileSync(destPath, fileObj.buffer);

  const sha256Hash = crypto.createHash('sha256').update(fileObj.buffer).digest('hex');
  const sizeBytes = fileObj.buffer.length;
  const sizeKb = Number((sizeBytes / 1024.0).toFixed(2));
  return {
    original_filename: origName,
    stored_filename: storedName,
    file_extension: ext,
    mime_type: validatedMime,
    file_size_bytes: sizeBytes,
    file_size_kb: sizeKb,
    sha256_hash: sha256Hash,
  };
}

function buildPublicUserProfile(u) {
  if (!u) return null;
  const off = dbStore.officers.find((o) => o.user_id === u.user_id);
  const ps = off ? dbStore.police_stations.find((s) => s.station_id === off.station_id) : null;
  return {
    user_id: u.user_id,
    full_name: u.full_name,
    email: u.email,
    phone: u.phone,
    role: u.role,
    is_verified: u.is_verified,
    created_at: u.created_at,
    officer_id: off ? off.officer_id : null,
    badge_number: off ? off.badge_number : null,
    rank: off ? off.rank : null,
    specialization: off ? off.specialization : null,
    station_id: off ? off.station_id : null,
    active_case_count: off ? off.active_case_count : null,
    station_name: ps ? ps.station_name : null,
  };
}

function getDemoPersonasList() {
  if (!IS_DEMO_MODE) return [];
  const demoEmails = new Set([
    'v.rathore@sentineldb.gov',
    'arjun.mehta@sentineldb.gov',
    'aarav.patel@gmail.com',
  ]);
  const roleOrder = { admin: 1, officer: 2, citizen: 3 };
  return dbStore.users
    .filter((u) => demoEmails.has(u.email.toLowerCase()))
    .map((u) => {
      const off = dbStore.officers.find((o) => o.user_id === u.user_id);
      const ps = off ? dbStore.police_stations.find((s) => s.station_id === off.station_id) : null;
      return {
        user_id: u.user_id,
        full_name: u.full_name,
        email: u.email,
        role: u.role,
        officer_id: off ? off.officer_id : null,
        badge_number: off ? off.badge_number : null,
        rank: off ? off.rank : null,
        station_name: ps ? ps.station_name : null,
      };
    })
    .sort((a, b) => (roleOrder[a.role] || 9) - (roleOrder[b.role] || 9));
}

function getAuthenticatedUser(req) {
  if (!req.session || !req.session.user_id) return null;
  const maxIdle = req.session.remember ? REMEMBER_SESSION_MS : IDLE_SESSION_MS;
  if (req.session.last_activity && Date.now() - req.session.last_activity > maxIdle) {
    req.sessionExpired = true;
    req.session.destroy(() => {});
    return null;
  }
  const u = dbStore.users.find((x) => x.user_id === Number(req.session.user_id));
  if (!u) return null;
  req.session.last_activity = Date.now();
  return buildPublicUserProfile(u);
}

function requireAuthPage(req, res, next) {
  const user = getAuthenticatedUser(req);
  if (!user) {
    return res.redirect(req.sessionExpired ? '/login?expired=1' : '/login');
  }
  req.activeUser = user;
  return next();
}

function requireAuthApi(req, res, next) {
  const user = getAuthenticatedUser(req);
  if (!user) {
    return res.status(401).json({
      error: req.sessionExpired
        ? 'Your session has expired due to inactivity. Please sign in again.'
        : 'Authentication required to access SentinelDB.',
      code: req.sessionExpired ? 'SESSION_EXPIRED' : 'UNAUTHORIZED',
    });
  }
  req.activeUser = user;
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.activeUser || !roles.includes(req.activeUser.role)) {
      return res.status(403).json({
        error: 'Access denied: insufficient role clearance for this action.',
        code: 'FORBIDDEN',
      });
    }
    return next();
  };
}

function canAccessReport(user, report) {
  if (!user || !report) return false;
  if (user.role === 'admin' || user.role === 'officer') return true;
  return Number(report.reporter_id) === Number(user.user_id);
}

function canAccessDocument(user, doc) {
  if (!user || !doc) return false;
  if (user.role === 'admin' || user.role === 'officer') return true;
  if (Number(doc.uploader_id) === Number(user.user_id)) return true;
  if (doc.crime_report_id) {
    const rep = dbStore.crime_reports.find((r) => r.report_id === Number(doc.crime_report_id));
    if (rep && Number(rep.reporter_id) === Number(user.user_id)) return true;
  }
  return false;
}

function formatDocumentRow(doc) {
  const uploader = dbStore.users.find((u) => u.user_id === doc.uploader_id);
  const report = doc.crime_report_id
    ? dbStore.crime_reports.find((r) => r.report_id === doc.crime_report_id)
    : null;
  let parsedAnalysis = null;
  if (doc.analysis_json) {
    try {
      parsedAnalysis = JSON.parse(doc.analysis_json);
    } catch {
      parsedAnalysis = null;
    }
  }
  return {
    document_id: doc.document_id,
    uploader_id: doc.uploader_id,
    uploader_name: uploader ? uploader.full_name : 'Unknown User',
    uploader_role: uploader ? uploader.role : 'unknown',
    crime_report_id: doc.crime_report_id,
    fir_number: report ? report.fir_number : null,
    fir_title: report ? report.title : null,
    linked_evidence_id: doc.linked_evidence_id,
    original_filename: doc.original_filename,
    file_extension: doc.file_extension,
    mime_type: doc.mime_type,
    file_size_bytes: doc.file_size_bytes,
    file_size_kb: doc.file_size_kb,
    sha256_hash: doc.sha256_hash,
    verification_status: doc.verification_status,
    document_category: doc.document_category,
    extracted_summary: doc.extracted_summary,
    extracted_text: doc.extracted_text,
    analysis: parsedAnalysis,
    analyzed_at: doc.analyzed_at,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
  };
}

function getFkOptions() {
  return {
    users: dbStore.users
      .slice()
      .sort((a, b) => a.user_id - b.user_id)
      .map((r) => ({ value: r.user_id, label: `#${r.user_id} · ${r.full_name} (${r.role})` })),
    police_stations: dbStore.police_stations
      .slice()
      .sort((a, b) => a.station_id - b.station_id)
      .map((r) => ({ value: r.station_id, label: `#${r.station_id} · ${r.station_name}` })),
    officers: dbStore.officers
      .slice()
      .sort((a, b) => a.officer_id - b.officer_id)
      .map((o) => {
        const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
        return { value: o.officer_id, label: `#${o.officer_id} · ${u.full_name || 'Officer'} [${o.badge_number}]` };
      }),
    crime_categories: dbStore.crime_categories
      .slice()
      .sort((a, b) => a.category_id - b.category_id)
      .map((r) => ({ value: r.category_id, label: `#${r.category_id} · ${r.category_name} (${r.severity_level})` })),
    crime_reports: dbStore.crime_reports
      .slice()
      .sort((a, b) => b.report_id - a.report_id)
      .map((r) => ({ value: r.report_id, label: `#${r.report_id} · ${r.fir_number} — ${r.title.slice(0, 36)}` })),
    evidence: dbStore.evidence
      .slice()
      .sort((a, b) => b.evidence_id - a.evidence_id)
      .map((r) => ({ value: r.evidence_id, label: `#${r.evidence_id} · ${r.title.slice(0, 40)}` })),
  };
}

function loadDossierPayload(fir) {
  const rid = fir.report_id;
  const t0 = performance.now();

  const persons = dbStore.suspects_and_witnesses
    .filter((p) => p.report_id === rid)
    .sort((a, b) => b.person_id - a.person_id);

  const evidenceItems = dbStore.evidence
    .filter((e) => e.report_id === rid)
    .map((e) => {
      const u = dbStore.users.find((x) => x.user_id === e.uploaded_by_user_id) || {};
      return { ...e, uploaded_by_name: u.full_name || 'Unknown' };
    })
    .sort((a, b) => b.evidence_id - a.evidence_id);

  const evIds = new Set(evidenceItems.map((e) => e.evidence_id));
  const custodyLogs = dbStore.chain_of_custody_logs
    .filter((c) => evIds.has(c.evidence_id))
    .map((c) => {
      const ev = evidenceItems.find((e) => e.evidence_id === c.evidence_id) || {};
      const off = c.handled_by_officer_id ? dbStore.officers.find((o) => o.officer_id === c.handled_by_officer_id) : null;
      const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        ...c,
        evidence_title: ev.title || '',
        handler_name: ou ? ou.full_name : null,
        badge_number: off ? off.badge_number : null,
      };
    })
    .sort((a, b) => b.custody_id - a.custody_id);

  const invLogs = dbStore.investigation_logs
    .filter((il) => il.report_id === rid)
    .map((il) => {
      const off = il.officer_id ? dbStore.officers.find((o) => o.officer_id === il.officer_id) : null;
      const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        ...il,
        officer_name: ou ? ou.full_name : null,
        badge_number: off ? off.badge_number : null,
      };
    })
    .sort((a, b) => b.log_id - a.log_id);

  const linkedDocuments = dbStore.documents
    .filter((d) => d.crime_report_id === rid)
    .map(formatDocumentRow)
    .sort((a, b) => b.document_id - a.document_id);

  recordSql(
    'Load FIR Dossier Sub-Records',
    'SELECT * FROM suspects_and_witnesses / evidence / documents / chain_of_custody_logs / investigation_logs WHERE report_id = ?;',
    performance.now() - t0,
    persons.length + evidenceItems.length + custodyLogs.length + invLogs.length + linkedDocuments.length
  );

  return {
    report: fir,
    persons,
    evidence: evidenceItems,
    documents: linkedDocuments,
    custody_logs: custodyLogs,
    investigation_logs: invLogs,
    sql_stream: RECENT_SQL_STREAM,
  };
}

// ============================================================================
// Page Routes (EJS) — Strictly Auth-Gated
// ============================================================================
app.get('/', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) return res.redirect(req.sessionExpired ? '/login?expired=1' : '/login');
  return res.redirect('/dashboard');
});

app.get('/login', (req, res) => {
  const user = getAuthenticatedUser(req);
  return res.render('login', {
    active_page: 'login',
    demo_mode: IS_DEMO_MODE,
    expired: req.query.expired === '1',
    current_user: user,
  });
});

app.get('/dashboard', requireAuthPage, (req, res) => {
  res.render('dashboard', { active_page: 'dashboard', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/reports', requireAuthPage, (req, res) => {
  res.render('reports', { active_page: 'reports', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/file-fir', requireAuthPage, (req, res) => {
  res.render('file_fir', { active_page: 'file-fir', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/workbench', requireAuthPage, (req, res) => {
  res.render('workbench', { active_page: 'workbench', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/db-manager', requireAuthPage, (req, res) => {
  if (req.activeUser.role !== 'admin') {
    return res.redirect('/dashboard?denied=1');
  }
  return res.render('db_manager', { active_page: 'db-manager', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/sql-console', requireAuthPage, (req, res) => {
  if (req.activeUser.role === 'citizen') {
    return res.redirect('/dashboard?denied=1');
  }
  return res.render('sql_console', { active_page: 'sql-console', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/evidence', requireAuthPage, (req, res) => {
  return res.render('evidence', { active_page: 'evidence', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/crime-map', requireAuthPage, (req, res) => {
  return res.render('crime-map', { active_page: 'crime-map', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/operations', requireAuthPage, (req, res) => {
  return res.render('operations', { active_page: 'operations', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/reports-center', requireAuthPage, (req, res) => {
  return res.render('reports-center', { active_page: 'reports-center', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/admin', requireAuthPage, (req, res) => {
  if (req.activeUser.role !== 'admin') {
    return res.redirect('/dashboard?denied=1');
  }
  return res.render('admin_panel', { active_page: 'admin', current_user: req.activeUser, demo_mode: IS_DEMO_MODE });
});

app.get('/reports/:report_id/print', requireAuthPage, (req, res) => {
  const rid = Number(req.params.report_id);
  const fir = getFullFirSummary().find((r) => r.report_id === rid);
  if (!fir) return res.status(404).send('FIR Record Not Found');
  if (!canAccessReport(req.activeUser, fir)) return res.status(403).send('Access Denied to Requested FIR Dossier');
  const payload = loadDossierPayload(fir);
  return res.render('printable_fir', {
    fir: payload.report,
    persons: payload.persons.slice().reverse(),
    evidence_items: payload.evidence.slice().reverse(),
    custody_logs: payload.custody_logs.slice().reverse(),
    inv_logs: payload.investigation_logs.slice().reverse(),
  });
});

// ============================================================================
// Authentication & Session API
// ============================================================================
app.get('/api/auth/session', (req, res) => {
  const user = getAuthenticatedUser(req);
  if (!user) {
    return res.json({
      authenticated: false,
      expired: Boolean(req.sessionExpired),
      user: null,
      demo_mode: IS_DEMO_MODE,
      personas: getDemoPersonasList(),
    });
  }

  let personas = [];
  if (IS_DEMO_MODE) {
    personas = getDemoPersonasList();
    if (!personas.some((p) => p.user_id === user.user_id)) {
      personas.push({
        user_id: user.user_id,
        full_name: user.full_name,
        email: user.email,
        role: user.role,
        officer_id: user.officer_id,
        badge_number: user.badge_number,
        rank: user.rank,
        station_name: user.station_name,
      });
    }
  } else {
    personas = [user];
  }

  return res.json({
    authenticated: true,
    user,
    demo_mode: IS_DEMO_MODE,
    personas,
    max_upload_mb: MAX_DOCUMENT_UPLOAD_MB,
    sql_stream: RECENT_SQL_STREAM,
  });
});

app.post('/api/auth/login', checkLoginRateLimit, (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const remember = Boolean(req.body?.remember);

  if (!email || !password) {
    return res.status(400).json({ error: 'Email address and password are required.' });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Please enter a valid email address.' });
  }

  const row = dbStore.users.find((u) => u.email.toLowerCase() === email);
  if (!row || !verifyPassword(row.password_hash, password)) {
    recordIpLoginFailure(req);
    recordFailedLogin(email, getClientIp(req), row ? 'Password mismatch' : 'Unknown email');
    return res.status(401).json({ error: 'Invalid credentials. Verify email and password.' });
  }

  resetIpLoginFailure(req);
  return req.session.regenerate((err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to establish secure session.' });
    }
    req.session.user_id = row.user_id;
    req.session.remember = remember;
    req.session.authenticated_at = Date.now();
    req.session.last_activity = Date.now();
    req.session.cookie.maxAge = remember ? REMEMBER_SESSION_MS : IDLE_SESSION_MS;
    req.session.cookie.sameSite = req.secure ? 'none' : 'lax';

    const user = buildPublicUserProfile(row);
    addAuditEvent({
      actorUserId: row.user_id,
      actorName: row.full_name,
      actorRole: row.role,
      eventCategory: 'auth',
      action: 'LOGIN_SUCCESS',
      entityType: 'users',
      entityId: row.user_id,
      summary: `${row.full_name} (${row.role}) authenticated session`,
      ipAddress: getClientIp(req),
    });
    persistDatabase();
    recordSql(
      'Authenticate Session',
      'SELECT user_id, full_name, email, role FROM users WHERE email = ?;',
      0.4,
      1
    );
    return res.json({
      ok: true,
      redirect: '/dashboard',
      user,
      ai_available: isGeminiConfigured(),
      sql_stream: RECENT_SQL_STREAM,
    });
  });
});

app.post('/api/auth/register', (req, res) => {
  const fullName = String(req.body?.full_name || '').trim();
  const email = String(req.body?.email || '').trim().toLowerCase();
  const phone = String(req.body?.phone || '').trim();
  const password = String(req.body?.password || '');

  if (fullName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || phone.length < 6 || password.length < 6) {
    return res.status(400).json({
      error: 'Valid full name, email address, phone number, and password (min 6 characters) are required.',
    });
  }
  if (dbStore.users.some((u) => u.email.toLowerCase() === email)) {
    return res.status(409).json({ error: 'An account already exists with this email address.' });
  }

  const newUser = {
    user_id: nextId('users'),
    full_name: fullName,
    email,
    phone,
    password_hash: hashPassword(password),
    role: 'citizen',
    is_verified: 1,
    created_at: nowTimestamp(),
  };
  dbStore.users.push(newUser);

  addNotification({
    category: 'system',
    severity: 'info',
    title: 'Welcome to SentinelDB Citizen Portal',
    message: `Account verified for ${fullName}. You can submit FIRs and attach verified documents.`,
    targetRole: 'citizen',
    recipientUserId: newUser.user_id,
  });
  addAuditEvent({
    actorUserId: newUser.user_id,
    actorName: newUser.full_name,
    actorRole: 'citizen',
    eventCategory: 'auth',
    action: 'CITIZEN_REGISTERED',
    entityType: 'users',
    entityId: newUser.user_id,
    summary: `Citizen account created: ${fullName} (${email})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  return req.session.regenerate((err) => {
    if (err) {
      return res.status(500).json({ error: 'Account created, but session initialization failed.' });
    }
    req.session.user_id = newUser.user_id;
    req.session.remember = false;
    req.session.authenticated_at = Date.now();
    req.session.last_activity = Date.now();
    req.session.cookie.maxAge = IDLE_SESSION_MS;
    req.session.cookie.sameSite = req.secure ? 'none' : 'lax';

    const user = buildPublicUserProfile(newUser);
    return res.status(201).json({
      ok: true,
      redirect: '/dashboard',
      user,
      sql_stream: RECENT_SQL_STREAM,
    });
  });
});

app.post('/api/auth/logout', (req, res) => {
  if (!req.session) return res.json({ ok: true, redirect: '/login' });
  return req.session.destroy(() => {
    res.clearCookie('sentineldb.sid');
    return res.json({ ok: true, redirect: '/login' });
  });
});

app.post('/api/auth/forgot-password', (req, res) => {
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Please provide a valid email address.' });
  }
  const existing = dbStore.users.find((u) => u.email.toLowerCase() === email);
  if (existing) {
    addNotification({
      category: 'system',
      severity: 'warning',
      title: 'Credential Reset Requested',
      message: `Password recovery directive queued for ${existing.full_name} (${existing.role}).`,
      targetRole: 'admin',
    });
  }
  return res.json({
    ok: true,
    message: 'If an account matches that email address, a secure recovery directive has been logged for review.',
  });
});

app.post('/api/auth/switch', (req, res) => {
  if (!IS_DEMO_MODE) {
    return res.status(403).json({ error: 'Demo persona switching is disabled in production.' });
  }
  const userId = Number(req.body?.user_id);
  if (!userId) return res.status(400).json({ error: 'user_id is required' });
  const row = dbStore.users.find((u) => u.user_id === userId);
  if (!row) return res.status(404).json({ error: 'Persona account not found' });

  return req.session.regenerate((err) => {
    if (err) {
      return res.status(500).json({ error: 'Failed to switch session' });
    }
    req.session.user_id = row.user_id;
    req.session.remember = false;
    req.session.authenticated_at = Date.now();
    req.session.last_activity = Date.now();
    req.session.cookie.maxAge = IDLE_SESSION_MS;
    req.session.cookie.sameSite = req.secure ? 'none' : 'lax';
    const user = buildPublicUserProfile(row);
    return res.json({ ok: true, redirect: '/dashboard', user, sql_stream: RECENT_SQL_STREAM });
  });
});

// ============================================================================
// Metadata & Role-Adaptive Analytics API
// ============================================================================
app.get('/api/meta', requireAuthApi, (req, res) => {
  const t0 = performance.now();
  const categories = dbStore.crime_categories.slice().sort((a, b) => a.category_id - b.category_id);
  const stations = dbStore.police_stations.slice().sort((a, b) => a.station_id - b.station_id);
  const officers = dbStore.officers
    .map((o) => {
      const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
      const ps = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
      return {
        officer_id: o.officer_id,
        user_id: o.user_id,
        badge_number: o.badge_number,
        rank: o.rank,
        specialization: o.specialization,
        station_id: o.station_id,
        active_case_count: o.active_case_count,
        full_name: u.full_name || '',
        station_name: ps.station_name || '',
      };
    })
    .sort((a, b) => a.officer_id - b.officer_id);
  recordSql('Load Metadata (Categories/Stations/Officers)', 'SELECT * FROM crime_categories, police_stations, officers;', performance.now() - t0, categories.length + stations.length + officers.length);
  res.json({ categories, stations, officers, sql_stream: RECENT_SQL_STREAM });
});

app.get('/api/analytics', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const t0 = performance.now();
  const range = String(req.query.range || 'all').trim();
  const dateFrom = String(req.query.date_from || '').trim();
  const dateTo = String(req.query.date_to || '').trim();
  const stationFilter = String(req.query.station_id || 'ALL').trim();
  const categoryFilter = String(req.query.category_id || 'ALL').trim();
  const severityFilter = String(req.query.severity || 'ALL').trim();
  const statusFilter = String(req.query.status || 'ALL').trim();

  const allSummaries = getFullFirSummary();
  const stationStats = getStationPerformanceAnalytics().sort((a, b) => b.total_cases - a.total_cases || a.station_id - b.station_id);
  const overdueCases = getOverdueSlaCases();

  let relevantReports = user.role === 'citizen'
    ? allSummaries.filter((r) => r.reporter_id === user.user_id)
    : allSummaries;

  // Apply dynamic interactive dashboard filters
  const rangeDaysMap = { today: 1, '7d': 7, '30d': 30, '90d': 90 };
  if (rangeDaysMap[range]) {
    const cutoff = Date.now() - rangeDaysMap[range] * 24 * 60 * 60 * 1000;
    relevantReports = relevantReports.filter((r) => new Date(r.created_at.replace(' ', 'T') + 'Z').getTime() >= cutoff);
  }
  if (dateFrom) relevantReports = relevantReports.filter((r) => String(r.created_at).slice(0, 10) >= dateFrom);
  if (dateTo) relevantReports = relevantReports.filter((r) => String(r.created_at).slice(0, 10) <= dateTo);
  if (stationFilter !== 'ALL') relevantReports = relevantReports.filter((r) => r.station_id === Number(stationFilter));
  if (categoryFilter !== 'ALL') relevantReports = relevantReports.filter((r) => r.category_id === Number(categoryFilter));
  if (severityFilter !== 'ALL') relevantReports = relevantReports.filter((r) => r.severity_level === severityFilter);
  if (statusFilter !== 'ALL') relevantReports = relevantReports.filter((r) => r.status === statusFilter);

  const byCategory = dbStore.crime_categories
    .map((cc) => {
      const cases = relevantReports.filter((cr) => cr.category_id === cc.category_id);
      return {
        category_id: cc.category_id,
        category_name: cc.category_name,
        severity_level: cc.severity_level,
        total_cases: cases.length,
        resolved_cases: cases.filter((cr) => cr.status === 'Resolved' || cr.status === 'Closed').length,
      };
    })
    .filter((c) => user.role !== 'citizen' || c.total_cases > 0)
    .sort((a, b) => b.total_cases - a.total_cases || a.category_id - b.category_id);

  const statusMap = new Map();
  for (const cr of relevantReports) {
    statusMap.set(cr.status, (statusMap.get(cr.status) || 0) + 1);
  }
  const byStatus = Array.from(statusMap.entries()).map(([status, count]) => ({ status, count }));

  const severityLevels = ['Critical', 'High', 'Medium', 'Low'];
  const bySeverity = severityLevels.map((sev) => ({
    severity: sev,
    count: relevantReports.filter((r) => r.severity_level === sev).length,
  }));

  // Monthly & Weekly chronological crime trends
  const monthBuckets = new Map();
  for (const r of relevantReports) {
    const ym = String(r.created_at || '').slice(0, 7);
    if (!ym) continue;
    if (!monthBuckets.has(ym)) monthBuckets.set(ym, { period: ym, total: 0, resolved: 0, critical: 0 });
    const b = monthBuckets.get(ym);
    b.total += 1;
    if (['Resolved', 'Closed'].includes(r.status)) b.resolved += 1;
    if (r.severity_level === 'Critical') b.critical += 1;
  }
  const monthlyTrends = Array.from(monthBuckets.values()).sort((a, b) => a.period.localeCompare(b.period));

  const officerLoad = dbStore.officers
    .map((o) => {
      const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
      const ps = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
      const resolvedCount = dbStore.crime_reports.filter(
        (cr) => cr.assigned_officer_id === o.officer_id && (cr.status === 'Resolved' || cr.status === 'Closed')
      ).length;
      const totalAssigned = dbStore.crime_reports.filter((cr) => cr.assigned_officer_id === o.officer_id).length;
      return {
        officer_id: o.officer_id,
        badge_number: o.badge_number,
        rank: o.rank,
        specialization: o.specialization,
        active_case_count: o.active_case_count,
        full_name: u.full_name || '',
        station_name: ps.station_name || '',
        resolved_count: resolvedCount,
        total_assigned: totalAssigned,
      };
    })
    .sort((a, b) => b.active_case_count - a.active_case_count || a.officer_id - b.officer_id);

  const officerLeaderboard = officerLoad
    .slice()
    .sort((a, b) => b.resolved_count - a.resolved_count || b.total_assigned - a.total_assigned);

  const tableCounts = {};
  for (const tname of Object.keys(TABLE_REGISTRY)) {
    tableCounts[tname] = dbStore[tname].length;
  }

  const evidenceVerifiedIds = new Set(
    dbStore.chain_of_custody_logs.filter((c) => c.action === 'Verified').map((c) => c.evidence_id)
  );
  const relevantIds = new Set(relevantReports.map((r) => r.report_id));
  const pendingEvidenceVerification = dbStore.evidence.filter((e) => !evidenceVerifiedIds.has(e.evidence_id)).length;

  const evidenceStats = {
    total_evidence: dbStore.evidence.length,
    verified_evidence: evidenceVerifiedIds.size,
    pending_evidence_verification: pendingEvidenceVerification,
    total_documents: dbStore.documents.length,
    verified_documents: dbStore.documents.filter((d) => d.verification_status === 'Verified').length,
    flagged_documents: dbStore.documents.filter((d) => d.verification_status === 'Modified' || d.verification_status === 'Missing').length,
    pending_documents: dbStore.documents.filter((d) => d.verification_status === 'Pending').length,
  };

  const latestEvidence = dbStore.evidence
    .filter((e) => user.role !== 'citizen' || relevantIds.has(e.report_id))
    .slice()
    .sort((a, b) => b.evidence_id - a.evidence_id)
    .slice(0, 6)
    .map((e) => {
      const rep = allSummaries.find((r) => r.report_id === e.report_id);
      return {
        evidence_id: e.evidence_id,
        report_id: e.report_id,
        fir_number: rep ? rep.fir_number : `#${e.report_id}`,
        title: e.title,
        evidence_type: e.evidence_type,
        file_size_kb: e.file_size_kb,
        sha256_prefix: String(e.sha256_hash).slice(0, 14),
        verified_custody: evidenceVerifiedIds.has(e.evidence_id),
        collected_at: e.collected_at,
      };
    });

  const recentSystemActivity = dbStore.investigation_logs
    .filter((l) => user.role !== 'citizen' || relevantIds.has(l.report_id))
    .slice()
    .sort((a, b) => b.log_id - a.log_id)
    .slice(0, 10)
    .map((l) => {
      const rep = dbStore.crime_reports.find((r) => r.report_id === l.report_id);
      const off = l.officer_id ? dbStore.officers.find((o) => o.officer_id === l.officer_id) : null;
      const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        log_id: l.log_id,
        report_id: l.report_id,
        fir_number: rep ? rep.fir_number : `#${l.report_id}`,
        action_taken: l.action_taken,
        previous_status: l.previous_status,
        new_status: l.new_status,
        officer_name: ou ? ou.full_name : 'System',
        remarks: l.remarks,
        updated_at: l.updated_at,
      };
    });

  const resolvedCount = relevantReports.filter((r) => ['Resolved', 'Closed'].includes(r.status)).length;
  const kpis = {
    total_firs: relevantReports.length,
    pending_firs: relevantReports.filter((r) => r.status === 'Pending').length,
    active_firs: relevantReports.filter((r) => ['Assigned', 'Under Investigation', 'Charge Sheet Filed'].includes(r.status)).length,
    resolved_firs: resolvedCount,
    resolution_rate_pct: relevantReports.length ? Number(((resolvedCount * 100) / relevantReports.length).toFixed(1)) : 0,
    critical_firs: relevantReports.filter((r) => r.severity_level === 'Critical').length,
    total_officers: dbStore.officers.length,
    total_stations: dbStore.police_stations.length,
    pending_evidence_verification: pendingEvidenceVerification,
  };

  let rolePayload = {};
  if (user.role === 'admin') {
    rolePayload = {
      role: 'admin',
      evidence_stats: evidenceStats,
      recent_activity: recentSystemActivity,
    };
  } else if (user.role === 'officer') {
    const myCases = relevantReports.filter((r) => r.assigned_officer_id === user.officer_id);
    const stationPending = relevantReports.filter((r) => r.status === 'Pending' && (!user.station_id || r.station_id === user.station_id));
    const myCaseIds = new Set(myCases.map((c) => c.report_id));
    const myDocs = dbStore.documents.filter((d) => myCaseIds.has(d.crime_report_id) || d.uploader_id === user.user_id);
    const awaitingVerification = myDocs.filter((d) => d.verification_status !== 'Verified').length +
      dbStore.evidence.filter((e) => myCaseIds.has(e.report_id) && !evidenceVerifiedIds.has(e.evidence_id)).length;

    const deadlines = myCases
      .filter((c) => !['Resolved', 'Closed'].includes(c.status))
      .map((c) => ({
        report_id: c.report_id,
        fir_number: c.fir_number,
        title: c.title,
        severity_level: c.severity_level,
        status: c.status,
        sla_hours: c.sla_hours,
        hours_elapsed: c.hours_elapsed,
        hours_overdue: c.hours_overdue,
        remaining_hours: Number(Math.max(0, c.sla_hours - c.hours_elapsed).toFixed(1)),
      }))
      .sort((a, b) => b.hours_overdue - a.hours_overdue || a.remaining_hours - b.remaining_hours);

    const myRecentActivity = recentSystemActivity.filter((a) => myCaseIds.has(a.report_id));
    rolePayload = {
      role: 'officer',
      assigned_count: myCases.length,
      assigned_active: myCases.filter((c) => !['Resolved', 'Closed'].includes(c.status)).length,
      pending_count: stationPending.length,
      critical_count: myCases.filter((c) => c.severity_level === 'Critical').length,
      awaiting_verification: awaitingVerification,
      personal_workload: user.active_case_count ?? myCases.filter((c) => !['Resolved', 'Closed'].includes(c.status)).length,
      assigned_cases: myCases.slice(0, 8),
      deadlines: deadlines.slice(0, 8),
      recent_activity: myRecentActivity.length ? myRecentActivity : recentSystemActivity.slice(0, 5),
    };
  } else {
    const myFirs = relevantReports.slice().sort((a, b) => b.report_id - a.report_id);
    const myIds = new Set(myFirs.map((r) => r.report_id));
    const myDocs = dbStore.documents.filter((d) => d.uploader_id === user.user_id || myIds.has(d.crime_report_id));
    const myUpdates = dbStore.investigation_logs
      .filter((l) => myIds.has(l.report_id))
      .sort((a, b) => b.log_id - a.log_id)
      .slice(0, 10)
      .map((l) => {
        const rep = myFirs.find((r) => r.report_id === l.report_id);
        const off = l.officer_id ? dbStore.officers.find((o) => o.officer_id === l.officer_id) : null;
        const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
        return {
          log_id: l.log_id,
          report_id: l.report_id,
          fir_number: rep ? rep.fir_number : `#${l.report_id}`,
          fir_title: rep ? rep.title : '',
          action_taken: l.action_taken,
          previous_status: l.previous_status,
          new_status: l.new_status,
          officer_name: ou ? ou.full_name : 'Assigned Precinct',
          remarks: l.remarks,
          updated_at: l.updated_at,
        };
      });
    const myNotifs = getNotificationsForUser(user);
    rolePayload = {
      role: 'citizen',
      my_firs_count: myFirs.length,
      active_count: myFirs.filter((r) => !['Resolved', 'Closed'].includes(r.status)).length,
      resolved_count: myFirs.filter((r) => ['Resolved', 'Closed'].includes(r.status)).length,
      pending_count: myFirs.filter((r) => r.status === 'Pending').length,
      my_documents_count: myDocs.length,
      unread_notifications: myNotifs.filter((n) => !n.is_read).length,
      my_firs: myFirs,
      recent_updates: myUpdates,
    };
  }

  recordSql('Query Station & SLA Analytics Views', 'SELECT * FROM vw_station_performance_analytics, vw_overdue_sla_cases;', performance.now() - t0, stationStats.length + overdueCases.length);
  return res.json({
    kpis,
    evidence_stats: user.role === 'citizen' ? null : evidenceStats,
    overdue_count: user.role === 'citizen' ? 0 : overdueCases.length,
    overdue_cases: user.role === 'citizen' ? [] : overdueCases,
    station_stats: user.role === 'citizen' ? [] : stationStats,
    station_contacts: dbStore.police_stations,
    by_category: byCategory,
    by_status: byStatus,
    by_severity: bySeverity,
    monthly_trends: monthlyTrends,
    officer_load: user.role === 'citizen' ? [] : officerLoad,
    officer_leaderboard: user.role === 'citizen' ? [] : officerLeaderboard,
    latest_evidence: latestEvidence,
    recent_firs: relevantReports.slice().sort((a, b) => b.report_id - a.report_id).slice(0, 6),
    investigation_timeline: recentSystemActivity,
    table_counts: user.role === 'citizen' ? {} : tableCounts,
    role_dashboard: rolePayload,
    sql_stream: RECENT_SQL_STREAM,
  });
});

// ============================================================================
// FIR / Case Reports CRUD & Workflows
// ============================================================================
app.get('/api/stations/recommend', requireAuthApi, (req, res) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lng);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    return res.status(400).json({ error: 'Valid lat and lng query parameters are required.' });
  }
  const ranked = recommendPoliceStation(lat, lng);
  return res.json({ recommended: ranked[0] || null, stations: ranked });
});

app.post('/api/reports/check-duplicate', requireAuthApi, (req, res) => {
  const body = req.body || {};
  const matches = detectSimilarReports({
    title: body.title || '',
    description: body.description || '',
    category_id: body.category_id,
    station_id: body.station_id,
    latitude: body.latitude,
    longitude: body.longitude,
  }).filter((m) => req.activeUser.role !== 'citizen' || m.status !== 'Closed');
  const rankedStations = body.latitude && body.longitude
    ? recommendPoliceStation(Number(body.latitude), Number(body.longitude))
    : [];
  return res.json({
    matches,
    has_potential_duplicate: matches.length > 0,
    recommended_station: rankedStations[0] || null,
  });
});

app.get('/api/reports', requireAuthApi, (req, res) => {
  const t0 = performance.now();
  const user = req.activeUser;
  const q = String(req.query.q || '').trim().toLowerCase();
  const reporterQ = String(req.query.reporter || '').trim().toLowerCase();
  const suspectQ = String(req.query.suspect || '').trim().toLowerCase();
  const status = String(req.query.status || 'ALL').trim();
  const severity = String(req.query.severity || 'ALL').trim();
  const station = String(req.query.station || 'ALL').trim();
  const category = String(req.query.category || 'ALL').trim();
  const officer = String(req.query.officer || 'ALL').trim();
  const scope = String(req.query.scope || 'all').trim();
  const sort = String(req.query.sort || 'newest').trim();
  const dateFrom = String(req.query.date_from || '').trim();
  const dateTo = String(req.query.date_to || '').trim();

  let rows = getFullFirSummary();
  if (user.role === 'citizen') {
    rows = rows.filter((r) => r.reporter_id === user.user_id);
  }
  if (status !== 'ALL') rows = rows.filter((r) => r.status === status);
  if (severity !== 'ALL') rows = rows.filter((r) => r.severity_level === severity);
  if (category !== 'ALL') rows = rows.filter((r) => r.category_id === Number(category));
  if (officer !== 'ALL') {
    if (officer === 'UNASSIGNED') rows = rows.filter((r) => !r.assigned_officer_id);
    else rows = rows.filter((r) => r.assigned_officer_id === Number(officer));
  }
  if (station !== 'ALL') {
    if (/^\d+$/.test(station)) rows = rows.filter((r) => r.station_id === Number(station));
    else rows = rows.filter((r) => r.station_name === station);
  }
  if (dateFrom) rows = rows.filter((r) => String(r.created_at).slice(0, 10) >= dateFrom);
  if (dateTo) rows = rows.filter((r) => String(r.created_at).slice(0, 10) <= dateTo);
  if (scope === 'mine') {
    if (user.role === 'citizen') rows = rows.filter((r) => r.reporter_id === user.user_id);
    else if (user.role === 'officer' && user.officer_id) rows = rows.filter((r) => r.assigned_officer_id === user.officer_id);
  } else if (scope === 'station' && user.station_id) {
    rows = rows.filter((r) => r.station_id === user.station_id);
  }
  if (reporterQ) {
    rows = rows.filter((r) => String(r.reporter_name || '').toLowerCase().includes(reporterQ));
  }
  if (suspectQ) {
    const matchedIds = new Set(
      dbStore.suspects_and_witnesses
        .filter((p) => p.full_name.toLowerCase().includes(suspectQ) || (p.identifying_marks || '').toLowerCase().includes(suspectQ))
        .map((p) => p.report_id)
    );
    rows = rows.filter((r) => matchedIds.has(r.report_id));
  }
  if (q) {
    rows = rows.filter((r) =>
      [r.fir_number, r.title, r.description, r.category_name, r.ipc_bns_section, r.location_address, r.station_name, r.officer_name || '', r.reporter_name || '']
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }

  if (sort === 'oldest') rows.sort((a, b) => a.report_id - b.report_id);
  else if (sort === 'priority_desc') rows.sort((a, b) => b.priority_score - a.priority_score || b.report_id - a.report_id);
  else if (sort === 'sla_risk') rows.sort((a, b) => b.hours_overdue - a.hours_overdue || b.hours_elapsed - a.hours_elapsed);
  else if (sort === 'status') rows.sort((a, b) => a.status.localeCompare(b.status) || b.report_id - a.report_id);
  else rows.sort((a, b) => b.report_id - a.report_id);

  recordSql('Query Case Workspace (vw_full_fir_summary)', 'SELECT * FROM vw_full_fir_summary ORDER BY report_id DESC;', performance.now() - t0, rows.length);
  res.json({ reports: rows, total: rows.length, sql_stream: RECENT_SQL_STREAM });
});

app.post(
  '/api/reports',
  requireAuthApi,
  evidenceUpload.fields([
    { name: 'evidence_file', maxCount: 1 },
    { name: 'evidence_files', maxCount: 8 },
  ]),
  (req, res) => {
    try {
      const user = req.activeUser;
      const form = req.body || {};
      const title = String(form.title || '').trim();
      const description = String(form.description || '').trim() || 'Initial citizen/officer incident intake report.';
      const categoryId = form.category_id;
      const stationId = form.station_id;
      const incidentDate = String(form.incident_date || '').trim() || nowTimestamp();
      const locationAddress = String(form.location_address || '').trim() || 'Metro City Jurisdiction';
      const isAnonymous = ['1', 'true', 'on', 'yes'].includes(String(form.is_anonymous || '0').toLowerCase()) ? 1 : 0;
      const assignedOfficerId = user.role !== 'citizen' && form.assigned_officer_id ? Number(form.assigned_officer_id) : null;

      if (!title || !categoryId || !stationId) {
        return res.status(400).json({ error: 'title, category_id, and station_id are required' });
      }
      const cat = dbStore.crime_categories.find((c) => c.category_id === Number(categoryId));
      if (!cat) return res.status(400).json({ error: 'Invalid category_id' });
      const stationObj = dbStore.police_stations.find((s) => s.station_id === Number(stationId));
      if (!stationObj) return res.status(400).json({ error: 'Invalid station_id' });

      const sevPriority = { Critical: 95, High: 82, Medium: 60, Low: 35 };
      const priorityScore = Number(form.priority_score || sevPriority[cat.severity_level] || 50);

      const maxId = dbStore.crime_reports.reduce((m, r) => Math.max(m, r.report_id), 0);
      let nextSeq = 101 + maxId;
      let firNumber = `FIR-2026-${String(nextSeq).padStart(4, '0')}`;
      while (dbStore.crime_reports.some((r) => r.fir_number === firNumber)) {
        nextSeq += 1;
        firNumber = `FIR-2026-${String(nextSeq).padStart(4, '0')}`;
      }

      const reporterId = user.role === 'admin' && form.reporter_id ? Number(form.reporter_id) : user.user_id;
      const now = nowTimestamp();
      const t0 = performance.now();

      const newReport = {
        report_id: nextId('crime_reports'),
        fir_number: firNumber,
        reporter_id: reporterId,
        category_id: Number(categoryId),
        station_id: Number(stationId),
        assigned_officer_id: null,
        title,
        description,
        incident_date: incidentDate,
        location_address: locationAddress,
        latitude: form.latitude ? Number(form.latitude) : stationObj.latitude,
        longitude: form.longitude ? Number(form.longitude) : stationObj.longitude,
        is_anonymous: isAnonymous,
        priority_score: priorityScore,
        status: 'Pending',
        created_at: now,
        updated_at: now,
      };
      dbStore.crime_reports.push(newReport);

      if (assignedOfficerId) {
        applyReportUpdateWithTriggers(newReport, 'Assigned', assignedOfficerId, now);
        const off = dbStore.officers.find((o) => o.officer_id === assignedOfficerId);
        if (off) {
          addNotification({
            category: 'assignment',
            severity: 'warning',
            title: `Case Assigned: ${firNumber}`,
            message: `${title} assigned immediately at intake.`,
            recipientUserId: off.user_id,
            relatedReportId: newReport.report_id,
          });
        }
      }

      // Support optional initial Suspect/Witness/Victim entries from intake form
      if (form.persons_json) {
        try {
          const parsedPersons = JSON.parse(form.persons_json);
          if (Array.isArray(parsedPersons)) {
            for (const p of parsedPersons.slice(0, 6)) {
              if (!p || !p.full_name) continue;
              dbStore.suspects_and_witnesses.push({
                person_id: nextId('suspects_and_witnesses'),
                report_id: newReport.report_id,
                person_type: ['Suspect', 'Witness', 'Victim'].includes(p.person_type) ? p.person_type : 'Witness',
                full_name: String(p.full_name).trim(),
                age: p.age ? Number(p.age) : null,
                gender: p.gender ? String(p.gender).trim() : null,
                identifying_marks: p.identifying_marks ? String(p.identifying_marks).trim() : null,
                statement_or_notes: p.statement_or_notes ? String(p.statement_or_notes).trim() : null,
                custody_status: ['At Large', 'Detained', 'Cleared', 'N/A'].includes(p.custody_status) ? p.custody_status : 'N/A',
                added_at: now,
              });
            }
          }
        } catch {
          // Ignore malformed optional persons_json
        }
      }

      const uploadedFiles = [
        ...(req.file ? [req.file] : []),
        ...((req.files && req.files.evidence_file) || []),
        ...((req.files && req.files.evidence_files) || []),
      ];
      for (let i = 0; i < uploadedFiles.length; i++) {
        const fObj = uploadedFiles[i];
        if (!fObj || !fObj.originalname) continue;
        const fmeta = saveUploadedEvidence(fObj);
        const evType = form.evidence_type || 'Crime Scene Photo';
        const baseTitle = String(form.evidence_title || '').trim();
        const evTitle = baseTitle ? (uploadedFiles.length > 1 ? `${baseTitle} (#${i + 1})` : baseTitle) : `Intake Proof — ${fmeta.original_filename}`;
        insertEvidenceWithTrigger({
          report_id: newReport.report_id,
          uploaded_by_user_id: reporterId,
          evidence_type: evType,
          title: evTitle,
          description: 'Uploaded during initial FIR registration.',
          file_path: fmeta.file_path,
          original_filename: fmeta.original_filename,
          file_size_kb: fmeta.file_size_kb,
          mime_type: fmeta.mime_type,
          sha256_hash: fmeta.sha256_hash,
        });
      }

      addNotification({
        category: 'fir',
        severity: cat.severity_level === 'Critical' ? 'critical' : 'info',
        title: `New FIR Filed: ${firNumber}`,
        message: `${title} (${cat.category_name} · ${cat.severity_level}).`,
        targetRole: 'staff',
        relatedReportId: newReport.report_id,
      });
      addNotification({
        category: 'fir',
        severity: 'success',
        title: `FIR Registered: ${firNumber}`,
        message: `Your report "${title}" has been filed and queued for precinct review.`,
        recipientUserId: reporterId,
        relatedReportId: newReport.report_id,
      });
      addAuditEvent({
        actorUserId: user.user_id,
        actorName: user.full_name,
        actorRole: user.role,
        eventCategory: 'fir',
        action: 'FIR_CREATED',
        entityType: 'crime_reports',
        entityId: newReport.report_id,
        summary: `Filed ${firNumber}: "${title}" (${uploadedFiles.length} evidence attachments)`,
        ipAddress: getClientIp(req),
      });
      persistDatabase();

      recordSql('Insert New FIR', 'INSERT INTO crime_reports (...) VALUES (...);', performance.now() - t0, 1);
      const created = getFullFirSummary().find((r) => r.report_id === newReport.report_id);
      return res.status(201).json({ report: created, sql_stream: RECENT_SQL_STREAM });
    } catch (err) {
      return res.status(400).json({ error: err.message || 'Failed to file FIR' });
    }
  }
);

app.get('/api/reports/:report_id', requireAuthApi, (req, res) => {
  const rid = Number(req.params.report_id);
  const fir = getFullFirSummary().find((r) => r.report_id === rid);
  if (!fir) return res.status(404).json({ error: 'FIR not found' });
  if (!canAccessReport(req.activeUser, fir)) {
    return res.status(403).json({ error: 'Access denied to this FIR dossier.' });
  }
  const payload = loadDossierPayload(fir);
  payload.related_cases = findRelatedReports(rid).filter((rc) => canAccessReport(req.activeUser, dbStore.crime_reports.find((r) => r.report_id === rc.report_id)));
  payload.tasks = dbStore.investigation_tasks.filter((t) => t.report_id === rid);
  return res.json(payload);
});

app.get('/api/reports/fir/:fir_number', requireAuthApi, (req, res) => {
  const fir = getFullFirSummary().find((r) => r.fir_number === req.params.fir_number);
  if (!fir) return res.status(404).json({ error: 'FIR not found' });
  if (!canAccessReport(req.activeUser, fir)) {
    return res.status(403).json({ error: 'Access denied to this FIR dossier.' });
  }
  const payload = loadDossierPayload(fir);
  payload.related_cases = findRelatedReports(fir.report_id).filter((rc) => canAccessReport(req.activeUser, dbStore.crime_reports.find((r) => r.report_id === rc.report_id)));
  payload.tasks = dbStore.investigation_tasks.filter((t) => t.report_id === fir.report_id);
  return res.json(payload);
});

app.put('/api/reports/:report_id', requireAuthApi, (req, res) => {
  const rid = Number(req.params.report_id);
  const user = req.activeUser;
  const current = dbStore.crime_reports.find((r) => r.report_id === rid);
  if (!current) return res.status(404).json({ error: 'FIR not found' });

  const isStaff = user.role === 'admin' || user.role === 'officer';
  const isOwnerPending = user.role === 'citizen' && Number(current.reporter_id) === Number(user.user_id) && current.status === 'Pending';
  if (!isStaff && !isOwnerPending) {
    return res.status(403).json({ error: 'Authorization denied: only staff or owning citizen (while Pending) may edit this FIR.' });
  }

  const b = req.body || {};
  if (b.title) current.title = String(b.title).trim();
  if (b.description) current.description = String(b.description).trim();
  if (b.location_address) current.location_address = String(b.location_address).trim();
  if (b.latitude !== undefined && b.latitude !== null && b.latitude !== '') current.latitude = Number(b.latitude);
  if (b.longitude !== undefined && b.longitude !== null && b.longitude !== '') current.longitude = Number(b.longitude);
  if (b.category_id && dbStore.crime_categories.some((c) => c.category_id === Number(b.category_id))) {
    current.category_id = Number(b.category_id);
    const cat = dbStore.crime_categories.find((c) => c.category_id === current.category_id);
    const sevPriority = { Critical: 95, High: 82, Medium: 60, Low: 35 };
    if (cat && !b.priority_score) current.priority_score = sevPriority[cat.severity_level] || current.priority_score;
  }
  if (b.station_id && dbStore.police_stations.some((s) => s.station_id === Number(b.station_id))) {
    current.station_id = Number(b.station_id);
  }
  if (isStaff && b.priority_score !== undefined) {
    current.priority_score = Math.min(100, Math.max(1, Number(b.priority_score)));
  }
  current.updated_at = nowTimestamp();

  dbStore.investigation_logs.push({
    log_id: nextId('investigation_logs'),
    report_id: rid,
    officer_id: user.officer_id || current.assigned_officer_id || null,
    previous_status: current.status,
    new_status: current.status,
    action_taken: 'FIR Record Amended',
    remarks: String(b.edit_reason || 'Case fields amended by authorized user.'),
    updated_at: current.updated_at,
  });

  addAuditEvent({
    actorUserId: user.user_id,
    actorName: user.full_name,
    actorRole: user.role,
    eventCategory: 'fir',
    action: 'FIR_UPDATED',
    entityType: 'crime_reports',
    entityId: rid,
    summary: `Amended ${current.fir_number}: ${current.title}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  const fir = getFullFirSummary().find((r) => r.report_id === rid);
  return res.json(loadDossierPayload(fir));
});

app.delete('/api/reports/:report_id', requireAuthApi, requireRole('admin'), (req, res) => {
  const rid = Number(req.params.report_id);
  const idx = dbStore.crime_reports.findIndex((r) => r.report_id === rid);
  if (idx === -1) return res.status(404).json({ error: 'FIR not found' });
  const existing = dbStore.crime_reports[idx];

  if (existing.assigned_officer_id !== null && !['Resolved', 'Closed'].includes(existing.status)) {
    const off = dbStore.officers.find((o) => o.officer_id === existing.assigned_officer_id);
    if (off) off.active_case_count = Math.max(0, off.active_case_count - 1);
  }

  const evIds = new Set(dbStore.evidence.filter((e) => e.report_id === rid).map((e) => e.evidence_id));
  dbStore.chain_of_custody_logs = dbStore.chain_of_custody_logs.filter((c) => !evIds.has(c.evidence_id));
  dbStore.evidence = dbStore.evidence.filter((e) => e.report_id !== rid);
  dbStore.suspects_and_witnesses = dbStore.suspects_and_witnesses.filter((p) => p.report_id !== rid);
  dbStore.investigation_logs = dbStore.investigation_logs.filter((l) => l.report_id !== rid);
  dbStore.investigation_tasks = dbStore.investigation_tasks.filter((t) => t.report_id !== rid);
  dbStore.documents.forEach((d) => { if (d.crime_report_id === rid) d.crime_report_id = null; });
  dbStore.crime_reports.splice(idx, 1);

  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'fir',
    action: 'FIR_DELETED',
    entityType: 'crime_reports',
    entityId: rid,
    summary: `Deleted ${existing.fir_number} ("${existing.title}") by Administrator`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  recordSql('Delete FIR (Admin Audit)', 'DELETE FROM crime_reports WHERE report_id = ?;', 0.6, 1);

  return res.json({ deleted_id: rid, fir_number: existing.fir_number, sql_stream: RECENT_SQL_STREAM });
});

app.put('/api/reports/:report_id/status', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const rid = Number(req.params.report_id);
  const user = req.activeUser;
  const current = dbStore.crime_reports.find((r) => r.report_id === rid);
  if (!current) return res.status(404).json({ error: 'FIR not found' });

  const data = req.body || {};
  const newStatus = data.status;
  if (newStatus && !VALID_REPORT_STATUSES.has(newStatus)) {
    return res.status(400).json({ error: `Invalid status '${newStatus}'` });
  }

  const assignedOfficerId = Object.prototype.hasOwnProperty.call(data, 'assigned_officer_id')
    ? data.assigned_officer_id
    : '__KEEP__';
  const remarks = String(data.remarks || '').trim();

  let nextStatus = newStatus || current.status;
  let nextOfficer;
  if (assignedOfficerId === '__KEEP__') {
    nextOfficer = current.assigned_officer_id;
  } else if (assignedOfficerId === null || assignedOfficerId === '' || assignedOfficerId === 'null') {
    nextOfficer = null;
  } else {
    nextOfficer = Number(assignedOfficerId);
    if (!dbStore.officers.some((o) => o.officer_id === nextOfficer)) {
      return res.status(400).json({ error: 'Invalid assigned_officer_id' });
    }
    if (nextStatus === 'Pending' && !newStatus) {
      nextStatus = 'Assigned';
    }
  }

  const t0 = performance.now();
  const prevStatus = current.status;
  const prevOfficer = current.assigned_officer_id;
  applyReportUpdateWithTriggers(current, nextStatus, nextOfficer);

  if (remarks) {
    const actorOfficerId = user.officer_id || nextOfficer || null;
    if (prevStatus !== nextStatus || prevOfficer !== nextOfficer) {
      const latestLog = dbStore.investigation_logs
        .filter((l) => l.report_id === rid)
        .sort((a, b) => b.log_id - a.log_id)[0];
      if (latestLog) {
        latestLog.remarks = remarks;
        latestLog.officer_id = actorOfficerId || latestLog.officer_id;
      }
    } else {
      dbStore.investigation_logs.push({
        log_id: nextId('investigation_logs'),
        report_id: rid,
        officer_id: actorOfficerId,
        previous_status: prevStatus,
        new_status: nextStatus,
        action_taken: 'Investigation Note Added',
        remarks,
        updated_at: nowTimestamp(),
      });
    }
  }

  if (prevOfficer !== nextOfficer && nextOfficer) {
    const off = dbStore.officers.find((o) => o.officer_id === nextOfficer);
    if (off) {
      addNotification({
        category: 'assignment',
        severity: 'warning',
        title: `Assigned to ${current.fir_number}`,
        message: `You were assigned to "${current.title}" (${nextStatus}).`,
        recipientUserId: off.user_id,
        relatedReportId: rid,
      });
    }
  }
  if (prevStatus !== nextStatus) {
    addNotification({
      category: 'status',
      severity: nextStatus === 'Resolved' || nextStatus === 'Closed' ? 'success' : 'info',
      title: `${current.fir_number} Updated: ${nextStatus}`,
      message: `${current.title} transitioned from ${prevStatus} to ${nextStatus}.`,
      recipientUserId: current.reporter_id,
      relatedReportId: rid,
    });
  }

  addAuditEvent({
    actorUserId: user.user_id,
    actorName: user.full_name,
    actorRole: user.role,
    eventCategory: prevOfficer !== nextOfficer ? 'officer' : 'fir',
    action: prevOfficer !== nextOfficer ? 'CASE_ASSIGNED_OR_HANDOVER' : 'CASE_STATUS_UPDATED',
    entityType: 'crime_reports',
    entityId: rid,
    summary: `${current.fir_number}: status ${prevStatus}->${nextStatus}, officer ${prevOfficer ?? 'NULL'}->${nextOfficer ?? 'NULL'}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  recordSql(
    'Update Case Status (Triggers Fired)',
    'UPDATE crime_reports SET status = ?, assigned_officer_id = ?, updated_at = CURRENT_TIMESTAMP WHERE report_id = ?;',
    performance.now() - t0,
    1
  );
  const fir = getFullFirSummary().find((r) => r.report_id === rid);
  return res.json(loadDossierPayload(fir));
});

// ============================================================================
// Suspects & Witnesses + Investigation Tasks API
// ============================================================================
app.post('/api/reports/:report_id/persons', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const rid = Number(req.params.report_id);
  const data = req.body || {};
  const personType = data.person_type;
  const fullName = String(data.full_name || '').trim();
  if (!personType || !fullName) {
    return res.status(400).json({ error: 'person_type and full_name are required' });
  }
  if (!dbStore.crime_reports.some((r) => r.report_id === rid)) {
    return res.status(404).json({ error: 'FIR report not found' });
  }
  const ageStr = String(data.age ?? '').trim();
  const person = {
    person_id: nextId('suspects_and_witnesses'),
    report_id: rid,
    person_type: personType,
    full_name: fullName,
    age: ageStr ? Number(ageStr) : null,
    gender: String(data.gender || '').trim() || null,
    identifying_marks: String(data.identifying_marks || '').trim() || null,
    statement_or_notes: String(data.statement_or_notes || '').trim() || null,
    custody_status: data.custody_status || 'N/A',
    added_at: nowTimestamp(),
  };
  dbStore.suspects_and_witnesses.push(person);
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'fir',
    action: 'PERSON_REGISTERED',
    entityType: 'suspects_and_witnesses',
    entityId: person.person_id,
    summary: `Registered ${personType} "${fullName}" on report #${rid}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ person, sql_stream: RECENT_SQL_STREAM });
});

app.get('/api/tasks', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const rid = req.query.report_id ? Number(req.query.report_id) : null;
  let list = dbStore.investigation_tasks.slice();
  if (rid) list = list.filter((t) => t.report_id === rid);
  const enriched = list
    .map((t) => {
      const rep = dbStore.crime_reports.find((r) => r.report_id === t.report_id);
      const off = t.assigned_officer_id ? dbStore.officers.find((o) => o.officer_id === t.assigned_officer_id) : null;
      const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        ...t,
        fir_number: rep ? rep.fir_number : `#${t.report_id}`,
        officer_name: ou ? ou.full_name : 'Unassigned',
      };
    })
    .sort((a, b) => b.task_id - a.task_id);
  return res.json({ tasks: enriched });
});

app.post('/api/tasks', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const b = req.body || {};
  const rid = Number(b.report_id);
  const title = String(b.title || '').trim();
  if (!rid || !title) return res.status(400).json({ error: 'report_id and title are required' });
  const rep = dbStore.crime_reports.find((r) => r.report_id === rid);
  if (!rep) return res.status(404).json({ error: 'FIR report not found' });

  const ts = nowTimestamp();
  const task = {
    task_id: nextId('investigation_tasks'),
    report_id: rid,
    assigned_officer_id: b.assigned_officer_id ? Number(b.assigned_officer_id) : (rep.assigned_officer_id || req.activeUser.officer_id || null),
    created_by_user_id: req.activeUser.user_id,
    title,
    priority: ['Low', 'Medium', 'High', 'Critical'].includes(b.priority) ? b.priority : 'High',
    due_at: String(b.due_at || '').trim() || ts,
    status: 'Open',
    notes: String(b.notes || '').trim() || null,
    created_at: ts,
    updated_at: ts,
  };
  dbStore.investigation_tasks.push(task);
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'fir',
    action: 'TASK_CREATED',
    entityType: 'investigation_tasks',
    entityId: task.task_id,
    summary: `Task added to ${rep.fir_number}: "${title}"`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ task });
});

app.put('/api/tasks/:task_id', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const tid = Number(req.params.task_id);
  const task = dbStore.investigation_tasks.find((t) => t.task_id === tid);
  if (!task) return res.status(404).json({ error: 'Task not found' });
  const b = req.body || {};
  if (b.status && ['Open', 'In Progress', 'Completed'].includes(b.status)) task.status = b.status;
  if (b.notes !== undefined) task.notes = String(b.notes || '').trim();
  task.updated_at = nowTimestamp();
  persistDatabase();
  return res.json({ task });
});

// ============================================================================
// Evidence Upload, Repository, SHA-256 Verification & Chain of Custody API
// ============================================================================
app.get('/api/evidence', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const allReports = getFullFirSummary();
  const accessibleIds = new Set(
    (user.role === 'citizen' ? allReports.filter((r) => r.reporter_id === user.user_id) : allReports).map((r) => r.report_id)
  );
  const items = dbStore.evidence
    .filter((e) => accessibleIds.has(e.report_id))
    .map((e) => {
      const rep = allReports.find((r) => r.report_id === e.report_id) || {};
      const up = dbStore.users.find((u) => u.user_id === e.uploaded_by_user_id) || {};
      const custody = dbStore.chain_of_custody_logs
        .filter((c) => c.evidence_id === e.evidence_id)
        .sort((a, b) => b.custody_id - a.custody_id);
      const latest = custody[0] || null;
      return {
        ...e,
        fir_number: rep.fir_number || `#${e.report_id}`,
        fir_title: rep.title || '',
        uploaded_by_name: up.full_name || 'Unknown',
        custody_count: custody.length,
        latest_action: latest ? latest.action : 'Uploaded',
        current_custodian: latest ? (latest.new_custodian || 'Precinct Locker') : 'Precinct Locker',
        verified_in_custody: custody.some((c) => c.action === 'Verified'),
      };
    })
    .sort((a, b) => b.evidence_id - a.evidence_id);

  const custodyLogs = dbStore.chain_of_custody_logs
    .filter((c) => {
      const ev = dbStore.evidence.find((e) => e.evidence_id === c.evidence_id);
      return ev && accessibleIds.has(ev.report_id);
    })
    .map((c) => {
      const ev = dbStore.evidence.find((e) => e.evidence_id === c.evidence_id) || {};
      const rep = allReports.find((r) => r.report_id === ev.report_id) || {};
      const off = c.handled_by_officer_id ? dbStore.officers.find((o) => o.officer_id === c.handled_by_officer_id) : null;
      const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
      return {
        ...c,
        evidence_title: ev.title || `EV-${c.evidence_id}`,
        report_id: ev.report_id,
        fir_number: rep.fir_number || '',
        handler_name: ou ? ou.full_name : 'System',
        badge_number: off ? off.badge_number : null,
      };
    })
    .sort((a, b) => b.custody_id - a.custody_id);

  return res.json({ evidence: items, custody_logs: custodyLogs });
});

app.post(
  '/api/reports/:report_id/evidence',
  requireAuthApi,
  evidenceUpload.fields([
    { name: 'file', maxCount: 1 },
    { name: 'files', maxCount: 8 },
  ]),
  (req, res) => {
    const rawFiles = [
      ...(req.file ? [req.file] : []),
      ...((req.files && req.files.file) || []),
      ...((req.files && req.files.files) || []),
    ];
    if (rawFiles.length === 0) return res.status(400).json({ error: "Multipart file field 'file' is required" });
    const rid = Number(req.params.report_id);
    const report = dbStore.crime_reports.find((r) => r.report_id === rid);
    if (!report) return res.status(404).json({ error: 'FIR report not found' });
    if (!canAccessReport(req.activeUser, report)) {
      return res.status(403).json({ error: 'Access denied to upload evidence to this FIR.' });
    }
    try {
      const user = req.activeUser;
      const t0 = performance.now();
      const created = [];
      for (let i = 0; i < rawFiles.length; i++) {
        const fileObj = rawFiles[i];
        const fmeta = saveUploadedEvidence(fileObj);
        const evType = req.body?.evidence_type || 'Crime Scene Photo';
        const baseTitle = String(req.body?.title || '').trim();
        const title = baseTitle ? (rawFiles.length > 1 ? `${baseTitle} (#${i + 1})` : baseTitle) : fmeta.original_filename;
        const description = String(req.body?.description || '').trim() || null;
        const uploaderId = user.role === 'admin' && req.body?.uploaded_by_user_id
          ? Number(req.body.uploaded_by_user_id)
          : user.user_id;

        const ev = insertEvidenceWithTrigger({
          report_id: rid,
          uploaded_by_user_id: uploaderId,
          evidence_type: evType,
          title,
          description,
          file_path: fmeta.file_path,
          original_filename: fmeta.original_filename,
          file_size_kb: fmeta.file_size_kb,
          mime_type: fmeta.mime_type,
          sha256_hash: fmeta.sha256_hash,
        });
        created.push(ev);

        addNotification({
          category: 'evidence',
          severity: 'info',
          title: `Evidence Sealed: ${report.fir_number}`,
          message: `${title} (${fmeta.file_size_kb} KB) sealed with SHA-256.`,
          targetRole: 'staff',
          relatedReportId: rid,
        });
        addAuditEvent({
          actorUserId: user.user_id,
          actorName: user.full_name,
          actorRole: user.role,
          eventCategory: 'evidence',
          action: 'EVIDENCE_UPLOADED',
          entityType: 'evidence',
          entityId: ev.evidence_id,
          summary: `Uploaded "${title}" to ${report.fir_number} (SHA-256 ${fmeta.sha256_hash.slice(0, 12)})`,
          ipAddress: getClientIp(req),
        });
      }
      persistDatabase();

      recordSql(
        'Upload Evidence (trg_evidence_custody_init)',
        'INSERT INTO evidence (...) VALUES (...);',
        performance.now() - t0,
        created.length
      );
      return res.status(201).json({ evidence: created[0], evidence_items: created, sql_stream: RECENT_SQL_STREAM });
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  }
);

app.get('/api/evidence/:evidence_id/verify', requireAuthApi, (req, res) => {
  const evId = Number(req.params.evidence_id);
  const t0 = performance.now();
  const ev = dbStore.evidence.find((e) => e.evidence_id === evId);
  recordSql('Verify Evidence SHA-256', 'SELECT * FROM evidence WHERE evidence_id = ?;', performance.now() - t0, ev ? 1 : 0);
  if (!ev) return res.status(404).json({ error: 'Evidence item not found' });

  const report = dbStore.crime_reports.find((r) => r.report_id === ev.report_id);
  if (!canAccessReport(req.activeUser, report)) {
    return res.status(403).json({ error: 'Access denied to verify this evidence item.' });
  }

  let diskPath;
  try {
    diskPath = resolveConfinedPath(EVIDENCE_UPLOAD_DIR, ev.file_path);
  } catch {
    return res.status(400).json({ error: 'Invalid stored evidence path' });
  }

  if (!fs.existsSync(diskPath)) {
    addNotification({
      category: 'verification',
      severity: 'critical',
      title: `Evidence Missing: #${evId}`,
      message: `Evidence artifact "${ev.title}" was not found on disk during integrity verification.`,
      targetRole: 'staff',
      relatedReportId: ev.report_id,
    });
    return res.json({
      evidence_id: evId,
      file_exists: false,
      verified: false,
      stored_hash: ev.sha256_hash,
      live_hash: null,
      message: 'Evidence file missing on disk',
    });
  }

  const buf = fs.readFileSync(diskPath);
  const liveHash = crypto.createHash('sha256').update(buf).digest('hex');
  const matched = liveHash === ev.sha256_hash;

  if (!matched) {
    addNotification({
      category: 'verification',
      severity: 'critical',
      title: `SHA-256 Mismatch: Evidence #${evId}`,
      message: `Cryptographic integrity check failed for "${ev.title}".`,
      targetRole: 'staff',
      relatedReportId: ev.report_id,
    });
  }

  return res.json({
    evidence_id: evId,
    file_exists: true,
    verified: matched,
    stored_hash: ev.sha256_hash,
    live_hash: liveHash,
    message: matched ? 'SHA-256 Cryptographic Digest Verified — Untampered' : 'HASH MISMATCH DETECTED',
  });
});

app.post('/api/evidence/:evidence_id/custody', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const evId = Number(req.params.evidence_id);
  const action = String(req.body?.action || '').trim();
  const remarks = String(req.body?.remarks || '').trim();
  const allowedActions = new Set(['Collected', 'Uploaded', 'Verified', 'Transferred to Lab', 'Transferred to Laboratory', 'Received from Laboratory', 'Archived']);
  if (!action || !allowedActions.has(action)) {
    return res.status(400).json({ error: 'Valid custody action is required' });
  }
  const ev = dbStore.evidence.find((e) => e.evidence_id === evId);
  if (!ev) return res.status(404).json({ error: 'Evidence item not found' });

  const user = req.activeUser;
  let officerId = req.body?.handled_by_officer_id ? Number(req.body.handled_by_officer_id) : user.officer_id;
  if (!officerId && dbStore.officers.length > 0) officerId = dbStore.officers[0].officer_id;

  const priorLogs = dbStore.chain_of_custody_logs
    .filter((c) => c.evidence_id === evId)
    .sort((a, b) => b.custody_id - a.custody_id);
  const defaultPrev = priorLogs[0] ? (priorLogs[0].new_custodian || 'Precinct Evidence Locker') : 'Precinct Evidence Locker';
  const prevCustodian = String(req.body?.previous_custodian || '').trim() || defaultPrev;
  const newCustodian = String(req.body?.new_custodian || '').trim() || `${user.full_name}${user.badge_number ? ` [${user.badge_number}]` : ''}`;

  const log = {
    custody_id: nextId('chain_of_custody_logs'),
    evidence_id: evId,
    handled_by_officer_id: officerId || null,
    action,
    previous_custodian: prevCustodian,
    new_custodian: newCustodian,
    remarks: remarks || null,
    logged_at: nowTimestamp(),
  };
  dbStore.chain_of_custody_logs.push(log);
  addAuditEvent({
    actorUserId: user.user_id,
    actorName: user.full_name,
    actorRole: user.role,
    eventCategory: 'custody',
    action: `CUSTODY_${action.toUpperCase().replace(/\s+/g, '_')}`,
    entityType: 'evidence',
    entityId: evId,
    summary: `Evidence #${evId} (${ev.title}): ${action} (${prevCustodian} -> ${newCustodian})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ custody_log: log, sql_stream: RECENT_SQL_STREAM });
});

// ============================================================================
// Floating Document Intelligence Backend (8 Dedicated Endpoints)
// ============================================================================
app.post('/api/documents/upload', requireAuthApi, (req, res) => {
  const uploadHandler = documentUpload.fields([
    { name: 'files', maxCount: 10 },
    { name: 'file', maxCount: 1 },
  ]);

  uploadHandler(req, res, (multerErr) => {
    if (multerErr) {
      if (multerErr.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          error: `File exceeds the ${MAX_DOCUMENT_UPLOAD_MB} MB per-file upload limit.`,
        });
      }
      return res.status(400).json({ error: multerErr.message || 'Upload parsing failed' });
    }

    const user = req.activeUser;
    const rawFiles = [
      ...((req.files && req.files.files) || []),
      ...((req.files && req.files.file) || []),
    ];
    if (rawFiles.length === 0) {
      return res.status(400).json({ error: 'Select at least one document to upload.' });
    }

    let crimeReportId = null;
    if (req.body?.crime_report_id) {
      crimeReportId = Number(req.body.crime_report_id);
      const report = dbStore.crime_reports.find((r) => r.report_id === crimeReportId);
      if (!report) {
        return res.status(404).json({ error: 'Selected FIR report does not exist.' });
      }
      if (!canAccessReport(user, report)) {
        return res.status(403).json({ error: 'Access denied to attach documents to this FIR.' });
      }
    }

    const created = [];
    const errors = [];
    const savedPaths = [];

    try {
      const t0 = performance.now();
      for (const fileObj of rawFiles) {
        try {
          const meta = saveUploadedDocumentFile(fileObj);
          savedPaths.push(resolveConfinedPath(DOCUMENT_UPLOAD_DIR, meta.stored_filename));
          const doc = insertDocumentRecord({
            uploader_id: user.user_id,
            crime_report_id: crimeReportId,
            original_filename: meta.original_filename,
            stored_filename: meta.stored_filename,
            file_extension: meta.file_extension,
            mime_type: meta.mime_type,
            file_size_bytes: meta.file_size_bytes,
            file_size_kb: meta.file_size_kb,
            sha256_hash: meta.sha256_hash,
            verification_status: 'Verified',
          });
          created.push(formatDocumentRow(doc));

          addNotification({
            category: 'evidence',
            severity: 'info',
            title: `Document Uploaded: ${meta.original_filename}`,
            message: `${user.full_name} uploaded ${meta.original_filename} (${meta.file_size_kb} KB, SHA-256 sealed).`,
            targetRole: 'staff',
            relatedReportId: crimeReportId,
            relatedDocumentId: doc.document_id,
          });
        } catch (fileErr) {
          errors.push({ filename: fileObj.originalname, error: fileErr.message });
        }
      }

      if (created.length === 0) {
        return res.status(400).json({ error: errors[0]?.error || 'All uploaded files failed validation.', errors });
      }

      addAuditEvent({
        actorUserId: user.user_id,
        actorName: user.full_name,
        actorRole: user.role,
        eventCategory: 'document',
        action: 'DOCUMENT_UPLOAD',
        entityType: 'documents',
        entityId: created[0]?.document_id || null,
        summary: `${user.full_name} uploaded ${created.length} document(s) to Document Intelligence`,
        ipAddress: getClientIp(req),
      });
      persistDatabase();

      recordSql(
        'Upload Forensic Documents',
        'INSERT INTO documents (uploader_id, crime_report_id, original_filename, sha256_hash, ...) VALUES (...);',
        performance.now() - t0,
        created.length
      );
      return res.status(201).json({
        documents: created,
        count: created.length,
        errors,
        max_upload_mb: MAX_DOCUMENT_UPLOAD_MB,
        sql_stream: RECENT_SQL_STREAM,
      });
    } catch (err) {
      for (const p of savedPaths) {
        try { fs.unlinkSync(p); } catch { /* ignore cleanup error */ }
      }
      return res.status(400).json({ error: err.message || 'Document upload failed' });
    }
  });
});

app.get('/api/documents', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const q = String(req.query.q || '').trim().toLowerCase();
  const reportFilter = req.query.crime_report_id ? Number(req.query.crime_report_id) : null;

  const t0 = performance.now();
  let rows = dbStore.documents
    .filter((d) => canAccessDocument(user, d))
    .map(formatDocumentRow)
    .sort((a, b) => b.document_id - a.document_id);

  if (reportFilter) {
    rows = rows.filter((d) => d.crime_report_id === reportFilter);
  }
  if (q) {
    rows = rows.filter((d) =>
      [d.original_filename, d.file_extension, d.uploader_name, d.fir_number || '', d.document_category || '']
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }

  recordSql('List Authorized Documents', 'SELECT * FROM documents ORDER BY document_id DESC;', performance.now() - t0, rows.length);
  return res.json({ documents: rows, count: rows.length, max_upload_mb: MAX_DOCUMENT_UPLOAD_MB, sql_stream: RECENT_SQL_STREAM });
});

app.get('/api/documents/:id', requireAuthApi, (req, res) => {
  const docId = Number(req.params.id);
  const doc = dbStore.documents.find((d) => d.document_id === docId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!canAccessDocument(req.activeUser, doc)) {
    return res.status(403).json({ error: 'Access denied to this document.' });
  }
  return res.json({ document: formatDocumentRow(doc), sql_stream: RECENT_SQL_STREAM });
});

app.get('/api/documents/:id/download', requireAuthApi, (req, res) => {
  const docId = Number(req.params.id);
  const doc = dbStore.documents.find((d) => d.document_id === docId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!canAccessDocument(req.activeUser, doc)) {
    return res.status(403).json({ error: 'Access denied to download this document.' });
  }

  let diskPath;
  try {
    diskPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, doc.stored_filename);
  } catch {
    return res.status(400).json({ error: 'Invalid document path reference' });
  }
  if (!fs.existsSync(diskPath)) {
    return res.status(404).json({ error: 'Stored document file missing on disk' });
  }

  const safeDownloadName = sanitizeFilename(doc.original_filename);
  const isInlinePreview = req.query.inline === '1';
  const isSafeInlineMime = /^(image\/(png|jpeg|webp)|application\/pdf|text\/plain)$/.test(doc.mime_type);

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', doc.mime_type || 'application/octet-stream');

  if (isInlinePreview && isSafeInlineMime) {
    res.setHeader('Content-Security-Policy', 'sandbox');
    res.setHeader('Content-Disposition', `inline; filename="${safeDownloadName}"`);
  } else {
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadName}"`);
  }

  return res.sendFile(diskPath);
});

app.delete('/api/documents/:id', requireAuthApi, (req, res) => {
  const docId = Number(req.params.id);
  const idx = dbStore.documents.findIndex((d) => d.document_id === docId);
  if (idx === -1) return res.status(404).json({ error: 'Document not found' });
  const doc = dbStore.documents[idx];

  const user = req.activeUser;
  if (user.role !== 'admin' && Number(doc.uploader_id) !== Number(user.user_id)) {
    return res.status(403).json({ error: 'Only an administrator or the original uploader may delete this document.' });
  }

  try {
    const diskPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, doc.stored_filename);
    if (fs.existsSync(diskPath)) {
      fs.unlinkSync(diskPath);
    }
  } catch {
    // Continue removing DB row even if file was already absent
  }

  dbStore.documents.splice(idx, 1);
  recordSql('Delete Document', 'DELETE FROM documents WHERE document_id = ?;', 0.4, 1);
  addNotification({
    category: 'system',
    severity: 'info',
    title: `Document Removed: ${doc.original_filename}`,
    message: `${user.full_name} deleted document #${docId}.`,
    targetRole: 'admin',
    relatedReportId: doc.crime_report_id,
  });

  addAuditEvent({
    actorUserId: user.user_id,
    actorName: user.full_name,
    actorRole: user.role,
    eventCategory: 'document',
    action: 'DOCUMENT_DELETED',
    entityType: 'documents',
    entityId: docId,
    summary: `${user.full_name} deleted document #${docId} (${doc.original_filename})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  return res.json({ deleted_id: docId, message: `Deleted ${doc.original_filename}`, sql_stream: RECENT_SQL_STREAM });
});

app.post('/api/documents/:id/analyze', requireAuthApi, async (req, res) => {
  const docId = Number(req.params.id);
  const doc = dbStore.documents.find((d) => d.document_id === docId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!canAccessDocument(req.activeUser, doc)) {
    return res.status(403).json({ error: 'Access denied to analyze this document.' });
  }

  let diskPath;
  try {
    diskPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, doc.stored_filename);
  } catch {
    return res.status(400).json({ error: 'Invalid document storage path' });
  }
  if (!fs.existsSync(diskPath)) {
    doc.verification_status = 'Missing';
    persistDatabase();
    return res.status(404).json({ error: 'Stored document file is missing on disk and cannot be analyzed.' });
  }

  const t0 = performance.now();
  const buf = fs.readFileSync(diskPath);
  const baseAnalysis = analyzeDocumentBuffer(doc, buf);
  const analysis = await enhanceDocumentAnalysisWithGemini(doc, buf, baseAnalysis);

  doc.document_category = analysis.classification;
  doc.extracted_summary = analysis.summary;
  doc.extracted_text = analysis.extracted_text;
  doc.analysis_json = JSON.stringify(analysis);
  doc.analyzed_at = analysis.analyzed_at;
  doc.updated_at = analysis.analyzed_at;

  addNotification({
    category: 'analysis',
    severity: 'success',
    title: `Document Analyzed: ${doc.original_filename}`,
    message: `Classified as ${analysis.classification} (${analysis.metrics.word_count} words extracted).`,
    recipientUserId: req.activeUser.user_id,
    relatedReportId: doc.crime_report_id,
    relatedDocumentId: doc.document_id,
  });
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'document',
    action: 'DOCUMENT_ANALYZED',
    entityType: 'documents',
    entityId: docId,
    summary: `Analyzed "${doc.original_filename}" (${analysis.classification})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  recordSql(
    'Analyze Document Intelligence',
    'UPDATE documents SET document_category = ?, extracted_summary = ?, analyzed_at = ? WHERE document_id = ?;',
    performance.now() - t0,
    1
  );

  return res.json({
    document: formatDocumentRow(doc),
    analysis,
    sql_stream: RECENT_SQL_STREAM,
  });
});

app.post('/api/documents/:id/verify', requireAuthApi, (req, res) => {
  const docId = Number(req.params.id);
  const doc = dbStore.documents.find((d) => d.document_id === docId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!canAccessDocument(req.activeUser, doc)) {
    return res.status(403).json({ error: 'Access denied to verify this document.' });
  }

  const t0 = performance.now();
  let diskPath;
  try {
    diskPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, doc.stored_filename);
  } catch {
    return res.status(400).json({ error: 'Invalid document storage path' });
  }

  let currentHash = null;
  let fileExists = false;
  let verified = false;
  let status = 'Missing';

  if (fs.existsSync(diskPath)) {
    fileExists = true;
    const buf = fs.readFileSync(diskPath);
    currentHash = crypto.createHash('sha256').update(buf).digest('hex');
    verified = currentHash === doc.sha256_hash;
    status = verified ? 'Verified' : 'Modified';
  }

  doc.verification_status = status;
  doc.updated_at = nowTimestamp();

  if (!verified) {
    addNotification({
      category: 'verification',
      severity: 'critical',
      title: `Integrity Verification Failed: ${doc.original_filename}`,
      message: fileExists
        ? `SHA-256 digest mismatch detected on document #${doc.document_id}.`
        : `Stored file missing on disk for document #${doc.document_id}.`,
      targetRole: 'staff',
      relatedReportId: doc.crime_report_id,
      relatedDocumentId: doc.document_id,
    });
  }

  let custodyLogs = [];
  if (doc.linked_evidence_id) {
    custodyLogs = dbStore.chain_of_custody_logs
      .filter((c) => c.evidence_id === doc.linked_evidence_id)
      .map((c) => {
        const off = c.handled_by_officer_id ? dbStore.officers.find((o) => o.officer_id === c.handled_by_officer_id) : null;
        const ou = off ? dbStore.users.find((u) => u.user_id === off.user_id) : null;
        return {
          ...c,
          handler_name: ou ? ou.full_name : 'System',
          badge_number: off ? off.badge_number : null,
        };
      })
      .sort((a, b) => b.custody_id - a.custody_id);
  }

  recordSql('Verify Document SHA-256', 'SELECT sha256_hash FROM documents WHERE document_id = ?;', performance.now() - t0, 1);

  return res.json({
    document_id: doc.document_id,
    original_filename: doc.original_filename,
    file_exists: fileExists,
    verified,
    verification_status: status,
    original_hash: doc.sha256_hash,
    current_hash: currentHash,
    upload_timestamp: doc.created_at,
    verified_at: doc.updated_at,
    associated_evidence_id: doc.linked_evidence_id,
    crime_report_id: doc.crime_report_id,
    chain_of_custody: custodyLogs,
    integrity_distinction:
      'SHA-256 verification confirms bit-for-bit digital file integrity since upload. Legal authenticity requires corroborated chain-of-custody records and judicial review.',
    document: formatDocumentRow(doc),
  });
});

app.post('/api/documents/:id/associate-fir', requireAuthApi, (req, res) => {
  const docId = Number(req.params.id);
  const doc = dbStore.documents.find((d) => d.document_id === docId);
  if (!doc) return res.status(404).json({ error: 'Document not found' });
  if (!canAccessDocument(req.activeUser, doc)) {
    return res.status(403).json({ error: 'Access denied to associate this document.' });
  }

  const reportId = req.body?.crime_report_id ? Number(req.body.crime_report_id) : null;
  if (!reportId) {
    return res.status(400).json({ error: 'crime_report_id is required' });
  }
  const report = dbStore.crime_reports.find((r) => r.report_id === reportId);
  if (!report) return res.status(404).json({ error: 'FIR report not found' });
  if (!canAccessReport(req.activeUser, report)) {
    return res.status(403).json({ error: 'You are not authorized to link documents to this FIR.' });
  }

  doc.crime_report_id = report.report_id;
  doc.updated_at = nowTimestamp();

  // Optionally seal into formal evidence locker + chain of custody when requested or for staff
  const shouldSealEvidence = req.body?.register_as_evidence !== false;
  if (shouldSealEvidence && !doc.linked_evidence_id) {
    try {
      const srcPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, doc.stored_filename);
      if (fs.existsSync(srcPath)) {
        const evName = `doc_${doc.document_id}_${sanitizeFilename(doc.original_filename)}`;
        const evDest = resolveConfinedPath(EVIDENCE_UPLOAD_DIR, evName);
        fs.copyFileSync(srcPath, evDest);
        const ev = insertEvidenceWithTrigger({
          report_id: report.report_id,
          uploaded_by_user_id: req.activeUser.user_id,
          evidence_type: doc.file_extension === '.jpg' || doc.file_extension === '.jpeg' || doc.file_extension === '.png' || doc.file_extension === '.webp'
            ? 'Crime Scene Photo'
            : 'Document',
          title: `Document Exhibit — ${doc.original_filename}`,
          description: doc.extracted_summary || `Linked from Document Intelligence #${doc.document_id}`,
          file_path: `uploads/evidence/${evName}`,
          original_filename: doc.original_filename,
          file_size_kb: doc.file_size_kb,
          mime_type: doc.mime_type,
          sha256_hash: doc.sha256_hash,
        });
        doc.linked_evidence_id = ev.evidence_id;
      }
    } catch {
      // Linking to FIR remains successful even if evidence mirror fails
    }
  }

  addNotification({
    category: 'evidence',
    severity: 'info',
    title: `Document Linked to ${report.fir_number}`,
    message: `${doc.original_filename} associated with ${report.fir_number} (${report.title}).`,
    targetRole: 'staff',
    relatedReportId: report.report_id,
    relatedDocumentId: doc.document_id,
  });
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'document',
    action: 'DOCUMENT_LINKED_TO_FIR',
    entityType: 'documents',
    entityId: doc.document_id,
    summary: `Linked "${doc.original_filename}" to ${report.fir_number}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();

  recordSql(
    'Associate Document with FIR',
    'UPDATE documents SET crime_report_id = ?, linked_evidence_id = ? WHERE document_id = ?;',
    0.5,
    1
  );

  return res.json({
    document: formatDocumentRow(doc),
    fir_number: report.fir_number,
    sql_stream: RECENT_SQL_STREAM,
  });
});

// ============================================================================
// Global Notifications API
// ============================================================================
app.get('/api/notifications', requireAuthApi, (req, res) => {
  const notifications = getNotificationsForUser(req.activeUser);
  const unreadCount = notifications.filter((n) => !n.is_read).length;
  return res.json({ notifications, unread_count: unreadCount });
});

app.post('/api/notifications/:id/read', requireAuthApi, (req, res) => {
  const nid = Number(req.params.id);
  const uid = req.activeUser.user_id;
  const item = dbStore.notifications.find((n) => n.notification_id === nid);
  if (!item) return res.status(404).json({ error: 'Notification not found' });
  if (!item.read_by_user_ids.includes(uid)) {
    item.read_by_user_ids.push(uid);
  }
  const notifications = getNotificationsForUser(req.activeUser);
  return res.json({ ok: true, unread_count: notifications.filter((n) => !n.is_read).length });
});

app.post('/api/notifications/read-all', requireAuthApi, (req, res) => {
  const uid = req.activeUser.user_id;
  const visible = new Set(getNotificationsForUser(req.activeUser).map((n) => n.notification_id));
  for (const item of dbStore.notifications) {
    if (visible.has(item.notification_id) && !item.read_by_user_ids.includes(uid)) {
      item.read_by_user_ids.push(uid);
    }
  }
  return res.json({ ok: true, unread_count: 0 });
});

app.delete('/api/notifications', requireAuthApi, (req, res) => {
  const uid = req.activeUser.user_id;
  const visible = new Set(getNotificationsForUser(req.activeUser).map((n) => n.notification_id));
  for (const item of dbStore.notifications) {
    if (visible.has(item.notification_id) && !item.dismissed_by_user_ids.includes(uid)) {
      item.dismissed_by_user_ids.push(uid);
    }
  }
  return res.json({ ok: true, notifications: [], unread_count: 0 });
});

// ============================================================================
// Live Read-Only SQL Console (Staff Only)
// ============================================================================
app.post('/api/sql/query', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  try {
    const sql = req.body?.sql || '';
    const result = executeReadOnlySql(sql);
    recordSql('Live SQL Console (mode=ro)', sql, result.elapsed_ms, result.row_count);
    return res.json({ ...result, sql_stream: RECENT_SQL_STREAM });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
});

// ============================================================================
// Full 10-Table Editable Database Manager (CRUD API — Admin Protected)
// ============================================================================
function coerceColumnValue(colMeta, rawVal, isUpdate = false) {
  const { name, type, nullable = false } = colMeta;
  if (rawVal === null || rawVal === undefined || (typeof rawVal === 'string' && rawVal.trim() === '')) {
    if (nullable) return null;
    if (colMeta.default !== undefined && !isUpdate) return colMeta.default;
    if (!colMeta.required) return null;
    throw new Error(`Column '${name}' is required and cannot be empty`);
  }
  if (type === 'password') {
    const s = String(rawVal).trim();
    if (s.startsWith('scrypt:')) return s;
    return hashPassword(s);
  }
  if (type === 'integer' || type === 'fk') {
    const n = Number.parseInt(rawVal, 10);
    if (Number.isNaN(n)) throw new Error(`Column '${name}' must be an integer`);
    return n;
  }
  if (type === 'real') {
    const n = Number.parseFloat(rawVal);
    if (Number.isNaN(n)) throw new Error(`Column '${name}' must be a number`);
    return n;
  }
  if (type === 'boolean') {
    return ['1', 'true', 'yes', 'on'].includes(String(rawVal).toLowerCase()) ? 1 : 0;
  }
  return String(rawVal).trim();
}

function sanitizeAdminRow(tableName, row) {
  if (tableName === 'users') {
    return { ...row, password_hash: '••••••••' };
  }
  return row;
}

app.get('/api/admin/tables', requireAuthApi, requireRole('admin'), (req, res) => {
  const fkOptions = getFkOptions();
  const tablesMeta = Object.entries(TABLE_REGISTRY).map(([tname, spec]) => {
    const cols = spec.columns.map((c) => {
      const copy = { ...c };
      if (c.type === 'fk' && fkOptions[c.fk_table]) copy.options = fkOptions[c.fk_table];
      return copy;
    });
    return { name: tname, pk: spec.pk, row_count: dbStore[tname].length, columns: cols };
  });
  res.json({ tables: tablesMeta, fk_options: fkOptions });
});

app.get('/api/admin/table/:table_name', requireAuthApi, requireRole('admin'), (req, res) => {
  const tableName = req.params.table_name;
  const spec = TABLE_REGISTRY[tableName];
  if (!spec) return res.status(404).json({ error: `Unknown table '${tableName}'` });

  const q = String(req.query.q || '').trim().toLowerCase();
  const fkOptions = getFkOptions();
  const t0 = performance.now();

  const [orderCol, orderDir] = spec.order_by.split(/\s+/);
  let rows = dbStore[tableName]
    .slice()
    .sort((a, b) => (orderDir === 'DESC' ? b[orderCol] - a[orderCol] : a[orderCol] - b[orderCol]))
    .map((r) => sanitizeAdminRow(tableName, r));

  if (q) {
    rows = rows.filter((r) => Object.values(r).some((v) => v !== null && v !== undefined && String(v).toLowerCase().includes(q)));
  }
  recordSql(`Inspect Table: ${tableName}`, `SELECT * FROM ${tableName} ORDER BY ${spec.order_by};`, performance.now() - t0, rows.length);

  const cols = spec.columns.map((c) => {
    const copy = { ...c };
    if (c.type === 'fk' && fkOptions[c.fk_table]) copy.options = fkOptions[c.fk_table];
    return copy;
  });

  res.json({
    table: tableName,
    pk: spec.pk,
    columns: cols,
    rows,
    row_count: rows.length,
    sql_stream: RECENT_SQL_STREAM,
  });
});

app.post('/api/admin/table/:table_name', requireAuthApi, requireRole('admin'), (req, res) => {
  const tableName = req.params.table_name;
  const spec = TABLE_REGISTRY[tableName];
  if (!spec) return res.status(404).json({ error: `Unknown table '${tableName}'` });

  const payload = req.body || {};
  try {
    const t0 = performance.now();
    const newRow = {};
    newRow[spec.pk] = nextId(tableName);

    for (const c of spec.columns) {
      if (c.pk) continue;
      if (c.editable === false) {
        newRow[c.name] = nowTimestamp();
        continue;
      }
      const hasField = Object.prototype.hasOwnProperty.call(payload, c.name);
      if (!hasField && c.default !== undefined) {
        newRow[c.name] = c.default;
      } else if (!hasField && !c.required) {
        newRow[c.name] = null;
      } else {
        newRow[c.name] = coerceColumnValue(c, payload[c.name], false);
      }
    }

    if (tableName === 'crime_reports') {
      const deferredOfficer = newRow.assigned_officer_id ?? null;
      const deferredStatus = newRow.status || 'Pending';
      newRow.assigned_officer_id = null;
      newRow.status = 'Pending';
      dbStore.crime_reports.push(newRow);
      if (deferredOfficer !== null) {
        applyReportUpdateWithTriggers(newRow, deferredStatus === 'Pending' ? 'Assigned' : deferredStatus, deferredOfficer);
      }
    } else if (tableName === 'evidence') {
      dbStore.sequences.evidence -= 1;
      const createdEv = insertEvidenceWithTrigger(newRow);
      recordSql(`CRUD Insert: ${tableName}`, `INSERT INTO ${tableName} (...) VALUES (...);`, performance.now() - t0, 1);
      return res.status(201).json({
        row: createdEv,
        message: `Inserted row #${createdEv.evidence_id} into ${tableName}`,
        sql_stream: RECENT_SQL_STREAM,
      });
    } else {
      dbStore[tableName].push(newRow);
    }

    recordSql(`CRUD Insert: ${tableName}`, `INSERT INTO ${tableName} (...) VALUES (...);`, performance.now() - t0, 1);
    return res.status(201).json({
      row: sanitizeAdminRow(tableName, newRow),
      message: `Inserted row #${newRow[spec.pk]} into ${tableName}`,
      sql_stream: RECENT_SQL_STREAM,
    });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.put('/api/admin/table/:table_name/:pk_id', requireAuthApi, requireRole('admin'), (req, res) => {
  const tableName = req.params.table_name;
  const spec = TABLE_REGISTRY[tableName];
  if (!spec) return res.status(404).json({ error: `Unknown table '${tableName}'` });

  const pkId = Number(req.params.pk_id);
  const existing = dbStore[tableName].find((r) => r[spec.pk] === pkId);
  if (!existing) return res.status(404).json({ error: `Row ${pkId} not found in ${tableName}` });

  const payload = req.body || {};
  try {
    const t0 = performance.now();
    const updates = {};
    let hasUpdates = false;
    for (const c of spec.columns) {
      if (c.editable === false) continue;
      if (!Object.prototype.hasOwnProperty.call(payload, c.name)) continue;
      if (c.type === 'password' && (payload[c.name] === null || String(payload[c.name]).trim() === '' || String(payload[c.name]) === '••••••••')) continue;
      updates[c.name] = coerceColumnValue(c, payload[c.name], true);
      hasUpdates = true;
    }
    if (!hasUpdates) return res.status(400).json({ error: 'No editable fields provided' });

    if (tableName === 'crime_reports') {
      const nextStatus = updates.status ?? existing.status;
      const nextOfficer = Object.prototype.hasOwnProperty.call(updates, 'assigned_officer_id')
        ? updates.assigned_officer_id
        : existing.assigned_officer_id;
      Object.assign(existing, updates);
      applyReportUpdateWithTriggers(existing, nextStatus, nextOfficer);
      existing.updated_at = nowTimestamp();
    } else {
      Object.assign(existing, updates);
      if (Object.prototype.hasOwnProperty.call(existing, 'updated_at')) {
        existing.updated_at = nowTimestamp();
      }
    }

    recordSql(`CRUD Update: ${tableName}`, `UPDATE ${tableName} SET ... WHERE ${spec.pk} = ?;`, performance.now() - t0, 1);
    return res.json({ row: sanitizeAdminRow(tableName, existing), message: `Updated ${tableName} #${pkId}`, sql_stream: RECENT_SQL_STREAM });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.delete('/api/admin/table/:table_name/:pk_id', requireAuthApi, requireRole('admin'), (req, res) => {
  const tableName = req.params.table_name;
  const spec = TABLE_REGISTRY[tableName];
  if (!spec) return res.status(404).json({ error: `Unknown table '${tableName}'` });

  const pkId = Number(req.params.pk_id);
  const idx = dbStore[tableName].findIndex((r) => r[spec.pk] === pkId);
  if (idx === -1) return res.status(404).json({ error: `Row ${pkId} not found in ${tableName}` });

  const existing = dbStore[tableName][idx];

  if (tableName === 'users') {
    if (
      dbStore.crime_reports.some((r) => r.reporter_id === pkId) ||
      dbStore.evidence.some((e) => e.uploaded_by_user_id === pkId) ||
      dbStore.documents.some((d) => d.uploader_id === pkId)
    ) {
      return res.status(409).json({ error: `Cannot delete row #${pkId} because child records reference it (FOREIGN KEY constraint failed)` });
    }
    dbStore.officers = dbStore.officers.filter((o) => o.user_id !== pkId);
  } else if (tableName === 'police_stations') {
    if (dbStore.officers.some((o) => o.station_id === pkId) || dbStore.crime_reports.some((r) => r.station_id === pkId)) {
      return res.status(409).json({ error: `Cannot delete row #${pkId} because child records reference it (FOREIGN KEY constraint failed)` });
    }
  } else if (tableName === 'crime_categories') {
    if (dbStore.crime_reports.some((r) => r.category_id === pkId)) {
      return res.status(409).json({ error: `Cannot delete row #${pkId} because child records reference it (FOREIGN KEY constraint failed)` });
    }
  } else if (tableName === 'officers') {
    dbStore.crime_reports.forEach((r) => { if (r.assigned_officer_id === pkId) r.assigned_officer_id = null; });
    dbStore.chain_of_custody_logs.forEach((c) => { if (c.handled_by_officer_id === pkId) c.handled_by_officer_id = null; });
    dbStore.investigation_logs.forEach((l) => { if (l.officer_id === pkId) l.officer_id = null; });
  } else if (tableName === 'crime_reports') {
    if (existing.assigned_officer_id !== null && !['Resolved', 'Closed'].includes(existing.status)) {
      const off = dbStore.officers.find((o) => o.officer_id === existing.assigned_officer_id);
      if (off) off.active_case_count = Math.max(0, off.active_case_count - 1);
    }
    const evIds = new Set(dbStore.evidence.filter((e) => e.report_id === pkId).map((e) => e.evidence_id));
    dbStore.chain_of_custody_logs = dbStore.chain_of_custody_logs.filter((c) => !evIds.has(c.evidence_id));
    dbStore.evidence = dbStore.evidence.filter((e) => e.report_id !== pkId);
    dbStore.suspects_and_witnesses = dbStore.suspects_and_witnesses.filter((p) => p.report_id !== pkId);
    dbStore.investigation_logs = dbStore.investigation_logs.filter((l) => l.report_id !== pkId);
    dbStore.documents.forEach((d) => { if (d.crime_report_id === pkId) d.crime_report_id = null; });
  } else if (tableName === 'evidence') {
    dbStore.chain_of_custody_logs = dbStore.chain_of_custody_logs.filter((c) => c.evidence_id !== pkId);
    dbStore.documents.forEach((d) => { if (d.linked_evidence_id === pkId) d.linked_evidence_id = null; });
  } else if (tableName === 'documents') {
    try {
      const diskPath = resolveConfinedPath(DOCUMENT_UPLOAD_DIR, existing.stored_filename);
      if (fs.existsSync(diskPath)) fs.unlinkSync(diskPath);
    } catch {
      // Ignore cleanup errors
    }
  }

  const t0 = performance.now();
  dbStore[tableName].splice(idx, 1);
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'ADMIN_ROW_DELETED',
    entityType: tableName,
    entityId: pkId,
    summary: `Deleted ${tableName} #${pkId} via Database Manager`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  recordSql(`CRUD Delete: ${tableName}`, `DELETE FROM ${tableName} WHERE ${spec.pk} = ?;`, performance.now() - t0, 1);
  return res.json({ deleted_id: pkId, message: `Deleted ${tableName} #${pkId}`, sql_stream: RECENT_SQL_STREAM });
});

// ============================================================================
// Geospatial Crime Mapping API (Part 10)
// ============================================================================
app.get('/api/crime-map', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const category = String(req.query.category || 'ALL').trim();
  const severity = String(req.query.severity || 'ALL').trim();
  const status = String(req.query.status || 'ALL').trim();
  const station = String(req.query.station || 'ALL').trim();
  const officer = String(req.query.officer || 'ALL').trim();
  const dateFrom = String(req.query.date_from || '').trim();
  const dateTo = String(req.query.date_to || '').trim();

  let incidents = getFullFirSummary().filter((r) => r.latitude !== null && r.longitude !== null);
  if (user.role === 'citizen') {
    incidents = incidents.filter((r) => r.reporter_id === user.user_id);
  }
  if (category !== 'ALL') incidents = incidents.filter((r) => r.category_id === Number(category));
  if (severity !== 'ALL') incidents = incidents.filter((r) => r.severity_level === severity);
  if (status !== 'ALL') incidents = incidents.filter((r) => r.status === status);
  if (station !== 'ALL') incidents = incidents.filter((r) => r.station_id === Number(station));
  if (officer !== 'ALL') incidents = incidents.filter((r) => r.assigned_officer_id === Number(officer));
  if (dateFrom) incidents = incidents.filter((r) => String(r.created_at).slice(0, 10) >= dateFrom);
  if (dateTo) incidents = incidents.filter((r) => String(r.created_at).slice(0, 10) <= dateTo);

  const stationPerf = getStationPerformanceAnalytics();
  const stations = dbStore.police_stations.map((s) => {
    const perf = stationPerf.find((p) => p.station_id === s.station_id) || {};
    const stIncidents = incidents.filter((i) => i.station_id === s.station_id);
    return {
      ...s,
      total_cases: perf.total_cases || 0,
      active_cases: perf.active_cases || 0,
      filtered_incidents: stIncidents.length,
      resolution_rate_pct: perf.resolution_rate_pct || 0,
    };
  });

  // Compute real hotspot clusters grouped by proximity grid (0.015 deg ~ 1.5km)
  const clusterMap = new Map();
  for (const inc of incidents) {
    const gLat = (Math.round(Number(inc.latitude) / 0.015) * 0.015).toFixed(4);
    const gLng = (Math.round(Number(inc.longitude) / 0.015) * 0.015).toFixed(4);
    const key = `${gLat},${gLng}`;
    if (!clusterMap.has(key)) {
      clusterMap.set(key, {
        grid_key: key,
        lat: Number(gLat),
        lng: Number(gLng),
        station_name: inc.station_name,
        incident_count: 0,
        critical_or_high: 0,
        fir_numbers: [],
      });
    }
    const cl = clusterMap.get(key);
    cl.incident_count += 1;
    if (['Critical', 'High'].includes(inc.severity_level)) cl.critical_or_high += 1;
    cl.fir_numbers.push(inc.fir_number);
  }
  const hotspots = Array.from(clusterMap.values()).sort((a, b) => b.incident_count - a.incident_count);

  return res.json({ incidents, stations, hotspots, total_incidents: incidents.length });
});

// ============================================================================
// AI Forensic Assistant API (Part 9 — Server-Side @google/genai + RBAC)
// ============================================================================
app.get('/api/ai/status', requireAuthApi, (req, res) => {
  return res.json({
    ai_available: isGeminiConfigured(),
    model: isGeminiConfigured() ? 'gemini-4-hydrogen' : null,
    role_scope: req.activeUser.role,
  });
});

async function handleAssistantQueryRequest(req, res) {
  const question = String(req.body?.message || req.body?.query || req.body?.prompt || '').trim();
  if (!question || question.length < 2) {
    return res.status(400).json({
      success: false,
      error: 'Enter a forensic question or search prompt (at least 2 characters).',
    });
  }
  if (question.length > 1000) {
    return res.status(400).json({
      success: false,
      error: 'Assistant prompt must be 1000 characters or fewer.',
    });
  }

  try {
    const reportId = req.body?.report_id ? Number(req.body.report_id) : null;
    const documentId = req.body?.document_id ? Number(req.body.document_id) : null;
    const result = await runDatabaseAssistantQuery(req.activeUser, question, {
      report_id: Number.isFinite(reportId) ? reportId : null,
      document_id: Number.isFinite(documentId) ? documentId : null,
    });
    addAuditEvent({
      actorUserId: req.activeUser.user_id,
      actorName: req.activeUser.full_name,
      actorRole: req.activeUser.role,
      eventCategory: 'document',
      action: 'AI_ASSISTANT_QUERY',
      entityType: 'assistant',
      summary: `${req.activeUser.role} queried Database-Aware Assistant (${result.entity || 'validation'} · ${result.total ?? 0} record(s))`,
      ipAddress: getClientIp(req),
    });
    persistDatabase();
    return res.json(result);
  } catch (err) {
    return res.status(502).json({
      success: false,
      error: `AI Assistant service error: ${err.message || 'Database assistant query failed.'}`,
      ai_available: isGeminiConfigured(),
    });
  }
}

app.post('/api/assistant/query', requireAuthApi, handleAssistantQueryRequest);
app.post('/api/ai/assist', requireAuthApi, handleAssistantQueryRequest);

// ============================================================================
// Operations: Police Station, Officer & SLA Escalation APIs (Parts 11 & 13)
// ============================================================================
app.get('/api/operations/overview', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const stations = getStationPerformanceAnalytics().map((perf) => {
    const raw = dbStore.police_stations.find((s) => s.station_id === perf.station_id) || {};
    return {
      ...raw,
      ...perf,
      officers_count: dbStore.officers.filter((o) => o.station_id === perf.station_id).length,
    };
  });

  if (user.role === 'citizen') {
    return res.json({
      stations,
      officers: [],
      overdue_cases: [],
      warning_cases: [],
      escalations: [],
    });
  }

  const officers = dbStore.officers.map((o) => {
    const u = dbStore.users.find((x) => x.user_id === o.user_id) || {};
    const st = dbStore.police_stations.find((s) => s.station_id === o.station_id) || {};
    const resolved = dbStore.crime_reports.filter((r) => r.assigned_officer_id === o.officer_id && ['Resolved', 'Closed'].includes(r.status)).length;
    return {
      ...o,
      full_name: u.full_name || '',
      email: u.email || '',
      phone: u.phone || '',
      station_name: st.station_name || '',
      resolved_count: resolved,
    };
  });

  const overdueCases = getOverdueSlaCases();
  const warnPct = (dbStore.system_settings?.sla_warning_threshold_pct || 75) / 100;
  const warningCases = getFullFirSummary().filter(
    (c) => !['Resolved', 'Closed'].includes(c.status) && c.hours_overdue === 0 && c.hours_elapsed >= c.sla_hours * warnPct
  );

  return res.json({
    stations,
    officers,
    overdue_cases: overdueCases,
    warning_cases: warningCases,
    escalations: dbStore.sla_escalations.slice(0, 30),
  });
});

app.post('/api/stations', requireAuthApi, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  if (!b.station_name || !b.jurisdiction_area || !b.contact_number || !b.city) {
    return res.status(400).json({ error: 'station_name, jurisdiction_area, contact_number, and city are required.' });
  }
  const st = {
    station_id: nextId('police_stations'),
    station_name: String(b.station_name).trim(),
    jurisdiction_area: String(b.jurisdiction_area).trim(),
    latitude: Number(b.latitude || 28.6139),
    longitude: Number(b.longitude || 77.209),
    contact_number: String(b.contact_number).trim(),
    city: String(b.city).trim(),
  };
  dbStore.police_stations.push(st);
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'STATION_CREATED',
    entityType: 'police_stations',
    entityId: st.station_id,
    summary: `Created precinct ${st.station_name} (${st.jurisdiction_area})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ station: st });
});

app.put('/api/stations/:station_id', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const sid = Number(req.params.station_id);
  const st = dbStore.police_stations.find((s) => s.station_id === sid);
  if (!st) return res.status(404).json({ error: 'Police station not found' });
  const b = req.body || {};
  if (b.station_name) st.station_name = String(b.station_name).trim();
  if (b.jurisdiction_area) st.jurisdiction_area = String(b.jurisdiction_area).trim();
  if (b.contact_number) st.contact_number = String(b.contact_number).trim();
  if (b.city) st.city = String(b.city).trim();
  if (b.latitude !== undefined && b.latitude !== '') st.latitude = Number(b.latitude);
  if (b.longitude !== undefined && b.longitude !== '') st.longitude = Number(b.longitude);
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'STATION_UPDATED',
    entityType: 'police_stations',
    entityId: sid,
    summary: `Updated precinct #${sid} (${st.station_name})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.json({ station: st });
});

app.post('/api/officers', requireAuthApi, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  const fullName = String(b.full_name || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const badgeNumber = String(b.badge_number || '').trim().toUpperCase();
  const rank = String(b.rank || '').trim();
  const specialization = String(b.specialization || '').trim();
  const stationId = Number(b.station_id);

  if (!fullName || !email || !badgeNumber || !rank || !specialization || !stationId) {
    return res.status(400).json({ error: 'full_name, email, badge_number, rank, specialization, and station_id are required.' });
  }
  if (!dbStore.police_stations.some((s) => s.station_id === stationId)) {
    return res.status(400).json({ error: 'Invalid station_id' });
  }
  if (dbStore.officers.some((o) => o.badge_number.toLowerCase() === badgeNumber.toLowerCase())) {
    return res.status(409).json({ error: `Badge number ${badgeNumber} is already registered.` });
  }
  if (dbStore.users.some((u) => u.email.toLowerCase() === email)) {
    return res.status(409).json({ error: `Email ${email} is already registered.` });
  }

  const newUser = {
    user_id: nextId('users'),
    full_name: fullName,
    email,
    phone: String(b.phone || '+91-98100-99000').trim(),
    password_hash: hashPassword(String(b.password || 'Officer@123')),
    role: 'officer',
    is_verified: 1,
    created_at: nowTimestamp(),
  };
  dbStore.users.push(newUser);

  const off = {
    officer_id: nextId('officers'),
    user_id: newUser.user_id,
    badge_number: badgeNumber,
    rank,
    specialization,
    station_id: stationId,
    active_case_count: 0,
  };
  dbStore.officers.push(off);

  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'officer',
    action: 'OFFICER_REGISTERED',
    entityType: 'officers',
    entityId: off.officer_id,
    summary: `Registered officer ${fullName} [${badgeNumber}] at station #${stationId}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ officer: { ...off, full_name: fullName, email } });
});

app.put('/api/officers/:officer_id', requireAuthApi, requireRole('admin'), (req, res) => {
  const oid = Number(req.params.officer_id);
  const off = dbStore.officers.find((o) => o.officer_id === oid);
  if (!off) return res.status(404).json({ error: 'Officer not found' });
  const u = dbStore.users.find((x) => x.user_id === off.user_id);
  const b = req.body || {};

  if (b.full_name && u) u.full_name = String(b.full_name).trim();
  if (b.phone && u) u.phone = String(b.phone).trim();
  if (b.badge_number) off.badge_number = String(b.badge_number).trim().toUpperCase();
  if (b.rank) off.rank = String(b.rank).trim();
  if (b.specialization) off.specialization = String(b.specialization).trim();
  if (b.station_id && dbStore.police_stations.some((s) => s.station_id === Number(b.station_id))) {
    off.station_id = Number(b.station_id);
  }
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'officer',
    action: 'OFFICER_UPDATED',
    entityType: 'officers',
    entityId: oid,
    summary: `Updated officer #${oid} [${off.badge_number}] profile`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.json({ officer: { ...off, full_name: u ? u.full_name : '', email: u ? u.email : '' } });
});

app.post('/api/sla/escalate', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const b = req.body || {};
  const rid = Number(b.report_id);
  const fir = dbStore.crime_reports.find((r) => r.report_id === rid);
  if (!fir) return res.status(404).json({ error: 'FIR report not found' });

  const ts = nowTimestamp();
  const reason = String(b.reason || 'Exceeded statutory category SLA window').trim();
  const targetOfficerId = b.escalate_to_officer_id ? Number(b.escalate_to_officer_id) : fir.assigned_officer_id;

  if (targetOfficerId && targetOfficerId !== fir.assigned_officer_id) {
    applyReportUpdateWithTriggers(fir, fir.status === 'Pending' ? 'Assigned' : fir.status, targetOfficerId, ts);
  }
  fir.priority_score = Math.min(100, (fir.priority_score || 80) + 10);
  fir.updated_at = ts;

  const escRow = {
    escalation_id: nextId('sla_escalations'),
    report_id: rid,
    fir_number: fir.fir_number,
    escalated_by_user_id: req.activeUser.user_id,
    escalated_by_name: req.activeUser.full_name,
    target_officer_id: targetOfficerId || null,
    reason,
    created_at: ts,
  };
  dbStore.sla_escalations.unshift(escRow);

  dbStore.investigation_logs.push({
    log_id: nextId('investigation_logs'),
    report_id: rid,
    officer_id: req.activeUser.officer_id || targetOfficerId || null,
    previous_status: fir.status,
    new_status: fir.status,
    action_taken: 'SLA Escalation Invoked',
    remarks: `SLA Escalated: ${reason}`,
    updated_at: ts,
  });

  addNotification({
    category: 'sla',
    severity: 'critical',
    title: `SLA Escalated: ${fir.fir_number}`,
    message: `${fir.title} escalated by ${req.activeUser.full_name}: ${reason}`,
    targetRole: 'staff',
    relatedReportId: rid,
  });
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'sla',
    action: 'SLA_ESCALATED',
    entityType: 'crime_reports',
    entityId: rid,
    summary: `Escalated SLA for ${fir.fir_number}: ${reason}`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.status(201).json({ escalation: escRow });
});

// ============================================================================
// DBMS Overview, Audit Explorer, Admin Management & Backup/Restore APIs
// ============================================================================
app.get('/api/dbms/overview', requireAuthApi, requireRole('admin', 'officer'), (req, res) => {
  const rowCounts = {};
  for (const name of Object.keys(TABLE_REGISTRY)) {
    rowCounts[name] = (dbStore[name] || []).length;
  }
  return res.json({
    row_counts: rowCounts,
    triggers: TRIGGER_DEFINITIONS,
    views: VIEW_DEFINITIONS,
    persistence: getPersistenceStatus(),
    audit_events: dbStore.audit_events.slice(0, 80),
  });
});

app.get('/api/admin/overview', requireAuthApi, requireRole('admin'), (req, res) => {
  const users = dbStore.users
    .slice()
    .sort((a, b) => a.user_id - b.user_id)
    .map((u) => buildPublicUserProfile(u));

  return res.json({
    users,
    failed_logins: dbStore.failed_logins.slice(0, 50),
    audit_events: dbStore.audit_events.slice(0, 100),
    persistence: getPersistenceStatus(),
    system_settings: dbStore.system_settings,
  });
});

app.put('/api/admin/users/:user_id', requireAuthApi, requireRole('admin'), (req, res) => {
  const uid = Number(req.params.user_id);
  const target = dbStore.users.find((u) => u.user_id === uid);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const b = req.body || {};
  if (b.is_verified !== undefined) target.is_verified = Number(b.is_verified) ? 1 : 0;
  if (b.role && ['citizen', 'officer', 'admin'].includes(b.role) && uid !== req.activeUser.user_id) {
    target.role = b.role;
  }
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'USER_PERMISSION_UPDATED',
    entityType: 'users',
    entityId: uid,
    summary: `Updated verification/role for ${target.full_name} (role=${target.role}, verified=${target.is_verified})`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.json({ user: buildPublicUserProfile(target) });
});

app.put('/api/admin/settings', requireAuthApi, requireRole('admin'), (req, res) => {
  const b = req.body || {};
  if (b.max_upload_mb !== undefined && !Number.isNaN(Number(b.max_upload_mb))) {
    dbStore.system_settings.max_upload_mb = Math.min(64, Math.max(1, Number(b.max_upload_mb)));
  }
  if (b.sla_warning_threshold_pct !== undefined && !Number.isNaN(Number(b.sla_warning_threshold_pct))) {
    dbStore.system_settings.sla_warning_threshold_pct = Math.min(95, Math.max(25, Number(b.sla_warning_threshold_pct)));
  }
  if (b.duplicate_similarity_threshold !== undefined && !Number.isNaN(Number(b.duplicate_similarity_threshold))) {
    dbStore.system_settings.duplicate_similarity_threshold = Math.min(0.9, Math.max(0.15, Number(b.duplicate_similarity_threshold)));
  }
  if (b.allow_anonymous_reporting !== undefined) {
    dbStore.system_settings.allow_anonymous_reporting = Boolean(b.allow_anonymous_reporting);
  }
  dbStore.system_settings.updated_at = nowTimestamp();
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'SYSTEM_SETTINGS_UPDATED',
    entityType: 'system_settings',
    summary: `Updated platform settings (SLA warn ${dbStore.system_settings.sla_warning_threshold_pct}%, max upload ${dbStore.system_settings.max_upload_mb}MB)`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.json({ system_settings: dbStore.system_settings });
});

app.get('/api/admin/backup', requireAuthApi, requireRole('admin'), (req, res) => {
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'DATABASE_BACKUP_EXPORTED',
    entityType: 'database',
    summary: `Downloaded full SentinelDB relational snapshot`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="sentineldb_backup_${new Date().toISOString().slice(0, 10)}.json"`);
  return res.send(JSON.stringify({ version: 2, exported_at: nowTimestamp(), data: dbStore }, null, 2));
});

app.post('/api/admin/restore', requireAuthApi, requireRole('admin'), (req, res) => {
  try {
    const status = restoreDatabaseSnapshot(req.body);
    addAuditEvent({
      actorUserId: req.activeUser.user_id,
      actorName: req.activeUser.full_name,
      actorRole: req.activeUser.role,
      eventCategory: 'admin',
      action: 'DATABASE_RESTORED',
      entityType: 'database',
      summary: `Restored SentinelDB snapshot (${status.snapshot_size_kb} KB)`,
      ipAddress: getClientIp(req),
    });
    persistDatabase();
    return res.json({ ok: true, persistence: status });
  } catch (err) {
    return res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/reset-seed', requireAuthApi, requireRole('admin'), (req, res) => {
  const status = resetDatabaseToSeed();
  addAuditEvent({
    actorUserId: req.activeUser.user_id,
    actorName: req.activeUser.full_name,
    actorRole: req.activeUser.role,
    eventCategory: 'admin',
    action: 'DATABASE_RESET_TO_SEED',
    entityType: 'database',
    summary: `Reset relational store to baseline seed dataset`,
    ipAddress: getClientIp(req),
  });
  persistDatabase();
  return res.json({ ok: true, persistence: status });
});

// ============================================================================
// Reports & Export Center API (Part 15 — 12 Reports · PDF / CSV / XLSX)
// ============================================================================
app.get('/api/reports-center/types', requireAuthApi, (req, res) => {
  const user = req.activeUser;
  const available = REPORT_TYPES.filter((t) => user.role !== 'citizen' || !t.staffOnly);
  return res.json({ report_types: available });
});

app.get('/api/reports-center/preview', requireAuthApi, (req, res) => {
  try {
    const reportType = String(req.query.type || 'individual_fir').trim();
    const dataset = buildReportDataset(reportType, req.activeUser, {
      report_id: req.query.report_id,
      station_id: req.query.station_id,
      category_id: req.query.category_id,
      severity: req.query.severity,
      status: req.query.status,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
    });
    return res.json(dataset);
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
});

app.get('/api/reports-center/export', requireAuthApi, async (req, res) => {
  try {
    const reportType = String(req.query.type || 'individual_fir').trim();
    const format = String(req.query.format || 'csv').trim().toLowerCase();
    const dataset = buildReportDataset(reportType, req.activeUser, {
      report_id: req.query.report_id,
      station_id: req.query.station_id,
      category_id: req.query.category_id,
      severity: req.query.severity,
      status: req.query.status,
      date_from: req.query.date_from,
      date_to: req.query.date_to,
    });

    const baseName = sanitizeFilename(`sentineldb_${reportType}_${new Date().toISOString().slice(0, 10)}`);
    addAuditEvent({
      actorUserId: req.activeUser.user_id,
      actorName: req.activeUser.full_name,
      actorRole: req.activeUser.role,
      eventCategory: 'document',
      action: `REPORT_EXPORTED_${format.toUpperCase()}`,
      entityType: 'reports_center',
      summary: `Exported ${reportType} (${dataset.rows.length} rows) as ${format.toUpperCase()}`,
      ipAddress: getClientIp(req),
    });
    persistDatabase();

    if (format === 'csv') {
      const buf = renderReportCsv(dataset);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.csv"`);
      return res.send(buf);
    }
    if (format === 'xlsx') {
      const buf = renderReportXlsx(dataset);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.xlsx"`);
      return res.send(buf);
    }
    if (format === 'pdf') {
      const buf = await renderReportPdf(dataset);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${baseName}.pdf"`);
      return res.send(buf);
    }
    return res.status(400).json({ error: `Unsupported export format '${format}'. Use csv, xlsx, or pdf.` });
  } catch (err) {
    return res.status(err.status || 400).json({ error: err.message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`SentinelDB running on http://0.0.0.0:${PORT}`);
});
