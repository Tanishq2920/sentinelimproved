# SentinelDB — Forensic Crime Reporting & Management System

A full-stack **Crime Reporting and Management System** built on a strict **9-table 3NF normalized SQLite database** (`sqlite3` with raw parameterized queries—no ORMs), a **Python Flask** REST backend, and a **7-page editorial web application** featuring SHA-256 evidence integrity verification, automated SQL triggers, SLA breach monitoring, and a live 9-table editable CRUD grid.

---

## Key Features

- **7-Page Multi-View Architecture:**
  1. **Login & Role Switcher (`/login`):** Email/password authentication, Citizen registration, and 1-click Demo Role Switcher (**Admin**, **Police Officer**, **Citizen**).
  2. **Overview & Analytics Dashboard (`/dashboard`):** Live KPI summary tiles, SLA Breach Alert Banner, Chart.js visualizations, Station Performance Matrix, Officer Active Load cards, and SLA Breach Monitor.
  3. **Crime Reports / FIR Directory (`/reports`):** Searchable, filterable FIR table (`vw_full_fir_summary`), interactive Case Dossier modal, image lightbox with SHA-256 verification, and **Printable Official FIR Receipt & Dossier** (`/reports/<id>/print`).
  4. **File New FIR (`/file-fir`):** Citizen & Officer intake form (`FIR-2026-XXXX`) with drag-and-drop image/PDF upload (`static/uploads/evidence/`).
  5. **Investigation & Evidence Workbench (`/workbench`):** Officer & Admin console to update case statuses, assign officers, add investigation remarks, register Suspects & Witnesses, upload forensic evidence, and record Chain of Custody handoffs.
  6. **Editable SQL Database Manager (`/db-manager`):** Full CRUD grid (`Add Row`, `Edit`, `Delete`) across all **9 tables** with Foreign Key dropdown helpers and `CHECK` constraint selectors.
  7. **Live SQL Console & ER Schema (`/sql-console`):** 9-table ER schema cards, Triggers/Views overview, Real-Time Backend SQL Stream, and read-only `SELECT` query runner (`crms.db?mode=ro` + `PRAGMA query_only = ON`).

---

## 9-Table Normalized 3NF SQL Schema (`database/schema.sql`)

### Tables
1. `users`: `user_id` (PK), `full_name`, `email` (UNIQUE), `phone`, `password_hash`, `role` (`citizen`, `officer`, `admin`), `is_verified`, `created_at`
2. `police_stations`: `station_id` (PK), `station_name`, `jurisdiction_area`, `latitude`, `longitude`, `contact_number`, `city`
3. `officers`: `officer_id` (PK), `user_id` (FK → `users`), `badge_number` (UNIQUE), `rank`, `specialization`, `station_id` (FK → `police_stations`), `active_case_count`
4. `crime_categories`: `category_id` (PK), `category_name`, `ipc_bns_section`, `severity_level` (`Low`, `Medium`, `High`, `Critical`), `sla_hours`
5. `crime_reports`: `report_id` (PK), `fir_number` (UNIQUE), `reporter_id` (FK → `users`), `category_id` (FK → `crime_categories`), `station_id` (FK → `police_stations`), `assigned_officer_id` (FK → `officers`, nullable), `title`, `description`, `incident_date`, `location_address`, `latitude`, `longitude`, `is_anonymous`, `priority_score`, `status` (`Pending`, `Assigned`, `Under Investigation`, `Charge Sheet Filed`, `Resolved`, `Closed`), `created_at`, `updated_at`
6. `suspects_and_witnesses`: `person_id` (PK), `report_id` (FK → `crime_reports` `ON DELETE CASCADE`), `person_type` (`Suspect`, `Witness`, `Victim`), `full_name`, `age`, `gender`, `identifying_marks`, `statement_or_notes`, `custody_status` (`At Large`, `Detained`, `Cleared`, `N/A`), `added_at`
7. `evidence`: `evidence_id` (PK), `report_id` (FK → `crime_reports` `ON DELETE CASCADE`), `uploaded_by_user_id` (FK → `users`), `evidence_type` (`Crime Scene Photo`, `CCTV Footage`, `Document`, `Forensic Report`, `Witness Statement`), `title`, `description`, `file_path`, `original_filename`, `file_size_kb`, `mime_type`, `sha256_hash`, `collected_at`
8. `chain_of_custody_logs`: `custody_id` (PK), `evidence_id` (FK → `evidence` `ON DELETE CASCADE`), `handled_by_officer_id` (FK → `officers`), `action` (`Collected`, `Uploaded`, `Verified`, `Transferred to Lab`), `remarks`, `logged_at`
9. `investigation_logs`: `log_id` (PK), `report_id` (FK → `crime_reports` `ON DELETE CASCADE`), `officer_id` (FK → `officers`), `previous_status`, `new_status`, `action_taken`, `remarks`, `updated_at`

### Indexes
- `idx_crime_reports_status` on `crime_reports(status)`
- `idx_crime_reports_fir_number` on `crime_reports(fir_number)`
- `idx_crime_reports_station_id` on `crime_reports(station_id)`

### Automated SQL Triggers
- `trg_audit_case_updates`: Logs status transitions and officer reassignments into `investigation_logs`.
- `trg_increment_officer_load`: Increments `officers.active_case_count` upon case assignment or reopening.
- `trg_decrement_officer_load`: Decrements `officers.active_case_count` upon resolution, closure, or reassignment.
- `trg_evidence_custody_init`: Automatically inserts an `'Uploaded'` row into `chain_of_custody_logs` whenever new evidence is added.

### Analytical SQL Views
- `vw_full_fir_summary` (aliased as `vw_active_case_dashboard`): Joins `crime_reports`, `users`, `crime_categories`, `police_stations`, and `officers` with `evidence` and `suspects_and_witnesses` counts.
- `vw_station_performance_analytics` (aliased as `vw_station_crime_stats`): Aggregates station case totals, critical counts, resolution rate %, and average officer workload.
- `vw_overdue_sla_cases`: Flags unresolved cases exceeding category `sla_hours` using SQLite `julianday('now') - julianday(created_at)`.

---

## Setup & Running Locally

1. **Create and activate a virtual environment (recommended):**
   ```bash
   python -m venv venv
   # Windows:
   venv\Scripts\activate
   # macOS / Linux:
   source venv/bin/activate
   ```

2. **Install dependencies:**
   ```bash
   pip install -r requirements.txt
   ```

3. **Start the application:**
   ```bash
   python app.py
   ```
   On first run, `app.py` automatically creates and seeds `database/crms.db` from `database/schema.sql` and `database/seed.sql`, and generates 3 sample forensic PNG evidence files in `static/uploads/evidence/`.

4. **Open in browser:**
   Navigate to `http://127.0.0.1:5000`

---

## Demo Login Credentials

You can use the **1-Click Persona Switcher** on `/login` or sign in with email and password:

| Role | Name | Email | Password |
| :--- | :--- | :--- | :--- |
| **Admin** | Commissioner Vikram Rathore | `v.rathore@sentineldb.gov` | `Admin@123` |
| **Officer** | Insp. Arjun Mehta (`BDG-1042`) | `arjun.mehta@sentineldb.gov` | `Officer@123` |
| **Officer** | Det. Ananya Sharma (`BDG-2088`) | `ananya.sharma@sentineldb.gov` | `Officer@123` |
| **Officer** | Det. Claire Chen (`BDG-3051`) | `claire.chen@sentineldb.gov` | `Officer@123` |
| **Officer** | Sgt. Elena Rostova (`BDG-4019`) | `elena.rostova@sentineldb.gov` | `Officer@123` |
| **Officer** | SI Kabir Deshmukh (`BDG-5064`) | `kabir.deshmukh@sentineldb.gov` | `Officer@123` |
| **Officer** | Insp. Rohan Verma (`BDG-6012`) | `rohan.verma@sentineldb.gov` | `Officer@123` |
| **Citizen** | Aarav Patel | `aarav.patel@gmail.com` | `Citizen@123` |
| **Citizen** | Priya Nair | `priya.nair@gmail.com` | `Citizen@123` |
