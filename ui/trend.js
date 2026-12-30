"use strict";

// 공정별 데이터와 표시 설정을 분리한다. 화면에는 분석 차트 하나만 활성화된다.
window.FabTrend = (() => {
  const preferences = new Map();
  const finite = Number.isFinite;
  const escape = text => String(text).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const icons = {
    signal: "M2 16h4l4-12 4 16 4-10 2 6h2",
    expand: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
    fold: "M4 9h5V4m6 0v5h5M4 15h5v5m6 0v-5h5",
    arrow: "m6 9 6 6 6-6",
    rise: "M5 19 19 5H7m12 0v12",
    fall: "M5 5l14 14H7m12 0V7"
  };
  const svg = (key, size = 17) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <path d="${icons[key]}"/></svg>`;
  const mean = list => list.reduce((sum, value) => sum + value, 0) / list.length;
  function tickStep(span, levels, digits) {
    const precision = 10 ** digits;
    const step = Math.max(1, span * precision / levels);
    const base = 10 ** Math.floor(Math.log10(step));
    const factor = [1, 2, 2.5, 5, 10].find(n => n * base >= step) || 10;
    return Math.ceil(factor * base) / precision;
  }
  let observer;
  let expanded = false;
  let current;

  function dispose() {
    observer?.disconnect();
    current?.root.classList.remove("trend-large");
    current = null;
    expanded = false;
    document.body.classList.remove("trend-open");
  }

  function expand(value) {
    if (!current) return;
    expanded = value;
    const {root, button} = current;
    root.classList.toggle("trend-large", value);
    document.body.classList.toggle("trend-open", value);
    button.innerHTML = svg(value ? "fold" : "expand");
    button.title = value ? "차트 축소" : "차트 확대";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-expanded", String(value));
  }

  document.addEventListener("keydown", e => {
    if (!expanded || !current) return;
    if (e.key === "Escape") {
      expand(false);
      current.button.focus({preventScroll: true});
    }
    if (e.key === "Tab") {
      const controls = [...current.root.querySelectorAll("select,button,[tabindex='0']")];
      const first = controls[0], last = controls.at(-1);
      if (e.shiftKey && document.activeElement === first || !e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    }
  });

  function render(root, config) {
    observer?.disconnect();
    const {scope = "overview", title, values, times, target, options, metric, onMetric, level, sampleUnit,
      digits = 1, unit, color = "#b298ff", selected = values.length - 1, higherIsBetter = false} = config;
    const limits = config.normal;
    const normal = Array.isArray(limits) && limits.length === 2 && limits.every(finite) && limits[0] < limits[1]
      ? limits : null;
    if (!preferences.has(scope)) preferences.set(scope, {count: sampleUnit ? 60 : 0, average: true, goal: true, normal: true});
    const pref = preferences.get(scope);
    const end = Math.max(0, Math.min(selected + 1, values.length));
    const ranges = (config.ranges || (sampleUnit ? [10,20,60] : [5,10,20,60])).filter(n => n > 0 && n < values.length);
    const count = ranges.includes(pref.count) ? pref.count : 0;
    const start = count ? Math.max(0, end - count) : 0;
    const points = values.slice(start, end);
    // 이상 징후는 검사 판정과 별개다. 선택 구간의 실제 측정점에만 표시한다.
    const signals = config.signals && points.map((value, i) => finite(value) ? config.signals[start + i] : null);
    const signalCount = signals?.filter(Boolean).length;
    const valid = points.filter(finite);
    const last = points.at(-1);
    const fmt = n => finite(n) ? n.toFixed(digits) : "—";
    const hasChange = finite(last) && finite(points.at(-2));
    const targetSet = finite(target);
    const change = hasChange ? Number((last - points.at(-2)).toFixed(digits)) : null;
    const changeTone = higherIsBetter && hasChange && change !== 0 ? (change > 0 ? "pos" : "neg") : "";
    const fmtTime = i => {
      const at = times[i] == null ? null : new Date(times[i]);
      if (!at || !finite(+at)) return "—";
      return sampleUnit ? ProcessUI.clock(at) : time(at);
    };
    const stats = [];
    if (sampleUnit) {
      if (targetSet) stats.push(unit === "건" && target === 0 ? ["허용 기준", "0건"] : ["목표", fmt(target)]);
      if (normal) stats.push(["정상 범위", normal.join(" – ")]);
      stats.push(["검사 시각", fmtTime(end - 1)]);
    } else if (valid.length) {
      stats.push(["최고", fmt(Math.max(...valid))], ["최저", fmt(Math.min(...valid))],
        targetSet ? ["목표", fmt(target)] : ["평균", fmt(mean(valid))]);
    }
    const windowSize = !sampleUnit && values.length > 30 ? 10 : 5;
    const recent = points.map((_, i) => {
      const offset = start + i + 1;
      const slice = values.slice(Math.max(0, offset - windowSize), offset);
      return slice.length === windowSize && slice.every(finite) ? mean(slice) : null;
    });
    const hasAverage = recent.some(finite);
    const choose = options?.length > 1;
    const active = root.contains(document.activeElement) ? document.activeElement.dataset.pref : null;
    root.classList.add("trend-panel");
    root.classList.toggle("trend-process", Boolean(sampleUnit));
    root.style.setProperty("--series", color);
    const tint = config.averageColor || "#67d8eb";
    root.style.setProperty("--average", tint);
    root.innerHTML = `
      <div class="trend-header">
        <label class="trend-select">${svg("signal", 21)}<span>${escape(title)}</span>
          ${choose ? svg("arrow") + `<select aria-label="추이 항목" data-pref="metric">${options.map(o =>
            `<option value="${escape(o.key)}" ${o.key === metric ? "selected" : ""}>${escape(o.label)}</option>`).join("")}</select>` : ""}
        </label>
        ${Number.isInteger(level) && level >= 0 && level <= 3 ? badge(level) : ""}
        ${ranges.length ? `<div class="trend-ranges" role="group" aria-label="최근 측정 횟수">
          ${[...ranges, 0].map(n => `<button data-pref="n${n}" data-range="${n}" aria-pressed="${count === n}">${n ? n + "회" : "전체"}</button>`).join("")}
        </div>` : ""}
        <button class="trend-expand" data-pref="expand"></button>
      </div>
      <div class="trend-quote">
        <strong>${fmt(last)}<small>${escape(unit)}</small></strong>
        <span class="trend-delta${changeTone ? " " + changeTone : ""}"><small>직전 대비</small>
          ${!hasChange ? "—" : (change === 0 ? "변동 없음" :
            svg(change > 0 ? "rise" : "fall", 16) + (change > 0 ? "+" : "") + fmt(change) + (unit === "%" ? "%p" : ""))}
        </span>
        <div class="trend-stats">${stats.map(([label, v]) =>
          `<div><span>${label}</span><b>${v}</b></div>`).join("")}</div>
      </div>
      <div class="trend-area" data-pref="plot" tabindex="0" role="group" aria-label="${escape(title)} 추이. ${signalCount ? `이상 징후 ${signalCount}건. ` : ""}좌우 방향키로 측정값 확인">
        <svg aria-hidden="true"></svg>
        <div class="trend-tip" role="status" hidden></div>
        ${valid.length ? "" : "<p>표시할 측정값이 없습니다.</p>"}
      </div>
      <div class="trend-key">
        <span><i></i>${escape(title)}</span>
        ${hasAverage ? `<button data-pref="average" aria-pressed="${pref.average}"><i></i>이동평균 (${windowSize})</button>` : ""}
        ${targetSet ? `<button data-pref="goal" aria-pressed="${pref.goal}"><i></i>목표선</button>` : ""}
        ${normal ? `<button data-pref="normal" aria-pressed="${pref.normal}"><i></i>정상 범위</button>` : ""}
        ${signalCount ? '<span class="trend-signal-key"><i></i>이상 징후</span>' : ""}
        <span class="trend-time">${icon("clock", 14)} ${sampleUnit
          ? `${sampleUnit === "장" ? "웨이퍼" : escape(sampleUnit)}별 ${end === values.length ? "최근" : "선택 기준"} ${points.length}회`
          : `${end ? fmtTime(end - 1) : "—"} 기준`}</span>
      </div>`;

    const get = s => root.querySelector(s);
    current = {root, button: get(".trend-expand")};
    expand(expanded);
    current.button.onclick = () => expand(!expanded);
    if (choose) get("select").onchange = e => onMetric(e.target.value);
    root.querySelectorAll("[data-range],.trend-key button").forEach(button => {
      button.onclick = () => {
        const {range, pref: key} = button.dataset;
        if (range !== undefined) pref.count = Number(range);
        else pref[key] = !pref[key];
        render(root, config);
      };
    });
    if (active || expanded) (get(`[data-pref="${active}"]`) || current.button).focus({preventScroll: true});
    if (!valid.length) return;
    const area = get(".trend-area");
    const draw = () => plot(area, {points, recent, signals, start, times, pref, color, tint, target, digits, windowSize,
      fmt, fmtTime, onSelect: config.onSelect, unit, normal, sampleUnit, isLatest: end === values.length,
      tagColor: sampleUnit && level === 2 ? "#ff8fa3" : color});
    draw();
    observer = new ResizeObserver(draw);
    observer.observe(area);
  }

  function plot(area, {points, recent, signals, start, times, pref, color, tint, target, digits, windowSize,
    fmt, fmtTime, onSelect, unit, normal, sampleUnit, isLatest, tagColor}) {
    const w = area.clientWidth, h = area.clientHeight;
    if (w < 120 || h < 70) return;
    const svg = area.querySelector("svg"), tip = area.querySelector(".trend-tip");
    tip.hidden = true;
    const scale = points.filter(finite);
    if (pref.average) scale.push(...recent.filter(finite));
    if (finite(target) && pref.goal) scale.push(target);
    if (normal && pref.normal) scale.push(...normal);
    const min = Math.min(...scale), max = Math.max(...scale);
    // 0건 허용 검사는 음수 눈금이 없고, 전부 0건이어도 1건 눈금까지 보이게 한다.
    const zeroCount = unit === "건" && target === 0;
    const gap = Math.max((max - min) * .10, zeroCount ? .1 : 10 ** -digits);
    const upper = (zeroCount ? Math.max(1, max) : max) + gap;
    const lower = zeroCount ? -upper * .08 : min - gap;
    const top = 14, bottom = h - 33, left = 9;
    const tagWidth = Math.max(sampleUnit && w > 500 ? 66 : 52, ...scale.map(v => fmt(v).length * 7 + 14));
    const right = w - tagWidth - 4, tx = right - 13, n = points.length - 1;
    const dates = times.slice(start, start + points.length).map(t => t == null ? NaN : +new Date(t));
    const elapsed = dates[n] - dates[0];
    // 웨이퍼·LOT는 검사 순서대로 배치하고, 그 외 추이는 실제 경과 시간을 사용한다.
    const x = i => !n ? tx : left + (tx - left) * (sampleUnit || !elapsed ? i / n : (dates[i] - dates[0]) / elapsed);
    const y = v => top + (bottom - top) * (upper - v) / (upper - lower);
    const marker = (px, py, fill) => `<circle cx="${px}" cy="${py}" r="10" fill="${fill}" opacity=".18"/>
      <circle cx="${px}" cy="${py}" r="4.7" fill="${fill}" stroke="#f0edff" stroke-width="1.7"/>`;

    let grid = "";
    if (normal && pref.normal) {
      const [low, high] = normal;
      grid += `<rect class="trend-band" x="${left}" y="${y(high)}" width="${right-left}" height="${y(low)-y(high)}" fill="#45b691" opacity=".09"/>
        <path d="M${left} ${y(high)}H${right} M${left} ${y(low)}H${right}" stroke="#42c2a432" stroke-dasharray="5 4"/>`;
    }
    const dateLabel = elapsed > 86400000;
    const spacing = sampleUnit ? 114 : dateLabel ? 105 : 75;
    const parts = Math.min(n, Math.max(1, Math.floor((tx - left) / spacing)));
    for (let k = 0; k <= parts; k++) {
      const fraction = parts ? k / parts : 1;
      let text, xx;
      if (sampleUnit) {
        const i = Math.round(n * fraction);
        xx = x(i);
        const suffix = sampleUnit === "LOT" ? " LOT" : sampleUnit === "검사" ? "회" : escape(sampleUnit);
        text = i === n ? (isLatest ? "최근" : "선택") : (n - i) + suffix + " 전";
      } else {
        const at = new Date(dates[0] + elapsed * fraction);
        text = dateLabel ? date(at).slice(5) + " " + time(at).slice(0, 5)
          : time(at).slice(0, elapsed > 1800000 ? 5 : 8);
        xx = left + (tx - left) * fraction;
      }
      grid += `<path d="M${xx} ${top}V${bottom}" stroke="#ffffff0e"/>
        <text x="${xx}" y="${h-10}" text-anchor="${fraction ? "middle" : "start"}">${text}</text>`;
    }
    const last = points[n], ly = finite(last) ? y(last) : -50;
    const levels = Math.min(6, Math.max(2, Math.floor((bottom - top) / 42)));
    const tick = sampleUnit ? tickStep(upper - lower, levels, digits)
      : Math.ceil((upper - lower) / levels * 10 ** digits) / 10 ** digits;
    // 카운트 차트는 정수 눈금만 표시한다.
    for (let i = 0; i <= levels; i++) {
      const val = (Math.ceil(lower / tick) + i) * tick;
      if (val > upper) break;
      const yy = y(val);
      grid += `<path d="M${left} ${yy}H${right}" stroke="#ffffff16" stroke-dasharray="3 4"/>`;
      if (Math.abs(yy - ly) >= 18) grid += `<text x="${w-5}" y="${yy+4}" text-anchor="end">${fmt(val)}</text>`;
    }

    // 결측 구간을 임의의 값이나 선으로 채우지 않는다.
    function series(values, average) {
      let paths = "";
      for (let i = 0; i <= n; i++) {
        if (!finite(values[i])) continue;
        const first = i;
        let d = `M${x(i)} ${y(values[i])}`;
        while (i < n && finite(values[i + 1])) {
          i++;
          d += `L${x(i)} ${y(values[i])}`;
        }
        if (first === i) paths += `<circle cx="${x(i)}" cy="${y(values[i])}" r="3" fill="${average ? tint : color}"/>`;
        else if (average) paths += `<path d="${d}" fill="none" stroke="${tint}" stroke-width="1.7" stroke-linejoin="round"/>`;
        else paths += `<path d="${d}V${bottom}H${x(first)}Z" fill="url(#trend-fill)"/>
          <path d="${d}" class="trend-stroke" stroke-width="5" opacity=".40" filter="url(#trend-glow)"/>
          <path d="${d}" class="trend-stroke" stroke-width="2.55"/>`;
      }
      return paths;
    }

    const radius = Math.max(2, Math.min(4.5, (tx - left) / points.length * .34));
    const marks = signals?.map((reason, i) => reason
      ? `<circle class="trend-signal" data-index="${start + i}" cx="${x(i)}" cy="${y(points[i])}"
           r="${i === n ? 8 : radius}" fill="${i === n ? "none" : "var(--panel)"}"/>` : "").join("");
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    svg.innerHTML = `<defs>
      <linearGradient id="trend-fill" x1="0" x2="0" y1="0" y2="1">
        <stop stop-color="${color}" stop-opacity=".38"/><stop offset=".65" stop-color="${color}" stop-opacity=".11"/>
        <stop offset="1" stop-color="${color}" stop-opacity=".01"/>
      </linearGradient>
      <filter id="trend-glow" x="-10%" y="-15%" width="120%" height="130%"><feGaussianBlur stdDeviation="4"/></filter>
      </defs>${grid}
      ${pref.goal && finite(target) ? `<path d="M${left} ${y(target)}H${right}" stroke="#b9b7d4" opacity=".62" stroke-dasharray="7 6"/>` : ""}
      ${series(points, false)}${pref.average ? series(recent, true) : ""}
      ${finite(last) ? `<path d="M${left} ${ly}H${right}" stroke="${tagColor}" stroke-dasharray="3 5" opacity=".56"/>
        ${marker(tx, ly, tagColor)}<rect x="${right}" y="${ly-11}" width="${tagWidth}" height="22" rx="5" fill="${tagColor}"/>
        <text x="${right + tagWidth/2}" y="${ly+4}" text-anchor="middle" class="trend-tag">${fmt(last)}</text>` : ""}
      ${marks || ""}<g class="trend-cursor"></g>`;
    const hair = svg.lastElementChild;
    let index = n;
    function read(i) {
      index = Math.max(0, Math.min(i, n));
      const px = x(index), value = points[index], avg = recent[index];
      const reason = signals?.[index];
      hair.innerHTML = `<path d="M${px} ${top}V${bottom}" stroke="#e1dcff" stroke-dasharray="3 4" opacity=".73"/>
        ${finite(value) ? marker(px, y(value), reason ? "var(--amber)" : index === n ? tagColor : color) : ""}`;
      const at = new Date(dates[index]);
      const stamp = !finite(+at) ? "—" : sampleUnit ? ProcessUI.stamp(at) + " KST"
        : `${date(at).slice(5)} · ${fmtTime(start + index)}`;
      tip.innerHTML = `${stamp}
        <b>${fmt(value)} ${escape(unit)}</b>${pref.average && finite(avg) ? `MA ${windowSize}　${zeroCount ? avg.toFixed(1) : fmt(avg)}` : ""}
        ${reason ? `<span class="trend-signal-reason">이상 징후 · ${escape(reason)}</span>` : ""}`;
      tip.hidden = false;
      tip.style.top = reason && y(value) < h / 2 ? Math.max(0, h - tip.offsetHeight - 4) + "px" : "";
      tip.style.left = Math.max(0, Math.min(w - tip.offsetWidth, px < w / 2 ? px + 15 : px - tip.offsetWidth - 15)) + "px";
    }
    const nearest = e => {
      const px = e.clientX - area.getBoundingClientRect().left;
      return points.reduce((j, _, i) => Math.abs(x(i) - px) < Math.abs(x(j) - px) ? i : j, 0);
    };
    const leave = () => { tip.hidden = true; hair.replaceChildren(); index = n; };
    if (marks) {
      area.onfocus = () => { if (area.matches(":focus-visible")) read(n); };
      if (document.activeElement === area) area.onfocus();
    }
    area.onpointermove = e => read(nearest(e));
    area.onpointerleave = area.onblur = leave;
    area.onclick = e => {
      const i = nearest(e);
      if (onSelect) onSelect(start + i);
      else read(i);
    };
    area.onkeydown = e => {
      if (e.key === "Escape") return leave();
      if (e.key === "Enter" && onSelect) return onSelect(start + index);
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      read({ArrowLeft:index - 1, ArrowRight:index + 1, Home:0, End:n}[e.key]);
    };
  }
  return {render, dispose};
})();
