const { openDatabase, readSamples } = require("../lib/database");

let pool;
module.exports = async function readings(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({error: "method_not_allowed"});
  }
  if (!process.env.DATABASE_URL) {
    return res.status(503).json({error: "not_configured"});
  }
  try {
    pool ??= openDatabase(process.env.DATABASE_URL);
    const samples = await readSamples(pool);
    if (samples.length !== 20) throw new Error("Incomplete sample window");
    return res.status(200).json({source: "supabase", samples});
  } catch {
    return res.status(503).json({error: "database_unavailable"});
  }
};
