const {test} = require("node:test");
const assert = require("node:assert/strict");
const {rowsFor, verdict, specs} = require("../ui/pattern-data");

const started_at = "2026-12-28T07:45:00Z";
const measured_at = "2026-12-28T07:49:30Z";
const photo = {process:"photo", equipment_id:"PHO-01", lot_id:"P", started_at, status:"stopped", stopped_at:measured_at,
  inspection:{metric:"cd_nm", level:"danger", value:78, target:90, normal_limit:4, warning_limit:8, version:2, measured_at}};
const etch = {process:"etch", equipment_id:"ETC-01", lot_id:"E", started_at, status:"stopped", stopped_at:measured_at,
  inspection:{metric:"etch_depth_nm", level:"danger", value:272, target:300, normal_limit:10, warning_limit:20, version:1, measured_at}};

test("증착은 막 두께로 판정하고 해당 작업의 챔버 온도, CMP 투입 여부와 앞 공정 중지를 구분한다", () => {
  const run = {...etch, process:"deposition", lot_id:"D", equipment_id:"DEP-01",
    inspection:{...etch.inspection, metric:"film_thickness_nm", value:535, target:500, normal_limit:15, warning_limit:30}};
  const signal = {...run, run_id:10, measured_at:started_at, stage:"deposit", chamber_temp_c:399.6};
  const pending = {...run, lot_id:"N", status:"running", inspection:null, stopped_at:null};
  const rows = rowsFor("deposition", [run, etch, pending], [signal, {...signal, equipment_id:"DEP-02"},
    {...signal, stage:"measure", measured_at}, {...signal, run_id:11}]);
  const row = rows.find(r => r.lot_id === "D");
  const describe = r => verdict(specs.deposition, r);
  assert.equal(row.delta, 35);
  assert.equal(row.level, 2);
  assert.deepEqual(row.values, [399.6]);
  assert.match(describe(row).title, /막 두께 과다.*LOT 중지/);
  assert.match(describe(row).note, /35\.0 nm 두껍습니다.*CMP 미투입/);
  assert.match(describe(rows.find(r => r.lot_id === "N")).title, /판정 대기/);
  const missed = describe(rows.find(r => r.lot_id === "E"));
  assert.equal(missed.title, "증착 미투입");
  assert.match(missed.note, /식각/);
  const [thin] = rowsFor("deposition", [{...run, inspection:{...run.inspection, value:465}},
    {process:"cmp", lot_id:"D"}], []);
  assert.match(describe(thin).title, /막 두께 부족/);
  assert.match(describe(thin).note, /CMP 투입 기록 확인 필요/);
});

test("같은 증착 설비에서도 목표와 항목이 다른 막 두께는 따로 계산한다", () => {
  const jobs = [501,503,506,508,511,3].map((value, i) => ({
    ...etch, lot_id:"D" + i, process:"deposition", equipment_id:"DEP-01", status:"passed", stopped_at:null,
    inspection:{metric:i < 5 ? "film_thickness_nm" : "barrier_thickness_nm", value, unit:"nm",
      target:i < 5 ? 500 : 3, normal_limit:i < 5 ? 15 : 0.5, level:"normal",
      measured_at:new Date(Date.parse(started_at) + i * 600000).toISOString()}
  }));
  const rows = rowsFor("deposition", jobs, []);
  assert.equal(rows[0].delta, 0);
  assert.equal(rows[0].level, 0);
  assert.ok(rows.every(row => !row.trend));
});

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

test("같은 LOT의 층별 신호와 다음 공정 투입 여부를 분리한다", () => {
  const t2 = "2026-12-28T08:45:00Z";
  const first = {...photo, layer_no:1, total_layers:3, status:"passed"};
  const second = {...photo, layer_no:2, total_layers:3, started_at:t2, stopped_at:t2,
    inspection:{...photo.inspection, measured_at:t2}};
  const records = [
    {...first, stage:"expose", run_id:"1", measured_at:started_at, exposure_mj_cm2:30},
    {...second, stage:"expose", run_id:"2", measured_at:t2, exposure_mj_cm2:35}
  ];
  const next = {...etch, lot_id:photo.lot_id, layer_no:1, total_layers:3};
  const rows = rowsFor("photo", [first, second, next], records);
  assert.deepEqual(rows.map(row => [row.layer_no, row.values, row.next]), [[2, [35], false], [1, [30], true]]);
});
