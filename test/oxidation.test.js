const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSave, saveOxidation } = require("../lib/oxidation");
const api = require("../api/oxidation");

const criteria = {type: "criteria", equipment_id: "FUR-01", method: "dry", metric: "oxide_thickness_nm",
  target: "100", normal_limit: "3", warning_limit: "5", changed_by: "담당자", reason: "조정"};

test("산화 저장 입력 검사", () => {
  assert.equal(parseSave(criteria).target, 100);
  assert.equal(parseSave({...criteria, metric: "nonuniformity_pct", target: ""}).target, null);
  for (const change of [{warning_limit: "3"}, {target: ""}, {method: "both"}, {reason: " "},
    {equipment_id: "a b"}, {type: "other"}]) {
    assert.equal(parseSave({...criteria, ...change}), null, JSON.stringify(change));
  }
  assert.equal(parseSave({type: "equipment", equipment_id: "FUR-01", name: ""}), null);
});

test("저장은 DB 함수만 호출한다", async () => {
  const calls = [];
  const db = {async query(sql, args) { calls.push([sql, args]); return {rows: [{version: 2, saved: true}]}; }};
  assert.deepEqual(await saveOxidation(db, parseSave(criteria)), {version: 2});
  assert.match(calls[0][0], /^SELECT bandoche\.save_oxidation_threshold\(/);
  assert.equal(calls[0][1].length, 8);
});

test("산화 저장은 관리자 토큰이 있어야 한다", async () => {
  const before = [process.env.ADMIN_TOKEN, process.env.DATABASE_URL];
  const res = {setHeader() {}, status(code) { this.code = code; return this; }, json(body) { return body; }};
  try {
    delete process.env.ADMIN_TOKEN;
    delete process.env.DATABASE_URL;
    await api({method: "POST", headers: {}}, res);
    assert.equal(res.code, 403);
    process.env.ADMIN_TOKEN = "test-only-token";
    await api({method: "POST", headers: {"x-admin-token": "wrong"}}, res);
    assert.equal(res.code, 401);
    await api({method: "POST", headers: {"x-admin-token": "test-only-token"}, body: {}}, res);
    assert.equal(res.code, 400);
    assert.deepEqual(await api({method: "GET", headers: {}}, res), {error: "not_configured"});
  } finally {
    for (const [name, value] of [["ADMIN_TOKEN", before[0]], ["DATABASE_URL", before[1]]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
