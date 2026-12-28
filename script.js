"use strict";

const $ = (selector) => document.querySelector(selector);
const paths = {
  wave: '<path d="M2 12h4l3-9 5 18 3-9h5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2"/>',
  etch: '<path d="M2 7h6v10h8V7h6M2 21h20M12 2v10m-2-2 2 2 2-2"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m7 12 3 3 7-7"/>',
  alert: '<path d="M10.4 4a1.8 1.8 0 0 1 3.2 0l8.2 14a1.9 1.9 0 0 1-1.6 3H3.8a1.9 1.9 0 0 1-1.6-3ZM12 10v4m0 3v.2"/>',
  settings: '<path d="M4 7h9m5 0h2M4 17h2m5 0h9"/><circle cx="15.5" cy="7" r="2.5"/><circle cx="8.5" cy="17" r="2.5"/>',
  wafer: '<circle cx="12" cy="12" r="9"/><path d="M4 9h16M4 15h16M9 4v16M15 4v16"/>',
  layers: '<path d="m2 7 10-5 10 5-10 5-10-5zm0 5 10 5 10-5M2 17l10 5 10-5"/>',
  gauge: '<path d="M3 18a10 10 0 1 1 18 0H3Zm9-5 4-5"/><circle cx="12" cy="13" r="1"/>',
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

const names = ["정상", "주의", "위험", "판정 대기"];
const styles = ["normal", "warning", "danger", "unknown"];
const processes = [["포토", "Photo"], ["식각", "Etch"], ["증착", "Deposition"], ["연마", "CMP"]];
const interval = 30000;
const samples = [];
const events = [];
const active = new Map();
const round = n => Math.round(n * 10) / 10;
const pad = n => String(n).padStart(2, "0");
const date = d => ProcessUI.stamp(d).slice(0, 10);
const time = ProcessUI.clock;
const latest = () => samples.at(-1);
const lineName = id => `LINE ${pad(id)}`;
const badge = level => `<span class="badge ${styles[level]}"><b class="dot"></b>${names[level]}</span>`;
const levelClass = level => level ? `highlight ${styles[level]}` : "";
const metrics = [
  { key: "yield", label: "수율", unit: "%", status: v => v < 95 ? 2 : v < 97 ? 1 : 0 },
  { key: "temperature", label: "장비 온도", unit: "°C", status: v => v >= 80 ? 2 : v >= 75 ? 1 : 0 }
];
const overviewColumns = [
  {key:"yield", label:"평균 수율", unit:"%", changeUnit:"%p", icon:"trend"},
  {key:"temperature", label:"평균 온도", unit:"°C", icon:"temp"},
  {key:"alarms", label:"활성 알람", unit:"건", digits:0, icon:"ring", bars:true}
];
const pages = new Map([["#wafer", waferPage], ["#oxidation", oxidationPage]]);
// 측정값 표 대신 화면 전체를 직접 그리는 메뉴.
const customPages = new Map([
  ["#manage", managePage], ["#flow", flowPage], ["#photo", patternPage], ["#etch", patternPage]
]);
let page;
let custom;
const exampleHistory = new Map();

// load가 있는 공정 화면은 HTTP에서 DB 값을 쓴다. 파일로 직접 열면 시연값을 쓴다.
const live = () => Boolean(page?.load) && hosted;

function latestReadings() {
  return live() ? page.rows : exampleHistory.get(page).rows;
}

// 웨이퍼는 오래된 검사를 고르면 표와 내보내기의 구간만 옮긴다.
function processRows() {
  const rows = latestReadings();
  return page === waferPage ? waferAnalysis.tableRows(rows) : rows;
}

function refreshExample() {
  const {columns, examples} = page;
  // 시연값을 직접 만드는 공정은 오래된 순서의 행 전체를 돌려준다.
  if (page.sample) {
    exampleHistory.set(page, {rows: page.sample()});
    return;
  }
  const state = exampleHistory.get(page) || {rows:[], cursor:0};
  const now = Date.now();
  // 다른 메뉴에 머문 동안 지나간 시점은 표시할 구간만 채운다.
  const elapsed = state.rows.length ? now - state.rows.at(-1).at : interval * examples.length;
  const count = Math.min(examples.length, Math.max(1, Math.floor(elapsed / interval)));
  for (let i = count - 1; i >= 0; i--) {
    const values = examples[state.cursor];
    const row = {at:new Date(now - i * interval), level:values.at(-1)};
    columns.forEach(({key}, index) => { row[key] = values[index]; });
    state.rows.push(row);
    if (state.rows.length > examples.length) state.rows.shift();
    state.cursor = (state.cursor + 1) % examples.length;
  }
  exampleHistory.set(page, state);
}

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

let connection = hosted
  ? {state:"pending", label:"연결 중", message:"공정 데이터를 불러오는 중입니다."}
  : {state:"local", label:"로컬 가상 데이터"};
let lastRequest = 0;

function renderFeedback() {
  const {state, label, message} = live() ? page.status : page ? {
    state: "preview", label: "로컬 시연 데이터",
    message: "파일로 열어 시연값을 표시합니다. 종합 현황의 라인 집계에는 포함되지 않습니다."
  } : connection;
  const busy = !page && requesting;
  $(".simulation").dataset.state = state;
  $("#source").textContent = label;
  $("#feedback").hidden = !message;
  $("#feedback").dataset.state = state;
  $("#feedback span").textContent = message || "";
  $("#retry").hidden = state !== "offline" || busy;
  $("#refresh").disabled = busy;
  $("#refresh").setAttribute("aria-busy", String(busy));
  $("#refresh span").textContent = busy ? "갱신 중" : "새로고침";
  $("#recovery").hidden = Boolean(page) || !$("#recovery").textContent;
  const empty = live() && !page.rows.length;
  $("#analysis").hidden = historyView || empty || (!page && state === "pending");
  for (const selector of [".summary", "main > .panel", "footer"]) $(selector).hidden = empty || (!page && state === "pending");
  // sample이 있는 공정은 표 위의 #process-view, 그 밖의 공정은 표 아래의 #process-detail에 그린다.
  $("#process-detail").hidden = !live() || Boolean(page.sample);
  for (const selector of ["#process-alert", "#process-view"]) $(selector).hidden = empty || !page?.sample;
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
  // 화면별 표시 여부는 renderFeedback에서 결정한다.
  notice.textContent = restored.length
    ? `복구됨 · ${restored.length}건 · ${restored.map(sample => time(new Date(sample.at))).join(", ")}`
    : "";
  serverData = true;
}

function renderDashboard() {
  renderFeedback();
  if (!page && connection.state === "pending") {
    $("#current-status").textContent = "";
    $("#message").textContent = "";
    return;
  }
  if (live() || page?.sample) page.render($(page.sample ? "#process-view" : "#process-detail"));
  if (live() && !page.rows.length) {
    FabTrend.dispose();
    $("#analysis").replaceChildren();
    $("#latest-inspection").hidden = true;
    $("#current-status").textContent = "";
    return;
  }
  const analysis = $("#analysis");
  if (page === waferPage) waferAnalysis.render(analysis, latestReadings());
  else if (page === oxidationPage) oxidationAnalysis.render(analysis, processRows());
  else if (!historyView) renderOverview(analysis);
  renderSummary();
  renderTable();
  const status = page ? names[processRows().at(-1).level] : `활성 알람 ${latest().alarms}건`;
  $("#message").textContent = `${$("#source").textContent}. ${status}`;
}

// 라인 통계와 검사기의 5점 측정은 서로 다른 단위와 갱신 주기를 갖는다.
// 맵을 따로 로드해 검사기 응답이 느리거나 비어 있어도 라인 차트를 사용할 수 있다.
let mapRequest;
let overviewMetric = "yield";
async function showLatestMap(container) {
  const message = text => {
    container.innerHTML = `<div class="analysis-side map-message"><a href="#wafer">${text} ${icon("next")}</a></div>`;
  };
  if (!hosted) {
    waferAnalysis.overview(container, WaferData.createSample().inspections);
    return;
  }
  if (!container.firstChild) message("웨이퍼 검사 이력을 확인하고 있습니다.");
  mapRequest?.abort();
  const controller = new AbortController();
  mapRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const response = await fetch("/api/processes?view=history&equipment_id=INS-01&limit=20", {
      cache:"no-store", signal:controller.signal
    });
    const data = await response.json();
    if (mapRequest !== controller || !container.isConnected) return;
    if (!response.ok || data.source !== "supabase" || !Array.isArray(data.items)) throw new Error("No inspection history");
    const rows = data.items.filter(row => row.stage === "inspect" && Number.isFinite(Date.parse(row.measured_at)))
      .map(row => ({...row, at:new Date(row.measured_at)})).sort((a,b) => a.at - b.at);
    if (rows.length) waferAnalysis.overview(container, rows);
    else message("웨이퍼 검사 대기 중");
  } catch {
    if (mapRequest === controller && container.isConnected) message("웨이퍼 맵을 불러오지 못했습니다. 검사 현황 보기");
  } finally {
    clearTimeout(timeout);
  }
}

function renderOverview(analysis) {
  if (!analysis.querySelector(".overview-trend")) {
    analysis.innerHTML = `<div class="analysis-grid"><div class="overview-trend"></div>
      <div class="wafer-overview"></div></div>`;
  }
  showLatestMap(analysis.querySelector(".wafer-overview"));
  renderLineTrend();
}

function renderLineTrend() {
  const column = overviewColumns.find(col => col.key === overviewMetric);
  const rows = samples;
  FabTrend.render($(".overview-trend"), {
    scope:"overview", title:column.label, unit:column.unit, digits:column.digits ?? 1,
    values:rows.map(row => row[column.key]), times:rows.map(row => row.at),
    metric:column.key, options:overviewColumns, onMetric:key => {
      overviewMetric = key;
      renderLineTrend();
      renderSummary();
    }
  });
}

// 종합 현황의 공정 카드. 저장 데이터가 있는 서버 화면에서만 보인다.
function renderProcessCards() {
  const element = $("#overview-processes");
  element.hidden = !hosted || Boolean(page || custom || historyView);
  if (element.hidden) return;
  waferPage.card(element.children[0]);
  oxidationPage.card(element.children[1]);
  flowPage.cards([...element.children].slice(2));
}

async function refresh() {
  if (custom === patternPage) return patternPage.refresh();
  if (custom) return;
  renderProcessCards();
  if (live()) {
    const target = page;
    await target.load();
    if (page === target) renderDashboard();
    return;
  }
  if (page) {
    refreshExample();
    renderDashboard();
    return;
  }
  if (requesting) return;
  if (!hosted) {
    simulate();
  } else {
    requesting = true;
    renderFeedback();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    let unconfigured = false;
    try {
      const response = await fetch("/api/readings", {cache:"no-store", signal:controller.signal});
      const data = await response.json();
      if (!response.ok) {
        unconfigured = response.status === 503 && data?.error === "not_configured";
        throw new Error("Readings unavailable");
      }
      applyReadings(data);
      connection = {state:"online", label:"Supabase · 가상 데이터"};
    } catch {
      if (!serverData && lastRequest) simulate();
      const reason = unconfigured ? "DB가 설정되지 않았습니다." : "서버 데이터를 가져오지 못했습니다.";
      connection = {
        state:"offline", label:serverData ? "이전 측정값" : "로컬 가상 데이터",
        message: reason + (serverData ? " 마지막으로 받은 값을 표시합니다." : " 로컬 가상값을 표시합니다.")
      };
    } finally {
      clearTimeout(timeout);
      lastRequest = Date.now();
      requesting = false;
    }
    // 요청 도중 공정 메뉴로 이동했다면 현재 화면을 덮어쓰지 않는다.
    if (page || custom) return;
  }
  renderDashboard();
}

function chart({key, unit, bars}, values) {
  if (!values.length) return "";
  const max = Math.max(...values);
  const min = Math.min(...values);
  let drawing;
  if (bars) {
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
      <circle cx="173" cy="${last}" r="4" stroke="var(--panel)" stroke-width="2" fill="currentColor"/>`;
  }
  const description = `최근 ${values.length}회 측정 추이 · 최저 ${min}${unit}, 최고 ${max}${unit}`;
  return `<svg viewBox="0 0 180 90" role="img" aria-label="${description}" preserveAspectRatio="none"><title>${description}</title>${drawing}</svg>`;
}

function comparison(column, values) {
  if (values.length === 1) return "<span>첫 측정</span>";
  if (!values.slice(-2).every(Number.isFinite)) return "<span>직전 비교 불가</span>";
  const diff = Number((values.at(-1) - values.at(-2)).toFixed(column.digits ?? 1));
  const direction = diff > 0 ? "up" : "down";
  const change = diff === 0 ? "<span>변동 없음</span>" :
    `<span class="change-${direction}">${icon(direction, 15)}<span class="sr-only">${diff > 0 ? "상승" : "하락"}</span>${Math.abs(diff).toFixed(column.digits ?? 1)}${column.changeUnit || column.unit}</span>`;
  return "직전 대비 " + change;
}

// 누락된 측정값은 0으로 채우지 않는다.
const decimal = (value, digits) => Number.isFinite(value) ? value.toFixed(digits) : "—";

function metricCard(column, rows, index) {
  const {key, label, unit, digits = 1} = column;
  const values = rows.map(row => row[key]);
  const current = rows.at(-1);
  const alarms = key === "alarms";
  const detail = alarms ? `
    <span class="danger"><b class="dot"></b>위험 <strong id="danger-count">${current.counts[2]}</strong></span>
    <span class="warning"><b class="dot"></b>주의 <strong id="warning-count">${current.counts[1]}</strong></span>` :
    comparison(column, values);
  const choose = !page && !historyView;
  return `<article class="card ${alarms ? "alarms" : ["blue", "teal", "purple"][index]}">
    ${choose ? `<button class="pick-trend" data-series="${key}" aria-label="${label} 추이 보기" aria-pressed="${key === overviewMetric}">${icon("next", 16)}</button>` : ""}
    <h2><i>${icon(column.icon, 21)}</i>${label}</h2>
    <p class="metric"><strong id="${alarms ? "alarms-count" : key}">${decimal(values.at(-1), digits)}</strong> ${unit}</p>
    <div id="${key}-change" class="comparison${alarms ? " counts" : ""}">${detail}</div>
    <div id="${key}-chart" class="chart">${chart(column, values.filter(Number.isFinite))}</div>
  </article>`;
}

$(".summary").onclick = e => {
  const choice = e.target.closest("[data-series]");
  if (!choice) return;
  overviewMetric = choice.dataset.series;
  renderLineTrend();
  $(".summary").querySelectorAll("[data-series]").forEach(el =>
    el.setAttribute("aria-pressed", String(el === choice)));
  if ($(".overview-trend").getBoundingClientRect().bottom < 100) $(".overview-trend").scrollIntoView();
};

function renderSummary() {
  $("#latest-inspection").hidden = page !== waferPage;
  const rows = page ? latestReadings() : samples;
  const columns = page ? page.columns : overviewColumns;
  $(".summary").innerHTML = columns.map((column, i) => metricCard(column, rows, i)).join("");
  $("#current-status").innerHTML = page ? badge(rows.at(-1).level) : "";
  $("#updated").textContent = time(rows.at(-1).at);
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

function processRow(row) {
  const cells = page.columns.map(({key, digits = 1}) =>
    `<td><span class="${levelClass(row.levels?.[key])}">${decimal(row[key], digits)}</span></td>`);
  const {item} = page;
  const id = item && String(row[item.key]).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  const button = item ? `<td><button class="item" aria-haspopup="dialog" aria-label="${id} 상세 보기"><span class="full">${id}</span><span class="short">${item.short(row)}</span></button></td>` : "";
  return `<tr${item ? ` data-id="${id}"` : ""}><td>${time(row.at)}</td>${button}${cells.join("")}<td>${badge(row.level)}</td></tr>`;
}

function processHeaders() {
  const {item} = page;
  const width = item ? 17 : 21;
  const columns = page.columns.map(({key, label, unit}) => [`${label} (${unit})`, width, key]);
  return [["측정 시각", item ? 15 : 21, "at"], ...(item ? [[item.label, 17]] : []), ...columns, ["상태", item ? 17 : 16]];
}

function highlightWafer(id, reveal) {
  for (const row of document.querySelectorAll("#records tbody [data-id]")) {
    if (row.dataset.id !== id) continue;
    row.setAttribute("aria-current", "true");
    if (!reveal) return;
    const scroll = row.closest(".table-scroll");
    const bounds = scroll.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    const top = bounds.top + scroll.querySelector("thead").offsetHeight;
    if (rect.top < top) scroll.scrollTop += rect.top - top;
    else if (rect.bottom > bounds.bottom) scroll.scrollTop += rect.bottom - bounds.bottom;
  }
}

function rowsFor(index) {
  if (historyView) return events.filter(e => !index || (index === 1 ? !e.end : e.end));
  const source = page ? processRows().slice().reverse() : latest().lines;
  const rows = source.filter(line => !index || line.level === index - 1);
  return sortKey ? rows.sort((a, b) => order * (a[sortKey] - b[sortKey])) : rows;
}

function renderTable() {
  const focus = document.activeElement;
  const activeFilter = focus.dataset.filter;
  const activeSort = focus.dataset.sort;
  const activeLine = focus.closest("tr")?.dataset.id;
  const labels = historyView ? ["전체", "진행 중", "종료"] : ["전체", ...names.slice(0, page?.pending ? 4 : 3)];
  $(".filters").innerHTML = labels.map((label, i) =>
    `<button data-filter="${i}" aria-pressed="${filter === i}">${label} <b>${rowsFor(i).length}</b></button>`).join("");
  $("table").className = page ? "measurements" : historyView ? "events" : "lines";
  const headers = page ? processHeaders() : historyView ? eventHeaders : lineHeaders;
  $("thead").innerHTML = "<tr>" + headers.map(([label, width, key]) => {
    const sorting = key === sortKey;
    const dir = sorting ? (order === 1 ? "ascending" : "descending") : "none";
    const symbol = sorting ? (order === 1 ? "up" : "down") : "sort";
    return `<th scope="col" style="--column:${width}%" ${key ? `aria-sort="${dir}"` : ""}>${key ?
      `<button data-sort="${key}">${label}<i>${icon(symbol, 16)}</i></button>` : label}</th>`;
  }).join("") + "</tr>";
  const rows = rowsFor(filter);
  const previous = $("#records tr[aria-current]")?.dataset.id;
  $("tbody").innerHTML = rows.map(page ? processRow : historyView ? eventRow : lineRow).join("");
  if (page === waferPage) highlightWafer(waferAnalysis.selectedId, previous !== waferAnalysis.selectedId);
  $("#empty").hidden = rows.length > 0;
  if (activeFilter) $(`[data-filter="${activeFilter}"]`)?.focus({preventScroll:true});
  if (activeSort) $(`[data-sort="${activeSort}"]`)?.focus({preventScroll:true});
  if (activeLine) ($(`[data-id="${CSS.escape(activeLine)}"] button`) || $('.filters [aria-pressed="true"]')).focus({preventScroll:true});
}

function switchView() {
  if (custom === patternPage) patternPage.close();
  FabTrend.dispose();
  mapRequest?.abort();
  $("#analysis").replaceChildren();
  $("#process-controls").replaceChildren();
  $("#pattern-view").replaceChildren();
  const hash = location.hash;
  page = pages.get(hash);
  custom = customPages.get(hash);
  historyView = hash === "#alarms";
  filter = 0;
  sortKey = "";
  if ($("dialog").open) $("dialog").close();
  const route = page || custom || historyView ? hash : "#overview";
  const pattern = custom === patternPage;
  const monitoring = Boolean(page || pattern);
  if ($("main").dataset.view !== route.slice(1)) window.scrollTo(0, 0);
  $("main").dataset.view = route.slice(1);
  $("main").classList.toggle("monitoring", monitoring);
  $(".process-tabs").hidden = !monitoring;
  $("#monitor").classList.toggle("in-process", monitoring);
  document.querySelectorAll("nav a").forEach(link => {
    if (link.hash === route && link.id !== "monitor") link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  const title = pattern ? (hash === "#photo" ? "포토" : "식각") :
    (page || custom)?.title || (historyView ? "알람 이력" : "종합 현황");
  document.title = `${title} · FabScope`;
  $("h1").textContent = title;
  $("#criteria").hidden = Boolean(page && !page.criteria);
  $("#panel-title").textContent = page?.panel || (historyView ? "알람 이력" : "라인별 공정 현황");
  $(".table-scroll").scrollLeft = 0;
  $("main").classList.toggle("custom", Boolean(custom && !pattern));
  $("#custom-view").hidden = !custom || pattern;
  $("#pattern-view").hidden = !pattern;
  $("#latest-inspection").hidden = true;
  if (page === waferPage) $("#latest-inspection").append($(".summary"));
  else $("#analysis").after($(".summary"));
  if (pattern) {
    $("#current-status").textContent = "";
    $("#refresh").disabled = false;
    $("#refresh").setAttribute("aria-busy", "false");
    $("#refresh span").textContent = "새로고침";
    patternPage.open(route.slice(1), $("#pattern-view"), $("#process-controls"));
    return;
  }
  const due = at => $("#auto").checked && Date.now() - at >= interval;
  const needsRefresh = !custom && (live() || (!page && hosted && (!lastRequest || due(lastRequest))));
  if (!needsRefresh) renderProcessCards();
  if (custom) {
    $("#current-status").textContent = "";
    custom.open($("#custom-view"));
    return;
  }
  if (page && !live() && (!exampleHistory.has(page) || due(processRows().at(-1).at))) refreshExample();
  if (!page && !hosted && due(latest().at)) simulate();
  renderDashboard();
  if (needsRefresh) refresh();
}

function showDetail(title, html) {
  $("#dialog-title").textContent = title;
  $("#detail").innerHTML = html;
  $("dialog").showModal();
}
$("#criteria").onclick = () => showDetail("상태 판정 기준", page ? page.criteria() : `
  <div class="detail-row">${badge(0)}<p>수율 97% 이상, 온도 75°C 미만</p></div>
  <div class="detail-row">${badge(1)}<p>수율 95% 이상 97% 미만<br>또는 온도 75°C 이상 80°C 미만</p></div>
  <div class="detail-row">${badge(2)}<p>수율 95% 미만 또는 온도 80°C 이상</p></div>
  <p class="detail-note">시연용 기준입니다. 수율과 장비 온도 중 더 높은 단계가 라인 상태가 됩니다. 기준을 벗어난 지표마다 알람 1건으로 집계합니다.</p>`);
$("#close").onclick = () => $("dialog").close();
$("tbody").onclick = e => {
  const row = e.target.closest("[data-id]");
  if (!row) return;
  if (page) {
    const found = processRows().find(item => item[page.item.key] === row.dataset.id);
    if (!found) return;
    if (page === waferPage) waferAnalysis.select(row.dataset.id);
    if (e.target.closest("button")) showDetail(row.dataset.id, page.detail(found));
    return;
  }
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
  let data;
  if (page) {
    data = [processHeaders().map(h => h[0]), ...rows.map(row =>
      [date(row.at) + " " + time(row.at), ...(page.item ? [row[page.item.key]] : []), ...page.columns.map(({key}) => row[key]), names[row.level]])];
  } else if (historyView) {
    data = [eventHeaders.map(h => h[0]), ...rows.map(e =>
      [date(e.at) + " " + time(e.at), lineName(e.id), e.label, e.value, names[e.level], e.end ? date(e.end) + " " + time(e.end) : "진행 중"])];
  } else {
    data = [["갱신 시각", "생산 라인", "공정", "수율(%)", "장비 온도(°C)", "알람(건)", "상태"], ...rows.map(line =>
      [date(latest().at) + " " + time(latest().at), lineName(line.id), processes[line.id-1][0], line.yield.toFixed(1), line.temperature.toFixed(1), line.alarms, names[line.level]])];
  }
  const csv = "\uFEFF" + data.map(row => row.join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], {type:"text/csv;charset=utf-8;"}));
  const name = live() ? page.title : page ? "로컬시연_" + page.title : historyView ? "알람이력" : "공정현황";
  a.download = `FabScope_가상_${name}_${date(page ? processRows().at(-1).at : latest().at)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};

let timer;
function schedule() {
  clearInterval(timer);
  if ($("#auto").checked) timer = setInterval(refresh, interval);
}
$("#auto").onchange = schedule;
$("#retry").onclick = () => $("#refresh").click();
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
switchView();
schedule();
