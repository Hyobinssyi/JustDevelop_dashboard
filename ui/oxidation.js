"use strict";

// 산화 화면 (#12, #13). HTTP로 열면 DB 값을, 파일로 직접 열면 아래 건식 시연값을 쓴다.
const oxidationPage = (() => {
  const METHOD = {dry: "건식", wet: "습식"};
  const METRIC = {oxide_thickness_nm: "막 두께", furnace_temp_c: "온도", nonuniformity_pct: "비균일도"};
  const POSITION = {inlet: "입구", middle: "중앙", outlet: "출구"};
  const STAGE = {heat: "승온", hold: "산화", cool: "냉각", oxide: "검사 완료", uniformity: "검사 완료"};
  const LEVEL = {normal: "정상", warning: "주의", danger: "위험", pending: "판정 대기"};
  const RANK = {normal: 0, pending: 0, warning: 1, danger: 2};
  const FLOW = {running: ["pending", "진행 중"], passed: ["normal", "통과"], stopped: ["danger", "중지"], hold: ["warning", "판정 대기"]};

  let equipment = [];
  let criteria = [];
  let alarms = [];
  let batches = [];
  let lots = [];
  let latest = new Map();
  let furnace = "FUR-01";
  let method = "dry";
  let request = 0;
  let root = null;

  // DB에서 온 글자는 HTML로 해석되지 않게 바꾼다.
  const esc = (value) => String(value ?? "").replace(/[&<>"']/g,
    (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"})[c]);
  const tag = (level) => `<span class="ox-level ox-${level}">${LEVEL[level]}</span>`;
  const clock = (at) => at ? new Date(at).toLocaleTimeString("ko-KR", {hour12: false}) : "—";
  const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";
  const worst = (levels) => levels.reduce((a, b) => RANK[b] > RANK[a] ? b : a, "normal");

  const flow = (status) => `<span class="ox-level ox-${FLOW[status][0]}">${FLOW[status][1]}</span>`;
  const reasonText = (r) => `${METRIC[r.metric] || r.metric}${r.position ? ` (${POSITION[r.position]})` : ""} ` +
    `${fixed(r.value, 2)} ${r.unit} · 기준 ${r.target === null ? "" : `${r.target} ${r.unit} ±`}${r.warning_limit} ${r.limit_unit} (v${r.version})`;

  // API 이력(최신순)을 배치별로 묶는다.
  function group(items) {
    const map = new Map();
    for (const item of [...items].reverse()) {
      const batch = map.get(item.batch_id) || {id: item.batch_id, method: item.method, started: item.started_at,
        signals: [], positions: {}, levels: [], nonuniformity: null, done: null};
      const judged = item.assessments[0];
      if (judged) batch.levels.push(judged.level);
      if (item.stage === "oxide") {
        batch.positions[item.position] = {value: item.oxide_thickness_nm, level: judged?.level || "pending"};
      } else if (item.stage === "uniformity") {
        batch.nonuniformity = {value: item.nonuniformity_pct, level: judged?.level || "pending"};
        batch.done = item.measured_at;
      } else {
        batch.signals.push({at: item.measured_at, stage: item.stage, temp: item.furnace_temp_c,
          elapsed: item.elapsed_s, flow: item.gas_flow_slm, level: judged?.level});
      }
      batch.stage = item.stage;
      map.set(item.batch_id, batch);
    }
    return [...map.values()].reverse();
  }

  const complete = (b) => b.done && b.nonuniformity && Object.keys(POSITION).every((p) => b.positions[p]) &&
    b.signals.some((s) => s.stage === "hold");

  // 공통 카드·표가 쓰는 행: 선택한 방식의 검사 완료 배치, 오래된 순서.
  function updateRows() {
    page.rows = batches.filter((b) => b.method === method && complete(b)).reverse().map((b) => ({
      at: new Date(b.done),
      furnace_temp_c: Math.max(...b.signals.filter((s) => s.stage === "hold").map((s) => s.temp)),
      oxide_thickness_nm: b.positions.middle.value,
      nonuniformity_pct: Math.round(b.nonuniformity.value * 100) / 100,
      level: RANK[worst(b.levels)]
    }));
  }

  async function get(url) {
    const response = await fetch(url, {cache: "no-store", signal: AbortSignal.timeout(12000)});
    const data = await response.json();
    if (!response.ok || data.source !== "supabase") throw new Error(data.error || "unavailable");
    return data;
  }

  async function load() {
    const mine = ++request;
    const target = furnace;
    try {
      const query = `/api/processes?equipment_id=${encodeURIComponent(target)}`;
      const [settings, history, alarmList, lotList, ...others] = await Promise.all([
        get("/api/oxidation"), get(query + "&view=history&limit=500"), get(query + "&view=alarms&limit=50"),
        get(query + "&view=lots&limit=30"),
        get("/api/processes?view=latest&process=oxidation")
      ]);
      if (mine !== request) return;
      equipment = settings.equipment;
      criteria = settings.criteria;
      batches = group(history.items);
      alarms = alarmList.items;
      lots = lotList.items;
      latest = new Map(others[0].items.map((item) => [item.equipment_id, item]));
      updateRows();
      page.status = {state: "online", label: "Supabase · 가상 데이터",
        message: page.rows.length ? "" : "검사가 끝난 배치가 아직 없습니다. 측정 대기 중입니다."};
    } catch {
      if (mine !== request) return;
      // 가짜 값으로 채우지 않고, 마지막으로 받은 값이 있으면 그대로 둔다.
      page.status = {state: "offline", label: page.rows.length ? "이전 측정값" : "연결 실패",
        message: "산화 데이터를 가져오지 못했습니다." + (page.rows.length ? " 마지막으로 받은 값을 표시합니다." : "")};
    }
  }

  const rule = (metric, kind = method) =>
    criteria.find((c) => c.equipment_id === furnace && c.method === kind && c.metric === metric);

  function frame(min, max, band, content, label) {
    const y = (v) => 180 - (Math.min(max, Math.max(min, v)) - min) / (max - min) * 160;
    const axis = [min, (min + max) / 2, max]
      .map((v) => `<text x="44" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 10) / 10}</text>`).join("");
    const shade = `<rect class="ox-band" x="50" width="540" y="${y(band[1])}" height="${y(band[0]) - y(band[1])}"/>`;
    return `<svg viewBox="0 0 600 210" role="img" aria-label="${esc(label)}">${shade}${axis}${content(y)}</svg>`;
  }

  function temperatureChart() {
    const batch = batches[0];
    const limit = batch && rule("furnace_temp_c", batch.method);
    if (!batch?.signals.length || !limit) return '<p class="ox-note">표시할 온도 데이터가 없습니다.</p>';
    const x = (s) => 50 + s.elapsed / 570 * 540;
    return `<p class="ox-note">${esc(batch.id)} · ${METHOD[batch.method]} · 띠는 산화 유지 정상 범위</p>` +
      frame(550, 1050, [limit.target - limit.normal_limit, limit.target + limit.normal_limit], (y) =>
        `<polyline class="ox-line" points="${batch.signals.map((s) => `${x(s)},${y(s.temp)}`).join(" ")}"/>` +
        batch.signals.map((s) => `<circle class="ox-fill-${s.level || "normal"}" cx="${x(s)}" cy="${y(s.temp)}" r="4"><title>${clock(s.at)} ${s.temp} °C</title></circle>`).join(""),
      "확산로 온도 추이");
  }

  function positionChart() {
    const batch = batches.find((b) => b.method === method && complete(b));
    const limit = rule("oxide_thickness_nm");
    if (!batch || !limit) return '<p class="ox-note">검사가 끝난 배치가 없습니다.</p>';
    const delta = limit.target * limit.normal_limit / 100;
    return `<p class="ox-note">${esc(batch.id)} · 목표 ${limit.target} nm · 정상 ${limit.target - delta}–${limit.target + delta} nm</p>` +
      frame(limit.target * 0.9, limit.target * 1.1, [limit.target - delta, limit.target + delta], (y) =>
        Object.keys(POSITION).map((key, i) => {
          const {value, level} = batch.positions[key];
          const x = 110 + i * 170;
          return `<rect class="ox-fill-${level}" x="${x}" y="${y(value)}" width="80" height="${180 - y(value)}"/>
            <text x="${x + 40}" y="${y(value) - 6}" text-anchor="middle">${fixed(value)} ${LEVEL[level]}</text>
            <text x="${x + 40}" y="200" text-anchor="middle">${POSITION[key]}</text>`;
        }).join(""), "위치별 산화막 두께 비교");
  }

  function build(element) {
    root = element;
    root.innerHTML = `
      <div class="ox-furnaces"></div>
      <div class="ox-methods" role="group" aria-label="산화 방식">
        <button class="btn" data-method="dry">건식</button><button class="btn" data-method="wet">습식</button>
      </div>
      <div class="ox-grid">
        <article class="ox-box"><h2>확산로 온도</h2><div data-part="temperature"></div></article>
        <article class="ox-box"><h2>위치별 산화막 두께</h2><div data-part="positions"></div></article>
      </div>
      <article class="ox-box"><h2>LOT 흐름</h2><div class="ox-scroll" tabindex="0"><table>
        <thead><tr><th>LOT</th><th>투입 시각</th><th>웨이퍼</th><th>상태</th><th>중지 시각</th><th>중지 근거</th></tr></thead>
        <tbody data-part="lots"></tbody></table></div></article>
      <article class="ox-box"><h2>위치별 비교와 불량 이력</h2><div class="ox-scroll" tabindex="0"><table>
        <thead><tr><th>배치</th><th>입구 (nm)</th><th>중앙 (nm)</th><th>출구 (nm)</th><th>비균일도</th><th>판정</th></tr></thead>
        <tbody data-part="batches"></tbody></table></div></article>
      <article class="ox-box"><h2>산화 알람 이력</h2><div class="ox-scroll" tabindex="0"><table>
        <thead><tr><th>등급</th><th>방식</th><th>항목</th><th>값</th><th>발생</th><th>해제</th></tr></thead>
        <tbody data-part="alarms"></tbody></table></div></article>
      <article class="ox-box"><h2>설비 정보와 기준값</h2>
        <form data-form="equipment">
          <label>설비 이름<input name="name" maxlength="50" required></label>
          <label class="ox-wide">설명<input name="description" maxlength="300"></label>
          <label>관리자 토큰<input name="token" type="password" autocomplete="off" required></label>
          <button class="btn">설비 정보 저장</button><p role="status"></p>
        </form>
        <div class="ox-scroll"><table>
          <thead><tr><th>방식</th><th>항목</th><th>목표</th><th>정상 한계</th><th>주의 한계</th><th>버전</th><th>변경자·사유</th></tr></thead>
          <tbody data-part="criteria"></tbody></table></div>
        <form data-form="criteria">
          <label>산화 방식<select name="method"><option value="dry">건식</option><option value="wet">습식</option></select></label>
          <label>항목<select name="metric"><option value="oxide_thickness_nm">막 두께</option><option value="furnace_temp_c">온도</option><option value="nonuniformity_pct">비균일도</option></select></label>
          <label>목표<input name="target" type="number" step="any" min="0"></label>
          <label>정상 한계(±)<input name="normal_limit" type="number" step="any" min="0" required></label>
          <label>주의 한계(±)<input name="warning_limit" type="number" step="any" min="0" required></label>
          <label>변경자<input name="changed_by" maxlength="50" required></label>
          <label class="ox-wide">변경 사유<input name="reason" maxlength="200" required></label>
          <label>관리자 토큰<input name="token" type="password" autocomplete="off" required></label>
          <button class="btn">새 기준 저장</button><p role="status"></p>
        </form>
        <p class="ox-note">새 기준은 저장한 뒤 시작하는 배치부터 적용합니다. 수치는 가상 시연용입니다.</p>
      </article>
      <article class="ox-box"><h2>공정 설명과 참고 자료</h2>
        <p>확산로에서 산소(건식) 또는 수증기(습식)로 실리콘 표면에 산화막을 만듭니다. 온도·시간·분위기가 바뀌면 막 성장량이 달라지고, 같은 배치에서도 보트 위치에 따라 두께가 달라질 수 있습니다.</p>
        <p><a href="https://doi.org/10.1063/1.1713945" target="_blank" rel="noreferrer">Deal·Grove 열산화 실험</a> ·
          <a href="https://doi.org/10.1109/TSM.2011.2116812" target="_blank" rel="noreferrer">Barker 외, 습식 산화 위치별 두께 연구</a></p>
      </article>`;

    root.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-furnace], button[data-method]");
      if (!button) return;
      if (button.dataset.method) {
        method = button.dataset.method;
        updateRows();
        renderDashboard();
      } else if (button.dataset.furnace !== furnace) {
        furnace = button.dataset.furnace;
        page.rows = [];
        batches = [];
        alarms = [];
        lots = [];
        root.querySelector('[data-form="equipment"]').reset();
        renderDashboard();
        refresh();
      }
    });
    const metric = root.querySelector('[name="metric"]');
    const targetInput = root.querySelector('[name="target"]');
    metric.addEventListener("change", () => {
      targetInput.disabled = metric.value === "nonuniformity_pct";
      if (targetInput.disabled) targetInput.value = "";
    });
    root.addEventListener("submit", save);
  }

  async function save(event) {
    event.preventDefault();
    const form = event.target;
    const message = form.querySelector('[role="status"]');
    const {token, ...body} = Object.fromEntries(new FormData(form));
    try {
      const response = await fetch("/api/oxidation", {
        method: "POST",
        headers: {"Content-Type": "application/json", "X-Admin-Token": token},
        body: JSON.stringify({...body, type: form.dataset.form, equipment_id: furnace})
      });
      const result = await response.json();
      const errors = {
        unauthorized: "관리자 토큰이 맞지 않습니다.",
        editing_disabled: "서버에 ADMIN_TOKEN이 없어 수정할 수 없습니다.",
        invalid_input: "입력값을 확인하세요. 정상 한계는 주의 한계보다 작아야 합니다."
      };
      message.textContent = response.ok
        ? (result.version ? `v${result.version}으로 저장했습니다.` : "저장했습니다.")
        : errors[result.error] || "저장하지 못했습니다.";
      if (response.ok) refresh();
    } catch {
      message.textContent = "저장하지 못했습니다.";
    }
  }

  function render(element) {
    if (!root) build(element);
    const part = (name) => root.querySelector(`[data-part="${name}"]`);
    root.querySelector(".ox-furnaces").innerHTML = equipment.map((e) => {
      const item = latest.get(e.equipment_id);
      return `<button class="ox-box" data-furnace="${esc(e.equipment_id)}" aria-pressed="${e.equipment_id === furnace}">
        <strong>${esc(e.name)}</strong>
        <span>${item ? `${METHOD[item.method]} 산화 · ${STAGE[item.stage]}` : "측정 대기"}</span>
        <span class="ox-note">${item ? `${esc(item.batch_id)} · ${clock(item.measured_at)}` : esc(e.equipment_id)}</span>
      </button>`;
    }).join("");
    root.querySelectorAll("[data-method]").forEach((button) =>
      button.setAttribute("aria-pressed", String(button.dataset.method === method)));
    part("temperature").innerHTML = temperatureChart();
    part("positions").innerHTML = positionChart();
    part("lots").innerHTML = lots.map((l) => `<tr><td>${esc(l.lot_id)}</td><td>${clock(l.started_at)}</td><td>${l.wafers}장</td>
      <td>${flow(l.status)}</td><td>${l.reasons ? clock(l.reasons[0].measured_at) : "—"}</td>
      <td>${l.reasons ? l.reasons.map((r) => esc(reasonText(r))).join("<br>") : "—"}</td></tr>`).join("")
      || '<tr><td colspan="6">산화에 투입된 LOT가 없습니다.</td></tr>';
    part("batches").innerHTML = batches.filter((b) => b.method === method && complete(b)).map((b) => {
      const levels = [b.nonuniformity.level, ...Object.values(b.positions).map((p) => p.level)];
      return `<tr><td>${esc(b.id)}</td>
        ${Object.keys(POSITION).map((key) => `<td>${fixed(b.positions[key].value)} ${tag(b.positions[key].level)}</td>`).join("")}
        <td>${fixed(b.nonuniformity.value, 2)}% ${tag(b.nonuniformity.level)}</td>
        <td>${tag(worst(b.levels))}${levels.includes("danger") ? " 불량" : ""}</td></tr>`;
    }).join("") || '<tr><td colspan="6">데이터가 없습니다.</td></tr>';
    part("alarms").innerHTML = alarms.map((a) => `<tr><td>${a.level ? tag(a.level) : "—"}</td><td>${METHOD[a.method]}</td>
      <td>${METRIC[a.metric] || esc(a.metric)}${a.position ? ` (${POSITION[a.position]})` : ""}</td>
      <td>${fixed(a.value, 2)} ${esc(a.unit)}</td><td>${clock(a.opened_at)}</td>
      <td>${a.cleared_at ? clock(a.cleared_at) : "<strong>진행 중</strong>"}</td></tr>`).join("")
      || '<tr><td colspan="6">알람이 없습니다.</td></tr>';
    part("criteria").innerHTML = criteria.filter((c) => c.equipment_id === furnace).map((c) => `<tr>
      <td>${METHOD[c.method]}</td><td>${METRIC[c.metric]}</td>
      <td>${c.target === null ? "—" : `${c.target} ${esc(c.unit)}`}</td>
      <td>${c.normal_limit} ${esc(c.limit_unit)}</td><td>${c.warning_limit} ${esc(c.limit_unit)}</td>
      <td>v${c.version}</td><td>${esc(c.changed_by)} · ${esc(c.reason)}</td></tr>`).join("");
    // 입력 중인 값은 덮어쓰지 않는다.
    const info = equipment.find((e) => e.equipment_id === furnace);
    const form = root.querySelector('[data-form="equipment"]');
    for (const name of ["name", "description"]) {
      const input = form.elements.namedItem(name);
      if (info && !input.value && document.activeElement !== input) input.value = info[name] || "";
    }
  }

  // 종합 현황의 산화 카드(#22). 상세 화면과 같은 lots 조회를 쓴다.
  async function card(element) {
    try {
      const {items} = await get("/api/processes?view=lots&process=oxidation&limit=20");
      const last = items[0];
      const stopped = items.find((l) => l.status === "stopped");
      const value = (label, number, unit, digits) => `<div><dt>${label}</dt><dd>${fixed(number, digits)} ${unit}</dd></div>`;
      element.innerHTML = `<a class="ox-box ox-card" href="#oxidation"><h2>산화 ${last ? flow(last.status) : ""}</h2>` +
        (last ? `<p class="ox-note">${esc(last.lot_id)} · ${METHOD[last.method]} · ${clock(last.started_at)} 투입</p>
          <dl>${value("유지 최고 온도", last.max_temp_c, "°C", 1)}${value("중앙 막 두께", last.middle_nm, "nm", 1)}${value("비균일도", last.nonuniformity_pct, "%", 2)}</dl>
          <p class="ox-note">${stopped ? `최근 중지 ${esc(stopped.lot_id)} · ${esc(reasonText(stopped.reasons[0]))}` : "최근 중지된 LOT가 없습니다."}</p>`
          : '<p class="ox-note">산화에 투입된 LOT가 없습니다.</p>') + "</a>";
    } catch {
      element.innerHTML = '<p class="ox-box ox-note">산화 데이터를 가져오지 못했습니다.</p>';
    }
  }

  const page = {    title: "산화 공정",
    panel: "산화 배치 기록",
    columns: [
      {key:"furnace_temp_c", label:"유지 최고 온도", unit:"°C", icon:"temp"},
      {key:"oxide_thickness_nm", label:"중앙 막 두께", unit:"nm", icon:"layers"},
      {key:"nonuniformity_pct", label:"비균일도", unit:"%", changeUnit:"%p", icon:"trend"}
    ],
    // 파일로 직접 열었을 때의 건식 시연값: 유지 온도, 중앙 막 두께, 비균일도, 종합 등급.
    examples: [
      [998, 99.5, 1.1, 0], [1002, 100.3, 1.6, 0], [1007, 101.1, 1.8, 1],
      [1004, 100.0, 5.0, 2], [999, 99.6, 2.4, 1], [997, 98.9, 1.5, 0],
      [993, 99.4, 1.3, 1], [1000, 99.8, 0.9, 0], [1011, 100.0, 1.7, 2],
      [1005, 100.7, 2.1, 1], [1002, 100.4, 1.5, 0], [1000, 100.0, 1.0, 0]
    ],
    rows: [],
    status: {state: "pending", label: "연결 중", message: "산화 데이터를 불러오는 중입니다."},
    load,
    render,
    card
  };
  return page;
})();
