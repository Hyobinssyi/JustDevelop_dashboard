const { openDatabase } = require("../lib/database");
const { parseWaferQuery, readWaferData } = require("../lib/wafer-data");

let pool;
module.exports = async function wafers(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({error:"method_not_allowed"});
  }
  const options = parseWaferQuery(req.query ?? {});
  if (!options) return res.status(400).json({error:"invalid_query"});
  if (!process.env.DATABASE_URL) return res.status(503).json({error:"not_configured"});
  try {
    pool ??= openDatabase(process.env.DATABASE_URL);
    const items = await readWaferData(pool, options);
    return res.status(200).json({source:"supabase", view:options.view, items});
  } catch {
    return res.status(503).json({error:"database_unavailable"});
  }
};
