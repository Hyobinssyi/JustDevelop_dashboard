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

// Only browser assets belong in the static deployment.
mkdirSync("dist/ui", {recursive: true});
for (const file of ["index.html", "style.css", "script.js", "ui/wafer.css", "ui/wafer-data.js", "ui/wafer.js", "ui/oxidation.js"]) {
  copyFileSync(file, "dist/" + file);
}
// LOT 추적 화면 (#22)
for (const file of ["ui/flow.css", "ui/flow.js"]) copyFileSync(file, "dist/" + file);
// 설비 관리 화면 (#9)
for (const file of ["ui/manage.css", "ui/manage-data.js", "ui/manage.js"]) copyFileSync(file, "dist/" + file);
