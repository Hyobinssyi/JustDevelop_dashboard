const views = new Set(["processes", "equipment", "latest", "history", "alarms", "thresholds"]);
const allowed = new Set(["view", "process", "equipment_id", "from", "to", "limit"]);

// 시간대가 빠진 값은 브라우저와 서버에서 다른 시각으로 해석될 수 있다.
function timestamp(value) {
  if (value === undefined) return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) return NaN;
  const day = new Date(value.slice(0, 10));
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.slice(0, 10)) return NaN;
  return Date.parse(value);
}

function parseQuery(query) {
  for (const [key, value] of Object.entries(query)) {
    if (!allowed.has(key) || typeof value !== "string") return null;
  }
  const { view = "processes", process, equipment_id, limit = "100" } = query;
  if (!views.has(view)) return null;
  if (process !== undefined && !["wafer", "oxidation"].includes(process)) return null;
  if (equipment_id !== undefined && (view === "processes" || !/^[A-Za-z0-9_-]{1,64}$/.test(equipment_id))) return null;
  if (!["history", "alarms"].includes(view) && (query.from !== undefined || query.to !== undefined || query.limit !== undefined)) return null;
  if (!/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 500) return null;

  const from = timestamp(query.from);
  const to = timestamp(query.to);
  if (Number.isNaN(from) || Number.isNaN(to) || (from !== null && to !== null && from >= to)) return null;
  return {
    view, process: process ?? null, equipment: equipment_id ?? null, limit: Number(limit),
    from: from === null ? null : new Date(from), to: to === null ? null : new Date(to)
  };
}

const equipmentFilter = `
  ($1::text IS NULL OR e.process = $1)
  AND ($2::text IS NULL OR e.equipment_id = $2)`;

// 판정 이력은 조회 시점의 최신 기준 대신 측정 당시 저장한 버전을 사용한다.
const measurementDetails = `
  SELECT e.process, m.measurement_id, m.equipment_id, m.run_id, m.measured_at, m.stage,
         m.recovered, m.wafer_id, m.wire_speed_m_s, m.feed_mm_min, m.polish_pressure_kpa,
         m.points_um::float8[], m.thickness_um::float8, m.ttv_um::float8, m.furnace_temp_c, m.elapsed_s,
         m.gas_flow_slm, m.oxide_thickness_nm::float8, m.nonuniformity_pct::float8, r.batch_id, r.method,
         r.started_at, r.ended_at, w.position, coalesce(w.lot_id, r.lot_id) AS lot_id,
         ARRAY(
           SELECT json_build_object('metric', t.metric, 'version', t.version,
                    'threshold_id', t.threshold_id::text, 'level', a.level,
                    'value', a.value, 'unit', t.unit, 'alarm_id', a.alarm_id::text)
           FROM bandoche.assessments a JOIN bandoche.thresholds t USING (threshold_id)
           WHERE a.measurement_id = m.measurement_id ORDER BY t.metric
         ) AS assessments
  FROM selected m
  JOIN bandoche.equipment e ON e.equipment_id = m.equipment_id
  JOIN bandoche.process_runs r ON r.run_id = m.run_id
  LEFT JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id`;

const queries = {
  processes: `SELECT process, name FROM bandoche.processes
    WHERE $1::text IS NULL OR process = $1 ORDER BY process DESC`,
  equipment: `SELECT e.process, e.equipment_id, e.name
    FROM bandoche.equipment e WHERE ${equipmentFilter} ORDER BY e.equipment_id`,
  thresholds: `SELECT e.process, t.threshold_id, t.equipment_id, t.metric, t.method,
      t.unit, t.limit_unit, t.target::float8, t.normal_limit::float8, t.warning_limit::float8, t.version, t.effective_from
    FROM bandoche.thresholds t JOIN bandoche.equipment e USING (equipment_id)
    WHERE ${equipmentFilter}
    ORDER BY t.equipment_id, t.metric, t.method, t.effective_from DESC`,
  latest: `WITH selected AS (
      SELECT recent.* FROM bandoche.equipment e
      CROSS JOIN LATERAL (
        SELECT * FROM bandoche.measurements
        WHERE equipment_id = e.equipment_id AND measured_at <= now()
        ORDER BY measured_at DESC, measurement_id DESC LIMIT 1
      ) recent WHERE ${equipmentFilter}
    )
    ${measurementDetails} ORDER BY m.equipment_id`,
  history: `WITH selected AS (
      SELECT m.* FROM bandoche.measurements m JOIN bandoche.equipment e USING (equipment_id)
      WHERE ${equipmentFilter}
        AND ($3::timestamptz IS NULL OR m.measured_at >= $3)
        AND ($4::timestamptz IS NULL OR m.measured_at < $4)
        AND m.measured_at <= now()
      ORDER BY m.measured_at DESC, m.measurement_id DESC LIMIT $5
    )
    ${measurementDetails} ORDER BY m.measured_at DESC, m.measurement_id DESC`,
  alarms: `SELECT e.process, l.alarm_id, l.equipment_id, l.metric, l.method, l.position,
      l.opened_at, l.acknowledged_at, l.cleared_at, last_state.level, last_state.value::float8, last_state.measured_at,
      last_state.threshold_id, last_state.unit, last_state.version
    FROM bandoche.alarms l JOIN bandoche.equipment e USING (equipment_id)
    LEFT JOIN LATERAL (
      SELECT a.level, a.value, m.measured_at, t.threshold_id, t.unit, t.version
      FROM bandoche.assessments a JOIN bandoche.measurements m USING (measurement_id)
      JOIN bandoche.thresholds t USING (threshold_id)
      WHERE a.alarm_id = l.alarm_id AND a.level IN ('warning','danger')
      ORDER BY m.measured_at DESC, m.measurement_id DESC LIMIT 1
    ) last_state ON true
    WHERE ${equipmentFilter}
      AND ($3::timestamptz IS NULL OR l.opened_at >= $3)
      AND ($4::timestamptz IS NULL OR l.opened_at < $4)
    ORDER BY l.opened_at DESC, l.alarm_id DESC LIMIT $5`
};

async function readProcessData(db, { view, process, equipment, from, to, limit }) {
  const args = [process];
  if (view !== "processes") args.push(equipment);
  if (view === "history" || view === "alarms") args.push(from, to, limit);
  const { rows } = await db.query(queries[view], args);
  return rows;
}

module.exports = { parseQuery, readProcessData };
