function parseWaferQuery(query) {
  const {view = "trace", wafer_id} = query;
  if (view !== "trace" || Object.keys(query).some(k => !["view","wafer_id"].includes(k))) return null;
  if (typeof wafer_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(wafer_id)) return null;
  return {view, wafer_id};
}

// 절단과 연마는 웨이퍼 번호가 측정 행이 아닌 작업 투입 목록에 있다.
async function readWaferData(db, options) {
  const {rows} = await db.query(`
    SELECT w.wafer_id, w.lot_id, m.run_id, m.measurement_id, m.equipment_id,
           m.measured_at, m.stage, m.recovered, m.wire_speed_m_s, m.feed_mm_min,
           m.polish_pressure_kpa, m.points_um::float8[], m.thickness_um::float8, m.ttv_um::float8
    FROM bandoche.run_wafers w
    JOIN bandoche.measurements m USING (run_id)
    JOIN bandoche.equipment e ON e.equipment_id = m.equipment_id
    WHERE w.wafer_id = $1 AND e.process = 'wafer' AND m.measured_at <= now()
      AND (m.stage IN ('cut','polish') OR (m.stage = 'inspect' AND m.wafer_id = w.wafer_id))
    ORDER BY m.measured_at, m.measurement_id
  `, [options.wafer_id]);
  return rows;
}

module.exports = {parseWaferQuery, readWaferData};
