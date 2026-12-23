"use strict";

// 웨이퍼 제조(공정 1)의 판정 규칙과 예시 데이터.
// 기준: docs/process-criteria.md (이슈 #5). 숫자는 모두 가상 시연용이다.
// 브라우저에서는 window.WaferData로, 테스트에서는 require로 사용한다.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaferData = factory();
})(typeof self === "undefined" ? this : self, function () {
  const STEP = 30000;
  const WINDOW = 40; // 화면에 보여 줄 검사 수. 30초 간격이므로 20분이다.

  const sampleCriteria = {
    thickness: {target: 775, normal: 5, warning: 10, unit: "µm"},
    ttv: {target: 0, normal: 4, warning: 6, unit: "µm"}
  };

  // 부동소수점 오차 때문에 경계값이 높은 등급으로 넘어가지 않게 한다.
  const clean = n => Math.round(n * 1e6) / 1e6;

  function judge(value, limit) {
    if (!Number.isFinite(value) || !limit) return "unknown";
    const distance = clean(Math.abs(value - limit.target));
    return distance <= limit.normal ? "normal" : distance <= limit.warning ? "warning" : "danger";
  }

  // 요약 우선순위: 위험 → 주의 → 판정 대기 → 정상
  const worst = levels => ["danger", "warning", "unknown"].find(l => levels.includes(l)) ?? "normal";

  function evaluate(inspection, criteria) {
    const points = inspection.points_um;
    const complete = Array.isArray(points) && points.length === 5 &&
      points.every(p => Number.isFinite(p) && p > 0);
    const thickness = complete ? clean(points.reduce((a, b) => a + b, 0) / 5) : null;
    const ttv = complete ? clean(Math.max(...points) - Math.min(...points)) : null;
    const levels = {thickness: judge(thickness, criteria.thickness), ttv: judge(ttv, criteria.ttv)};
    return {...inspection, complete, thickness, ttv, levels, level: worst(Object.values(levels))};
  }

  // 여러 항목을 벗어나도 웨이퍼 한 장은 한 번만 센다.
  function defectRate(rows) {
    const wafers = new Map();
    for (const row of rows) {
      if (row.complete) wafers.set(row.wafer_id, wafers.get(row.wafer_id) || row.level === "danger");
    }
    const defects = [...wafers.values()].filter(Boolean).length;
    return {inspected: wafers.size, defects, rate: wafers.size ? defects / wafers.size * 100 : null};
  }

  // 같은 이상이 이어지면 알람은 하나다. 판정 대기는 알람을 해제하지 않는다.
  function deriveAlarms(rows) {
    const active = new Map();
    const alarms = [];
    for (const row of rows) {
      for (const item of ["thickness", "ttv"]) {
        const level = row.levels[item];
        if (level === "unknown") continue;
        const key = `${row.equipment_id}:${item}`;
        const open = active.get(key);
        if (level === "normal") {
          if (open) open.ended_at = row.measured_at;
          active.delete(key);
        } else if (open) {
          if (open.level !== level) {
            open.level = level;
            open.changes.push({level, value: row[item], at: row.measured_at});
          }
        } else {
          const alarm = {equipment_id: row.equipment_id, wafer_id: row.wafer_id, item, level,
            value: row[item], started_at: row.measured_at, ended_at: null,
            changes: [{level, value: row[item], at: row.measured_at}]};
          active.set(key, alarm);
          alarms.unshift(alarm);
        }
      }
    }
    return alarms;
  }

  // ---- 예시 데이터: 같은 시각이면 항상 같은 값이 나온다 ----
  function noise(slot, salt) {
    const x = Math.sin(slot * 12.9898 + salt * 78.233) * 43758.5453;
    return (x - Math.floor(x)) * 2 - 1;
  }
  const round = (n, digits) => Number(n.toFixed(digits));

  // 20분마다 반복되는 이상 상황. 연마 압력이 먼저 흔들리고 2분 뒤 검사에서 TTV가 커진다.
  const pressureShift = {10: 1.2, 11: 2.4, 12: 3.6, 13: 4, 14: 3.2, 15: 1.4};
  const ttvPlan = {14: 4.6, 15: 5.4, 16: 6.6, 17: 7.4, 18: 6.8, 19: 5};
  const shiftPlan = {28: 6.4, 29: 8, 30: 11, 31: 7.2};

  function sampleInspection(slot) {
    const phase = slot % WINDOW;
    const spread = ttvPlan[phase] ?? 2.4 + noise(slot, 1) * .9;
    const center = 775 + (shiftPlan[phase] ?? noise(slot, 2) * 1.8);
    const points = [0, .5, -.5, noise(slot, 3) * .35, noise(slot, 4) * .35]
      .map(ratio => round(center + spread * ratio, 1));
    if (phase === 35) points[4] = null; // 측정점 누락 → 판정 대기
    const lot = `LOT-${String(Math.floor(slot / 25) % 10000).padStart(4, "0")}`;
    return {lot_id: lot, wafer_id: `${lot}-W${String(slot % 25 + 1).padStart(2, "0")}`,
      equipment_id: "IN-01", polisher_id: "PL-01", saw_id: "WS-01",
      polished_at: new Date((slot - 4) * STEP).toISOString(),
      measured_at: new Date(slot * STEP).toISOString(), points_um: points};
  }

  function sampleSignal(slot) {
    return {measured_at: new Date(slot * STEP).toISOString(),
      wire_speed_m_s: round(15 + noise(slot, 5) * .3, 1),
      feed_mm_min: round(.4 + noise(slot, 6) * .02, 2),
      polish_pressure_kpa: round(20 + (pressureShift[slot % WINDOW] ?? 0) + noise(slot, 7) * .5, 1)};
  }

  function createSample(now = Date.now()) {
    const last = Math.floor(now / STEP);
    const slots = count => Array.from({length: count}, (_, i) => last - count + 1 + i);
    // 화면 구간 직전에 시작된 알람의 발생 시각도 맞도록 두 배 구간을 판정한다.
    const history = slots(WINDOW * 2).map(sampleInspection);
    const signals = slots(WINDOW).map(sampleSignal);
    const signal = signals.at(-1);
    return {
      source: "sample",
      criteria: sampleCriteria,
      equipment: [
        {id: "CG-01", name: "단결정 성장로", stage: "잉곳 성장", status: "running", readings: []},
        {id: "WS-01", name: "와이어 쏘", stage: "절단", status: "running", readings: [
          {label: "와이어 속도", value: signal.wire_speed_m_s, unit: "m/s"},
          {label: "이송 속도", value: signal.feed_mm_min, unit: "mm/min"}]},
        {id: "PL-01", name: "연마 장비", stage: "연마", status: "running", readings: [
          {label: "연마 압력", value: signal.polish_pressure_kpa, unit: "kPa"}]},
        {id: "CL-01", name: "세정 장비", stage: "세정", status: "idle", readings: []},
        {id: "IN-01", name: "검사 장비", stage: "검사", status: "running", readings: []}
      ],
      signals,
      inspections: history.slice(-WINDOW),
      alarms: deriveAlarms(history.map(row => evaluate(row, sampleCriteria)))
    };
  }

  // 조회 API(#3)가 준비되면 이 함수만 fetch로 바꾼다. 반환 모양은 createSample과 같다.
  // 실제 DB 응답은 source가 "supabase"여야 화면에서 예시 데이터와 구분된다.
  async function load() {
    return createSample();
  }

  return {judge, evaluate, defectRate, deriveAlarms, createSample, load, sampleCriteria};
});
