"use strict";

// LOT와 배선 층별로 검사 결과와 연결된 장비 신호를 함께 본다.
const PatternData = (() => {
  const trends = typeof module !== "undefined" ? require("./trend-signals") : TrendSignals;
  // 이온주입은 검사 항목이 둘이다. 항목마다 관련된 장비 조건을 짝지어 본다.
  const implant = {
    name: "이온주입", stage: "implant", color: "#ffad42", icon: "chip", digits: 2,
    steps: ["이온 쏘기", "박힘", "열처리", "검사"], diagram: "이온이 박힌 깊이",
    before: ["wafer", "oxidation"], next: "photo"
  };
  const implantViews = [
    {...implant, measurement: "면저항", title: "면저항", valueUnit: "Ω/sq", metric: "sheet_resistance_ohm_sq",
      signal: "주입량", unit: "×10¹⁵/cm²", key: "implant_dose_e15_cm2", sides: ["낮음", "높음"],
      causes: ["주입량이 많았는지", "주입량이 적었는지"]},
    {...implant, measurement: "주입 깊이", title: "주입 깊이", valueUnit: "nm", metric: "implant_depth_nm",
      signal: "주입 에너지", unit: "keV", key: "implant_energy_kev", sides: ["얕음", "깊음"],
      causes: ["주입 에너지가 낮았는지", "주입 에너지가 높았는지"]}
  ];
  const metal = {
    name: "금속 배선", signal: "구리 채움 전류", key: "copper_current_a", stage: "fill", unit: "A",
    icon: "layers", color: "#ff9e83", diagram: "구리 배선과 절연막",
    steps: ["배리어 막", "구리 채움", "CMP", "배선 검사"],
    before: ["wafer", "oxidation", "implant", "photo", "etch", "deposition", "metal_fill", "cmp"]
  };
  const metalViews = [
    {...metal, metric: "wiring_resistance_ohm", measurement: "배선 저항", title: "배선 저항", valueUnit: "Ω"},
    {...metal, metric: "open_count", measurement: "끊김", title: "끊김 (Open)", valueUnit: "건", count: true},
    {...metal, metric: "short_count", measurement: "붙음", title: "붙음 (Short)", valueUnit: "건", count: true}
  ];
  const specs = {
    implant: implantViews[0],
    photo: {
      name: "포토", measurement: "선폭", title: "선폭 (CD)", signal: "노광량", unit: "mJ/cm²",
      metric: "cd_nm", key: "exposure_mj_cm2", stage: "expose", color: "#c09bff", icon: "sun",
      steps: ["도포", "노광", "현상", "검사"], diagram: "현상 후 감광막 선폭",
      before: ["wafer", "oxidation", "implant"], next: "etch"
    },
    etch: {
      name: "식각", measurement: "식각 깊이", title: "식각 깊이", signal: "RF 전력", unit: "W",
      metric: "etch_depth_nm", key: "rf_power_w", stage: "etch", color: "#77baff", icon: "wave",
      steps: ["투입", "진공", "플라즈마", "식각", "종료"], diagram: "식각 깊이와 목표선",
      before: ["wafer", "oxidation", "implant", "photo"], next: "deposition"
    },
    deposition: {
      name: "증착", measurement: "막 두께", title: "증착막 두께", signal: "챔버 온도", unit: "°C",
      metric: "film_thickness_nm", key: "chamber_temp_c", stage: "deposit", color: "#ffb675", icon: "layers",
      steps: ["투입", "표면 준비", "막 형성", "두께 검사"], diagram: "증착막과 목표 두께",
      before: ["wafer", "oxidation", "implant", "photo", "etch"], next: "cmp"
    },
    metal: metalViews[0]
  };
  for (const views of [implantViews, metalViews]) views.forEach(view => { view.views = views; });
  const levels = ["normal", "warning", "danger", "pending"];
  const names = {wafer: "웨이퍼 제조", oxidation: "산화", implant: "이온주입", photo: "포토", etch: "식각",
    deposition: "증착", metal_fill: "구리 채우기", cmp: "CMP"};
  const finite = Number.isFinite;
  const number = (value, digits = 1) => finite(value) ? value.toFixed(digits) : "—";
  const signed = (value, digits) => (value > 0 ? "+" : "") + number(value, digits);

  const jobKey = row => row.layer_no ? `${row.lot_id}:${row.layer_no}` : row.lot_id;
  const layerName = row => row.layer_no ? `${row.layer_no}층 / 전체 ${row.total_layers}층` : "";

  // 구리 채움과 배선 검사는 서로 다른 작업이다. 검사기 대신 같은 층의 채움 작업으로 전류를 찾는다.
  function copperValues(job, fill, history) {
    if (!job.layer_no) return [];
    const samples = history.filter(item => item.layer_no === job.layer_no && item.stage === metal.stage &&
      item.equipment_id === (fill?.equipment_id ?? "CU-01") &&
      (fill?.run_id == null || item.run_id === fill.run_id) &&
      (!fill?.started_at || Date.parse(item.started_at) === Date.parse(fill.started_at)));
    // 목록 끝에서 채움 작업이 잘렸다면 같은 층에 작업이 하나인 경우만 사용한다.
    if (new Set(samples.map(item => item.run_id)).size > 1) return [];
    return samples.sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at))
      .map(item => finite(item[metal.key]) ? item[metal.key] : null);
  }

  function valuesFor(job, samples, spec, inspection) {
    const same = samples.filter(item => item.equipment_id === job.equipment_id &&
      Date.parse(item.started_at) === Date.parse(job.started_at)
    ).sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at));
    const measurement = same.find(item => item.stage === "measure" &&
      Date.parse(item.measured_at) === Date.parse(inspection?.measured_at));
    const run = (measurement ?? same.at(-1))?.run_id;
    return same.filter(item => item.run_id === run && item.stage === spec.stage)
      .map(item => finite(item[spec.key]) ? item[spec.key] : null);
  }

  function rowsFor(key, lots, history, spec = specs[key]) {
    const signals = new Map();
    for (const item of history) {
      if (item.process !== key || !item.lot_id) continue;
      if (!signals.has(item.lot_id)) signals.set(item.lot_id, []);
      signals.get(item.lot_id).push(item);
    }

    const jobs = lots.filter(row => row.process === key);
    const fills = key === "metal" && new Map(lots.filter(row => row.process === "metal_fill").map(row => [jobKey(row), row]));
    const downstream = new Set(lots.filter(row => row.process === spec.next).flatMap(row =>
      row.layer_no === 1 ? [jobKey(row), row.lot_id] : [jobKey(row)])); // 층이 없는 앞 공정은 1층으로 이어진다
    const rows = jobs.map(job => {
      const primary = spec.views ? job.inspections?.find(item => item.metric === spec.metric) ?? job.inspection : job.inspection;
      const metric = primary?.metric;
      const inspection = metric === spec.metric || (key === "deposition" && metric === "barrier_thickness_nm")
        ? primary : null;
      const level = levels.indexOf(inspection?.level);
      const samples = signals.get(job.lot_id) ?? [];
      const values = fills ? copperValues(job, fills.get(jobKey(job)), samples) : valuesFor(job, samples, spec, inspection);
      // 끊김·붙음은 DB에 목표가 없는 건수 기준이다. 화면에만 허용값 0을 사용한다.
      const target = spec.count && inspection ? 0 : inspection?.target;
      const value = inspection?.value;
      return {
        ...job, inspection, values, target, value, level: level < 0 ? 3 : level,
        delta: finite(value) && finite(target) ? value - target : null,
        next: downstream.has(jobKey(job)), at: inspection?.measured_at || job.last_at || job.started_at
      };
    });

    // 독립 시연과 추세 필드가 없는 응답에도 서버와 같은 규칙을 사용한다.
    if (key === "deposition") {
      const local = rows.some(row => row.trend_signal === undefined) ? trends.detect(rows, spec.measurement) : null;
      rows.forEach((row, i) => { row.trend = row.inspection && (local ? local[i] : row.trend_signal); });
    }

    // 앞 공정에서 중지된 LOT는 검사 대기와 별도로 제공하며, 통계·추이에서는 제외한다.
    const layered = key === "metal";
    const entered = new Set(jobs.map(row => layered ? jobKey(row) : row.lot_id));
    // 이온주입은 나중에 추가한 공정이다. 첫 이온주입 LOT보다 먼저 시작한 LOT는 원래 대상이 아니므로 미투입으로 세지 않는다.
    const begun = new Map();
    for (const job of lots) begun.set(job.lot_id, Math.min(begun.get(job.lot_id) ?? Infinity, Date.parse(job.started_at)));
    const since = key === "implant" ? Math.min(...jobs.map(job => begun.get(job.lot_id)))
      : layered ? Math.min(...lots.filter(job => job.layer_no).map(job => begun.get(job.lot_id))) : -Infinity;
    for (const job of lots) {
      if (job.status !== "stopped" || !spec.before.includes(job.process) || entered.has(layered ? jobKey(job) : job.lot_id) ||
        begun.get(job.lot_id) < since) continue;
      if (layered && !job.layer_no && !["wafer","oxidation","implant"].includes(job.process)) continue;
      rows.push({lot_id: job.lot_id, status: "missed", level: 3, values: [],
        ...(layered && {layer_no: job.layer_no, total_layers: job.total_layers}),
        at: job.stopped_at || job.last_at || job.started_at, previous: names[job.process]});
    }
    return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  function metalVerdict(spec, row) {
    const {measurement, count} = spec;
    const {version, warning_limit} = row.inspection;
    const stopped = row.status === "stopped";
    const rule = `${measurement} 기준 v${version} · ` + (count ? "0건 허용 · 1건부터 위험"
      : `${row.target} ± ${warning_limit} Ω 이탈 시 위험`);
    const grade = ["정상", "주의", "위험"][row.level];
    const title = `${measurement} ${grade}${stopped ? " · LOT 중지" : ""}`;
    const risks = (row.reasons?.length ? row.reasons : row.inspections ?? [row.inspection])
      .filter(item => item.level === "danger").map(item => {
        const view = metalViews.find(v => v.metric === item.metric);
        return view ? `${view.measurement} ${number(item.value, view.count ? 0 : 1)}${view.valueUnit}` : "";
      }).filter(Boolean);
    let note = count ? `${measurement}이 감지되지 않았습니다.` : "배선 저항이 정상 범위에 있습니다.";
    if (row.level === 1) note = "배선 저항이 주의 범위에 있습니다. 공정 조건을 확인하세요.";
    if (stopped) note = `${layerName(row)} · ${risks.join(", ") || "검사 결과"} 위험으로 중지했습니다.`;
    return {title, note, rule};
  }

  function verdict(spec, row) {
    const {measurement, name} = spec;
    if (row.status === "missed") return {
      title: name + " 미투입", note: row.previous + " 공정에서 중지된 LOT입니다.", rule: "앞 공정 중지"
    };
    if (row.level === 3) return {
      title: "판정 대기", note: name + " 대표 검사 결과를 기다리고 있습니다.", rule: "검사 전 또는 기준 미등록"
    };
    if (spec.views === metalViews) return metalVerdict(spec, row);
    const {version, warning_limit: warning} = row.inspection;
    const stopped = row.status === "stopped";
    const unit = spec.valueUnit ?? "nm";
    const direction = (spec.sides ?? ["부족", "과다"])[row.delta < 0 ? 0 : 1];
    const title = row.level === 0 ? measurement + " 정상"
      : measurement + " " + direction + (stopped ? " · LOT 중지" : " · 주의");
    let note = "정상 범위 안에서 검사를 통과했습니다.";
    if (row.level === 1) note = "주의 범위에서 검사를 통과했습니다. 공정 조건을 확인하세요.";
    if (stopped) {
      if (spec.metric === "cd_nm") {
        note = row.next ? "식각 기록이 있습니다. LOT 이력을 확인하세요." : "식각 투입 전 감광막 제거와 재작업을 검토하세요.";
      } else if (spec.metric === "film_thickness_nm") {
        note = `목표보다 ${number(Math.abs(row.delta))} nm ${row.delta < 0 ? "얇습니다" : "두껍습니다"}. ${row.next ? "CMP 투입 기록 확인 필요" : "CMP 미투입"}.`;
      } else {
        note = `목표보다 ${number(Math.abs(row.delta))} nm ${row.delta < 0 ? "얕습니다" : "깊습니다"}. 증착 ${row.next ? "기록 확인 필요" : "미투입"}.`;
      }
    }
    const rule = `${measurement} 기준 v${version} · ${row.target} ± ${warning} ${unit} 이탈 시 위험`;
    if (spec.views && stopped) {
      if (row.level < 2) {
        const other = row.reasons?.find(item => item.metric !== spec.metric);
        const label = spec.views.find(view => view.metric === other?.metric)?.measurement ?? "다른 항목";
        return {title: `${measurement} ${row.level ? "주의" : "정상"} · LOT 중지`, rule,
          note: `${label}${other ? ` ${number(other.value)} ${other.unit}` : ""} 위험으로 중지했습니다. 추이 항목을 바꿔 확인하세요.`};
      }
      note = `${spec.causes[row.delta < 0 ? 0 : 1]} 확인하세요. 포토 ${row.next ? "투입 기록 확인 필요" : "미투입"}.`;
    }
    return {title, note, rule};
  }

  return {specs, rowsFor, levels, number, signed, verdict, jobKey, layerName};
})();

if (typeof module !== "undefined") module.exports = PatternData;
