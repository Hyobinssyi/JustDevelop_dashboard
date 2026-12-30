const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright");

async function openPage(t) {
  const browser = await chromium.launch({channel: process.env.BROWSER_CHANNEL || "chrome"});
  t.after(() => browser.close());
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror", err => errors.push(err.message));
  t.after(() => assert.deepEqual(errors, []));
  p.setDefaultTimeout(5000);
  await p.clock.install();
  return p;
}

async function navigate(p, hash) {
  await p.click(`nav a[href="#${hash}"]`);
  await p.waitForSelector(`nav a[aria-current="page"][href="#${hash}"]`);
  assert.equal(await p.locator("nav [aria-current]").count(), 1);
}

test("오프라인 공정 이동, 자동 갱신과 일시 정지, 필터 및 모바일 너비", async t => {
  const p = await openPage(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href);
  assert.match(await p.textContent("#feedback"), /배포된 주소/);
  await navigate(p, "wafer");
  const thickness = await p.textContent("#thickness_um");
  await p.clock.fastForward(30010);
  assert.notEqual(await p.textContent("#thickness_um"), thickness);
  const previous = await p.textContent("#updated");
  await navigate(p, "oxidation");
  await p.clock.fastForward(90000);
  await navigate(p, "wafer");
  assert.notEqual(await p.textContent("#updated"), previous);
  await p.click(".track");
  const paused = await p.textContent("#updated");
  await p.clock.fastForward(31000);
  assert.equal(await p.textContent("#updated"), paused);
  await p.click("#refresh");
  assert.notEqual(await p.textContent("#updated"), paused);
  await p.click('[data-filter="3"]');
  assert.ok(await p.locator("tbody .danger").count() > 0);
  assert.equal(await p.locator("tbody .warning, tbody .normal").count(), 0);
  for (const hash of ["overview", "wafer", "oxidation", "alarms"]) {
    await navigate(p, hash);
    if (hash === "wafer") assert.equal(await p.locator(".card .chart svg").count(), 3);
    if (hash === "oxidation") assert.equal(await p.locator(".ox-stats .process-stat svg.process-spark").count(), 3);
    for (const width of [320, 390, 768, 1366]) {
      await p.setViewportSize({width, height:800});
      assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), hash + " " + width);
    }
  }
  // 메뉴와 데이터 상태는 어떤 너비에서도 겹치지 않는다.
  for (const width of [450, 480, 730, 820, 930, 1000, 1010, 1230, 1280, 1340]) {
    await p.setViewportSize({width, height:800});
    assert.ok(await p.evaluate(() => {
      const last = document.querySelector("nav a:last-child").getBoundingClientRect();
      const meta = document.querySelector(".meta").getBoundingClientRect();
      return document.body.scrollWidth <= innerWidth && (last.top >= meta.bottom || last.right + 8 <= meta.left);
    }), "menu " + width);
  }
  assert.ok(await p.isHidden(".summary"));
});

function overview() {
  const decided_at = "2026-12-23T08:01:30Z";
  const inspection = {measured_at:decided_at, level:"danger", value:271.5, unit:"nm"};
  const lots = [
    {process:"etch", lot_id:"BAD", status:"stopped", inspection, decided_at},
    {process:"etch", lot_id:"GOOD", status:"passed", inspection:{...inspection, value:299, level:"normal"},
      decided_at:"2026-12-23T07:01:30Z"},
    {process:"photo", lot_id:"BAD", status:"passed", inspection:{...inspection, value:91, level:"normal"},
      decided_at:"2026-12-23T01:01:30Z"}
  ];
  const alarms = [{process:"etch", equipment_id:"ETC-01", metric:"etch_depth_nm", opened_at:decided_at,
    cleared_at:null, level:"danger", value:271.5, unit:"nm"}];
  return {source:"supabase", view:"overview", items:[{
    from_at:"2026-12-22T09:01:30Z", as_of:"2026-12-23T09:01:30Z", lots, alarms
  }]};
}

test("종합 차트의 지표, 구간, 이동평균, 확대와 CSV 내보내기", async t => {
  const p = await openPage(t);
  const snapshot = overview();
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    if (url.pathname === "/api/processes" && url.searchParams.get("view") === "overview") {
      return route.fulfill({json:snapshot});
    }
    return route.fulfill({json:{source:"supabase", items:[]}});
  });
  await p.goto("https://dashboard.test/index.html");
  await p.waitForSelector("#passRate");
  assert.equal(await p.textContent("#passRate"), "66.7");
  assert.match(await p.locator('tbody tr[data-id="2"]').innerText(), /50\.0%[\s\S]+1\/2 LOT[\s\S]+271\.5 nm/);
  assert.match(await p.locator('tbody tr[data-id="4"]').innerText(), /판정 대기/);
  await p.click('tbody tr[data-id="2"] button');
  assert.match(await p.textContent("#detail"), /271\.5 nm[\s\S]+BAD/);
  await p.click("#close");
  await p.click('[data-series="decided"]');
  assert.equal(await p.inputValue(".trend-select select"), "decided");
  await p.click('.trend-ranges [data-range="10"]');
  await p.click('.trend-key [data-pref="average"]');
  await p.click(".trend-expand");
  assert.ok(await p.isVisible("body.trend-open .trend-large"));
  await p.selectOption(".trend-select select", "passRate");
  await p.press(".trend-area", "ArrowLeft");
  assert.match(await p.innerText(".trend-tip:visible"), /%/);
  await p.click("#analysis .trend-expand");
  await p.click(".trend-expand");
  await p.keyboard.press("Escape");
  assert.ok(await p.isHidden(".trend-large"));
  assert.equal(await p.getAttribute('[data-range="10"]', "aria-pressed"), "true");
  assert.equal(await p.getAttribute('[data-pref="average"]', "aria-pressed"), "false");
  const [download] = await Promise.all([p.waitForEvent("download"), p.click("#download")]);
  assert.match(download.suggestedFilename(), /^FabScope_.*\.csv$/);
  assert.equal(await download.failure(), null);
  await navigate(p, "alarms");
  assert.match(await p.textContent("tbody"), /ETC-01[\s\S]+식각 깊이[\s\S]*271\.5 nm[\s\S]+진행 중/);
  snapshot.items[0].lots = [];
  snapshot.items[0].alarms = [];
  await navigate(p, "overview");
  await p.click("#refresh");
  await p.waitForSelector("#feedback:visible");
  assert.match(await p.textContent("#feedback"), /판정이 완료된 LOT가 없습니다/);
  assert.equal(await p.textContent("#passRate"), "—");
});

test("LOT 완주율은 끝난 LOT를 한 번만 세고 공정 판정 통과율과 구분한다", async t => {
  const p = await openPage(t);
  const snapshot = overview();
  const job = (lot_id, process, status, layer_no = null) => ({lot_id, process, status, layer_no,
    total_layers:layer_no, inspection:null, decided_at:"2026-12-23T08:01:30Z"});
  snapshot.items[0].lots = [
    job("NEW", "wafer", "passed"), job("NEW", "cmp", "passed", 3), job("NEW", "metal", "passed", 3),
    job("OLD", "wafer", "passed"), job("OLD", "cmp", "passed"),
    job("STOP", "wafer", "passed"), job("STOP", "oxidation", "stopped"),
    job("LAST", "cmp", "passed", 3), job("LAST", "metal", "stopped", 3),
    job("RUN", "wafer", "passed"), job("RUN", "cmp", "passed", 3)
  ];
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    return route.fulfill({json:url.searchParams.get("view") === "overview" ? snapshot : {source:"supabase", items:[]}});
  });
  await p.goto("https://dashboard.test/index.html");
  await p.waitForSelector("#completionRate");
  assert.equal(await p.textContent("#completionRate"), "50.0");
  assert.match(await p.textContent("#completionRate-change"), /완주 2 \/ 4 LOT/);
  assert.equal(await p.textContent("#passRate"), "81.8");
  assert.match(await p.textContent("#passRate-change"), /통과 9 \/ 11건/);
  assert.equal(await p.inputValue(".trend-select select"), "completionRate");
  assert.doesNotMatch(await p.innerText("main"), /LOT 통과율|판정 완료 LOT/);
  for (const width of [1280, 1000, 390, 320]) {
    await p.setViewportSize({width, height:900});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth &&
      [...document.querySelectorAll(".summary .card :is(h2, .comparison)")].every(el => el.scrollWidth <= el.clientWidth + 1)), "cards " + width);
  }
  // 진행 중인 LOT만 있으면 0%가 아니라 판정 대기다.
  snapshot.items[0].lots = [job("RUN", "wafer", "passed"), job("RUN", "cmp", "passed", 3)];
  await p.click("#refresh");
  await p.waitForFunction(() => document.querySelector("#completionRate").textContent === "—");
  assert.match(await p.textContent("#completionRate-change"), /판정 대기/);
  assert.equal(await p.textContent("#passRate"), "100.0");
});

test("웨이퍼 맵에서 고른 위치와 검사 ID를 유지하고 산화 배치별 측정값을 조회한다", async t => {
  const p = await openPage(t);
  await p.clock.setFixedTime(new Date("2026-12-23T09:45:00Z"));
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href);
  const latest = await p.textContent(".wm-id");
  await p.click(".wm-prev");
  const previous = await p.textContent(".wm-id");
  assert.notEqual(previous, latest);
  await p.press('.wm-point[data-pos="1"]', "Enter");
  await p.waitForSelector(".wm-trend");
  assert.equal(await p.textContent(".wm-id"), previous);
  assert.equal(await p.inputValue(".trend-select select"), "1");
  assert.equal(await p.locator(".wm-mini").count(), 5);
  await p.click('.wm-mini[data-pos="4"]');
  assert.equal(await p.inputValue(".trend-select select"), "4");
  await p.click(".wm-latest");
  assert.equal(await p.textContent(".wm-id"), latest);
  await p.click(".wm-reset");
  assert.equal(await p.inputValue(".trend-select select"), "thickness_um");
  await p.click('[data-pref="goal"]');
  assert.equal(await p.getAttribute('[data-pref="goal"]', "aria-pressed"), "false");
  await navigate(p, "oxidation");
  const batch = await p.textContent(".ox-picker time");
  await p.click(".ox-picker button:first-child");
  assert.notEqual(await p.textContent(".ox-picker time"), batch);
  await p.click(".ox-picker button:last-child");
  assert.equal(await p.textContent(".ox-picker time"), batch);
  await p.selectOption(".trend-select select", "nonuniformity_pct");
  assert.match(await p.textContent(".trend-quote strong"), /%/);
});

test("느린 응답이 공정 화면을 덮지 않고, 실패 시 이전 값과 재시도를 제공한다", async t => {
  const p = await openPage(t);
  const release = Promise.withResolvers();
  let fail = false;
  await p.route("**/*", async route => {
    const url = new URL(route.request().url());
    const asset = url.pathname.slice(1);
    if (asset === "api/processes" && url.searchParams.get("view") === "overview") {
      await release.promise;
      if (fail) return route.fulfill({status:503, json:{error:"database_unavailable"}});
      return route.fulfill({json:overview()});
    }
    if (["index.html","script.js","style.css"].includes(asset) || asset.startsWith("ui/")) {
      return route.fulfill({path:path.join("dist", asset)});
    }
    await route.abort();
  });
  await p.goto("https://dashboard.test/index.html");
  await p.waitForSelector('#feedback[data-state="pending"]');
  await navigate(p, "wafer");
  const response = p.waitForResponse("**/api/processes?view=overview");
  release.resolve();
  await (await response).finished();
  // 웨이퍼 API는 막혀 있으므로 종합 현황의 성공 상태가 덮어쓰면 online이 된다.
  await p.waitForSelector('.simulation[data-state="offline"]');
  assert.match(await p.textContent("#feedback"), /웨이퍼 데이터/);
  await navigate(p, "overview");
  await p.waitForSelector('.simulation[data-state="online"]');
  assert.equal(await p.textContent("#passRate"), "66.7");
  fail = true;
  await p.click("#refresh");
  await p.waitForSelector("#retry");
  assert.equal(await p.textContent("#passRate"), "66.7");
  fail = false;
  await p.click("#retry");
  await p.waitForSelector('.simulation[data-state="online"]');
  assert.ok(await p.isHidden("#feedback"));
});

test("웨이퍼 화면의 그래프, 판정 대기, 상세와 판정 기준", async t => {
  const p = await openPage(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#wafer");
  assert.equal(await p.locator("#process-view .plot svg").count(), 3);
  assert.equal(await p.locator("tbody tr").count(), 20);
  await p.click('[data-filter="4"]');
  assert.equal(await p.locator("tbody .badge.unknown").count(), 1);
  assert.match(await p.textContent("tbody tr"), /—/);
  await p.click("tbody .item");
  assert.match(await p.textContent("#detail"), /판정 대기/);
  await p.click("#close");
  await p.click("#criteria");
  assert.match(await p.textContent("#detail"), /775 ± 5/);
  await p.click("#close");
  await p.focus("#ttv_um-plot svg");
  await p.keyboard.press("ArrowLeft");
  assert.ok(await p.isVisible("#ttv_um-plot .tip"));
  // 다른 메뉴에는 웨이퍼 영역과 판정 대기 필터가 남지 않는다.
  for (const hash of ["oxidation", "overview", "alarms"]) {
    await navigate(p, hash);
    assert.ok(await p.isHidden("#process-view"));
    assert.ok(await p.isHidden("#process-alert"));
  }
});

test("웨이퍼 화면은 DB 값을 표시하고 실패해도 마지막 값을 유지한다", async t => {
  const p = await openPage(t);
  await p.clock.setFixedTime(new Date("2026-12-23T09:45:00Z"));
  let mode = "empty";
  const row = {stage:"inspect", equipment_id:"INS-01", lot_id:"L", wafer_id:"L-<b>1", measured_at:"2026-12-23T09:41:30Z",
    thickness_um:786, ttv_um:4, points_um:[786,784,788,785,787],
    assessments:[{metric:"thickness_um", level:"danger", value:786, alarm_id:"1"}, {metric:"ttv_um", level:"normal", value:4}]};
  const items = {
    equipment:[{equipment_id:"INS-01", name:"두께 검사기"}], latest:[],
    thresholds:[{metric:"thickness_um", target:775, normal_limit:5, warning_limit:10, effective_from:"1970-01-01T00:00:00Z"}],
    alarms:[{alarm_id:"1", equipment_id:"INS-01", metric:"thickness_um", opened_at:row.measured_at, cleared_at:null, level:"danger", value:786, measured_at:row.measured_at}],
    quality:[{inspected:1, defective:1, defect_rate_pct:100}]
  };
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.startsWith("/api/")) return route.fulfill({path:path.join("dist", url.pathname)});
    if (mode === "fail" || !["/api/processes","/api/wafers"].includes(url.pathname)) return route.fulfill({status:503, json:{error:"database_unavailable"}});
    const view = url.searchParams.get("view");
    const history = mode === "data" && url.searchParams.get("equipment_id") === "INS-01" ? [row] : [];
    return route.fulfill({json:{source:"supabase", items:view === "history" ? history : items[view]}});
  });
  await p.goto("https://dashboard.test/index.html#wafer");
  await p.waitForSelector('.simulation[data-state="online"]');
  assert.match(await p.textContent("#feedback"), /측정 대기/);
  assert.ok(await p.isHidden(".summary"));
  assert.ok(await p.isHidden("#process-view"));
  mode = "data";
  await p.click("#refresh");
  await p.waitForSelector("tbody .item");
  assert.equal(await p.textContent("#thickness_um"), "786.0");
  assert.equal(await p.textContent("tbody .full"), "L-<b>1");
  assert.match(await p.textContent("#process-alert"), /위험 · 기판 두께 786\.0[\s\S]+100\.0%/);
  assert.ok(await p.isHidden("#process-detail"));
  // 연마 신호가 하나도 없어도 나머지 화면은 그린다.
  assert.equal(await p.textContent("#polish_pressure_kpa"), "—");
  assert.match(await p.textContent("#polish_pressure_kpa-plot"), /측정값이 없습니다/);
  await p.click("tbody .item");
  assert.match(await p.textContent("#detail"), /788\.0 µm/);
  await p.click("#close");
  mode = "fail";
  await p.click("#refresh");
  await p.waitForSelector("#retry");
  assert.equal(await p.textContent("#source"), "이전 측정값");
  assert.equal(await p.textContent("#thickness_um"), "786.0");
  await navigate(p, "oxidation");
  await p.waitForSelector('.simulation[data-state="offline"]');
  assert.ok(await p.isHidden("#process-view"));
  assert.ok(await p.isHidden("main > .panel"));
  assert.ok(await p.isVisible("#process-detail"));
});

test("공정 측정값의 직전 대비는 방향만 표시하고 LOT 통과율은 증감 색을 유지한다", async t => {
  const p = await openPage(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#wafer");
  await p.waitForSelector(".trend-delta");
  const observed = await p.evaluate(() => {
    const root = document.createElement("div");
    document.body.append(root);
    const render = (values, unit, level, higherIsBetter = false) => {
      FabTrend.render(root, {title:"추이 검증", values, times:[0,60000], unit, level, higherIsBetter});
      const delta = root.querySelector(".trend-delta");
      return {direction:delta.textContent.trim(), color:getComputedStyle(delta).color,
        positive:delta.classList.contains("pos"), negative:delta.classList.contains("neg"),
        arrow:Boolean(delta.querySelector("svg"))};
    };
    return [
      render([102,98.9],"Ω/sq",0),
      render([775,795],"µm",2),
      render([50,75],"%",undefined,true),
      render([75,50],"%",undefined,true)
    ];
  });
  const [normalDown, dangerUp, passUp, passDown] = observed;
  assert.equal(normalDown.color, dangerUp.color);
  assert.ok(!normalDown.negative && !dangerUp.positive);
  assert.match(normalDown.direction, /-3\.1/);
  assert.match(dangerUp.direction, /\+20\.0/);
  assert.ok(observed.every(result => result.arrow));
  assert.ok(passUp.positive && passDown.negative && passUp.color !== passDown.color);
});
