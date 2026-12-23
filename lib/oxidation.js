// 산화 설비·기준값 조회와 저장 (#13). 판정(#11)은 DB의 bandoche.assess_oxidation이 한다.
const METRICS = ["oxide_thickness_nm", "furnace_temp_c", "nonuniformity_pct"];
const METHODS = ["dry", "wet"];

const text = (value) => (typeof value === "string" ? value.trim() : "");
const number = (value) =>
  (value !== null && value !== "" && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null);

// 잘못된 저장 요청이면 null이다.
function parseSave(body) {
  const equipment_id = text(body?.equipment_id);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(equipment_id)) return null;

  if (body.type === "equipment") {
    const name = text(body.name);
    const description = text(body.description);
    if (!name || name.length > 50 || description.length > 300) return null;
    return { type: "equipment", equipment_id, name, description };
  }
  if (body.type !== "criteria") return null;

  const { metric, method } = body;
  const changed_by = text(body.changed_by);
  const reason = text(body.reason);
  const normal_limit = number(body.normal_limit);
  const warning_limit = number(body.warning_limit);
  if (!METRICS.includes(metric) || !METHODS.includes(method)) return null;
  if (!changed_by || !reason || changed_by.length > 50 || reason.length > 200) return null;
  if (normal_limit === null || warning_limit === null || !(normal_limit >= 0 && normal_limit < warning_limit)) return null;
  const target = metric === "nonuniformity_pct" ? null : number(body.target);
  if (metric !== "nonuniformity_pct" && !(target > 0)) return null;
  return { type: "criteria", equipment_id, metric, method, target, normal_limit, warning_limit, changed_by, reason };
}

async function readOxidation(db) {
  const [equipment, criteria] = await Promise.all([
    db.query(`SELECT equipment_id, name, description FROM bandoche.equipment
      WHERE process = 'oxidation' ORDER BY equipment_id`),
    db.query(`SELECT DISTINCT ON (t.equipment_id, t.method, t.metric) t.equipment_id, t.method, t.metric,
        t.unit, t.limit_unit, t.target::float8, t.normal_limit::float8, t.warning_limit::float8,
        t.version, t.changed_by, t.reason
      FROM bandoche.thresholds t JOIN bandoche.equipment e USING (equipment_id)
      WHERE e.process = 'oxidation'
      ORDER BY t.equipment_id, t.method, t.metric, t.effective_from DESC`),
  ]);
  return { equipment: equipment.rows, criteria: criteria.rows };
}

// 테이블에 직접 쓰지 않고 DB 함수만 호출한다.
async function saveOxidation(db, input) {
  if (input.type === "equipment") {
    const { rows } = await db.query("SELECT bandoche.save_oxidation_equipment($1, $2, $3) AS saved",
      [input.equipment_id, input.name, input.description]);
    return { saved: rows[0].saved };
  }
  const { rows } = await db.query(
    "SELECT bandoche.save_oxidation_threshold($1, $2, $3, $4, $5, $6, $7, $8) AS version",
    [input.equipment_id, input.metric, input.method, input.target, input.normal_limit, input.warning_limit,
      input.changed_by, input.reason]);
  return { version: rows[0].version };
}

module.exports = { parseSave, readOxidation, saveOxidation };
