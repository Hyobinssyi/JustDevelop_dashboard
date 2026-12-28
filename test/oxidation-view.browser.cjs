const {test} = require("node:test");
const assert = require("node:assert/strict");
const {readFile} = require("node:fs/promises");
const path = require("node:path");
const {pathToFileURL} = require("node:url");
const {chromium} = require("playwright");

async function setup(t) {
  const browser = await chromium.launch({channel:process.env.BROWSER_CHANNEL || "chrome"});
  t.after(() => browser.close());
  const p = await browser.newPage({timezoneId:"America/Los_Angeles"});
  const errors = [];
  p.on("pageerror", error => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  p.setDefaultTimeout(6000);
  await p.clock.install({time:new Date("2026-12-28T08:21:00Z")});
  return p;
}

async function checkBatch(p, id) {
  assert.equal(await p.inputValue('select[aria-label="산화 배치 선택"]'), id);
  assert.ok((await p.textContent(".ox-picker strong")).includes(id));
  assert.equal(await p.getAttribute('#records tr[aria-current="true"]', "data-id"), id);
}

test("산화 시연 배치의 세 위치, 중앙 막 두께 추이와 판정이 일치하며 모바일에서도 보인다", async t => {
  const p = await setup(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#oxidation");
  const picker = p.getByLabel("산화 배치 선택", {exact:true});
  const latest = await picker.inputValue();
  await checkBatch(p, latest);
  const tube = (await p.locator(".ox-tube svg text").allTextContents()).join(" ");
  for (const value of ["101.0", "104.0", "103.0"]) assert.ok(tube.includes(value));
  assert.equal(tube.match(/정상/g)?.length, 2);
  assert.equal(tube.match(/주의/g)?.length, 1);
  assert.match(await p.textContent(".ox-trend .trend-quote strong"), /104\.0\s*nm/);
  assert.match(await p.textContent(".ox-trend .trend-stats"), /97\s*–\s*103/);
  assert.match(await p.textContent(".ox-trend .trend-delta"), /\+2\.5/);
  assert.match(await p.textContent(".ox-stats .process-metrics"), /1\.46\s*%/);
  assert.match(await p.textContent(".ox-stats .process-verdict"), /중앙.*주의/);
  await p.click('.ox-trend [data-range="10"]');
  await p.click(".ox-trend .trend-expand");
  assert.ok(await p.isVisible(".ox-trend.trend-large"));
  await p.keyboard.press("Escape");
  await picker.selectOption({index:5});
  const previous = await picker.inputValue();
  assert.notEqual(previous, latest);
  await p.click("#refresh");
  await checkBatch(p, previous);
  await p.click(".ox-stats .process-verdict button");
  assert.ok((await p.textContent("#dialog-title")).includes(previous));
  await p.click("#close");
  for (const width of [320,390,560,768,1024,1500]) {
    await p.setViewportSize({width, height:860});
    assert.ok(await p.isVisible(".ox-tube svg"));
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
});

const equipment = ["FUR-01", "FUR-02"].map(equipment_id => ({equipment_id, name:equipment_id}));
const criteria = equipment.flatMap(({equipment_id}) => ["dry", "wet"].flatMap(method => [
  ["oxide_thickness_nm", "nm", "%", method === "dry" ? 100 : 500, 3, 5],
  ["furnace_temp_c", "°C", "°C", 1000, 5, 10],
  ["nonuniformity_pct", "%", "%", null, 2, 4]
].map(([metric, unit, limit_unit, target, normal_limit, warning_limit]) => ({
  equipment_id, method, metric, unit, limit_unit, target, normal_limit, warning_limit,
  version:1, threshold_id:[equipment_id, method, metric].join("-"), effective_from:"2026-01-01T00:00:00Z"
}))));

function batch(equipment_id, method, batch_id, hour, values) {
  const timestamp = seconds => new Date(Date.UTC(2026, 11, 28, hour, 0, seconds)).toISOString();
  const run = {equipment_id, method, batch_id, run_id:batch_id, process:"oxidation",
    started_at:timestamp(0), ended_at:values ? timestamp(570) : null};
  function reading(stage, metric, value, level, extra = {}) {
    const {unit, version, threshold_id} = criteria.find(c =>
      c.equipment_id === equipment_id && c.method === method && c.metric === metric);
    return {...run, stage, measured_at:timestamp(stage === "hold" ? 180 : 570), [metric]:value,
      assessments:[{metric, level, value, unit, version, threshold_id}], ...extra};
  }
  const hold = reading("hold", "furnace_temp_c", 1002, "normal", {elapsed_s:180, gas_flow_slm:8.1});
  if (!values) return [hold];
  const positions = ["inlet", "middle", "outlet"].map((position, i) => reading("oxide", "oxide_thickness_nm",
    values[i], values[i] === 104 ? "warning" : "normal", {position, wafer_id:batch_id + "-" + i}));
  const variation = 150 * (Math.max(...values) - Math.min(...values)) / values.reduce((a, b) => a + b);
  return [reading("uniformity", "nonuniformity_pct", variation, "normal"), ...positions.reverse(), hold];
}

test("산화 방식·확산로 전환, 필터와 CSV, 미완료 배치 및 자동 갱신 실패 후 복구", async t => {
  const p = await setup(t);
  const first = [...batch("FUR-01", "dry", "A", 8, [101,104,103]), ...batch("FUR-01", "wet", "B", 7, [500,508,505]),
    ...batch("FUR-01", "dry", "C", 6, [99,101,100])];
  const release = Promise.withResolvers();
  let second = batch("FUR-02", "dry", "D", 8);
  let fail = false;
  await p.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    if (fail) return route.fulfill({status:503, json:{error:"database_unavailable"}});
    if (url.pathname === "/api/oxidation") return route.fulfill({json:{source:"supabase", equipment, criteria}});
    const view = url.searchParams.get("view");
    let items = view === "thresholds" ? criteria : [];
    if (view === "history") {
      const next = url.searchParams.get("equipment_id") === "FUR-02";
      if (next) await release.promise;
      items = next ? second : first;
    }
    return route.fulfill({json:{source:"supabase", items, view}});
  });
  await p.goto("https://dashboard.test/index.html#oxidation");
  await p.waitForSelector('.simulation[data-state="online"]');
  await checkBatch(p, "A");
  assert.match(await p.textContent(".ox-trend .trend-stats"), /17:09:30/);
  await p.click('#records tr[data-id="C"] td:first-child');
  await checkBatch(p, "C");
  assert.match(await p.textContent(".ox-trend .trend-quote strong"), /101\.0/);
  await p.click('#records [data-filter="2"]');
  await checkBatch(p, "A");
  const [file] = await Promise.all([p.waitForEvent("download"), p.click("#records #download")]);
  const csv = (await readFile(await file.path(), "utf8")).trim().split(/\r?\n/);
  assert.equal(csv.length, 2);
  assert.match(csv[1], /A.*101.*104.*103.*1\.46.*주의/);
  await p.click('#records [data-filter="0"]');
  const method = p.getByLabel("산화 방식 선택", {exact:true});
  await method.selectOption("wet");
  await checkBatch(p, "B");
  assert.equal(await p.inputValue('[data-form="criteria"] [name="method"]'), "wet");
  await p.fill('[data-form="criteria"] [name="target"]', "505");
  assert.match(await p.textContent(".ox-trend .trend-quote strong"), /508\.0/);
  assert.match(await p.textContent(".ox-trend .trend-stats"), /485\s*–\s*515/);
  assert.doesNotMatch(await p.textContent(".ox-tube"), /104\.0/);
  await method.selectOption("dry");
  assert.equal(await p.inputValue('[data-form="criteria"] [name="method"]'), "dry");
  assert.equal(await p.inputValue('[data-form="criteria"] [name="target"]'), "");
  await p.selectOption('select[aria-label="확산로 선택"]', "FUR-02");
  assert.ok(await p.isHidden(".ox-tube"));
  release.resolve();
  await p.waitForSelector('.simulation[data-state="online"]');
  await checkBatch(p, "D");
  assert.match(await p.textContent(".ox-stats .process-verdict"), /대기/);
  assert.doesNotMatch(await p.textContent(".ox-tube"), /104\.0|508\.0/);
  fail = true;
  await p.clock.fastForward(30010);
  await p.waitForSelector("#retry");
  await checkBatch(p, "D");
  fail = false;
  second = [];
  await p.click("#retry");
  await p.waitForSelector('.simulation[data-state="online"]');
  assert.ok(await p.isHidden(".ox-map"));
  assert.ok(await p.isHidden("#records"));
  second = batch("FUR-02", "dry", "E", 8, [98,99,100]);
  await p.click("#refresh");
  await p.waitForSelector(".ox-tube");
  await checkBatch(p, "E");
  assert.match(await p.textContent(".ox-trend .trend-quote strong"), /99\.0/);
});
