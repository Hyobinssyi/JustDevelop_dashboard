// 별도 실행. 메모리 DB에서 이온주입 전환 전후의 LOT를 함께 돌린다.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync, readdirSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");
const {parseQuery, readOverview, readProcessData} = require("../lib/process-data");
const migration = name => readFileSync(`supabase/migrations/${name}`, "utf8");
const IMPLANT = "20261229103000_ion_implant.sql";
const HALF = 1800000;

// LOT 번호를 25로 나눈 나머지가 3이면 이온주입 불량이다. 두 불량(주입량·에너지)을 모두 지나도록 구간을 잡는다.
const first = Math.ceil((Date.UTC(2026, 5, 1) / HALF - 3) / 25) * 25 + 3;
const at = lots => new Date((first + lots) * HALF).toISOString();
const FROM = -4, CUT = -1, PAUSE = 6, RESUME = 25, END = 32;

test("전환 뒤 LOT는 산화와 1층 포토 사이에 이온주입을 한 번 하고, 불량이면 포토에 들어가지 않는다", async t => {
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
  const files = readdirSync("supabase/migrations").filter(name => name >= "20261223" && name < IMPLANT && !name.includes("wafer_admin")).sort();
  for (const name of files) await db.exec(migration(name));
  await db.exec(`TRUNCATE bandoche.assessments, bandoche.alarms, bandoche.measurements, bandoche.run_wafers, bandoche.process_runs CASCADE;
    UPDATE bandoche.metal_flow_config SET first_lot_at = '${at(FROM)}';`);
  for (const clock of ["wafer_clock", "oxidation_sample_clock", "lot_flow_clock"]) await db.exec(`UPDATE bandoche.${clock} SET next_at = '${at(FROM)}'`);
  const run = async lots => {
    for (const name of ["wafer_samples", "oxidation_samples", "lot_flow"]) await db.query(`SELECT bandoche.tick_${name}($1)`, [at(lots)]);
  };
  // 이전 LOT가 진행 중일 때 전환하고, 다시 실행해도 전환 시각은 그대로다.
  await run(CUT - .5);
  await db.exec(migration(IMPLANT));
  await db.query("UPDATE bandoche.implant_flow_config SET first_lot_at = $1", [at(CUT)]);
  await db.exec(migration(IMPLANT));
  assert.equal((await db.query("SELECT first_lot_at FROM bandoche.implant_flow_config")).rows[0].first_lot_at.toISOString(), at(CUT));
  await run(PAUSE);
  // 불량이 없는 가운데 구간은 건너뛴다.
  for (const clock of ["wafer_clock", "oxidation_sample_clock", "lot_flow_clock"]) await db.exec(`UPDATE bandoche.${clock} SET next_at = '${at(RESUME)}'`);
  await run(END);

  await db.exec("SET ROLE bandoche_app");
  const read = query => readProcessData(db, parseQuery(query));
  assert.deepEqual(await read({view:"lot_routes"}), []);
  await db.exec("RESET ROLE");
  await db.exec(migration("20261230084607_lot_route_read_access.sql"));
  await db.exec(migration("20261230084607_lot_route_read_access.sql"));
  await db.exec("SET ROLE bandoche_app");
  assert.deepEqual(await read({view:"lot_routes"}), [
    {process:"metal", first_lot_at:new Date(at(FROM)), total_layers:3},
    {process:"implant", first_lot_at:new Date(at(CUT))}
  ]);
  await assert.rejects(db.query("SELECT singleton FROM bandoche.metal_flow_config"), {code:"42501"});
  await assert.rejects(db.query("UPDATE bandoche.implant_flow_config SET first_lot_at = now()"), {code:"42501"});
  await db.exec("SET ROLE anon");
  await assert.rejects(db.query("SELECT first_lot_at FROM bandoche.metal_flow_config"), {code:"42501"});
  await db.exec("SET ROLE bandoche_app");
  const lots = new Map();
  for (const row of [...await read({view: "lots", limit: "500"})].sort((a, b) => a.started_at - b.started_at)) {
    if (!lots.has(row.lot_id)) lots.set(row.lot_id, []);
    lots.get(row.lot_id).push(row);
  }
  let old = 0, fresh = 0;
  const stops = [];
  for (const [id, rows] of lots) {
    const get = process => rows.filter(row => row.process === process);
    const [wafer] = get("wafer"), [oxidation] = get("oxidation"), implants = get("implant"), photos = get("photo");
    if (wafer.started_at < new Date(at(CUT))) {
      assert.equal(implants.length, 0, id);
      old += photos.length ? 1 : 0;
      continue;
    }
    // 이온주입을 거치지 않고 포토에 들어간 LOT가 없어야 한다.
    if (photos.length) assert.equal(implants.length, 1, id);
    if (!implants.length) continue;
    const [implant] = implants;
    fresh++;
    assert.equal(oxidation.status, "passed", id);
    assert.ok(implant.started_at > oxidation.last_at, id);
    assert.equal(implant.layer_no, null);
    assert.equal(implant.wafers, oxidation.wafers);
    if (implant.status === "stopped") {
      stops.push(implant);
      assert.equal(photos.length, 0, id);
    } else if (photos.length) {
      assert.equal(photos[0].layer_no, 1);
      assert.ok(photos[0].started_at > implant.last_at, id);
    }
    for (const item of implant.inspections ?? []) {
      const gap = Math.abs(item.value - 100);
      assert.equal(item.level, gap <= 5 ? "normal" : gap <= 10 ? "warning" : "danger");
    }
  }
  assert.ok(old >= 1 && fresh >= 4, `이전 ${old}, 전환 후 ${fresh}`);
  assert.deepEqual(stops.map(row => row.reasons.map(reason => reason.metric).join()).sort(), ["implant_depth_nm", "sheet_resistance_ohm_sq"]);
  assert.ok([...lots.values()].some(rows => rows.some(row => row.process === "implant") &&
    rows.some(row => row.process === "metal" && row.layer_no === 3 && row.status === "passed")), "이온주입 뒤 3층까지 통과");

  // 불량 항목과 짝이 되는 장비 조건만 벗어난다.
  for (const stop of stops) {
    const signals = (await read({view: "history", process: "implant", lot_id: stop.lot_id})).filter(row => row.stage === "implant");
    assert.equal(signals.length, 9);
    const last = signals[0], energy = stop.reasons[0].metric === "implant_depth_nm";
    assert.equal(last.implant_energy_kev < 27, energy);
    assert.equal(last.implant_dose_e15_cm2 < .9, !energy);
  }
  const [overview] = await readOverview(db, at(END));
  assert.ok(overview.lots.some(row => row.process === "implant" && row.status === "stopped"));
  assert.ok(overview.alarms.some(alarm => alarm.process === "implant" && alarm.level === "danger"));
  await assert.rejects(db.query("SELECT bandoche.tick_lot_flow()"), {code: "42501"});
  await db.exec("RESET ROLE");

  // 시계를 되돌려 다시 돌려도 결과가 같다.
  const snapshot = async () => JSON.stringify((await db.query(`SELECT r.lot_id, r.layer_no, to_jsonb(m) - 'recovered' AS m, a.level
    FROM bandoche.measurements m JOIN bandoche.process_runs r USING (run_id) LEFT JOIN bandoche.assessments a USING (measurement_id)
    ORDER BY m.measurement_id, a.threshold_id`)).rows);
  const before = await snapshot();
  await db.query("UPDATE bandoche.lot_flow_clock SET next_at = $1", [at(END - 4)]);
  await db.query("SELECT bandoche.tick_lot_flow($1)", [at(END)]);
  assert.equal(await snapshot(), before);
  console.log("전환 전", old, "전환 후", fresh, "이온주입 중지", stops.map(row => row.lot_id).join(", "));
});
