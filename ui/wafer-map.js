"use strict";

// 종합 현황과 웨이퍼 분석이 같은 맵을 공유한다. 화면을 갱신할 때도 검사 ID로 선택을 유지한다.
const waferAnalysis = (() => {
  const positions = [
    {name: "중앙", color: "#b298ff", x: 0, y: 0, tx: 0, ty: 27},
    {name: "상단", color: "#56ded0", averageColor: "#c0aaff", x: 0, y: -82, tx: 0, ty: -120},
    {name: "하단", color: "#6aa9ff", x: 0, y: 82, tx: 0, ty: 116},
    {name: "좌측", color: "#ffa98e", x: -83, y: 0, tx: -158, ty: 0},
    {name: "우측", color: "#ed90cf", x: 83, y: 0, tx: 158, ty: 0}
  ];
  const options = [
    {key: "thickness_um", label: "평균 기판 두께"},
    {key: "ttv_um", label: "두께 편차 (TTV)"},
    ...positions.map(({name}, i) => ({key: String(i), label: name + " 두께"}))
  ];
  const fixed = value => Number.isFinite(value) ? value.toFixed(2) : "—";
  const when = row => row.at instanceof Date ? row.at : new Date(row.measured_at);
  const pointValue = (row, position) => {
    const value = row?.points_um?.[position];
    return Number.isFinite(value) && value > 0 ? value : null;
  };
  let metric = "thickness_um";
  let detailWafer = null;
  let overviewWafer = null;
  let selectedId;
  let selectById;
  let olderRows;

  function selectedIndex(rows, id) {
    const index = id == null ? -1 : rows.findIndex(row => row.wafer_id === id);
    return index < 0 ? rows.length - 1 : index;
  }

  // 셀 무늬는 장식이고, 노드와 숫자만 실제 측정점이다.
  function disc(prefix) {
    const ticks = Array.from({length: 120}, (_, i) =>
      `<path transform="rotate(${3 * i})" d="M0 -149v${i % 5 ? 3 : 7}" stroke="${i % 5 ? "#635480" : "#c4aaff"}"/>`
    ).join("");
    const marks = positions.map(({color, x, y, tx, ty}, i) =>
      `<g class="wm-point" data-pos="${i}" role="button" tabindex="0">
        <title></title>
        <path d="M${x} ${y}L${tx} ${ty}" stroke="#eae8ff" stroke-width="1.4"/>
        <circle cx="${x}" cy="${y}" r="13" fill="${color}" opacity=".5"/>
        <circle cx="${x}" cy="${y}" r="6" stroke="white" stroke-width="2.2" fill="${color}"/>
        <rect class="wm-label" x="${tx - 36}" y="${ty - 13}" width="72" height="26" rx="7" stroke="${color}"/>
        <text x="${tx}" y="${ty + 5}" text-anchor="middle" fill="#f6f5ff"></text>
      </g>`
    ).join("");
    return `<svg viewBox="0 0 412 330" role="group" aria-label="위치별 두께 추이 선택">
      <defs>
        <linearGradient id="${prefix}-silicon" x2="1" y2=".8">
          <stop stop-color="#282653"/><stop offset=".2" stop-color="#645bd4"/><stop offset=".32" stop-color="#65b5e5"/>
          <stop offset=".45" stop-color="#5146a8"/><stop offset=".62" stop-color="#7b49ce"/>
          <stop offset=".8" stop-color="#d082cb"/><stop offset=".96" stop-color="#4f359f"/>
        </linearGradient>
        <linearGradient id="${prefix}-reflection" x1="1" y1="0" x2="0" y2="1">
          <stop stop-color="#ffd9fe" stop-opacity=".9"/><stop offset=".33" stop-color="#342c8e" stop-opacity=".3"/>
          <stop offset=".46" stop-color="#0e0c3c" stop-opacity=".6"/><stop offset=".58" stop-color="#9c7afc" stop-opacity=".15"/>
          <stop offset=".83" stop-color="#6e4df6" stop-opacity=".7"/><stop offset="1" stop-color="#b5defd"/>
        </linearGradient>
        <pattern id="${prefix}-litho" width="12" height="12" patternUnits="userSpaceOnUse">
          <path d="M0 12V0H12" stroke="#1b1341" stroke-width="1.1" fill="none"/>
          <path d="M2 2h8v8H2z" stroke="#efe7ff" opacity=".16" stroke-width=".6" fill="none"/>
        </pattern>
        <pattern id="${prefix}-cells" width="84" height="84" patternUnits="userSpaceOnUse">
          <path d="M0 12h12v12H0zm24 12h12v12H24zm12-24h12v12H36zm24 36h12v12H60zm-36 24h12v12H24zm48 12h12v12H72z" fill="#f0e7ff" opacity=".15"/>
          <path d="M0 60h12v12H0zm12-60h12v12H12zm36 12h12v12H48zm0 36h12v12H48zM12 36h12v12H12zm36 36h12v12H48zm24-48h12v12H72z" fill="#130334" opacity=".24"/>
        </pattern>
      </defs>
      <g transform="translate(206 165)">
        <g opacity=".75">${ticks}</g>
        <circle r="138" stroke="#8072ae" stroke-opacity=".35" fill="none"/>
        <circle r="130" fill="#090923" stroke="#c6b2ff"/>
        ${["silicon", "reflection", "cells", "litho"].map(layer => `<circle r="128" fill="url(#${prefix}-${layer})"/>`).join("")}
        <path d="M-8 130Q0 111 8 130" stroke="#cabffa" fill="#191724"/>
        <path d="M0 -120V120M-120 0H120" stroke="#f5f0ff" stroke-dasharray="3 4" opacity=".45"/>
        ${marks}
      </g>
    </svg>`;
  }

  function createMap(container, isOverview) {
    container.innerHTML = `<section class="analysis-side wm-side" aria-label="웨이퍼 맵">
      <div class="wm-head"><h2>${icon("wafer", 20)}${isOverview ? "웨이퍼 맵" : "5점 두께 맵"}</h2>
        <button type="button" class="wm-latest" aria-label="최신 웨이퍼로 이동">최신</button>
        <span class="wm-device"></span>
      </div>
      <div class="wm-disc">${disc(isOverview ? "overview-wafer" : "detail-wafer")}</div>
      <div class="wm-measures" ${isOverview ? "" : "hidden"}>
        <div>5점 평균<strong><span class="wm-avg"></span> <small>µm</small></strong></div>
        <div>두께 편차 (TTV)<strong><span class="wm-ttv"></span> <small>µm</small></strong></div>
      </div>
      <div class="wm-foot">
        <button type="button" class="wm-prev" aria-label="이전 웨이퍼">${icon("next", 17)}</button>
        <span class="wm-caption">${isOverview ? "" : "<small>웨이퍼</small>"}<span class="wm-id" aria-live="polite"></span></span>
        <time ${isOverview ? "" : "hidden"}></time>
        <button type="button" class="wm-next" aria-label="다음 웨이퍼">${icon("next", 17)}</button>
      </div>
      ${isOverview ? "" : ProcessUI.steps(["절단", "연마", "세정", "검사"])}
    </section>`;
    return container.querySelector(".wm-side");
  }

  function showMap(container, rows, selected, navigate, selectPoint, isOverview) {
    const pane = container.querySelector(".wm-side") || createMap(container, isOverview);
    const el = selector => pane.querySelector(selector);
    const row = rows[selected];
    el(".wm-device").textContent = isOverview ? (row.equipment_id || "—") + "  /  µm" : "기판 두께 · µm";
    el(".wm-avg").textContent = fixed(row.thickness_um);
    el(".wm-ttv").textContent = fixed(row.ttv_um);
    el(".wm-id").textContent = row.wafer_id;
    el(".wm-id").title = row.wafer_id + " · " + ProcessUI.stamp(row.measured_at);
    el("time").dateTime = row.measured_at;
    el("time").textContent = ProcessUI.clock(row.measured_at);
    el("time").title = ProcessUI.stamp(row.measured_at);
    el(".wm-prev").disabled = selected === 0;
    el(".wm-next").disabled = selected === rows.length - 1;
    el(".wm-latest").hidden = selected === rows.length - 1 && (isOverview || !detailWafer);
    el(".wm-latest").onclick = () => navigate(rows.length - 1, true);
    el(".wm-prev").onclick = () => navigate(selected - 1);
    el(".wm-next").onclick = () => navigate(selected + 1);

    pane.querySelectorAll(".wm-point").forEach((node, index) => {
      const value = fixed(pointValue(row, index));
      const label = positions[index].name + " " + (value === "—" ? "측정 대기" : value + " µm") + " · 추이 보기";
      node.querySelector("text").textContent = value;
      node.querySelector("title").textContent = label;
      node.setAttribute("aria-label", label);
      if (!isOverview) node.setAttribute("aria-pressed", String(metric === String(index)));
      node.onclick = () => selectPoint(String(index));
      node.onkeydown = event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        selectPoint(String(index));
      };
    });
  }

  function overview(container, rows) {
    if (!rows.length) {
      container.replaceChildren();
      return;
    }
    const selected = selectedIndex(rows, overviewWafer);
    const move = index => {
      overviewWafer = index === rows.length - 1 ? null : rows[index].wafer_id;
      overview(container, rows);
    };
    const open = key => {
      waferPage.useInspector(rows[selected].equipment_id);
      detailWafer = rows[selected].wafer_id;
      metric = key;
      location.hash = "#wafer";
    };
    showMap(container, rows, selected, move, open, true);
  }

  // 결측 구간을 가로지르지 않는다. 측정값이 하나뿐이면 점으로 표시한다.
  function sparkline(rows, index) {
    const values = rows.map(row => pointValue(row, index));
    const valid = values.filter(Number.isFinite);
    if (!valid.length) return "";
    const min = Math.min(...valid), max = Math.max(...valid);
    const first = +when(rows[0]), span = +when(rows.at(-1)) - first;
    const segments = [];
    let current;
    values.forEach((v, i) => {
      if (v === null) { current = null; return; }
      if (!current) {
        current = [];
        segments.push(current);
      }
      const x = span ? 260 * (+when(rows[i]) - first) / span : 130;
      const y = max === min ? 24 : 42 - (v - min) / (max - min) * 36;
      current.push({x: x.toFixed(1), y: y.toFixed(1)});
    });
    const id = "wm-tint-" + index;
    return `<defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="currentColor" stop-opacity=".32"/><stop offset="1" stop-color="currentColor" stop-opacity=".01"/>
    </linearGradient></defs>` + segments.map(points => {
      const {x, y} = points[0];
      if (points.length === 1) return `<circle cx="${x}" cy="${y}" r="2.5" fill="currentColor"/>`;
      const line = "M" + points.map(p => p.x + " " + p.y).join("L");
      return `<path d="${line}V50H${x}Z" fill="url(#${id})"/>
        <path d="${line}" fill="none" stroke="currentColor" stroke-width="1.7" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>`;
    }).join("");
  }

  function createAnalysis(root) {
    root.innerHTML = `<div class="analysis-grid">
        <div class="wm-trend"></div><div class="wm-map"></div>
      </div>
      <div class="wm-stats"></div>`;
    const view = $("#process-view");
    if (view.querySelector(".wm-positions")) return;
    view.insertAdjacentHTML("afterbegin", `
      <section class="wm-positions" aria-label="위치별 두께">
        <div class="wm-head">
          <h2>위치별 두께</h2><small>직전 검사 대비 · µm</small>
          <button type="button" class="wm-reset">${icon("refresh", 14)}전체 평균 보기</button>
        </div>
        <div class="wm-cards">${positions.map(({color, name}, i) =>
          `<button class="wm-mini" type="button" style="--tint:${color}" data-pos="${i}">
            <span class="wm-title"><i></i>${name}${icon("next", 14)}</span>
            <span class="wm-numbers">
              <strong><span class="wm-value"></span> <small>µm</small></strong>
              <span class="wm-delta"></span>
            </span>
            <svg class="wm-spark" viewBox="0 0 260 50" preserveAspectRatio="none" aria-hidden="true"></svg>
          </button>`
        ).join("")}</div>
      </section>`);
  }

  function updateCards(root, history, selected, choose) {
    const rows = history.slice(Math.max(0, selected - 34), selected + 1);
    root.querySelector(".wm-reset").onclick = () => choose("thickness_um");
    root.querySelectorAll(".wm-mini").forEach((card, i) => {
      const v = pointValue(rows.at(-1), i), prev = pointValue(rows.at(-2), i);
      const diff = v === null || prev === null ? null : Number((v - prev).toFixed(2));
      const delta = card.querySelector(".wm-delta");
      delta.textContent = (diff > 0 ? "↗ +" : diff < 0 ? "↘ " : "") + fixed(diff);
      delta.className = "wm-delta" + (diff < 0 ? " wm-down" : diff > 0 ? " wm-up" : "");
      card.querySelector(".wm-value").textContent = fixed(v);
      card.querySelector(".wm-spark").innerHTML = sparkline(rows, i);
      card.title = positions[i].name + " 두께 · 최근 " + rows.length + "장";
      card.setAttribute("aria-pressed", String(metric === String(i)));
      card.onclick = () => choose(String(i));
    });
  }

  function inspectionVerdict(row) {
    const {level, levels, criteria} = row;
    const versions = Object.values(criteria).map(c => c?.version);
    const labels = {thickness_um: "기판 두께", ttv_um: "두께 편차"};
    const issues = Object.keys(labels).filter(key => levels[key] === 1 || levels[key] === 2)
      .map(key => `${labels[key]} ${fixed(row[key])} µm · ${names[levels[key]]}`);
    const missing = positions.filter((_, i) => pointValue(row, i) === null).map(p => p.name);
    const note = level === 0 ? "평균 두께와 5점 편차가 모두 정상 범위입니다."
      : missing.length ? `${missing.join(" · ")} 측정값이 없어 평균과 편차를 계산할 수 없습니다.`
      : issues.join(" / ") || "검사 판정이 아직 완료되지 않았습니다.";
    const rule = versions.every(v => v != null)
      ? `두께 v${criteria.thickness_um.version} · 편차 v${criteria.ttv_um.version}`
      : "5점 측정 기준";
    return {level, title: `기판 검사 ${names[level]}`, note, rule, link: "검사 상세",
      onClick: () => showDetail(row.wafer_id, waferPage.detail(row))};
  }

  function showStats(container, history, selected) {
    const row = history[selected], limit = row.criteria.ttv_um;
    const previous = history.slice(Math.max(0, selected - 19), selected + 1);
    // 불량률 카드는 검사 선택과 무관하게 최근 1시간의 서버 집계를 보여 준다.
    const {rate, inspected, defects} = waferPage.quality;
    const rates = history.slice(-19).map(item => {
      const end = +when(item), start = end - WaferData.PERIOD;
      if (start < +when(history[0])) return null;
      return WaferData.defectRate(history.filter(w => +when(w) > start && +when(w) <= end)).rate;
    });
    const one = value => Number.isFinite(value) ? value.toFixed(1) : "—";
    ProcessUI.stats(container, [
      {label: "두께 편차 (TTV)", value: fixed(row.ttv_um), unit: "µm", icon: "gauge", color: "#b69aff",
        hint: limit ? `정상 범위 ${limit.normal} µm 이하` : "판정 기준 없음", values: previous.map(w => w.ttv_um)},
      {label: "연마 압력", value: one(row.polish_pressure_kpa), unit: "kPa", icon: "layers", color: "#5ae2c6",
        hint: row.polisher_id ? "참고 · 검사 직전 평균" : "연마 이력 없음", values: previous.map(w => w.polish_pressure_kpa)},
      {label: "최근 1시간 불량률", value: one(rate), unit: "%", icon: "chip", color: "#77baff",
        hint: `검사 ${inspected}장 중 ${defects}장`, values: [...rates, rate]}
    ], inspectionVerdict(row));
  }

  function render(root, rows) {
    if (!rows.length) {
      root.replaceChildren();
      return;
    }
    if (!root.querySelector(".wm-trend")) createAnalysis(root);
    const chart = root.querySelector(".wm-trend");
    const history = waferPage.trend;
    const times = history.map(when);
    const controls = $("#process-controls");
    const current = history[selectedIndex(history, detailWafer)];
    const picker = ProcessUI.select(controls, {label: "웨이퍼 선택", icon: "grid", value: current.wafer_id,
      options: history.slice().reverse().map(w => ({value: w.wafer_id, label: w.wafer_id})),
      onChange: id => selectById(id)});
    function navigate(index, latest = false) {
      if (!history[index]) return;
      detailWafer = latest ? null : history[index].wafer_id;
      paint();
      renderTable();
    }
    selectById = id => navigate(history.findIndex(row => row.wafer_id === id));
    function change(key) {
      metric = key;
      paint();
    }
    function choose(key) {
      change(key === metric ? "thickness_um" : key);
      if (chart.getBoundingClientRect().bottom <= 90) chart.scrollIntoView({block: "start"});
    }
    function paint() {
      const selected = selectedIndex(history, detailWafer);
      const item = history[selected];
      selectedId = item.wafer_id;
      if (selectedId !== detailWafer) detailWafer = null;
      picker.value = selectedId;
      picker.title = "웨이퍼 선택 · " + selectedId;
      picker.parentElement.querySelector("span").textContent = "웨이퍼 " + waferPage.item.short(item);
      // 최신 20장보다 앞선 기록을 골랐을 때 해당 웨이퍼를 포함하는 20장으로 이동한다.
      const start = Math.max(0, selected - WaferData.WINDOW + 1);
      olderRows = selected < history.length - WaferData.WINDOW
        ? history.slice(start, start + WaferData.WINDOW).map(row => ({...row, at: when(row)})) : null;
      const position = positions[metric];
      const title = options.find(choice => choice.key === metric).label;
      // 판정은 저장된 5점 평균과 편차에만 적용한다. 각 측정점은 참고값으로만 표시한다.
      const level = position ? undefined : item.levels[metric];
      const rule = item.criteria[metric];
      const target = metric === "thickness_um" ? rule?.target : undefined;
      const normal = rule && [Math.max(0, rule.target - rule.normal), rule.target + rule.normal];
      const values = history.map(row => position ? pointValue(row, metric) : row[metric] ?? null);
      window.FabTrend.render(chart, {
        scope: "wafer", title, unit: "µm", digits: 2, values, times, target, level,
        color: position?.color, averageColor: position?.averageColor, metric, options, onMetric: change,
        sampleUnit: "장", normal, ranges: [10, 20, 60], selected, onSelect: navigate
      });
      showMap(root.querySelector(".wm-map"), history, selected, navigate, choose, false);
      updateCards($("#process-view"), history, selected, choose);
      showStats(root.querySelector(".wm-stats"), history, selected);
    }
    paint();
  }

  return {render, overview, select: id => selectById?.(id), get selectedId() { return selectedId; },
    tableRows: rows => olderRows ?? rows};
})();
