const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const manage = require("../ui/manage-data");

const [thickness, ttv] = manage.sample.thresholds;

test("적용 시작 시각이 지난 최신 버전을 현재 기준으로 고르고 이후 버전은 예정으로 둔다", () => {
  const now = Date.parse("2026-12-24T00:00:00Z");
  const v2 = {...ttv, version: 2, effective_from: "2026-12-24T00:00:00Z"};
  const v3 = {...ttv, version: 3, effective_from: "2026-12-25T00:00:00Z"};
  const found = manage.select([ttv, v3, thickness, v2], "INS-01", "ttv_um", now);
  assert.equal(found.current, v2);
  assert.deepEqual(found.upcoming, [v3]);
  assert.deepEqual(found.past, [ttv]);
  assert.equal(manage.select([v3], "INS-01", "ttv_um", now).current, null);
  assert.equal(manage.select([ttv], "SAW-01", "ttv_um", now).current, null);
});

test("판정 범위는 경계값을 낮은 등급에 포함해 표시한다", () => {
  assert.deepEqual(manage.ranges(thickness), {normal: "770 – 780", warning: "765 이상 770 미만 · 780 초과 785 이하", danger: "765 미만 · 785 초과"});
  assert.deepEqual(manage.ranges(ttv), {normal: "4 이하", warning: "4 초과 6 이하", danger: "6 초과"});
  assert.equal(manage.ranges({...thickness, target: 775.1, normal_limit: .2}).normal, "774.9 – 775.3");
});

test("기준 변경은 목표, 한계 순서와 사유를 모두 확인한다", () => {
  const input = {metric: "thickness_um", target: "775", normal_limit: "4", warning_limit: "8", reason: " 편차 감소 "};
  assert.deepEqual(manage.validate(input, thickness), {errors: {},
    values: {metric: "thickness_um", target: 775, normal_limit: 4, warning_limit: 8, reason: "편차 감소"}});
  const failing = (change, base = input) => Object.keys(manage.validate({...base, ...change}, thickness).errors);
  assert.deepEqual(failing({target: "0"}), ["target"]);
  assert.deepEqual(failing({normal_limit: "-1"}), ["normal_limit"]);
  assert.deepEqual(failing({normal_limit: ""}), ["normal_limit"]);
  assert.deepEqual(failing({warning_limit: "4"}), ["warning_limit"]);
  assert.deepEqual(failing({warning_limit: "1e1"}), ["warning_limit"]);
  assert.deepEqual(failing({warning_limit: "775"}), ["warning_limit"]);
  assert.deepEqual(failing({reason: "  "}), ["reason"]);
  assert.deepEqual(failing({reason: "가".repeat(201)}), ["reason"]);
  assert.deepEqual(failing({normal_limit: "5", warning_limit: "10"}), ["form"]);
  assert.deepEqual(failing({metric: "unknown"}), ["metric"]);
  // TTV는 목표값이 없고 정상 한계 0을 허용한다.
  const values = manage.validate({metric: "ttv_um", normal_limit: "0", warning_limit: "3", reason: "시험"}, ttv).values;
  assert.equal(values.target, null);
  assert.equal(values.normal_limit, 0);
});

test("화면의 문서 기준과 초기 기준값 SQL이 같다", () => {
  const sql = readFileSync("supabase/migrations/20261223093000_wafer_thresholds.sql", "utf8");
  for (const t of manage.sample.thresholds) {
    const unit = t.unit;
    assert.ok(sql.includes(`('${t.equipment_id}', '${t.metric}', '${unit}', '${unit}', ${t.target ?? "NULL"}, ${t.normal_limit}, ${t.warning_limit},`), t.metric);
  }
});
