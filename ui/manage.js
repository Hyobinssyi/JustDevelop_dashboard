"use strict";

// 설비 관리 화면 (#9). 측정값 화면과 구조가 달라 #custom-view 전체를 직접 그린다.
const managePage = (() => {
  const {metrics, references} = ManageData;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  // 1970년은 처음부터 적용한다는 뜻으로 넣은 초기 기준이다.
  const since = at => Date.parse(at) <= 0 ? "처음부터 적용" : `${day(at)}부터 적용`;
  const day = at => { const d = new Date(at); return `${date(d)} ${time(d).slice(0, 5)}`; };

  let view;
  let state = {status: "idle", equipment: [], thresholds: [], latest: []};
  let selected = "INS-01";
  let requestId = 0;
  // 방금 저장한 기준이 PC 시계 차이 때문에 '예정'으로 보이지 않게 서버 시각을 따른다.
  let clockGap = 0;
  const now = () => Date.now() + clockGap;

  async function query(name) {
    const response = await fetch(`/api/processes?view=${name}&process=wafer`, {cache: "no-store", signal: AbortSignal.timeout(12000)});
    const body = await response.json();
    const serverTime = Date.parse(response.headers.get("date"));
    // Date 헤더는 초 단위로 내림한 값이라 1초를 더한다.
    if (Number.isFinite(serverTime)) clockGap = serverTime + 1000 - Date.now();
    if (!response.ok) throw new Error(body?.error);
    if (body?.source !== "supabase" || !Array.isArray(body.items)) throw new Error("invalid_response");
    return body.items;
  }

  async function load() {
    const id = ++requestId;
    if (!hosted) {
      state = {...ManageData.sample, latest: [], status: "local"};
      render();
      return;
    }
    if (state.status !== "online") state = {...state, status: "pending"};
    render();
    let next;
    try {
      const [equipment, thresholds, latest] = await Promise.all(["equipment", "thresholds", "latest"].map(query));
      next = {equipment, thresholds, latest, status: "online"};
    } catch (error) {
      next = {...ManageData.sample, latest: [], status: error.message === "not_configured" ? "unconfigured" : "offline"};
    }
    // 늦게 도착한 이전 응답은 버린다.
    if (id !== requestId) return;
    state = next;
    render();
  }

  const sources = {
    pending: ["pending", "연결 중", "설비와 기준값을 불러오는 중입니다."],
    online: ["online", "Supabase", ""],
    local: ["preview", "문서 기준", "DB에 연결하지 않은 화면입니다. 기준 문서의 시연용 값을 표시합니다."],
    unconfigured: ["offline", "문서 기준 · DB 미설정", "DB가 설정되지 않았습니다. 기준 문서의 시연용 값을 표시합니다."],
    offline: ["offline", "문서 기준 · 연결 오류", "서버에서 기준값을 가져오지 못했습니다. 현재 적용 중인 값이 아니라 기준 문서의 시연용 값입니다."]
  };

  const row = (level, text, unit) => `<tr><th scope="row">${badge(level)}</th><td>${text} ${unit}</td></tr>`;

  function criteriaCard(equipmentId, metric) {
    const {label, unit, note} = metrics[metric];
    const {current, upcoming, past} = ManageData.select(state.thresholds, equipmentId, metric, now());
    if (!current) {
      return `<article class="criteria" data-metric="${metric}"><div class="criteria-head"><h3>${label}</h3><button class="btn" data-edit="${metric}">기준 등록</button></div><p>적용 중인 기준이 없어 판정 대기로 표시됩니다.</p>${upcoming.map(next => `<p>예정: 버전 ${next.version} · ${day(next.effective_from)}부터</p>`).join("")}</article>`;
    }
    const range = ManageData.ranges(current);
    return `<article class="criteria" data-metric="${metric}">
      <div class="criteria-head"><h3>${label}</h3><button class="btn" data-edit="${metric}">${icon("settings", 15)}기준 변경</button></div>
      <p>${current.target === null ? "" : `목표 ${current.target} ${unit} · `}버전 ${current.version} · ${since(current.effective_from)}</p>
      <table><caption class="sr-only">${label} 판정 범위</caption><tbody>${row(0, range.normal, unit)}${row(1, range.warning, unit)}${row(2, range.danger, unit)}</tbody></table>
      <p>${note}</p>
      ${upcoming.map(next => `<p class="next">예정: 버전 ${next.version} · ${day(next.effective_from)}부터 정상 ${ManageData.ranges(next).normal} ${unit}</p>`).join("")}
      ${past.length ? `<details><summary>이전 버전 ${past.length}개</summary>${past.map(old => `<p>버전 ${old.version} · ${since(old.effective_from)} · 정상 ${ManageData.ranges(old).normal} ${unit}</p>`).join("")}</details>` : ""}
    </article>`;
  }

  function detail() {
    const machine = state.equipment.find(item => item.equipment_id === selected);
    if (!machine) return "";
    const info = ManageData.equipment[selected];
    const last = state.latest.find(item => item.equipment_id === selected);
    const items = Object.keys(metrics).filter(metric =>
      selected === "INS-01" || state.thresholds.some(t => t.equipment_id === selected && t.metric === metric));
    return `<section class="panel box machine-detail" aria-labelledby="machine-title">
      <h2 id="machine-title">${icon("chip", 21)}${esc(machine.name)} <small>${esc(selected)}</small></h2>
      ${info ? `<p>${info.role}</p>` : "<p>등록된 설명이 없습니다.</p>"}
      <dl>
        ${info ? `<div><dt>사용 단계</dt><dd>${info.stage}</dd></div><div><dt>기록 항목</dt><dd>${info.signals.join(", ")}</dd></div>` : ""}
        <div><dt>마지막 측정</dt><dd>${last ? day(last.measured_at) : state.status === "online" ? "측정 대기" : "DB 연결 후 표시"}</dd></div>
        ${info ? `<div><dt>불량과의 관계</dt><dd>${info.cause}</dd></div>` : ""}
      </dl>
      <h3 class="section-title">${icon("gauge", 19)}판정 기준</h3>
      ${items.length ? `<div class="criteria-list">${items.map(metric => criteriaCard(selected, metric)).join("")}</div>`
        : "<p>이 설비의 신호는 원인 추적용이며 등급 기준을 두지 않습니다.</p>"}
    </section>`;
  }

  function render() {
    // 요청 중 다른 메뉴로 이동했다면 그 화면의 출처 표시를 건드리지 않는다.
    if (custom !== api) return;
    const [indicator, label, message] = sources[state.status];
    $(".simulation").dataset.state = indicator;
    $("#source").textContent = label;
    const notice = message ? `<div class="manage-notice" data-state="${indicator}" role="status">${icon("info", 17)}<span>${message}</span>${indicator === "offline" ? '<button class="btn" data-retry>다시 시도</button>' : ""}</div>` : "";
    if (state.status === "pending") {
      view.innerHTML = notice;
      return;
    }
    if (!state.equipment.some(item => item.equipment_id === selected)) selected = state.equipment[0]?.equipment_id;
    const focus = view.contains(document.activeElement) ? document.activeElement.dataset.machine : null;
    view.innerHTML = `${notice}
      <div class="manage-grid">
        <section class="panel box machine-list" aria-labelledby="machines-title">
          <h2 id="machines-title">${icon("wafer", 20)}웨이퍼 제조 설비</h2>
          <div class="machines">${state.equipment.map(({equipment_id: id, name}) =>
            `<button data-machine="${esc(id)}" aria-pressed="${id === selected}"><span><strong>${esc(name)}</strong><small>${esc(id)} · ${ManageData.equipment[id]?.stage ?? "단계 미등록"}</small></span>${icon("next")}</button>`).join("") || "<p>등록된 설비가 없습니다.</p>"}</div>
        </section>
        ${detail()}
        <section class="panel box machine-guide" aria-labelledby="about-title">
          <h2 id="about-title">${icon("info", 18)}공정과 불량 원인</h2>
          <p>웨이퍼 제조는 단결정 잉곳을 절단하고 연마해 칩의 바탕이 되는 얇은 원판을 만드는 공정입니다. 이 화면은 <strong>두께 불량</strong>을 다룹니다.</p>
          <ol>
            <li><strong>원인</strong> 절단 속도가 맞지 않거나 연마할 때 위치마다 깎이는 양이 다릅니다.</li>
            <li><strong>먼저 보이는 신호</strong> 와이어 속도, 이송 속도, 연마 압력의 변화입니다.</li>
            <li><strong>검사 결과</strong> 5점 평균이 목표에서 벗어나거나 두께 편차(TTV)가 커집니다.</li>
          </ol>
          <h3 class="section-title">참고 자료</h3>
          <ul>${references.map(({label, url}) => `<li><a href="${url}" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only"> (새 창)</span></a></li>`).join("")}</ul>
          <p class="caution">기준값은 모두 시연용이며 실제 양산 규격이 아닙니다.</p>
        </section>
      </div>`;
    if (focus) view.querySelector(`[data-machine="${CSS.escape(focus)}"]`)?.focus({preventScroll: true});
  }

  const saveErrors = {
    unauthorized: "관리자 토큰이 맞지 않습니다.",
    editing_disabled: "서버에 ADMIN_TOKEN이 없어 저장할 수 없습니다.",
    invalid_input: "입력값을 확인하세요.",
    not_configured: "서버에 DB가 설정되지 않았습니다."
  };

  function edit(metric) {
    const {label, unit, target} = metrics[metric];
    const equipmentId = selected;
    const {current} = ManageData.select(state.thresholds, equipmentId, metric, now());
    const canSave = state.status === "online";
    const field = (name, text, value = "", attributes = 'inputmode="decimal"') => `<label for="edit-${name}">${text}</label>
      <input id="edit-${name}" name="${name}" autocomplete="off" ${attributes} value="${esc(value)}" aria-describedby="error-${name}"><p class="field-error" id="error-${name}"></p>`;
    showDetail(`${label} 기준 변경`, `<form id="criteria-form" novalidate>
      ${target ? field("target", `목표 (${unit})`, current?.target) : ""}
      <div class="pair"><div>${field("normal_limit", `정상 한계 (${unit})`, current?.normal_limit)}</div>
      <div>${field("warning_limit", `주의 한계 (${unit})`, current?.warning_limit)}</div></div>
      <p class="detail-note" id="edit-preview" role="status"></p>
      ${field("changed_by", "변경자", "", 'maxlength="50"')}
      ${field("reason", "변경 사유", "", 'maxlength="200"')}
      ${canSave ? field("token", "관리자 토큰", "", 'type="password"') : ""}
      <button class="btn save" disabled>저장</button>
      <p class="detail-note" id="save-status" role="status">${canSave ? "새 버전으로 추가되며, 저장한 뒤 검사하는 웨이퍼부터 적용합니다."
        : "DB에 연결되지 않아 저장할 수 없습니다. 입력값 검사와 미리보기만 됩니다."}</p>
    </form>`);
    const form = $("#criteria-form");
    const touched = new Set();
    let saving = false;
    const check = () => {
      const {token, ...input} = Object.fromEntries(new FormData(form));
      const {errors, values} = ManageData.validate({metric, ...input}, current);
      if (canSave && !token) errors.token = "관리자 토큰을 입력하세요.";
      for (const name of ["target", "normal_limit", "warning_limit", "changed_by", "reason", "token"]) {
        const slot = form.querySelector("#error-" + name);
        if (!slot) continue;
        const text = touched.has(name) ? errors[name] ?? "" : "";
        slot.textContent = text;
        form.elements[name].setAttribute("aria-invalid", String(Boolean(text)));
      }
      const invalid = ["target", "normal_limit", "warning_limit"].some(name => errors[name]);
      const range = invalid ? null : ManageData.ranges({metric, target: Number(input.target), normal_limit: Number(input.normal_limit), warning_limit: Number(input.warning_limit)});
      const preview = form.querySelector("#edit-preview");
      preview.dataset.state = !range ? "error" : errors.form ? "unchanged" : "ready";
      preview.textContent = !range ? "입력값을 확인하세요."
        : errors.form ?? `정상 ${range.normal} ${unit} / 주의 ${range.warning} ${unit} / 위험 ${range.danger} ${unit}`;
      const ready = canSave && Boolean(values) && Boolean(token) && !saving;
      form.querySelector(".save").disabled = !ready;
      return ready ? {token, values} : null;
    };
    form.oninput = event => {
      touched.add(event.target.name);
      // 목표나 정상 한계를 바꿔도 주의 한계와의 순서가 어긋날 수 있다.
      if (["target", "normal_limit"].includes(event.target.name)) touched.add("warning_limit");
      check();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const input = check();
      if (!input) return;
      const status = form.querySelector("#save-status");
      saving = true;
      check();
      status.dataset.state = "saving";
      status.textContent = "저장하는 중입니다.";
      try {
        const response = await fetch("/api/wafer-criteria", {
          method: "POST", signal: AbortSignal.timeout(12000),
          headers: {"Content-Type": "application/json", "X-Admin-Token": input.token},
          body: JSON.stringify({equipment_id: equipmentId, ...input.values})
        });
        const result = await response.json();
        if (response.ok) {
          form.innerHTML = `<p class="detail-note" data-state="success" role="status">버전 ${Number(result.version)}로 저장했습니다. 저장한 뒤 검사하는 웨이퍼부터 적용합니다.</p>`;
          load();
          return;
        }
        status.textContent = saveErrors[result.error] ?? "저장하지 못했습니다. 저장 함수가 DB에 설치됐는지 확인하세요.";
      } catch {
        // 응답을 못 받으면 저장됐을 수도 있으므로 다시 누르기 전에 확인하게 한다.
        status.textContent = "응답을 받지 못했습니다. 창을 닫고 현재 버전을 확인한 뒤 다시 시도하세요.";
      }
      status.dataset.state = "error";
      saving = false;
      check();
    };
    check();
  }

  function open(container) {
    if (view !== container) {
      view = container;
      view.addEventListener("click", event => {
        if (custom !== api) return;
        const button = event.target.closest("button");
        if (!button) return;
        if (button.dataset.machine) { selected = button.dataset.machine; render(); }
        else if (button.dataset.edit) edit(button.dataset.edit);
        else if ("retry" in button.dataset) load();
      });
    }
    load();
  }

  const api = {title: "설비 관리", open};
  return api;
})();
