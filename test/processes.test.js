const test = require("node:test");
const assert = require("node:assert/strict");
const { parseQuery, readProcessData } = require("../lib/process-data");
const handler = require("../api/processes");

test("공정 이력 조회는 시간대와 설비 필터를 변환하고 값은 매개변수로 전달한다", async () => {
  const options = parseQuery({
    view: "history", process: "wafer", equipment_id: "INS-01",
    from: "2026-12-23T10:00:00+09:00", to: "2026-12-23T02:00:00Z", limit: "50"
  });
  const db = {async query(sql, args) {
    assert.ok(!sql.includes("INS-01"));
    assert.deepEqual(args, ["wafer", "INS-01", new Date("2026-12-23T01:00:00Z"),
      new Date("2026-12-23T02:00:00Z"), 50, null]);
    return {rows: []};
  }};
  assert.deepEqual(await readProcessData(db, options), []);
});

test("LOT 흐름 조회는 건수만 제한하고 기간 조건은 거부한다", async () => {
  const db = {async query(sql, args) {
    assert.ok(sql.includes("'stopped'"));
    assert.deepEqual(args, ["oxidation", null, 20, null]);
    return {rows: []};
  }};
  await readProcessData(db, parseQuery({view:"lots", process:"oxidation", limit:"20"}));
  assert.equal(parseQuery({view:"lots", from:"2026-12-23T01:00:00Z"}), null);
  assert.equal(parseQuery({view:"lots", lot_id:"WF6-204001010000"}).lot, "WF6-204001010000");
  assert.equal(parseQuery({view:"history", lot_id:"WF6-204001010000"}).lot, "WF6-204001010000");
  assert.equal(parseQuery({view:"lots", lot_id:"a b"}), null);
});

test("유효하지 않은 조회 조건과 중복 인자를 거부한다", () => {
  for (const query of [
    {view:"unknown"}, {process:"etching"}, {view:["alarms","latest"]}, {limit:"1"},
    {view:"history", limit:"501"}, {view:"history", limit:"0"},
    {view:"alarms", from:"2026-02-30T00:00:00Z"}, {view:"alarms", from:"2026-01-01"},
    {view:"history", from:"2026-12-23T01:00:00Z", to:"2026-12-23T01:00:00Z"},
    {view:"latest", equipment_id:"a b"}, {unexpected:"true"}
  ]) assert.equal(parseQuery(query), null);
});

test("조회 전용 API는 잘못된 요청과 DB 미설정을 구분한다", async () => {
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(data) { return data; }
  };
  const previous = process.env.DATABASE_URL;
  try {
    delete process.env.DATABASE_URL;
    await handler({method:"POST"}, res);
    assert.equal(res.code, 405);
    await handler({method:"GET",query:{view:"invalid"}}, res);
    assert.equal(res.code, 400);
    assert.deepEqual(await handler({method:"GET",query:{}}, res), {error:"not_configured"});
    assert.equal(res.code, 503);
  } finally {
    if (previous !== undefined) process.env.DATABASE_URL = previous;
  }
});
