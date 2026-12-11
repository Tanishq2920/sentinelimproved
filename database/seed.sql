PRAGMA foreign_keys = ON;

-- ============================================================================
-- SentinelDB Seed Data:
-- 4 Police Stations, 17 Users (1 Admin, 6 Officers, 10 Citizens),
-- 6 Officers, 7 Crime Categories, 12 Crime Reports, Suspects/Witnesses,
-- Evidence, Chain of Custody Logs & Triggered Investigation Logs
-- ============================================================================

-- 1. Police Stations (4)
INSERT INTO police_stations (station_id, station_name, jurisdiction_area, latitude, longitude, contact_number, city) VALUES
(1, 'Central Metro Precinct',       'Downtown Core & Financial District',   28.6139, 77.2090, '+91-11-2301-4400', 'Metro City'),
(2, 'Cyber & Tech Crime Unit',      'Silicon Corridor & University Zone',   28.5450, 77.1926, '+91-11-2659-8800', 'Metro City'),
(3, 'Northgate Division Station',   'Northgate Suburbs & Central Transit',  28.6980, 77.2150, '+91-11-2765-3300', 'Metro City'),
(4, 'Harborview Maritime Precinct', 'Port Terminal & East Waterfront',      28.5820, 77.2890, '+91-11-2244-9100', 'Metro City');

-- 2. Crime Categories (7)
INSERT INTO crime_categories (category_id, category_name, ipc_bns_section, severity_level, sla_hours) VALUES
(1, 'Cybercrime',                   'IT Act Sec 66 / BNS 318', 'Critical', 24),
(2, 'Armed Robbery & Burglary',     'BNS Sec 309 / 331',       'High',     48),
(3, 'Assault & Battery',            'BNS Sec 115 / 118',       'High',     48),
(4, 'Financial Fraud',              'BNS Sec 318 / 316',       'Medium',   72),
(5, 'Vehicle Theft',                'BNS Sec 303(2)',          'Medium',   72),
(6, 'Vandalism & Property Damage',  'BNS Sec 324',             'Low',      96),
(7, 'Missing Persons',              'BNS Sec 137 / 140',       'Critical', 12);

-- 3. Users (1 Admin + 6 Officers + 10 Citizens = 17 Users)
-- Password hashes are upgraded to PBKDF2-SHA256 in init_db.py if placeholder
INSERT INTO users (user_id, full_name, email, phone, password_hash, role, is_verified, created_at) VALUES
(1,  'Commissioner Vikram Rathore', 'v.rathore@sentineldb.gov',     '+91-98100-00001', 'SEED_HASH_ADMIN',   'admin',   1, datetime('now', '-180 days')),
(2,  'Insp. Arjun Mehta',           'arjun.mehta@sentineldb.gov',   '+91-98100-10001', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-160 days')),
(3,  'Det. Ananya Sharma',          'ananya.sharma@sentineldb.gov', '+91-98100-10002', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-155 days')),
(4,  'Det. Claire Chen',            'claire.chen@sentineldb.gov',   '+91-98100-10003', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-150 days')),
(5,  'Sgt. Elena Rostova',          'elena.rostova@sentineldb.gov', '+91-98100-10004', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-140 days')),
(6,  'SI Kabir Deshmukh',           'kabir.deshmukh@sentineldb.gov','+91-98100-10005', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-130 days')),
(7,  'Insp. Rohan Verma',           'rohan.verma@sentineldb.gov',   '+91-98100-10006', 'SEED_HASH_OFFICER', 'officer', 1, datetime('now', '-120 days')),
(8,  'Aarav Patel',                 'aarav.patel@gmail.com',        '+91-98201-11001', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-90 days')),
(9,  'Priya Nair',                  'priya.nair@gmail.com',         '+91-98201-11002', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-85 days')),
(10, 'Siddharth Malhotra',          'siddharth.m@outlook.com',      '+91-98201-11003', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-80 days')),
(11, 'Meera Krishnan',              'meera.k@yahoo.com',            '+91-98201-11004', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-75 days')),
(12, 'Devansh Gupta',               'devansh.gupta@gmail.com',      '+91-98201-11005', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-70 days')),
(13, 'Nisha Kulkarni',              'nisha.kulkarni@gmail.com',     '+91-98201-11006', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-60 days')),
(14, 'Raghavendra Rao',             'raghav.rao@proton.me',         '+91-98201-11007', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-55 days')),
(15, 'Tanya Sengupta',              'tanya.sengupta@gmail.com',     '+91-98201-11008', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-45 days')),
(16, 'Karanveer Singh',             'karanveer.s@gmail.com',        '+91-98201-11009', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-40 days')),
(17, 'Zoya Merchant',               'zoya.merchant@icloud.com',     '+91-98201-11010', 'SEED_HASH_CITIZEN', 'citizen', 1, datetime('now', '-35 days'));

-- 4. Officers (6) - active_case_count starts at 0 and is maintained by triggers
INSERT INTO officers (officer_id, user_id, badge_number, rank, specialization, station_id, active_case_count) VALUES
(1, 2, 'BDG-1042', 'Inspector',     'Violent & Organized Crime',  1, 0),
(2, 3, 'BDG-2088', 'Detective',     'Network & Ransomware Ops',   2, 0),
(3, 4, 'BDG-3051', 'Detective',     'Digital Forensics & Crypto', 2, 0),
(4, 5, 'BDG-4019', 'Sergeant',      'Vehicle & Transit Theft',    3, 0),
(5, 6, 'BDG-5064', 'Sub-Inspector', 'Maritime & Field Patrol',    4, 0),
(6, 7, 'BDG-6012', 'Inspector',     'Economic & Banking Crimes',  1, 0);

-- 5. Crime Reports (12) inserted as Pending/unassigned first, then updated so triggers populate logs & active_case_count
INSERT INTO crime_reports (
    report_id, fir_number, reporter_id, category_id, station_id, assigned_officer_id,
    title, description, incident_date, location_address, latitude, longitude,
    is_anonymous, priority_score, status, created_at, updated_at
) VALUES
(1,  'FIR-2026-0101', 8,  1, 2, NULL,
 'Corporate Ransomware Intrusion on FinTech',
 'Encrypted production ledger servers at ApexPay FinTech via compromised VPN gateway; ransom demand of 4.2 BTC received.',
 datetime('now', '-29 days'), 'Tower B, Silicon Corridor Tech Park', 28.5458, 77.1931, 0, 98, 'Pending', datetime('now', '-29 days'), datetime('now', '-29 days')),

(2,  'FIR-2026-0102', 9,  2, 1, NULL,
 'Armed Jewelry Store Break-In at Meridian Plaza',
 'Three masked individuals shattered display vaults after disabling perimeter alarm sensors; gold ornaments worth 85L stolen.',
 datetime('now', '-27 days'), '14 Meridian Plaza, Downtown Core', 28.6145, 77.2082, 0, 92, 'Pending', datetime('now', '-27 days'), datetime('now', '-27 days')),

(3,  'FIR-2026-0103', 10, 4, 1, NULL,
 'Unauthorized Wire Transfer via Spoofed CFO Email',
 'Business email compromise redirected vendor settlement invoice of 18.4L to an offshore mule account.',
 datetime('now', '-25 days'), '92 Financial District Avenue', 28.6122, 77.2110, 0, 76, 'Pending', datetime('now', '-25 days'), datetime('now', '-25 days')),

(4,  'FIR-2026-0104', 11, 5, 3, NULL,
 'Midnight SUV Theft from Northgate Commuter Lot',
 'White Toyota Fortuner (DL-09-CX-4418) stolen between 00:30 and 02:15 using relay key amplification.',
 datetime('now', '-23 days'), 'Northgate Metro Parking Bay 4', 28.6984, 77.2155, 0, 68, 'Pending', datetime('now', '-23 days'), datetime('now', '-23 days')),

(5,  'FIR-2026-0105', 12, 3, 4, NULL,
 'Dockside Warehouse Altercation & Aggravated Assault',
 'Night-shift supervisor assaulted near Berth 7 cargo shed resulting in fractured clavicle; two suspects fled toward East Gate.',
 datetime('now', '-20 days'), 'Berth 7 Cargo Shed, Port Terminal', 28.5831, 77.2899, 0, 86, 'Pending', datetime('now', '-20 days'), datetime('now', '-20 days')),

(6,  'FIR-2026-0106', 13, 6, 3, NULL,
 'Municipal Substation Boundary Wall Vandalism',
 'Perimeter transformer housing and CCTV poles defaced and damaged overnight along Transit Corridor.',
 datetime('now', '-18 days'), 'Sector 9 Substation, Northgate', 28.6951, 77.2122, 1, 35, 'Pending', datetime('now', '-18 days'), datetime('now', '-18 days')),

(7,  'FIR-2026-0107', 14, 1, 2, NULL,
 'SIM-Swap Identity Hijack & Crypto Wallet Drain',
 'Mobile carrier SIM ported without authorization at 03:10; hardware 2FA bypassed and exchange holdings transferred.',
 datetime('now', '-15 days'), 'University Innovation Incubator, Block C', 28.5462, 77.1912, 0, 95, 'Pending', datetime('now', '-15 days'), datetime('now', '-15 days')),

(8,  'FIR-2026-0108', 15, 2, 1, NULL,
 'Late-Night Commercial Warehouse Burglary',
 'High-value server blades stolen from bonded electronics depot after cutting rear shutter padlock.',
 datetime('now', '-14 days'), 'Plot 21, Central Industrial Enclave', 28.6161, 77.2054, 0, 81, 'Pending', datetime('now', '-14 days'), datetime('now', '-14 days')),

(9,  'FIR-2026-0109', 16, 7, 4, NULL,
 'Missing Ferry Commuter Last Seen at East Waterfront',
 'Commuter aged 24 failed to disembark at Pier 3; personal backpack recovered near boarding ramp.',
 datetime('now', '-11 days'), 'Pier 3 Ferry Terminal, East Waterfront', 28.5810, 77.2914, 0, 99, 'Pending', datetime('now', '-11 days'), datetime('now', '-11 days')),

(10, 'FIR-2026-0110', 17, 4, 2, NULL,
 'Deepfake Voice Impersonation Wire Fraud',
 'Synthetic voice clone mimicking managing partner authorized emergency liquidity transfer of 12.5L.',
 datetime('now', '-8 days'), 'Cyber Hub Suites, Phase II', 28.5441, 77.1945, 0, 84, 'Pending', datetime('now', '-8 days'), datetime('now', '-8 days')),

(11, 'FIR-2026-0111', 8,  5, 3, NULL,
 'Electric Scooter Fleet Theft from Transit Hub',
 'Four commercial delivery e-scooters stripped of GPS trackers and loaded onto flatbed van.',
 datetime('now', '-5 days'), 'Northgate Transit Hub, Gate 2', 28.6992, 77.2169, 0, 62, 'Pending', datetime('now', '-5 days'), datetime('now', '-5 days')),

(12, 'FIR-2026-0112', 9,  6, 1, NULL,
 'Heritage Fountain Plaza Glass Canopy Damage',
 'Tempered skylight panels shattered by projectile debris during late-evening gathering.',
 datetime('now', '-2 days'), 'Heritage Fountain Plaza, Downtown Core', 28.6150, 77.2098, 0, 40, 'Pending', datetime('now', '-2 days'), datetime('now', '-2 days'));

-- Trigger status & officer assignment workflows (fires trg_audit_case_updates, trg_increment_officer_load, trg_decrement_officer_load)
UPDATE crime_reports SET assigned_officer_id = 2, status = 'Under Investigation', updated_at = datetime('now', '-28 days') WHERE report_id = 1;
UPDATE crime_reports SET assigned_officer_id = 1, status = 'Under Investigation', updated_at = datetime('now', '-26 days') WHERE report_id = 2;
UPDATE crime_reports SET assigned_officer_id = 6, status = 'Under Investigation', updated_at = datetime('now', '-24 days') WHERE report_id = 3;
UPDATE crime_reports SET assigned_officer_id = 6, status = 'Resolved',            updated_at = datetime('now', '-10 days') WHERE report_id = 3;
UPDATE crime_reports SET assigned_officer_id = 4, status = 'Assigned',            updated_at = datetime('now', '-22 days') WHERE report_id = 4;
UPDATE crime_reports SET assigned_officer_id = 5, status = 'Charge Sheet Filed',  updated_at = datetime('now', '-12 days') WHERE report_id = 5;
UPDATE crime_reports SET assigned_officer_id = 4, status = 'Under Investigation', updated_at = datetime('now', '-17 days') WHERE report_id = 6;
UPDATE crime_reports SET assigned_officer_id = 4, status = 'Resolved',            updated_at = datetime('now', '-6 days')  WHERE report_id = 6;
UPDATE crime_reports SET assigned_officer_id = 3, status = 'Under Investigation', updated_at = datetime('now', '-14 days') WHERE report_id = 7;
UPDATE crime_reports SET assigned_officer_id = 1, status = 'Under Investigation', updated_at = datetime('now', '-13 days') WHERE report_id = 8;
UPDATE crime_reports SET assigned_officer_id = 1, status = 'Closed',              updated_at = datetime('now', '-4 days')  WHERE report_id = 8;
UPDATE crime_reports SET assigned_officer_id = 5, status = 'Under Investigation', updated_at = datetime('now', '-10 days') WHERE report_id = 9;
UPDATE crime_reports SET assigned_officer_id = 2, status = 'Resolved',            updated_at = datetime('now', '-3 days')  WHERE report_id = 10;
-- Report 11 and 12 stay Pending (unassigned) for live assignment demos!

-- 6. Suspects and Witnesses (10 rows)
INSERT INTO suspects_and_witnesses (person_id, report_id, person_type, full_name, age, gender, identifying_marks, statement_or_notes, custody_status, added_at) VALUES
(1,  1, 'Suspect', 'Unknown Threat Actor ("Krypt0Vex")', NULL, 'Unknown', 'Tor exit node fingerprint & SSH key reuse', 'Suspected eastern European ransomware affiliate linked to VPN brute-force.', 'At Large', datetime('now', '-27 days')),
(2,  1, 'Witness', 'Rishabh Kapoor', 34, 'Male', 'None', 'Lead DevOps Engineer; spotted anomalous SMB lateral movement at 02:14 UTC.', 'N/A', datetime('now', '-28 days')),
(3,  2, 'Suspect', 'Vikrant "Vicky" Solanki', 29, 'Male', 'Crescent scar above left eyebrow, 5ft 10in', 'Identified from Meridian Plaza exterior ANPR & pawnshop tipoff.', 'Detained', datetime('now', '-21 days')),
(4,  2, 'Witness', 'Harish Bansal', 52, 'Male', 'None', 'Night security guard; confirmed 3 suspects arrived in dark sedan without plates.', 'N/A', datetime('now', '-26 days')),
(5,  4, 'Suspect', 'Unidentified Relay Crew (2 Males)', NULL, 'Male', 'Hooded windbreakers, handheld RF booster', 'Captured on Bay 4 thermal camera.', 'At Large', datetime('now', '-21 days')),
(6,  5, 'Suspect', 'Mahesh Yadav', 38, 'Male', 'Anchor tattoo on right forearm', 'Former dock contractor; detained at East Gate checkpoint.', 'Detained', datetime('now', '-18 days')),
(7,  5, 'Victim',  'Suresh Nair', 46, 'Male', 'Bandaged left shoulder', 'Warehouse shift supervisor treated at Port General Hospital.', 'N/A', datetime('now', '-19 days')),
(8,  7, 'Witness', 'Neha Kulkarni', 28, 'Female', 'None', 'Colleague who noticed victim messaging app session termination.', 'N/A', datetime('now', '-13 days')),
(9,  9, 'Victim',  'Arjunveer Gill', 24, 'Male', 'Silver wristwatch, navy windbreaker', 'Last scanned boarding pass at Pier 3 turnstile at 19:42.', 'N/A', datetime('now', '-11 days')),
(10, 9, 'Witness', 'Capt. Dinesh Rao', 49, 'Male', 'None', 'Ferry master; noted heavy fog near East Waterfront channel.', 'N/A', datetime('now', '-10 days'));
