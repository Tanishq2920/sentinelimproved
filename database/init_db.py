import hashlib
import os
import sqlite3
from pathlib import Path
from PIL import Image, ImageDraw
from werkzeug.security import generate_password_hash

BASE_DIR = Path(__file__).resolve().parent.parent
DB_PATH = BASE_DIR / "database" / "crms.db"
SCHEMA_PATH = BASE_DIR / "database" / "schema.sql"
SEED_PATH = BASE_DIR / "database" / "seed.sql"
EVIDENCE_UPLOAD_DIR = BASE_DIR / "static" / "uploads" / "evidence"


def _create_forensic_png(filepath: Path, badge_text: str, title_text: str, lines: list[str], accent_rgb: tuple[int, int, int]) -> None:
    """Generate a high-clarity forensic sample PNG image for evidence previews."""
    width, height = 960, 560
    img = Image.new("RGB", (width, height), (250, 249, 253))
    draw = ImageDraw.Draw(img)

    # Top forensic header bar
    draw.rectangle([0, 0, width, 74], fill=(0, 32, 70))
    draw.rectangle([0, 74, width, 80], fill=accent_rgb)
    draw.text((28, 22), f"SENTINELDB FORENSIC EVIDENCE CAPTURE  |  {badge_text}", fill=(255, 255, 255))

    # Main viewport frame
    draw.rectangle([28, 102, width - 28, height - 64], fill=(244, 243, 247), outline=(196, 198, 207), width=2)

    # Simulated camera / telemetry grid
    for gx in range(60, width - 40, 80):
        draw.line([(gx, 114), (gx, height - 76)], fill=(226, 228, 236), width=1)
    for gy in range(130, height - 70, 60):
        draw.line([(40, gy), (width - 40, gy)], fill=(226, 228, 236), width=1)

    # Evidence target reticle / bounding marker
    draw.rectangle([90, 165, 420, 395], outline=accent_rgb, width=3)
    draw.rectangle([90, 140, 290, 166], fill=accent_rgb)
    draw.text((98, 147), "ROI MARKER #01 - VERIFIED", fill=(255, 255, 255))

    # Metadata box on right
    draw.rectangle([455, 145, width - 55, height - 95], fill=(255, 255, 255), outline=(196, 198, 207), width=2)
    draw.text((475, 165), title_text, fill=(0, 32, 70))
    y = 205
    for line in lines:
        draw.text((475, y), line, fill=(68, 71, 78))
        y += 30

    # Footer hash stamp note
    draw.rectangle([0, height - 42, width, height], fill=(239, 237, 241))
    draw.text((28, height - 28), "CHAIN OF CUSTODY: SHA-256 SEALED AT INGESTION · CRMS 3NF ARCHIVE", fill=(86, 95, 112))

    filepath.parent.mkdir(parents=True, exist_ok=True)
    img.save(filepath, format="PNG")


def _file_sha256_and_kb(filepath: Path) -> tuple[str, float]:
    h = hashlib.sha256()
    with open(filepath, "rb") as f:
        for chunk in iter(lambda: f.read(8192), b""):
            h.update(chunk)
    size_kb = round(filepath.stat().st_size / 1024.0, 2)
    return h.hexdigest(), size_kb


def init_database(force: bool = False) -> Path:
    """Create and seed the SQLite database if missing (or when force=True)."""
    EVIDENCE_UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

    if DB_PATH.exists() and not force:
        return DB_PATH

    if DB_PATH.exists() and force:
        DB_PATH.unlink()

    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON;")

    try:
        schema_sql = SCHEMA_PATH.read_text(encoding="utf-8")
        conn.executescript(schema_sql)

        seed_sql = SEED_PATH.read_text(encoding="utf-8")
        conn.executescript(seed_sql)

        # Replace placeholder password hashes with real PBKDF2-SHA256 hashes
        admin_hash = generate_password_hash("Admin@123")
        officer_hash = generate_password_hash("Officer@123")
        citizen_hash = generate_password_hash("Citizen@123")

        conn.execute("UPDATE users SET password_hash = ? WHERE password_hash = 'SEED_HASH_ADMIN'", (admin_hash,))
        conn.execute("UPDATE users SET password_hash = ? WHERE password_hash = 'SEED_HASH_OFFICER'", (officer_hash,))
        conn.execute("UPDATE users SET password_hash = ? WHERE password_hash = 'SEED_HASH_CITIZEN'", (citizen_hash,))

        # Auto-generate 3 sample PNG evidence images & seed evidence rows (trigger fires chain_of_custody_logs)
        samples = [
            {
                "filename": "sample_ransomware_telemetry.png",
                "badge": "FIR-2026-0101 · CYBER UNIT",
                "title": "Firewall & VPN Intrusion Capture",
                "lines": [
                    "Report: FIR-2026-0101 (ApexPay FinTech)",
                    "Vector: Compromised SSL-VPN Gateway",
                    "Source IP: 185.220.101.47 (Tor Exit)",
                    "Artifact: Memory Dump & SMB Lateral Log",
                    "Uploaded By: Det. Ananya Sharma [BDG-2088]",
                ],
                "accent": (186, 26, 26),
                "report_id": 1,
                "uploaded_by_user_id": 3,
                "evidence_type": "Forensic Report",
                "ev_title": "VPN Gateway Intrusion Telemetry Snapshot",
                "ev_desc": "Captured firewall packet trace and lateral SMB authentication spike on production node.",
            },
            {
                "filename": "sample_cctv_meridian_plaza.png",
                "badge": "FIR-2026-0102 · CENTRAL METRO",
                "title": "Meridian Plaza Exterior CCTV Frame #441",
                "lines": [
                    "Report: FIR-2026-0102 (Meridian Plaza)",
                    "Camera: CAM-04 North Entrance Vault",
                    "Timestamp: 01:47:19 IST",
                    "Subject: Masked Suspects (Count: 3)",
                    "Uploaded By: Insp. Arjun Mehta [BDG-1042]",
                ],
                "accent": (15, 118, 110),
                "report_id": 2,
                "uploaded_by_user_id": 2,
                "evidence_type": "Crime Scene Photo",
                "ev_title": "Meridian Plaza Vault Entrance CCTV Still",
                "ev_desc": "High-contrast frame showing suspect entry vector and shattered display glass.",
            },
            {
                "filename": "sample_anpr_northgate_suv.png",
                "badge": "FIR-2026-0104 · NORTHGATE DIV",
                "title": "ANPR Gate Camera Plate Capture",
                "lines": [
                    "Report: FIR-2026-0104 (SUV Theft)",
                    "Gate: Northgate Metro Bay 4 Exit",
                    "Vehicle: White Toyota Fortuner",
                    "Plate OCR: DL-09-CX-4418 (98.4% Conf.)",
                    "Uploaded By: Sgt. Elena Rostova [BDG-4019]",
                ],
                "accent": (153, 111, 58),
                "report_id": 4,
                "uploaded_by_user_id": 5,
                "evidence_type": "CCTV Footage",
                "ev_title": "ANPR Exit Gate Vehicle Capture",
                "ev_desc": "Automated number plate recognition frame captured 4 minutes after relay theft.",
            },
        ]

        for s in samples:
            out_path = EVIDENCE_UPLOAD_DIR / s["filename"]
            _create_forensic_png(out_path, s["badge"], s["title"], s["lines"], s["accent"])
            sha, size_kb = _file_sha256_and_kb(out_path)
            rel_path = f"uploads/evidence/{s['filename']}"
            conn.execute(
                """
                INSERT INTO evidence (
                    report_id, uploaded_by_user_id, evidence_type, title, description,
                    file_path, original_filename, file_size_kb, mime_type, sha256_hash, collected_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '-5 days'))
                """,
                (
                    s["report_id"],
                    s["uploaded_by_user_id"],
                    s["evidence_type"],
                    s["ev_title"],
                    s["ev_desc"],
                    rel_path,
                    s["filename"],
                    size_kb,
                    "image/png",
                    sha,
                ),
            )

        # Add follow-up custody verification logs for seeded evidence
        conn.execute(
            """
            INSERT INTO chain_of_custody_logs (evidence_id, handled_by_officer_id, action, remarks, logged_at)
            VALUES (1, 2, 'Verified', 'SHA-256 forensic checksum verified by Cyber Lab', datetime('now', '-4 days'))
            """
        )
        conn.execute(
            """
            INSERT INTO chain_of_custody_logs (evidence_id, handled_by_officer_id, action, remarks, logged_at)
            VALUES (2, 1, 'Transferred to Lab', 'Sent to Central Ballistics & Video Enhancement Wing', datetime('now', '-3 days'))
            """
        )

        conn.commit()
    finally:
        conn.close()

    return DB_PATH


if __name__ == "__main__":
    db = init_database(force=True)
    print(f"Initialized database at {db}")
