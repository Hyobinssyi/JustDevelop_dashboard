"use strict";

// 웨이퍼 제조(공정 1)의 판정 규칙과 예시 데이터.
// 기준: docs/process-criteria.md. 숫자는 모두 가상 시연용이다.
// 브라우저에서는 WaferData로, 테스트에서는 require로 사용한다.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaferData = factory();
})(typeof self === "undefined" ? this : self, function () {
  const STEP = 30000;
  const WINDOW = 20; // 한 화면에 보여 줄 검사 수. 30초 간격이므로 10분이다.
  // 등급 번호는 공통 화면(script.js)의 names 순서와 같다.
  const NORMAL = 0, WARNING = 1, DANGER = 2, UNKNOWN = 3;

  const sampleCriteria = {
    thickness_um: {target: 775, normal: 5, warning: 10},
    ttv_um: {target: 0, normal: 4, warning: 6}
  };

  // 부동소수점 오차 때문에 경계값이 높은 등급으로 넘어가지 않게 한다.
  const clean = n => Math.round(n * 1e6) / 1e6;

  function judge(value, limit) {
    if (!Number.isFinite(value) || !limit) return UNKNOWN;
    const distance = clean(Math.abs(value - limit.target));
    return distance <= limit.normal ? NORMAL : distance <= limit.warning ? WARNING : DANGER;
  }

  // 요약 우선순위: 위험 → 주의 → 판정 대기 → 정상
  const worst = levels => [DANGER, WARNING, UNKNOWN].find(level => levels.includes(level)) ?? NORMAL;

  function evaluate(inspection, criteria) {
    const points = inspection.points_um;
    const complete = Array.isArray(points) && points.length === 5 &&
      points.every(p => Number.isFinite(p) && p > 0);
    const thickness_um = complete ? clean(points.reduce((a, b) => a + b, 0) / 5) : null;
    const ttv_um = complete ? clean(Math.max(...points) - Math.min(...points)) : null;
    const levels = {
      thickness_um: judge(thickness_um, criteria.thickness_um),
      ttv_um: judge(ttv_um, criteria.ttv_um)
    };
    return {...inspection, complete, thickness_um, ttv_um, levels, level: worst(Object.values(levels))};
  }

  // 여러 항목을 벗어나도 웨이퍼 한 장은 한 번만 센다.
  function defectRate(rows) {
    const wafers = new Map();
    for (const row of rows) {
      if (row.complete) wafers.set(row.wafer_id, wafers.get(row.wafer_id) || row.level === DANGER);
    }
    const defects = [...wafers.values()].filter(Boolean).length;
    return {inspected: wafers.size, defects, rate: wafers.size ? defects / wafers.size * 100 : null};
  }

  // 같은 이상이 이어지면 알람은 하나다. 판정 대기는 알람을 해제하지 않는다.
  function deriveAlarms(rows) {
    const active = new Map();
    const alarms = [];
    for (const row of rows) {
      for (const [item, level] of Object.entries(row.levels)) {
        if (level === UNKNOWN) continue;
        const key = `${row.equipment_id}:${item}`;
        const open = active.get(key);
        const change = {level, value: row[item], at: row.measured_at};
        if (level === NORMAL) {
          if (open) open.ended_at = row.measured_at;
          active.delete(key);
        } else if (!open) {
          const alarm = {equipment_id: row.equipment_id, wafer_id: row.wafer_id, item, level,
            started_at: row.measured_at, ended_at: null, changes: [change]};
          active.set(key, alarm);
          alarms.unshift(alarm);
        } else if (open.level !== level) {
          open.level = level;
          open.changes.push(change);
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
  const iso = slot => new Date(slot * STEP).toISOString();

  // 10분마다 반복되는 이상 상황. 연마 압력이 먼저 흔들리고 2분(4회) 뒤 검사에서 TTV가 커진다.
  const POLISH_LEAD = 4;
  const pressurePlan = {1: 1.2, 2: 2.4, 3: 3.4, 4: 4.2, 5: 1.6};
  const ttvPlan = {5: 4.6, 6: 5.4, 7: 5.8, 8: 7.4, 9: 5};
  const thicknessPlan = {13: 6.4, 14: 11, 15: 7.2};
  const MISSING = 18;

  const pressure = slot => round(20 + (pressurePlan[slot % WINDOW] ?? 0) + noise(slot, 7) * .5, 1);

  function sampleInspection(slot) {
    const phase = slot % WINDOW;
    const spread = ttvPlan[phase] ?? 2.4 + noise(slot, 1) * .9;
    const center = 775 + (thicknessPlan[phase] ?? 1.7 * Math.sin(phase * 2.1));
    const side = noise(slot, 3) * .35;
    const points = [0, .5, -.5, side, -side].map(ratio => round(center + spread * ratio, 1));
    if (phase === MISSING) points[4] = null; // 측정점 누락 → 판정 대기
    const lot_id = `LOT-${String(Math.floor(slot / 25) % 10000).padStart(4, "0")}`;
    return {lot_id, wafer_id: `${lot_id}-W${String(slot % 25 + 1).padStart(2, "0")}`,
      equipment_id: "IN-01", polisher_id: "PL-01", measured_at: iso(slot), points_um: points,
      polished_at: iso(slot - POLISH_LEAD), polish_pressure_kpa: pressure(slot - POLISH_LEAD)};
  }

  function createSample(now = Date.now()) {
    const last = Math.floor(now / STEP);
    // 화면 구간 직전에 시작된 알람의 발생 시각도 맞도록 두 배 구간을 판정한다.
    const history = Array.from({length: WINDOW * 2}, (_, i) =>
      evaluate(sampleInspection(last - WINDOW * 2 + 1 + i), sampleCriteria));
    return {
      criteria: sampleCriteria,
      equipment: [
        {id: "CG-01", name: "단결정 성장로", stage: "잉곳 성장", status: "running", readings: []},
        {id: "WS-01", name: "와이어 쏘", stage: "절단", status: "running", readings: [
          {label: "와이어 속도", value: round(15 + noise(last, 5) * .3, 1), unit: "m/s"},
          {label: "이송 속도", value: round(.4 + noise(last, 6) * .02, 2), unit: "mm/min"}]},
        {id: "PL-01", name: "연마 장비", stage: "연마", status: "running", readings: [
          {label: "현재 압력", value: pressure(last), unit: "kPa"}]},
        {id: "CL-01", name: "세정 장비", stage: "세정", status: "idle", readings: []},
        {id: "IN-01", name: "검사 장비", stage: "검사", status: "running", readings: []}
      ],
      inspections: history.slice(-WINDOW),
      alarms: deriveAlarms(history)
    };
  }

  return {judge, evaluate, defectRate, deriveAlarms, createSample, sampleCriteria};
});
