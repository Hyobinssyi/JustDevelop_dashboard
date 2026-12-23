// 별도 실행. 메모리 DB에서 저장 → 새 버전 → 이후 검사에만 적용되는지 확인한다.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");
const {parseCriteria, saveCriteria} = require("../lib/wafer-criteria");
const {parseQuery, readProcessData} = require("../lib/process-data");
const migration = name => readFileSync(`supabase/migrations/${name}.sql`, "utf8");

test("읽기 계정은 함수로만 기준을 추가하고 새 기준은 이후 검사부터 적용된다", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE bandoche_app;");
  await db.exec(migration("20261223090000_process_data"));
  await db.exec(migration("20261223090700_wafer_quality"));
  await db.exec(migration("20261223103000_wafer_admin"));
  await db.exec(migration("20261223103000_wafer_admin"));
  // 평균 781 µm: 초기 기준(±5/±10)에서는 주의다.
  const inspect = async (id, at) => {
    await db.query("INSERT INTO bandoche.process_runs(equipment_id, lot_id, started_at) VALUES ('INS-01', $1, now())", [id]);
    await db.query("INSERT INTO bandoche.run_wafers(run_id, wafer_id, lot_id) SELECT max(run_id), $1, $1 FROM bandoche.process_runs", [id]);
    await db.query(`INSERT INTO bandoche.measurements(run_id, equipment_id, measured_at, stage, wafer_id, points_um, thickness_um, ttv_um)
      SELECT max(run_id), 'INS-01', ${at}, 'inspect', $1, '{781,781,781,781,781}', 781, 0 FROM bandoche.process_runs`, [id]);
  };
  const level = async id => (await db.query(`SELECT a.level, t.version FROM bandoche.assessments a JOIN bandoche.thresholds t USING (threshold_id)
    JOIN bandoche.measurements m USING (measurement_id) WHERE m.wafer_id = $1 AND t.metric = 'thickness_um'`, [id])).rows[0];
  await inspect("BEFORE", "clock_timestamp() - interval '1 minute'");
  assert.deepEqual(await level("BEFORE"), {level: "warning", version: 1});

  await db.exec("SET ROLE bandoche_app");
  const input = parseCriteria({equipment_id: "INS-01", metric: "thickness_um", target: 775, normal_limit: 3, warning_limit: 5, changed_by: "담당자", reason: "시험"});
  assert.equal(await saveCriteria(db, input), 2);
  assert.equal(await saveCriteria(db, {...input, metric: "ttv_um", target: null}), 2);
  for (const change of [{equipment_id: "SAW-01"}, {metric: "furnace_temp_c"}, {target: null}, {normal_limit: 5}, {normal_limit: null},
    {warning_limit: "NaN"}, {warning_limit: "Infinity"}, {warning_limit: 775}, {changed_by: " "}, {reason: null}]) {
    await assert.rejects(saveCriteria(db, {...input, ...change}), /invalid wafer threshold/, JSON.stringify(change));
  }
  for (const sql of ["UPDATE bandoche.thresholds SET normal_limit = 1", "DELETE FROM bandoche.thresholds",
    "INSERT INTO bandoche.thresholds OVERRIDING SYSTEM VALUE SELECT * FROM bandoche.thresholds"]) await assert.rejects(db.query(sql), {code: "42501"});
  const rows = await readProcessData(db, parseQuery({view: "thresholds", equipment_id: "INS-01"}));
  assert.deepEqual(rows.map(row => [row.metric, row.version]), [["thickness_um", 2], ["thickness_um", 1], ["ttv_um", 2], ["ttv_um", 1]]);
  await db.exec("RESET ROLE; SET ROLE anon");
  await assert.rejects(saveCriteria(db, input), {code: "42501"});
  await db.exec("RESET ROLE");

  await inspect("AFTER", "clock_timestamp()");
  assert.deepEqual(await level("AFTER"), {level: "danger", version: 2});
  assert.deepEqual(await level("BEFORE"), {level: "warning", version: 1});
});
