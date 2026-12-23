const { createHash, timingSafeEqual } = require("node:crypto");
const { openDatabase } = require("../lib/database");
const { parseCriteria, saveCriteria } = require("../lib/wafer-criteria");

// 해시끼리 비교해 길이나 일치 위치가 응답 시간에 드러나지 않게 한다.
const digest = value => createHash("sha256").update(String(value ?? "")).digest();

let pool;
// 웨이퍼 기준값 저장 (#9). 조회는 공통 API /api/processes?view=thresholds를 쓴다.
module.exports = async function waferCriteria(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({error: "method_not_allowed"});
  }
  // 산화 저장과 같은 토큰을 쓴다. 없으면 저장 기능 전체를 끈다.
  if (!process.env.ADMIN_TOKEN) return res.status(403).json({error: "editing_disabled"});
  if (!timingSafeEqual(digest(req.headers["x-admin-token"]), digest(process.env.ADMIN_TOKEN))) {
    return res.status(401).json({error: "unauthorized"});
  }
  let input;
  try {
    input = parseCriteria(req.body);
  } catch {
    input = null; // 깨진 JSON
  }
  if (!input) return res.status(400).json({error: "invalid_input"});
  if (!process.env.DATABASE_URL) return res.status(503).json({error: "not_configured"});
  try {
    pool ??= openDatabase(process.env.DATABASE_URL);
    return res.status(201).json({version: await saveCriteria(pool, input)});
  } catch {
    return res.status(503).json({error: "database_unavailable"});
  }
};
