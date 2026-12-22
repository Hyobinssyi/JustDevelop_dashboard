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

async function readSamples(db) {
  // 예약 작업이 저장한 최신 20개를 화면에서 사용하는 시간 순서로 반환한다.
  const { rows } = await db.query(`
    SELECT measured_at AS at, readings, recovered
    FROM bandoche.demo_samples
    WHERE measured_at <= now()
    ORDER BY measured_at DESC
    LIMIT 20
  `);
  return rows.reverse();
}

module.exports = { databaseConfig, openDatabase, readSamples };
