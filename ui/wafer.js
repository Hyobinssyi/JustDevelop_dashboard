"use strict";

// 웨이퍼 제조 화면 (#8). 공통 카드·표·필터·CSV는 script.js가 그린다.
// HTTP로 열면 DB 값을, 파일로 직접 열면 예시 데이터를 쓴다. 종합 현황과 알람 이력에는 합산하지 않는다.
const waferPage = (() => {
  const itemNames = {thickness_um: "기판 두께", ttv_um: "두께 편차"};
  const statusNames = {running: ["가동", "normal"], idle: ["대기", "unknown"], stale: ["신호 없음", "warning"], none: ["측정 대기", "unknown"]};
  const pointNames = ["중앙", "상", "하", "좌", "우"];
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const fixed = value => Number.isFinite(value) ? value.toFixed(1) : "—";
  const clock = at => ProcessUI.clock(at);
  let data;
  let request = 0;
  let inspector = "INS-01";
  let inspectors = [inspector];

  const toRows = () => data.inspections.map(row => ({...row, at: new Date(row.measured_at)}));

  function sample() {
    data = WaferData.createSample();
    return toRows();
  }

  async function get(url) {
    const response = await fetch(url, {cache: "no-store", signal: AbortSignal.timeout(12000)});
    const body = await response.json();
    if (!response.ok || body.source !== "supabase" || !Array.isArray(body.items)) throw new Error(body.error || "unavailable");
    return body.items;
  }

  async function load() {
    const mine = ++request;
    const api = "/api/processes?process=wafer&view=";
    const device = encodeURIComponent(inspector);
    const from = new Date(Date.now() - WaferData.PERIOD).toISOString();
    try {
      const [equipment, latest, thresholds, history, polish, alarms, quality] = await Promise.all([
        get(api + "equipment"), get(api + "latest"), get(api + "thresholds&equipment_id=" + device),
        get(`${api}history&equipment_id=${device}&limit=${WaferData.TREND_WINDOW}`),
        // 차트에서 과거 웨이퍼를 골라도 해당 작업의 신호 3건이 필요하다.
        get(`${api}history&equipment_id=POL-01&limit=${WaferData.TREND_WINDOW * 3 + 10}`),
        get(api + "alarms&equipment_id=" + device + "&limit=50"),
        get(`/api/wafers?view=quality&equipment_id=${device}&from=${encodeURIComponent(from)}`)
      ]);
      if (mine !== request) return;
      data = WaferData.fromApi({equipment, latest, thresholds, history, polish, alarms, quality: quality[0]});
      inspectors = [...new Set([inspector, ...equipment.filter(e => e.equipment_id.startsWith("INS-") ||
        latest.some(row => row.equipment_id === e.equipment_id && row.stage === "inspect")).map(e => e.equipment_id)])].sort();
      page.rows = toRows();
      page.status = {state: "online", label: "Supabase · 가상 데이터",
        message: page.rows.length ? "" : "검사가 끝난 웨이퍼가 아직 없습니다. 측정 대기 중입니다."};
    } catch {
      if (mine !== request) return;
      // 예시 값으로 채우지 않고, 마지막으로 받은 값이 있으면 그대로 둔다.
      page.status = {state: "offline", label: page.rows.length ? "이전 측정값" : "연결 실패",
        message: "웨이퍼 데이터를 가져오지 못했습니다." + (page.rows.length ? " 마지막으로 받은 값을 표시합니다." : "")};
    }
  }

  function useInspector(id) {
    if (inspector === id) return;
    ++request;
    inspector = id;
    data = undefined;
    page.rows = [];
    page.status = {state: "pending", label: "연결 중", message: "웨이퍼 데이터를 불러오는 중입니다."};
  }

  // ---- 그래프 ----
  const plots = {
    thickness_um: {title: "웨이퍼별 기판 두께", unit: "µm"},
    ttv_um: {title: "웨이퍼별 두께 편차", unit: "µm"},
    polish_pressure_kpa: {title: "웨이퍼별 연마 압력", unit: "kPa"}
  };

  // 정상은 원, 주의는 삼각형, 위험은 마름모. 색을 구분하기 어려워도 모양으로 알 수 있다.
  function marker(x, y, level) {
    const [shape, fill] = {
      1: [`M${x} ${y - 6}l6 10h-12Z`, "#ffc17b"],
      2: [`M${x} ${y - 7}l7 7-7 7-7-7Z`, "#ff839b"]
    }[level] ?? [];
    return shape ? `<path d="${shape}" fill="${fill}" stroke="var(--panel)" stroke-width="1.5"/>`
      : `<circle cx="${x}" cy="${y}" r="4.5" fill="var(--violet)" stroke="var(--panel)" stroke-width="1.5"/>`;
  }

  function draw(key) {
    const plot = plots[key];
    const {el, items, limit, title, unit} = plot;
    const width = el.clientWidth, height = el.clientHeight;
    if (!items?.length || !width) return;
    const box = {left: 38, right: width - 12, top: 10, bottom: height - 24};
    const values = items.map(item => item.value).filter(Number.isFinite);
    if (!values.length && !limit) {
      el.innerHTML = '<p class="legend">표시할 측정값이 없습니다.</p>';
      plot.x = null;
      return;
    }
    const oneSided = limit?.target === 0;
    let ticks, low, high;
    if (limit) {
      ticks = oneSided ? [0, limit.normal, limit.warning]
        : [-limit.warning, -limit.normal, 0, limit.normal, limit.warning].map(d => limit.target + d);
      const pad = limit.warning * .2;
      low = oneSided ? 0 : Math.min(ticks[0], ...values) - pad;
      high = Math.max(ticks.at(-1), ...values) + pad;
    } else {
      low = Math.floor(Math.min(...values) - 1);
      high = Math.ceil(Math.max(...values) + 1);
      ticks = [low, (low + high) / 2, high];
    }
    const x = i => items.length === 1 ? box.right : box.left + 8 + i * (box.right - box.left - 16) / (items.length - 1);
    const y = v => box.bottom - (v - low) / (high - low) * (box.bottom - box.top);

    let svg = "";
    if (limit) {
      const top = y(limit.target + limit.normal), bottom = y(oneSided ? 0 : limit.target - limit.normal);
      svg += `<rect x="${box.left}" y="${top}" width="${box.right - box.left}" height="${bottom - top}" fill="var(--wafer-band)"/>`;
    }
    for (const tick of ticks) {
      const danger = limit && Math.abs(tick - limit.target) === limit.warning;
      svg += `<line x1="${box.left}" x2="${box.right}" y1="${y(tick)}" y2="${y(tick)}" stroke="${danger ? "#ed718c" : "#39384b"}" ${danger ? 'stroke-dasharray="5 4"' : ""}/>
        <text x="${box.left - 7}" y="${y(tick) + 4}" text-anchor="end">${Number(tick.toFixed(1))}</text>`;
    }
    const count = Math.min(items.length, width < 420 ? 3 : 5);
    for (let n = 0; n < count; n++) {
      const i = count === 1 ? 0 : Math.round(n * (items.length - 1) / (count - 1));
      const [position, anchor] = n === count - 1 ? [box.right, "end"] : n === 0 ? [box.left, "start"] : [x(i), "middle"];
      svg += `<text x="${position}" y="${height - 4}" text-anchor="${anchor}">${clock(items[i].at).slice(0, 5)}</text>`;
    }
    // 측정값이 없는 시점은 선을 잇지 않는다.
    let path = "", pen = false;
    items.forEach((item, i) => {
      if (!Number.isFinite(item.value)) { pen = false; return; }
      path += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(item.value).toFixed(1)}`;
      pen = true;
    });
    svg += `<path d="${path}" fill="none" stroke="var(--violet)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
    items.forEach((item, i) => {
      if (Number.isFinite(item.value) && ([1, 2].includes(item.level) || i === items.length - 1)) {
        svg += marker(x(i), y(item.value), item.level);
      }
    });
    const label = values.length ? `${title} 최근 ${items.length}장, 최저 ${fixed(Math.min(...values))}${unit}, 최고 ${fixed(Math.max(...values))}${unit}. 좌우 화살표로 값을 볼 수 있습니다.` : `${title} 측정값 없음`;
    el.innerHTML = `<svg tabindex="0" role="img" aria-label="${label}">${svg}<g class="cursor"></g></svg><div class="tip" role="status" hidden></div>`;
    Object.assign(plot, {x, y, box, width, index: undefined});
  }

  function point(plot, index) {
    const {el, items, x, y, box, width, unit} = plot;
    const item = items[index];
    const tip = el.querySelector(".tip");
    const known = Number.isFinite(item.value);
    plot.index = index;
    el.querySelector(".cursor").innerHTML = `<line x1="${x(index)}" x2="${x(index)}" y1="${box.top}" y2="${box.bottom}" stroke="#8a98ac"/>` +
      (known ? marker(x(index), y(item.value), item.level) : "");
    tip.innerHTML = `<b>${known ? `${fixed(item.value)} ${unit}` : "측정값 없음"}</b>${clock(item.at)} 검사<br>${esc(item.wafer)}` +
      (item.level === undefined ? "" : ` · ${names[item.level]}`);
    tip.hidden = false;
    const left = x(index) + 12 + tip.offsetWidth > width ? x(index) - 12 - tip.offsetWidth : x(index) + 12;
    tip.style.left = `${Math.max(0, left)}px`;
  }

  function leave(plot) {
    plot.index = undefined;
    const tip = plot.el.querySelector(".tip");
    if (!tip) return;
    tip.hidden = true;
    plot.el.querySelector(".cursor").innerHTML = "";
  }

  function setupPlot(key, plot) {
    const {el} = plot;
    const clamp = i => Math.min(plot.items.length - 1, Math.max(0, i));
    el.addEventListener("pointermove", event => {
      if (!plot.x) return;
      const position = event.clientX - el.getBoundingClientRect().left;
      point(plot, clamp(Math.round((position - plot.x(0)) / (plot.x(1) - plot.x(0) || 1))));
    });
    el.addEventListener("pointerleave", () => leave(plot));
    el.addEventListener("focusout", () => leave(plot));
    el.addEventListener("keydown", event => {
      const move = {ArrowLeft: -1, ArrowRight: 1}[event.key];
      if (!move || !plot.x) return;
      event.preventDefault();
      point(plot, clamp((plot.index ?? plot.items.length - (move < 0 ? 0 : 1)) + move));
    });
    new ResizeObserver(() => draw(key)).observe(el);
  }

  // ---- 화면 ----
  const legend = (key, {target, normal}) => `<span><b class="key-band"></b>정상 ${key === "ttv_um" ? `${normal} 이하` : `${target - normal}–${target + normal}`}</span>
    <span><b class="key-limit"></b>위험 한계</span><span>▲ 주의 ◆ 위험</span>`;

  function build(view) {
    const box = (id, title, unit, body) => `<section class="panel box" aria-labelledby="${id}-title"><h2 id="${id}-title">${title} <small>${unit}</small></h2>${body}</section>`;
    view.innerHTML = `<div class="process-grid">
      ${Object.entries(plots).map(([key, {title, unit}]) => box(key, title, unit,
        `<p class="legend" id="${key}-legend"></p><div class="plot" id="${key}-plot"></div>`)).join("")}
      ${box("equipment", "설비 가동 상태", "", '<ul class="equipment" id="equipment"></ul><p class="legend">마지막 신호와 작업 종료 여부로 추정한 상태입니다.</p>')}
    </div>${box("wafer-alarm", "웨이퍼 알람", data.period, '<ul class="alarm-list" id="wafer-alarms"></ul>')}`;
    for (const [key, plot] of Object.entries(plots)) {
      plot.el = $(`#${key}-plot`);
      setupPlot(key, plot);
    }
  }

  function renderAlert() {
    const active = data.alarms.filter(alarm => !alarm.ended_at).sort((a, b) => b.level - a.level);
    const {inspected, defects, rate} = data.quality;
    const top = active[0];
    const value = top?.value ?? top?.changes.at(-1).value;
    $("#process-alert").className = styles[top?.level ?? 0];
    $("#process-alert").innerHTML = `<div>${top
      ? `<strong>${names[top.level]} · ${itemNames[top.item]} ${fixed(value)} µm</strong><small>${esc(top.equipment_id)} · ${clock(top.started_at)} 발생${active.length > 1 ? ` · 외 ${active.length - 1}건` : ""}</small>`
      : "<strong>진행 중인 알람이 없습니다.</strong>"}</div>
      <div class="rate">불량률 <strong id="defect-rate">${rate === null ? "—" : fixed(rate) + "%"}</strong><small>검사 완료 ${inspected}장 중 ${defects}장</small></div>`;
  }

  function renderLists() {
    $("#equipment").innerHTML = data.equipment.map(({id, name, stage, status, readings, last_at}) => {
      const [label, style] = statusNames[status] ?? ["알 수 없음", "unknown"];
      const values = readings.map(r => `${esc(r.label)} <strong>${esc(r.value)}</strong> ${esc(r.unit)}`).join("<br>");
      return `<li><div><strong>${esc(name)}</strong><p>${esc(id)} · ${esc(stage)}${last_at ? ` · ${clock(last_at)}` : ""}</p></div><span class="value">${values}</span>
        <span class="badge ${style}"><b class="dot"></b>${label}</span></li>`;
    }).join("");
    const alarms = [...data.alarms].sort((a, b) => Boolean(a.ended_at) - Boolean(b.ended_at));
    $("#wafer-alarms").innerHTML = alarms.map(alarm => {
      // 끝난 알람은 가장 높았던 등급으로 표시한다.
      const level = alarm.ended_at ? Math.max(...alarm.changes.map(change => change.level)) : alarm.level;
      const history = alarm.changes.map(change => `${names[change.level]} ${fixed(change.value)}`).join(" → ");
      return `<li>${badge(level)}<div><strong>${itemNames[alarm.item]}</strong><p>${esc(alarm.equipment_id)}${alarm.wafer_id ? ` · ${esc(alarm.wafer_id)}부터` : ""} · ${history} µm</p></div>
        <p>${clock(alarm.started_at)} 발생 · ${alarm.ended_at ? clock(alarm.ended_at) + " 해제" : "<strong>진행 중</strong>"}</p></li>`;
    }).join("") || "<li>최근 알람이 없습니다.</li>";
  }

  function render(view) {
    const controls = $("#process-controls");
    controls.replaceChildren();
    ProcessUI.select(controls, {
      label: "검사 설비", icon: "chip", value: inspector, options: inspectors.map(id => ({value:id, label:id})),
      onChange(id) {
        useInspector(id);
        renderDashboard();
        refresh();
      }
    });
    if (!data?.inspections.length) return;
    if (!view.querySelector("#equipment")) build(view);
    renderAlert();
    for (const [key, plot] of Object.entries(plots)) {
      plot.limit = data.criteria[key];
      plot.items = data.inspections.map(row => ({at: row.measured_at, value: row[key], level: row.levels[key], wafer: row.wafer_id}));
      $(`#${key}-legend`).innerHTML = plot.limit ? legend(key, plot.limit)
        : itemNames[key] ? "적용 중인 기준이 없습니다." : "웨이퍼를 연마할 때의 평균 압력입니다. 원인 추적용이며 등급을 매기지 않습니다.";
      draw(key);
    }
    renderLists();
  }

  function detail(row) {
    const line = (label, value, level) => `<div class="detail-row">${label}<strong>${value}</strong>${level === undefined ? "" : badge(level)}</div>`;
    const t = row.criteria?.thickness_um, v = row.criteria?.ttv_um;
    const limits = [
      t && `기판 두께 ${t.target} ± ${t.normal} µm`,
      v && `TTV ${v.normal} µm 이하`
    ].filter(Boolean);
    return `<div class="detail-row">판정${badge(row.level)}</div>
      ${line("기판 두께 (평균)", fixed(row.thickness_um) + " µm", row.levels.thickness_um)}
      ${line("두께 편차 (TTV)", fixed(row.ttv_um) + " µm", row.levels.ttv_um)}
      ${pointNames.map((name, i) => line(name, fixed(row.points_um?.[i]) + " µm")).join("")}
      ${line(`연마 압력${row.polish_count > 1 ? ` (${row.polish_count}회 평균)` : ""}`, fixed(row.polish_pressure_kpa) + " kPa")}
      ${limits.length ? `<p class="detail-note">검사 당시 정상 범위 · ${esc(limits.join(", "))}</p>` : ""}
      <p class="detail-note">${row.polished_at ? `${clock(row.polished_at)} 연마 (${esc(row.polisher_id)}) · ` : ""}${clock(row.measured_at)} 검사 (${esc(row.equipment_id)})</p>`;
  }

  function criteria() {
    const {thickness_um: t, ttv_um: v} = data.criteria;
    if (!t || !v) return "<p>적용 중인 기준이 없는 항목이 있어 판정 대기로 표시합니다.</p>";
    return `<div class="detail-row">${badge(0)}<p>두께 ${t.target} ± ${t.normal} µm, TTV ${v.normal} µm 이하</p></div>
      <div class="detail-row">${badge(1)}<p>두께 ± ${t.warning} µm 이하, TTV ${v.warning} µm 이하</p></div>
      <div class="detail-row">${badge(2)}<p>두께 ± ${t.warning} µm 초과 또는 TTV ${v.warning} µm 초과</p></div>
      <div class="detail-row">${badge(3)}<p>측정점이 빠졌거나 판정 결과가 없음</p></div>
      <p class="detail-note">현재 적용 중인 시연용 기준입니다. 이전 검사는 검사 당시 기준으로 판정했습니다. 두께는 5점 평균, TTV는 최대와 최소의 차이입니다. 위험인 웨이퍼를 불량으로 집계합니다.</p>`;
  }

  // 종합 현황의 웨이퍼 카드(#22). 검사가 끝난 LOT의 통과·중지를 보여 준다.
  async function card(element) {
    const flow = {running: ["pending", "진행 중"], passed: ["normal", "통과"], stopped: ["danger", "중지"], hold: ["warning", "판정 대기"]};
    const badgeOf = (status) => `<span class="ox-level ox-${flow[status][0]}">${flow[status][1]}</span>`;
    const names = {thickness_um: "기판 두께", ttv_um: "두께 편차"};
    try {
      const response = await fetch("/api/processes?view=lots&process=wafer&limit=20", {cache: "no-store", signal: AbortSignal.timeout(12000)});
      const data = await response.json();
      if (!response.ok || data.source !== "supabase") throw new Error("unavailable");
      const last = data.items[0];
      const stopped = data.items.find((l) => l.status === "stopped");
      const reason = stopped?.reasons?.[0];
      const value = (label, number, unit) => `<div><dt>${label}</dt><dd>${Number.isFinite(number) ? number.toFixed(1) : "—"} ${unit}</dd></div>`;
      const safe = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      element.innerHTML = `<a class="ox-box ox-card" href="#wafer"><h2>웨이퍼 제조 ${last ? badgeOf(last.status) : ""}</h2>` +
        (last ? `<p class="ox-note">${safe(last.lot_id)} · 검사 ${last.wafers}장 중 통과 ${last.passed}장</p>
          <dl>${value("평균 두께", last.thickness_um, "µm")}${value("최대 두께 편차", last.ttv_um, "µm")}</dl>
          <p class="ox-note">${stopped ? `최근 중지 ${safe(stopped.lot_id)} · 통과 ${stopped.passed}장` +
            (reason ? ` · ${names[reason.metric] || safe(reason.metric)} ${reason.value} ${safe(reason.unit)} (v${reason.version})` : "") : "최근 중지된 LOT가 없습니다."}</p>`
          : '<p class="ox-note">검사한 LOT가 없습니다.</p>') + "</a>";
    } catch {
      element.innerHTML = '<p class="ox-box ox-note">웨이퍼 데이터를 가져오지 못했습니다.</p>';
    }
  }

  const page = {
    title: "웨이퍼 제조",
    panel: "웨이퍼 검사 기록",
    get trend() { return data?.trend; },
    get quality() { return data?.quality; },
    useInspector,
    columns: [
      {key: "thickness_um", label: "기판 두께", unit: "µm", icon: "layers"},
      {key: "ttv_um", label: "두께 편차", unit: "µm", icon: "trend"},
      {key: "polish_pressure_kpa", label: "연마 압력", unit: "kPa", icon: "gauge"}
    ],
    item: {key: "wafer_id", label: "웨이퍼", short: row => row.wafer_id.replace(`${row.lot_id}-`, "")},
    pending: true,
    rows: [],
    status: {state: "pending", label: "연결 중", message: "웨이퍼 데이터를 불러오는 중입니다."},
    load, sample, render, detail, criteria, card
  };
  return page;
})();
