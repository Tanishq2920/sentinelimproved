import hashlib
import os
import re
import sqlite3
import time
import uuid
from collections import deque
from pathlib import Path

from flask import Flask, jsonify, render_template, request, session
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

from database.init_db import DB_PATH, EVIDENCE_UPLOAD_DIR, init_database

BASE_DIR = Path(__file__).resolve().parent
ALLOWED_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp", ".pdf"}
MAX_CONTENT_LENGTH = 16 * 1024 * 1024  # 16 MB

app = Flask(__name__, template_folder="templates", static_folder="static")
app.config["SECRET_KEY"] = os.environ.get("SENTINELDB_SECRET_KEY", "sentineldb-forensic-3nf-secret-2026")
app.config["MAX_CONTENT_LENGTH"] = MAX_CONTENT_LENGTH

# Recent real SQL telemetry stream for the Live SQL Console & Schema Explorer
RECENT_SQL_STREAM: deque[dict] = deque(maxlen=15)

# Strict allowlist definition for all 9 3NF tables (used by Full CRUD Table Manager)
TABLE_REGISTRY = {
    "users": {
        "pk": "user_id",
        "order_by": "user_id ASC",
        "columns": [
            {"name": "user_id", "type": "integer", "pk": True, "editable": False},
            {"name": "full_name", "type": "text", "required": True},
            {"name": "email", "type": "email", "required": True},
            {"name": "phone", "type": "text", "required": True},
            {"name": "password_hash", "type": "password", "required": True, "label": "Password / Hash"},
            {"name": "role", "type": "enum", "options": ["citizen", "officer", "admin"], "required": True},
            {"name": "is_verified", "type": "boolean", "options": [1, 0], "required": True, "default": 1},
            {"name": "created_at", "type": "datetime", "editable": False},
        ],
    },
    "police_stations": {
        "pk": "station_id",
        "order_by": "station_id ASC",
        "columns": [
            {"name": "station_id", "type": "integer", "pk": True, "editable": False},
            {"name": "station_name", "type": "text", "required": True},
            {"name": "jurisdiction_area", "type": "text", "required": True},
            {"name": "latitude", "type": "real", "required": True},
            {"name": "longitude", "type": "real", "required": True},
            {"name": "contact_number", "type": "text", "required": True},
            {"name": "city", "type": "text", "required": True},
        ],
    },
    "officers": {
        "pk": "officer_id",
        "order_by": "officer_id ASC",
        "columns": [
            {"name": "officer_id", "type": "integer", "pk": True, "editable": False},
            {"name": "user_id", "type": "fk", "fk_table": "users", "required": True},
            {"name": "badge_number", "type": "text", "required": True},
            {"name": "rank", "type": "text", "required": True},
            {"name": "specialization", "type": "text", "required": True},
            {"name": "station_id", "type": "fk", "fk_table": "police_stations", "required": True},
            {"name": "active_case_count", "type": "integer", "required": True, "default": 0},
        ],
    },
    "crime_categories": {
        "pk": "category_id",
        "order_by": "category_id ASC",
        "columns": [
            {"name": "category_id", "type": "integer", "pk": True, "editable": False},
            {"name": "category_name", "type": "text", "required": True},
            {"name": "ipc_bns_section", "type": "text", "required": True},
            {"name": "severity_level", "type": "enum", "options": ["Low", "Medium", "High", "Critical"], "required": True},
            {"name": "sla_hours", "type": "integer", "required": True},
        ],
    },
    "crime_reports": {
        "pk": "report_id",
        "order_by": "report_id DESC",
        "columns": [
            {"name": "report_id", "type": "integer", "pk": True, "editable": False},
            {"name": "fir_number", "type": "text", "required": True},
            {"name": "reporter_id", "type": "fk", "fk_table": "users", "required": True},
            {"name": "category_id", "type": "fk", "fk_table": "crime_categories", "required": True},
            {"name": "station_id", "type": "fk", "fk_table": "police_stations", "required": True},
            {"name": "assigned_officer_id", "type": "fk", "fk_table": "officers", "nullable": True, "required": False},
            {"name": "title", "type": "text", "required": True},
            {"name": "description", "type": "textarea", "required": True},
            {"name": "incident_date", "type": "datetime", "required": True},
            {"name": "location_address", "type": "text", "required": True},
            {"name": "latitude", "type": "real", "nullable": True},
            {"name": "longitude", "type": "real", "nullable": True},
            {"name": "is_anonymous", "type": "boolean", "options": [0, 1], "required": True, "default": 0},
            {"name": "priority_score", "type": "integer", "required": True, "default": 50},
            {
                "name": "status",
                "type": "enum",
                "options": [
                    "Pending",
                    "Assigned",
                    "Under Investigation",
                    "Charge Sheet Filed",
                    "Resolved",
                    "Closed",
                ],
                "required": True,
                "default": "Pending",
            },
            {"name": "created_at", "type": "datetime", "editable": False},
            {"name": "updated_at", "type": "datetime", "editable": False},
        ],
    },
    "suspects_and_witnesses": {
        "pk": "person_id",
        "order_by": "person_id DESC",
        "columns": [
            {"name": "person_id", "type": "integer", "pk": True, "editable": False},
            {"name": "report_id", "type": "fk", "fk_table": "crime_reports", "required": True},
            {"name": "person_type", "type": "enum", "options": ["Suspect", "Witness", "Victim"], "required": True},
            {"name": "full_name", "type": "text", "required": True},
            {"name": "age", "type": "integer", "nullable": True},
            {"name": "gender", "type": "text", "nullable": True},
            {"name": "identifying_marks", "type": "text", "nullable": True},
            {"name": "statement_or_notes", "type": "textarea", "nullable": True},
            {"name": "custody_status", "type": "enum", "options": ["At Large", "Detained", "Cleared", "N/A"], "required": True, "default": "N/A"},
            {"name": "added_at", "type": "datetime", "editable": False},
        ],
    },
    "evidence": {
        "pk": "evidence_id",
        "order_by": "evidence_id DESC",
        "columns": [
            {"name": "evidence_id", "type": "integer", "pk": True, "editable": False},
            {"name": "report_id", "type": "fk", "fk_table": "crime_reports", "required": True},
            {"name": "uploaded_by_user_id", "type": "fk", "fk_table": "users", "required": True},
            {
                "name": "evidence_type",
                "type": "enum",
                "options": [
                    "Crime Scene Photo",
                    "CCTV Footage",
                    "Document",
                    "Forensic Report",
                    "Witness Statement",
                ],
                "required": True,
            },
            {"name": "title", "type": "text", "required": True},
            {"name": "description", "type": "textarea", "nullable": True},
            {"name": "file_path", "type": "text", "required": True},
            {"name": "original_filename", "type": "text", "required": True},
            {"name": "file_size_kb", "type": "real", "required": True, "default": 0},
            {"name": "mime_type", "type": "text", "required": True, "default": "application/octet-stream"},
            {"name": "sha256_hash", "type": "text", "required": True},
            {"name": "collected_at", "type": "datetime", "editable": False},
        ],
    },
    "chain_of_custody_logs": {
        "pk": "custody_id",
        "order_by": "custody_id DESC",
        "columns": [
            {"name": "custody_id", "type": "integer", "pk": True, "editable": False},
            {"name": "evidence_id", "type": "fk", "fk_table": "evidence", "required": True},
            {"name": "handled_by_officer_id", "type": "fk", "fk_table": "officers", "nullable": True},
            {"name": "action", "type": "enum", "options": ["Collected", "Uploaded", "Verified", "Transferred to Lab"], "required": True},
            {"name": "remarks", "type": "textarea", "nullable": True},
            {"name": "logged_at", "type": "datetime", "editable": False},
        ],
    },
    "investigation_logs": {
        "pk": "log_id",
        "order_by": "log_id DESC",
        "columns": [
            {"name": "log_id", "type": "integer", "pk": True, "editable": False},
            {"name": "report_id", "type": "fk", "fk_table": "crime_reports", "required": True},
            {"name": "officer_id", "type": "fk", "fk_table": "officers", "nullable": True},
            {"name": "previous_status", "type": "text", "nullable": True},
            {"name": "new_status", "type": "text", "required": True},
            {"name": "action_taken", "type": "text", "required": True},
            {"name": "remarks", "type": "textarea", "nullable": True},
            {"name": "updated_at", "type": "datetime", "editable": False},
        ],
    },
}


def get_db() -> sqlite3.Connection:
    """Open a read-write SQLite connection with foreign keys enabled."""
    if not DB_PATH.exists():
        init_database()
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")
    return conn


def get_readonly_db() -> sqlite3.Connection:
    """Open a strict read-only SQLite connection (crms.db?mode=ro + PRAGMA query_only)."""
    if not DB_PATH.exists():
        init_database()
    uri = f"file:{DB_PATH.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA query_only = ON;")
    return conn


def record_sql(label: str, sql: str, elapsed_ms: float, row_count: int) -> None:
    RECENT_SQL_STREAM.appendleft(
        {
            "label": label,
            "sql": " ".join(sql.split()),
            "raw_sql": sql.strip(),
            "elapsed_ms": round(elapsed_ms, 3),
            "row_count": row_count,
            "timestamp": time.strftime("%H:%M:%S"),
        }
    )


def timed_fetchall(conn: sqlite3.Connection, label: str, sql: str, params: tuple = ()) -> list[dict]:
    t0 = time.perf_counter()
    rows = conn.execute(sql, params).fetchall()
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    result = [dict(r) for r in rows]
    record_sql(label, sql, elapsed_ms, len(result))
    return result


def timed_fetchone(conn: sqlite3.Connection, label: str, sql: str, params: tuple = ()) -> dict | None:
    t0 = time.perf_counter()
    row = conn.execute(sql, params).fetchone()
    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    record_sql(label, sql, elapsed_ms, 1 if row else 0)
    return dict(row) if row else None


def get_active_user(conn: sqlite3.Connection) -> dict:
    """Resolve current active user from Flask session or default to Insp. Arjun Mehta (user_id=2)."""
    uid = session.get("user_id", 2)
    sql = """
        SELECT u.user_id, u.full_name, u.email, u.phone, u.role, u.is_verified, u.created_at,
               o.officer_id, o.badge_number, o.rank, o.specialization, o.station_id, o.active_case_count,
               ps.station_name
        FROM users u
        LEFT JOIN officers o ON u.user_id = o.user_id
        LEFT JOIN police_stations ps ON o.station_id = ps.station_id
        WHERE u.user_id = ?;
    """
    user = timed_fetchone(conn, "Load User Profile", sql, (uid,))
    if not user:
        user = timed_fetchone(conn, "Load Default Officer", sql, (2,))
    if user:
        session["user_id"] = user["user_id"]
    return user or {}


def get_fk_options(conn: sqlite3.Connection) -> dict:
    """Return human-readable dropdown options for all Foreign Keys across the 9 tables."""
    users = [
        {"value": r["user_id"], "label": f"#{r['user_id']} · {r['full_name']} ({r['role']})"}
        for r in conn.execute("SELECT user_id, full_name, role FROM users ORDER BY user_id").fetchall()
    ]
    police_stations = [
        {"value": r["station_id"], "label": f"#{r['station_id']} · {r['station_name']}"}
        for r in conn.execute("SELECT station_id, station_name FROM police_stations ORDER BY station_id").fetchall()
    ]
    officers = [
        {"value": r["officer_id"], "label": f"#{r['officer_id']} · {r['full_name']} [{r['badge_number']}]"}
        for r in conn.execute(
            """
            SELECT o.officer_id, u.full_name, o.badge_number
            FROM officers o JOIN users u ON o.user_id = u.user_id
            ORDER BY o.officer_id
            """
        ).fetchall()
    ]
    crime_categories = [
        {"value": r["category_id"], "label": f"#{r['category_id']} · {r['category_name']} ({r['severity_level']})"}
        for r in conn.execute("SELECT category_id, category_name, severity_level FROM crime_categories ORDER BY category_id").fetchall()
    ]
    crime_reports = [
        {"value": r["report_id"], "label": f"#{r['report_id']} · {r['fir_number']} — {r['title'][:36]}"}
        for r in conn.execute("SELECT report_id, fir_number, title FROM crime_reports ORDER BY report_id DESC").fetchall()
    ]
    evidence = [
        {"value": r["evidence_id"], "label": f"#{r['evidence_id']} · {r['title'][:40]}"}
        for r in conn.execute("SELECT evidence_id, title FROM evidence ORDER BY evidence_id DESC").fetchall()
    ]
    return {
        "users": users,
        "police_stations": police_stations,
        "officers": officers,
        "crime_categories": crime_categories,
        "crime_reports": crime_reports,
        "evidence": evidence,
    }


def save_uploaded_evidence(file_storage) -> dict:
    """Validate and save an uploaded evidence file with UUID prefix + SHA-256 hash."""
    if not file_storage or not file_storage.filename:
        raise ValueError("No file provided")
    orig_name = secure_filename(file_storage.filename)
    ext = Path(orig_name).suffix.lower()
    if ext not in ALLOWED_EXTENSIONS:
        raise ValueError(f"Unsupported file extension '{ext}'. Allowed: {', '.join(sorted(ALLOWED_EXTENSIONS))}")

    EVIDENCE_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    stored_name = f"{uuid.uuid4().hex[:10]}_{orig_name}"
    dest_path = EVIDENCE_UPLOAD_DIR / stored_name
    file_storage.save(dest_path)

    h = hashlib.sha256()
    with open(dest_path, "rb") as f:
        for chunk in iter(lambda: f.read(8192), b""):
            h.update(chunk)
    size_kb = round(dest_path.stat().st_size / 1024.0, 2)

    return {
        "file_path": f"uploads/evidence/{stored_name}",
        "original_filename": orig_name,
        "file_size_kb": size_kb,
        "mime_type": file_storage.mimetype or "application/octet-stream",
        "sha256_hash": h.hexdigest(),
    }


# ============================================================================
# Page Routes
# ============================================================================

def _render_page(template_name: str, active_page: str):
    if not DB_PATH.exists():
        init_database()
    return render_template(template_name, active_page=active_page)


@app.route("/")
@app.route("/dashboard")
def page_dashboard():
    return _render_page("dashboard.html", "dashboard")


@app.route("/login")
def page_login():
    return _render_page("login.html", "login")


@app.route("/reports")
def page_reports():
    return _render_page("reports.html", "reports")


@app.route("/file-fir")
def page_file_fir():
    return _render_page("file_fir.html", "file-fir")


@app.route("/workbench")
def page_workbench():
    return _render_page("workbench.html", "workbench")


@app.route("/db-manager")
def page_db_manager():
    return _render_page("db_manager.html", "db-manager")


@app.route("/sql-console")
def page_sql_console():
    return _render_page("sql_console.html", "sql-console")


@app.route("/reports/<int:report_id>/print")
def printable_fir_page(report_id: int):
    conn = get_db()
    try:
        fir = timed_fetchone(conn, "Printable FIR Summary", "SELECT * FROM vw_full_fir_summary WHERE report_id = ?;", (report_id,))
        if not fir:
            return "FIR Record Not Found", 404
        persons = timed_fetchall(
            conn,
            "Printable Persons",
            "SELECT * FROM suspects_and_witnesses WHERE report_id = ? ORDER BY added_at ASC;",
            (report_id,),
        )
        evidence_items = timed_fetchall(
            conn,
            "Printable Evidence",
            """
            SELECT e.*, u.full_name AS uploaded_by_name
            FROM evidence e
            JOIN users u ON e.uploaded_by_user_id = u.user_id
            WHERE e.report_id = ?
            ORDER BY e.collected_at ASC;
            """,
            (report_id,),
        )
        custody_logs = timed_fetchall(
            conn,
            "Printable Custody",
            """
            SELECT c.*, e.title AS evidence_title, ou.full_name AS handler_name, o.badge_number
            FROM chain_of_custody_logs c
            JOIN evidence e ON c.evidence_id = e.evidence_id
            LEFT JOIN officers o ON c.handled_by_officer_id = o.officer_id
            LEFT JOIN users ou ON o.user_id = ou.user_id
            WHERE e.report_id = ?
            ORDER BY c.logged_at ASC;
            """,
            (report_id,),
        )
        inv_logs = timed_fetchall(
            conn,
            "Printable Audit Logs",
            """
            SELECT il.*, ou.full_name AS officer_name, o.badge_number
            FROM investigation_logs il
            LEFT JOIN officers o ON il.officer_id = o.officer_id
            LEFT JOIN users ou ON o.user_id = ou.user_id
            WHERE il.report_id = ?
            ORDER BY il.updated_at ASC, il.log_id ASC;
            """,
            (report_id,),
        )
        return render_template(
            "printable_fir.html",
            fir=fir,
            persons=persons,
            evidence_items=evidence_items,
            custody_logs=custody_logs,
            inv_logs=inv_logs,
        )
    finally:
        conn.close()


# ============================================================================
# Auth & Persona Switching API
# ============================================================================

@app.route("/api/auth/session", methods=["GET"])
def api_auth_session():
    conn = get_db()
    try:
        user = get_active_user(conn)
        personas = timed_fetchall(
            conn,
            "Load Quick-Switch Personas",
            """
            SELECT u.user_id, u.full_name, u.email, u.role,
                   o.officer_id, o.badge_number, o.rank, o.specialization, ps.station_name
            FROM users u
            LEFT JOIN officers o ON u.user_id = o.user_id
            LEFT JOIN police_stations ps ON o.station_id = ps.station_id
            ORDER BY CASE u.role WHEN 'admin' THEN 1 WHEN 'officer' THEN 2 ELSE 3 END, u.user_id ASC;
            """,
        )
        return jsonify({"user": user, "personas": personas, "sql_stream": list(RECENT_SQL_STREAM)})
    finally:
        conn.close()


@app.route("/api/auth/switch", methods=["POST"])
def api_auth_switch():
    data = request.get_json(silent=True) or {}
    user_id = data.get("user_id")
    if not user_id:
        return jsonify({"error": "user_id is required"}), 400
    conn = get_db()
    try:
        row = conn.execute("SELECT user_id FROM users WHERE user_id = ?;", (user_id,)).fetchone()
        if not row:
            return jsonify({"error": "User not found"}), 404
        session["user_id"] = int(user_id)
        user = get_active_user(conn)
        return jsonify({"user": user, "sql_stream": list(RECENT_SQL_STREAM)})
    finally:
        conn.close()


@app.route("/api/auth/login", methods=["POST"])
def api_auth_login():
    data = request.get_json(silent=True) or {}
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    if not email or not password:
        return jsonify({"error": "Email and password are required"}), 400
    conn = get_db()
    try:
        row = conn.execute("SELECT user_id, password_hash FROM users WHERE lower(email) = ?;", (email,)).fetchone()
        if not row or not check_password_hash(row["password_hash"], password):
            return jsonify({"error": "Invalid email or password"}), 401
        session["user_id"] = row["user_id"]
        user = get_active_user(conn)
        return jsonify({"user": user, "sql_stream": list(RECENT_SQL_STREAM)})
    finally:
        conn.close()


@app.route("/api/auth/register", methods=["POST"])
def api_auth_register():
    data = request.get_json(silent=True) or {}
    full_name = (data.get("full_name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    phone = (data.get("phone") or "").strip()
    password = data.get("password") or ""
    if not full_name or not email or not phone or len(password) < 6:
        return jsonify({"error": "Full name, email, phone, and password (min 6 chars) are required"}), 400
    conn = get_db()
    try:
        cur = conn.execute(
            """
            INSERT INTO users (full_name, email, phone, password_hash, role, is_verified)
            VALUES (?, ?, ?, ?, 'citizen', 1);
            """,
            (full_name, email, phone, generate_password_hash(password)),
        )
        conn.commit()
        session["user_id"] = cur.lastrowid
        user = get_active_user(conn)
        return jsonify({"user": user, "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except sqlite3.IntegrityError as exc:
        return jsonify({"error": f"Account already exists or invalid data: {exc}"}), 409
    finally:
        conn.close()


# ============================================================================
# Metadata & Analytics API
# ============================================================================

@app.route("/api/meta", methods=["GET"])
def api_meta():
    conn = get_db()
    try:
        categories = timed_fetchall(conn, "Load Crime Categories", "SELECT * FROM crime_categories ORDER BY category_id;")
        stations = timed_fetchall(conn, "Load Police Stations", "SELECT * FROM police_stations ORDER BY station_id;")
        officers = timed_fetchall(
            conn,
            "Load Officers Roster",
            """
            SELECT o.*, u.full_name, u.email, ps.station_name
            FROM officers o
            JOIN users u ON o.user_id = u.user_id
            JOIN police_stations ps ON o.station_id = ps.station_id
            ORDER BY o.officer_id;
            """,
        )
        return jsonify(
            {
                "categories": categories,
                "stations": stations,
                "officers": officers,
                "sql_stream": list(RECENT_SQL_STREAM),
            }
        )
    finally:
        conn.close()


@app.route("/api/analytics", methods=["GET"])
def api_analytics():
    conn = get_db()
    try:
        station_stats = timed_fetchall(
            conn,
            "Query Station Analytics View",
            "SELECT * FROM vw_station_performance_analytics ORDER BY total_cases DESC, station_id ASC;",
        )
        overdue_cases = timed_fetchall(
            conn,
            "Query Overdue SLA View",
            "SELECT * FROM vw_overdue_sla_cases ORDER BY hours_overdue DESC;",
        )
        by_category = timed_fetchall(
            conn,
            "Group Cases by Category",
            """
            SELECT cc.category_id, cc.category_name, cc.severity_level,
                   COUNT(cr.report_id) AS total_cases,
                   SUM(CASE WHEN cr.status IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS resolved_cases
            FROM crime_categories cc
            LEFT JOIN crime_reports cr ON cc.category_id = cr.category_id
            GROUP BY cc.category_id, cc.category_name, cc.severity_level
            ORDER BY total_cases DESC, cc.category_id ASC;
            """,
        )
        by_status = timed_fetchall(
            conn,
            "Group Cases by Status",
            """
            SELECT status, COUNT(*) AS count
            FROM crime_reports
            GROUP BY status;
            """,
        )
        officer_load = timed_fetchall(
            conn,
            "Officer Active Load",
            """
            SELECT o.officer_id, o.badge_number, o.rank, o.specialization, o.active_case_count,
                   u.full_name, ps.station_name,
                   (SELECT COUNT(*) FROM crime_reports cr WHERE cr.assigned_officer_id = o.officer_id AND cr.status IN ('Resolved', 'Closed')) AS resolved_count
            FROM officers o
            JOIN users u ON o.user_id = u.user_id
            JOIN police_stations ps ON o.station_id = ps.station_id
            ORDER BY o.active_case_count DESC, o.officer_id ASC;
            """,
        )
        table_counts = {}
        for tname in TABLE_REGISTRY:
            table_counts[tname] = conn.execute(f"SELECT COUNT(*) FROM {tname};").fetchone()[0]

        summary_totals = timed_fetchone(
            conn,
            "Aggregate Summary KPIs",
            """
            SELECT
                COUNT(*) AS total_firs,
                SUM(CASE WHEN status = 'Pending' THEN 1 ELSE 0 END) AS pending_firs,
                SUM(CASE WHEN status IN ('Assigned', 'Under Investigation', 'Charge Sheet Filed') THEN 1 ELSE 0 END) AS active_firs,
                SUM(CASE WHEN status IN ('Resolved', 'Closed') THEN 1 ELSE 0 END) AS resolved_firs
            FROM crime_reports;
            """,
        )
        return jsonify(
            {
                "kpis": summary_totals,
                "overdue_count": len(overdue_cases),
                "overdue_cases": overdue_cases,
                "station_stats": station_stats,
                "by_category": by_category,
                "by_status": by_status,
                "officer_load": officer_load,
                "table_counts": table_counts,
                "sql_stream": list(RECENT_SQL_STREAM),
            }
        )
    finally:
        conn.close()


# ============================================================================
# FIR / Case Reports CRUD & Workflows
# ============================================================================

@app.route("/api/reports", methods=["GET"])
def api_list_reports():
    conn = get_db()
    try:
        user = get_active_user(conn)
        q = (request.args.get("q") or "").strip().lower()
        status = (request.args.get("status") or "ALL").strip()
        severity = (request.args.get("severity") or "ALL").strip()
        station = (request.args.get("station") or "ALL").strip()
        scope = (request.args.get("scope") or "all").strip()
        date_from = (request.args.get("date_from") or "").strip()
        date_to = (request.args.get("date_to") or "").strip()

        where_clauses = ["1=1"]
        params: list = []

        if status != "ALL":
            where_clauses.append("status = ?")
            params.append(status)
        if severity != "ALL":
            where_clauses.append("severity_level = ?")
            params.append(severity)
        if station != "ALL":
            if station.isdigit():
                where_clauses.append("station_id = ?")
                params.append(int(station))
            else:
                where_clauses.append("station_name = ?")
                params.append(station)
        if date_from:
            where_clauses.append("date(created_at) >= date(?)")
            params.append(date_from)
        if date_to:
            where_clauses.append("date(created_at) <= date(?)")
            params.append(date_to)
        if scope == "mine" and user:
            if user.get("role") == "citizen":
                where_clauses.append("reporter_id = ?")
                params.append(user["user_id"])
            elif user.get("role") == "officer" and user.get("officer_id"):
                where_clauses.append("assigned_officer_id = ?")
                params.append(user["officer_id"])
        elif scope == "station" and user and user.get("station_id"):
            where_clauses.append("station_id = ?")
            params.append(user["station_id"])
        if q:
            like = f"%{q}%"
            where_clauses.append(
                "(lower(fir_number) LIKE ? OR lower(title) LIKE ? OR lower(description) LIKE ? "
                "OR lower(category_name) LIKE ? OR lower(ipc_bns_section) LIKE ? "
                "OR lower(location_address) LIKE ? OR lower(station_name) LIKE ? "
                "OR lower(COALESCE(officer_name, '')) LIKE ?)"
            )
            params.extend([like] * 8)

        sql = f"""
            SELECT * FROM vw_full_fir_summary
            WHERE {' AND '.join(where_clauses)}
            ORDER BY report_id DESC;
        """
        rows = timed_fetchall(conn, "Query Case Workspace (vw_full_fir_summary)", sql, tuple(params))
        return jsonify({"reports": rows, "total": len(rows), "sql_stream": list(RECENT_SQL_STREAM)})
    finally:
        conn.close()


@app.route("/api/reports", methods=["POST"])
def api_create_report():
    conn = get_db()
    try:
        user = get_active_user(conn)
        is_multipart = request.content_type and "multipart/form-data" in request.content_type
        form = request.form if is_multipart else (request.get_json(silent=True) or {})

        title = (form.get("title") or "").strip()
        description = (form.get("description") or "").strip() or "Initial citizen/officer incident intake report."
        category_id = form.get("category_id")
        station_id = form.get("station_id")
        incident_date = (form.get("incident_date") or "").strip() or time.strftime("%Y-%m-%d %H:%M:%S")
        location_address = (form.get("location_address") or "").strip() or "Metro City Jurisdiction"
        is_anonymous = 1 if str(form.get("is_anonymous", "0")).lower() in ("1", "true", "on", "yes") else 0
        assigned_officer_id = form.get("assigned_officer_id") or None
        if assigned_officer_id == "":
            assigned_officer_id = None

        if not title or not category_id or not station_id:
            return jsonify({"error": "title, category_id, and station_id are required"}), 400

        cat = conn.execute("SELECT severity_level FROM crime_categories WHERE category_id = ?;", (int(category_id),)).fetchone()
        if not cat:
            return jsonify({"error": "Invalid category_id"}), 400

        sev_priority = {"Critical": 95, "High": 82, "Medium": 60, "Low": 35}
        priority_score = int(form.get("priority_score") or sev_priority.get(cat["severity_level"], 50))

        # Generate unique FIR-2026-XXXX number
        max_row = conn.execute("SELECT COALESCE(MAX(report_id), 0) AS max_id FROM crime_reports;").fetchone()
        next_seq = 101 + int(max_row["max_id"])
        fir_number = f"FIR-2026-{next_seq:04d}"
        while conn.execute("SELECT 1 FROM crime_reports WHERE fir_number = ?;", (fir_number,)).fetchone():
            next_seq += 1
            fir_number = f"FIR-2026-{next_seq:04d}"

        reporter_id = int(form.get("reporter_id") or user.get("user_id") or 8)

        t0 = time.perf_counter()
        cur = conn.execute(
            """
            INSERT INTO crime_reports (
                fir_number, reporter_id, category_id, station_id, assigned_officer_id,
                title, description, incident_date, location_address, latitude, longitude,
                is_anonymous, priority_score, status
            ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending');
            """,
            (
                fir_number,
                reporter_id,
                int(category_id),
                int(station_id),
                title,
                description,
                incident_date,
                location_address,
                float(form["latitude"]) if form.get("latitude") else None,
                float(form["longitude"]) if form.get("longitude") else None,
                is_anonymous,
                priority_score,
            ),
        )
        report_id = cur.lastrowid

        # If an officer was chosen at intake, assign via UPDATE so triggers log and update active_case_count
        if assigned_officer_id:
            conn.execute(
                """
                UPDATE crime_reports
                SET assigned_officer_id = ?, status = 'Assigned', updated_at = CURRENT_TIMESTAMP
                WHERE report_id = ?;
                """,
                (int(assigned_officer_id), report_id),
            )

        # Optional initial evidence file uploaded during FIR creation
        if is_multipart and "evidence_file" in request.files and request.files["evidence_file"].filename:
            fmeta = save_uploaded_evidence(request.files["evidence_file"])
            ev_type = form.get("evidence_type") or "Crime Scene Photo"
            ev_title = (form.get("evidence_title") or "").strip() or f"Intake Proof — {fmeta['original_filename']}"
            conn.execute(
                """
                INSERT INTO evidence (
                    report_id, uploaded_by_user_id, evidence_type, title, description,
                    file_path, original_filename, file_size_kb, mime_type, sha256_hash
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
                """,
                (
                    report_id,
                    reporter_id,
                    ev_type,
                    ev_title,
                    "Uploaded during initial FIR registration.",
                    fmeta["file_path"],
                    fmeta["original_filename"],
                    fmeta["file_size_kb"],
                    fmeta["mime_type"],
                    fmeta["sha256_hash"],
                ),
            )

        conn.commit()
        record_sql("Insert New FIR", "INSERT INTO crime_reports (...) VALUES (...);", (time.perf_counter() - t0) * 1000.0, 1)
        created = timed_fetchone(conn, "Fetch Created FIR", "SELECT * FROM vw_full_fir_summary WHERE report_id = ?;", (report_id,))
        return jsonify({"report": created, "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except ValueError as exc:
        conn.rollback()
        return jsonify({"error": str(exc)}), 400
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"Database error: {exc}"}), 400
    finally:
        conn.close()


@app.route("/api/reports/<int:report_id>", methods=["GET"])
def api_get_report_dossier(report_id: int):
    conn = get_db()
    try:
        fir = timed_fetchone(conn, "Fetch FIR Dossier", "SELECT * FROM vw_full_fir_summary WHERE report_id = ?;", (report_id,))
        if not fir:
            return jsonify({"error": "FIR not found"}), 404
        return jsonify(_load_dossier_payload(conn, fir))
    finally:
        conn.close()


@app.route("/api/reports/fir/<fir_number>", methods=["GET"])
def api_get_report_by_fir(fir_number: str):
    conn = get_db()
    try:
        fir = timed_fetchone(conn, "Fetch FIR Dossier by Number", "SELECT * FROM vw_full_fir_summary WHERE fir_number = ?;", (fir_number,))
        if not fir:
            return jsonify({"error": "FIR not found"}), 404
        return jsonify(_load_dossier_payload(conn, fir))
    finally:
        conn.close()


def _load_dossier_payload(conn: sqlite3.Connection, fir: dict) -> dict:
    rid = fir["report_id"]
    persons = timed_fetchall(
        conn,
        "Load Suspects & Witnesses",
        "SELECT * FROM suspects_and_witnesses WHERE report_id = ? ORDER BY added_at DESC, person_id DESC;",
        (rid,),
    )
    evidence_items = timed_fetchall(
        conn,
        "Load Case Evidence",
        """
        SELECT e.*, u.full_name AS uploaded_by_name
        FROM evidence e
        JOIN users u ON e.uploaded_by_user_id = u.user_id
        WHERE e.report_id = ?
        ORDER BY e.collected_at DESC, e.evidence_id DESC;
        """,
        (rid,),
    )
    custody_logs = timed_fetchall(
        conn,
        "Load Chain of Custody",
        """
        SELECT c.*, e.title AS evidence_title, ou.full_name AS handler_name, o.badge_number
        FROM chain_of_custody_logs c
        JOIN evidence e ON c.evidence_id = e.evidence_id
        LEFT JOIN officers o ON c.handled_by_officer_id = o.officer_id
        LEFT JOIN users ou ON o.user_id = ou.user_id
        WHERE e.report_id = ?
        ORDER BY c.logged_at DESC, c.custody_id DESC;
        """,
        (rid,),
    )
    inv_logs = timed_fetchall(
        conn,
        "Load Investigation Audit Logs",
        """
        SELECT il.*, ou.full_name AS officer_name, o.badge_number
        FROM investigation_logs il
        LEFT JOIN officers o ON il.officer_id = o.officer_id
        LEFT JOIN users ou ON o.user_id = ou.user_id
        WHERE il.report_id = ?
        ORDER BY il.updated_at DESC, il.log_id DESC;
        """,
        (rid,),
    )
    return {
        "report": fir,
        "persons": persons,
        "evidence": evidence_items,
        "custody_logs": custody_logs,
        "investigation_logs": inv_logs,
        "sql_stream": list(RECENT_SQL_STREAM),
    }


@app.route("/api/reports/<int:report_id>/status", methods=["PUT"])
def api_update_report_status(report_id: int):
    data = request.get_json(silent=True) or {}
    new_status = data.get("status")
    assigned_officer_id = data.get("assigned_officer_id", "__KEEP__")
    remarks = (data.get("remarks") or "").strip()

    conn = get_db()
    try:
        user = get_active_user(conn)
        current = conn.execute("SELECT * FROM crime_reports WHERE report_id = ?;", (report_id,)).fetchone()
        if not current:
            return jsonify({"error": "FIR not found"}), 404

        next_status = new_status if new_status else current["status"]
        if assigned_officer_id == "__KEEP__":
            next_officer = current["assigned_officer_id"]
        elif assigned_officer_id in (None, "", "null"):
            next_officer = None
        else:
            next_officer = int(assigned_officer_id)
            if next_status == "Pending" and not new_status:
                next_status = "Assigned"

        sql = """
            UPDATE crime_reports
            SET status = ?, assigned_officer_id = ?, updated_at = CURRENT_TIMESTAMP
            WHERE report_id = ?;
        """
        t0 = time.perf_counter()
        conn.execute(sql, (next_status, next_officer, report_id))

        # If officer/admin provided specific investigation remarks, store them cleanly
        if remarks:
            actor_officer_id = user.get("officer_id") or next_officer
            if current["status"] != next_status or current["assigned_officer_id"] != next_officer:
                # Update the trigger-created log row with the human remarks
                conn.execute(
                    """
                    UPDATE investigation_logs
                    SET remarks = ?, officer_id = COALESCE(?, officer_id)
                    WHERE log_id = (SELECT MAX(log_id) FROM investigation_logs WHERE report_id = ?);
                    """,
                    (remarks, actor_officer_id, report_id),
                )
            else:
                conn.execute(
                    """
                    INSERT INTO investigation_logs (report_id, officer_id, previous_status, new_status, action_taken, remarks)
                    VALUES (?, ?, ?, ?, 'Investigation Note Added', ?);
                    """,
                    (report_id, actor_officer_id, current["status"], next_status, remarks),
                )

        conn.commit()
        record_sql("Update Case Status (Triggers Fired)", sql, (time.perf_counter() - t0) * 1000.0, 1)
        fir = timed_fetchone(conn, "Reload FIR Dossier", "SELECT * FROM vw_full_fir_summary WHERE report_id = ?;", (report_id,))
        return jsonify(_load_dossier_payload(conn, fir))
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"Update failed: {exc}"}), 400
    finally:
        conn.close()


# ============================================================================
# Suspects & Witnesses API
# ============================================================================

@app.route("/api/reports/<int:report_id>/persons", methods=["POST"])
def api_add_person(report_id: int):
    data = request.get_json(silent=True) or {}
    person_type = data.get("person_type")
    full_name = (data.get("full_name") or "").strip()
    if not person_type or not full_name:
        return jsonify({"error": "person_type and full_name are required"}), 400
    conn = get_db()
    try:
        age = int(data["age"]) if str(data.get("age", "")).strip() else None
        cur = conn.execute(
            """
            INSERT INTO suspects_and_witnesses (
                report_id, person_type, full_name, age, gender, identifying_marks, statement_or_notes, custody_status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?);
            """,
            (
                report_id,
                person_type,
                full_name,
                age,
                (data.get("gender") or "").strip() or None,
                (data.get("identifying_marks") or "").strip() or None,
                (data.get("statement_or_notes") or "").strip() or None,
                data.get("custody_status") or "N/A",
            ),
        )
        conn.commit()
        row = timed_fetchone(conn, "Load Added Person", "SELECT * FROM suspects_and_witnesses WHERE person_id = ?;", (cur.lastrowid,))
        return jsonify({"person": row, "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"Failed to add person: {exc}"}), 400
    finally:
        conn.close()


# ============================================================================
# Evidence Upload, Integrity Hash Verification & Chain of Custody API
# ============================================================================

@app.route("/api/reports/<int:report_id>/evidence", methods=["POST"])
def api_upload_evidence(report_id: int):
    if "file" not in request.files:
        return jsonify({"error": "Multipart file field 'file' is required"}), 400
    conn = get_db()
    try:
        user = get_active_user(conn)
        if not conn.execute("SELECT 1 FROM crime_reports WHERE report_id = ?;", (report_id,)).fetchone():
            return jsonify({"error": "FIR report not found"}), 404

        fmeta = save_uploaded_evidence(request.files["file"])
        ev_type = request.form.get("evidence_type") or "Crime Scene Photo"
        title = (request.form.get("title") or "").strip() or fmeta["original_filename"]
        description = (request.form.get("description") or "").strip() or None
        uploader_id = int(request.form.get("uploaded_by_user_id") or user.get("user_id") or 2)

        sql = """
            INSERT INTO evidence (
                report_id, uploaded_by_user_id, evidence_type, title, description,
                file_path, original_filename, file_size_kb, mime_type, sha256_hash
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);
        """
        t0 = time.perf_counter()
        cur = conn.execute(
            sql,
            (
                report_id,
                uploader_id,
                ev_type,
                title,
                description,
                fmeta["file_path"],
                fmeta["original_filename"],
                fmeta["file_size_kb"],
                fmeta["mime_type"],
                fmeta["sha256_hash"],
            ),
        )
        conn.commit()
        record_sql("Upload Evidence (trg_evidence_custody_init)", sql, (time.perf_counter() - t0) * 1000.0, 1)
        ev_row = timed_fetchone(conn, "Fetch Uploaded Evidence", "SELECT * FROM evidence WHERE evidence_id = ?;", (cur.lastrowid,))
        return jsonify({"evidence": ev_row, "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"Database error: {exc}"}), 400
    finally:
        conn.close()


@app.route("/api/evidence/<int:evidence_id>/verify", methods=["GET"])
def api_verify_evidence(evidence_id: int):
    conn = get_db()
    try:
        ev = timed_fetchone(conn, "Verify Evidence SHA-256", "SELECT * FROM evidence WHERE evidence_id = ?;", (evidence_id,))
        if not ev:
            return jsonify({"error": "Evidence item not found"}), 404
        disk_path = BASE_DIR / "static" / ev["file_path"]
        if not disk_path.exists():
            return jsonify(
                {
                    "evidence_id": evidence_id,
                    "file_exists": False,
                    "verified": False,
                    "stored_hash": ev["sha256_hash"],
                    "live_hash": None,
                    "message": "Evidence file missing on disk",
                }
            )
        h = hashlib.sha256()
        with open(disk_path, "rb") as f:
            for chunk in iter(lambda: f.read(8192), b""):
                h.update(chunk)
        live_hash = h.hexdigest()
        matched = live_hash == ev["sha256_hash"]
        return jsonify(
            {
                "evidence_id": evidence_id,
                "file_exists": True,
                "verified": matched,
                "stored_hash": ev["sha256_hash"],
                "live_hash": live_hash,
                "message": "SHA-256 Cryptographic Digest Verified — Untampered" if matched else "HASH MISMATCH DETECTED",
            }
        )
    finally:
        conn.close()


@app.route("/api/evidence/<int:evidence_id>/custody", methods=["POST"])
def api_add_custody_log(evidence_id: int):
    data = request.get_json(silent=True) or {}
    action = data.get("action")
    remarks = (data.get("remarks") or "").strip()
    if not action:
        return jsonify({"error": "action is required"}), 400
    conn = get_db()
    try:
        user = get_active_user(conn)
        officer_id = data.get("handled_by_officer_id") or user.get("officer_id")
        if not officer_id:
            row = conn.execute("SELECT officer_id FROM officers ORDER BY officer_id LIMIT 1;").fetchone()
            officer_id = row["officer_id"] if row else None
        cur = conn.execute(
            """
            INSERT INTO chain_of_custody_logs (evidence_id, handled_by_officer_id, action, remarks)
            VALUES (?, ?, ?, ?);
            """,
            (evidence_id, officer_id, action, remarks or None),
        )
        conn.commit()
        row = timed_fetchone(conn, "Fetch Custody Log", "SELECT * FROM chain_of_custody_logs WHERE custody_id = ?;", (cur.lastrowid,))
        return jsonify({"custody_log": row, "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"Failed to log custody action: {exc}"}), 400
    finally:
        conn.close()


# ============================================================================
# Live Read-Only SQL Console
# ============================================================================

@app.route("/api/sql/query", methods=["POST"])
def api_run_readonly_sql():
    data = request.get_json(silent=True) or {}
    sql = (data.get("sql") or "").strip()
    if not sql:
        return jsonify({"error": "SQL query cannot be empty"}), 400

    # Strip trailing semicolon only; reject multi-statement payloads
    cleaned = sql.rstrip(";").strip()
    if ";" in cleaned:
        return jsonify({"error": "Only a single read-only SELECT statement is permitted"}), 400

    first_token = re.split(r"\s+", cleaned, maxsplit=1)[0].upper()
    if first_token not in {"SELECT", "WITH", "EXPLAIN", "PRAGMA"}:
        return jsonify({"error": f"Forbidden keyword '{first_token}': read-only SELECT queries only"}), 403

    forbidden = re.search(r"\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM|REINDEX)\b", cleaned, re.IGNORECASE)
    if forbidden:
        return jsonify({"error": f"Write/DDL keyword '{forbidden.group(1).upper()}' blocked in read-only console"}), 403

    conn = get_readonly_db()
    try:
        t0 = time.perf_counter()
        cur = conn.execute(cleaned)
        rows = cur.fetchall()
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 3)
        columns = [desc[0] for desc in cur.description] if cur.description else []
        data_rows = [[row[c] for c in columns] for row in rows[:200]]
        record_sql("Live SQL Console (mode=ro)", cleaned, elapsed_ms, len(rows))
        return jsonify(
            {
                "columns": columns,
                "rows": data_rows,
                "row_count": len(rows),
                "truncated": len(rows) > 200,
                "elapsed_ms": elapsed_ms,
                "sql_stream": list(RECENT_SQL_STREAM),
            }
        )
    except sqlite3.Error as exc:
        return jsonify({"error": f"SQLite Error: {exc}"}), 400
    finally:
        conn.close()


# ============================================================================
# NEW REQUIREMENT: Full 9-Table Editable Database Table Manager (CRUD API)
# ============================================================================

def _coerce_column_value(col_meta: dict, raw_val, is_update: bool = False):
    """Coerce and validate incoming JSON value according to column schema."""
    name = col_meta["name"]
    ctype = col_meta["type"]
    nullable = col_meta.get("nullable", False)

    if raw_val is None or (isinstance(raw_val, str) and raw_val.strip() == ""):
        if nullable:
            return None
        if col_meta.get("default") is not None and not is_update:
            return col_meta["default"]
        if not col_meta.get("required", False):
            return None
        raise ValueError(f"Column '{name}' is required and cannot be empty")

    if ctype == "password":
        s = str(raw_val).strip()
        # Hash plaintext passwords automatically; keep already-hashed PBKDF2/scrypt strings intact
        if s.startswith(("pbkdf2:", "scrypt:")):
            return s
        return generate_password_hash(s)

    if ctype in ("integer", "fk"):
        return int(raw_val)
    if ctype == "real":
        return float(raw_val)
    if ctype == "boolean":
        if str(raw_val).lower() in ("1", "true", "yes", "on"):
            return 1
        return 0
    return str(raw_val).strip()


@app.route("/api/admin/tables", methods=["GET"])
def api_admin_list_tables():
    conn = get_db()
    try:
        fk_options = get_fk_options(conn)
        tables_meta = []
        for tname, spec in TABLE_REGISTRY.items():
            cnt = conn.execute(f"SELECT COUNT(*) FROM {tname};").fetchone()[0]
            cols = []
            for c in spec["columns"]:
                col_copy = dict(c)
                if c.get("type") == "fk" and c.get("fk_table") in fk_options:
                    col_copy["options"] = fk_options[c["fk_table"]]
                cols.append(col_copy)
            tables_meta.append({"name": tname, "pk": spec["pk"], "row_count": cnt, "columns": cols})
        return jsonify({"tables": tables_meta, "fk_options": fk_options})
    finally:
        conn.close()


@app.route("/api/admin/table/<table_name>", methods=["GET"])
def api_admin_get_table(table_name: str):
    if table_name not in TABLE_REGISTRY:
        return jsonify({"error": f"Unknown table '{table_name}'"}), 404
    spec = TABLE_REGISTRY[table_name]
    q = (request.args.get("q") or "").strip().lower()
    conn = get_db()
    try:
        fk_options = get_fk_options(conn)
        sql = f"SELECT * FROM {table_name} ORDER BY {spec['order_by']};"
        rows = timed_fetchall(conn, f"Inspect Table: {table_name}", sql)
        if q:
            rows = [
                r for r in rows
                if any(q in str(v).lower() for v in r.values() if v is not None)
            ]
        cols = []
        for c in spec["columns"]:
            col_copy = dict(c)
            if c.get("type") == "fk" and c.get("fk_table") in fk_options:
                col_copy["options"] = fk_options[c["fk_table"]]
            cols.append(col_copy)
        return jsonify(
            {
                "table": table_name,
                "pk": spec["pk"],
                "columns": cols,
                "rows": rows,
                "row_count": len(rows),
                "sql_stream": list(RECENT_SQL_STREAM),
            }
        )
    finally:
        conn.close()


@app.route("/api/admin/table/<table_name>", methods=["POST"])
def api_admin_insert_row(table_name: str):
    if table_name not in TABLE_REGISTRY:
        return jsonify({"error": f"Unknown table '{table_name}'"}), 404
    spec = TABLE_REGISTRY[table_name]
    payload = request.get_json(silent=True) or {}

    conn = get_db()
    try:
        insert_cols = []
        insert_vals = []
        for c in spec["columns"]:
            if not c.get("editable", True):
                continue
            cname = c["name"]
            if cname not in payload and c.get("default") is not None:
                val = c["default"]
            elif cname not in payload and not c.get("required", False):
                continue
            else:
                val = _coerce_column_value(c, payload.get(cname), is_update=False)
            insert_cols.append(cname)
            insert_vals.append(val)

        if not insert_cols:
            return jsonify({"error": "No valid columns supplied"}), 400

        placeholders = ", ".join(["?"] * len(insert_cols))
        col_list = ", ".join(insert_cols)

        # If inserting directly into crime_reports with assigned_officer_id and non-closed status,
        # insert unassigned first then UPDATE so trg_audit_case_updates & trg_increment_officer_load fire!
        deferred_officer = None
        deferred_status = None
        if table_name == "crime_reports" and "assigned_officer_id" in insert_cols:
            idx = insert_cols.index("assigned_officer_id")
            if insert_vals[idx] is not None:
                deferred_officer = insert_vals[idx]
                insert_vals[idx] = None
                if "status" in insert_cols:
                    sidx = insert_cols.index("status")
                    deferred_status = insert_vals[sidx]
                    insert_vals[sidx] = "Pending"

        sql = f"INSERT INTO {table_name} ({col_list}) VALUES ({placeholders});"
        t0 = time.perf_counter()
        cur = conn.execute(sql, tuple(insert_vals))
        new_id = cur.lastrowid

        if deferred_officer is not None:
            conn.execute(
                "UPDATE crime_reports SET assigned_officer_id = ?, status = ? WHERE report_id = ?;",
                (deferred_officer, deferred_status or "Assigned", new_id),
            )

        conn.commit()
        record_sql(f"CRUD Insert: {table_name}", sql, (time.perf_counter() - t0) * 1000.0, 1)
        pk_col = spec["pk"]
        created = timed_fetchone(conn, f"Reload {table_name}", f"SELECT * FROM {table_name} WHERE {pk_col} = ?;", (new_id,))
        return jsonify({"row": created, "message": f"Inserted row #{new_id} into {table_name}", "sql_stream": list(RECENT_SQL_STREAM)}), 201
    except ValueError as exc:
        conn.rollback()
        return jsonify({"error": str(exc)}), 400
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        return jsonify({"error": f"Constraint violation: {exc}"}), 409
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"SQLite error: {exc}"}), 400
    finally:
        conn.close()


@app.route("/api/admin/table/<table_name>/<int:pk_id>", methods=["PUT"])
def api_admin_update_row(table_name: str, pk_id: int):
    if table_name not in TABLE_REGISTRY:
        return jsonify({"error": f"Unknown table '{table_name}'"}), 404
    spec = TABLE_REGISTRY[table_name]
    pk_col = spec["pk"]
    payload = request.get_json(silent=True) or {}

    conn = get_db()
    try:
        existing = conn.execute(f"SELECT * FROM {table_name} WHERE {pk_col} = ?;", (pk_id,)).fetchone()
        if not existing:
            return jsonify({"error": f"Row {pk_id} not found in {table_name}"}), 404

        set_parts = []
        set_vals = []
        for c in spec["columns"]:
            if not c.get("editable", True):
                continue
            cname = c["name"]
            if cname not in payload:
                continue
            # Preserve existing password hash if password field left blank during edit
            if c["type"] == "password" and (payload[cname] is None or str(payload[cname]).strip() == ""):
                continue
            val = _coerce_column_value(c, payload[cname], is_update=True)
            set_parts.append(f"{cname} = ?")
            set_vals.append(val)

        if table_name == "crime_reports":
            set_parts.append("updated_at = CURRENT_TIMESTAMP")

        if not set_parts:
            return jsonify({"error": "No editable fields provided"}), 400

        set_vals.append(pk_id)
        sql = f"UPDATE {table_name} SET {', '.join(set_parts)} WHERE {pk_col} = ?;"
        t0 = time.perf_counter()
        conn.execute(sql, tuple(set_vals))
        conn.commit()
        record_sql(f"CRUD Update: {table_name}", sql, (time.perf_counter() - t0) * 1000.0, 1)
        updated = timed_fetchone(conn, f"Reload Updated {table_name}", f"SELECT * FROM {table_name} WHERE {pk_col} = ?;", (pk_id,))
        return jsonify({"row": updated, "message": f"Updated {table_name} #{pk_id}", "sql_stream": list(RECENT_SQL_STREAM)})
    except ValueError as exc:
        conn.rollback()
        return jsonify({"error": str(exc)}), 400
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        return jsonify({"error": f"Constraint violation: {exc}"}), 409
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"SQLite error: {exc}"}), 400
    finally:
        conn.close()


@app.route("/api/admin/table/<table_name>/<int:pk_id>", methods=["DELETE"])
def api_admin_delete_row(table_name: str, pk_id: int):
    if table_name not in TABLE_REGISTRY:
        return jsonify({"error": f"Unknown table '{table_name}'"}), 404
    spec = TABLE_REGISTRY[table_name]
    pk_col = spec["pk"]
    conn = get_db()
    try:
        existing = conn.execute(f"SELECT * FROM {table_name} WHERE {pk_col} = ?;", (pk_id,)).fetchone()
        if not existing:
            return jsonify({"error": f"Row {pk_id} not found in {table_name}"}), 404

        # Maintain officer active_case_count cleanly if an active assigned report is deleted
        if table_name == "crime_reports" and existing["assigned_officer_id"] is not None:
            if existing["status"] not in ("Resolved", "Closed"):
                conn.execute(
                    "UPDATE officers SET active_case_count = MAX(0, active_case_count - 1) WHERE officer_id = ?;",
                    (existing["assigned_officer_id"],),
                )

        sql = f"DELETE FROM {table_name} WHERE {pk_col} = ?;"
        t0 = time.perf_counter()
        conn.execute(sql, (pk_id,))
        conn.commit()
        record_sql(f"CRUD Delete: {table_name}", sql, (time.perf_counter() - t0) * 1000.0, 1)
        return jsonify({"deleted_id": pk_id, "message": f"Deleted {table_name} #{pk_id}", "sql_stream": list(RECENT_SQL_STREAM)})
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        return jsonify({"error": f"Cannot delete row #{pk_id} because child records reference it ({exc})"}), 409
    except sqlite3.Error as exc:
        conn.rollback()
        return jsonify({"error": f"SQLite error: {exc}"}), 400
    finally:
        conn.close()


if __name__ == "__main__":
    init_database()
    app.run(host="127.0.0.1", port=5000, debug=False)
