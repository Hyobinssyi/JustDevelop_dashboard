"use strict";

// 검사 등급이나 LOT 진행 상태를 바꾸지 않는 추세 점검이다.
const TrendSignals = (() => {
  function evaluate(values, inspection, label) {
    if (values.length < 5) return null;
    const {metric, target, normal_limit, unit} = inspection;
    const name = metric === "barrier_thickness_nm" ? "배리어 막 두께"
      : label || (metric === "film_thickness_nm" ? "막 두께" : "측정값");
    const reasons = [];
    let direction = null;
    if (values.length === 6) {
      if (values.every((v, i) => !i || v > values[i - 1])) direction = "up";
      if (values.every((v, i) => !i || v < values[i - 1])) direction = "down";
      if (direction) reasons.push(`${name} 6회 연속 ${direction === "up" ? "상승" : "하락"}`);
    }

    const average = values.slice(-5).reduce((sum, value) => sum + value, 0) / 5;
    const deviation = average - target;
    const limit = normal_limit / 2;
    // 부동소수점 오차 때문에 경계값 자체를 '초과'로 표시하지 않는다.
    const tolerance = 5 * Number.EPSILON * Math.max(Math.abs(average), Math.abs(target), limit);
    if (Math.abs(deviation) > limit + tolerance) {
      const fmt = n => n.toLocaleString("ko-KR", {minimumFractionDigits:1, maximumFractionDigits:3}) +
        (unit ? " " + unit : "");
      reasons.push(`최근 5회 평균 ${fmt(average)} · 목표보다 ${fmt(Math.abs(deviation))} ${deviation > 0 ? "높음" : "낮음"}`);
    }
    return reasons.length ? {direction, average, deviation, limit, reason:reasons.join(" · ")} : null;
  }

  // 입력은 최신순이어도 시간순으로 계산하고 결과는 입력 순서로 돌려준다.
  function detect(rows, label) {
    const output = rows.map(() => null);
    const series = new Map();
    const ordered = rows.map(({inspection}, index) => ({index, at:Date.parse(inspection?.measured_at)}))
      .filter(row => Number.isFinite(row.at)).sort((a, b) => a.at - b.at);
    for (const {index} of ordered) {
      const {process, equipment_id, inspection} = rows[index];
      const {metric, value, version, target, normal_limit, warning_limit, unit, limit_unit, level} = inspection;
      if (!process || !equipment_id || !metric || !["normal", "warning"].includes(level) ||
          !Number.isFinite(value) || !Number.isFinite(target) ||
          !Number.isFinite(normal_limit) || normal_limit <= 0 ||
          (unit && limit_unit && unit !== limit_unit)) continue;
      const key = JSON.stringify([process, equipment_id, metric]);
      const rule = JSON.stringify([version, target, normal_limit, warning_limit, unit, limit_unit]);
      // 기준이 바뀌면 이전 구간과 섞지 않는다. 이전 기준으로 복귀해도 새 구간을 연다.
      if (series.get(key)?.rule !== rule) series.set(key, {rule, values:[]});
      const {values} = series.get(key);
      values.push(value);
      if (values.length > 6) values.shift();
      output[index] = evaluate(values, inspection, label);
    }
    return output;
  }

  return {detect};
})();

if (typeof module !== "undefined") module.exports = TrendSignals;
