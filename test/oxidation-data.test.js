const {test} = require("node:test");
const assert = require("node:assert/strict");
const {sample, rows} = require("../ui/oxidation-data");

const now = Date.parse("2026-12-28T08:21:00Z");
test("건식 시연의 서로 다른 세 장은 중앙만 주의이며 비균일도는 1.46%다", () => {
  const history = sample("FUR-01", "dry", now);
  const row = history.at(-1);
  assert.equal(row.batchId, "OX10-FUR-01-202612281700");
  assert.deepEqual([row.inlet_nm, row.oxide_thickness_nm, row.outlet_nm], [101, 104, 103]);
  assert.equal(new Set(Object.values(row.positions).map(p => p.waferId)).size, 3);
  assert.deepEqual([row.levels.inlet_nm, row.levels.oxide_thickness_nm, row.levels.outlet_nm], [0, 1, 0]);
  assert.deepEqual([row.nonuniformity_pct, row.furnace_temp_c, row.gas_flow_slm, row.level], [1.46, 1002, 8.1, 1]);
  assert.equal(history.at(-2).oxide_thickness_nm, 101.5);
  assert.deepEqual(sample("FUR-01", "dry", now + 30000).at(-1), row);
  assert.deepEqual(sample("FUR-01", "dry", now + 1800000, now).at(-2), row);
  assert.equal(sample("FUR-02", "wet", now).at(-1).rules.oxide_thickness_nm.target, 500);
});

const base = {method: "dry", equipment_id: "FUR-01"};
const batch = {...base, batch_id: "B01", started_at: "2026-12-28T08:00:00Z"};
const checks = (metric, level = "normal") => [{metric, version: 1, level}];
const hold = (elapsed_s, temp, flow, level) => ({
  ...batch, stage: "hold", elapsed_s, measured_at: new Date(Date.parse(batch.started_at) + elapsed_s * 1000).toISOString(),
  furnace_temp_c: temp, gas_flow_slm: flow, assessments: checks("furnace_temp_c", level)
});
const point = (position, wafer_id, level) => ({
  ...batch, stage: "oxide", measured_at: "2026-12-28T08:09:30Z", lot_id: "L01", wafer_id, position,
  oxide_thickness_nm: 102, assessments: checks("oxide_thickness_nm", level)
});
const uniformity = {...batch, stage: "uniformity", measured_at: "2026-12-28T08:09:30Z",
  nonuniformity_pct: 0, assessments: checks("nonuniformity_pct")};
const criteria = [
  {...base, metric: "oxide_thickness_nm", version: 1, target: 100, effective_from: "2026-12-21T00:00:00Z"},
  {...base, metric: "oxide_thickness_nm", version: 2, target: 120, effective_from: "2026-12-28T08:01:00Z"}
];
const read = items => rows(items, criteria, "FUR-01", "dry")[0];

test("배치 시작 시점과 검사 당시의 버전을 사용하고 유지 구간의 신호만 집계한다", () => {
  const history = [
    uniformity, point("outlet", "W3"), point("middle", "W2", "warning"), point("inlet", "W1"),
    hold(120, 1001, 6), hold(90, 987, 4, "danger"), {...hold(30, 1030, 0), stage: "heat"},
    {...hold(60, 1044, 2), method: "wet"}, {...hold(60, 1044, 2), equipment_id: "FUR-02"}
  ];
  const row = read(history);
  assert.equal(row.complete, true);
  assert.equal(row.lotId, "L01");
  assert.equal(row.rules.oxide_thickness_nm.version, 1);
  assert.equal(row.levels.oxide_thickness_nm, 1); // 저장된 등급을 다시 계산하지 않는다.
  assert.equal(row.nonuniformity_pct, 0);
  assert.deepEqual(row.signals.map(s => s.elapsed), [30, 90, 120]);
  assert.deepEqual([row.furnace_temp_c, row.gas_flow_slm, row.levels.furnace_temp_c], [1001, 5, 0]);
  assert.equal(row.level, 2); // 최고 온도는 정상이지만 90초에 하한 이탈
  assert.equal(rows(history, [criteria[1]], "FUR-01", "dry")[0].rules.oxide_thickness_nm, null);
});

test("미검사·중복 위치·중복 웨이퍼에는 비균일도를 표시하지 않고 개별 경고를 유지한다", () => {
  const active = read([hold(90, 1000, 5)]);
  assert.equal(active.level, 3);
  assert.equal(active.rules.oxide_thickness_nm.version, 1);
  assert.equal(active.done, null);
  assert.equal(active.oxide_thickness_nm, null);
  const partial = [hold(90, 1000, 5), point("inlet", "W1", "warning"), point("middle", "W2"), uniformity];
  for (const other of [[], [point("outlet", "W2")], [point("outlet", "W3"), point("outlet", "W4")]]) {
    const row = read([...partial, ...other]);
    assert.equal(row.complete, false);
    assert.equal(row.nonuniformity_pct, null);
    assert.equal(row.outlet_nm, null);
    assert.equal(row.levels.outlet_nm, 3);
    assert.equal(row.level, 1);
  }
});
