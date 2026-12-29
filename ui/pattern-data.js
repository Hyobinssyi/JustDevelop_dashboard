"use strict";

// 이온주입·포토·식각·증착은 LOT별 대표 검사 한 번과 그 작업의 장비 신호를 함께 본다.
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
  const specs = {
    implant: {...implantViews[0], views: implantViews},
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
      tab:"05", name: "증착", measurement: "막 두께", title: "증착막 두께", signal: "챔버 온도", unit: "°C",
      metric: "film_thickness_nm", key: "chamber_temp_c", stage: "deposit", color: "#ffb675", icon: "layers",
      steps: ["투입", "표면 준비", "막 형성", "두께 검사"], diagram: "증착막과 목표 두께",
      before: ["wafer", "oxidation", "implant", "photo", "etch"], next: "cmp"
    }
  };
  implantViews.forEach(view => { view.views = implantViews; });
  const levels = ["normal", "warning", "danger", "pending"];
  const names = {wafer: "웨이퍼 제조", oxidation: "산화", implant: "이온주입", photo: "포토", etch: "식각"};
  const finite = Number.isFinite;
  const number = (value, digits = 1) => finite(value) ? value.toFixed(digits) : "—";
  const signed = value => (value > 0 ? "+" : "") + number(value);

  const jobKey = row => row.layer_no ? `${row.lot_id}:${row.layer_no}` : row.lot_id;
  const layerName = row => row.layer_no ? `${row.layer_no}층 / 전체 ${row.total_layers}층` : "";
  function rowsFor(key, lots, history, spec = specs[key]) {
    const signals = new Map();
    for (const item of history) {
      if (item.process !== key || !item.lot_id) continue;
      if (!signals.has(item.lot_id)) signals.set(item.lot_id, []);
      signals.get(item.lot_id).push(item);
    }

    const jobs = lots.filter(row => row.process === key);
    const downstream = new Set(lots.filter(row => row.process === spec.next).flatMap(row =>
      row.layer_no === 1 ? [jobKey(row), row.lot_id] : [jobKey(row)])); // 층이 없는 앞 공정은 1층으로 이어진다
    const rows = jobs.map(job => {
      const primary = spec.views ? job.inspections?.find(item => item.metric === spec.metric) : job.inspection;
      const metric = primary?.metric;
      const inspection = metric === spec.metric || (key === "deposition" && metric === "barrier_thickness_nm")
        ? primary : null;
      const level = levels.indexOf(inspection?.level);
      // LOT 번호만 같고 설비나 작업 시작 시각이 다른 신호를 섞지 않는다.
      const samples = (signals.get(job.lot_id) || []).filter(item =>
        item.equipment_id === job.equipment_id && Date.parse(item.started_at) === Date.parse(job.started_at)
      ).sort((a, b) => Date.parse(a.measured_at) - Date.parse(b.measured_at));
      const measurement = samples.find(item => item.stage === "measure" &&
        Date.parse(item.measured_at) === Date.parse(inspection?.measured_at));
      const run = (measurement ?? samples.at(-1))?.run_id;
      const values = samples.filter(item => item.run_id === run && item.stage === spec.stage)
        .map(item => finite(item[spec.key]) ? item[spec.key] : null);
      const target = inspection?.target;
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
    const entered = new Set(jobs.map(row => row.lot_id));
    // 이온주입은 나중에 추가한 공정이다. 첫 이온주입 LOT보다 먼저 시작한 LOT는 원래 대상이 아니므로 미투입으로 세지 않는다.
    const begun = new Map();
    for (const job of lots) begun.set(job.lot_id, Math.min(begun.get(job.lot_id) ?? Infinity, Date.parse(job.started_at)));
    const since = key === "implant" ? Math.min(...jobs.map(job => begun.get(job.lot_id))) : -Infinity;
    for (const job of lots) {
      if (job.status !== "stopped" || !spec.before.includes(job.process) || entered.has(job.lot_id) ||
        begun.get(job.lot_id) < since) continue;
      rows.push({lot_id: job.lot_id, status: "missed", level: 3, values: [],
        at: job.stopped_at || job.last_at || job.started_at, previous: names[job.process]});
    }
    return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }

  function verdict(spec, row) {
    const {measurement, name} = spec;
    if (row.status === "missed") return {
      title: name + " 미투입", note: row.previous + " 공정에서 중지된 LOT입니다.", rule: "앞 공정 중지"
    };
    if (row.level === 3) return {
      title: "판정 대기", note: name + " 대표 검사 결과를 기다리고 있습니다.", rule: "검사 전 또는 기준 미등록"
    };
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
