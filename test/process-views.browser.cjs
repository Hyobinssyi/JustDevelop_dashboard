const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright");

async function setup(t) {
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || "chrome"});
  t.after(() => browser.close());
  const p = await browser.newPage({timezoneId:"America/Los_Angeles"});
  const errors = [];
  p.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  p.setDefaultTimeout(6000);
  await p.clock.install({time: new Date("2026-12-28T08:21:00Z")});
  return p;
}

test("과거 검사 선택과 새로고침 후에도 웨이퍼 맵과 표의 선택 및 상세가 일치한다", async t => {
  const p = await setup(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#wafer");
  const selector = p.getByLabel("웨이퍼 선택", {exact:true});
  const latest = await selector.inputValue();
  await selector.selectOption({index: 55});
  const selected = await selector.inputValue();
  assert.notEqual(selected, latest);
  await p.click("#refresh");
  assert.equal(await p.textContent(".wm-id"), selected);
  assert.equal(await p.getAttribute("#records tr[aria-current]", "data-id"), selected);
  await p.click(".wm-stats .process-verdict button");
  assert.equal(await p.textContent("#dialog-title"), selected);
  await p.click("#close");
  await p.click(".wm-latest");
  assert.equal(await p.textContent(".wm-id"), latest);
  await p.click('[data-pref="normal"]');
  assert.equal(await p.getAttribute('[data-pref="normal"]', "aria-pressed"), "false");
  assert.deepEqual(await p.locator(".process-tabs a").allTextContents(),
    ["01웨이퍼 제조", "02산화", "03이온주입", "04포토", "05식각", "06증착", "07금속 배선"]);
  await p.click('.process-tabs [href="#oxidation"]');
  await p.waitForSelector(".ox-map");
  await p.goBack();
  await p.waitForSelector(".wm-map");
  assert.equal(await p.getAttribute(".process-tabs [aria-current]", "href"), "#wafer");
});

const started_at = "2026-12-28T06:45:00Z", measured_at = "2026-12-28T06:49:30Z";
function job(key, id, level, value) {
  const photo = key === "photo";
  const inspection = {level, value, unit:"nm", version:2, measured_at, limit_unit:"nm",
    metric:photo ? "cd_nm" : "etch_depth_nm", target:photo ? 90 : 300, normal_limit:photo ? 4 : 10, warning_limit:photo ? 8 : 20};
  const danger = level === "danger";
  return {process:key, lot_id:id, started_at, last_at:measured_at, equipment_id:photo ? "PHO-01" : "ETC-01",
    status:danger ? "stopped" : "passed", stopped_at:danger ? measured_at : null,
    inspection, reasons:danger ? [inspection] : []};
}

test("포토·식각 LOT 판정, 신호, 필터, CSV, 선택한 LOT 추적과 연결 실패 복구", async t => {
  const p = await setup(t);
  let fail = false;
  const photo = job("photo", "P", "danger", 78), etch = job("etch", "E", "danger", 272);
  const lots = [photo, etch, job("photo", "E", "normal", 92), job("etch", "OK", "normal", 302)];
  const history = [{...photo, run_id:"1", stage:"expose", exposure_mj_cm2:34.5, measured_at:started_at},
    {...etch, run_id:"2", stage:"etch", rf_power_w:440, measured_at:started_at}];
  await p.route("**/*", route => {
    const url = new URL(route.request().url()), query = url.searchParams;
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path: path.join("dist", url.pathname)});
    if (fail) return route.fulfill({status:503, json:{error:"database_unavailable"}});
    let items = lots;
    if (query.get("view") === "history") items = history.filter(row => row.process === query.get("process"));
    if (query.get("lot_id") === "E") items = [
      {process:"wafer", lot_id:"E", started_at, status:"passed", passed:8, wafers:10},
      lots[2], etch
    ];
    return route.fulfill({json:{source:"supabase",items}});
  });
  await p.goto("https://dashboard.test/index.html#photo");
  await p.click('.pattern-log [data-state="danger"]');
  assert.match(await p.innerText(".pattern-section"), /78\.0 nm/);
  assert.match(await p.innerText(".process-metrics"), /34\.5/);
  assert.match(await p.innerText(".process-verdict"), /재작업/);
  assert.match(await p.innerText(".trend-stats"), /15:49:30/);
  await p.click('.process-tabs [href="#etch"]');
  await p.click('.pattern-log [data-state="missed"]');
  assert.match(await p.innerText(".process-verdict"), /포토 공정에서 중지/);
  await p.click('.pattern-log [data-state="warning"]');
  assert.match(await p.innerText(".pattern-empty"), /위 분석은 P 기준/);
  assert.equal(await p.textContent(".pattern-picker strong"), "P");
  assert.ok(await p.isDisabled(".pattern-csv"));
  await p.click('.pattern-log [data-state="danger"]');
  assert.match(await p.innerText(".pattern-section"), /272\.0 nm/);
  assert.match(await p.innerText(".process-metrics"), /440/);
  assert.match(await p.innerText(".process-verdict"), /증착 미투입/);
  const [file] = await Promise.all([p.waitForEvent("download"), p.click(".pattern-csv")]);
  const csv = await readFile(await file.path(), "utf8");
  assert.equal(csv.trim().split("\r\n").length, 2);
  assert.match(csv, /,E,440,272,-28\.0,위험,중지/);
  fail = true;
  await p.click("#refresh");
  await p.waitForSelector(".pattern-notice button");
  assert.equal(await p.textContent(".pattern-picker strong"), "E");
  fail = false;
  await p.click(".pattern-notice button");
  await p.waitForSelector(".simulation[data-state=online]");
  for (const width of [320,390,560,768,1024,1500]) {
    await p.setViewportSize({width, height:860});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
  await p.click(".process-verdict button");
  await p.waitForSelector(".flow-stop");
  assert.equal(await p.getAttribute('.flow-lot[aria-pressed="true"]', "data-lot"), "E");
  assert.match(await p.innerText(".flow-stop"), /식각 공정에서 중지/);
});

test("증착 추세와 검사 판정, CSV, 시연과 실제 LOT의 분리 및 자동 갱신을 확인한다", async t => {
  const p = await setup(t);
  const runs = [535,501,503,506,508,511,513].map((value, i) => {
    const time = ms => new Date(Date.parse(started_at) + i * 600000 + ms).toISOString();
    const danger = i === 0;
    const inspection = {metric:"film_thickness_nm", value, measured_at:time(270000), unit:"nm",
      target:500, normal_limit:15, warning_limit:30, level:danger ? "danger" : "normal", version:1};
    return {process:"deposition", lot_id:"D" + i, started_at:time(0), equipment_id:"DEP-01",
      status:danger ? "stopped" : "passed", stopped_at:danger ? inspection.measured_at : null, inspection};
  });
  const lots = [...runs, job("etch", "E", "danger", 272),
    {...runs[1], lot_id:"N", status:"running", inspection:null}].reverse();
  const history = [{...runs[6], stage:"deposit", chamber_temp_c:399.6, run_id:6, measured_at:runs[6].started_at}];
  let reads = 0;
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    reads++;
    const items = url.searchParams.get("view") === "history" ? history : lots;
    return route.fulfill({json:{source:"supabase", items}});
  });
  await p.goto("https://dashboard.test/index.html#deposition");
  await p.waitForSelector(".trend-signal");
  assert.equal(await p.title(), "증착 · FabScope");
  assert.equal(await p.getAttribute(".process-tabs [aria-current]", "href"), "#deposition");
  assert.equal(await p.textContent(".pattern-picker strong"), "D6");
  assert.match(await p.innerText(".signal-bar.flagged"), /6회 연속 상승.*508\.2 nm.*설비 점검 권장/);
  assert.match(await p.innerText(".process-metrics"), /399\.6/);
  await p.focus(".trend-area");
  await p.keyboard.press("End");
  assert.match(await p.innerText(".trend-signal-reason"), /6회 연속 상승/);
  await p.click(".signal-help");
  assert.match(await p.innerText(".signal-rules"), /±7\.5 nm/);
  await p.click("#close");
  const filter = state => p.click(`.pattern-log [data-state=${state}]`);
  await filter("signal");
  assert.equal(await p.locator(".pattern-log tbody tr").count(), 1);
  assert.match(await p.innerText(".pattern-log tbody"), /정상\s+통과\s+이상 징후/);
  const [file] = await Promise.all([p.waitForEvent("download"), p.click(".pattern-csv")]);
  const csv = await readFile(await file.path(), "utf8");
  assert.equal(csv.trim().split("\r\n").length, 2);
  assert.match(csv, /D6,399\.6,513,13\.0,정상,통과,이상 징후.*6회 연속 상승/);
  await filter("pending");
  assert.match(await p.innerText(".process-verdict"), /판정 대기/);
  await filter("missed");
  assert.match(await p.innerText(".process-verdict"), /식각 공정에서 중지/);
  await filter("danger");
  assert.match(await p.innerText(".process-metrics"), /\+35\.0/);
  assert.match(await p.innerText(".process-verdict"), /막 두께 과다.*LOT 중지[\s\S]*CMP 미투입/);
  assert.match(await p.innerText(".pattern-log tbody"), /위험/);
  await p.click(".signal-bar .deposition-demo");
  assert.equal(await p.textContent(".pattern-picker strong"), "DEMO-16");
  assert.equal(await p.locator(".process-verdict button").count(), 0);
  const count = reads;
  await p.clock.fastForward(30010);
  assert.equal(reads, count);
  for (const width of [320, 768, 1024]) {
    await p.setViewportSize({width, height:860});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
  await p.click(".pattern-notice .deposition-demo");
  await p.waitForSelector(".simulation[data-state=online]");
  assert.equal(await p.textContent(".pattern-picker strong"), "D0");
  const refreshed = p.waitForResponse(r => r.url().includes("view=lots"));
  await p.clock.fastForward(30010);
  await refreshed;
});

test("파일로 연 증착 화면은 서버 요청 없이 시연 데이터를 표시한다", async t => {
  const p = await setup(t);
  const requests = [];
  p.on("request", request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#deposition");
  assert.match(await p.innerText(".pattern-notice"), /시연 전용/);
  assert.match(await p.innerText(".signal-bar"), /6회 연속 상승/);
  assert.equal(await p.locator(".deposition-demo").count(), 0);
  assert.deepEqual(requests, []);
});

test("이온주입은 기록이 없으면 시연을 제공하고 항목 전환, 기록 조회, 자동 갱신을 지원한다", async t => {
  const p = await setup(t);
  const inspect = (metric, value, unit, level) => ({metric, value, unit, limit_unit:unit, level, measured_at,
    target:100, normal_limit:5, warning_limit:10, version:1});
  const bad = inspect("implant_depth_nm", 113, "nm", "danger");
  const run = {process:"implant", lot_id:"I", equipment_id:"IMP-01", started_at, status:"stopped", stopped_at:measured_at,
    inspection:bad, inspections:[bad, inspect("sheet_resistance_ohm_sq", 101, "Ω/sq", "normal")], reasons:[bad]};
  const old = {process:"oxidation", lot_id:"OLD", equipment_id:"FUR-01", started_at:"2026-01-01T00:00:00Z", status:"stopped", stopped_at:"2026-01-01T00:10:00Z"};
  let lots = [old];
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    const items = url.searchParams.get("view") === "history"
      ? lots.filter(row => row.process === "implant").map(row => ({...row, run_id:"9", stage:"implant", measured_at:started_at, implant_dose_e15_cm2:1, implant_energy_kev:33.9})) : lots;
    return route.fulfill({json:{source:"supabase", items}});
  });
  await p.goto("https://dashboard.test/index.html#implant");
  await p.click(".pattern-notice .deposition-demo");
  assert.match(await p.innerText(".pattern-notice"), /시연 전용/);
  assert.equal(await p.title(), "이온주입 · FabScope");
  const metric = p.getByLabel("추이 항목", {exact:true});
  await p.click('.pattern-log [data-state="danger"]');
  assert.equal(await p.textContent(".pattern-picker strong"), "DEMO-04");
  assert.match(await p.innerText(".process-metrics"), /0\.85[\s\S]*\+18\.3/);
  await p.getByLabel("LOT 선택", {exact:true}).selectOption("DEMO-08");
  assert.match(await p.innerText(".process-verdict"), /면저항 정상 · LOT 중지[\s\S]*주입 깊이 87\.6 nm/);
  await metric.selectOption("implant_depth_nm");
  assert.equal(await p.textContent(".pattern-picker strong"), "DEMO-08");
  assert.match(await p.innerText(".process-verdict"), /주입 깊이 얕음/);
  assert.match(await p.innerText(".pattern-section"), /87\.6 nm/);
  for (const width of [320, 390, 560, 768, 1024, 1280, 1500]) {
    await p.setViewportSize({width, height:860});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
  // 시연을 끝내면 고른 항목을 유지한 채 서버 기록으로 돌아간다.
  lots = [run, old];
  await p.click(".pattern-notice .deposition-demo");
  await p.waitForSelector(".simulation[data-state=online]");
  assert.equal(await p.locator(".pattern-log tbody tr").count(), 1);
  assert.equal(await p.textContent(".pattern-picker strong"), "I");
  assert.match(await p.innerText(".process-verdict"), /주입 깊이 깊음[\s\S]*에너지가 높았는지/);
  assert.match(await p.innerText(".process-metrics"), /33\.90/);
  const [file] = await Promise.all([p.waitForEvent("download"), p.click(".pattern-csv")]);
  assert.match(await readFile(await file.path(), "utf8"), /,I,33\.9,113,13\.0,위험,중지/);
  const refreshed = p.waitForResponse(r => r.url().includes("view=lots"));
  await p.clock.fastForward(30010);
  await refreshed;
  assert.equal(await metric.inputValue(), "implant_depth_nm");
});

test("금속 배선은 층별로 항목·목표선·허용 기준을 바꾸고 필터와 CSV, 갱신 상태를 유지한다", async t => {
  const p = await setup(t);
  const {lots, history} = require("../ui/metal").demo(Date.parse(measured_at));
  const last = lots.at(-1);
  const layer = p.getByLabel("LOT 선택", {exact:true});
  const metric = p.getByLabel("추이 항목", {exact:true});
  const pending = {...last, lot_id:"NEW", started_at:measured_at, status:"running", inspection:null, inspections:null};
  let fail = false;
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    if (fail) return route.fulfill({status:503,json:{error:"database_unavailable"}});
    const items = url.searchParams.get("view") === "lots" ? [pending,...lots] : history;
    return route.fulfill({json:{source:"supabase",items}});
  });
  await p.goto("https://dashboard.test/index.html#metal");
  await p.waitForSelector(".trend-band");
  assert.equal(await p.title(), "금속 배선 · FabScope");
  assert.equal(await layer.inputValue(), last.lot_id + ":" + last.layer_no);
  assert.equal(await metric.inputValue(), "wiring_resistance_ohm");
  assert.match(await p.innerText(".trend-stats"), /10\.0[\s\S]*8 – 12/);
  await p.click('[data-range="10"]');
  await p.click(".trend-expand");
  await p.waitForSelector(".trend-large");
  await p.keyboard.press("Escape");
  await p.click('[data-metal-metric="open_count"]');
  await p.click('.pattern-log [data-state="danger"]');
  await p.waitForSelector(".metal-checks ol");
  assert.equal(await metric.inputValue(), "open_count");
  assert.equal(await p.locator(".pattern-log tbody tr").count(), 2);
  assert.match(await p.innerText(".trend-stats"), /허용 기준\s*0건/);
  assert.match(await p.innerText(".process-verdict"), /끊김 위험 · LOT 중지[\s\S]*0건 허용/);
  assert.equal(await p.locator(".trend-band").count(), 0);
  assert.match(await p.textContent(".pattern-section"), /끊김 예시/);
  const [file] = await Promise.all([p.waitForEvent("download"), p.click(".pattern-csv")]);
  const csv = await readFile(await file.path(), "utf8");
  assert.match(file.suggestedFilename(), /금속 배선_끊김/);
  assert.match(csv, /구리 채움 전류 \(A\),끊김 \(건\),허용량 대비 \(건\)/);
  assert.match(csv, /DEMO-M02 · 2층 \/ 전체 3층,[\d.]+,1,1,위험,중지/);
  assert.equal(csv.trim().split("\r\n").length, 3);
  const stopped = await layer.inputValue();
  await metric.selectOption("wiring_resistance_ohm");
  assert.equal(await layer.inputValue(), stopped);
  assert.match(await p.innerText(".process-verdict"), /배선 저항 정상 · LOT 중지[\s\S]*끊김 1건/);
  await layer.selectOption("DEMO-M02:1");
  assert.ok(await p.isHidden(".metal-checks"));
  await metric.selectOption("short_count");
  await p.click('.pattern-log [data-state="danger"]');
  assert.match(await p.textContent(".pattern-section"), /붙음 예시/);
  assert.ok(await p.isHidden(".metal-checks"));
  const selected = await layer.inputValue();
  const refreshed = p.waitForResponse(r => r.url().includes("view=lots"));
  await p.clock.fastForward(30010);
  await refreshed;
  fail = true;
  await p.click("#refresh");
  await p.waitForSelector(".pattern-notice button");
  assert.equal(await layer.inputValue(), selected);
  fail = false;
  await p.click(".pattern-notice button");
  await p.waitForSelector(".simulation[data-state=online]");
  assert.equal(await metric.inputValue(), "short_count");
  assert.equal(await layer.inputValue(), selected);
  await p.click('.pattern-log [data-state="pending"]');
  assert.match(await p.innerText(".process-verdict"), /판정 대기/);
  assert.equal(await layer.inputValue(), "NEW:2");
  for (const width of [320,390,460,768,1024,1366,1500]) {
    await p.setViewportSize({width, height:860});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
});

test("파일로 연 금속 배선 시연에서도 같은 층의 끊김과 점검 후보를 확인한다", async t => {
  const p = await setup(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#metal");
  await p.getByLabel("LOT 선택", {exact:true}).selectOption("DEMO-M02:2");
  assert.match(await p.innerText(".pattern-notice"), /시연 전용/);
  assert.match(await p.innerText(".metal-checks"), /2층 끊김 점검 후보/);
  assert.equal(await p.locator(".process-verdict button").count(), 0);
});
