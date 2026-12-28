"use strict";

// 웨이퍼 제조(공정 1)의 API 응답 변환과, 파일로 직접 열었을 때 쓰는 예시 데이터.
// DB 값은 저장된 판정을 그대로 쓰고, 아래 판정 규칙은 예시 데이터에만 적용한다.
// 기준: docs/process-criteria.md. 숫자는 모두 가상 시연용이다.
// 브라우저에서는 WaferData로, 테스트에서는 require로 사용한다.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WaferData = factory();
})(typeof self === "undefined" ? this : self, function () {
  const STEP = 30000;
  const WINDOW = 20; // 한 화면에 보여 줄 검사 수
  const TREND_WINDOW = 120; // 분석 차트는 최근 120장. 기간은 실제 검사 시각으로 계산한다.
  // 등급 번호는 공통 화면(script.js)의 names 순서와 같다.
  const NORMAL = 0, WARNING = 1, DANGER = 2, UNKNOWN = 3;

  const sampleCriteria = {
    thickness_um: {target: 775, normal: 5, warning: 10},
    ttv_um: {target: 0, normal: 4, warning: 6}
  };

  // 부동소수점 오차 때문에 경계값이 높은 등급으로 넘어가지 않게 한다.
  const clean = n => Math.round(n * 1e6) / 1e6;
  const hasFive = points => Array.isArray(points) && points.length === 5 &&
    points.every(p => Number.isFinite(p) && p > 0);

  function judge(value, limit) {
    if (!Number.isFinite(value) || !limit) return UNKNOWN;
    const distance = clean(Math.abs(value - limit.target));
    return distance <= limit.normal ? NORMAL : distance <= limit.warning ? WARNING : DANGER;
  }

  // 요약 우선순위: 위험 → 주의 → 판정 대기 → 정상
  const worst = levels => [DANGER, WARNING, UNKNOWN].find(level => levels.includes(level)) ?? NORMAL;

  function evaluate(inspection, criteria) {
    const points = inspection.points_um;
    const complete = hasFive(points);
    const thickness_um = complete ? clean(points.reduce((a, b) => a + b, 0) / 5) : null;
    const ttv_um = complete ? clean(Math.max(...points) - Math.min(...points)) : null;
    const levels = {
      thickness_um: judge(thickness_um, criteria.thickness_um),
      ttv_um: judge(ttv_um, criteria.ttv_um)
    };
    return {...inspection, criteria, complete, thickness_um, ttv_um, levels, level: worst(Object.values(levels))};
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

  // ---- API 응답 변환 ----
  const MINUTE = 60000;
  const PERIOD = 60 * MINUTE; // 불량률과 알람을 보여 줄 기간
  const LEVELS = {normal: NORMAL, warning: WARNING, danger: DANGER, pending: UNKNOWN};
  const STAGES = {"SAW-01": "절단", "POL-01": "연마", "INS-01": "검사"};
  const ITEMS = ["thickness_um", "ttv_um"];
  const ms = at => Date.parse(at);

  // 이력 API의 연마 행에는 웨이퍼 번호가 없다. 같은 LOT에서 검사 직전 3분 안에 끝난 작업을 연결한다.
  // 웨이퍼를 3분에 한 장씩 처리하므로 앞 장의 연마는 이 범위에 들지 않는다.
  function findPolish(inspection, polish) {
    const age = row => ms(inspection.measured_at) - ms(row.measured_at);
    const near = polish.filter(row => row.lot_id === inspection.lot_id && age(row) > 0 && age(row) < 3 * MINUTE)
      .sort((a, b) => age(a) - age(b));
    const run = near.filter(row => row.run_id === near[0].run_id);
    const values = run.map(row => row.polish_pressure_kpa).filter(Number.isFinite);
    return {
      polisher_id: near[0]?.equipment_id ?? null, polished_at: near[0]?.measured_at ?? null, polish_count: values.length,
      polish_pressure_kpa: values.length ? clean(values.reduce((a, b) => a + b, 0) / values.length) : null
    };
  }

  // 검사 결과에 저장된 기준을 우선한다. 연결 정보가 없을 때만 당시 유효한 기준을 찾는다.
  function criteriaAt(thresholds, at, assessments = []) {
    return Object.fromEntries(ITEMS.map(metric => {
      const saved = assessments.find(a => a.metric === metric);
      const rule = thresholds.filter(t => {
        if (t.metric !== metric) return false;
        if (saved?.threshold_id != null) return String(t.threshold_id) === String(saved.threshold_id);
        if (saved?.version != null) return t.version === saved.version;
        return ms(t.effective_from) <= at;
      }).sort((a, b) => ms(b.effective_from) - ms(a.effective_from))[0];
      const limit = rule && {target: rule.target ?? 0, normal: rule.normal_limit, warning: rule.warning_limit};
      if (rule?.version != null) limit.version = rule.version;
      return [metric, limit];
    }));
  }

  // DB에 가동 상태 열이 없어 마지막 신호와 작업 종료 여부로 추정한다. 고장 여부는 알 수 없다.
  function equipmentState({equipment_id: id, name}, latest, now) {
    const last = latest.find(item => item.equipment_id === id);
    const signals = [["와이어 속도", "wire_speed_m_s", "m/s"], ["이송 속도", "feed_mm_min", "mm/min"],
      ["압력", "polish_pressure_kpa", "kPa"], ["두께", "thickness_um", "µm"]];
    const status = !last ? "none" : now - ms(last.measured_at) > 10 * MINUTE ? "stale" : last.ended_at ? "idle" : "running";
    return {id, name, stage: STAGES[id] ?? (last?.stage === "inspect" ? "검사" : "단계 미등록"), status, last_at: last?.measured_at ?? null,
      readings: signals.filter(([, key]) => Number.isFinite(last?.[key])).map(([label, key, unit]) => ({label, value: clean(last[key]), unit}))};
  }

  function fromApi({equipment, latest, thresholds, history, polish, alarms, quality}, now = Date.now()) {
    const trend = history.filter(row => row.stage === "inspect").map(row => {
      const pointsValid = hasFive(row.points_um);
      const assessments = row.assessments ?? [];
      const levels = Object.fromEntries(ITEMS.map(metric =>
        [metric, pointsValid && Number.isFinite(row[metric])
          ? LEVELS[assessments.find(a => a.metric === metric)?.level] ?? UNKNOWN : UNKNOWN]));
      const criteria = criteriaAt(thresholds, ms(row.measured_at), assessments);
      return {...row, ...findPolish(row, polish), assessments, criteria, levels, level: worst(Object.values(levels)),
        complete: !Object.values(levels).includes(UNKNOWN),
        thickness_um: pointsValid ? row.thickness_um : null, ttv_um: pointsValid ? row.ttv_um : null};
    }).sort((a, b) => ms(a.measured_at) - ms(b.measured_at));
    const inspections = trend.slice(-WINDOW);

    const recent = alarms.filter(a => ITEMS.includes(a.metric) && (!a.cleared_at || ms(a.cleared_at) >= now - PERIOD));
    return {
      period: "최근 1시간",
      criteria: criteriaAt(thresholds, now),
      equipment: equipment.map(item => equipmentState(item, latest, now)),
      inspections, trend,
      alarms: recent.map(alarm => {
        // 같은 알람에 연결된 판정에서 등급이 바뀐 시점만 남긴다.
        const linked = inspections.flatMap(row => row.assessments.filter(a => a.alarm_id === alarm.alarm_id)
          .map(a => ({level: LEVELS[a.level], value: a.value, at: row.measured_at, wafer_id: row.wafer_id})));
        const changes = linked.filter((change, i) => change.level !== linked[i - 1]?.level);
        const level = LEVELS[alarm.level] ?? UNKNOWN;
        return {equipment_id: alarm.equipment_id, item: alarm.metric, level, value: alarm.value,
          wafer_id: linked[0]?.at === alarm.opened_at ? linked[0].wafer_id : null,
          started_at: alarm.opened_at, ended_at: alarm.cleared_at,
          changes: changes.length ? changes : [{level, value: alarm.value, at: alarm.measured_at}]};
      }),
      quality: {inspected: quality.inspected, defects: quality.defective, rate: quality.defect_rate_pct}
    };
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
      equipment_id: "INS-01", polisher_id: "POL-01", polish_count: 1, measured_at: iso(slot), points_um: points,
      polished_at: iso(slot - POLISH_LEAD), polish_pressure_kpa: pressure(slot - POLISH_LEAD)};
  }

  function createSample(now = Date.now()) {
    const last = Math.floor(now / STEP);
    const trend = Array.from({length: TREND_WINDOW}, (_, i) =>
      evaluate(sampleInspection(last - TREND_WINDOW + 1 + i), sampleCriteria));
    // 화면 구간 직전에 시작된 알람의 발생 시각도 맞도록 두 배 구간을 판정한다.
    const history = trend.slice(-WINDOW * 2);
    return {
      criteria: sampleCriteria,
      period: "최근 20분",
      equipment: [
        {id: "SAW-01", name: "절단기", readings: [
          {label: "와이어 속도", value: round(15 + noise(last, 5) * .3, 1), unit: "m/s"},
          {label: "이송 속도", value: round(.4 + noise(last, 6) * .02, 2), unit: "mm/min"}]},
        {id: "POL-01", name: "연마기", readings: [{label: "압력", value: pressure(last), unit: "kPa"}]},
        {id: "INS-01", name: "두께 검사기", readings: [{label: "두께", value: history.at(-1).thickness_um ?? "—", unit: "µm"}]}
      ].map(item => ({...item, stage: STAGES[item.id], status: "running", last_at: iso(last)})),
      inspections: history.slice(-WINDOW), trend,
      alarms: deriveAlarms(history),
      quality: defectRate(trend)
    };
  }

  return {WINDOW, TREND_WINDOW, PERIOD, judge, evaluate, defectRate, deriveAlarms, fromApi, createSample, sampleCriteria};
});
