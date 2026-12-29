// 별도 실행. 메모리 DB에서 배포용 SQL로 여섯 공정을 함께 돌린다.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");
const {parseQuery, readOverview, readProcessData} = require("../lib/process-data");
const migration = name => readFileSync(`supabase/migrations/${name}.sql`, "utf8");
const ORDER = ["wafer", "oxidation", "photo", "etch", "deposition", "cmp"];
const START = Date.UTC(2026, 5, 1);
const at = minutes => new Date(START + minutes * 60000).toISOString();

test("정상 LOT은 같은 ID로 여섯 공정을 통과하고 불량 LOT은 지정된 공정에서 멈춘다", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE bandoche_app;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text, command text, username text DEFAULT current_user);
    CREATE TABLE cron.job_run_details(jobid int, end_time timestamptz);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS int LANGUAGE sql AS $$
      INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3)
      ON CONFLICT (jobname) DO UPDATE SET command = excluded.command RETURNING jobid $$;`);
  for (const name of ["20261223090000_process_data", "20261223090600_wafer_samples", "20261223090700_wafer_quality",
    "20261223100000_oxidation", "20261223110000_oxidation_lot_flow", "20261223110500_wafer_lot_scenario"]) await db.exec(migration(name));
  // 새 SQL을 실행하기 전에도 기존 공정 조회는 동작한다.
  const read = query => readProcessData(db, parseQuery(query));
  assert.ok(Array.isArray(await read({view: "history", process: "oxidation"})));
  assert.deepEqual(await read({view: "lots", process: "photo"}), []);
  await db.exec(migration("20261223120000_photo_to_cmp"));
  await db.exec(migration("20261223120000_photo_to_cmp"));
  assert.deepEqual((await read({})).map(row => row.process), ORDER);

  // 설치 직후 만들어진 최근 데이터를 비우고 고정된 24시간(마지막 LOT이 끝난 23:59:30까지)을 재현한다.
  await db.exec(`TRUNCATE bandoche.assessments, bandoche.alarms, bandoche.measurements, bandoche.run_wafers, bandoche.process_runs CASCADE;
    UPDATE bandoche.wafer_clock SET next_at = '${at(0)}';
    UPDATE bandoche.oxidation_sample_clock SET next_at = '${at(0)}';
    UPDATE bandoche.lot_flow_clock SET next_at = '${at(0)}';`);
  const spent = {};
  const tick = async (name, minutes) => { const t0 = Date.now(); try { return await db.query(`SELECT bandoche.tick_${name}($1)`, [at(minutes)]); } finally { spent[name] = (spent[name] ?? 0) + Date.now() - t0; } };
  // 산화가 아직 만들지 않은 구간은 앞서 나가지 않는다.
  await tick("lot_flow", 60);
  assert.equal((await db.query("SELECT next_at FROM bandoche.lot_flow_clock")).rows[0].next_at.toISOString(), at(0));
  // 두 번째 LOT를 만드는 중(45분)에 한국 시간 번호로 바꾼다.
  await tick("wafer_samples", 45); await tick("oxidation_samples", 45); await tick("lot_flow", 45);
  await db.exec(migration("20261223130000_korean_lot_id"));
  await db.exec(migration("20261223130000_korean_lot_id"));
  for (let m = 300; m <= 1440; m += 285) {
    const end = Math.min(m, 1439.5);
    await tick("wafer_samples", end); await tick("oxidation_samples", end); await tick("lot_flow", end);
  }

  const lots = new Map();
  for (const row of await read({view: "lots", limit: "500"})) {
    if (!lots.has(row.lot_id)) lots.set(row.lot_id, []);
    lots.get(row.lot_id).push(row);
  }
  // 진행 중이던 LOT는 이전 번호로 끝나고, 모든 LOT의 웨이퍼는 10장이다.
  const made = [...lots.values()].map(rows => rows.find(row => row.process === "wafer")).sort((a, b) => a.started_at - b.started_at);
  assert.deepEqual(made.slice(0, 3).map(row => row.lot_id), ["WF6-202606010000", "WF6-202606010030", "WF6-202606011000"]);
  assert.equal(made.length, 48);
  assert.ok(made.every(row => row.wafers === 10));
  const stops = {};
  let passed = 0;
  for (const [lot, rows] of lots) {
    rows.sort((a, b) => ORDER.indexOf(a.process) - ORDER.indexOf(b.process));
    // 공정은 빠짐없이 순서대로 이어지고 마지막 공정만 통과가 아닐 수 있다.
    assert.deepEqual(rows.map(row => row.process), ORDER.slice(0, rows.length), lot);
    assert.ok(rows.slice(0, -1).every(row => row.status === "passed"), lot);
    for (let i = 1; i < rows.length; i++) assert.ok(rows[i].started_at > rows[i - 1].last_at, lot);
    const last = rows.at(-1);
    if (last.status === "stopped") {
      stops[last.process] = (stops[last.process] ?? 0) + 1;
      assert.ok(last.stopped_at && last.reasons[0].version === 1, lot);
    }
    if (rows.length === 6 && last.status === "passed") passed++;
  }
  assert.deepEqual(Object.keys(stops).sort(), [...ORDER].sort());
  assert.ok(passed >= 5, `전 공정 통과 ${passed}`);

  // 검사값의 정상·주의·위험은 저장된 기준과 일치한다.
  const inspected = [...lots.values()].flat().filter(row => row.inspection);
  for (const {inspection: i, status} of inspected) {
    const gap = Math.abs(i.value - i.target);
    assert.equal(i.level, gap <= i.normal_limit ? "normal" : gap <= i.warning_limit ? "warning" : "danger");
    assert.equal(status, i.level === "danger" ? "stopped" : "passed");
  }

  // 산화에 실린 웨이퍼 번호가 CMP까지 그대로 이어진다.
  const done = [...lots].find(([, rows]) => rows.length === 6)[0];
  const wafers = (await db.query(`SELECT e.process, string_agg(w.wafer_id, ',' ORDER BY w.wafer_id) AS ids
    FROM bandoche.run_wafers w JOIN bandoche.process_runs r USING (run_id) JOIN bandoche.equipment e USING (equipment_id)
    WHERE w.lot_id = $1 AND e.process <> 'wafer' GROUP BY e.process`, [done])).rows;
  assert.equal(wafers.length, 5);
  assert.equal(new Set(wafers.map(row => row.ids)).size, 1);

  // 시계를 되돌려 다시 돌려도 결과가 같다. 지우고 다시 만들어도 같다.
  const snapshot = async () => JSON.stringify((await db.query(`SELECT r.lot_id, m.equipment_id, m.measured_at, m.stage,
    m.cd_nm, m.etch_depth_nm, m.film_thickness_nm, m.remaining_thickness_nm, m.rf_power_w, a.level
    FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id) LEFT JOIN bandoche.assessments a USING (measurement_id)
    WHERE m.equipment_id IN ('PHO-01','ETC-01','DEP-01','CMP-01') ORDER BY m.measured_at, m.equipment_id`)).rows);
  const before = await snapshot();
  const replay = async (from, steps) => {
    await db.exec(`UPDATE bandoche.lot_flow_clock SET next_at = '${at(from)}'`);
    for (const m of steps) await tick("lot_flow", m);
  };
  await replay(900, [1199, 1439.5]);
  assert.equal(await snapshot(), before);
  const flow = "(SELECT run_id FROM bandoche.process_runs WHERE equipment_id IN ('PHO-01','ETC-01','DEP-01','CMP-01'))";
  await db.exec(`DELETE FROM bandoche.measurements WHERE run_id IN ${flow}; DELETE FROM bandoche.run_wafers WHERE run_id IN ${flow};
    DELETE FROM bandoche.process_runs WHERE run_id IN ${flow}; DELETE FROM bandoche.alarms WHERE equipment_id IN ('PHO-01','ETC-01','DEP-01','CMP-01');`);
  await replay(0, [299, 598, 897, 1196, 1439.5]);
  assert.equal(await snapshot(), before);

  // 다음 정상 검사에서 알람이 해제되고, 조회 계정은 쓰지 못한다.
  await db.exec("SET ROLE bandoche_app");
  const alarms = await read({view: "alarms", process: "photo"});
  assert.ok(alarms.some(alarm => alarm.cleared_at && alarm.level === "danger"));
  const [overview] = await readOverview(db, at(1440));
  assert.equal(overview.from_at.toISOString(), at(0));
  assert.equal(overview.as_of.toISOString(), at(1440));
  const expected = [...lots.values()].flat()
    .filter(row => row.status === "passed" || row.status === "stopped");
  const keyed = new Map(expected.map(row => [`${row.lot_id}:${row.process}`, row]));
  assert.equal(overview.lots.length, keyed.size);
  for (const row of overview.lots) {
    const detail = keyed.get(`${row.lot_id}:${row.process}`);
    assert.equal(row.status, detail.status);
    assert.deepEqual(row.inspection, detail.inspection);
    assert.ok(Date.parse(row.decided_at) > START && Date.parse(row.decided_at) <= Date.parse(at(1440)));
  }
  const [early] = await readOverview(db, at(20));
  assert.deepEqual(early.lots, []);
  assert.ok(overview.alarms.some(alarm => alarm.level === "danger" && alarm.cleared_at));
  const history = await read({view: "history", process: "photo", limit: "500"});
  assert.ok(history.some(row => row.exposure_mj_cm2 > 33) && history.some(row => row.cd_nm > 80));
  await assert.rejects(tick("lot_flow", 1441), {code: "42501"});
  await db.exec("RESET ROLE");
  const layeredMigration = migration("20261229090252_metal_layer_flow");
  await db.exec(layeredMigration);
  await db.query("UPDATE bandoche.metal_flow_config SET first_lot_at = $1", [at(1440)]);
  await db.exec(layeredMigration);
  assert.equal(await snapshot(), before, "기존 검사와 판정 보존");

  for (const end of [1725, 2010, 2295, 2580, 2865, 2879.5]) {
    await tick("wafer_samples", end); await tick("oxidation_samples", end); await tick("lot_flow", end);
  }
  const metal = await read({view:"lots", process:"metal", equipment_id:"MET-01", limit:"500"});
  const finished = metal.find(row => row.layer_no === 3 && row.status === "passed");
  const blocked = metal.find(row => row.layer_no === 2 && row.reasons?.some(reason => reason.metric === "open_count"));
  assert.ok(finished, "3층 금속 배선 검사까지 통과");
  assert.ok(blocked, "2층 끊김 재현");
  const steps = ["photo", "etch", "deposition", "metal_fill", "cmp", "metal"];
  const records = await read({view:"lots", lot_id:finished.lot_id});
  for (const layer of [1, 2, 3]) {
    const rows = records.filter(row => row.layer_no === layer).sort((a,b) => a.started_at - b.started_at);
    assert.deepEqual(rows.map(row => row.process), steps);
    assert.ok(rows.every(row => row.total_layers === 3 && row.status === "passed"));
  }
  const stopped = await read({view:"lots", lot_id:blocked.lot_id});
  assert.ok(stopped.every(row => row.layer_no !== 3 && (!row.layer_no || row.started_at <= blocked.started_at)));
  const evidence = await read({view:"history", lot_id:blocked.lot_id, limit:"500"});
  assert.ok(evidence.every(row => row.lot_id === blocked.lot_id));
  assert.deepEqual([...new Set(evidence.filter(row => row.process === "photo").map(row => row.layer_no))].sort(), [1, 2]);
  assert.ok(evidence.some(row => row.layer_no === 2 && row.copper_current_a < 10));
  const [layeredOverview] = await readOverview(db, at(2880));
  const decisions = layeredOverview.lots.map(row => `${row.lot_id}:${row.process}`);
  assert.equal(decisions.length, new Set(decisions).size);
  assert.ok(layeredOverview.lots.some(row => row.lot_id === finished.lot_id && row.process === "metal" && row.layer_no === 3));
  assert.ok(!layeredOverview.lots.some(row => row.lot_id === blocked.lot_id && row.process === "photo"));

  const [runCount] = (await db.query("SELECT count(*)::int AS total FROM bandoche.process_runs")).rows;
  await db.query("UPDATE bandoche.lot_flow_clock SET next_at = $1", [at(2820)]);
  await tick("lot_flow", 2879.5);
  assert.deepEqual((await db.query("SELECT count(*)::int AS total FROM bandoche.process_runs")).rows, [runCount]);
  await db.exec(`SELECT bandoche.prune_wafer_samples('${at(1440 * 92)}')`);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM bandoche.process_runs WHERE lot_id IS NOT NULL")).rows[0].n, 0);
  console.log("전 공정 통과", passed, "중지", JSON.stringify(stops), "LOT", lots.size, "소요(ms)", JSON.stringify(spent));
});
