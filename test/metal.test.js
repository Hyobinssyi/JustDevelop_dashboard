const {test} = require("node:test");
const assert = require("node:assert/strict");
const {specs, rowsFor, verdict, jobKey} = require("../ui/pattern-data");
const Metal = require("../ui/metal");
const [resistance, open, short] = specs.metal.views;
const {lots, history} = Metal.demo(Date.UTC(2026,11,30,9));
const rows = spec => rowsFor("metal", lots, history, spec);
const stopped = lots.find(job => job.process === "metal" && Metal.hasOpen(job));

test("배선 검사는 LOT·층과 채움 작업이 같은 구리 전류만 시간순으로 연결한다", () => {
  const fill = lots.find(item => item.process === "metal_fill" && jobKey(item) === jobKey(stopped));
  const same = history.filter(item => item.run_id === fill.run_id);
  const unrelated = [{layer_no:1}, {lot_id:"OTHER"}, {run_id:"old"}, {equipment_id:"MET-01"},
    {stage:"measure"}, {started_at:"2025-01-01T00:00:00Z"}].map(change => ({...same[0], ...change, copper_current_a:999}));
  const [row] = rowsFor("metal", [stopped,fill], [...unrelated,...same.slice().reverse()]);
  assert.deepEqual(row.values, same.map(item => item.copper_current_a));
  assert.equal(row.target, 10);
  assert.equal(row.delta, row.value - 10);
  assert.equal(row.level, 0);
  assert.deepEqual(rowsFor("metal", [stopped], [...same, {...same[0],run_id:"other"}])[0].values, []);
  assert.equal(rowsFor("metal", [stopped,fill], unrelated)[0].values.length, 0);
});

test("끊김·붙음의 허용량은 0건이며 정상 저항과 실제 LOT 중지 사유를 구분한다", () => {
  const before = structuredClone(lots);
  for (const spec of [open,short]) {
    const bad = rows(spec).find(item => item.level === 2);
    const normal = rows(spec).find(item => item.level === 0);
    assert.equal(normal.target, 0);
    assert.equal(normal.delta, 0);
    assert.equal(bad.value, 1);
    assert.equal(bad.delta, 1);
    assert.equal(bad.inspection.target, null);
    assert.match(verdict(spec,bad).rule, /0건 허용.*1건부터 위험/);
    const selected = rows(resistance).find(item => jobKey(item) === jobKey(bad));
    assert.equal(selected.level, 0);
    assert.match(verdict(resistance, selected).title, /저항 정상 · LOT 중지/);
    assert.ok(verdict(resistance, selected).note.includes(spec.measurement + " 1건"));
  }
  assert.ok(rows(resistance).some(row => row.level === 1 && row.status === "passed"));
  assert.ok(rows(resistance).some(row => row.level === 2 && row.status === "stopped"));
  assert.deepEqual(lots, before);
});

test("이전 층의 통과, 현재 층의 미투입, 미검사, 기존 CMP 경로를 구분한다", () => {
  const first = lots.find(item => item.process === "metal" && item.lot_id === stopped.lot_id && item.layer_no === 1);
  const halted = {...stopped, process:"cmp"};
  const legacy = {...halted, lot_id:"OLD", layer_no:null, total_layers:null};
  const pending = {...first, lot_id:"NEXT", status:"running", inspection:null, inspections:null};
  const results = rowsFor("metal", [first,halted,legacy,pending], [], open);
  assert.equal(results.length, 3);
  assert.equal(results.find(row => jobKey(row) === jobKey(first)).status, "passed");
  const missed = results.find(row => jobKey(row) === jobKey(stopped));
  assert.equal(missed.status, "missed");
  assert.match(verdict(open, missed).note, /CMP/);
  const waiting = results.find(row => row.lot_id === "NEXT");
  assert.equal(waiting.delta, null);
  assert.equal(waiting.level, 3);
  assert.equal(verdict(open, waiting).title, "판정 대기");
});
