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
  assert.equal(await p.locator(".process-tabs a").count(), 4);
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
