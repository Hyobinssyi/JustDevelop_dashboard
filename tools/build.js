const { mkdirSync, copyFileSync } = require("node:fs");
const { openDatabase, readSamples } = require("../lib/database");

async function checkDatabase() {
  // Stop a bad configuration before it can replace the current production build.
  if (!process.env.DATABASE_URL) return;
  const db = openDatabase(process.env.DATABASE_URL);
  try {
    const data = await readSamples(db);
    if (data.length === 0) throw new Error("Invalid sample window");
  } finally {
    await db.end();
  }
}

checkDatabase().catch(() => {
  console.error("Database check failed. Check the production DATABASE_URL and table permissions.");
  process.exitCode = 1;
});

// Only these files belong in the static deployment.
mkdirSync("dist", {recursive: true});
for (const file of ["index.html", "style.css", "script.js", "wafer.html", "wafer.css", "wafer.js", "wafer-data.js"]) {
  copyFileSync(file, "dist/" + file);
}
