"use strict";

// 산화 배치의 세 웨이퍼, 유지 구간 신호, 검사 당시의 판정 기준을 함께 표시한다.
const oxidationPage = (() => {
  const METHOD = {dry: "건식", wet: "습식"};
  const METRIC = {oxide_thickness_nm: "막 두께", furnace_temp_c: "온도", nonuniformity_pct: "비균일도"};
  const POSITION = {inlet: "입구", middle: "중앙", outlet: "출구"};
  const STAGE = {heat: "승온", hold: "산화", cool: "냉각", oxide: "검사 완료", uniformity: "검사 완료"};
  const LEVEL = {normal: "정상", warning: "주의", danger: "위험", pending: "판정 대기"};
  const FLOW = {running: ["pending", "진행 중"], passed: ["normal", "통과"], stopped: ["danger", "중지"], hold: ["warning", "판정 대기"]};

  let equipment = [];
  let criteria = [];
  let alarms = [];
  let lots = [];
  let latest = new Map();
  let furnace = "FUR-01";
  let method = "dry";
  let request = 0;
  let root = null;

  const esc = ProcessUI.esc;
  const tag = (level) => `<span class="ox-level ox-${level}">${LEVEL[level]}</span>`;
  const clock = ProcessUI.clock;
  const fixed = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : "—";

  const flow = (status) => `<span class="ox-level ox-${FLOW[status][0]}">${FLOW[status][1]}</span>`;
  const reasonText = (r) => `${METRIC[r.metric] || r.metric}${r.position ? ` (${POSITION[r.position]})` : ""} ` +
    `${fixed(r.value, 2)} ${r.unit} · 기준 ${r.target === null ? "" : `${r.target} ${r.unit} ±`}${r.warning_limit} ${r.limit_unit} (v${r.version})`;

  // 목록을 500건씩 읽을 때 페이지 끝에서 잘린 배치는 다음 페이지에서 통째로 읽는다.
  // 처음 한 번만 더 오래된 이력을 불러오고, 갱신 때는 겹치는 배치 이전의 기록을 재사용한다.
  const archive = new Map();
  const demoStart = Date.now();
  let history = [], thresholds = [];
  const dryWet = {dry:"건식 · O₂", wet:"습식 · H₂O"};
  const positionKeys = Object.keys(POSITION);
  const state = level => ["normal", "warning", "danger", "pending"][level] ?? "pending";
  let selectedId = null;
  let pinned = null;
  let analysisMetric = "oxide_thickness_nm";

  function pageItems(items) {
    if (items.length < 500) return items;
    const tail = items.at(-1);
    return items.filter(row => row.batch_id !== tail.batch_id);
  }

  function updateRows() {
    page.rows = OxidationData.rows(history, thresholds, furnace, method);
    if (page.status.state === "online") {
      page.status.message = page.rows.length ? "" : `${furnace}에 ${METHOD[method]} 산화 배치가 없습니다.`;
    }
  }

  async function get(url) {
    const response = await fetch(url, {cache: "no-store", signal: AbortSignal.timeout(12000)});
    const data = await response.json();
    if (!response.ok || data.source !== "supabase") throw new Error(data.error || "unavailable");
    return data;
  }

  async function extend(mine, query, initial) {
    const all = initial.slice();
    let full = true;
    // 1회 조회에 약 21배치, 두 방식을 합쳐 최대 약 145배치까지 조회한다.
    for (let n = 1; n < 7 && full; n++) {
      const before = all.at(-1)?.started_at;
      if (!before || mine !== request || location.hash !== "#oxidation") return;
      const {items} = await get(query + "&to=" + encodeURIComponent(before));
      if (mine !== request || location.hash !== "#oxidation") return;
      const older = pageItems(items);
      if (older.length && Date.parse(older[0].measured_at) >= Date.parse(before)) return;
      all.push(...older);
      full = items.length === 500;
    }
    archive.set(furnace, all);
    history = all;
    updateRows();
    renderDashboard();
  }

  async function load() {
    const mine = ++request;
    const query = `/api/processes?equipment_id=${encodeURIComponent(furnace)}`;
    const readings = query + "&view=history&limit=500";
    try {
      const [settings, data, limits, alarmList, lotList, devices] = await Promise.all([
        get("/api/oxidation"), get(readings), get(query + "&view=thresholds"),
        get(query + "&view=alarms&limit=50"), get(query + "&view=lots&limit=30"),
        get("/api/processes?view=latest&process=oxidation")
      ]);
      if (mine !== request) return;
      equipment = settings.equipment;
      criteria = settings.criteria;
      thresholds = limits.items;
      alarms = alarmList.items;
      lots = lotList.items;
      latest = new Map(devices.items.map(item => [item.equipment_id, item]));
      history = pageItems(data.items);
      const cache = archive.get(furnace);
      const first = history.at(-1);
      if (data.items.length === 500 && first) {
        if (cache?.some(item => item.batch_id === first.batch_id)) {
          history = history.concat(cache.filter(item => Date.parse(item.measured_at) < Date.parse(first.started_at)));
        } else {
          // 최신 기록을 먼저 표시한다. 과거 조회 실패는 최신 검사 화면에 영향을 주지 않는다.
          extend(mine, readings, history).catch(() => {
            if (mine !== request || location.hash !== "#oxidation") return;
            page.status.message = "이전 배치를 불러오지 못해 최근 기록만 표시합니다.";
            renderFeedback();
          });
        }
      } else archive.delete(furnace);
      page.status = {state: "online", label: "Supabase · 가상 데이터"};
      updateRows();
    } catch {
      if (mine !== request) return;
      page.status = {state: "offline", label: page.rows.length ? "이전 측정값" : "연결 실패",
        message: "산화 데이터를 가져오지 못했습니다." + (page.rows.length ? " 마지막으로 받은 값을 표시합니다." : "")};
    }
  }

  function changeSource(device, kind) {
    const changed = furnace !== device;
    if (!changed && method === kind) return;
    pinned = selectedId = null;
    filter = 0;
    furnace = device;
    method = kind;
    if (!hosted) {
      refreshExample();
    } else if (changed) {
      ++request;
      history = [];
      alarms = [];
      lots = [];
      page.rows = [];
      page.status = {state: "pending", label: "연결 중", message: "산화 데이터를 불러오는 중입니다."};
    } else {
      updateRows();
    }
    if (hosted) {
      // 설비나 방식이 달라지면 이전 대상의 관리 입력을 재사용하지 않는다.
      const forms = changed ? root.querySelectorAll("form") : [root.querySelector('[data-form="criteria"]')];
      forms.forEach(form => {
        form.reset();
        form.querySelector('[role="status"]').textContent = "";
      });
      root.querySelector('[name="method"]').value = method;
      root.querySelector('[name="target"]').disabled = false;
    }
    renderDashboard();
    if (changed && hosted) refresh();
  }

  function controls() {
    const bar = $("#process-controls");
    const focus = bar.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
    bar.replaceChildren();
    const devices = hosted ? equipment.map(e => e.equipment_id) : ["FUR-01", "FUR-02"];
    if (!devices.includes(furnace)) devices.unshift(furnace);
    ProcessUI.select(bar, {label: "확산로 선택", icon: "chip", value: furnace,
      options: devices.map(value => ({value, label:value})), onChange: value => changeSource(value, method)});
    ProcessUI.select(bar, {label: "산화 방식 선택", icon: "layers", value: method,
      options: Object.entries(dryWet).map(([value, label]) => ({value, label})), onChange: value => changeSource(furnace, value)});
    if (focus) bar.querySelector(`[aria-label="${CSS.escape(focus)}"]`)?.focus({preventScroll:true});
  }

  function frame(min, max, band, content, label) {
    const y = (v) => 180 - (Math.min(max, Math.max(min, v)) - min) / (max - min) * 160;
    const axis = [min, (min + max) / 2, max]
      .map((v) => `<path class="ox-guide" d="M50 ${y(v)}H590"/>
        <text x="44" y="${y(v) + 4}" text-anchor="end">${Math.round(v * 10) / 10}</text>`).join("");
    const shade = `<rect class="ox-band" x="50" width="540" y="${y(band[1])}" height="${y(band[0]) - y(band[1])}"/>`;
    return `<svg viewBox="0 0 600 210" role="img" aria-label="${esc(label)}">${shade}${axis}${content(y)}</svg>`;
  }

  function temperatureChart(batch) {
    const limit = batch?.rules.furnace_temp_c;
    if (!batch?.signals.length || !limit) return '<p class="ox-note">표시할 온도 데이터가 없습니다.</p>';
    const x = (s) => 50 + s.elapsed / 570 * 540;
    return `<p class="ox-note">${esc(batch.batchId)} · ${METHOD[batch.method]} · 유지 정상 범위 ${limit.target} ± ${limit.normal_limit} °C</p>` +
      frame(550, 1050, [limit.target - limit.normal_limit, limit.target + limit.normal_limit], (y) =>
        `<polyline class="ox-line" points="${batch.signals.filter(s => Number.isFinite(s.temp)).map((s) => `${x(s)},${y(s.temp)}`).join(" ")}"/>` +
        batch.signals.filter(s => Number.isFinite(s.temp)).map((s) => `<circle class="ox-fill-${s.stage === "hold" ? s.level : "normal"}" cx="${x(s)}" cy="${y(s.temp)}" r="4"><title>${clock(s.at)} ${s.temp} °C</title></circle>`).join("") +
        [0, 180, 360, 540].map((t) => `<text x="${x({elapsed:t})}" y="201" text-anchor="middle">${t / 60}분</text>`).join(""),
      "확산로 온도 추이");
  }

  function positionChart(batch) {
    const limit = batch?.rules.oxide_thickness_nm;
    if (!batch?.done || !limit) return '<p class="ox-note">위치별 측정 및 판정 대기 중입니다.</p>';
    const delta = limit.target * limit.normal_limit / 100;
    return `<p class="ox-note">${esc(batch.batchId)} · 목표 ${limit.target} nm · 정상 ${limit.target - delta}–${limit.target + delta} nm</p>` +
      frame(limit.target * 0.9, limit.target * 1.1, [limit.target - delta, limit.target + delta], (y) =>
        Object.keys(POSITION).map((key, i) => {
          const {value, level} = batch.positions[key];
          const x = 110 + i * 170;
          return `<rect class="ox-fill-${level}" rx="5" x="${x}" y="${y(value)}" width="80" height="${180 - y(value)}"/>
            <text x="${x + 40}" y="${y(value) - 6}" text-anchor="middle">${fixed(value)} ${LEVEL[level]}</text>
            <text x="${x + 40}" y="200" text-anchor="middle">${POSITION[key]}</text>`;
        }).join(""), "위치별 산화막 두께 비교");
  }

  function build(element) {
    root = element;
    root.innerHTML = `
      <div class="ox-furnaces"></div>
      <div class="ox-grid">
        <article class="ox-box"><h2>선택 배치 확산로 온도</h2><div data-part="temperature"></div></article>
        <article class="ox-box"><h2>위치별 산화막 두께</h2><div data-part="positions"></div></article>
      </div>
      <article class="ox-box"><h2>LOT 흐름</h2><div class="ox-scroll" tabindex="0"><table>
        <thead><tr><th>LOT</th><th>투입 시각</th><th>웨이퍼</th><th>상태</th><th>중지 시각</th><th>중지 근거</th></tr></thead>
        <tbody data-part="lots"></tbody></table></div></article>
      <article class="ox-box"><h2>산화 알람 이력</h2><div class="ox-scroll" tabindex="0"><table>
        <thead><tr><th>등급</th><th>방식</th><th>항목</th><th>값</th><th>발생</th><th>해제</th></tr></thead>
        <tbody data-part="alarms"></tbody></table></div></article>
      <article class="ox-box"><h2>설비 정보와 기준값 · <span data-part="device"></span></h2>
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

    root.addEventListener("click", event => {
      const button = event.target.closest("button[data-furnace]");
      if (button) changeSource(button.dataset.furnace, method);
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
    controls();
    if (!hosted) return;
    if (!root) build(element);
    const part = (name) => root.querySelector(`[data-part="${name}"]`);
    part("device").textContent = furnace;
    root.querySelector(".ox-furnaces").innerHTML = equipment.map((e) => {
      const item = latest.get(e.equipment_id);
      return `<button class="ox-box" data-furnace="${esc(e.equipment_id)}" aria-pressed="${e.equipment_id === furnace}">
        <strong>${esc(e.name)}</strong>
        <span>${item ? `${METHOD[item.method]} 산화 · ${STAGE[item.stage]}` : "측정 대기"}</span>
        <span class="ox-note">${item ? `${esc(item.batch_id)} · ${clock(item.measured_at)}` : esc(e.equipment_id)}</span>
      </button>`;
    }).join("");
    if (!page.rows.length) {
      part("temperature").innerHTML = temperatureChart(null);
      part("positions").innerHTML = positionChart(null);
    }
    part("lots").innerHTML = lots.map((l) => `<tr><td>${esc(l.lot_id)}</td><td>${clock(l.started_at)}</td><td>${l.wafers}장</td>
      <td>${flow(l.status)}</td><td>${l.reasons?.length ? clock(l.reasons[0].measured_at) : "—"}</td>
      <td>${l.reasons?.length ? l.reasons.map((r) => esc(reasonText(r))).join("<br>") : "—"}</td></tr>`).join("")
      || '<tr><td colspan="6">산화에 투입된 LOT가 없습니다.</td></tr>';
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

  const chevron = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m15 5-7 7 7 7"/></svg>';
  const positionColors = ["#58ded2", "#b49aff", "#f193ca"];
  function tube(positions) {
    const zones = Object.keys(POSITION).map((key, i) => {
      const x = 82 + 108 * i;
      const color = positionColors[i];
      const {value, level} = positions[key] || {};
      const active = Number.isFinite(value);
      const state = active && LEVEL[level] ? level : "pending";
      return `<g transform="translate(${x} 0)" text-anchor="middle" color="${color}">
        <title>${POSITION[key]} · ${esc(positions[key]?.waferId || "측정 대기")} · ${fixed(value)} nm · ${LEVEL[state]}</title>
        <g opacity="${active ? 1 : .28}">
          <ellipse cx="3" cy="113" rx="16" ry="47" fill="currentColor" stroke="currentColor" fill-opacity=".17"/>
          <ellipse cy="113" rx="16" ry="47" fill="url(#ox-wafer)" stroke="currentColor" stroke-width="1.4"/>
          <ellipse cy="113" rx="13" ry="41" fill="none" stroke="currentColor" stroke-opacity=".6" stroke-dasharray="2 3"/>
          <circle cy="113" r="12" fill="currentColor" fill-opacity=".35"/>
          <circle cy="113" r="5.2" stroke="white" stroke-width="2" fill="currentColor"/>
        </g>
        <path d="M0 45V105 M0 127V179" fill="none" stroke="currentColor" stroke-dasharray="2 3"/>
        <rect x="-42" y="6" width="84" height="39" rx="7" fill="#19182a" stroke="currentColor" stroke-opacity=".65"/>
        <text y="21" fill="currentColor" font-size="12">${POSITION[key]}</text>
        <text y="38" fill="#f8f6ff" font-size="16" font-weight="600">${fixed(value)}</text>
        <text class="ox-fill-${state}" y="194" font-size="13" font-weight="600">${LEVEL[state]}</text>
      </g>`;
    }).join("");
    const rings = Array.from({length:25}, (_, i) =>
      `<ellipse cx="${46 + 12 * i}" cy="113" rx="16" ry="47" fill="url(#ox-disc)" stroke="#d6caff" stroke-opacity=".24"/>`
    ).join("");
    return `<svg viewBox="0 0 380 204" role="img" aria-label="${positionKeys.map(k => `${POSITION[k]} ${fixed(positions[k].value)} nm ${LEVEL[positions[k].level]}`).join(", ")}">
      <defs>
        <linearGradient id="ox-glass" x2="0" y2="1">
          <stop stop-color="#a68ded" stop-opacity=".45"/><stop offset=".07" stop-color="#7d65be" stop-opacity=".08"/>
          <stop offset=".22" stop-color="#d1d8ff" stop-opacity=".25"/><stop offset=".43" stop-color="#342861" stop-opacity=".17"/>
          <stop offset=".93" stop-color="#463172" stop-opacity=".5"/><stop offset="1" stop-color="#ac88ff" stop-opacity=".35"/>
        </linearGradient>
        <linearGradient id="ox-disc"><stop stop-color="#100d24" stop-opacity=".75"/><stop offset="1" stop-color="#998af0" stop-opacity=".1"/></linearGradient>
        <linearGradient id="ox-wafer" x2="1" y2=".75">
          <stop stop-color="#44336f"/><stop offset=".35" stop-color="#bba9ff" stop-opacity=".8"/>
          <stop offset=".6" stop-color="#4a428d" stop-opacity=".65"/><stop offset="1" stop-color="#31264a"/>
        </linearGradient>
      </defs>
      <g fill="url(#ox-glass)" stroke="#988ad9" stroke-opacity=".6">
        <path d="M30 56H350a20 57 0 0 1 0 114H30a20 57 0 0 1 0-114Z"/>
        <ellipse cx="350" cy="113" rx="20" ry="57"/>
        <path d="M27 64H349M23 74H345M23 151H346M27 161H349" stroke-opacity=".18"/>
      </g>
      ${rings}
      <ellipse cx="30" cy="113" rx="20" ry="57" stroke="#bfb1ff" fill="url(#ox-glass)" stroke-opacity=".7"/>
      <ellipse cx="30" cy="113" rx="17" ry="53" stroke="#8d80c6" fill="none"/>
      ${zones}
    </svg>`;
  }

  const temp = value => Number.isFinite(value)
    ? value.toLocaleString("en-US", {minimumFractionDigits:1, maximumFractionDigits:1}) : "—";
  function offset(value, rule) {
    if (!Number.isFinite(value) || !rule?.target) return "목표 대비 차이 확인 불가";
    const delta = (value - rule.target) / rule.target * 100;
    return delta === 0 ? "목표와 일치" : `목표보다 ${fixed(Math.abs(delta), Math.abs(delta) < .05 ? 2 : 1)}% ${delta > 0 ? "두꺼움" : "얇음"}`;
  }

  function assessment(row) {
    const {positions, level, rules} = row;
    const film = rules.oxide_thickness_nm;
    const abnormal = key => ["danger", "warning"].includes(positions[key].level);
    const issues = positionKeys.filter(abnormal).sort((a, b) =>
      (positions[b].level === "danger") - (positions[a].level === "danger"));
    const differences = issues.map(k => {
      if (!film?.target) return POSITION[k] + " 이탈";
      const delta = (positions[k].value - film.target) * 100 / film.target;
      return POSITION[k] + " " + (delta > 0 ? "+" : "") + fixed(delta) + "%";
    }).join(" · ");
    const deviation = row.signals.find(s => s.stage === "hold" && s.level === state(level));
    const version = rule => rule ? `${METHOD[method]} 산화 기준 v${rule.version}` : "적용 기준 확인 대기";
    const pending = !row.complete ? " · 측정 대기" : "";
    let title, note, rule = version(film);
    if (level === 3) {
      title = "산화 판정 대기";
      const missing = positionKeys.filter(k => !Number.isFinite(positions[k].value)).map(k => POSITION[k]);
      note = missing.length ? `${missing.join("·")} 막 두께 측정 대기 중입니다.` : "배치 검사와 기준 판정을 기다리고 있습니다.";
    } else if (level === 0) {
      title = "산화 배치 정상";
      note = "세 위치의 막 두께와 비균일도, 유지 온도가 모두 정상입니다.";
    } else if (issues.length && positions[issues[0]].level === state(level)) {
      const main = issues[0];
      title = `${POSITION[main]} 막 두께 ${names[level]}${pending}`;
      const other = positionKeys.filter(k => k !== main);
      note = issues.length > 1 ? "목표 대비 " + differences : offset(positions[main].value, film);
      if (other.every(k => positions[k].level === "normal")) note += ` · ${other.map(k => POSITION[k]).join("·")} 정상`;
    } else if (row.levels.nonuniformity_pct === level) {
      const spread = rules.nonuniformity_pct;
      title = "배치 비균일도 " + names[level] + pending;
      note = `비균일도 ${fixed(row.nonuniformity_pct, 2)}%` +
        (spread ? ` (정상 ≤ ${spread.normal_limit}%)` : "");
      if (issues.length) note += " · 목표 대비 " + differences;
      rule = version(spread);
    } else {
      const heat = rules.furnace_temp_c;
      title = "유지 온도 " + names[level] + pending;
      note = `첫 ${names[level]} ${clock(deviation?.at)} · ${temp(deviation?.temp)} °C` +
        (heat ? ` · 목표 ${heat.target} ± ${heat.normal_limit} °C` : "");
      if (issues.length) note += " · 목표 대비 " + differences;
      rule = version(heat);
    }
    return {level, title, note, rule, link:"배치 상세", onClick: () => showDetail(row.batchId, detail(row))};
  }

  function detail(row) {
    const film = row.rules.oxide_thickness_nm;
    const line = (label, value, level) => `<div class="detail-row"><span>${label}</span>
        <strong>${value}</strong>${level ? tag(level) : ""}</div>`;
    const points = positionKeys.map(k => {
      const {value, level, waferId} = row.positions[k];
      const delta = Number.isFinite(value) ? offset(value, film) : "측정 대기";
      return line(POSITION[k] + `<small>${esc(waferId || "—")}</small>`,
        `${fixed(value, 2)} nm<small>${delta}</small>`, level);
    }).join("");
    const rules = Object.entries(METRIC).map(([key, label]) => {
      const c = row.rules[key];
      return c ? `${label} v${c.version} · ${c.target == null ? "" : "목표 " + c.target + " " + esc(c.unit) + " · "}정상 한계 ${c.normal_limit}${esc(c.limit_unit)} · 주의 한계 ${c.warning_limit}${esc(c.limit_unit)}`
        : label + " 기준 확인 대기";
    }).join("<br>");
    const alert = row.signals.find(s => s.stage === "hold" && s.level === "danger") ||
      row.signals.find(s => s.stage === "hold" && s.level === "warning");
    return `<div class="ox-batch-detail">
      <p class="detail-note">${esc(furnace)} · ${dryWet[row.method]}${row.lotId ? " · " + esc(row.lotId) : ""}<br>
        투입 ${ProcessUI.stamp(row.started)} KST · ${row.done ? "검사 " + ProcessUI.stamp(row.done) + " KST" : "측정 대기"}</p>
      ${line("배치 판정", row.complete ? "검사 완료" : "측정 대기", state(row.level))}
      ${points}
      ${line("배치 비균일도", fixed(row.nonuniformity_pct, 2) + "%", state(row.levels.nonuniformity_pct))}
      ${line("유지 최고 온도", temp(row.furnace_temp_c) + " °C", state(row.levels.furnace_temp_c))}
      ${alert ? line("유지 온도 이탈 · " + clock(alert.at), temp(alert.temp) + " °C", alert.level) : ""}
      ${line("유지 구간 평균 유량", fixed(row.gas_flow_slm, 2) + " slm")}
      <p class="detail-note">${rules}</p>
    </div>`;
  }

  function stats(host, rows, index) {
    const row = rows[index];
    const recent = rows.slice(Math.max(0, index - 19), index + 1);
    const heat = row.rules.furnace_temp_c;
    const spread = row.rules.nonuniformity_pct;
    const wet = method === "wet";
    ProcessUI.stats(host, [
      {label:"유지 최고 온도", icon:"temp", color:"#ffc681", value:temp(row.furnace_temp_c), unit:"°C",
        hint:heat ? `목표 ${heat.target.toLocaleString("en-US")} °C` : "목표 확인 대기", values:recent.map(r => r.furnace_temp_c)},
      {label:"배치 비균일도", icon:"layers", color:"#5ae2c6", value:fixed(row.nonuniformity_pct, 2), unit:"%",
        hint:spread ? `정상 범위 ${spread.normal_limit}% 이하` : "기준 확인 대기", values:recent.map(r => r.nonuniformity_pct)},
      {label:wet ? "수증기 유량" : "산소 유량", icon:"wave", color:"#77baff", value:fixed(row.gas_flow_slm), unit:"slm",
        hint:"유지 평균 · " + (wet ? "H₂O" : "O₂"), values:row.signals.filter(s => s.stage === "hold").map(s => s.flow)}
    ], assessment(row));
  }

  function download(rows) {
    if (!rows.length) return;
    ProcessUI.csv(`FabScope_${hosted ? "가상" : "시연"}_산화_${furnace}_${METHOD[method]}.csv`, [
      ["측정 시각 (KST)", "확산로", "방식", "배치 ID", "입구 (nm)", "중앙 (nm)", "출구 (nm)", "비균일도 (%)",
        "유지 최고 온도 (°C)", "유지 평균 유량 (slm)", "판정", "검사 상태", "입구 웨이퍼", "중앙 웨이퍼", "출구 웨이퍼"],
      ...rows.map(r => [ProcessUI.stamp(r.at), furnace, METHOD[method], r.batchId, r.inlet_nm, r.oxide_thickness_nm,
        r.outlet_nm, r.nonuniformity_pct, r.furnace_temp_c, r.gas_flow_slm, names[r.level], r.complete ? "완료" : "측정 대기",
        ...positionKeys.map(k => r.positions[k].waferId)])
    ]);
  }

  const chartOptions = [
    {key:"oxide_thickness_nm", label:"중앙 산화막 두께", unit:"nm"},
    {key:"furnace_temp_c", label:"유지 최고 온도", unit:"°C"},
    {key:"nonuniformity_pct", label:"배치 비균일도", unit:"%", digits:2}
  ];

  function select(id) {
    const row = processRows().find(r => r.batchId === id);
    if (!row) return;
    pinned = id;
    if (filter && !rowsFor(filter).includes(row)) filter = 0;
    renderAnalysis($("#analysis"), processRows());
    renderTable();
  }

  function renderAnalysis(host, rows) {
    if (!host.querySelector(".ox-analysis")) {
      host.innerHTML = `<div class="analysis-grid ox-analysis">
        <div class="ox-trend"></div>
        <section class="analysis-side ox-map"></section>
      </div><section class="ox-stats" aria-label="산화 주요 지표와 판정"></section>`;
    }
    const filtered = filter ? rowsFor(filter) : [];
    const chosen = rows.find(r => r.batchId === pinned);
    const row = filtered.length && !filtered.includes(chosen) ? filtered[0] : chosen || rows.at(-1);
    if (pinned && !chosen) pinned = null;
    selectedId = row.batchId;
    const index = rows.indexOf(row);
    const {key, label, unit, digits = 1} = chartOptions.find(c => c.key === analysisMetric);
    const limit = row.rules[key];
    const target = limit?.target;
    const distance = key === "oxide_thickness_nm" ? target * limit?.normal_limit / 100 : limit?.normal_limit;
    const normal = limit && [Math.max(0, target - distance), (target ?? 0) + distance].map(v => +v.toFixed(3));
    FabTrend.render(host.querySelector(".ox-trend"), {
      scope: "oxidation", title: label, unit, digits, selected:index, sampleUnit:"배치", target, normal,
      color:"#5ae2c6", averageColor:"#c3a4ff", level:row.levels[key],
      values:rows.map(item => item[key]), times:rows.map(item => item.done ?? null),
      metric:key, options:chartOptions, onMetric(next) { analysisMetric = next; renderAnalysis(host, rows); },
      onSelect: i => select(rows[i].batchId)
    });

    const side = host.querySelector(".ox-map");
    const focus = side.contains(document.activeElement) ? document.activeElement.getAttribute("aria-label") : null;
    const steps = ["투입", "승온", "산화 유지", "냉각", "측정"];
    const current = {heat:1, hold:2, cool:3, oxide:4, uniformity:4}[row.stage] ?? 0;
    side.innerHTML = `<div class="ox-map-header"><h2>${icon("layers", 20)}확산로 위치별 막 두께</h2><span>3장 비교 · nm</span></div>
      <div class="ox-tube">${tube(row.positions)}</div>
      <div class="ox-picker">
        <button type="button" aria-label="이전 산화 배치" ${index === 0 ? "disabled" : ""}>${chevron}</button>
        <label>배치 <strong>${esc(row.batchId)}</strong>${icon("chevron", 14)}
          <time class="sr-only">${ProcessUI.stamp(row.at)} KST</time>
          <select aria-label="산화 배치 선택">${rows.slice().reverse().map(r =>
            `<option value="${esc(r.batchId)}" ${row === r ? "selected" : ""}>${esc(r.batchId)} · ${names[r.level]}</option>`).join("")}
          </select>
        </label>
        <button type="button" aria-label="다음 산화 배치" ${index === rows.length - 1 ? "disabled" : ""}>${chevron}</button>
      </div>${ProcessUI.steps(steps)}`;
    side.querySelectorAll(".process-steps span")[current].setAttribute("aria-current","step");
    side.querySelector("select").onchange = e => select(e.target.value);
    side.querySelectorAll("button").forEach((button, i) => {
      button.onclick = () => select(rows[index + (i ? 1 : -1)].batchId);
    });
    if (focus) {
      const el = side.querySelector(`[aria-label="${CSS.escape(focus)}"]`);
      (el?.disabled ? side.querySelector("button:enabled") : el)?.focus({preventScroll:true});
    }
    stats(host.querySelector(".ox-stats"), rows, index);
    if (hosted) {
      root.querySelector('[data-part="temperature"]').innerHTML = temperatureChart(row);
      root.querySelector('[data-part="positions"]').innerHTML = positionChart(row);
    }
  }

  const page = {
    title: "산화 공정", panel: "산화 배치 기록", pending:true,
    item:{key:"batchId", label:"배치 ID", short:row => esc(row.batchId)},
    columns: [
      {key:"inlet_nm", label:"입구", unit:"nm"},
      {key:"oxide_thickness_nm", label:"중앙", unit:"nm"},
      {key:"outlet_nm", label:"출구", unit:"nm"},
      {key:"nonuniformity_pct", label:"비균일도", unit:"%", digits:2}
    ],
    rows: [],
    status: {state: "pending", label: "연결 중", message: "산화 데이터를 불러오는 중입니다."},
    load, render, card, download, detail,
    sample: () => OxidationData.sample(furnace, method, Date.now(), demoStart),
    analysis: {render: renderAnalysis, select, get selectedId() { return selectedId; }}
  };
  return page;
})();

const oxidationAnalysis = oxidationPage.analysis;
