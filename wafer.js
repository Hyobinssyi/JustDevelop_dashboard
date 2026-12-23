"use strict";

const $ = selector => document.querySelector(selector);
const INTERVAL = 30000;
const PAGE = 8;
const levelNames = {normal: "정상", warning: "주의", danger: "위험", unknown: "판정 대기"};
const itemNames = {thickness: "평균 두께", ttv: "두께 편차(TTV)"};
const statusNames = {running: ["가동", "normal"], idle: ["대기", "unknown"], down: ["정지", "danger"]};
const pointNames = ["중앙", "상", "하", "좌", "우"];

const esc = value => String(value ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const clock = new Intl.DateTimeFormat("ko-KR", {timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"});
const time = at => clock.format(new Date(at));
const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";
const badge = (level, name = levelNames[level]) => `<span class="badge ${level}"><b class="dot"></b>${name}</span>`;

let data = null;   // 마지막으로 받은 정상 응답
let rows = [];     // 판정을 마친 검사 결과 (오래된 순)
let filter = "all";
let expanded = false;

// ---- 그래프 ----
const plots = {
  thickness: {el: $("#thickness-plot"), name: "평균 두께", unit: "µm"},
  ttv: {el: $("#ttv-plot"), name: "두께 편차", unit: "µm"},
  pressure: {el: $("#pressure-plot"), name: "연마 압력", unit: "kPa"}
};

// 정상은 원, 주의는 삼각형, 위험은 마름모. 색을 구분하기 어려워도 모양으로 알 수 있다.
function marker(x, y, level) {
  const shape = {warning: `M${x} ${y - 6}l6 10h-12Z`, danger: `M${x} ${y - 7}l7 7-7 7-7-7Z`}[level];
  const fill = {warning: "#f5a315", danger: "#e23d48"}[level] ?? "#2967ed";
  return shape ? `<path d="${shape}" fill="${fill}" stroke="white" stroke-width="2"/>`
    : `<circle cx="${x}" cy="${y}" r="4.5" fill="${fill}" stroke="white" stroke-width="2"/>`;
}

function draw(key) {
  const plot = plots[key];
  const {el, items, limit, name, unit} = plot;
  const width = el.clientWidth, height = el.clientHeight;
  if (!items?.length || !width) return;
  const box = {left: 38, right: width - 12, top: 10, bottom: height - 24};
  const values = items.map(item => item.value).filter(Number.isFinite);
  const isTtv = limit && limit.target === 0;
  let ticks, low, high;
  if (limit) {
    ticks = isTtv ? [0, limit.normal, limit.warning]
      : [-limit.warning, -limit.normal, 0, limit.normal, limit.warning].map(d => limit.target + d);
    const pad = limit.warning * .2;
    low = isTtv ? 0 : Math.min(ticks[0], ...values) - pad;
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
    const top = y(limit.target + limit.normal), bottom = y(isTtv ? 0 : limit.target - limit.normal);
    svg += `<rect x="${box.left}" y="${top}" width="${box.right - box.left}" height="${bottom - top}" fill="#e6f7f1"/>`;
  }
  for (const tick of ticks) {
    const danger = limit && Math.abs(tick - limit.target) === limit.warning;
    svg += `<line x1="${box.left}" x2="${box.right}" y1="${y(tick)}" y2="${y(tick)}" stroke="${danger ? "#e23d48" : "#e0e6ef"}" ${danger ? 'stroke-dasharray="5 4"' : ""}/>
      <text x="${box.left - 7}" y="${y(tick) + 4}" text-anchor="end">${Number(tick.toFixed(1))}</text>`;
  }
  const labels = width < 420 ? 3 : 5;
  for (let n = 0; n < labels; n++) {
    const i = Math.round(n * (items.length - 1) / (labels - 1));
    const anchor = n === 0 ? "start" : n === labels - 1 ? "end" : "middle";
    svg += `<text x="${n === 0 ? box.left : n === labels - 1 ? box.right : x(i)}" y="${height - 4}" text-anchor="${anchor}">${time(items[i].at).slice(0, 5)}</text>`;
  }
  // 측정값이 없는 시점은 선을 잇지 않는다.
  let path = "", pen = false;
  items.forEach((item, i) => {
    if (!Number.isFinite(item.value)) { pen = false; return; }
    path += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(item.value).toFixed(1)}`;
    pen = true;
  });
  svg += `<path d="${path}" fill="none" stroke="#2967ed" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  items.forEach((item, i) => {
    if (Number.isFinite(item.value) && (["warning", "danger"].includes(item.level) || i === items.length - 1)) {
      svg += marker(x(i), y(item.value), item.level);
    }
  });
  const label = `${name} 최근 ${items.length}회, 최저 ${fixed(Math.min(...values))}${unit}, 최고 ${fixed(Math.max(...values))}${unit}. 좌우 화살표로 값을 볼 수 있습니다.`;
  el.innerHTML = `<svg tabindex="0" role="img" aria-label="${label}">${svg}<g class="cursor"></g></svg><div class="tip" role="status" hidden></div>`;
  Object.assign(plot, {x, y, box, width});
}

function point(plot, index) {
  const {el, items, x, y, box, width, unit} = plot;
  const item = items[index];
  const tip = el.querySelector(".tip");
  plot.index = index;
  el.querySelector(".cursor").innerHTML = `<line x1="${x(index)}" x2="${x(index)}" y1="${box.top}" y2="${box.bottom}" stroke="#8a98ac"/>` +
    (Number.isFinite(item.value) ? marker(x(index), y(item.value), item.level) : "");
  tip.innerHTML = `<b>${Number.isFinite(item.value) ? fixed(item.value) + " " + unit : "측정점 누락"}</b>${time(item.at)}` +
    (item.wafer ? `<br>${esc(item.wafer)} · ${levelNames[item.level]}` : "");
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

for (const [key, plot] of Object.entries(plots)) {
  const {el} = plot;
  el.addEventListener("pointermove", event => {
    if (!plot.x) return;
    const position = event.clientX - el.getBoundingClientRect().left;
    const step = plot.x(1) - plot.x(0) || 1;
    point(plot, Math.min(plot.items.length - 1, Math.max(0, Math.round((position - plot.x(0)) / step))));
  });
  el.addEventListener("pointerleave", () => leave(plot));
  el.addEventListener("focusout", () => leave(plot));
  el.addEventListener("keydown", event => {
    const move = {ArrowLeft: -1, ArrowRight: 1}[event.key];
    if (!move || !plot.x) return;
    event.preventDefault();
    const last = plot.items.length - 1;
    point(plot, Math.min(last, Math.max(0, (plot.index ?? last + (move < 0 ? 1 : 0)) + move)));
  });
  new ResizeObserver(() => draw(key)).observe(el);
}

// ---- 화면 ----
function renderSummary() {
  const last = rows.at(-1);
  for (const key of ["thickness", "ttv"]) {
    $("#" + key).textContent = fixed(last[key]);
    $(`#${key}-note`).innerHTML = `${badge(last.levels[key])}<span>${esc(last.wafer_id)}</span>`;
  }
  const {inspected, defects, rate} = WaferData.defectRate(rows);
  $("#rate").textContent = fixed(rate);
  $("#rate-note").textContent = `검사 완료 ${inspected}장 중 ${defects}장 불량`;

  const active = data.alarms.filter(alarm => !alarm.ended_at);
  const danger = active.filter(alarm => alarm.level === "danger").length;
  $("#active").textContent = active.length;
  $("#active-note").textContent = `위험 ${danger} · 주의 ${active.length - danger}`;

  const top = active.find(alarm => alarm.level === "danger") ?? active[0];
  const alert = $("#alert");
  alert.className = `alert ${top?.level ?? "normal"}`;
  // 배너에는 가장 최근 측정값을 보여 주고, 측정점이 빠졌으면 마지막 알람 값을 쓴다.
  const now = top && (last[top.item] ?? top.changes.at(-1)?.value ?? top.value);
  alert.innerHTML = top
    ? `${levelNames[top.level]} · ${itemNames[top.item]} ${fixed(now)} µm <small>${esc(top.equipment_id)} · ${time(top.started_at)} 발생${active.length > 1 ? ` · 외 ${active.length - 1}건` : ""}</small>`
    : "진행 중인 알람이 없습니다.";
}

function renderPlots() {
  for (const key of ["thickness", "ttv"]) {
    const limit = data.criteria[key];
    plots[key].limit = limit;
    plots[key].items = rows.map(row => ({at: row.measured_at, value: row[key], level: row.levels[key], wafer: row.wafer_id}));
    const range = key === "ttv" ? `${limit.normal} 이하` : `${limit.target - limit.normal}–${limit.target + limit.normal}`;
    $(`#${key}-legend`).innerHTML = `<span><b class="key-band"></b>정상 ${range}</span><span><b class="key-limit"></b>위험 한계</span><span>▲ 주의 ◆ 위험</span>`;
  }
  plots.pressure.items = data.signals.map(signal => ({at: signal.measured_at, value: signal.polish_pressure_kpa}));
  Object.keys(plots).forEach(draw);
}

function renderLists() {
  $("#equipment").innerHTML = data.equipment.map(({id, name, stage, status, readings}) => {
    const [label, level] = statusNames[status] ?? ["알 수 없음", "unknown"];
    const values = readings.map(r => `${esc(r.label)} <strong>${esc(r.value)}</strong> ${esc(r.unit)}`).join("<br>");
    return `<li><div><strong>${esc(name)}</strong><p>${esc(id)} · ${esc(stage)}</p></div><span class="value">${values}</span>${badge(level, label)}</li>`;
  }).join("");

  const alarms = [...data.alarms].sort((a, b) => Boolean(a.ended_at) - Boolean(b.ended_at));
  $("#alarm-list").innerHTML = alarms.map(alarm => {
    const peak = alarm.changes.some(change => change.level === "danger") ? "danger" : alarm.level;
    const history = alarm.changes.map(c => `${levelNames[c.level]} ${fixed(c.value)}`).join(" → ");
    return `<li>${badge(alarm.ended_at ? peak : alarm.level)}<div><strong>${itemNames[alarm.item]}</strong>
      <p>${esc(alarm.equipment_id)} · ${esc(alarm.wafer_id)}부터 · ${history} µm</p></div>
      <p>${time(alarm.started_at)} 발생 · ${alarm.ended_at ? time(alarm.ended_at) + " 해제" : "<strong>진행 중</strong>"}</p></li>`;
  }).join("") || "<li>최근 알람이 없습니다.</li>";
}

function renderTable() {
  const focused = document.activeElement?.dataset ?? {};
  const {filter: focusFilter, wafer: focusWafer} = focused;
  const count = level => level === "all" ? rows.length : rows.filter(row => row.level === level).length;
  $("#filters").innerHTML = ["all", "normal", "warning", "danger", "unknown"].map(level =>
    `<button data-filter="${level}" aria-pressed="${filter === level}">${level === "all" ? "전체" : levelNames[level]} <b>${count(level)}</b></button>`).join("");
  const found = rows.filter(row => filter === "all" || row.level === filter).reverse();
  const cell = (row, key) => `<td class="${row.levels[key]}"><span class="${["warning", "danger"].includes(row.levels[key]) ? "highlight" : ""}">${fixed(row[key])}</span></td>`;
  $("#rows").innerHTML = found.slice(0, expanded ? undefined : PAGE).map(row => {
    const short = String(row.wafer_id).replace(`${row.lot_id}-`, "");
    return `<tr><td>${time(row.measured_at)}</td>
      <td><button data-wafer="${esc(row.wafer_id)}" aria-haspopup="dialog" aria-label="${esc(row.wafer_id)} 상세 보기"><span><span class="lot">${esc(row.lot_id)}-</span>${esc(short)}</span></button></td>
      ${cell(row, "thickness")}${cell(row, "ttv")}<td>${badge(row.level)}</td></tr>`;
  }).join("");
  $("#empty").hidden = found.length > 0;
  $("#more").hidden = found.length <= PAGE;
  $("#more").textContent = expanded ? "접기" : `${found.length - PAGE}장 더 보기`;
  if (focusFilter) $(`[data-filter="${focusFilter}"]`)?.focus({preventScroll: true});
  if (focusWafer) document.querySelector(`[data-wafer="${CSS.escape(focusWafer)}"]`)?.focus({preventScroll: true});
}

function render() {
  renderSummary();
  renderPlots();
  renderLists();
  renderTable();
  $("#updated").textContent = time(rows.at(-1).measured_at);
  const {thickness, ttv} = data.criteria;
  $("#criteria-note").textContent = `시연용 기준 · 두께 ${thickness.target} ± ${thickness.normal} µm, TTV ${ttv.normal} µm 이하 정상`;
}

function setSource(state, label) {
  $("#source").dataset.state = state;
  $("#source-label").textContent = label;
}

let requesting = false;
async function refresh() {
  if (requesting) return;
  requesting = true;
  $("#refresh").setAttribute("aria-busy", "true");
  try {
    const next = await WaferData.load();
    if (!next?.criteria || !["inspections", "signals", "equipment", "alarms"].every(key => Array.isArray(next[key]))) {
      throw new Error("Invalid wafer data");
    }
    data = next;
    rows = data.inspections.map(row => WaferData.evaluate(row, data.criteria))
      .sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at));
    $("#content").hidden = rows.length === 0;
    $("#no-data").hidden = rows.length > 0;
    if (rows.length) render();
    $("#error").hidden = true;
    if (data.source === "supabase") setSource("online", "Supabase · 가상 데이터");
    else setSource("offline", "예시 데이터 · DB 미연결");
  } catch (error) {
    console.error(error);
    $("#error").textContent = data
      ? "새 데이터를 불러오지 못했습니다. 마지막으로 받은 값을 표시합니다."
      : "데이터를 불러오지 못했습니다. 새로고침을 눌러 다시 시도해 주세요.";
    $("#error").hidden = false;
    setSource("offline", data ? "이전 데이터 · 연결 오류" : "연결 오류");
  } finally {
    $("#loading").hidden = true;
    $("#refresh").removeAttribute("aria-busy");
    requesting = false;
  }
}

$("#filters").onclick = event => {
  const button = event.target.closest("button");
  if (!button) return;
  filter = button.dataset.filter;
  expanded = false;
  renderTable();
};
$("#more").onclick = () => { expanded = !expanded; renderTable(); };
$("#rows").onclick = event => {
  const id = event.target.closest("[data-wafer]")?.dataset.wafer;
  const row = rows.find(item => item.wafer_id === id);
  if (!row) return;
  // 이 웨이퍼를 연마하던 시점의 압력을 찾아 원인 추적에 쓴다.
  const signal = data.signals.find(item => item.measured_at === row.polished_at);
  $("#dialog-title").textContent = row.wafer_id;
  $("#detail").innerHTML = `
    <div class="detail-row">판정${badge(row.level)}</div>
    <div class="detail-row">평균 두께<strong>${fixed(row.thickness, 2)} µm</strong>${badge(row.levels.thickness)}</div>
    <div class="detail-row">두께 편차 (TTV)<strong>${fixed(row.ttv, 2)} µm</strong>${badge(row.levels.ttv)}</div>
    ${pointNames.map((name, i) => `<div class="detail-row">${name}<strong>${fixed(row.points_um?.[i])} µm</strong></div>`).join("")}
    <div class="detail-row">연마 당시 압력 (${esc(row.polisher_id)})<strong>${signal ? fixed(signal.polish_pressure_kpa) + " kPa" : "기록 없음"}</strong></div>
    <p class="detail-note">${time(row.measured_at)} 검사 · ${esc(row.equipment_id)}</p>`;
  $("dialog").showModal();
};
$("#close").onclick = () => $("dialog").close();

let timer;
function schedule() {
  clearInterval(timer);
  if ($("#auto").checked) timer = setInterval(refresh, INTERVAL);
}
$("#auto").onchange = schedule;
$("#refresh").onclick = () => { refresh(); schedule(); };
refresh();
schedule();
