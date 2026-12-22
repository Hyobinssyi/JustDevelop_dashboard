"use strict";

const $ = (selector) => document.querySelector(selector);
const paths = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  bell: '<path d="M5 10a7 7 0 1 1 14 0c0 4 1 5 2 7H3c1-2 2-3 2-7Zm5 10a2.4 2.4 0 0 0 4 0"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  refresh: '<path d="M20 4v6h-6M4 20v-6h6m10-4a8.2 8.2 0 0 0-15-2m-1 6a8.2 8.2 0 0 0 15 2"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  trend: '<path d="m2 17 7-7 4 4 9-9m-7 0h7v7"/>',
  temp: '<path d="M9 13.1V5a3 3 0 0 1 6 0v8.1a5 5 0 1 1-6 0ZM12 10v7"/><circle cx="12" cy="17" r="1" fill="currentColor"/>',
  chip: '<rect x="5" y="5" width="14" height="14" rx="2"/><rect x="9" y="9" width="6" height="6" rx="1"/><path d="M9 2v3m6-3v3m-6 14v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3"/>',
  sort: '<path d="m8 9 4-4 4 4m-8 6 4 4 4-4"/>',
  up: '<path d="M12 20V4m-6 6 6-6 6 6"/>',
  down: '<path d="M12 4v16m-6-6 6 6 6-6"/>',
  next: '<path d="m9 6 6 6-6 6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>'
};
paths.ring = paths.bell + '<path d="M2 7q.5-3 3-5m17 5q-.5-3-3-5"/>';
function icon(name, size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
document.querySelectorAll("[data-icon]").forEach(el => {
  el.innerHTML = icon(el.dataset.icon, el.closest(".card") ? 21 : el.closest("footer") ? 16 : 18);
});

const names = ["정상", "주의", "위험"];
const styles = ["normal", "warning", "danger"];
const processes = [["포토", "Photo"], ["식각", "Etch"], ["증착", "Deposition"], ["연마", "CMP"]];
const interval = 30000;
const samples = [];
const events = [];
const active = new Map();
const round = n => Math.round(n * 10) / 10;
const pad = n => String(n).padStart(2, "0");
const date = d => `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
const time = d => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const latest = () => samples.at(-1);
const lineName = id => `LINE ${pad(id)}`;
const badge = level => `<span class="badge ${styles[level]}"><b class="dot"></b>${names[level]}</span>`;
const levelClass = level => level ? `highlight ${styles[level]}` : "";
const metrics = [
  { key: "yield", label: "수율", unit: "%", status: v => v < 95 ? 2 : v < 97 ? 1 : 0 },
  { key: "temperature", label: "장비 온도", unit: "°C", status: v => v >= 80 ? 2 : v >= 75 ? 1 : 0 }
];

// 한 라인에서 두 지표가 동시에 기준을 벗어나면 알람은 두 건으로 집계한다.
function record(readings, at) {
  const totals = {yield: 0, temperature: 0, counts: [0, 0, 0]};
  const lines = readings.map(([y, t], index) => {
    const line = {id: index + 1, yield: y, temperature: t, level: 0, alarms: 0, levels: {}};
    for (const {key, status, label, unit} of metrics) {
      totals[key] += line[key];
      const level = status(line[key]);
      line.levels[key] = level;
      line.level = Math.max(line.level, level);
      if (level) {
        totals.counts[level]++;
        line.alarms++;
      }
      const eventKey = `${index}-${key}`;
      const previous = active.get(eventKey);
      if ((previous?.level ?? 0) === level) continue;
      if (previous) {
        previous.end = at;
        active.delete(eventKey);
      }
      if (level) {
        const event = {id: line.id, at, label, level, value: line[key].toFixed(1) + unit};
        active.set(eventKey, event);
        events.unshift(event);
      }
    }
    return line;
  });
  for (const {key} of metrics) totals[key] = round(totals[key] / lines.length);
  totals.alarms = totals.counts[1] + totals.counts[2];
  samples.push({lines, at, ...totals});
  if (samples.length > 20) samples.shift();
  // 활성 알람은 유지하고 종료된 이력만 오래된 순서로 제한한다.
  while (events.length > 200) events.splice(events.findLastIndex(e => e.end), 1);
}

// 최초 표시용 30초 간격의 가상 측정값. 각 행은 라인 1~4의 수율과 온도이다.
const start = Date.now();
const seed = [
  [98.1,69,96.1,76,94.1,81,97.3,65], [98.6,70,96.6,77,94.5,83,97.7,66],
  [98.5,69.8,97.2,77,94.9,84,98.1,67], [98.2,70,96.3,76,94.6,83,98.2,66],
  [98.9,69,97.1,74,95.4,82,98.0,65], [99.1,68,97.3,72,95.9,79,98.3,64],
  [99.2,67.5,96.8,73,95.8,80,98.1,64], [98.8,70,96.1,76,95.3,83,98.1,66],
  [98.1,72,95.7,77,94.8,85,97.9,67], [98.4,71,96.4,76,95.3,82,97.6,65],
  [98.7,70,97.2,74,95.5,83,98.2,66], [99.1,70,97.6,74,96.3,82,98.4,66],
  [99.2,69,97.3,73,96.1,80,98.5,65], [98.9,69,96.5,73,95.7,79,98.2,66],
  [98.6,69,96.4,74,95.2,81,98.1,64], [98.8,70,96.6,75,95.6,81,98.3,65],
  [99.1,71,97.1,77,96.1,84,98.4,67], [98.9,70,96.8,76,95.8,83,98.2,66],
  [98.8,69,96.3,73,95.6,83,98.5,66], [99.2,68.4,96.8,72.2,95.7,83.6,98.7,65.4]
];
seed.forEach((row, i) => record(processes.map((_, j) => row.slice(j * 2, j * 2 + 2)),
  new Date(start - (seed.length - i - 1) * interval)));

function simulate() {
  const base = seed.at(-1);
  const readings = latest().lines.map((line, i) => {
    const vary = (v, target, range) => round(v + (target - v) * .3 + (Math.random() * 2 - 1) * range);
    return [Math.min(100, vary(line.yield, base[i * 2], .65)),
      vary(line.temperature, base[i * 2 + 1], 2.2)];
  });
  record(readings, new Date());
}

const hosted = ["http:", "https:"].includes(location.protocol);
let serverData = false;
let requesting = false;

function setSource(state, label, description) {
  const indicator = $(".simulation");
  indicator.dataset.state = state;
  indicator.title = description;
  $("#source").textContent = label;
}

// 시간과 측정값을 모두 확인한 후에만 화면의 데이터를 교체한다.
function applyReadings(data) {
  if (data?.source !== "supabase" || !Array.isArray(data.samples) || !data.samples.length) {
    throw new Error("No readings");
  }
  const unique = new Map();
  for (const {at, readings} of data.samples) {
    const timestamp = Date.parse(at);
    if (typeof at !== "string" || !Number.isFinite(timestamp) ||
        !Array.isArray(readings) || readings.length !== processes.length ||
        !readings.every(pair => Array.isArray(pair) && pair.length === 2 &&
          pair.every(Number.isFinite) && pair[0] >= 0 && pair[0] <= 100 && Math.abs(pair[1]) <= 10000)) {
      throw new Error("Invalid readings");
    }
    unique.set(timestamp, readings);
  }
  const windowRows = [...unique].sort(([a], [b]) => a - b);
  // 시간 또는 값이 맞지 않으면 다른 DB의 이력이 섞이지 않게 처음부터 다시 계산한다.
  const lastTime = latest().at.getTime();
  const continuous = serverData && unique.has(lastTime) && samples.every(({at, lines}) => {
    const row = unique.get(at.getTime());
    return !row || lines.every((line, i) => line.yield === row[i][0] && line.temperature === row[i][1]);
  });
  if (!continuous) {
    samples.length = 0;
    events.length = 0;
    active.clear();
  }
  for (const [timestamp, readings] of windowRows) {
    if (!continuous || timestamp > lastTime) record(readings, new Date(timestamp));
  }
  const restored = data.samples.filter(sample => sample.recovered === true);
  const notice = $("#recovery");
  notice.hidden = restored.length === 0;
  notice.textContent = restored.length
    ? `복구됨 · ${restored.length}건 · ${restored.map(sample => time(new Date(sample.at))).join(", ")}`
    : "";
  serverData = true;
}

async function refresh(initial = false) {
  if (requesting) return;
  if (!hosted) {
    simulate();
  } else {
    requesting = true;
    $("#refresh").setAttribute("aria-busy", "true");
    if (initial) setSource("pending", "가상 데이터 · 연결 중", "Supabase 연결 확인 중");
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let unconfigured = false;
    try {
      const response = await fetch("/api/readings", {cache: "no-store", signal: controller.signal});
      const data = await response.json();
      if (!response.ok) {
        unconfigured = response.status === 503 && data?.error === "not_configured";
        throw new Error("Readings unavailable");
      }
      applyReadings(data);
      setSource("online", "Supabase · 가상 데이터", "Supabase에서 가져온 가상 데이터입니다.");
    } catch {
      if (!serverData && !initial) simulate();
      const reason = unconfigured ? "DB 미설정" : "DB 연결 오류";
      const label = serverData ? "이전 가상값" : "로컬 가상값";
      setSource("offline", `${label} · ${reason}`, serverData
        ? "마지막으로 받은 데이터를 표시합니다. 새로고침으로 다시 연결할 수 있습니다."
        : "브라우저에서 생성한 가상 데이터를 표시합니다.");
    } finally {
      clearTimeout(timeout);
      requesting = false;
      $("#refresh").removeAttribute("aria-busy");
    }
  }
  renderSummary();
  renderTable();
  $("#message").textContent = `${$("#source").textContent}. 활성 알람 ${latest().alarms}건`;
}

// 세 차트 모두 같은 시점의 전체 라인 집계값을 사용한다.
function chart(key) {
  const values = samples.map(s => s[key]);
  const max = Math.max(...values);
  const min = Math.min(...values);
  let drawing;
  if (key === "alarms") {
    drawing = values.map((v, i) => {
      const h = 70 * v / Math.max(5, max);
      return `<rect x="${(20 - values.length + i) * 9}" y="${84-h}" width="5.8" height="${h}" rx="2.5" fill="currentColor" opacity="${i === values.length - 1 ? 1 : .38 + v * .09}"/>`;
    }).join("");
  } else {
    const points = values.map((v, i) => [values.length === 1 ? 173 : 3 + i * 170 / (values.length - 1), max === min ? 42 : 68 - 55 * (v - min) / (max - min)]);
    let path = `M${points[0]}`;
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i], [px, py] = points[i-1];
      const dy1 = (y - points[Math.max(0, i-2)][1]) / 6;
      const dy2 = (points[Math.min(points.length-1, i+1)][1] - py) / 6;
      path += ` C${px+3} ${py+dy1} ${x-3} ${y-dy2} ${x} ${y}`;
    }
    const last = points.at(-1)[1];
    drawing = `<defs><linearGradient id="fill-${key}" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity=".25"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/>
      </linearGradient></defs>
      <path d="${path} L173 87 H${points[0][0]}Z" fill="url(#fill-${key})"/>
      <path d="${path}" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>
      <circle cx="173" cy="${last}" r="5" stroke="white" stroke-width="2" fill="currentColor"/>`;
  }
  const unit = key === "alarms" ? "건" : key === "yield" ? "%" : "°C";
  const description = `최근 ${values.length}회 측정 추이 · 최저 ${min}${unit}, 최고 ${max}${unit}`;
  $("#" + key + "-chart").innerHTML = `<svg viewBox="0 0 180 90" role="img" aria-label="${description}" preserveAspectRatio="none"><title>${description}</title>${drawing}</svg>`;
}

function renderSummary() {
  const current = latest();
  for (const {key} of metrics) {
    $("#" + key).textContent = current[key].toFixed(1);
    chart(key);
    if (samples.length === 1) {
      $("#" + key + "-change").innerHTML = "<span>첫 측정</span>";
      continue;
    }
    const diff = round(current[key] - samples.at(-2)[key]);
    const direction = diff > 0 ? "up" : "down";
    const change = diff === 0 ? "<span>변동 없음</span>" : `<span class="change-${direction}">${icon(direction, 15)}<span class="sr-only">${diff > 0 ? "상승" : "하락"}</span>${Math.abs(diff).toFixed(1)}${key === "yield" ? "%p" : "°C"}</span>`;
    $("#" + key + "-change").innerHTML = `직전 대비 ${change}`;
  }
  $("#alarms-count").textContent = current.alarms;
  $("#warning-count").textContent = current.counts[1];
  $("#danger-count").textContent = current.counts[2];
  chart("alarms");
  $("#updated").textContent = time(current.at);
}

let historyView = false;
let filter = 0;
let sortKey = "";
let order = 1;
const lineHeaders = [["생산 라인", 19, "id"], ["공정", 17], ["수율", 21, "yield"], ["장비 온도", 16, "temperature"], ["알람", 12, "alarms"], ["상태", 11], ["", 4]];
const eventHeaders = [["발생 시각", 24], ["생산 라인", 16], ["항목", 15], ["발생 값", 13], ["등급", 13], ["종료 시각", 19]];
const eventTime = d => `${date(d).slice(5)} ${time(d)}`;

function lineRow(line) {
  const {id, levels, level, alarms} = line;
  const [kr, en] = processes[id - 1];
  return `<tr class="line-row" data-id="${id}">
    <td><button class="line-id" data-process="${kr}" aria-label="${lineName(id)} ${kr} 상세 보기" aria-haspopup="dialog"><i>${icon("chip", 22)}</i>${lineName(id)}</button></td>
    <td>${kr}<span class="process">${en}</span></td>
    <td><span class="inline reading ${levelClass(levels.yield)}">${line.yield.toFixed(1)}%<span class="progress"><b style="width:${line.yield}%"></b></span></span></td>
    <td><span class="inline reading ${levelClass(levels.temperature)}"><i>${icon("temp")}</i>${line.temperature.toFixed(1)}°C</span></td>
    <td><span class="inline alarm-total ${levelClass(level)}"><i>${icon("bell")}</i>${alarms}건</span></td>
    <td>${badge(level)}</td>
    <td class="arrow"><i>${icon("next")}</i></td>
  </tr>`;
}

function eventRow(e) {
  return `<tr><td>${eventTime(e.at)}</td><td>${lineName(e.id)}</td><td>${e.label}<span class="event-value">${e.value}</span></td>
    <td>${e.value}</td><td>${badge(e.level)}</td><td>${e.end ? eventTime(e.end) : "진행 중"}</td></tr>`;
}

function rowsFor(index) {
  if (historyView) return events.filter(e => !index || (index === 1 ? !e.end : e.end));
  const rows = latest().lines.filter(line => !index || line.level === index - 1);
  return sortKey ? rows.sort((a, b) => order * (a[sortKey] - b[sortKey])) : rows;
}

function renderTable() {
  const focus = document.activeElement;
  const activeFilter = focus.dataset.filter;
  const activeSort = focus.dataset.sort;
  const activeLine = focus.closest("tr")?.dataset.id;
  const labels = historyView ? ["전체", "진행 중", "종료"] : ["전체", ...names];
  $(".filters").innerHTML = labels.map((label, i) =>
    `<button data-filter="${i}" aria-pressed="${filter === i}">${label} <b>${rowsFor(i).length}</b></button>`).join("");
  $("table").className = historyView ? "events" : "lines";
  const headers = historyView ? eventHeaders : lineHeaders;
  $("thead").innerHTML = "<tr>" + headers.map(([label, width, key]) => {
    const sorting = key === sortKey;
    const dir = sorting ? (order === 1 ? "ascending" : "descending") : "none";
    const symbol = sorting ? (order === 1 ? "up" : "down") : "sort";
    return `<th scope="col" style="--column:${width}%" ${key ? `aria-sort="${dir}"` : ""}>${key ?
      `<button data-sort="${key}">${label}<i>${icon(symbol, 16)}</i></button>` : label}</th>`;
  }).join("") + "</tr>";
  const rows = rowsFor(filter);
  $("tbody").innerHTML = rows.map(historyView ? eventRow : lineRow).join("");
  $("#empty").hidden = rows.length > 0;
  if (activeFilter) $(`[data-filter="${activeFilter}"]`)?.focus({preventScroll:true});
  if (activeSort) $(`[data-sort="${activeSort}"]`)?.focus({preventScroll:true});
  if (activeLine) ($(`[data-id="${activeLine}"] button`) || $('.filters [aria-pressed="true"]')).focus({preventScroll:true});
}

function switchView() {
  historyView = location.hash === "#alarms";
  filter = 0;
  sortKey = "";
  document.querySelectorAll("nav a").forEach(link => {
    if ((link.hash === "#alarms") === historyView) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  $("#panel-title").textContent = historyView ? "알람 이력" : "라인별 공정 현황";
  $(".table-scroll").scrollLeft = 0;
  renderTable();
}

function showDetail(title, html) {
  $("#dialog-title").textContent = title;
  $("#detail").innerHTML = html;
  $("dialog").showModal();
}
$("#criteria").onclick = () => showDetail("상태 판정 기준", `
  <div class="detail-row">${badge(0)}<p>수율 97% 이상, 온도 75°C 미만</p></div>
  <div class="detail-row">${badge(1)}<p>수율 95% 이상 97% 미만<br>또는 온도 75°C 이상 80°C 미만</p></div>
  <div class="detail-row">${badge(2)}<p>수율 95% 미만 또는 온도 80°C 이상</p></div>
  <p class="detail-note">시연용 기준입니다. 수율과 장비 온도 중 더 높은 단계가 라인 상태가 됩니다. 기준을 벗어난 지표마다 알람 1건으로 집계합니다.</p>`);
$("#close").onclick = () => $("dialog").close();
$("tbody").onclick = e => {
  const row = e.target.closest("[data-id]");
  if (!row) return;
  const line = latest().lines[Number(row.dataset.id) - 1];
  const readings = metrics.map(({key, label, unit}) =>
    `<div class="detail-row">${label}<strong>${line[key].toFixed(1)}${unit}</strong>${badge(line.levels[key])}</div>`).join("");
  showDetail(`${lineName(line.id)} · ${processes[line.id - 1][0]}`, `
    <div class="detail-row">라인 상태${badge(line.level)}</div>${readings}
    <div class="detail-row">활성 알람<strong>${line.alarms}건</strong></div>
    <p class="detail-note">${date(latest().at)} ${time(latest().at)} 기준 가상 데이터</p>`);
};
$(".filters").onclick = e => {
  const button = e.target.closest("button");
  if (!button) return;
  filter = Number(button.dataset.filter);
  renderTable();
};
$("thead").onclick = e => {
  const button = e.target.closest("button");
  if (!button) return;
  const key = button.dataset.sort;
  order = sortKey === key ? -order : 1;
  sortKey = key;
  renderTable();
};

$("#download").onclick = () => {
  const rows = rowsFor(filter);
  const data = historyView ? [eventHeaders.map(h => h[0]), ...rows.map(e =>
    [date(e.at) + " " + time(e.at), lineName(e.id), e.label, e.value, names[e.level], e.end ? date(e.end) + " " + time(e.end) : "진행 중"])]
    : [["갱신 시각", "생산 라인", "공정", "수율(%)", "장비 온도(°C)", "알람(건)", "상태"], ...rows.map(line =>
      [date(latest().at) + " " + time(latest().at), lineName(line.id), processes[line.id-1][0], line.yield.toFixed(1), line.temperature.toFixed(1), line.alarms, names[line.level]])];
  const csv = "\uFEFF" + data.map(row => row.join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], {type:"text/csv;charset=utf-8;"}));
  a.download = `FabScope_가상_${historyView ? "알람이력" : "공정현황"}_${date(latest().at)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

let timer;
function schedule() {
  clearInterval(timer);
  if ($("#auto").checked) timer = setInterval(refresh, interval);
}
$("#auto").onchange = schedule;
$("#refresh").onclick = () => {
  refresh();
  schedule();
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
    $("#refresh svg").animate([{transform: "rotate(0)"}, {transform: "rotate(360deg)"}], {duration: 450, easing: "ease-out"});
  }
};
function updateClock() {
  const now = new Date();
  $("#today").textContent = date(now);
  $("#clock").textContent = time(now);
}
window.addEventListener("hashchange", switchView);
updateClock();
setInterval(updateClock, 1000);
renderSummary();
switchView();
if (hosted) refresh(true);
schedule();
