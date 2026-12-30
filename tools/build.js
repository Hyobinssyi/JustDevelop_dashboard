const { mkdirSync, copyFileSync } = require("node:fs");
const { openDatabase } = require("../lib/database");
const { readOverview } = require("../lib/process-data");

async function checkDatabase() {
  // Stop a bad configuration before it can replace the current production build.
  if (!process.env.DATABASE_URL) return;
  const db = openDatabase(process.env.DATABASE_URL);
  try {
    await readOverview(db);
  } finally {
    await db.end();
  }
}

checkDatabase().catch(() => {
  console.error("Database check failed. Check the production DATABASE_URL and table permissions.");
  process.exitCode = 1;
});

// Only browser assets belong in the static deployment.
mkdirSync("dist/ui", {recursive: true});
for (const file of [
  "index.html", "style.css", "script.js", "ui/trend.css", "ui/trend.js",
  "ui/process.css", "ui/process.js", "ui/pattern.css", "ui/pattern-data.js", "ui/pattern.js",
  "ui/trend-signals.js", "ui/deposition.js", "ui/implant.js", "ui/metal.js",
  "ui/wafer.css", "ui/wafer-data.js", "ui/wafer.js", "ui/wafer-map.js",
  "ui/oxidation.css", "ui/oxidation-data.js", "ui/oxidation.js", "ui/flow.css", "ui/flow.js",
  "ui/manage.css", "ui/manage-data.js", "ui/manage.js"
]) {
  copyFileSync(file, "dist/" + file);
}
