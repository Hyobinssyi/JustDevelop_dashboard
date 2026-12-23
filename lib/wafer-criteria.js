// 화면과 같은 규칙으로 다시 검사한다. 화면을 거치지 않은 요청도 같은 기준으로 거른다.
const { validate } = require("../ui/manage-data");

function parseCriteria(body) {
  if (body?.equipment_id !== "INS-01") return null;
  const { values } = validate(body);
  return values && { equipment_id: body.equipment_id, ...values };
}

// 테이블에 직접 쓰지 않고 DB 함수만 호출한다.
async function saveCriteria(db, input) {
  const { rows } = await db.query("SELECT bandoche.save_wafer_threshold($1, $2, $3, $4, $5, $6, $7) AS version",
    [input.equipment_id, input.metric, input.target, input.normal_limit, input.warning_limit,
      input.changed_by, input.reason]);
  return rows[0].version;
}

module.exports = { parseCriteria, saveCriteria };
