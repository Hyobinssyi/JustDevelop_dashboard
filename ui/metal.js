"use strict";

// 금속 배선 단면의 배치와 끊김·붙음 위치는 이해를 돕는 예시다.
const Metal = (() => {
  const inspection = (row, metric) => row.inspections?.find(item => item.metric === metric)
    ?? row.reasons?.find(item => item.metric === metric)
    ?? (row.inspection?.metric === metric ? row.inspection : null);
  const hasOpen = row => inspection(row, "open_count")?.value > 0;
  const reading = (row, view) => {
    const value = inspection(row, view.metric)?.value;
    return Number.isFinite(value) ? value.toFixed(view.count ? 0 : 1) + " " + view.valueUnit : "—";
  };

  function measurements(row, spec) {
    return `<div class="metal-readings" role="group" aria-label="선택한 층의 검사 결과">
      ${spec.views.map(view => {
        const grade = inspection(row, view.metric)?.level;
        const status = {normal:"정상", warning:"주의", danger:"위험"}[grade] || "판정 대기";
        return `<button data-metal-metric="${view.metric}" aria-pressed="${spec.metric === view.metric}"
          class="${grade === "danger" || grade === "warning" ? grade : ""}">
          ${view.measurement}<strong>${reading(row, view)}</strong><span class="sr-only">${status}</span>
        </button>`;
      }).join("")}</div>`;
  }

  function render(row) {
    const open = hasOpen(row), short = inspection(row, "short_count")?.value > 0;
    const faults = [open && "끊김", short && "붙음"].filter(Boolean).join("·");
    const title = faults ? faults + " 예시" : "구리 배선";
    const layer = Number.isInteger(row.layer_no) ? row.layer_no + "층" : "";
    const spot = (x, y) => `<circle cx="${x}" cy="${y}" r="18" stroke="#38192b" stroke-width="5" fill="#ff43732b"/>
      <circle cx="${x}" cy="${y}" r="18" stroke="#ff7893" stroke-width="2.4" stroke-dasharray="5 3" fill="none"/>`;
    return `<svg viewBox="0 0 430 205" role="img" aria-label="${layer} 구리 배선과 절연막 단면 개념도. ${faults ? faults + " 위치는 예시입니다." : ""}"
        xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="met-surface" x2="1" y2=".3">
          <stop stop-color="#827fa9"/><stop offset=".48" stop-color="#535073"/><stop offset="1" stop-color="#393854"/>
        </linearGradient>
        <linearGradient id="met-face" x2="0" y2="1">
          <stop stop-color="#514e73"/><stop offset="1" stop-color="#292740"/>
        </linearGradient>
        <linearGradient id="met-cu" x2="1" y2=".13">
          <stop stop-color="#d56e48"/><stop offset=".26" stop-color="#ffbc8f"/><stop offset=".43" stop-color="#ffe0b8"/>
          <stop offset=".75" stop-color="#f39563"/><stop offset="1" stop-color="#bd583e"/>
        </linearGradient>
        <linearGradient id="met-cut" x2="0" y2="1">
          <stop stop-color="#f29766"/><stop offset="1" stop-color="#95472f"/>
        </linearGradient>
        <pattern id="met-grid" width="16" height="16" patternUnits="userSpaceOnUse">
          <circle cx="4" cy="4" r="1" fill="#cec6ff" opacity=".18"/>
        </pattern>
      </defs>
      <rect width="430" height="205" fill="url(#met-grid)"/>
      <path d="M9 191H343L424 129H91Z" fill="#0c091b" opacity=".55"/>
      <g stroke-linejoin="round" stroke="#9492c2" stroke-width="1">
        <path d="M20 123H332V182H20Z" fill="url(#met-face)"/>
        <path d="M332 123L410 63V122L332 182Z" fill="#25253f"/>
        <path d="M20 123L98 63H410L332 123Z" fill="url(#met-surface)"/>
        <path d="M20 166H332L410 106" stroke="#a4a1d1" opacity=".7" fill="none"/>
        <path d="M20 170H332L410 110" stroke="#191830" opacity=".8" fill="none"/>
      </g>
      <g fill="url(#met-cut)" stroke="#ffb487" stroke-width=".9">
        <path d="M20 123H332V140H20Z"/>
        <path d="M73 140H94V164H73ZM252 140H273V164H252Z"/>
        <path d="M50 164H116V181H50ZM229 164H296V181H229Z"/>
        ${[0,29,58].map(d => `<path transform="translate(${d*1.04} ${-d*.8})" d="M332 123l17.68 -13.6v17L332 140Z" fill="#a95237"/>`).join("")}
      </g>
      <g transform="matrix(1 0 1.04 -.8 20 123)" stroke="#ffdbab" stroke-width="1" fill="url(#met-cu)">
        <path d="M0 0H312V17H0Z"/>
        <path d="M0 29H${open ? 135 : 312}V46H0Z"/>
        ${open ? '<path d="M164 29H312V46H164Z"/>' : ""}
        <path d="M0 58H312V75H0Z"/>
        ${short ? '<path d="M196 42H217V63H196Z" fill="#ffae78"/>' : ""}
        ${[63,242].map(x => `<circle cx="${x}" cy="8.5" r="6.3" fill="#9e493c"/><circle cx="${x}" cy="8.5" r="3" fill="#ffcf93" stroke="none"/>`).join("")}
      </g>
      <g fill="none" stroke-width="1.5">
        <path d="M80 38V57L116 69" stroke="#ffc799"/><circle cx="116" cy="69" r="3" fill="#ffe2c1"/>
        <path d="M361 38V51L317 82" stroke="#cbc8ff"/><circle cx="317" cy="82" r="3" fill="#eceaff"/>
        ${faults ? `<path d="M212 38V50L${open ? "209 75" : "281 64"}" stroke="#ff91a1"/>` : ""}
      </g>
      ${open ? spot(209, 93) : ""}${short ? spot(281, 81) : ""}
      <g font-size="15" font-weight="600" text-anchor="middle">
        <text x="80" y="30" fill="#ffc799">구리 배선</text>
        <text x="361" y="30" fill="#cbc8ff">절연막</text>
        ${faults ? `<text x="212" y="30" fill="#ff91a1">${title}</text>` : ""}
      </g>
    </svg>`;
  }

  // 파일 시연에서도 검사와 구리 채움은 서로 다른 작업 번호를 사용한다.
  function demo(now = Date.now()) {
    const lots = [], history = [];
    const values = [9.6, 10.8, 9.9, 10.1, 9.7, 12.3, 10.7, 10.3, 14.6, 9.1, 10.5, 9.8, 10.4, 10.2];
    let lot = 1, layer = 1;
    values.forEach((value, i) => {
      const at = seconds => new Date(now - (values.length - i) * 1800000 + seconds * 1000).toISOString();
      const base = {lot_id:"DEMO-M" + String(lot).padStart(2,"0"), layer_no:layer, total_layers:3};
      const fill = {...base, equipment_id:"CU-01", run_id:"CU-" + i, started_at:at(0)};
      lots.push({...fill, process:"metal_fill", status:"passed"});
      for (let j = 0; j < 9; j++) {
        history.push({...fill, process:"metal", stage:"fill", measured_at:at(j * 30),
          copper_current_a:Math.round((12 + Math.sin(i + j) * .5) * 10) / 10});
      }
      const inspect = (metric, reading, unit, target, normal, warning) => {
        const gap = Math.abs(reading - (target ?? 0));
        return {metric, value:reading, unit, target, normal_limit:normal, warning_limit:warning,
          version:1, measured_at:at(870), level:gap > warning ? "danger" : gap > normal ? "warning" : "normal"};
      };
      const inspections = [inspect("wiring_resistance_ohm", value, "Ω", 10, 2, 4),
        inspect("open_count", i === 4 || i === 11 ? 1 : 0, "건", null, 0, .5),
        inspect("short_count", i === 7 ? 1 : 0, "건", null, 0, .5)];
      const reasons = inspections.filter(item => item.level === "danger");
      lots.push({...base, process:"metal", equipment_id:"MET-DEMO", run_id:"MET-" + i, started_at:at(600),
        inspections, reasons, inspection:reasons[0] ?? inspections[0],
        status:reasons.length ? "stopped" : "passed", stopped_at:reasons.length ? at(870) : null});
      if (reasons.length || layer === 3) { lot++; layer = 1; } else layer++;
    });
    return {lots, history};
  }

  return {render, measurements, hasOpen, demo};
})();
if (typeof module !== "undefined") module.exports = Metal;
