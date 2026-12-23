const test = require("node:test");
const assert = require("node:assert/strict");
const {parseWaferQuery, readWaferData} = require("../lib/wafer-data");

test("불량률은 시간대와 설비를 반영하고 검사 0장의 비율은 null로 유지한다", async () => {
  const options = parseWaferQuery({
    view:"quality", equipment_id:"INS-01", from:"2026-12-23T09:00:00+09:00", to:"2026-12-23T01:00:00Z"
  });
  const rows = [{inspected:0, defective:0, defect_rate_pct:null}];
  const db = {async query(sql, args) {
    assert.match(sql, /bandoche\.wafer_quality/);
    assert.ok(!sql.includes("INS-01"));
    assert.deepEqual(args, ["INS-01", new Date("2026-12-23T00:00Z"), new Date("2026-12-23T01:00Z")]);
    return {rows};
  }};
  assert.deepEqual(await readWaferData(db, options), rows);
  assert.deepEqual(parseWaferQuery({view:"quality"}), {view:"quality", equipment:null, from:null, to:null});
});

test("불량률 조회는 기간 역전, 중복 인자, 웨이퍼 단건이나 페이지 제한을 거부한다", () => {
  for (const range of [
    {from:"2026-12-23T09:00:00"}, {equipment_id:["INS-01"]}, {equipment_id:"bad id"},
    {from:"2026-12-23T09:00Z", to:"2026-12-23T08:59Z"},
    {wafer_id:"W1"}, {limit:"10"}, {process:"oxidation"}
  ]) assert.equal(parseWaferQuery({view:"quality",...range}), null);
});
