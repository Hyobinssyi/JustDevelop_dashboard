const test = require("node:test");
const assert = require("node:assert/strict");
const {parseWaferQuery, readWaferData} = require("../lib/wafer-data");
const handler = require("../api/wafers");

test("웨이퍼 번호를 매개변수로 조회하고 빈 이력을 허용한다", async () => {
  const id = "WF6-202612230900-01";
  const options = parseWaferQuery({wafer_id:id});
  assert.deepEqual(options, {view:"trace", wafer_id:id});
  const db = {async query(sql, args) {
    assert.ok(!sql.includes(id));
    assert.deepEqual(args, [id]);
    return {rows:[]};
  }};
  assert.deepEqual(await readWaferData(db, options), []);
});

test("조회 요청은 단일 웨이퍼 번호만 허용하고 쓰기를 차단한다", async () => {
  const res = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(data) { return data; }
  };
  for (const query of [{}, {wafer_id:["W1"]}, {wafer_id:"W 1"}, {wafer_id:"A".repeat(65)},
    {wafer_id:"W1",extra:"x"}, {wafer_id:"W1",view:"invalid"}]) {
    assert.deepEqual(await handler({method:"GET",query},res), {error:"invalid_query"});
    assert.equal(res.code, 400);
  }
  await handler({method:"POST"},res);
  assert.equal(res.code,405);
});
