const {test} = require("node:test");
const assert = require("node:assert/strict");
const {rowsFor, verdict, specs} = require("../ui/pattern-data");
const {demo} = require("../ui/implant");
const {group} = require("../ui/flow");
const {parseQuery} = require("../lib/process-data");

const [resistance, depth] = specs.implant.views;
const {lots, history} = demo(Date.parse("2026-12-29T09:00:00Z"));
const pick = (view, id) => rowsFor("implant", lots, history, view).find(row => row.lot_id === id);

test("면저항은 주입량, 주입 깊이는 에너지와 연결하고 항목별 판정을 따로 보여 준다", () => {
  const high = pick(resistance, "DEMO-04");
  assert.equal(high.level, 2);
  assert.equal(high.delta.toFixed(1), "18.3");
  assert.ok(high.values.length === 9 && high.values.at(-1) < .9);
  assert.match(verdict(resistance, high).title, /면저항 높음 · LOT 중지/);
  assert.match(verdict(resistance, high).note, /주입량이 적었는지.*포토 미투입/);
  assert.match(verdict(resistance, high).rule, /100 ± 10 Ω\/sq/);

  const shallow = pick(depth, "DEMO-08");
  assert.equal(shallow.level, 2);
  assert.ok(shallow.values.at(-1) < 27);
  assert.match(verdict(depth, shallow).title, /주입 깊이 얕음/);
  assert.match(verdict(depth, shallow).note, /에너지가 낮았는지/);
});

test("보고 있는 항목이 정상이어도 다른 항목 때문에 중지된 LOT임을 알린다", () => {
  const row = pick(resistance, "DEMO-08");
  assert.equal(row.level, 0);
  assert.equal(row.status, "stopped");
  const result = verdict(resistance, row);
  assert.match(result.title, /면저항 정상 · LOT 중지/);
  assert.match(result.note, /주입 깊이 87\.6 nm 위험/);
});

test("다음 공정은 1층 포토이고 이온주입에서 중지된 LOT는 포토 미투입이다", () => {
  const photo = {...lots[0], process: "photo", layer_no: 1, total_layers: 3, inspections: null, inspection: null, status: "running"};
  const rows = rowsFor("implant", [...lots, photo], history);
  assert.equal(rows.find(row => row.lot_id === "DEMO-01").next, true);
  assert.equal(rows.find(row => row.lot_id === "DEMO-02").next, false);
  const missed = rowsFor("photo", lots, []).find(row => row.lot_id === "DEMO-04");
  assert.equal(missed.status, "missed");
  assert.equal(missed.previous, "이온주입");
});

test("LOT 추적은 이온주입을 시작한 뒤의 LOT에만 단계를 넣는다", () => {
  const job = (lot_id, process, hour, extra) => ({lot_id, process, status: "passed",
    started_at: `2026-12-29T0${hour}:00:00Z`, last_at: `2026-12-29T0${hour}:10:00Z`, ...extra});
  const names = lot => lot.route.map(step => step.id);
  const layer = {layer_no: 1, total_layers: 3};
  const rows = [job("OLD", "wafer", 1), job("OLD", "oxidation", 2), job("OLD", "photo", 3, layer),
    job("NEW", "wafer", 4), job("NEW", "oxidation", 5), job("NEW", "implant", 6), job("NEW", "photo", 7, layer),
    job("NEXT", "wafer", 7), job("NEXT", "oxidation", 8)];
  const now = Date.parse("2026-12-29T09:00:00Z");
  const tracked = Object.fromEntries(group(rows, now).map(lot => [lot.id, lot]));
  assert.ok(!names(tracked.OLD).includes("implant"));
  assert.deepEqual(names(tracked.NEW).slice(0, 4), ["wafer", "oxidation", "implant", "photo"]);
  assert.equal(names(tracked.NEW).filter(id => id === "implant").length, 1);
  assert.ok(names(tracked.NEXT).includes("implant"));
  assert.equal(tracked.NEXT.state, "waiting");
  // 이온주입 기록이 없으면 지금 화면과 같다.
  assert.ok(group(rows.filter(row => row.process !== "implant"), now).every(lot => !names(lot).includes("implant")));
});

test("이온주입을 조회할 수 있다", () => {
  assert.equal(parseQuery({view: "history", process: "implant"}).process, "implant");
});

test("이온주입을 시작하기 전에 중지된 LOT는 미투입으로 세지 않는다", () => {
  const job = (lot_id, process, started_at, status = "passed") => ({lot_id, process, status, started_at, last_at: started_at});
  const at = time => `2026-12-29T${time}:00Z`;
  // 첫 이온주입 LOT(NEW)가 웨이퍼를 시작할 때 OLD는 산화를 시작했다.
  const old = [job("OLD", "wafer", at("01:00")), job("OLD", "oxidation", at("01:30"), "stopped")];
  assert.deepEqual(rowsFor("implant", old, []), []);
  const rows = rowsFor("implant", [...old, job("NEW", "wafer", at("01:30")), job("NEW", "oxidation", at("02:00")),
    job("NEW", "implant", at("02:10")), job("LATE", "wafer", at("02:00"), "stopped")], []);
  assert.deepEqual(rows.map(row => [row.lot_id, row.status]), [["NEW", "passed"], ["LATE", "missed"]]);
  // 다른 공정의 미투입 계산은 그대로다.
  assert.equal(rowsFor("photo", old, [])[0].status, "missed");
});
