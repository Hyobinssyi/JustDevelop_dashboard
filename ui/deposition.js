"use strict";

// LOT별 대표값으로 그리는 증착 단면이다. 위치별 두께나 증착 방식은 추정하지 않는다.
const Deposition = (() => {
  const layers = [
    ["base", "기판", "#9895c9", "#625c8c", "#353456"],
    ["under", "기존 막", "#65e6df", "#28888f", "#155058"],
    ["film", "증착막", "#ffb675", "#d58449", "#844129"]
  ];
  const gradients = layers.map(([id, , light, mid, dark]) => `
    <linearGradient id="dep-${id}" x2="0" y2="1">
      <stop stop-color="${mid}"/><stop offset="1" stop-color="${dark}"/>
    </linearGradient>
    <linearGradient id="dep-${id}-edge">
      <stop stop-color="${dark}"/><stop offset="1" stop-color="${light}" stop-opacity=".5"/>
    </linearGradient>`).join("");

  function layer(index, top, bottom) {
    const [id, , light] = layers[index];
    return `<g stroke="${light}" stroke-width=".9" stroke-opacity=".75" stroke-linejoin="round">
      <path d="M30 ${top}H322V${bottom}H30Z" fill="url(#dep-${id})"/>
      <path d="M322 ${top}l76 -34V${bottom - 34}l-76 34Z" fill="url(#dep-${id}-edge)"/>
    </g>`;
  }

  const legend = [...layers].reverse().map(([, label, color], i) => `
    <g transform="translate(${68 + i * 111} 249)">
      <rect width="11" height="11" rx="2.5" y="-10" fill="${color}"/>
      <text x="18" fill="#d4cfe8" font-size="14">${label}</text>
    </g>`).join("");

  function render({value, target}) {
    // 목표 두께는 60px에 대응한다. 극단값은 도식의 크기만 제한한다.
    const top = 160 - 60 * Math.max(.75, Math.min(1.4, value / target));
    const measured = value.toFixed(1) + " nm";
    const diff = Number((value - target).toFixed(1));
    const delta = (diff > 0 ? "+" : "") + diff.toFixed(1) + " nm";
    const particles = [10, 19, 6, 14, 22, 9, 17].map((y, i) => `
      <g transform="translate(${116 + i * 33} ${y})">
        <circle r="4" fill="url(#dep-particle)"/>
        <path d="M0 8V${top - y - 28}" stroke="#ffc892" stroke-width="1.5"/>
        <ellipse cy="${top - y - 16}" rx="5" ry="1.6" fill="#7e3e18" opacity=".27"/>
        <path d="M0 ${top - y - 28}v8m-4 -5 4 5 4 -5" stroke="#78391e" stroke-width="1.5" fill="none"/>
      </g>`).join("");
    return `<svg viewBox="0 0 430 265" role="img" aria-label="증착막 두께 ${measured}, 목표 ${target} nm, 목표 대비 ${delta}" xmlns="http://www.w3.org/2000/svg">
      <defs>${gradients}
        <linearGradient id="dep-surface" x2="1" y2=".35">
          <stop stop-color="#db813c"/><stop offset=".3" stop-color="#ffc280"/>
          <stop offset=".47" stop-color="#ffdfaa"/><stop offset="1" stop-color="#d97b39"/>
        </linearGradient>
        <radialGradient id="dep-particle" cx=".33" cy=".25" r=".8">
          <stop stop-color="#fff8cd"/><stop offset="1" stop-color="#ff9951"/>
        </radialGradient>
        <pattern id="dep-dots" width="15" height="15" patternUnits="userSpaceOnUse">
          <circle cx="6" cy="5" r="1" fill="#ad9fed" opacity=".17"/>
        </pattern>
      </defs>
      <rect width="430" height="230" fill="url(#dep-dots)"/>
      <path d="M18 220H327l84 -37H99Z" fill="#0c0b18" opacity=".65"/>
      ${layer(0, 182, 216)}${layer(1, 160, 182)}${layer(2, top, 160)}
      <path d="M30 ${top}l76 -34H398l-76 34Z" fill="url(#dep-surface)" stroke="#ffe4ae"/>
      ${particles}
      <path d="M18 100H322l76 -34v-23" fill="none" stroke="#261927" stroke-width="3" opacity=".65"/>
      <path d="M18 100H322l76 -34v-23" fill="none" stroke="#adfff4" stroke-width="1.7" stroke-dasharray="6 4"/>
      <text x="411" y="34" text-anchor="end" font-size="15" fill="#9cf5ed">목표 ${target} nm</text>
      <g stroke="#fff6df" stroke-width="1.5" fill="none">
        <path d="M51 ${top}V160M46 ${top + 6}l5 -6 5 6M46 154l5 6 5 -6"/>
      </g>
      <g transform="translate(72 ${(top + 160) / 2})">
        <rect y="-17" width="227" height="34" rx="7" fill="#352231" stroke="#ffd4a2"/>
        <text x="56" y="6" text-anchor="middle" font-size="18" font-weight="650" fill="#fff2d8">${measured}</text>
        <path d="M111 -9V9" stroke="#79514c"/>
        <text x="168" y="5" text-anchor="middle" font-size="14" font-weight="600" fill="#ffbd81">차이 ${delta}</text>
      </g>
      ${legend}
    </svg>`;
  }

  // 추세 표시를 재현하는 별도 시연 데이터. 실제 LOT 이력이나 알람으로 저장하지 않는다.
  function demo(now = Date.now()) {
    const readings = [501, 499, 502, 498, 501, 500, 465, 518, 535, 502, 501, 503, 506, 508, 511, 513];
    const history = [];
    const lots = readings.map((value, i) => {
      const start = now - (readings.length - i) * 30 * 60000;
      const stamp = seconds => new Date(start + seconds * 1000).toISOString();
      const run = {process:"deposition", lot_id:"DEMO-" + String(i + 1).padStart(2, "0"),
        equipment_id:"DEP-DEMO", started_at:stamp(0)};
      for (let j = 0; j < 9; j++) {
        history.push({...run, run_id:i, stage:"deposit", measured_at:stamp(30 * j),
          chamber_temp_c: Math.round((399 + i / 10 + Math.sin(j * 1.5 + i)) * 10) / 10});
      }
      const level = Math.abs(value - 500) > 30 ? "danger" : Math.abs(value - 500) > 15 ? "warning" : "normal";
      const inspection = {metric:"film_thickness_nm", value, unit:"nm", target:500, limit_unit:"nm",
        normal_limit:15, warning_limit:30, level, measured_at:stamp(270), version:1};
      return {...run, inspection, status:level === "danger" ? "stopped" : "passed",
        stopped_at:level === "danger" ? inspection.measured_at : null};
    });
    return PatternData.rowsFor("deposition", lots, history);
  }

  return {render, demo};
})();
