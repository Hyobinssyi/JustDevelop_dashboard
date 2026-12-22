const { Pool } = require("pg");
const { readFileSync } = require("node:fs");
const path = require("node:path");
// Public Supabase CLI prod-ca-2021 and prod-ca-2025 trust anchors.
const supabaseCA = readFileSync(path.join(__dirname, "supabase-ca.crt"), "utf8");

// Parse explicitly so a URL parameter cannot turn off TLS or load files.
function databaseConfig(value) {
  const raw = value?.trim();
  if (!raw || /[\r\n]/.test(raw)) throw new Error("Invalid DATABASE_URL");
  const url = new URL(raw.includes("://") ? raw : "postgresql://" + raw);
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!["postgresql:", "postgres:"].includes(url.protocol) ||
      !url.username || !url.password || !url.hostname || !database ||
      url.hash || database.includes("/") || url.searchParams.get("sslmode") === "disable") {
    throw new Error("Invalid PostgreSQL connection");
  }
  return {
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    host: url.hostname,
    port: Number(url.port || 5432),
    database,
    ssl: {
      rejectUnauthorized: true,
      ca: /\.supabase\.(com|co)$/.test(url.hostname) ? supabaseCA : undefined
    },
    max: 2,
    connectionTimeoutMillis: 6000,
    query_timeout: 6500,
    idleTimeoutMillis: 8000,
    allowExitOnIdle: true
  };
}

function openDatabase(value) {
  const db = new Pool(databaseConfig(value));
  db.on("error", () => console.warn("Idle database connection closed"));
  return db;
}

async function prepare(db) {
  const exists = await db.query("SELECT to_regclass('bandoche.demo_samples') AS name");
  if (exists.rows[0].name) return;
  // A private schema keeps the demo out of Supabase's public REST API.
  await db.query(`
    CREATE SCHEMA IF NOT EXISTS bandoche;
    CREATE TABLE IF NOT EXISTS bandoche.demo_samples (
      measured_at timestamptz PRIMARY KEY,
      readings jsonb NOT NULL CHECK (jsonb_array_length(readings) = 4)
    );
    ALTER TABLE bandoche.demo_samples ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE bandoche.demo_samples FROM PUBLIC;
  `);
}

function generateReadings() {
  const vary = (center, range) => Number((center + (Math.random() * 2 - 1) * range).toFixed(1));
  return [[99.1,68], [96.7,73], [95.7,82], [98.5,65]].map(([y, t]) =>
    [vary(y, 0.9), vary(t, 3.5)]);
}

async function readSamples(db) {
  // The server alone produces the data. Multiple visitors share each 30-second slot.
  const slot = Math.floor(Date.now() / 30000) * 30000;
  const instant = new Date(slot);
  const start = new Date(slot - 19 * 30000);
  const select = `SELECT measured_at AS at, readings FROM bandoche.demo_samples
    WHERE measured_at BETWEEN $1 AND $2 ORDER BY measured_at LIMIT 20`;
  const entries = await db.query(select, [start, instant]);
  if (entries.rows.length === 20) return entries.rows;
  const found = new Set(entries.rows.map(row => row.at.getTime()));
  const missing = [];
  for (let i = 0; i < 20; i++) {
    const at = slot - i * 30000;
    if (!found.has(at)) missing.push({at: new Date(at), readings: generateReadings()});
  }
  await db.query(`
    INSERT INTO bandoche.demo_samples (measured_at, readings)
    SELECT at, readings FROM jsonb_to_recordset($1::jsonb) AS batch(at timestamptz, readings jsonb)
    ON CONFLICT (measured_at) DO NOTHING
  `, [JSON.stringify(missing)]);
  return (await db.query(select, [start, instant])).rows;
}

module.exports = { databaseConfig, openDatabase, prepare, readSamples };
