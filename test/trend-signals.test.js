const {test} = require("node:test");
const assert = require("node:assert/strict");
const {detect} = require("../ui/trend-signals");
const {parseQuery, readProcessData} = require("../lib/process-data");

function lots(values) {
  return values.map((value, i) => ({
    process:"deposition", lot_id:"LOT-" + i, equipment_id:"DEP-01", status:"passed",
    inspection:{metric:"film_thickness_nm", value, unit:"nm", limit_unit:"nm", level:"normal", version:1,
      target:500, normal_limit:15, warning_limit:30, measured_at:new Date(Date.UTC(2026, 11, 29, i)).toISOString()}
  }));
}

test("실제 측정 시각 순으로 6회 상승과 평균 이탈을 함께 표시하고 입력 판정은 유지한다", () => {
  const rows = lots([501,503,506,508,511,513]).reverse();
  const before = structuredClone(rows);
  const [signal, ...rest] = detect(rows);
  assert.equal(signal.direction, "up");
  assert.equal(signal.average, 508.2);
  assert.equal(signal.limit, 7.5);
  assert.match(signal.reason, /막 두께 6회 연속 상승.*508\.2 nm.*8\.2 nm 높음/);
  assert.ok(rest.every(s => s === null));
  assert.deepEqual(rows, before);
});

test("6개 검사값이 엄격하게 오르거나 내려야 추세로 보고 동률이나 등락은 제외한다", () => {
  const signals = values => detect(lots(values)).at(-1);
  assert.equal(signals([497,498,499,500,501]), null);
  assert.equal(signals([497,498,499,500,501,502]).direction, "up");
  assert.equal(signals([502,501,500,499,498,497]).direction, "down");
  assert.equal(signals([501,502,500,500,499,497]), null);
  assert.equal(signals([497,503,498,501,499,501]), null);
  assert.equal(signals([497,498,499,500,501,502,500]), null);
});

test("정상 범위 절반을 넘은 경우만 최근 5회 평균으로 감지한다", () => {
  const repeated = (v, n = 5) => detect(lots(Array(n).fill(v))).at(-1);
  assert.equal(repeated(510, 4), null);
  for (const value of [492.5,507.5]) assert.equal(repeated(value), null);
  assert.equal(repeated(507.51).direction, null);
  assert.match(repeated(492.49).reason, /7\.51 nm 낮음/);
  assert.equal(detect(lots([501,509,509,509,509,509])).at(-1).average, 509);
});

test("LOT 목록은 증착 검사에만 추세 정보를 추가하고 단건 추적과 저장된 상태는 유지한다", async () => {
  const rows = lots([501,503,506,508,511,513]).reverse();
  rows.splice(1, 0, {process:"etch", lot_id:"LOT-5", status:"passed"});
  const before = structuredClone(rows);
  const db = {query:async () => ({rows})};
  const list = await readProcessData(db, parseQuery({view:"lots", limit:"500"}));
  assert.equal(list[0].trend_signal.direction, "up");
  assert.equal(list[0].inspection.level, "normal");
  assert.equal(list[0].status, "passed");
  assert.equal(list[1].trend_signal, undefined);
  assert.equal(list[2].trend_signal, null);
  assert.deepEqual(await readProcessData(db, parseQuery({view:"lots", lot_id:"LOT-5"})), before);
  assert.deepEqual(rows, before);
});

test("위험과 미검사는 건너뛰고 설비·공정·항목·적용 기준이 다른 값은 합치지 않는다", () => {
  const rows = lots([497,498,535,499,500,501,502]);
  rows[2].inspection.level = "danger";
  rows[2].status = "stopped";
  rows[6].inspection.level = "warning";
  const pending = {...rows[2], inspection:null};
  const missing = {...rows[2], inspection:{metric:"film_thickness_nm", measured_at:rows[2].inspection.measured_at, level:"pending"}};
  const signals = detect([pending, ...rows.slice(0,3), missing, ...rows.slice(3)]);
  assert.equal(signals[0], null);
  assert.equal(signals[3], null);
  assert.equal(signals[4], null);
  assert.equal(signals.at(-1).direction, "up");

  for (const changes of [{equipment_id:"DEP-02"}, {process:"cmp"}, {inspection:{metric:"depth_nm"}},
    {inspection:{version:2}}, {inspection:{target:510}}, {inspection:{measured_at:null}}]) {
    const separate = lots([497,498,499,500,501,502]);
    separate[2] = changes.inspection
      ? {...separate[2], inspection:{...separate[2].inspection, ...changes.inspection}}
      : {...separate[2], ...changes};
    assert.ok(detect(separate).every(s => s === null));
  }
});
