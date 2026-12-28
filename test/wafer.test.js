const test = require("node:test");
const assert = require("node:assert/strict");
const wafer = require("../ui/wafer-data");

const [NORMAL, WARNING, DANGER, UNKNOWN] = [0, 1, 2, 3];
const criteria = wafer.sampleCriteria;
let minute = 0;
const inspect = (wafer_id, points_um) => wafer.evaluate({wafer_id, points_um, equipment_id: "IN-01",
  measured_at: new Date(++minute * 60000).toISOString()}, criteria);

test("경계값은 낮은 등급에 포함한다", () => {
  const thickness = v => wafer.judge(v, criteria.thickness_um);
  assert.deepEqual([770, 780, 780.01, 785, 785.01, 764.9].map(thickness),
    [NORMAL, NORMAL, WARNING, WARNING, DANGER, DANGER]);
  assert.deepEqual([4, 4.01, 6, 6.01].map(v => wafer.judge(v, criteria.ttv_um)),
    [NORMAL, WARNING, WARNING, DANGER]);
  // 777.3 - 773.3은 컴퓨터 계산으로 4보다 아주 조금 다를 수 있다.
  assert.equal(inspect("W", [775, 777.3, 773.3, 775, 775]).levels.ttv_um, NORMAL);
});

test("기준 문서의 W01~W03 예시와 같은 결과를 낸다", () => {
  const bad = [770, 774, 775, 776, 780];
  const rows = [inspect("W01", bad), inspect("W02", bad), inspect("W03", [773, 774, 775, 776, 777])];
  assert.equal(rows[0].thickness_um, 775);
  assert.equal(rows[0].levels.thickness_um, NORMAL);
  assert.equal(rows[0].ttv_um, 10);
  assert.equal(rows[0].level, DANGER);
  const alarms = wafer.deriveAlarms(rows);
  assert.equal(alarms.length, 1);
  assert.equal(alarms[0].started_at, rows[0].measured_at);
  assert.equal(alarms[0].ended_at, rows[2].measured_at);
  const {defects, inspected, rate} = wafer.defectRate(rows);
  assert.deepEqual([defects, inspected, rate.toFixed(1)], [2, 3, "66.7"]);
});

test("측정점이 빠지면 판정 대기이며 알람을 해제하지 않고 불량률에서 뺀다", () => {
  const rows = [inspect("A", [770, 774, 775, 776, 780]), inspect("B", [775, 775, 775, 775, null]), inspect("C", [775, 775, 775, 775])];
  assert.deepEqual(rows.slice(1).map(r => r.level), [UNKNOWN, UNKNOWN]);
  assert.equal(wafer.deriveAlarms(rows)[0].ended_at, null);
  assert.equal(wafer.defectRate(rows).inspected, 1);
  assert.equal(wafer.defectRate([]).rate, null);
});

test("등급이 바뀌면 같은 알람에 변경 이력을 남긴다", () => {
  const spread = (id, n) => inspect(id, [775, 775 + n / 2, 775 - n / 2, 775, 775]);
  const alarms = wafer.deriveAlarms([spread("A", 5), spread("B", 7), spread("C", 5)]);
  assert.equal(alarms.length, 1);
  assert.deepEqual(alarms[0].changes.map(c => c.level), [WARNING, DANGER, WARNING]);
});

test("예시 데이터는 언제 열어도 네 가지 판정을 포함하고 새 웨이퍼마다 두께가 달라진다", () => {
  const start = Date.UTC(2026, 11, 23, 9);
  assert.deepEqual(wafer.createSample(start), wafer.createSample(start));
  for (let slot = 0; slot < 200; slot++) {
    const rows = wafer.createSample(start + slot * 30000).inspections;
    assert.equal(new Set(rows.map(row => row.wafer_id)).size, 20);
    assert.deepEqual([...new Set(rows.map(row => row.level))].sort(), [NORMAL, WARNING, DANGER, UNKNOWN]);
    const [before, after] = rows.slice(-2).map(row => row.thickness_um?.toFixed(1));
    assert.notEqual(before, after);
  }
});

const at = time => `2026-12-23T09:${time}.000Z`;
const now = Date.parse(at("45:00"));
const verdict = (thickness, ttv, alarm_id = null) => [
  {metric: "thickness_um", level: thickness, value: 786, alarm_id},
  {metric: "ttv_um", level: ttv, value: 4, alarm_id: null}
];
const inspected = (time, no, assessments) => ({stage: "inspect", equipment_id: "INS-01", lot_id: "L", wafer_id: `L-${no}`,
  measured_at: at(time), thickness_um: 786, ttv_um: 4, points_um: [786, 784, 788, 785, 787], assessments});
const polished = (time, run_id, polish_pressure_kpa, lot_id = "L") =>
  ({stage: "polish", equipment_id: "POL-01", lot_id, run_id, measured_at: at(time), polish_pressure_kpa});
const api = {
  equipment: [{equipment_id: "POL-01", name: "연마기"}, {equipment_id: "SAW-01", name: "절단기"}, {equipment_id: "NEW", name: "새 설비"}],
  latest: [{...polished("44:30", "3", 20), ended_at: null}, {equipment_id: "SAW-01", measured_at: at("30:00"), ended_at: at("30:00")}],
  thresholds: [
    {metric: "thickness_um", target: 900, normal_limit: 1, warning_limit: 2, effective_from: at("50:00")},
    {metric: "thickness_um", target: 775, normal_limit: 5, warning_limit: 10, effective_from: at("00:00")},
    {metric: "ttv_um", target: null, normal_limit: 4, warning_limit: 6, effective_from: at("00:00")}
  ],
  // API는 최신순으로 돌려준다.
  history: [inspected("41:30", "04", []), inspected("38:30", "03", verdict("danger", "normal", "1")), inspected("35:30", "02", verdict("warning", "normal", "1"))],
  polish: [polished("44:30", "3", 99), polished("38:00", "2", 20.2), polished("37:30", "2", 19.9), polished("37:00", "2", 19.6), polished("35:00", "1", 18)],
  alarms: [{alarm_id: "1", equipment_id: "INS-01", metric: "thickness_um", opened_at: at("35:30"), cleared_at: null, level: "danger", value: 786, measured_at: at("38:30")}],
  quality: {inspected: 2, defective: 1, defect_rate_pct: 50}
};

test("API 응답은 DB 판정을 그대로 쓰고 검사 직전 연마만 연결한다", () => {
  const view = wafer.fromApi(api, now);
  assert.deepEqual(view.inspections.map(row => row.wafer_id), ["L-02", "L-03", "L-04"]);
  // 786 µm를 화면에서 다시 판정하면 모두 위험이지만 저장된 판정을 따른다.
  assert.deepEqual(view.inspections.map(row => row.level), [WARNING, DANGER, UNKNOWN]);
  assert.deepEqual(view.inspections.map(row => row.polish_pressure_kpa), [18, 19.9, null]);
  assert.equal(view.inspections[1].polish_count, 3);
  assert.deepEqual(view.criteria.thickness_um, {target: 775, normal: 5, warning: 10});
  assert.deepEqual(view.criteria.ttv_um, {target: 0, normal: 4, warning: 6});
  assert.deepEqual(view.quality, {inspected: 2, defects: 1, rate: 50});
  assert.deepEqual(view.equipment.map(item => item.status), ["running", "stale", "none"]);
});

test("API 알람은 등급 변화와 시작 웨이퍼를 붙이고 1시간이 지난 해제 알람은 뺀다", () => {
  const old = {...api.alarms[0], alarm_id: "0", opened_at: "2026-12-23T08:00:00.000Z", cleared_at: "2026-12-23T08:30:00.000Z"};
  const {alarms} = wafer.fromApi({...api, alarms: [...api.alarms, old]}, now);
  assert.equal(alarms.length, 1);
  assert.equal(alarms[0].wafer_id, "L-02");
  assert.deepEqual(alarms[0].changes.map(change => change.level), [WARNING, DANGER]);
  // 연결된 검사가 화면 밖에 있으면 마지막 이상 판정만 보여 준다.
  const [outside] = wafer.fromApi({...api, history: []}, now).alarms;
  assert.equal(outside.wafer_id, null);
  assert.deepEqual(outside.changes.map(change => change.value), [786]);
});

test("5점 맵 예시의 평균과 편차를 계산하고 빠진 측정점은 판정에서 제외한다", () => {
  const sample = inspect("W-07", [775, 774, 777, 773, 776]);
  assert.deepEqual([sample.thickness_um, sample.ttv_um, sample.level], [775, 4, NORMAL]);
  const partial = {...api.history[1], points_um: [775, 774, null, 773, 776]};
  const row = wafer.fromApi({...api, history:[partial]}, now).trend[0];
  assert.equal(row.level, UNKNOWN);
  assert.equal(row.thickness_um, null);
  assert.equal(row.ttv_um, null);
});

test("선택한 검사에 저장된 기준 버전과 연마 압력은 최신 20장 밖에서도 유지된다", () => {
  const thresholds = [
    {...api.thresholds[1], threshold_id: "A", version: 1},
    {...api.thresholds[1], threshold_id: "B", version: 2, target: 780, effective_from: at("36:00")}
  ];
  const row = inspected("38:30", "03", [{...verdict("danger", "normal")[0], threshold_id: "A", version: 1}]);
  const history = [row, ...Array.from({length:20}, (_, i) => inspected("41:30", String(i + 4), []))];
  const view = wafer.fromApi({...api, thresholds, history}, now);
  assert.equal(view.inspections.length, 20);
  assert.equal(view.criteria.thickness_um.target, 780);
  assert.equal(view.trend[0].criteria.thickness_um.target, 775);
  assert.equal(view.trend[0].criteria.thickness_um.version, 1);
  assert.equal(view.trend[0].polish_pressure_kpa, 19.9);
  assert.equal(view.trend[0].level, DANGER);
});
