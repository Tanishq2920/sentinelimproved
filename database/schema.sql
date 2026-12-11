PRAGMA foreign_keys = ON;

-- ============================================================================
-- SentinelDB: 9-Table Normalized 3NF SQLite Schema
-- ============================================================================

-- 1. Users (Citizens, Officers, Admins)
CREATE TABLE IF NOT EXISTS users (
    user_id       INTEGER PRIMARY KEY AUTOINCREMENT,
    full_name     TEXT    NOT NULL,
    email         TEXT    NOT NULL UNIQUE,
    phone         TEXT    NOT NULL,
    password_hash TEXT    NOT NULL,
    role          TEXT    NOT NULL CHECK (role IN ('citizen', 'officer', 'admin')),
    is_verified   BOOLEAN NOT NULL DEFAULT 1 CHECK (is_verified IN (0, 1)),
    created_at    DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 2. Police Stations
CREATE TABLE IF NOT EXISTS police_stations (
    station_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    station_name      TEXT    NOT NULL UNIQUE,
    jurisdiction_area TEXT    NOT NULL,
    latitude          REAL    NOT NULL,
    longitude         REAL    NOT NULL,
    contact_number    TEXT    NOT NULL,
    city              TEXT    NOT NULL
);

-- 3. Officers (Extends users, linked to police_stations)
CREATE TABLE IF NOT EXISTS officers (
    officer_id        INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id           INTEGER NOT NULL UNIQUE REFERENCES users(user_id) ON DELETE CASCADE,
    badge_number      TEXT    NOT NULL UNIQUE,
    rank              TEXT    NOT NULL,
    specialization    TEXT    NOT NULL,
    station_id        INTEGER NOT NULL REFERENCES police_stations(station_id) ON DELETE RESTRICT,
    active_case_count INTEGER NOT NULL DEFAULT 0 CHECK (active_case_count >= 0)
);

-- 4. Crime Categories & Statutory SLA Definitions
CREATE TABLE IF NOT EXISTS crime_categories (
    category_id     INTEGER PRIMARY KEY AUTOINCREMENT,
    category_name   TEXT    NOT NULL UNIQUE,
    ipc_bns_section TEXT    NOT NULL,
    severity_level  TEXT    NOT NULL CHECK (severity_level IN ('Low', 'Medium', 'High', 'Critical')),
    sla_hours       INTEGER NOT NULL CHECK (sla_hours > 0)
);

-- 5. Crime Reports (Core FIR Entity)
CREATE TABLE IF NOT EXISTS crime_reports (
    report_id           INTEGER PRIMARY KEY AUTOINCREMENT,
    fir_number          TEXT    NOT NULL UNIQUE,
    reporter_id         INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    category_id         INTEGER NOT NULL REFERENCES crime_categories(category_id) ON DELETE RESTRICT,
    station_id          INTEGER NOT NULL REFERENCES police_stations(station_id) ON DELETE RESTRICT,
    assigned_officer_id INTEGER REFERENCES officers(officer_id) ON DELETE SET NULL,
    title               TEXT    NOT NULL,
    description         TEXT    NOT NULL,
    incident_date       DATETIME NOT NULL,
    location_address    TEXT    NOT NULL,
    latitude            REAL,
    longitude           REAL,
    is_anonymous        BOOLEAN NOT NULL DEFAULT 0 CHECK (is_anonymous IN (0, 1)),
    priority_score      INTEGER NOT NULL DEFAULT 50 CHECK (priority_score BETWEEN 1 AND 100),
    status              TEXT    NOT NULL DEFAULT 'Pending' CHECK (
                            status IN (
                                'Pending',
                                'Assigned',
                                'Under Investigation',
                                'Charge Sheet Filed',
                                'Resolved',
                                'Closed'
                            )
                        ),
    created_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 6. Suspects and Witnesses
CREATE TABLE IF NOT EXISTS suspects_and_witnesses (
    person_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id          INTEGER NOT NULL REFERENCES crime_reports(report_id) ON DELETE CASCADE,
    person_type        TEXT    NOT NULL CHECK (person_type IN ('Suspect', 'Witness', 'Victim')),
    full_name          TEXT    NOT NULL,
    age                INTEGER CHECK (age IS NULL OR (age >= 0 AND age <= 120)),
    gender             TEXT,
    identifying_marks  TEXT,
    statement_or_notes TEXT,
    custody_status     TEXT    NOT NULL DEFAULT 'N/A' CHECK (custody_status IN ('At Large', 'Detained', 'Cleared', 'N/A')),
    added_at           DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 7. Digital & Forensic Evidence
CREATE TABLE IF NOT EXISTS evidence (
    evidence_id         INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id           INTEGER NOT NULL REFERENCES crime_reports(report_id) ON DELETE CASCADE,
    uploaded_by_user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    evidence_type       TEXT    NOT NULL CHECK (
                            evidence_type IN (
                                'Crime Scene Photo',
                                'CCTV Footage',
                                'Document',
                                'Forensic Report',
                                'Witness Statement'
                            )
                        ),
    title               TEXT    NOT NULL,
    description         TEXT,
    file_path           TEXT    NOT NULL,
    original_filename   TEXT    NOT NULL,
    file_size_kb        REAL    NOT NULL DEFAULT 0,
    mime_type           TEXT    NOT NULL,
    sha256_hash         TEXT    NOT NULL,
    collected_at        DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 8. Chain of Custody Logs
CREATE TABLE IF NOT EXISTS chain_of_custody_logs (
    custody_id            INTEGER PRIMARY KEY AUTOINCREMENT,
    evidence_id           INTEGER NOT NULL REFERENCES evidence(evidence_id) ON DELETE CASCADE,
    handled_by_officer_id INTEGER REFERENCES officers(officer_id) ON DELETE SET NULL,
    action                TEXT    NOT NULL CHECK (action IN ('Collected', 'Uploaded', 'Verified', 'Transferred to Lab')),
    remarks               TEXT,
    logged_at             DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- 9. Investigation Audit Logs
CREATE TABLE IF NOT EXISTS investigation_logs (
    log_id          INTEGER PRIMARY KEY AUTOINCREMENT,
    report_id       INTEGER NOT NULL REFERENCES crime_reports(report_id) ON DELETE CASCADE,
    officer_id      INTEGER REFERENCES officers(officer_id) ON DELETE SET NULL,
    previous_status TEXT,
    new_status      TEXT    NOT NULL,
    action_taken    TEXT    NOT NULL,
    remarks         TEXT,
    updated_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================================
-- Performance Indexes
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_crime_reports_status     ON crime_reports(status);
CREATE INDEX IF NOT EXISTS idx_crime_reports_fir_number ON crime_reports(fir_number);
CREATE INDEX IF NOT EXISTS idx_crime_reports_station_id ON crime_reports(station_id);

-- ============================================================================
-- Automated SQL Triggers
-- ============================================================================

-- Trigger 1: Audit status transitions and officer reassignments
CREATE TRIGGER IF NOT EXISTS trg_audit_case_updates
AFTER UPDATE OF status, assigned_officer_id ON crime_reports
FOR EACH ROW
WHEN (OLD.status IS NOT NEW.status) OR (OLD.assigned_officer_id IS NOT NEW.assigned_officer_id)
BEGIN
    INSERT INTO investigation_logs (
        report_id,
        officer_id,
        previous_status,
        new_status,
        action_taken,
        remarks,
        updated_at
    )
    VALUES (
        NEW.report_id,
        COALESCE(NEW.assigned_officer_id, OLD.assigned_officer_id),
        OLD.status,
        NEW.status,
        CASE
            WHEN OLD.assigned_officer_id IS NOT NEW.assigned_officer_id AND OLD.status = NEW.status
                THEN 'Officer Reassignment'
            WHEN OLD.assigned_officer_id IS NOT NEW.assigned_officer_id AND OLD.status != NEW.status
                THEN 'Officer Assigned & Status Updated'
            ELSE 'Status Transition'
        END,
        CASE
            WHEN OLD.assigned_officer_id IS NOT NEW.assigned_officer_id
                THEN 'Auto-logged by trg_audit_case_updates (officer_id ' ||
                     COALESCE(CAST(OLD.assigned_officer_id AS TEXT), 'NULL') || ' -> ' ||
                     COALESCE(CAST(NEW.assigned_officer_id AS TEXT), 'NULL') || ')'
            ELSE 'Auto-logged by trg_audit_case_updates (' || OLD.status || ' -> ' || NEW.status || ')'
        END,
        CURRENT_TIMESTAMP
    );
END;

-- Trigger 2: Increment officer active_case_count when assigned or reopened
CREATE TRIGGER IF NOT EXISTS trg_increment_officer_load
AFTER UPDATE OF assigned_officer_id, status ON crime_reports
FOR EACH ROW
WHEN NEW.assigned_officer_id IS NOT NULL
 AND NEW.status NOT IN ('Resolved', 'Closed')
 AND (
        OLD.assigned_officer_id IS NULL
     OR OLD.assigned_officer_id != NEW.assigned_officer_id
     OR OLD.status IN ('Resolved', 'Closed')
 )
BEGIN
    UPDATE officers
    SET active_case_count = active_case_count + 1
    WHERE officer_id = NEW.assigned_officer_id;
END;

-- Trigger 3: Decrement officer active_case_count on resolution, closure, or reassignment away
CREATE TRIGGER IF NOT EXISTS trg_decrement_officer_load
AFTER UPDATE OF status, assigned_officer_id ON crime_reports
FOR EACH ROW
WHEN OLD.assigned_officer_id IS NOT NULL
 AND OLD.status NOT IN ('Resolved', 'Closed')
 AND (
        NEW.status IN ('Resolved', 'Closed')
     OR NEW.assigned_officer_id IS NULL
     OR NEW.assigned_officer_id != OLD.assigned_officer_id
 )
BEGIN
    UPDATE officers
    SET active_case_count = CASE
        WHEN active_case_count > 0 THEN active_case_count - 1
        ELSE 0
    END
    WHERE officer_id = OLD.assigned_officer_id;
END;

-- Trigger 4: Auto-initialize chain of custody log when new evidence is inserted
CREATE TRIGGER IF NOT EXISTS trg_evidence_custody_init
AFTER INSERT ON evidence
FOR EACH ROW
BEGIN
    INSERT INTO chain_of_custody_logs (
        evidence_id,
        handled_by_officer_id,
        action,
        remarks,
        logged_at
    )
    VALUES (
        NEW.evidence_id,
        COALESCE(
            (SELECT assigned_officer_id FROM crime_reports WHERE report_id = NEW.report_id),
            (SELECT officer_id FROM officers WHERE user_id = NEW.uploaded_by_user_id),
            (SELECT officer_id FROM officers ORDER BY officer_id LIMIT 1)
        ),
        'Uploaded',
        'Auto-initialized by trg_evidence_custody_init (SHA-256: ' || substr(NEW.sha256_hash, 1, 16) || '...)',
        CURRENT_TIMESTAMP
    );
END;

-- ============================================================================
-- Analytical SQL Views
-- ============================================================================

-- View 1: Comprehensive FIR Summary (Joins 5 core tables + evidence/person counts)
CREATE VIEW IF NOT EXISTS vw_full_fir_summary AS
SELECT
    cr.report_id,
    cr.fir_number,
    cr.title,
    cr.description,
    cr.incident_date,
    cr.location_address,
    cr.latitude,
    cr.longitude,
    cr.is_anonymous,
    cr.priority_score,
    cr.status,
    cr.created_at,
    cr.updated_at,
    cr.reporter_id,
    CASE WHEN cr.is_anonymous = 1 THEN 'Anonymous Citizen' ELSE ru.full_name END AS reporter_name,
    CASE WHEN cr.is_anonymous = 1 THEN 'redacted@anonymous.local' ELSE ru.email END AS reporter_email,
    cr.category_id,
    cc.category_name,
    cc.ipc_bns_section,
    cc.severity_level,
    cc.sla_hours,
    cr.station_id,
    ps.station_name,
    ps.jurisdiction_area,
    ps.city,
    cr.assigned_officer_id,
    ou.full_name AS officer_name,
    o.badge_number,
    o.rank AS officer_rank,
    (SELECT COUNT(*) FROM evidence e WHERE e.report_id = cr.report_id) AS evidence_count,
    (SELECT COUNT(*) FROM suspects_and_witnesses sw WHERE sw.report_id = cr.report_id) AS person_count,
    ROUND((julianday('now') - julianday(cr.created_at)) * 24.0, 1) AS hours_elapsed,
    ROUND(
        CASE
            WHEN cr.status IN ('Resolved', 'Closed') THEN 0.0
            WHEN ((julianday('now') - julianday(cr.created_at)) * 24.0) > cc.sla_hours
                THEN ((julianday('now') - julianday(cr.created_at)) * 24.0) - cc.sla_hours
            ELSE 0.0
        END,
        1
    ) AS hours_overdue
FROM crime_reports cr
JOIN users ru ON cr.reporter_id = ru.user_id
JOIN crime_categories cc ON cr.category_id = cc.category_id
JOIN police_stations ps ON cr.station_id = ps.station_id
LEFT JOIN officers o ON cr.assigned_officer_id = o.officer_id
LEFT JOIN users ou ON o.user_id = ou.user_id;

-- Alias View if referenced as vw_active_case_dashboard
CREATE VIEW IF NOT EXISTS vw_active_case_dashboard AS
SELECT * FROM vw_full_fir_summary;

-- View 2: Station Performance Analytics
CREATE VIEW IF NOT EXISTS vw_station_performance_analytics AS
SELECT
    ps.station_id,
    ps.station_name,
    ps.jurisdiction_area,
    ps.city,
    COUNT(DISTINCT cr.report_id) AS total_cases,
    SUM(CASE WHEN cc.severity_level = 'Critical' THEN 1 ELSE 0 END) AS critical_cases,
    SUM(CASE WHEN cr.status IN ('Assigned', 'Under Investigation', 'Charge Sheet Filed') THEN 1 ELSE 0 END) AS active_cases,
    SUM(CASE WHEN cr.status IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS resolved_cases,
    SUM(CASE WHEN cr.status = 'Pending' THEN 1 ELSE 0 END) AS pending_cases,
    ROUND(
        COALESCE((SELECT AVG(o.active_case_count) FROM officers o WHERE o.station_id = ps.station_id), 0.0),
        2
    ) AS avg_workload,
    ROUND(
        CASE
            WHEN COUNT(DISTINCT cr.report_id) = 0 THEN 0.0
            ELSE (SUM(CASE WHEN cr.status IN ('Resolved', 'Closed') THEN 1.0 ELSE 0.0 END) * 100.0) / COUNT(DISTINCT cr.report_id)
        END,
        1
    ) AS resolution_rate_pct
FROM police_stations ps
LEFT JOIN crime_reports cr ON ps.station_id = cr.station_id
LEFT JOIN crime_categories cc ON cr.category_id = cc.category_id
GROUP BY ps.station_id, ps.station_name, ps.jurisdiction_area, ps.city;

-- Alias View if referenced as vw_station_crime_stats
CREATE VIEW IF NOT EXISTS vw_station_crime_stats AS
SELECT * FROM vw_station_performance_analytics;

-- View 3: Overdue SLA Cases
CREATE VIEW IF NOT EXISTS vw_overdue_sla_cases AS
SELECT
    cr.report_id,
    cr.fir_number,
    cr.title,
    cr.status,
    cc.category_name,
    cc.ipc_bns_section,
    cc.severity_level,
    cc.sla_hours,
    ROUND((julianday('now') - julianday(cr.created_at)) * 24.0, 1) AS hours_elapsed,
    ROUND(((julianday('now') - julianday(cr.created_at)) * 24.0) - cc.sla_hours, 1) AS hours_overdue,
    ps.station_id,
    ps.station_name,
    cr.assigned_officer_id,
    COALESCE(ou.full_name, 'Unassigned') AS officer_name,
    cr.created_at
FROM crime_reports cr
JOIN crime_categories cc ON cr.category_id = cc.category_id
JOIN police_stations ps ON cr.station_id = ps.station_id
LEFT JOIN officers o ON cr.assigned_officer_id = o.officer_id
LEFT JOIN users ou ON o.user_id = ou.user_id
WHERE cr.status NOT IN ('Resolved', 'Closed')
  AND ((julianday('now') - julianday(cr.created_at)) * 24.0) > cc.sla_hours
ORDER BY hours_overdue DESC;
