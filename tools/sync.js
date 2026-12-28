"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual, parseEnv } = require("node:util");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { openDatabase } = require("../lib/database");
const { readOverview } = require("../lib/process-data");

process.chdir(path.resolve(__dirname, ".."));
const watch = process.argv.includes("--watch");
const state = ".bandoche";
const fingerprint = `${state}/synced`;
const pid = `${state}/watch.pid`;
const status = `${state}/status.txt`;
fs.mkdirSync(state, {recursive:true});

function report(message) {
  const line = `${new Date().toISOString()} ${message}`;
  fs.writeFileSync(status, line + "\n");
  console.log(line);
}

function vercel(args, input) {
  // Never put the database password on the command line or echo CLI output.
  const windows = process.platform === "win32";
  const executable = windows ? process.execPath : "vercel";
  const prefix = windows ? [path.join(process.env.APPDATA,"npm","node_modules","vercel","dist","vc.js")] : [];
  const scope = process.env.SYNC_VERCEL_SCOPE;
  const options = scope ? ["--scope", scope] : [];
  return execFileSync(executable, [...prefix, ...args, ...options], {
    input, stdio:["pipe","pipe","pipe"], encoding:"utf8", windowsHide:true, timeout:180000
  });
}

async function sync() {
  let stage = ".env 읽기";
  try {
    const value = parseEnv(fs.readFileSync(".env", "utf8")).DATABASE_URL?.trim();
    if (!value) throw new Error();
    stage = "Vercel 배포 대상 확인";
    const linked = JSON.parse(fs.readFileSync(".vercel/project.json", "utf8"));
    if (!linked.projectId || !linked.orgId) throw new Error();
    const productionHost = process.env.SYNC_PRODUCTION_HOST;
    if (productionHost && linked.projectId !== process.env.SYNC_PROJECT_ID) throw new Error();
    const digest = createHash("sha256").update(JSON.stringify([linked.orgId, linked.projectId, value])).digest("hex");
    if (watch && fs.existsSync(fingerprint) && fs.readFileSync(fingerprint,"utf8") === digest) {
      report("현재 설정과 일치합니다. .env 변경 대기 중");
      return;
    }

    stage = "DB 접속 및 전용 테이블 확인";
    report(stage);
    const db = openDatabase(value);
    try {
      await readOverview(db);
    } finally {
      await db.end();
    }
    if (parseEnv(fs.readFileSync(".env","utf8")).DATABASE_URL?.trim() !== value) return;

    stage = "Vercel 운영 비밀값 등록";
    report(stage);
    // On an interrupted deployment, even reverting to the old value must sync again.
    if (fs.existsSync(fingerprint)) fs.unlinkSync(fingerprint);
    vercel(["env","add","DATABASE_URL","--environment","production","--force","--sensitive","--yes"], value);
    stage = "운영 재배포";
    report(stage);
    let command = ["deploy", "--prod", "--yes"];
    if (productionHost) {
      const current = JSON.parse(vercel(["inspect", productionHost, "--json"]));
      if (current.name !== linked.projectName || current.target !== "production") throw new Error();
      command = ["redeploy", current.id, "--environment", "production"];
    }
    const created = JSON.parse(vercel([...command, "--no-wait", "--json"]));
    const {deployment} = JSON.parse(vercel(["deploy","wait",created.deployment.id,"--timeout","2m","--json"]));
    const deploymentUrl = new URL(deployment.productionUrl);
    if (deployment.target !== "production" || deployment.readyState !== "READY" || deploymentUrl.protocol !== "https:") throw new Error();

    stage = "운영 API와 DB 측정값 비교";
    const overviewUrl = new URL("/api/processes?view=overview", deploymentUrl);
    let response;
    for (let attempt = 0; attempt < 5; attempt++) {
      response = await fetch(overviewUrl, {signal: AbortSignal.timeout(15000)});
      if (response.ok) break;
      if (attempt < 4) await delay(3000);
    }
    if (!response.ok) throw new Error();
    const {items, source, view} = await response.json();
    const snapshot = items?.[0];
    if (source !== "supabase" || view !== "overview" || !Number.isFinite(Date.parse(snapshot?.as_of))) throw new Error();
    const verify = openDatabase(value);
    try {
      const [expected] = await readOverview(verify, snapshot.as_of);
      if (!isDeepStrictEqual(expected.lots, snapshot.lots) || !isDeepStrictEqual(expected.alarms, snapshot.alarms)) throw new Error();
    } finally {
      await verify.end();
    }
    fs.writeFileSync(fingerprint, digest);
    report(`운영 반영 및 검증 완료  ${deploymentUrl.origin}`);
  } catch (error) {
    const reason = error.stderr?.match(/"reason":\s*"([a-z_]+)"/)?.[1];
    console.error(stage, error.name, error.status, reason);
    report(`${stage} 실패. 설정과 로그인 상태를 확인하고 .env를 다시 저장하세요.`);
    if (!watch) process.exitCode = 1;
  }
}

function running() {
  if (!fs.existsSync(pid)) return false;
  const number = Number(fs.readFileSync(pid, "utf8"));
  if (!Number.isSafeInteger(number) || number < 1) return false;
  try { process.kill(number, 0); return true; } catch { return false; }
}

async function start() {
  if (process.argv.includes("--stop")) {
    if (fs.existsSync(pid)) fs.unlinkSync(pid);
    console.log("감시 종료를 요청했습니다.");
    return;
  }
  if (running()) {
    console.log("이미 .env 변경을 감시 중입니다. 상태는 .bandoche/status.txt에서 확인하세요.");
    return;
  }
  if (!watch) return sync();
  fs.writeFileSync(pid, String(process.pid));
  const ownsLock = () => fs.existsSync(pid) && fs.readFileSync(pid,"utf8") === String(process.pid);
  process.on("exit", () => { if (ownsLock()) fs.unlinkSync(pid); });
  // Poll the file's metadata so editor save-by-rename and changes during a build are handled.
  let last;
  while (ownsLock()) {
    const info = fs.statSync(".env", {throwIfNoEntry:false});
    const version = info ? `${info.mtimeMs}:${info.size}` : "missing";
    if (version !== last) {
      last = version;
      await sync();
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

start().catch(() => {
  console.error("동기화 프로그램을 시작할 수 없습니다. 파일과 접근 권한을 확인하세요.");
  process.exitCode = 1;
});
