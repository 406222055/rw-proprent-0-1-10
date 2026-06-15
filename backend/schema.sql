CREATE TABLE users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'operator')),
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE audit_logs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  type_label TEXT NOT NULL,
  operator_id TEXT NOT NULL REFERENCES users(id),
  operator_name TEXT NOT NULL,
  summary TEXT NOT NULL,
  target_id TEXT,
  target_type TEXT,
  extra TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_audit_logs_type ON audit_logs(type);
CREATE INDEX idx_audit_logs_operator ON audit_logs(operator_id);
CREATE INDEX idx_audit_logs_created ON audit_logs(created_at);

CREATE TABLE props (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  replacement_value INTEGER NOT NULL CHECK (replacement_value >= 0),
  daily_rate INTEGER NOT NULL CHECK (daily_rate >= 0),
  deposit INTEGER NOT NULL CHECK (deposit >= 0),
  stock_total INTEGER NOT NULL CHECK (stock_total >= 0),
  stock_available INTEGER NOT NULL CHECK (stock_available >= 0),
  condition_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'rented_out', 'scrapped')),
  scrap_reason TEXT,
  scrapped_at TEXT,
  scrapped_by TEXT REFERENCES users(id),
  created_at TEXT NOT NULL
);

CREATE TABLE rentals (
  id TEXT PRIMARY KEY,
  order_no TEXT NOT NULL UNIQUE,
  crew_name TEXT NOT NULL,
  contact_name TEXT NOT NULL,
  contact_phone TEXT NOT NULL,
  scene_name TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  status TEXT NOT NULL,
  rent_total INTEGER NOT NULL DEFAULT 0,
  deposit_total INTEGER NOT NULL DEFAULT 0,
  compensation_total INTEGER NOT NULL DEFAULT 0,
  paid_total INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  returned_at TEXT
);

CREATE TABLE rental_items (
  id TEXT PRIMARY KEY,
  rental_id TEXT NOT NULL REFERENCES rentals(id) ON DELETE CASCADE,
  prop_id TEXT NOT NULL REFERENCES props(id),
  prop_name TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  daily_rate INTEGER NOT NULL CHECK (daily_rate >= 0),
  deposit INTEGER NOT NULL CHECK (deposit >= 0),
  days INTEGER NOT NULL CHECK (days > 0),
  rent_amount INTEGER NOT NULL CHECK (rent_amount >= 0),
  deposit_amount INTEGER NOT NULL CHECK (deposit_amount >= 0),
  return_condition TEXT NOT NULL DEFAULT '',
  damage_level TEXT NOT NULL DEFAULT 'none',
  compensation_amount INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX idx_rentals_status ON rentals(status);
CREATE INDEX idx_rentals_dates ON rentals(start_date, end_date);
CREATE INDEX idx_rental_items_rental ON rental_items(rental_id);
CREATE INDEX idx_rental_items_prop ON rental_items(prop_id);
CREATE INDEX idx_props_status ON props(status);

INSERT INTO props (id, code, name, category, replacement_value, daily_rate, deposit, stock_total, stock_available, condition_note, status, created_at) VALUES
('prop-camera-01', 'P-CAM-001', '复古手持摄影机', '电子道具', 6800, 260, 2000, 2, 2, '外壳做旧，镜头盖可拆', 'available', '2026-06-15T00:00:00.000Z'),
('prop-chair-01', 'P-FUR-014', '欧式雕花扶手椅', '家具陈设', 3200, 180, 900, 4, 4, '椅背左侧有轻微划痕', 'available', '2026-06-15T00:00:00.000Z'),
('prop-sword-01', 'P-WPN-022', '橡胶长剑', '动作道具', 900, 80, 300, 8, 8, '安全软质道具，不开刃', 'available', '2026-06-15T00:00:00.000Z');
