// 별도 실행. 메모리 DB만 사용하며 실제 접속 주소와 pg_cron이 필요 없다.
const test = require("node:test");
const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {PGlite} = require("@electric-sql/pglite");
const {parseWaferQuery, readWaferData} = require("../lib/wafer-data");
const {parseQuery, readProcessData} = require("../lib/process-data");
const sql = file => readFileSync(`supabase/${file}.sql`, "utf8");

test("웨이퍼 생성 → 기존 검사 소급 판정 → 신규 알람 → 읽기 계정 조회 → 만료", async t => {
  const db = new PGlite();
  t.after(() => db.close());
  // 예약 등록만 대체한다. 데이터 생성·정리·판정은 배포용 SQL을 그대로 사용한다.
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE bandoche_app;
    CREATE ROLE fabscope_dashboard;
    CREATE SCHEMA cron;
    CREATE TABLE cron.job(jobid serial PRIMARY KEY, jobname text UNIQUE, schedule text,
                          command text, username text DEFAULT current_user);
    CREATE TABLE cron.job_run_details(jobid int, end_time timestamptz);
    CREATE FUNCTION cron.schedule(text,text,text) RETURNS int LANGUAGE sql AS $$
      INSERT INTO cron.job(jobname,schedule,command) VALUES ($1,$2,$3)
      ON CONFLICT (jobname) DO UPDATE SET command = excluded.command RETURNING jobid
    $$;
  `);
  await db.exec(sql("migrations/20261223090000_process_data"));
  const samples = sql("migrations/20261223090600_wafer_samples");
  const quality = sql("migrations/20261223090700_wafer_quality");
  await db.exec(samples);
  await db.exec(samples);
  assert.equal((await db.query("SELECT * FROM cron.job WHERE schedule='30 seconds'")).rows.length, 1);
  // 고정된 과거 구간 하나를 만들고 10장 중 한 장은 두 항목을 동시에 벗어나게 한다.
  await db.exec(`
    UPDATE bandoche.wafer_clock SET next_at='2024-01-01 00:00Z';
    SELECT bandoche.tick_wafer_samples('2024-01-01 00:29:30Z');
  `);
  await db.exec(quality);
  await db.exec(quality);
  await db.exec(sql("tests/wafer_quality"));
  await db.exec(sql("tests/wafer_samples"));

  const range = {equipment_id:"INS-01", from:"2024-01-01T00:00Z", to:"2024-01-01T00:30Z"};
  for (const role of ["bandoche_app","fabscope_dashboard"]) {
    await db.exec("SET ROLE " + role);
    const trace = await readWaferData(db, parseWaferQuery({wafer_id:"WF6-202401010000-09"}));
    assert.deepEqual(trace.map(row => row.stage), ["cut","cut","polish","polish","polish","inspect"]);
    const result = await readWaferData(db, parseWaferQuery({view:"quality", ...range}));
    assert.deepEqual(result, [{inspected:10, defective:4, defect_rate_pct:40}]);
    const alarms = await readProcessData(db, parseQuery({view:"alarms", ...range}));
    assert.equal(alarms.length, 3);
    assert.ok(alarms.every(a => a.cleared_at && a.level === "danger"));
    const history = await readProcessData(db, parseQuery({view:"history", ...range}));
    assert.equal(history.length, 10);
    assert.ok(history.every(row => row.assessments.length === 2));
    await assert.rejects(db.query("SELECT bandoche.tick_wafer_samples()"), {code:"42501"});
    await db.exec("RESET ROLE");
  }
  await db.exec("SELECT bandoche.prune_wafer_samples('2024-04-01 00:00Z')");
  const after = await readWaferData(db, parseWaferQuery({view:"quality", ...range}));
  assert.deepEqual(after, [{inspected:0, defective:0, defect_rate_pct:null}]);
});
