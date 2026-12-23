"use strict";

// 설비·기준값 관리(#9)의 규칙과 설명. 화면과 서버, 테스트가 같은 규칙을 쓰도록 분리했다.
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ManageData = factory();
})(typeof self === "undefined" ? this : self, function () {
  const metrics = {
    thickness_um: {label: "기판 두께", unit: "µm", target: true, note: "5점 두께의 평균과 목표의 차이로 판정합니다."},
    ttv_um: {label: "두께 편차 (TTV)", unit: "µm", target: false, note: "5점 두께의 최대와 최소 차이로 판정합니다."}
  };

  // DB에는 설비의 이름만 있으므로 공정 설명은 설비 번호로 연결한다.
  const equipment = {
    "SAW-01": {
      name: "절단기", stage: "절단", role: "다이아몬드 와이어로 잉곳을 얇게 자릅니다.",
      signals: ["와이어 속도 (m/s)", "잉곳 이송 속도 (mm/min)"],
      cause: "와이어 속도와 이송 속도가 맞지 않으면 잘린 면의 두께가 고르지 않을 수 있습니다."
    },
    "POL-01": {
      name: "연마기", stage: "연마", role: "표면을 평평하고 매끈하게 가공합니다.",
      signals: ["연마 압력 (kPa)"],
      cause: "위치마다 깎이는 양이 다르면 한 장 안의 두께 편차가 커질 수 있습니다."
    },
    "INS-01": {
      name: "두께 검사기", stage: "검사", role: "웨이퍼마다 중앙·상·하·좌·우 다섯 지점의 두께를 잽니다.",
      signals: ["5점 두께 (µm)", "평균 두께 (µm)", "두께 편차 (µm)"],
      cause: "검사값은 불량을 찾는 근거이며, 이 값만으로 특정 설비의 고장을 확정하지 않습니다."
    }
  };

  const references = [
    {label: "단결정 실리콘 절단 실험", url: "https://www.sciencedirect.com/science/article/abs/pii/S1369800116302499"},
    {label: "양면 연마 압력·제거량 연구", url: "https://doi.org/10.4028/www.scientific.net/KEM.516.384"}
  ];

  // DB를 쓸 수 없을 때 보여 주는 문서 기준. DB 값과 섞지 않는다.
  const sample = {
    equipment: Object.entries(equipment).map(([equipment_id, {name}]) => ({equipment_id, name})),
    thresholds: [
      {equipment_id: "INS-01", metric: "thickness_um", unit: "µm", target: 775, normal_limit: 5, warning_limit: 10, version: 1, effective_from: "1970-01-01T00:00:00.000Z"},
      {equipment_id: "INS-01", metric: "ttv_um", unit: "µm", target: null, normal_limit: 4, warning_limit: 6, version: 1, effective_from: "1970-01-01T00:00:00.000Z"}
    ]
  };

  // 적용 시작 시각이 지난 것 중 가장 늦은 버전이 현재 기준이다. 아직 시작하지 않은 버전은 예정으로 둔다.
  function select(thresholds, equipmentId, metric, now = Date.now()) {
    const versions = thresholds.filter(t => t.equipment_id === equipmentId && t.metric === metric)
      .sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from) || b.version - a.version);
    const started = versions.filter(t => Date.parse(t.effective_from) <= now);
    return {current: started[0] ?? null, upcoming: versions.filter(t => Date.parse(t.effective_from) > now), past: started.slice(1)};
  }

  const tidy = n => Number(n.toFixed(6));

  // 경계값은 낮은 등급에 포함한다.
  function ranges({metric, target, normal_limit: normal, warning_limit: warning}) {
    if (!metrics[metric]?.target) {
      return {normal: `${normal} 이하`, warning: `${normal} 초과 ${warning} 이하`, danger: `${warning} 초과`};
    }
    const [low, high, min, max] = [target - normal, target + normal, target - warning, target + warning].map(tidy);
    return {normal: `${low} – ${high}`, warning: `${min} 이상 ${low} 미만 · ${high} 초과 ${max} 이하`, danger: `${min} 미만 · ${max} 초과`};
  }

  function number(text) {
    const value = String(text ?? "").trim();
    return /^\d+(\.\d+)?$/.test(value) && value.length <= 12 ? Number(value) : NaN;
  }

  // 0 ≤ 정상 한계 < 주의 한계, 목표는 양수. 오류가 없으면 values를 저장에 쓴다.
  function validate(input, current) {
    const rule = Object.hasOwn(metrics, input.metric) && metrics[input.metric];
    if (!rule) return {errors: {metric: "알 수 없는 측정 항목입니다."}, values: null};
    const errors = {};
    const values = {
      metric: input.metric, target: rule.target ? number(input.target) : null,
      normal_limit: number(input.normal_limit), warning_limit: number(input.warning_limit),
      changed_by: String(input.changed_by ?? "").trim(), reason: String(input.reason ?? "").trim()
    };
    const {target, normal_limit: normal, warning_limit: warning, changed_by: by, reason} = values;
    if (rule.target && !(target > 0)) errors.target = "0보다 큰 숫자를 입력하세요.";
    if (Number.isNaN(normal)) errors.normal_limit = "0 이상의 숫자를 입력하세요.";
    if (Number.isNaN(warning)) errors.warning_limit = "숫자를 입력하세요.";
    else if (warning <= normal) errors.warning_limit = "정상 한계보다 커야 합니다.";
    else if (rule.target && target > 0 && warning >= target) errors.warning_limit = "목표보다 작아야 합니다.";
    if (!by) errors.changed_by = "변경자를 입력하세요.";
    else if (by.length > 50) errors.changed_by = "50자 이내로 입력하세요.";
    if (!reason) errors.reason = "변경 사유를 입력하세요.";
    else if (reason.length > 200) errors.reason = "200자 이내로 입력하세요.";
    if (!Object.keys(errors).length && current && current.target === target &&
        current.normal_limit === normal && current.warning_limit === warning) {
      errors.form = "현재 기준과 같습니다.";
    }
    return {errors, values: Object.keys(errors).length ? null : values};
  }

  return {metrics, equipment, references, sample, select, ranges, validate};
});
