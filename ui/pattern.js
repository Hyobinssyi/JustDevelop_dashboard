"use strict";

// LOT와 배선 층별 검사 판정과 장비 조건을 같은 화면에서 조회한다.
const patternPage = (() => {
  const {specs, rowsFor, levels, number, signed, verdict, jobKey, layerName} = PatternData;
  const filters = {all: "전체", normal: "정상", warning: "주의", danger: "위험", pending: "대기", missed: "미투입"};
  const states = {passed: "통과", stopped: "중지", hold: "판정 대기", running: "진행 중", missed: "미투입"};
  let root, controls, key, spec, request, evidenceRequest;
  let rows, source, device, selected, filter, saved;
  const valueUnit = () => spec.valueUnit ?? "nm";
  const valueDigits = () => spec.count ? 0 : 1;
  // 서버 기록 없이 화면을 확인하는 시연. source는 검사 항목을 바꿀 때 다시 계산할 원본이다.
  const demos = {
    deposition: {label: "추세 시연", load: () => ({rows: Deposition.demo()}),
      text: "시연 전용 데이터입니다. 마지막 6회는 막 두께가 정상 범위 안에서 연속 상승합니다."},
    implant: {label: "화면 시연", load: () => ({source: Implant.demo()}),
      text: "시연 전용 데이터입니다. DEMO-04는 면저항, DEMO-08은 주입 깊이가 위험입니다."},
    metal: {label: "화면 시연", load: () => ({source: Metal.demo()}),
      text: "시연 전용 데이터입니다. LOT와 층을 선택해 배선 저항, 끊김, 붙음을 비교하세요."}
  };
  const get = s => root.querySelector(s);
  const missed = row => row.status === "missed";
  const matches = (row, state) => state === "signal" ? Boolean(row.trend) : state === "all" || levels[row.level] === state;

  async function read(query, signal) {
    const response = await fetch("/api/processes?" + query, {cache: "no-store", signal});
    const body = await response.json();
    if (!response.ok || body.source !== "supabase" || !Array.isArray(body.items)) throw new Error("unavailable");
    return body.items;
  }

  function notice(state, label, text, retry = false) {
    $(".simulation").dataset.state = state;
    $("#source").textContent = label;
    const box = get(".pattern-notice");
    box.dataset.state = state;
    box.hidden = !text;
    box.textContent = text;
    if (retry) {
      const button = document.createElement("button");
      button.className = "btn";
      button.textContent = "다시 시도";
      button.onclick = refresh;
      box.append(button);
    }
    if (demos[key] && hosted && (saved || (!rows.length && state !== "pending"))) {
      const demo = document.createElement("button");
      demo.className = "btn deposition-demo";
      demo.textContent = saved ? "시연 종료" : demos[key].label;
      demo.onclick = toggleDemo;
      box.append(demo);
    }
  }

  function toggleDemo() {
    request?.abort();
    request = null;
    if (saved) {
      ({rows, source, device, selected, filter} = saved);
      if (source) rows = rowsFor(key, source.lots, source.history, spec);
      saved = null;
      notice("pending", "연결 중", rows.length ? "" : spec.name + " 기록을 불러오는 중입니다.");
      render();
      refresh();
    } else {
      saved = {rows, source, device, selected, filter};
      const demo = demos[key].load();
      source = demo.source;
      rows = demo.rows ?? rowsFor(key, source.lots, source.history, spec);
      device = selected = null;
      filter = "all";
      notice("preview", demos[key].label, demos[key].text);
      render();
    }
    get(".pattern-notice .deposition-demo, .signal-bar .deposition-demo")?.focus({preventScroll:true});
    window.scrollTo(0, 0);
  }

  async function refresh() {
    if (!root || !hosted || saved) return;
    request?.abort();
    const controller = request = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]);
    const query = `view=history&process=${key}&limit=500`;
    let next;
    try {
      const [lots, history] = await Promise.all([
        read("view=lots&limit=500", signal), read(query, signal)
      ]);
      if (request !== controller) return;
      // 금속 검사의 전류는 앞선 채움 작업에서 측정한다. 잘린 기록은 그 시작 시각까지 조회한다.
      const starts = lots.filter(row => row.process === key || (key === "metal" && row.process === "metal_fill"))
        .map(row => Date.parse(row.started_at));
      const from = Math.min(...starts);
      if (history.length === 500 && from < Date.parse(history.at(-1).measured_at)) {
        const period = new URLSearchParams({from: new Date(from).toISOString(), to: history.at(-1).measured_at});
        history.push(...await read(query + "&" + period, signal));
      }
      if (request !== controller) return;
      next = rowsFor(key, lots, history, spec);
      source = {lots, history};
    } catch {
      if (request !== controller) return;
      notice("offline", rows.length ? "이전 측정값" : "연결 실패",
        spec.name + " 기록을 불러오지 못했습니다." + (rows.length ? " 이전 조회 결과를 표시합니다." : ""), true);
      return;
    }
    rows = next;
    notice("online", "Supabase · 가상 데이터", rows.length ? "" : spec.name + " 공정에 기록된 LOT가 없습니다.");
    render();
  }

  function changeMetric(metric, row) {
    selected = jobKey(row);
    spec = spec.views.find(view => view.metric === metric);
    rows = rowsFor(key, source.lots, source.history, spec);
    // 등급은 항목마다 다르다. 필터를 풀어 보고 있던 LOT를 유지한다.
    if (filter !== "missed") filter = "all";
    render();
    get('.pattern-trend [data-pref="metric"]')?.focus({preventScroll: true});
  }

  function choose(row) {
    selected = jobKey(row);
    if (missed(row)) filter = "missed";
    else if (!matches(row, filter)) filter = "all";
    render();
  }

  function selectors(devices, lots, row) {
    controls.replaceChildren();
    if (devices.length) ProcessUI.select(controls, {
      label: "설비 선택", icon: "chip", options: devices.map(value => ({value, label: value})), value: device,
      onChange(value) { device = value; selected = null; filter = "all"; render(); }
    });
    ProcessUI.select(controls, {
      label: "LOT 선택", icon: "grid", value: jobKey(row),
      options: lots.map(item => ({value: jobKey(item), label: [item.lot_id, layerName(item), states[item.status]].filter(Boolean).join(" · ")})),
      onChange(value) { choose(lots.find(item => jobKey(item) === value)); }
    });
  }

  function analysis(entered, row, siblings) {
    // 목표가 다른 일반 막과 배리어 막을 같은 선으로 잇지 않는다.
    const metric = item => item.inspection?.metric ?? spec.metric;
    const history = missed(row) ? [row] : entered.filter(item => metric(item) === metric(row)).reverse();
    const limit = row.inspection?.normal_limit;
    const {target} = row;
    FabTrend.render(get(".pattern-trend"), {
      scope: key, title: metric(row) === "barrier_thickness_nm" ? "배리어 막 두께" : spec.title,
      unit: valueUnit(), sampleUnit: key === "metal" ? "검사" : "LOT", digits: valueDigits(),
      options: spec.views?.map(view => ({key: view.metric, label: view.title})), metric: spec.metric,
      onMetric: value => changeMetric(value, row),
      level: missed(row) ? undefined : row.level, color: spec.color, target,
      normal: Number.isFinite(limit) && Number.isFinite(target) ? [target - limit, target + limit] : undefined,
      values: history.map(item => item.value ?? null), times: history.map(item => item.inspection?.measured_at ?? null),
      signals: key === "deposition" ? history.map(item => item.trend?.reason ?? null) : undefined,
      ranges: [10, 20, 60], selected: history.indexOf(row), onSelect: index => choose(history[index])
    });
    const i = siblings.indexOf(row);
    const side = get(".pattern-side");
    side.innerHTML = `<div class="pattern-head"><h2>${icon(spec.icon, 20)}${spec.diagram}</h2><span>단면 개념도</span></div>
      <div class="pattern-section">${cutaway(key === "etch", row)}</div>
      ${key === "metal" && !missed(row) ? Metal.measurements(row, spec) : ""}
      <div class="pattern-picker">
        <button class="pattern-prev" aria-label="이전 LOT" ${i === siblings.length - 1 ? "disabled" : ""}>${icon("next", 16)}</button>
        <span>LOT <strong>${ProcessUI.esc(row.lot_id)}</strong>${layerName(row) ? " · " + layerName(row) : ""}</span>
        <button class="pattern-next" aria-label="다음 LOT" ${i === 0 ? "disabled" : ""}>${icon("next", 16)}</button>
      </div>${ProcessUI.steps(spec.steps)}`;
    get(".pattern-prev").onclick = () => choose(siblings[i + 1]);
    get(".pattern-next").onclick = () => choose(siblings[i - 1]);
    side.querySelectorAll("[data-metal-metric]").forEach(button => {
      button.onclick = () => {
        changeMetric(button.dataset.metalMetric, row);
        side.querySelector(`[data-metal-metric="${spec.metric}"]`).focus({preventScroll:true});
      };
    });
  }

  function metrics(entered, row) {
    const recent = entered.slice(0, 20);
    const count = list => new Set(list.filter(item => item.status === "stopped").map(item => item.lot_id)).size;
    const trend = missed(row) ? [] : entered.slice(entered.indexOf(row), entered.indexOf(row) + 20).reverse();
    const result = verdict(spec, row);
    if (row.stopped_at && !missed(row)) {
      result.rule = ProcessUI.clock(row.stopped_at) + " 중지 · " + result.rule;
    }
    ProcessUI.stats(get(".pattern-stats"), [
      {label: key === "metal" ? spec.signal : "마지막 " + spec.signal, unit: spec.unit, value: number(row.values.at(-1), spec.digits),
        hint: row.values.length ? "참고값 · 30초 간격" : "신호 없음",
        icon: key === "deposition" ? "temp" : spec.icon, color: key === "deposition" ? "#66dcd0" : "#ffc27d", values: row.values},
      {label: (key === "etch" ? "깊이" : spec.measurement) + (spec.count ? " 허용량 대비" : " 목표 대비"),
        unit: valueUnit(), value: signed(row.delta, valueDigits()),
        hint: spec.count ? "0건 허용" : "목표 " + number(row.target) + " " + valueUnit(), icon: "gauge", color: spec.color,
        values: trend.map(item => item.delta)},
      {label: key === "metal" ? "최근 LOT 중지" : "최근 검사 기록의 LOT 중지", unit: "건", value: String(count(recent)),
        hint: key === "metal" ? `최근 ${recent.length}회 기준` :
          (spec.views ? spec.views.map(view => view.measurement).join("·") : spec.measurement) + " 위험 판정", icon: "bell", color: "#ed95da",
        values: recent.map((_, i) => count(entered.slice(i, i + 20))).reverse()}
    ], {...result, level: key === "metal" && row.status === "stopped" ? 2 : row.level,
      link: saved ? null : "LOT 추적", onClick: () => flowPage.openLot(row.lot_id, key)});
    if (key === "deposition") trendSummary(row);
    if (key === "metal") openChecks(row);
  }

  // 끊김이 있는 층에서만 앞 공정을 조회한다. 항목 전환은 같은 결과를 재사용한다.
  async function openChecks(row) {
    const panel = get(".metal-checks");
    const id = Metal.hasOpen(row) ? jobKey(row) : "";
    if (panel.dataset.job === id) return;
    evidenceRequest?.abort();
    panel.dataset.job = id;
    panel.hidden = !id;
    panel.replaceChildren();
    if (!id) return;
    const controller = evidenceRequest = new AbortController();
    panel.textContent = "같은 층의 앞 공정 기록을 불러오는 중입니다.";
    try {
      const history = saved ? source.history : await read(
        `view=history&lot_id=${encodeURIComponent(row.lot_id)}&limit=500`,
        AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]));
      if (!controller.signal.aborted) panel.innerHTML = flowPage.evidenceList(history, row.lot_id, row.layer_no);
    } catch {
      if (controller.signal.aborted) return;
      panel.innerHTML = '앞 공정 기록을 불러오지 못했습니다. <button class="btn">다시 시도</button>';
      panel.querySelector("button").onclick = () => {
        delete panel.dataset.job;
        openChecks(row);
      };
    }
  }

  function trendSummary(row) {
    const bar = get(".signal-bar");
    const reason = row.trend?.reason;
    const message = reason ? reason + " · 설비 점검 권장"
      : missed(row) ? "증착 미투입 LOT입니다."
      : row.level === 3 ? "대표 검사 결과를 기다리고 있습니다."
      : row.level === 2 ? "위험 측정값은 추세 계산에서 제외합니다."
      : "같은 설비의 연속 변화와 최근 5회 평균을 확인합니다.";
    bar.classList.toggle("flagged", Boolean(reason));
    bar.innerHTML = `<div class="signal-label">${icon("trend",17)}${reason ? "이상 징후" : "추세 분석"}</div>
      <p>${ProcessUI.esc(message)}</p><div class="signal-actions">
        <button class="signal-help">${icon("info",15)}감지 기준</button>
        ${saved ? "" : `<button class="btn deposition-demo">${icon("wave",16)}추세 시연</button>`}
      </div>`;
    bar.querySelector(".signal-help").onclick = () => {
      const limit = row.inspection?.normal_limit;
      const band = Number.isFinite(limit) ? ` (현재 ±${limit / 2} nm)` : "";
      showDetail("증착막 두께 이상 징후", `<div class="signal-rules">
        <p>같은 설비와 판정 기준의 LOT별 대표 검사값을 시간순으로 비교합니다. 다음 중 하나라도 충족하면 해당 측정점에 표시합니다.</p>
        <ol><li>6회 연속 측정한 막 두께가 계속 증가하거나 계속 감소합니다.</li>
          <li>최근 5회 평균과 목표의 차이가 정상 허용 편차의 절반${band}을 넘습니다.</li></ol>
        <p>차트의 이동평균은 위험 판정을 포함합니다. 이상 징후를 계산할 때는 위험과 미검사를 건너뛰고, 각 규칙에 필요한 검사 수가 모인 뒤부터 표시합니다.</p>
        <p class="detail-note">챔버 온도는 참고값입니다. 이상 징후는 설비 점검을 권장하는 안내로, 검사 등급이나 LOT 진행 상태를 변경하지 않습니다.</p>
        <p class="detail-note">단면은 외부 재료가 표면에 쌓이는 원리를 보여 줍니다. LOT당 한 번의 두께 검사로 위치별 불균일이나 빈틈을 판정할 수 없습니다.</p></div>`);
    };
    if (!saved) bar.querySelector(".deposition-demo").onclick = toggleDemo;
  }

  function log(shown, row) {
    const cols = ["검사 시각", "LOT ID · 배선 층", `${spec.signal} (${spec.unit})`, `${spec.measurement} (${valueUnit()})`,
      `${spec.count ? "허용량" : "목표"} 대비 (${valueUnit()})`, "판정", "LOT 상태"];
    const deposition = key === "deposition";
    const choices = deposition ? {...filters, signal:"이상 징후"} : filters;
    if (deposition) cols.push("추세");
    const esc = ProcessUI.esc;
    const panel = get(".pattern-log");
    const offset = panel.querySelector(".table-scroll")?.scrollLeft ?? 0;
    panel.innerHTML = `<div class="panel-head"><h2>${spec.name} 검사 기록</h2>
      <small>${device ? esc(device) + " · " : ""}최신순</small>
      <div class="filters" role="group" aria-label="판정 필터">${Object.entries(choices).map(([state, label]) =>
        `<button data-state="${state}" aria-pressed="${filter === state}">${label}</button>`).join("")}</div>
      <button class="btn pattern-csv" ${shown.length ? "" : "disabled"}>${icon("download", 16)}CSV 저장</button></div>
      <div class="table-scroll"><table aria-label="${spec.name} 검사 기록">
        <thead><tr>${cols.map(name => `<th>${name}</th>`).join("")}<th aria-label="선택"></th></tr></thead>
        <tbody>${shown.map(item => `<tr data-pattern-lot="${esc(jobKey(item))}" aria-selected="${row === item}">
          <td title="${item.inspection?.measured_at ? ProcessUI.stamp(item.at) : ""}">${item.inspection?.measured_at ? ProcessUI.clock(item.at) : "—"}</td>
          <td><button aria-label="${esc(item.lot_id)} ${layerName(item)} 선택">${esc(item.lot_id)}${layerName(item) ? " · " + layerName(item) : ""}</button></td>
          <td data-field="${cols[2]}">${number(item.values.at(-1), spec.digits)}</td>
          <td data-field="${cols[3]}" class="${levelClass(item.level)}">${number(item.value, valueDigits())}</td>
          <td data-field="${cols[4]}">${signed(item.delta, valueDigits())}</td><td>${missed(item) ? "—" : badge(item.level)}</td>
          <td data-field="${cols[6]}">${states[item.status]}</td>
          ${deposition ? `<td class="signal-cell">${item.trend ? `<span title="${esc(item.trend.reason)}">${icon("trend",14)}이상 징후</span>` : "—"}</td>` : ""}
          <td>${icon("next", 16)}</td></tr>`).join("")}</tbody></table>
        ${shown.length ? "" : `<p class="pattern-empty" role="status">해당하는 LOT 기록이 없습니다. 위 분석은 ${esc(row.lot_id)} 기준입니다.</p>`}
      </div>`;
    panel.querySelector(".table-scroll").scrollLeft = offset;
    panel.onclick = event => {
      const lot = event.target.closest("[data-pattern-lot]");
      const state = event.target.closest("[data-state]")?.dataset.state;
      if (lot) {
        choose(shown.find(item => jobKey(item) === lot.dataset.patternLot));
        const chart = get(".analysis-grid");
        if (chart.getBoundingClientRect().bottom < 100) chart.scrollIntoView({block: "start"});
      } else if (state) {
        filter = state;
        selected = state === "all" ? null : jobKey(row);
        render();
      }
    };
    panel.querySelector(".pattern-csv").onclick = () => ProcessUI.csv(`FabScope_가상_${spec.name}${spec.views ? "_" + spec.measurement : ""}_${device || "미투입"}.csv`, [
      cols, ...shown.map(item => [item.inspection?.measured_at ? ProcessUI.stamp(item.at) : "", [item.lot_id, layerName(item)].filter(Boolean).join(" · "),
        item.values.at(-1), item.value, item.delta == null ? "" : number(item.delta, valueDigits()), missed(item) ? "" : names[item.level], states[item.status]])
    ].map((fields, i) => {
      if (!deposition || !i) return fields;
      const {trend} = shown[i - 1];
      return [...fields, trend ? "이상 징후 · " + trend.reason : ""];
    }));
  }

  function render() {
    const area = get(".pattern-data");
    area.classList.toggle("is-demo", Boolean(saved));
    area.hidden = !rows.length;
    if (!rows.length) {
      evidenceRequest?.abort();
      controls.replaceChildren();
      FabTrend.dispose();
      area.replaceChildren();
      return;
    }
    if (!area.firstChild) {
      area.innerHTML = `<div class="analysis-grid"><div class="pattern-trend"></div>
        <section class="analysis-side pattern-side"></section></div>
        <section class="pattern-stats" aria-label="주요 지표와 판정"></section>
        ${key === "deposition" ? '<section class="signal-bar" aria-label="막 두께 추세"></section>' : ""}
        ${key === "metal" ? '<section class="metal-checks" aria-label="끊김 점검 후보" aria-live="polite" hidden></section>' : ""}
        <section class="panel pattern-log"></section>`;
    }
    const focus = document.activeElement;
    const focusedLot = focus.closest("[data-pattern-lot]")?.dataset.patternLot;
    const devices = [...new Set(rows.filter(item => !missed(item)).map(item => item.equipment_id))];
    if (!devices.includes(device)) device = devices[0];
    const lots = rows.filter(item => missed(item) || item.equipment_id === device);
    const entered = lots.filter(item => !missed(item));
    const matching = filter === "missed" || (!entered.length && filter === "all") ? lots.filter(missed)
      : entered.filter(item => matches(item, filter));
    // 결과가 없는 필터에서는 보고 있던 LOT의 분석을 유지하고 표에 안내를 표시한다.
    const choices = matching.length ? matching : lots;
    const latest = key === "metal" && filter === "all" && matching.find(item => Number.isFinite(item.value));
    const row = choices.find(item => jobKey(item) === selected) || latest || matching[0] || entered[0] || lots[0];
    if (selected && selected !== jobKey(row)) selected = null;
    selectors(devices, lots, row);
    analysis(entered, row, matching.length ? matching : missed(row) ? lots.filter(missed) : entered);
    metrics(entered, row);
    log(matching, row);
    const restore = selector => get(selector)?.focus({preventScroll: true});
    if (focus.matches(".pattern-prev, .pattern-next")) {
      const previous = get(".pattern-prev");
      const next = get(".pattern-next");
      (focus.matches(".pattern-prev") && !previous.disabled || next.disabled ? previous : next).focus({preventScroll: true});
    } else if (focus.dataset.state) restore(`.filters [data-state="${filter}"]`);
    else if (focusedLot) restore(`[data-pattern-lot="${CSS.escape(focusedLot)}"] button`);
    else if (focus.matches(".pattern-csv")) restore(".pattern-csv");
    else if (focus.matches(".signal-help")) restore(".signal-help");
    else if (focus.matches(".deposition-demo")) restore(".deposition-demo");
    else if (focus.dataset.metalMetric) restore(`[data-metal-metric="${spec.metric}"]`);
    else if (focus.tagName === "SELECT") {
      const label = CSS.escape(focus.getAttribute("aria-label"));
      controls.querySelector(`[aria-label="${label}"]`)?.focus({preventScroll: true});
    }
  }

  function close() {
    evidenceRequest?.abort();
    request?.abort();
    request = null;
    if (root) {
      root.replaceChildren();
      controls.replaceChildren();
      root = null;
      FabTrend.dispose();
    }
  }

  function open(process, container, toolbar) {
    close();
    key = process;
    spec = specs[key];
    root = container;
    root.style.setProperty("--diagram-color", spec.color);
    controls = toolbar;
    rows = [];
    source = null;
    saved = null;
    device = selected = null;
    filter = "all";
    root.innerHTML = '<div class="pattern-notice" role="status"></div><div class="pattern-data"></div>';
    if (!hosted) {
      if (demos[key]) return toggleDemo();
      notice("preview", "로컬 시연", spec.name + " LOT 측정값은 배포된 주소에서 확인할 수 있습니다.");
      return;
    }
    notice("pending", "연결 중", spec.name + " 기록을 불러오는 중입니다.");
    return refresh();
  }

  function cutaway(etch, row) {
   const {value, target, status} = row;
   if (key === "metal" && !missed(row)) return Metal.render(row);
   if (!Number.isFinite(value) || !Number.isFinite(target) || target <= 0) {
     return '<p>' + (status === "missed" ? "해당 공정 미투입" : "검사 및 판정 대기") + '</p>';
   }
   if (key === "deposition") return Deposition.render(row);
   if (key === "implant") return Implant.render(row);
   // 숫자는 원 측정값, 개념도는 과도한 축소·확대를 피하도록 비율을 제한한다.
   const ratio = Math.max(.55, Math.min(1.35, value / target));
   const width = 64 * ratio, left = 181 - width / 2, right = left + width;
   const bottom = 69 + 127 * Math.min(1.13, ratio);
   const gap = Math.abs(bottom - 196), base = Math.min(bottom, 196), point = (196 + bottom) / 2;
   const block=(x,y,w,h,mat,top,edge=68,up=34)=>`<g stroke-width=".9" stroke-linejoin="round">
   <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="url(#${mat})" stroke="${top}" stroke-opacity=".44"/>
   <path d="M${x} ${y}l${edge} -${up}h${w}l-${edge} ${up}Z" fill="url(#${mat}Light)" stroke="${top}" stroke-opacity=".87"/>
   <path d="M${x+w} ${y}l${edge} -${up}v${h}l-${edge} ${up}Z" fill="url(#${mat})" stroke="${top}" stroke-opacity=".6"/>
   <path d="M${x+w} ${y}l${edge} -${up}v${h}l-${edge} ${up}Z" fill="#080b247a"/>
   </g>`;
   const mats=[["si","#565780","#35355d","#8788ac"],["ox","#319aa2","#185460","#9cefe8"],["pr","#9865e8","#533d97","#dbbbff"],["film","#478bcd","#254575","#8dd2ff"],["res","#d6844e","#90432f","#ffbb7b"]];
   const legend=(x,c,t)=>`<g transform="translate(${x} 247)"><rect width="10" height="10" rx="2.5" y="-9" fill="${c}"/><text x="17" fill="#c8c6df" font-size="13">${t}</text></g>`;
   const photo=`
   ${block(31,189,300,26,'si','#c7c2fa')}
   ${block(31,164,300,25,'ox','#82ffea')}
   ${[31,left,275].map(x=>block(x,110,width,54,'pr','#e2ceff')).join("")}
   <g stroke="#ffe5bd" stroke-dasharray="4 3" stroke-width="1.3" fill="none">
    <path d="M149 163V76M213 163V76L278 47"/>
   </g>
   <g stroke="#e9dcff"><path d="M${left} 111V55M${right} 111V55" stroke-opacity=".7"/>
   <path d="M${left} 65H${right}" marker-start="url(#cap)" marker-end="url(#cap)"/></g>
   <rect x="129" y="19" width="104" height="33" rx="8" fill="#322852" stroke="#c3a5ff"/>
   <text y="41" x="181" font-size="18" font-weight="650" text-anchor="middle" fill="white">${number(value)} nm</text>
   <path d="M270 47H305" stroke="#ffcf8d" stroke-dasharray="4 3"/>
   <text x="310" y="51" font-size="13" fill="#ffcf8d">목표 ${target} nm</text>
   ${legend(76,'#bb91fe','감광막')+legend(177,'#55d3d2','산화막')+legend(278,'#8988b8','실리콘')}`;
   const trench=`
   ${block(36,bottom,306,219-bottom,'si','#9d9ec5',49,24)}
   ${gap > 0 ? block(36,base,306,gap,'res','#ffb778',49,24) : ''}
   ${block(36,69,94,base - 69,'film','#81cfff',49,24)}
   ${block(248,69,94,base - 69,'film','#81cfff',49,24)}
   <path d="M36 196H343" stroke="#ffd3ae" stroke-width="1.6" stroke-dasharray="5 3"/>
   <path d="M130 69H265" stroke="#c6d9ff" stroke-dasharray="4 3"/>
   <path d="M189 71V${bottom - 2}" fill="none" marker-end="url(#cap)" marker-start="url(#cap)" stroke="white" stroke-width="1.5"/>
   <rect x="139" y="109" width="100" height="32" rx="7" fill="#172238" stroke="#84c5ff"/>
   <text x="189" y="131" font-weight="650" font-size="17" text-anchor="middle" fill="#edf7ff">${number(value)} nm</text>
   <path d="M236 ${point}L278 155H293" stroke="#ffd19d" fill="none" stroke-width="1.4"/>
   <circle cx="236" cy="${point}" r="3" fill="#ffce99"/>
   <rect x="292" y="141" width="112" height="28" rx="6" fill="#352731" stroke="#f6bb7c"/>
   <text x="348" y="160" font-size="13.5" font-weight="600" text-anchor="middle" fill="#ffc889">차이 ${signed(row.delta)} nm</text>
   <g stroke="#98c8ff" stroke-width="1.3" opacity=".85">
   ${[149,169,189,209,229].map((v,i)=>`<g transform="translate(${v},${[19,10,21,14,19][i]})"><circle cy="0" r="3" fill="#79b9ff"/><path d="M0 7v19m-4-5 4 5 4-5" fill="none"/></g>`).join('')}</g>
   ${legend(45,'#69b4f1','식각 대상막')+legend(165,'#f3a16c','목표와의 차이')}<path d="M286 243h20" stroke="#ffd3ae" stroke-dasharray="5 3"/><text x="313" y="247" font-size="13" fill="#c8c6df">목표 ${target} nm</text>`;
   return `<svg role="img" aria-label="${etch ? "식각 깊이" : "선폭"} ${number(value)} nm, 목표 ${target} nm" viewBox="0 0 430 265" xmlns="http://www.w3.org/2000/svg">
   <defs>${mats.map(([id,base,dark,light])=>`
   <linearGradient id="${id}" x1=".2" y1="0" x2=".45" y2="1"><stop stop-color="${base}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
   <linearGradient id="${id}Light" x2=".85" y2=".7"><stop stop-color="${base}"/><stop offset=".45" stop-color="${light}"/><stop offset="1" stop-color="${base}"/></linearGradient>`).join("")}
   <pattern id="back" width="15" height="15" patternUnits="userSpaceOnUse"><circle r="1" cx="5" cy="5" fill="#ad9fed" opacity=".17"/></pattern>
   <marker id="cap" orient="auto-start-reverse" markerWidth="7" markerHeight="7" refX="6" refY="3.5"><path d="M0 0L7 3.5L0 7Z" fill="#fff"/></marker>
   </defs><rect x="0" y="0" width="430" height="230" fill="url(#back)"/>
   ${etch ? trench : photo}</svg>`;
  }

  return {open, refresh, close};
})();
