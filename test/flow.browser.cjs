const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

const NOW = "2026-12-23T09:45:00Z";
const reason = {metric: "etch_depth_nm", position: null, measured_at: "2026-12-23T09:19:30Z", value: 271.5, level: "danger",
  unit: "nm", limit_unit: "nm", target: 300, normal_limit: 10, warning_limit: 20, version: 1};
const row = (process, lot, minute, status, extra) => ({process, lot_id: lot, equipment_id: process.toUpperCase(), status, wafers: 6, passed: 6,
  started_at: `2026-12-23T09:${String(minute).padStart(2, "0")}:00Z`, last_at: `2026-12-23T09:${String(minute + 4).padStart(2, "0")}:30Z`,
  reasons: null, inspection: null, stopped_at: null, ...extra});
const lots = [
  row("wafer", "NEW", 40, "running"),
  row("etch", "BAD", 15, "stopped", {reasons: [reason], inspection: reason, stopped_at: reason.measured_at}),
  row("photo", "BAD", 10, "passed", {inspection: {...reason, metric: "cd_nm", value: 91, level: "normal", target: 90, normal_limit: 4, warning_limit: 8}}),
  row("oxidation", "BAD", 5, "passed"),
  row("oxidation", "OX10-LOT-OLD", 5, "passed"),
  row("wafer", "BAD", 0, "passed")
];

async function open(t, hash, mode) {
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || "chrome"});
  t.after(() => browser.close());
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror", err => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  p.setDefaultTimeout(5000);
  await p.clock.install({time: new Date(NOW)});
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path: path.join("dist", url.pathname)});
    if (mode.fail || url.pathname !== "/api/processes") return route.fulfill({status: 503, json: {error: "database_unavailable"}});
    const view = url.searchParams.get("view"), process = url.searchParams.get("process");
    const items = view === "lots" ? (mode.lots ?? lots).filter(item => !process || item.process === process)
      : view === "lot_routes" ? (mode.routes ?? [])
      : url.searchParams.has("lot_id") ? mode.evidence
      : [0, 30].map(s => ({run_id: "1", lot_id: "BAD", stage: "expose", elapsed_s: 30 - s, exposure_mj_cm2: 30 + s / 100}));
    return route.fulfill({json: {source: "supabase", items}});
  });
  await p.goto("https://dashboard.test/index.html" + hash);
  return p;
}

test("LOT 추적은 멈춘 공정과 근거를 보여 주고 실패하면 이전 기록을 유지한다", async t => {
  const mode = {};
  const p = await open(t, "#flow", mode);
  await p.waitForSelector(".flow-stop");
  assert.equal(await p.getAttribute(".simulation", "data-state"), "online");
  assert.equal(await p.locator(".flow-lot").count(), 2); // 웨이퍼 기록이 없는 이전 산화 배치는 빠진다
  assert.match(await p.textContent(".flow-stop"), /식각 공정에서 중지[\s\S]+식각 깊이 271\.5 nm · 한계 300 nm ±20 nm \(v1\)/);
  assert.equal(await p.locator('[data-lot="BAD"] .flow-step.passed').count(), 3);
  assert.equal(await p.locator('[data-lot="BAD"] .flow-step.none').count(), 2);
  await p.click('[data-filter-lot="active"]');
  assert.deepEqual(await p.locator(".flow-lot b").allTextContents(), ["NEW"]);
  assert.equal(await p.getAttribute('[data-lot="NEW"]', "aria-pressed"), "true");
  assert.ok(await p.isHidden(".flow-stop"));
  await p.click('[data-filter-lot="stopped"]');
  assert.deepEqual(await p.locator(".flow-lot b").allTextContents(), ["BAD"]);
  await p.click('[data-step="etch"]');
  assert.equal(await p.locator(".flow-plot .mark.danger").count(), 1);
  await p.focus(".flow-plot svg");
  await p.keyboard.press("ArrowRight");
  assert.match(await p.textContent(".flow-tip:visible"), /271\.5 nm/);
  mode.fail = true;
  await p.clock.fastForward(30010);
  await p.waitForSelector("[data-retry]");
  assert.equal(await p.textContent("#source"), "이전 LOT 기록");
  assert.equal(await p.locator(".flow-lot").count(), 1);
  mode.fail = false;
  await p.click("[data-retry]");
  await p.waitForSelector("[data-retry]", {state: "detached"});
  for (const width of [320, 390, 768, 1366]) {
    await p.setViewportSize({width, height: 800});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), "flow " + width);
    assert.ok(await p.evaluate(() => { const nav = document.querySelector("nav"); return nav.scrollWidth <= nav.clientWidth; }), "nav " + width);
  }
});

test("종합 현황은 여섯 공정 카드를 같은 LOT 기록으로 표시한다", async t => {
  const p = await open(t, "", {});
  const cards = p.locator("#overview-processes .ox-card");
  await cards.nth(5).waitFor();
  assert.match(await cards.nth(3).textContent(), /식각 중지[\s\S]+271\.5 nm[\s\S]+최근 중지 BAD/);
  assert.match(await cards.nth(5).textContent(), /CMP에 투입된 LOT가 없습니다/);
  await cards.nth(3).click();
  await p.waitForSelector(".flow-stop");
  assert.ok(await p.isHidden("#overview-processes"));
});

test("파일로 열면 LOT 추적은 안내만 표시한다", async t => {
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || "chrome"});
  t.after(() => browser.close());
  const p = await browser.newPage();
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#flow");
  assert.match(await p.textContent("#custom-view"), /배포된 주소에서/);
});

test("금속 배선 화면은 층별 공정과 끊김의 같은 층 측정값을 보여 준다", async t => {
  const openAlarm = {...reason, metric:"open_count", value:1, target:null, unit:"건", limit_unit:"건", warning_limit:0.5};
  const layered = [
    row("metal", "BAD", 33, "stopped", {layer_no:2, total_layers:3, inspection:openAlarm, inspections:[openAlarm], reasons:[openAlarm], stopped_at:openAlarm.measured_at}),
    row("cmp", "BAD", 30, "passed", {layer_no:2, total_layers:3}),
    row("etch", "BAD", 27, "passed", {layer_no:2, total_layers:3}),
    row("photo", "BAD", 25, "passed", {layer_no:2, total_layers:3}),
    row("metal", "BAD", 20, "passed", {layer_no:1, total_layers:3}),
    row("photo", "BAD", 10, "passed", {layer_no:1, total_layers:3}),
    row("oxidation", "BAD", 5, "passed"),
    row("wafer", "BAD", 0, "passed")
  ];
  const evidence = [
    {lot_id:"BAD", equipment_id:"CU-01", run_id:"R2", layer_no:2, copper_current_a:8},
    {lot_id:"BAD", equipment_id:"CU-01", run_id:"R1", layer_no:1, copper_current_a:100}
  ];
  const p = await open(t, "#metal", {lots: layered, evidence});
  await p.waitForSelector(".metal-checks ol");
  assert.match(await p.innerText(".metal-checks"), /2층 끊김 점검 후보[\s\S]*채움 전류 8\.0–8\.0 A/);
  assert.doesNotMatch(await p.innerText(".metal-checks"), /100/);
  await p.click(".process-verdict button");
  await p.waitForSelector(".flow-stop ol");
  assert.match(await p.textContent(".flow-lot"), /2층 \/ 전체 3층/);
  assert.match(await p.textContent(".flow-stop"), /2층 · 금속 배선 공정에서 중지/);
  assert.match(await p.textContent(".flow-stop ol"), /CMP · 데이터 없음[\s\S]*구리 채우기 · 채움 전류 8\.0–8\.0 A/);
  assert.doesNotMatch(await p.textContent(".flow-stop ol"), /100/);
  const table = await p.textContent(".flow-table");
  assert.match(table, /1층 · 포토[\s\S]+2층 · 포토[\s\S]+3층 · 포토[\s\S]*미투입/);
});

test("이온주입 기록이 생기면 카드와 LOT 추적에 산화 다음 단계로 나타난다", async t => {
  const inspect = (metric, value, unit, level) => ({...reason, metric, value, unit, limit_unit:unit, level, target:100, normal_limit:5, warning_limit:10});
  const bad = inspect("sheet_resistance_ohm_sq", 118.3, "Ω/sq", "danger");
  const p = await open(t, "", {lots: [
    row("implant", "BAD", 15, "stopped", {inspection:bad, reasons:[bad], stopped_at:bad.measured_at,
      inspections:[bad, inspect("implant_depth_nm", 100.4, "nm", "normal")]}),
    row("oxidation", "BAD", 5, "passed"), row("wafer", "BAD", 0, "passed")
  ]});
  const card = p.locator('#overview-processes .ox-card[href="#implant"]');
  assert.match(await card.textContent(), /이온주입 중지[\s\S]+118\.3 Ω\/sq/);
  await p.goto("https://dashboard.test/index.html#flow");
  await p.waitForSelector(".flow-stop");
  assert.match(await p.textContent(".flow-stop"), /이온주입 공정에서 중지[\s\S]+면저항 118\.3 Ω\/sq/);
  assert.match(await p.textContent(".flow-table"), /산화[\s\S]+이온주입[\s\S]+주입 깊이 100\.4 nm[\s\S]*포토/);
  assert.equal(await p.locator('[data-lot="BAD"] .flow-step').count(), 7);
  // 단계가 늘어도 한 줄에 놓인다.
  for (const width of [320, 390, 768, 1300]) {
    await p.setViewportSize({width, height:860});
    assert.equal(await p.locator('[data-lot="BAD"] .flow-step').evaluateAll(steps => new Set(steps.map(step => step.offsetTop)).size), 1, String(width));
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), String(width));
  }
});

test("전환 후 초기 LOT는 포토 전부터 새 경로를 보이고 중지 뒤에는 미투입으로 표시한다", async t => {
  const routes = [
    {process:"metal",first_lot_at:"2026-12-23T09:10:00Z",total_layers:3},
    {process:"implant",first_lot_at:"2026-12-23T09:25:00Z"}
  ];
  const old = [
    row("wafer","OLD",0,"passed"), row("oxidation","OLD",5,"passed"),
    row("photo","OLD",10,"passed"), row("etch","OLD",15,"passed"),
    row("deposition","OLD",20,"passed"), row("cmp","OLD",25,"passed")
  ];
  const fresh = [
    row("wafer","MID",15,"passed"), row("oxidation","MID",20,"running"),
    row("wafer","BLOCKED",30,"passed"),
    row("oxidation","BLOCKED",35,"stopped",{reasons:[reason],stopped_at:"2026-12-23T09:39:30Z"}),
    row("wafer","NEW",40,"running")
  ];
  const p = await open(t, "#flow", {lots:[...fresh,...old],routes});
  const stage = (name) => p.locator(".flow-table tbody tr").filter({has:p.getByRole("rowheader",{name,exact:true})});
  await p.click('[data-lot="NEW"]');
  assert.match(await stage("이온주입").innerText(), /투입 전/);
  assert.match(await stage("1층 · 구리 채우기").innerText(), /투입 전/);
  assert.match(await stage("3층 · 금속 배선").innerText(), /투입 전/);
  await p.click('[data-lot="MID"]');
  assert.equal(await stage("이온주입").count(), 0);
  assert.match(await stage("3층 · 금속 배선").innerText(), /투입 전/);
  await p.click('[data-lot="BLOCKED"]');
  assert.match(await stage("3층 · 금속 배선").innerText(), /미투입/);
  assert.match(await p.locator('[data-lot="BLOCKED"] .sr-only').allTextContents().then(values=>values.join()), /미투입/);
  assert.doesNotMatch(await p.locator(".flow-table").innerText(), /투입 전/);
  await p.click('[data-lot="OLD"]');
  assert.equal(await stage("3층 · 금속 배선").count(), 0);
  assert.match(await stage("CMP").innerText(), /통과/);
  assert.match(await p.locator(".flow-grid h2").last().innerText(), /전 공정 통과/);
});
