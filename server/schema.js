'use strict';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_attempts (id INTEGER PRIMARY KEY, ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_login_attempts_ip ON login_attempts(ip);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  monthly_fee REAL NOT NULL CHECK (monthly_fee >= 0),
  description TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS members (
  id INTEGER PRIMARY KEY,
  code TEXT UNIQUE,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT,
  gender TEXT,
  dob TEXT,
  address TEXT,
  emergency_name TEXT,
  emergency_phone TEXT,
  father_name TEXT,
  blood_group TEXT,
  height_cm REAL,
  weight_kg REAL,
  health_issues TEXT,
  health_details TEXT,
  pt_required TEXT,
  addons TEXT,
  join_date TEXT NOT NULL,
  plan_id INTEGER REFERENCES plans(id),
  monthly_fee REAL NOT NULL CHECK (monthly_fee >= 0),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','left')),
  billing_start TEXT NOT NULL,
  billing_end TEXT,
  notes TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_phone ON members(phone);

-- online "Join now" membership forms; approved = 0 until the owner approves, which creates the member
CREATE TABLE IF NOT EXISTS signups (
  id INTEGER PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  approved INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL,
  father_name TEXT NOT NULL,
  address TEXT NOT NULL,
  gender TEXT NOT NULL,
  dob TEXT NOT NULL,
  blood_group TEXT,
  height_cm REAL NOT NULL,
  weight_kg REAL NOT NULL,
  admission_date TEXT NOT NULL,
  phone TEXT NOT NULL,
  emergency_phone TEXT NOT NULL,
  emergency_contact TEXT NOT NULL,
  health_issues TEXT NOT NULL,
  health_details TEXT,
  pt_required TEXT NOT NULL,
  package TEXT NOT NULL,
  addons TEXT,
  payment_ref TEXT,
  agreed INTEGER NOT NULL DEFAULT 0,
  signature TEXT NOT NULL,
  ip_hash TEXT,
  member_id INTEGER REFERENCES members(id),
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_signups_status ON signups(status);

CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id),
  period TEXT NOT NULL,
  amount REAL NOT NULL,
  waived INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  skipped_at TEXT,
  restored_at TEXT,
  UNIQUE (member_id, period)
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id),
  amount REAL NOT NULL CHECK (amount > 0),
  method TEXT NOT NULL,
  paid_on TEXT NOT NULL,
  note TEXT,
  voided INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_member ON payments(member_id);
CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(paid_on);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  member_id INTEGER REFERENCES members(id),
  kind TEXT NOT NULL,
  channel TEXT NOT NULL,
  phone TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_messages_status ON messages(status);

CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id),
  day TEXT NOT NULL,
  at TEXT NOT NULL,
  UNIQUE (member_id, day)
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  sku TEXT,
  unit TEXT,
  cost_price REAL NOT NULL DEFAULT 0,
  sell_price REAL NOT NULL DEFAULT 0,
  stock INTEGER NOT NULL DEFAULT 0,
  reorder_level INTEGER NOT NULL DEFAULT 5,
  expiry_date TEXT,
  active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  supplier TEXT,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_cost REAL NOT NULL,
  expiry_date TEXT,
  purchased_on TEXT NOT NULL,
  note TEXT
);

CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY,
  member_id INTEGER REFERENCES members(id),
  customer_name TEXT,
  subtotal REAL NOT NULL,
  discount REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  method TEXT NOT NULL,
  sold_on TEXT NOT NULL,
  created_at TEXT NOT NULL,
  voided INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(sold_on);

CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY,
  sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price REAL NOT NULL,
  unit_cost REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_movements (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ref TEXT,
  created_at TEXT NOT NULL
);
`;

module.exports = { SCHEMA };
