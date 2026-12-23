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
