"use strict";

// 이온이 박힌 깊이를 보여 주는 개념도와 시연 데이터 (#38). 이온의 실제 분포는 추정하지 않는다.
const Implant = (() => {
  const SURFACE = 92, DEPTH = 62; // 목표 깊이를 그리는 높이(px)
  const legend = [["감광막 (가림막)", "#e59ab4"], ["실리콘", "#8a93bd"], ["넣은 이온", "#ffad42"]].map(([label, color], i) => `
    <g transform="translate(${[46, 184, 278][i]} 249)"><rect width="11" height="11" rx="2.5" y="-10" fill="${color}"/>
      <text x="18" fill="#d4cfe8" font-size="13">${label}</text></g>`).join("");
  const find = (row, metric) => row.inspections?.find(item => item.metric === metric);

  function render(row) {
    const depth = find(row, "implant_depth_nm");
    if (!Number.isFinite(depth?.value) || !Number.isFinite(depth.target) || depth.target <= 0) return "<p>주입 깊이 측정 대기</p>";
    // 숫자는 측정값 그대로, 그림은 과도한 축소·확대를 피하도록 비율을 제한한다.
    const y = SURFACE + DEPTH * Math.max(.6, Math.min(1.45, depth.value / depth.target));
    const goal = SURFACE + DEPTH;
    const ions = Array.from({length: 30}, (_, i) =>
      `<circle cx="${128 + i * 41 % 113}" cy="${(y + (i * 13 % 30 - 14.5) * .9).toFixed(1)}" r="3.4"/>`).join("");
    const beams = [136, 160, 184, 208, 232].map(x => `<path d="M${x} 14V72m-4-7 4 7 4-7"/>`).join("");
    const label = depth.value.toFixed(1) + " nm";
    return `<svg viewBox="0 0 430 265" role="img" aria-label="주입 깊이 ${label}, 목표 ${depth.target} nm" xmlns="http://www.w3.org/2000/svg">
      <defs><linearGradient id="imp-si" x2="0" y2="1"><stop stop-color="#5b6390"/><stop offset="1" stop-color="#30355a"/></linearGradient>
        <linearGradient id="imp-pr" x2="0" y2="1"><stop stop-color="#e59ab4"/><stop offset="1" stop-color="#8f4a68"/></linearGradient></defs>
      <rect x="30" y="${SURFACE}" width="308" height="130" fill="url(#imp-si)" stroke="#a9b2dd" stroke-opacity=".6"/>
      <rect x="30" y="56" width="88" height="36" fill="url(#imp-pr)" stroke="#ffc4d6" stroke-opacity=".7"/>
      <rect x="250" y="56" width="88" height="36" fill="url(#imp-pr)" stroke="#ffc4d6" stroke-opacity=".7"/>
      <g stroke="#ff8a5c" stroke-width="2" fill="none">${beams}</g>
      <g fill="#ffad42">${ions}</g>
      <path d="M30 ${goal}H338" stroke="#9cf5ed" stroke-width="1.6" stroke-dasharray="6 4"/>
      <text x="346" y="${goal + 5}" font-size="13" fill="#9cf5ed">목표 ${depth.target} nm</text>
      <path d="M272 ${SURFACE + 2}V${y}m-4-6 4 6 4-6" stroke="#fff" stroke-width="1.5" fill="none"/>
      <rect x="40" y="186" width="130" height="28" rx="7" fill="#352231" stroke="#ffd4a2"/>
      <text x="105" y="205" text-anchor="middle" font-size="15" font-weight="650" fill="#fff2d8">깊이 ${label}</text>
      ${legend}</svg>`;
  }

  const LIMITS = {target: 100, normal_limit: 5, warning_limit: 10};
  const level = value => {
    const gap = Math.abs(value - LIMITS.target);
    return gap <= LIMITS.normal_limit ? "normal" : gap <= LIMITS.warning_limit ? "warning" : "danger";
  };

  // [면저항, 주입 깊이, 주입량, 에너지]. DB에 이온주입 기록이 생기기 전까지 화면을 확인하는 값이다.
  function demo(now = Date.now()) {
    const readings = [[99.2, 100.8, 1, 30], [101.5, 99.1, .99, 30], [98.4, 101.6, 1.01, 30.2], [118.3, 100.4, .85, 30],
      [100.7, 98.8, 1, 29.8], [107.4, 100.9, .93, 30.1], [99.8, 101.2, 1, 30], [100.9, 87.6, 1, 26.3], [97.9, 99.5, 1.02, 30], [100.3, 100.2, 1, 30]];
    const history = [];
    const lots = readings.map(([resistance, depth, dose, energy], i) => {
      const start = now - (readings.length - i) * 75 * 60000;
      const stamp = seconds => new Date(start + seconds * 1000).toISOString();
      const run = {process: "implant", lot_id: "DEMO-" + String(i + 1).padStart(2, "0"), equipment_id: "IMP-DEMO", started_at: stamp(0)};
      for (let j = 0; j < 9; j++) {
        // 불량 LOT는 장비 조건이 도중에 벗어난다.
        const drift = j >= 4, wobble = Math.sin(j * 1.7 + i);
        history.push({...run, run_id: i, stage: "implant", measured_at: stamp(30 * j), elapsed_s: 30 * j,
          implant_dose_e15_cm2: Number(((drift ? dose : 1) + wobble * .004).toFixed(3)),
          implant_energy_kev: Number(((drift ? energy : 30) + wobble * .05).toFixed(2))});
      }
      const inspect = (metric, value, unit) =>
        ({metric, value, unit, limit_unit: unit, ...LIMITS, level: level(value), measured_at: stamp(270), version: 1});
      const inspections = [inspect("sheet_resistance_ohm_sq", resistance, "Ω/sq"), inspect("implant_depth_nm", depth, "nm")];
      const reasons = inspections.filter(item => item.level === "danger");
      return {...run, inspections, inspection: reasons[0] || inspections[0], reasons: reasons.length ? reasons : null,
        status: reasons.length ? "stopped" : "passed", stopped_at: reasons.length ? stamp(270) : null};
    });
    return {lots, history};
  }

  return {render, demo};
})();
if (typeof module !== "undefined") module.exports = Implant;
