const {test} = require("node:test");
const assert = require("node:assert/strict");
const {rowsFor, verdict, specs} = require("../ui/pattern-data");

const started_at = "2026-12-28T07:45:00Z";
const measured_at = "2026-12-28T07:49:30Z";
const photo = {process:"photo", equipment_id:"PHO-01", lot_id:"P", started_at, status:"stopped", stopped_at:measured_at,
  inspection:{metric:"cd_nm", level:"danger", value:78, target:90, normal_limit:4, warning_limit:8, version:2, measured_at}};
const etch = {process:"etch", equipment_id:"ETC-01", lot_id:"E", started_at, status:"stopped", stopped_at:measured_at,
  inspection:{metric:"etch_depth_nm", level:"danger", value:272, target:300, normal_limit:10, warning_limit:20, version:1, measured_at}};

test("포토 대표 검사와 같은 LOT, 설비 및 작업의 신호만 시간순으로 연결한다", () => {
  const sample = {process:"photo", equipment_id:"PHO-01", lot_id:"P", started_at, run_id:"45", measured_at: started_at,
    stage:"expose", exposure_mj_cm2:30};
  const history = [
    {...sample, stage:"measure", measured_at, exposure_mj_cm2:null},
    {...sample, measured_at:"2026-12-28T07:45:30Z", exposure_mj_cm2:34.5},
    sample, {...sample, lot_id:"P2"}, {...sample, equipment_id:"PHO-02"}, {...sample, run_id:"44"},
    {...sample, started_at:"2026-12-28T01:05:00Z"}
  ];
  const [row] = rowsFor("photo", [photo, etch], history);
  assert.deepEqual(row.values, [30, 34.5]);
  assert.equal(row.delta, -12);
  assert.equal(row.level, 2);
  assert.equal(row.next, false);
  assert.match(verdict(specs.photo, row).title, /선폭 부족/);
  assert.match(verdict(specs.photo, row).note, /재작업/);
  assert.match(verdict(specs.photo, row).rule, /v2/);
});

test("식각 대표 검사와 RF 전력, 앞 공정 중지 및 검사 대기를 구분한다", () => {
  const running = {...etch, lot_id:"RUN", status:"running", inspection:null, stopped_at:null};
  const history = [{...etch, stage:"etch", run_id:"33", measured_at:started_at, rf_power_w:440}];
  const rows = rowsFor("etch", [photo, etch, running], history);
  const row = rows.find(r => r.lot_id === "E");
  assert.deepEqual(row.values, [440]);
  assert.equal(row.delta, -28);
  assert.match(verdict(specs.etch, row).title, /식각 깊이 부족/);
  assert.match(verdict(specs.etch, row).note, /증착 미투입/);
  const unentered = rows.find(r => r.lot_id === "P");
  assert.equal(unentered.status, "missed");
  assert.match(verdict(specs.etch, unentered).note, /포토/);
  const waiting = rows.find(r => r.lot_id === "RUN");
  assert.equal(waiting.level, 3);
  assert.match(verdict(specs.etch, waiting).title, /판정 대기/);
  assert.equal(waiting.delta, null);
});

test("기준 변경 시 저장된 판정을 그대로 쓰고 이전 결과와 비교해 다시 판정하지 않는다", () => {
  const measured = {...etch, inspection:{...etch.inspection, target:268, level:"warning"}, status:"passed"};
  const [row] = rowsFor("etch", [measured], []);
  assert.equal(row.level, 1);
  assert.equal(row.delta, 4);
  assert.match(verdict(specs.etch, row).title, /과다.*주의/);
  assert.deepEqual(row.values, []);
});
