const test = require("node:test");
const assert = require("node:assert/strict");
const { databaseConfig, readSamples } = require("../lib/database");
const api = require("../api/readings");

test("accepts either PostgreSQL URLs or user:password@host/db", () => {
  const target = "demo:p%40ss%3Aword@sample.pooler.supabase.com:6543/postgres";
  const options = databaseConfig(target);
  assert.deepEqual(databaseConfig("postgresql://" + target), options);
  assert.equal(options.password, "p@ss:word");
  assert.equal(options.port, 6543);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.ok(options.ssl.ca.includes("BEGIN CERTIFICATE"));
  assert.throws(() => databaseConfig(target + "?sslmode=disable"));
  assert.throws(() => databaseConfig("postgresql://host/db"));
  assert.throws(() => databaseConfig(""));
});

test("대시보드 조회는 저장된 측정값과 복구 여부만 시간순으로 반환한다", async () => {
  const rows = [
    { at: new Date(60000), recovered: false },
    { at: new Date(30000), recovered: true }
  ];
  const db = {async query(sql) {
    assert.match(sql, /^\s*SELECT[\s\S]+recovered[\s\S]+ORDER BY measured_at DESC\s+LIMIT 20\s*$/i);
    return {rows: [...rows]};
  }};
  assert.deepEqual(await readSamples(db), [rows[1], rows[0]]);
  rows.length = 0;
  assert.deepEqual(await readSamples(db), []);
});

test("the API rejects writes and never returns a broken connection string", async () => {
  const old = process.env.DATABASE_URL;
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(body) { return body; }
  };
  try {
    delete process.env.DATABASE_URL;
    assert.deepEqual(await api({method:"GET"}, response), {error:"not_configured"});
    assert.equal(response.code, 503);
    await api({method:"POST"}, response);
    assert.equal(response.code, 405);
    process.env.DATABASE_URL = "bad input";
    assert.deepEqual(await api({method:"GET"}, response), {error:"database_unavailable"});
    assert.equal(response.code, 503);
  } finally {
    if (old === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = old;
  }
});
