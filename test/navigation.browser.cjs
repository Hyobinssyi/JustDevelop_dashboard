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
  const initial = await p.textContent("#yield");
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
    assert.equal(await p.locator(".card .chart svg").count(), 3);
    for (const width of [320, 390, 768, 1366]) {
      await p.setViewportSize({width, height:800});
      assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), hash + " " + width);
    }
  }
  assert.equal(await p.textContent("#yield"), initial);
});

test("느린 응답이 공정 화면을 덮지 않고, 실패 시 이전 값과 재시도를 제공한다", async t => {
  const p = await openPage(t);
  const release = Promise.withResolvers();
  const sample = {
    at:"2026-12-23T09:01:30Z", readings:[[96.5,72],[97,74],[99,70],[99.5,78]], recovered:true
  };
  let fail = false;
  await p.route("**/*", async route => {
    const asset = new URL(route.request().url()).pathname.slice(1);
    if (asset === "api/readings") {
      await release.promise;
      if (fail) return route.fulfill({status:503, json:{error:"database_unavailable"}});
      return route.fulfill({json:{source:"supabase", samples:[sample]}});
    }
    if (["index.html","script.js","style.css","ui/wafer.css","ui/wafer-data.js","ui/wafer.js","ui/oxidation.js"].includes(asset)) {
      return route.fulfill({path:path.join("dist", asset)});
    }
    await route.abort();
  });
  await p.goto("https://dashboard.test/index.html");
  await p.waitForSelector('#feedback[data-state="pending"]');
  await navigate(p, "wafer");
  const response = p.waitForResponse("**/api/readings");
  release.resolve();
  await (await response).finished();
  assert.equal(await p.getAttribute(".simulation", "data-state"), "preview");
  assert.ok(await p.isHidden("#recovery"));
  await navigate(p, "overview");
  await p.waitForSelector('.simulation[data-state="online"]');
  assert.ok(await p.isVisible("#recovery"));
  assert.equal(await p.textContent("#yield"), "98.0");
  fail = true;
  await p.click("#refresh");
  await p.waitForSelector("#retry");
  assert.equal(await p.textContent("#yield"), "98.0");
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
    assert.equal(await p.locator('[data-filter="4"]').count(), 0);
  }
});
