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
  return p;
}

test("오프라인에서 문서 기준을 구분해 표시하고 입력값을 검사하지만 저장은 막는다", async t => {
  const p = await openPage(t);
  await p.goto(pathToFileURL(path.resolve("dist/index.html")).href + "#manage");
  assert.equal(await p.textContent("#source"), "문서 기준");
  assert.equal(await p.locator("[data-machine]").count(), 3);
  assert.match(await p.textContent('[data-metric="thickness_um"]'), /770 – 780/);
  await p.click('[data-edit="thickness_um"]');
  await p.fill("#edit-normal_limit", "12");
  assert.match(await p.textContent("#error-warning_limit"), /정상 한계보다/);
  await p.fill("#edit-normal_limit", "5");
  await p.fill("#edit-warning_limit", "3");
  assert.match(await p.textContent("#error-warning_limit"), /정상 한계보다/);
  await p.fill("#edit-warning_limit", "8");
  await p.fill("#edit-changed_by", "담당자");
  await p.fill("#edit-reason", "시험");
  assert.match(await p.textContent("#edit-preview"), /767 미만/);
  assert.ok(await p.isDisabled("#criteria-form .save"));
  await p.click("#close");
  await p.click('[data-machine="SAW-01"]');
  assert.match(await p.textContent("#custom-view"), /원인 추적용/);
  assert.ok(await p.isHidden(".summary"));
  for (const width of [320, 390, 730, 768, 1000, 1366]) {
    await p.setViewportSize({width, height: 800});
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth), "width " + width);
  }
  await p.click('nav a[href="#overview"]');
  await p.waitForSelector("#analysis .wm-id");
  assert.match(await p.textContent("#feedback"), /배포된 주소/);
  assert.ok(await p.isHidden("#custom-view"));
  assert.ok(await p.isVisible(".actions"));
});

test("DB의 현재·예정 기준을 표시하고 실패하면 문서 기준임을 알린 뒤 다시 시도한다", async t => {
  const p = await openPage(t);
  const base = {process: "wafer", equipment_id: "INS-01", metric: "ttv_um", unit: "µm", target: null, warning_limit: 6};
  const items = {
    equipment: [{process: "wafer", equipment_id: "INS-01", name: "<b>검사기</b>"}, {process: "wafer", equipment_id: "NEW-01", name: "새 설비"}],
    thresholds: [
      {...base, normal_limit: 2, version: 3, effective_from: "2099-01-01T00:00:00Z"},
      {...base, normal_limit: 3.5, version: 2, effective_from: "2026-12-23T01:00:00Z"},
      {...base, normal_limit: 4, version: 1, effective_from: "2026-12-22T15:00:00Z"}
    ],
    latest: [{equipment_id: "INS-01", measured_at: "2026-12-23T09:00:00Z"}]
  };
  let fail = true;
  let saved;
  await p.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/processes") {
      if (fail) return route.fulfill({status: 503, json: {error: "database_unavailable"}});
      return route.fulfill({json: {source: "supabase", items: items[url.searchParams.get("view")]}});
    }
    if (url.pathname === "/api/wafer-criteria") {
      if (route.request().headers()["x-admin-token"] !== "right") return route.fulfill({status: 401, json: {error: "unauthorized"}});
      saved = route.request().postDataJSON();
      items.thresholds.push({...base, normal_limit: 3, version: 4, effective_from: new Date().toISOString()});
      return route.fulfill({status: 201, json: {version: 4}});
    }
    if (url.pathname.startsWith("/api/")) return route.fulfill({status: 503, json: {error: "not_configured"}});
    return route.fulfill({path: path.join("dist", url.pathname)});
  });
  await p.goto("https://dashboard.test/index.html#manage");
  await p.waitForSelector('.manage-notice[data-state="offline"]');
  assert.match(await p.textContent("#source"), /문서 기준/);
  fail = false;
  await p.click("[data-retry]");
  await p.waitForSelector('.simulation[data-state="online"]');
  const card = await p.textContent('[data-metric="ttv_um"]');
  assert.match(card, /버전 2[\s\S]+3\.5 이하[\s\S]+예정: 버전 3[\s\S]+이전 버전 1개/);
  assert.match(await p.textContent(".criteria-list"), /기판 두께기준 등록적용 중인 기준이 없어/);
  assert.equal(await p.textContent("#machine-title"), "<b>검사기</b> INS-01");
  // 틀린 토큰은 입력을 유지하고, 맞으면 새 버전을 다시 불러온다.
  await p.click('[data-edit="ttv_um"]');
  await p.fill("#edit-normal_limit", "3");
  await p.fill("#edit-changed_by", "담당자");
  await p.fill("#edit-reason", "시험");
  assert.ok(await p.isDisabled("#criteria-form .save"));
  await p.fill("#edit-token", "wrong");
  await p.click("#criteria-form .save");
  await p.waitForFunction(() => /토큰이 맞지/.test(document.querySelector("#save-status").textContent));
  assert.equal(await p.inputValue("#edit-normal_limit"), "3");
  await p.fill("#edit-token", "right");
  await p.click("#criteria-form .save");
  await p.waitForFunction(() => /버전 4로 저장/.test(document.querySelector("#detail").textContent));
  assert.deepEqual(saved, {equipment_id: "INS-01", metric: "ttv_um", target: null, normal_limit: 3, warning_limit: 6, changed_by: "담당자", reason: "시험"});
  await p.click("#close");
  await p.waitForFunction(() => /버전 4[\s\S]+3 이하/.test(document.querySelector('[data-metric="ttv_um"]').textContent));
  await p.click('[data-machine="NEW-01"]');
  assert.match(await p.textContent("#custom-view"), /등록된 설명이 없습니다[\s\S]+측정 대기/);
});
