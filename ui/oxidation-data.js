"use strict";

// 확산로 한 배치 안의 세 웨이퍼와 유지 구간의 장비 신호를 함께 읽는다.
const OxidationData = (() => {
  const locations = ["inlet", "middle", "outlet"];
  const metrics = ["oxide_thickness_nm", "furnace_temp_c", "nonuniformity_pct"];
  const levels = ["normal", "warning", "danger", "pending"];
  const rank = level => levels.includes(level) ? levels.indexOf(level) : 3;
  const numeric = value => Number.isFinite(value) ? value : null;
  const round = value => Math.round(value * 100) / 100;
  const assessment = (item, metric) => item?.assessments?.find(a => a.metric === metric);

  // 기준이 변경된 뒤에도 저장된 판정과 당시 버전을 표시한다. 아직 판정이
  // 없을 때는 측정 시각이 아니라 배치 시작 시각을 기준으로 삼는다.
  function ruleFor(metric, criteria, items) {
    const saved = items.map(item => assessment(item, metric)).find(Boolean);
    const matching = criteria.filter(c => c.metric === metric);
    if (saved?.threshold_id != null) {
      const exact = matching.find(c => String(c.threshold_id) === String(saved.threshold_id));
      if (exact || matching.some(c => c.threshold_id != null)) return exact ?? null;
    }
    if (saved?.version != null) return matching.find(c => c.version === saved.version) ?? null;
    const start = Date.parse(items[0].started_at);
    return matching.find(c => Date.parse(c.effective_from) <= start) ?? null;
  }

  function summarize(items, criteria) {
    items.sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at));
    const last = items.at(-1);
    const rules = Object.fromEntries(metrics.map(key => [key, ruleFor(key, criteria, items)]));
    const signals = items.filter(s => ["heat", "hold", "cool"].includes(s.stage)).map(s => ({
      at: s.measured_at, stage: s.stage, elapsed: s.elapsed_s, temp: numeric(s.furnace_temp_c),
      flow: numeric(s.gas_flow_slm), level: assessment(s, "furnace_temp_c")?.level ?? "pending"
    }));
    const hold = signals.filter(s => s.stage === "hold");
    const peak = hold.filter(s => s.temp != null).reduce((a, s) => !a || s.temp > a.temp ? s : a, null);
    const gas = hold.map(s => s.flow).filter(Number.isFinite);

    const measurements = items.filter(s => s.stage === "oxide");
    const positions = {};
    for (const key of locations) {
      const matches = measurements.filter(s => s.position === key);
      const point = matches.length === 1 ? matches[0] : null;
      const waferId = point?.wafer_id ?? null;
      const unique = waferId && !measurements.some(s => s !== point && s.wafer_id === waferId);
      const value = unique && point.oxide_thickness_nm > 0 ? numeric(point.oxide_thickness_nm) : null;
      const level = value == null ? "pending" : assessment(point, "oxide_thickness_nm")?.level ?? "pending";
      positions[key] = {value, level, waferId};
    }
    // 세 장의 검사가 다 모이기 전에는 유효한 위치만 보여 주고 비균일도는 비워 둔다.
    const allMeasured = locations.every(key => positions[key].value != null);
    const uniformity = items.find(item => item.stage === "uniformity");
    const spread = allMeasured ? numeric(uniformity?.nonuniformity_pct) : null;
    const done = spread != null ? uniformity.measured_at : null;
    const ratings = {
      furnace_temp_c: rank(peak?.level),
      inlet_nm: rank(positions.inlet.level),
      oxide_thickness_nm: rank(positions.middle.level),
      outlet_nm: rank(positions.outlet.level),
      nonuniformity_pct: spread == null ? 3 : rank(assessment(uniformity, "nonuniformity_pct")?.level)
    };
    // 최고 온도가 정상이더라도 유지 구간 중 하한을 벗어난 신호가 있을 수 있다.
    const states = [...Object.values(ratings), ...hold.map(s => rank(s.level))];
    const complete = Boolean(done && peak);
    const level = [2, 1, 3].find(n => states.includes(n)) ?? 0;
    return {
      batchId: last.batch_id, method: last.method, lotId: measurements.find(m => m.lot_id)?.lot_id ?? null,
      started: last.started_at, done, at: new Date(done ?? last.measured_at), stage: done ? "uniformity" : last.stage,
      positions, signals, rules, complete, level, levels: ratings,
      furnace_temp_c: peak?.temp ?? null, gas_flow_slm: gas.length ? round(gas.reduce((a, b) => a + b) / gas.length) : null,
      inlet_nm: positions.inlet.value, oxide_thickness_nm: positions.middle.value, outlet_nm: positions.outlet.value,
      nonuniformity_pct: spread == null ? null : round(spread)
    };
  }

  function rows(items, thresholds, furnace, method) {
    const matches = row => row.equipment_id === furnace && row.method === method;
    const criteria = thresholds.filter(matches).sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from));
    const groups = new Map();
    const seen = new Set();
    for (const item of items) {
      if (!matches(item) || !item.batch_id || !Number.isFinite(Date.parse(item.measured_at))) continue;
      if (item.measurement_id != null) {
        if (seen.has(item.measurement_id)) continue;
        seen.add(item.measurement_id);
      }
      if (!groups.has(item.batch_id)) groups.set(item.batch_id, []);
      groups.get(item.batch_id).push(item);
    }
    return [...groups.values()].map(group => summarize(group, criteria)).sort((a, b) => a.at - b.at);
  }

  // 파일 시연용. docs/process-criteria.md의 시연 기준으로만 가상 판정을 만든다.
  function sample(furnace, method, now = Date.now(), anchor = now) {
    const target = method === "wet" ? 500 : 100;
    const base = {equipment_id: furnace, method, version: 1};
    const rules = [
      {...base, metric: "oxide_thickness_nm", unit: "nm", target, limit_unit: "%", normal_limit: 3, warning_limit: 5},
      {...base, metric: "furnace_temp_c", unit: "°C", target: 1000, limit_unit: "°C", normal_limit: 5, warning_limit: 10},
      {...base, metric: "nonuniformity_pct", unit: "%", target: null, limit_unit: "%", normal_limit: 2, warning_limit: 4}
    ];
    const judge = (index, value) => {
      const rule = rules[index];
      const d = Math.abs(value - (rule.target ?? 0)) * (index === 0 ? 100 / target : 1);
      return [{metric: rule.metric, version: 1, level: d <= rule.normal_limit ? "normal" : d <= rule.warning_limit ? "warning" : "danger"}];
    };
    const interval = 30 * 60 * 1000;
    const shift = method === "wet" ? interval / 2 : 0;
    const last = Math.floor((now - 570000 - shift) / interval) * interval + shift;
    const first = Math.floor((anchor - 570000 - shift) / interval) * interval + shift;
    const history = [];
    for (let i = 0; i < 72; i++) {
      const start = last - i * interval;
      const stamp = new Date(start + 9 * 3600000).toISOString().replace(/\D/g, "").slice(0, 12);
      const batch_id = `OX10-${furnace}-${stamp}`;
      const point = (stage, elapsed) => ({batch_id, equipment_id: furnace, method, stage,
        started_at: new Date(start).toISOString(), measured_at: new Date(start + elapsed * 1000).toISOString()});
      const t = (first - start) / interval + (furnace === "FUR-01" ? 0 : 9) + (method === "wet" ? 5 : 0);
      const center = 100 + 2.1 * Math.cos(t / 3) + 1.1 * Math.sin(t * 1.7) - (t % 23 === 7 ? 5 : 0);
      const values = ([[101, 104, 103], [100.5, 101.5, 99.5], [99.4, 100.4, 101.4]][t] ??
        [center + Math.sin(t) * 2.5, center, center + Math.cos(t) * 2.5]).map(v => round(v * target / 100));
      const peak = round(1002 + 3 * Math.sin(t / 4) + (t % 19 === 6 ? 10 : 0));
      for (let elapsed = 0; elapsed <= 540; elapsed += 30) {
        const stage = elapsed < 60 ? "heat" : elapsed <= 390 ? "hold" : "cool";
        const temp = stage === "hold" ? peak - Math.abs(elapsed - 300) / 120
          : stage === "heat" ? 720 + 4 * elapsed : 1000 - (elapsed - 390) * 1.6;
        const flow = 8.1 + Math.sin(t * .8) + .15 * Math.sin((elapsed - 60) / 180 * Math.PI + t);
        history.push({...point(stage, elapsed), elapsed_s: elapsed, furnace_temp_c: temp,
          gas_flow_slm: stage === "hold" ? round(flow) : 0,
          assessments: stage === "hold" ? judge(1, temp) : []});
      }
      values.forEach((value, j) => history.push({...point("oxide", 570), position: locations[j],
        wafer_id: `${batch_id}-0${j + 1}`, oxide_thickness_nm: value, assessments: judge(0, value)}));
      const mean = values.reduce((a, b) => a + b) / 3;
      const spread = (Math.max(...values) - Math.min(...values)) * 100 / (2 * mean);
      history.push({...point("uniformity", 570), nonuniformity_pct: spread, assessments: judge(2, spread)});
    }
    return rows(history, rules, furnace, method);
  }

  return {rows, sample};
})();

if (typeof module !== "undefined") module.exports = OxidationData;
