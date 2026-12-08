// Database connection, table creation, upgrades from V1 and default data.
const mysql = require('mysql2/promise');

let pool;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    first_name VARCHAR(60) NOT NULL,
    last_name VARCHAR(60) NOT NULL,
    email VARCHAR(120) NOT NULL UNIQUE,
    username VARCHAR(40) NOT NULL UNIQUE,
    phone VARCHAR(30) NULL,
    password_hash VARCHAR(100) NOT NULL,
    role ENUM('player','staff') NOT NULL DEFAULT 'player',
    status ENUM('active','inactive','deleted') NOT NULL DEFAULT 'active',
    avatar VARCHAR(120) NULL,
    deactivated_at DATETIME NULL,
    deactivation_kind VARCHAR(10) NULL,
    reactivate_after DATETIME NULL,
    deleted_at DATETIME NULL,
    created_at DATETIME NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS courts (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(30) NOT NULL,
    offpeak_rate DECIMAL(10,2) NOT NULL DEFAULT 300,
    peak_rate DECIMAL(10,2) NOT NULL DEFAULT 400,
    status ENUM('active','retired','deleted') NOT NULL DEFAULT 'active',
    capacity TINYINT NOT NULL DEFAULT 4,
    notes VARCHAR(200) NULL,
    retired_at DATETIME NULL,
    deleted_at DATETIME NULL
  )`,
  `CREATE TABLE IF NOT EXISTS reservations (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    customer_name VARCHAR(120) NOT NULL,
    court_id INT NOT NULL,
    start_at DATETIME NOT NULL,
    end_at DATETIME NOT NULL,
    duration_hours TINYINT NOT NULL,
    players TINYINT NOT NULL DEFAULT 4,
    total_amount DECIMAL(10,2) NOT NULL,
    status ENUM('awaiting_payment','payment_submitted','confirmed','checked_in','completed','cancelled','no_show','expired')
      NOT NULL DEFAULT 'confirmed',
    payment_status ENUM('pending','partial','paid') NOT NULL DEFAULT 'pending',
    plan ENUM('down','full') NULL,
    source ENUM('online','onsite') NOT NULL DEFAULT 'onsite',
    hold_until DATETIME NULL,
    paid_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    refunded_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    parent_id INT NULL,
    created_by INT NULL,
    created_at DATETIME NOT NULL,
    cancelled_at DATETIME NULL,
    cancel_note VARCHAR(200) NULL,
    cancel_cause VARCHAR(20) NULL,
    reminder_sent TINYINT NOT NULL DEFAULT 0,
    INDEX idx_res_court (court_id, start_at),
    INDEX idx_res_user (user_id),
    INDEX idx_res_start (start_at)
  )`,
  `CREATE TABLE IF NOT EXISTS maintenance_blocks (
    id INT AUTO_INCREMENT PRIMARY KEY,
    court_id INT NOT NULL,
    start_at DATETIME NOT NULL,
    end_at DATETIME NOT NULL,
    reason VARCHAR(200) NOT NULL,
    created_by INT NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_mb_court (court_id, start_at)
  )`,
  `CREATE TABLE IF NOT EXISTS queue_entries (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NULL,
    group_name VARCHAR(80) NOT NULL,
    group_size TINYINT NOT NULL,
    status ENUM('waiting','called','checked_in','playing','completed','skipped','removed','left') NOT NULL DEFAULT 'waiting',
    court_id INT NULL,
    joined_at DATETIME NOT NULL,
    called_at DATETIME NULL,
    call_deadline DATETIME NULL,
    created_by INT NULL,
    notified_pos TINYINT NULL,
    amount_due DECIMAL(10,2) NOT NULL DEFAULT 0,
    paid_amount DECIMAL(10,2) NOT NULL DEFAULT 0,
    INDEX idx_q_status (status, joined_at)
  )`,
  `CREATE TABLE IF NOT EXISTS court_sessions (
    id INT AUTO_INCREMENT PRIMARY KEY,
    court_id INT NOT NULL,
    source ENUM('queue','reservation') NOT NULL,
    queue_entry_id INT NULL,
    reservation_id INT NULL,
    label VARCHAR(120) NOT NULL,
    players TINYINT NOT NULL,
    start_at DATETIME NOT NULL,
    expected_end_at DATETIME NOT NULL,
    ended_at DATETIME NULL,
    status ENUM('playing','finished') NOT NULL DEFAULT 'playing',
    INDEX idx_cs_court (court_id, status)
  )`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    type VARCHAR(30) NOT NULL,
    title VARCHAR(120) NOT NULL,
    body VARCHAR(300) NOT NULL,
    ref VARCHAR(40) NULL,
    is_read TINYINT NOT NULL DEFAULT 0,
    created_at DATETIME NOT NULL,
    INDEX idx_n_user (user_id, is_read, id)
  )`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id INT AUTO_INCREMENT PRIMARY KEY,
    actor_id INT NULL,
    actor_name VARCHAR(100) NOT NULL,
    actor_role VARCHAR(10) NOT NULL,
    action VARCHAR(60) NOT NULL,
    item VARCHAR(40) NULL,
    details VARCHAR(300) NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_log_time (created_at)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    k VARCHAR(40) PRIMARY KEY,
    v TEXT NOT NULL
  )`,
  // Payment methods the facility accepts (GCash, Maya, bank...). Players see the enabled ones.
  `CREATE TABLE IF NOT EXISTS payment_methods (
    id INT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(60) NOT NULL,
    details VARCHAR(300) NOT NULL DEFAULT '',
    qr_file VARCHAR(120) NULL,
    enabled TINYINT NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL
  )`,
  // Where a player wants refunds sent.
  `CREATE TABLE IF NOT EXISTS user_payment_methods (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    name VARCHAR(60) NOT NULL,
    details VARCHAR(300) NOT NULL DEFAULT '',
    qr_file VARCHAR(120) NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_upm_user (user_id)
  )`,
  // Every amount of money received for a booking or a walk-in session.
  `CREATE TABLE IF NOT EXISTS payments (
    id INT AUTO_INCREMENT PRIMARY KEY,
    reservation_id INT NULL,
    queue_entry_id INT NULL,
    user_id INT NULL,
    kind ENUM('down','full','balance','walkin') NOT NULL,
    amount DECIMAL(10,2) NOT NULL,
    channel ENUM('online','cash') NOT NULL DEFAULT 'online',
    method_name VARCHAR(60) NULL,
    status ENUM('submitted','confirmed','rejected') NOT NULL DEFAULT 'submitted',
    proof_file VARCHAR(120) NULL,
    note VARCHAR(200) NULL,
    reject_reason VARCHAR(200) NULL,
    confirmed_by INT NULL,
    confirmed_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_pay_res (reservation_id),
    INDEX idx_pay_q (queue_entry_id),
    INDEX idx_pay_status (status)
  )`,
  `CREATE TABLE IF NOT EXISTS refunds (
    id INT AUTO_INCREMENT PRIMARY KEY,
    reservation_id INT NOT NULL,
    user_id INT NULL,
    amount DECIMAL(10,2) NOT NULL,
    cause VARCHAR(20) NOT NULL,
    reason VARCHAR(200) NULL,
    status ENUM('pending','sent') NOT NULL DEFAULT 'pending',
    method_name VARCHAR(60) NULL,
    method_details VARCHAR(300) NULL,
    proof_file VARCHAR(120) NULL,
    sent_by INT NULL,
    sent_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_ref_res (reservation_id),
    INDEX idx_ref_status (status)
  )`,
  // "Transaction problems": a player reports a payment trouble, staff review it.
  `CREATE TABLE IF NOT EXISTS payment_issues (
    id INT AUTO_INCREMENT PRIMARY KEY,
    user_id INT NOT NULL,
    reservation_id INT NULL,
    message VARCHAR(500) NOT NULL,
    proof_file VARCHAR(120) NULL,
    status ENUM('under_review','resolved','dismissed') NOT NULL DEFAULT 'under_review',
    admin_note VARCHAR(300) NULL,
    resolved_by INT NULL,
    resolved_at DATETIME NULL,
    created_at DATETIME NOT NULL,
    INDEX idx_issue_status (status)
  )`,
];

// Columns that older (V1) databases do not have yet: [table, column, definition]
const COLUMN_ADDS = [
  ['users', 'avatar', 'VARCHAR(120) NULL'],
  ['users', 'deactivated_at', 'DATETIME NULL'],
  ['users', 'deactivation_kind', 'VARCHAR(10) NULL'],
  ['users', 'reactivate_after', 'DATETIME NULL'],
  ['users', 'deleted_at', 'DATETIME NULL'],
  ['courts', 'status', "ENUM('active','retired','deleted') NOT NULL DEFAULT 'active'"],
  ['courts', 'capacity', 'TINYINT NOT NULL DEFAULT 4'],
  ['courts', 'notes', 'VARCHAR(200) NULL'],
  ['courts', 'retired_at', 'DATETIME NULL'],
  ['courts', 'deleted_at', 'DATETIME NULL'],
  ['reservations', 'plan', "ENUM('down','full') NULL"],
  ['reservations', 'source', "ENUM('online','onsite') NOT NULL DEFAULT 'onsite'"],
  ['reservations', 'hold_until', 'DATETIME NULL'],
  ['reservations', 'paid_amount', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
  ['reservations', 'refunded_amount', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
  ['reservations', 'parent_id', 'INT NULL'],
  ['reservations', 'cancel_cause', 'VARCHAR(20) NULL'],
  ['queue_entries', 'amount_due', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
  ['queue_entries', 'paid_amount', 'DECIMAL(10,2) NOT NULL DEFAULT 0'],
];

// Enum columns that gained new values: [table, column, definition, a value that must be present]
const ENUM_FIXES = [
  ['users', 'status', "ENUM('active','inactive','deleted') NOT NULL DEFAULT 'active'", 'deleted'],
  ['reservations', 'status',
    "ENUM('awaiting_payment','payment_submitted','confirmed','checked_in','completed','cancelled','no_show','expired') NOT NULL DEFAULT 'confirmed'",
    'awaiting_payment'],
  ['reservations', 'payment_status', "ENUM('pending','partial','paid') NOT NULL DEFAULT 'pending'", 'partial'],
];

const DEFAULT_HOURS = {};
for (let d = 0; d < 7; d++) DEFAULT_HOURS[d] = { open: '09:00', close: '21:00', closed: false };

const DEFAULT_SETTINGS = {
  facility: { name: 'DinkSpot', address: '', phone: '', email: '' },
  hours: DEFAULT_HOURS,
  rules: {
    maxBookingHours: 1,        // longest booking a player can make (1 or 2 hours)
    minLeadMinutes: 30,
    horizonDays: 14,
    maxFuture: 3,
    bufferMinutes: 5,
    queueTimeoutMinutes: 2,
    maxSessionMinutes: 60,
    holdMinutes: 30,           // how long a slot is held while the player pays
    downPaymentPercent: 50,    // share of the total paid online as a down payment
    refundPercent: 50,         // share of a full payment that is refunded
    refundCutoffHours: 3,      // no refund inside this many hours before the start
  },
  peak: { start: 17, end: 21 },
};

const SCHEMA_VERSION = 2;

async function hasColumn(table, column) {
  const [rows] = await pool.query(
    'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, column]);
  return rows.length > 0;
}

// Brings a V1 database up to date. Safe to run on every start.
async function upgrade() {
  for (const [table, col, ddl] of COLUMN_ADDS) {
    if (!(await hasColumn(table, col))) await pool.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${ddl}`);
  }
  for (const [table, col, ddl, must] of ENUM_FIXES) {
    const [[row]] = await pool.query(
      'SELECT COLUMN_TYPE AS t FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, col]);
    if (row && !String(row.t).includes(`'${must}'`)) await pool.query(`ALTER TABLE \`${table}\` MODIFY \`${col}\` ${ddl}`);
  }
  await pool.query('ALTER TABLE notifications MODIFY ref VARCHAR(40) NULL');

  const getSetting = async (k) => (await pool.query('SELECT v FROM settings WHERE k = ?', [k]))[0][0] || null;
  const ver = await getSetting('schema_version');
  if (ver && Number(ver.v) >= SCHEMA_VERSION) return;

  // One-time changes for databases made by an earlier build
  await pool.query("UPDATE reservations SET paid_amount = total_amount WHERE payment_status = 'paid' AND paid_amount = 0");
  await pool.query('UPDATE reservations SET source = \'online\' WHERE user_id IS NOT NULL AND created_by = user_id');
  await pool.query("UPDATE reservations SET cancel_cause = 'player' WHERE status = 'cancelled' AND cancel_cause IS NULL");
  // Notifications now point at the thing they are about ("booking:12") and queue ones are gone.
  await pool.query("UPDATE notifications SET ref = CONCAT('booking:', CAST(SUBSTRING(ref, 4) AS UNSIGNED) - 2000) WHERE ref LIKE 'PB-%'");
  await pool.query("DELETE FROM notifications WHERE type LIKE 'queue\\_%' OR type IN ('session_start', 'session_end')");
  // Bookings default to 1 hour and uses the refund cutoff instead of a cancellation fee window.
  const rules = await getSetting('rules');
  if (rules) {
    const r = JSON.parse(rules.v);
    r.maxBookingHours = 1;
    delete r.freeCancelHours;
    await pool.query("UPDATE settings SET v = ? WHERE k = 'rules'", [JSON.stringify(r)]);
  }
  const fac = await getSetting('facility');
  if (fac) {
    const f = JSON.parse(fac.v);
    if (/^rally point|^name ng site/i.test(f.name || '')) {
      f.name = 'DinkSpot';
      await pool.query("UPDATE settings SET v = ? WHERE k = 'facility'", [JSON.stringify(f)]);
    }
  }
  await pool.query("INSERT INTO settings (k, v) VALUES ('schema_version', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [String(SCHEMA_VERSION)]);
}

async function init() {
  const cfg = {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
  };
  const name = process.env.DB_NAME || 'dinkspot';
  const conn = await mysql.createConnection(cfg);
  await conn.query(`CREATE DATABASE IF NOT EXISTS \`${name}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await conn.end();

  pool = mysql.createPool({
    ...cfg,
    database: name,
    dateStrings: true,
    decimalNumbers: true,
    waitForConnections: true,
    connectionLimit: 10,
  });
  const existing = await pool.query("SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'");
  const isNew = existing[0][0].n === 0;
  for (const sql of SCHEMA) await pool.query(sql);

  // Default settings (only inserted once)
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await pool.query('INSERT IGNORE INTO settings (k, v) VALUES (?, ?)', [k, JSON.stringify(v)]);
  }
  if (isNew) await pool.query("INSERT INTO settings (k, v) VALUES ('schema_version', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)", [String(SCHEMA_VERSION)]);
  else await upgrade();

  // Four courts by default
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM courts');
  if (n === 0) {
    for (let i = 1; i <= 4; i++) await pool.query('INSERT INTO courts (name) VALUES (?)', [`Court ${i}`]);
  }
}

// A number that failed to parse (NaN) would be written into the SQL text as-is, so it becomes NULL instead.
const clean = (params) => params.map((p) => (typeof p === 'number' && Number.isNaN(p) ? null : p));
const q = async (sql, params = []) => (await pool.query(sql, clean(params)))[0];
const one = async (sql, params = []) => (await q(sql, params))[0] || null;

async function tx(fn) {
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const run = async (sql, params = []) => (await conn.query(sql, clean(params)))[0];
    const out = await fn(run);
    await conn.commit();
    return out;
  } catch (e) {
    await conn.rollback();
    throw e;
  } finally {
    conn.release();
  }
}

module.exports = { init, q, one, tx, DEFAULT_SETTINGS };
