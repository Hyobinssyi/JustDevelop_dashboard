"use strict";

// LOT 추적 (#22): 한 LOT가 공정을 지나는 과정과 멈춘 공정, 근거를 보여 준다.
const flowPage = (() => {
  const STEPS = [
    {id: "wafer", name: "웨이퍼"}, {id: "oxidation", name: "산화"},
    {id: "photo", name: "포토", metric: "선폭", condition: "노광량", key: "exposure_mj_cm2", unit: "mJ/cm²"},
    {id: "etch", name: "식각", metric: "식각 깊이", condition: "고주파 전력", key: "rf_power_w", unit: "W"},
    {id: "deposition", name: "증착", metric: "막 두께", condition: "챔버 온도", key: "chamber_temp_c", unit: "°C"},
    {id: "cmp", name: "CMP", metric: "남은 막 두께", condition: "연마 압력", key: "polish_pressure_kpa", unit: "kPa"}
  ];
  // 산화와 1층 포토 사이에 한 번만 한다 (#38).
  const IMPLANT = {id: "implant", name: "이온주입", metric: "면저항"};
  const METAL = {id: "metal", name: "금속 배선", metric: "배선 저항", condition: "구리 채움 전류",
    key: "copper_current_a", unit: "A"};
  const FILL = {id: "metal_fill", name: "구리 채우기"};
  const BACK = [...STEPS.slice(2), METAL];
  const LAYER = [...STEPS.slice(2, 5), FILL, STEPS[5], METAL];
  const screen = () => ["#flow", "#metal"].includes(location.hash);
  const metalScreen = () => location.hash === "#metal";
  const METRIC = {thickness_um: "기판 두께", ttv_um: "두께 편차", furnace_temp_c: "확산로 온도",
    oxide_thickness_nm: "산화막 두께", nonuniformity_pct: "비균일도", cd_nm: "선폭", etch_depth_nm: "식각 깊이",
    film_thickness_nm: "막 두께", remaining_thickness_nm: "남은 막 두께",
    barrier_thickness_nm: "배리어 막 두께", wiring_resistance_ohm: "배선 저항", open_count: "끊김 (Open)", short_count: "붙음 (Short)",
    sheet_resistance_ohm_sq: "면저항", implant_depth_nm: "주입 깊이"};
  const POSITION = {inlet: "입구", middle: "중앙", outlet: "출구"};
  const STATUS = {running: ["pending", "진행 중"], passed: ["normal", "통과"], stopped: ["danger", "중지"],
    hold: ["warning", "판정 대기"], waiting: ["pending", "다음 공정 대기"], done: ["normal", "전 공정 통과"], missed: ["pending", "미투입"]};
  const LEVEL = {normal: "정상", warning: "주의", danger: "위험"};
  const FILTERS = [["all", "전체"], ["active", "진행"], ["done", "완료"], ["stopped", "중지"]];
  const URL = "/api/processes?view=lots&limit=200";
  const WAIT_LIMIT = 6 * 3600000; // 생성기가 앞 공정을 되돌아보는 시간

  let root;
  let items = null;
  let lots = [];
  let picked = null;
  let linkedLot = null;
  let filter = "all";
  let step = "photo";
  let condition = [];
  let failed = false;
  let evidence = null;
  let evidenceRequest = 0;
  let request = 0;
  let routeRules = [];

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const clock = (iso) => iso ? new Date(iso).toLocaleString("ko-KR",
    {timeZone: "Asia/Seoul", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false}) : "—";
  const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";
  const chip = (status) => `<span class="ox-level ox-${STATUS[status][0]}">${STATUS[status][1]}</span>`;
  const rule = (r) => ["open_count", "short_count"].includes(r.metric) ? `0건 허용 (v${r.version})` : `${r.target === null ? "" : `${r.target} ${esc(r.unit)} ±`}${r.warning_limit} ${esc(r.limit_unit)} (v${r.version})`;
  const reason = (r) => `${METRIC[r.metric] || esc(r.metric)}${r.position ? ` (${POSITION[r.position]})` : ""} ` +
    `${fixed(r.value)} ${esc(r.unit)} · 한계 ${rule(r)}`;

  // 공정별 행을 LOT별로 묶는다. 웨이퍼 기록이 없는 이전 산화 시연 배치는 뺀다.
  function group(rows, now = Date.now(), rules = []) {
    const map = new Map();
    const key = (id, layer) => `${layer ?? 0}:${id}`;
    for (const row of rows) {
      if (!map.has(row.lot_id)) map.set(row.lot_id, new Map());
      map.get(row.lot_id).set(key(row.process, row.layer_no), row);
    }
    const starts = new Map(rules.map(rule => [rule.process, Date.parse(rule.first_lot_at)]));
    const intended = (process, wafer) => Date.parse(wafer.started_at) >= starts.get(process);
    const observedImplantStart = Math.min(...[...map.values()].filter(jobs =>
      jobs.has(key("implant")) && jobs.has(key("wafer"))
    ).map(jobs => Date.parse(jobs.get(key("wafer")).started_at)));
    const expectedLayers = rules.find(rule => rule.process === "metal")?.total_layers;
    const tracked = [];
    for (const [id, jobs] of map) {
      const wafer = jobs.get(key("wafer"));
      if (!wafer) continue;
      const total = [...jobs.values()].find(row => row.total_layers)?.total_layers ||
        (intended("metal", wafer) && Number.isInteger(expectedLayers) && expectedLayers > 0 ? expectedLayers : 0);
      const photoStarted = [...jobs.values()].some(row => row.process === "photo");
      const implant = jobs.has(key("implant")) || (starts.has("implant") ? intended("implant", wafer) :
        !photoStarted && Date.parse(wafer.started_at) >= observedImplantStart);
      const front = [...STEPS.slice(0, 2), ...(implant ? [IMPLANT] : [])];
      const entries = total ? [
        ...front,
        ...Array.from({length: total}, (_, i) => LAYER.map(step => ({...step, layer: i + 1}))).flat()
      ] : [...front, ...STEPS.slice(2)];
      const route = entries.map(step => ({...step, row: jobs.get(key(step.id, step.layer))}));
      const latest = route.findLast(item => item.row);
      const {status, last_at} = latest.row;
      const done = total ? latest.id === "metal" && latest.layer === total : latest.id === "cmp";
      const state = status !== "passed" ? status : done ? "done"
        : now - Date.parse(last_at) > WAIT_LIMIT ? "missed" : "waiting";
      const latestIndex = route.indexOf(latest);
      route.forEach((item, index) => {
        if (item.row) return;
        item.absence = index < latestIndex ? "기록 없음" :
          ["stopped", "missed"].includes(state) ? "미투입" : "투입 전";
      });
      tracked.push({id, route, latest, last: latest.id, total, state, started_at:wafer.started_at});
    }
    return tracked.sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at));
  }
  const layerName = (layer, total) => layer ? `${layer}층 / 전체 ${total}층` : "";
  const matches = (lot) => filter === "all" || lot.state === filter ||
    (filter === "active" && ["running", "waiting", "hold"].includes(lot.state));

  async function get(url) {
    const response = await fetch(url, {cache: "no-store", signal: AbortSignal.timeout(12000)});
    const data = await response.json();
    if (!response.ok || data.source !== "supabase" || !Array.isArray(data.items)) throw new Error("unavailable");
    return data.items;
  }

  async function load() {
    const mine = ++request;
    if (!hosted) return render();
    try {
      const target = metalScreen() ? "metal" : step;
      const [rows, history, rules] = await Promise.all([
        get(URL),
        get(`/api/processes?view=history&process=${target}&limit=10`),
        get("/api/processes?view=lot_routes").catch(() => routeRules)
      ]);
      if (mine !== request) return;
      // 상세 화면은 LOT 추적의 기본 조회 범위보다 오래된 검사를 선택할 수 있다.
      const linked = linkedLot;
      if (linked && !rows.some(row => row.lot_id === linked && row.process === "wafer")) {
        const extra = await get(`/api/processes?view=lots&lot_id=${encodeURIComponent(linked)}`);
        if (mine !== request) return;
        if (linkedLot === linked) rows.push(...extra.filter(row => row.lot_id === linked));
      }
      items = rows;
      routeRules = rules.filter(rule => ["metal", "implant"].includes(rule.process) && Number.isFinite(Date.parse(rule.first_lot_at)));
      lots = group(rows, Date.now(), routeRules);
      // 최근 작업 한 건의 장비 조건만 시간순으로 쓴다.
      condition = history.filter((row) => row.run_id === history[0].run_id && row.stage !== "measure").reverse();
      failed = false;
    } catch {
      if (mine !== request) return;
      failed = true;
    }
    render();
    loadEvidence();
  }

  function result(id, row) {
    if (id === "wafer") return `검사 ${row.wafers}장 중 통과 ${row.passed}장 · 평균 ${fixed(row.thickness_um)} µm`;
    if (id === "oxidation") return `중앙 ${fixed(row.middle_nm)} nm · 비균일도 ${fixed(row.nonuniformity_pct, 2)} %`;
    if (id === "metal_fill") return row.status === "passed" ? "구리 채움 완료" : "구리 채우는 중";
    if (["metal", "implant"].includes(id) && row.inspections?.length) return row.inspections.map(i =>
      `${METRIC[i.metric]} ${fixed(i.value, i.metric.endsWith("_count") ? 0 : 1)} ${esc(i.unit)}`).join(" · ");
    const i = row.inspection;
    return i ? `${METRIC[i.metric] || esc(i.metric)} ${fixed(i.value)} ${esc(i.unit)} · ${LEVEL[i.level] || "판정 대기"}` : "검사 전";
  }

  function track(lot) {
    const visible = lot.total ? lot.route.filter(item => item.layer === lot.latest.layer) : lot.route;
    return `<span class="flow-track">${visible.map(({name, row, absence}) => {
      const status = row?.status;
      const mark = {passed: "✓", stopped: "✕", running: "●", hold: "?"}[status] || "";
      return `<span class="flow-step ${status || "none"}"><i aria-hidden="true">${mark}</i>${name}` +
        `<span class="sr-only"> ${status ? STATUS[status][1] : absence}</span></span>`;
    }).join("")}</span>`;
  }

  function lotList(shown) {
    if (!shown.length) return '<p class="ox-note">해당하는 LOT가 없습니다.</p>';
    return shown.map((lot) => `<button class="flow-lot" data-lot="${esc(lot.id)}" aria-pressed="${lot.id === picked}">
      <span class="flow-lot-head"><b>${esc(lot.id)}</b>${chip(lot.state)}</span>
      <small class="ox-note">${clock(lot.started_at)} 시작 (한국 시간)${lot.total ? " · " + (lot.latest.layer ? layerName(lot.latest.layer, lot.total) : `배선 ${lot.total}층 예정`) : ""}</small>${track(lot)}</button>`).join("");
  }

  function lotDetail() {
    const lot = lots.find(({id}) => id === picked);
    if (!lot) return "";
    const stop = lot.latest.row;
    const where = lot.latest.layer ? `${lot.latest.layer}층 · ` : "";
    const why = lot.state === "stopped" ? `<div class="flow-stop"><b>${where}${lot.latest.name} 공정에서 중지</b>
      <span>${clock(stop.stopped_at)} · 이후 공정에는 투입하지 않습니다.</span>
      <ul>${(stop.reasons || []).map((r) => `<li>${reason(r)}</li>`).join("") || "<li>통과한 웨이퍼가 3장보다 적습니다.</li>"}</ul></div>` : "";
    return `<h2>${esc(lot.id)} ${chip(lot.state)}</h2>${lot.total ? `<p class="ox-note">${lot.latest.layer ? "현재 " + layerName(lot.latest.layer, lot.total) : `배선 ${lot.total}층 경로`}</p>` : ""}${why}<div class="flow-scroll" tabindex="0"><table class="flow-table">
      <thead><tr><th>공정</th><th>설비</th><th>시작</th><th>상태</th><th>측정 결과</th></tr></thead><tbody>${lot.route.map(({id, name, layer, row, absence}) => {
        const title = layer ? `${layer}층 · ${name}` : name;
        return row ? `<tr><th scope="row">${title}</th><td>${esc(row.equipment_id)}</td><td>${clock(row.started_at)}</td><td>${chip(row.status)}</td><td>${result(id, row)}</td></tr>`
          : `<tr class="flow-none"><th scope="row">${title}</th><td>—</td><td>—</td><td>${absence}</td><td>—</td></tr>`;
      }).join("")}</tbody></table></div>${openEvidence(lot)}`;
  }

  const evidenceSteps = [
    {equipment:"CMP-01", title:"CMP", signal:"연마 압력", key:"polish_pressure_kpa", unit:"kPa", metric:"remaining_thickness_nm"},
    {equipment:"CU-01", title:"구리 채우기", signal:"채움 전류", key:"copper_current_a", unit:"A"},
    {equipment:"DEP-01", title:"배리어 막 증착", signal:"챔버 온도", key:"chamber_temp_c", unit:"°C", metric:"barrier_thickness_nm"},
    {equipment:"ETC-01", title:"식각", signal:"RF 전력", key:"rf_power_w", unit:"W", metric:"etch_depth_nm"},
    {equipment:"PHO-01", title:"포토", signal:"노광량", key:"exposure_mj_cm2", unit:"mJ/cm²", metric:"cd_nm"}
  ];
  const hasOpen = lot => lot?.latest.row.reasons?.some(reason => reason.metric === "open_count");

  async function loadEvidence() {
    const mine = ++evidenceRequest;
    const lot = lots.find(({id}) => id === picked);
    if (!hasOpen(lot)) return;
    const same = evidence?.lot === lot.id && evidence.layer === lot.latest.layer;
    if (same && evidence.rows) return;
    evidence = {lot:lot.id, layer:lot.latest.layer, rows:null, failed:false};
    try {
      const rows = await get(`/api/processes?view=history&lot_id=${encodeURIComponent(lot.id)}&limit=500`);
      if (mine !== evidenceRequest || picked !== lot.id) return;
      evidence.rows = rows.filter(item => item.layer_no === lot.latest.layer);
    } catch {
      if (mine !== evidenceRequest || picked !== lot.id) return;
      evidence.failed = true;
    }
    render();
  }

  function openEvidence(lot) {
    if (!hasOpen(lot)) return "";
    const rows = evidence?.lot === lot.id && evidence.layer === lot.latest.layer ? evidence.rows : null;
    if (!rows) return `<p class="ox-note" role="status">${evidence?.lot === lot.id && evidence.failed
      ? '같은 층의 앞 공정 측정값을 불러오지 못했습니다. <button class="btn" data-evidence>다시 시도</button>'
      : "같은 층의 앞 공정 측정값을 불러오는 중입니다."}</p>`;
    return `<section class="flow-stop"><b>${lot.latest.layer}층 끊김 점검 후보</b>
      <span>같은 층의 앞 공정을 역순으로 확인합니다. 측정 기록만으로 원인을 확정할 수 없습니다.</span>
      <ol>${evidenceSteps.map(info => {
        const signals = rows.filter(row => row.equipment_id === info.equipment && Number.isFinite(row[info.key]));
        const values = signals.map(row => row[info.key]);
        const inspected = info.metric && rows.find(row => row.equipment_id === info.equipment && Number.isFinite(row[info.metric]));
        const fragments = [];
        if (values.length) fragments.push(`${info.signal} ${fixed(Math.min(...values))}–${fixed(Math.max(...values))} ${info.unit}`);
        if (inspected) fragments.push(`${METRIC[info.metric]} ${fixed(inspected[info.metric])} nm`);
        return `<li>${info.title} · ${fragments.join(" · ") || "데이터 없음"}</li>`;
      }).join("")}</ol></section>`;
  }

  // points: {value, level?, title}. range가 있으면 정상 구간과 주의 한계를 함께 그린다.
  function chart(name, points, unit, range) {
    if (!points.length) return '<p class="ox-note">아직 측정값이 없습니다.</p>';
    const W = 520, H = 210, L = 60, R = 12, T = 12, B = 24;
    const values = points.map((p) => p.value);
    if (range) values.push(range.target - range.warning_limit, range.target + range.warning_limit);
    const pad = (Math.max(...values) - Math.min(...values)) * 0.12 || 1;
    const low = Math.min(...values) - pad, high = Math.max(...values) + pad;
    const x = (i) => points.length === 1 ? (L + W - R) / 2 : L + 8 + i * (W - L - R - 16) / (points.length - 1);
    const y = (v) => T + (high - v) * (H - T - B) / (high - low);
    const guide = (v, text, dash) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="flow-guide${dash ? " dash" : ""}"/>
      <text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${text}</text>`;
    const shape = (p, i) => {
      const cx = x(i), cy = y(p.value), type = p.level || "plain";
      return type === "danger" ? `<path class="mark danger" d="M${cx} ${cy - 6}l6 6-6 6-6-6z"/>`
        : type === "warning" ? `<path class="mark warning" d="M${cx} ${cy - 6}l6 11h-12z"/>` : `<circle class="mark" cx="${cx}" cy="${cy}" r="4"/>`;
    };
    const scale = range
      ? `<rect x="${L}" width="${W - L - R}" y="${y(range.target + range.normal_limit)}" height="${y(range.target - range.normal_limit) - y(range.target + range.normal_limit)}" class="ox-band"/>
        ${guide(range.target, range.target)}${guide(range.target + range.warning_limit, range.target + range.warning_limit, true)}${guide(range.target - range.warning_limit, range.target - range.warning_limit, true)}`
      : guide(Math.max(...values), fixed(Math.max(...values))) + guide(Math.min(...values), fixed(Math.min(...values)));
    return `<div class="flow-plot" data-points="${esc(JSON.stringify(points.map((p, i) => ({x: x(i) / W, y: y(p.value) / H, text: `${fixed(p.value)} ${unit}`, title: p.title}))))}">
      <svg viewBox="0 0 ${W} ${H}" tabindex="0" role="img" aria-label="${name}. 최근 값 ${fixed(points.at(-1).value)} ${unit}. 좌우 화살표로 값을 확인할 수 있습니다.">
      ${scale}<polyline class="ox-line" points="${points.map((p, i) => `${x(i)},${y(p.value)}`).join(" ")}"/>${points.map(shape).join("")}
      <text x="${L}" y="${H - 6}">${points[0].label}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${points.at(-1).label}</text></svg>
      <div class="flow-tip" role="status" hidden></div></div>`;
  }

  function processView() {
    if (metalScreen()) return metalView();
    const info = BACK.find(({id}) => id === step) || BACK[0];
    const rows = (items || []).filter((row) => row.process === info.id);
    const latestMetric = rows.find(row => Number.isFinite(row.inspection?.value))?.inspection.metric;
    const checked = rows.filter(row => row.inspection?.metric === latestMetric && Number.isFinite(row.inspection?.value))
      .slice(0, 20).reverse();
    const inspectionRule = checked.at(-1)?.inspection;
    const range = Number.isFinite(inspectionRule?.target) ? inspectionRule : null;
    const metric = METRIC[inspectionRule?.metric] || info.metric;
    const inspections = checked.map(({lot_id, inspection: i}) => ({value: i.value, level: i.level, label: clock(i.measured_at),
      title: `${lot_id} · ${LEVEL[i.level]}`}));
    const signals = condition.filter((row) => Number.isFinite(row[info.key])).map((row) => ({value: row[info.key],
      label: `${row.elapsed_s}초`, title: `${row.lot_id} · 시작 ${row.elapsed_s}초 후`}));
    return `<h2>${icon("trend", 19)}공정별 측정</h2><div class="flow-tabs" role="group" aria-label="공정 선택">${BACK.map(({id, name}) =>
        `<button class="btn" data-step="${id}" aria-pressed="${id === step}">${name}</button>`).join("")}</div>
      <div class="flow-charts"><div><h3>${metric}${range ? ` <small>${esc(range.unit)} · 정상 ${range.target} ±${range.normal_limit}, 주의 ±${range.warning_limit}까지</small>` : ""}</h3>
        ${chart(info.name + " " + metric, inspections, range?.unit || "", range)}</div>
      <div><h3>${info.condition} <small>${info.unit} · 최근 작업${condition[0] ? ` ${esc(condition[0].lot_id)}` : ""}</small></h3>
        ${chart(info.name + " " + info.condition, signals, info.unit)}</div></div>
      <p class="ox-note">초록 띠는 현재 기준의 정상 범위, 점선은 주의 한계입니다. 이전 검사는 검사 당시 기준으로 판정했습니다. ▲ 주의, ◆ 위험. ${info.condition}은 원인을 찾기 위한 기록이라 판정하지 않습니다.</p>`;
  }

  function metalView() {
    const rows = (items || []).filter(row => row.process === "metal").slice(0, 24).reverse();
    const metrics = ["wiring_resistance_ohm", "open_count", "short_count"];
    return `<h2>${icon("trend", 19)}금속 배선 검사 추이</h2>
      <p class="ox-note">끊김과 붙음은 1건부터 위험입니다. 배선 저항은 저장된 시연 기준을 따릅니다.</p>
      <div class="flow-charts">${metrics.map(metric => {
        const points = rows.flatMap(row => {
          const measured = row.inspections?.find(i => i.metric === metric);
          return Number.isFinite(measured?.value) ? [{value:measured.value, level:measured.level,
            label:clock(measured.measured_at), title:`${row.lot_id} · ${layerName(row.layer_no, row.total_layers)}`}] : [];
        });
        return `<div><h3>${METRIC[metric]}</h3>${chart(METRIC[metric], points, metric.endsWith("_count") ? "건" : "Ω")}</div>`;
      }).join("")}</div>`;
  }

  function render() {
    // 설비 관리와 #custom-view를 함께 쓰므로 이전 화면의 응답은 표시하지 않는다.
    if (!root || !screen()) return;
    const [state, label] = !hosted ? ["preview", "로컬 시연"]
      : failed ? ["offline", items ? "이전 LOT 기록" : "연결 실패"]
      : items ? ["online", "Supabase · 가상 데이터"] : ["pending", "연결 중"];
    $(".simulation").dataset.state = state;
    $("#source").textContent = label;
    if (!hosted) {
      root.innerHTML = '<p class="manage-notice">LOT 기록은 배포된 주소에서 볼 수 있습니다. 파일로 연 화면에는 저장된 LOT 기록이 없습니다.</p>';
      return;
    }
    const focus = document.activeElement?.closest?.("#custom-view button")?.dataset;
    const top = root.querySelector(".flow-list")?.scrollTop ?? 0;
    const visible = lots.filter(lot => matches(lot) && (!metalScreen() || lot.total));
    if (linkedLot) {
      const index = visible.findIndex(lot => lot.id === linkedLot);
      if (index > 0) visible.unshift(...visible.splice(index, 1));
    } else if (!visible.some(({id}) => id === picked)) {
      picked = (visible.find(({last}) => last !== "wafer") || visible[0])?.id ?? null;
    }
    const notice = failed ? `<p class="manage-notice" data-state="offline" role="status">${items ? "새 데이터를 가져오지 못해 이전 기록을 표시합니다." : "LOT 기록을 가져오지 못했습니다."}<button class="btn" data-retry>다시 시도</button></p>` : "";
    root.innerHTML = notice + (!items ? (failed ? "" : '<p class="manage-notice" role="status">LOT 기록을 불러오는 중입니다.</p>') : `<div class="flow-grid">
        <section class="panel box"><h2>${icon("layers", 19)}LOT 목록</h2><div class="flow-tabs" role="group" aria-label="LOT 상태">${FILTERS.map(([id, label]) =>
          `<button class="btn" data-filter-lot="${id}" aria-pressed="${id === filter}">${label}</button>`).join("")}</div>
          <div class="flow-list">${lotList(visible)}</div></section>
        <section class="panel box" aria-live="polite">${lotDetail() || (linkedLot
          ? `<p class="ox-note">${esc(linkedLot)}의 공정 이력이 없습니다.</p>`
          : '<p class="ox-note">표시할 LOT 기록이 없습니다.</p>')}</section></div>
      <section class="panel box">${processView()}</section>
      <p class="caution">모든 값은 가상 시연용입니다. 30초마다 저장된 기록을 다시 읽습니다.</p>`);
    if (root.querySelector(".flow-list")) root.querySelector(".flow-list").scrollTop = top;
    for (const [key, attribute] of [["lot", "data-lot"], ["step", "data-step"], ["filterLot", "data-filter-lot"]]) {
      if (focus?.[key]) root.querySelector(`[${attribute}="${CSS.escape(focus[key])}"]`)?.focus({preventScroll: true});
    }
  }

  function tip(plot, index) {
    const points = JSON.parse(plot.dataset.points);
    const i = Math.max(0, Math.min(points.length - 1, index));
    const box = plot.querySelector(".flow-tip");
    plot.dataset.index = i;
    box.innerHTML = `<b>${esc(points[i].text)}</b>${esc(points[i].title)}`;
    box.hidden = false;
    box.style.left = `${Math.max(0, Math.min(plot.clientWidth - box.offsetWidth, points[i].x * plot.clientWidth - box.offsetWidth / 2))}px`;
    const above = points[i].y * plot.clientHeight - box.offsetHeight - 12;
    box.style.top = `${above >= 0 ? above : points[i].y * plot.clientHeight + 12}px`;
  }
  const hideTips = () => root.querySelectorAll(".flow-tip").forEach((box) => { box.hidden = true; });

  function openLot(id, process) {
    linkedLot = picked = id;
    filter = "all";
    step = BACK.some(info => info.id === process) ? process : "photo";
    condition = [];
    items = null;
    lots = [];
    failed = false;
    location.hash = "#flow";
  }

  function open(container) {
    if (root !== container) {
      root = container;
      root.addEventListener("click", (event) => {
        if (!screen()) return;
        const data = event.target.closest("button")?.dataset;
        if (!data) return;
        if (data.lot) { linkedLot = null; picked = data.lot; render(); loadEvidence(); }
        else if (data.filterLot) { linkedLot = null; filter = data.filterLot; render(); loadEvidence(); }
        else if (data.step) { step = data.step; condition = []; render(); load(); }
        else if ("retry" in data) load();
        else if ("evidence" in data) loadEvidence();
      });
      root.addEventListener("pointermove", (event) => {
        const plot = event.target.closest(".flow-plot");
        if (!plot) return root.querySelector(".flow-tip") && hideTips();
        const at = (event.clientX - plot.getBoundingClientRect().left) / plot.clientWidth;
        const points = JSON.parse(plot.dataset.points);
        tip(plot, points.reduce((best, p, i) => Math.abs(p.x - at) < Math.abs(points[best].x - at) ? i : best, 0));
      });
      root.addEventListener("pointerleave", hideTips);
      root.addEventListener("focusout", hideTips);
      root.addEventListener("keydown", (event) => {
        const plot = event.target.closest(".flow-plot");
        const move = {ArrowLeft: -1, ArrowRight: 1}[event.key];
        if (!plot || !move) return;
        event.preventDefault();
        tip(plot, "index" in plot.dataset ? Number(plot.dataset.index) + move : JSON.parse(plot.dataset.points).length - 1);
      });

    }
    if (metalScreen()) {
      step = "metal";
      linkedLot = null;
      filter = "all";
    }
    render();
    load();
  }

  // 종합 현황의 네 공정 카드. LOT 추적 화면과 같은 조회를 쓴다.
  let cardRequest = 0;
  async function cards(elements) {
    const mine = ++cardRequest;
    let rows;
    try { rows = await get(URL); } catch { /* 아래에서 실패 안내를 그린다. */ }
    if (mine !== cardRequest) return;
    [IMPLANT, ...BACK].slice(0, elements.length).forEach((info, index) => {
      const list = rows?.filter((row) => row.process === info.id) ?? [];
      // 아직 기록이 없는 새 공정은 카드를 띄우지 않는다.
      elements[index].hidden = info === IMPLANT && !list.length;
      if (elements[index].hidden) return elements[index].replaceChildren();
      const last = list[0];
      const checked = list.find((row) => row.inspection);
      const stopped = list.find((row) => row.status === "stopped");
      elements[index].innerHTML = !rows ? `<p class="ox-box ox-note">${info.name} 데이터를 가져오지 못했습니다.</p>`
        : `<a class="ox-box ox-card" href="${["metal", "implant"].includes(info.id) ? "#" + info.id : "#flow"}"><h2>${info.name} ${last ? chip(last.status) : ""}</h2>` + (last
          ? `<p class="ox-note">${esc(last.lot_id)} · ${clock(last.started_at)} 투입</p>
            <dl><div><dt>최근 ${METRIC[checked?.inspection.metric] || info.metric}</dt><dd>${fixed(checked?.inspection.value)} ${esc(checked?.inspection.unit)}</dd></div>
            <div><dt>판정</dt><dd>${checked ? LEVEL[checked.inspection.level] || "판정 대기" : "—"}</dd></div></dl>
            <p class="ox-note">${stopped ? `최근 중지 ${esc(stopped.lot_id)} · ${reason(stopped.reasons[0])}` : "최근 중지된 LOT가 없습니다."}</p>`
          : `<p class="ox-note">${info.name}에 투입된 LOT가 없습니다.</p>`) + "</a>";
    });
  }

  return {title: "LOT 추적", open, openLot, cards, group, refresh: load};
})();
if (typeof module !== "undefined") module.exports = flowPage;
