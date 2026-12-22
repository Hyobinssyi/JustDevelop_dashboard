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

test("requests in the same 30-second bucket share four-line data", async t => {
  t.mock.timers.enable({apis:["Date"], now:Date.UTC(2026, 11, 21)});
  const rows = [];
  const db = {async query(sql, args) {
    if (sql.includes("INSERT INTO")) {
      for (const sample of JSON.parse(args[0])) rows.push({...sample, at: new Date(sample.at)});
      return {};
    }
    return {rows: rows.filter(x => x.at >= args[0] && x.at <= args[1]).sort((a,b) => a.at-b.at)};
  }};
  const window = await readSamples(db);
  assert.equal(window.length, 20);
  assert.equal(window[0].readings.length, 4);
  assert.deepEqual(await readSamples(db), window);
  t.mock.timers.tick(30000);
  assert.deepEqual((await readSamples(db)).slice(0,-1), window.slice(1));
  assert.equal(rows.length, 21);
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
