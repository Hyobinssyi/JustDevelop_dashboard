const TrendSignals = require("../ui/trend-signals");
const views = new Set(["processes", "equipment", "latest", "history", "alarms", "thresholds", "lots", "overview", "lot_routes"]);
const processNames = ["wafer", "oxidation", "implant", "photo", "etch", "deposition", "cmp", "metal"];
const allowed = new Set(["view", "process", "equipment_id", "from", "to", "limit", "lot_id"]);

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
  if (!views.has(view) || (["overview", "lot_routes"].includes(view) && Object.keys(query).some(key => key !== "view"))) return null;
  if (process !== undefined && !processNames.includes(process)) return null;
  if (equipment_id !== undefined && (view === "processes" || !/^[A-Za-z0-9_-]{1,64}$/.test(equipment_id))) return null;
  if (!["history", "alarms"].includes(view) && (query.from !== undefined || query.to !== undefined)) return null;
  if (!["history", "alarms", "lots"].includes(view) && query.limit !== undefined) return null;
  if (query.lot_id !== undefined && (!["lots", "history"].includes(view) || !/^[A-Za-z0-9_-]{1,64}$/.test(query.lot_id))) return null;
  if (!/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > 500) return null;

  const from = timestamp(query.from);
  const to = timestamp(query.to);
  if (Number.isNaN(from) || Number.isNaN(to) || (from !== null && to !== null && from >= to)) return null;
  return {
    view, process: process ?? null, equipment: equipment_id ?? null, limit: Number(limit),
    ...(["lots", "history"].includes(view) && {lot: query.lot_id ?? null}),
    from: from === null ? null : new Date(from), to: to === null ? null : new Date(to)
  };
}

const equipmentFilter = `
  ($1::text IS NULL OR e.process = $1)
  AND ($2::text IS NULL OR e.equipment_id = $2)`;

// 포토~CMP 열(#22)은 to_jsonb로 읽는다. 설치 SQL을 실행하기 전에도 기존 공정 조회가 실패하지 않는다.
const flowColumns = ["exposure_mj_cm2", "cd_nm", "rf_power_w", "etch_depth_nm", "chamber_temp_c",
  "film_thickness_nm", "remaining_thickness_nm", "barrier_thickness_nm", "copper_current_a",
  "wiring_resistance_ohm", "open_count", "short_count",
  "implant_dose_e15_cm2", "implant_energy_kev", "sheet_resistance_ohm_sq", "implant_depth_nm"].map((name) => `(to_jsonb(m)->>'${name}')::float8 AS ${name}`).join(", ");

// 판정 이력은 조회 시점의 최신 기준 대신 측정 당시 저장한 버전을 사용한다.
const measurementDetails = `
  SELECT e.process, m.measurement_id, m.equipment_id, m.run_id, m.measured_at, m.stage,
         m.recovered, m.wafer_id, m.wire_speed_m_s, m.feed_mm_min, m.polish_pressure_kpa,
         m.points_um::float8[], m.thickness_um::float8, m.ttv_um::float8, m.furnace_temp_c, m.elapsed_s,
         m.gas_flow_slm, m.oxide_thickness_nm::float8, m.nonuniformity_pct::float8, ${flowColumns}, r.batch_id, r.method,
         r.started_at, r.ended_at, w.position, coalesce(w.lot_id, r.lot_id) AS lot_id,
         (to_jsonb(r)->>'layer_no')::int AS layer_no, (to_jsonb(r)->>'total_layers')::int AS total_layers,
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

const alarmDetails = (clock = "now()") => `SELECT e.process, l.alarm_id, l.equipment_id, l.metric, l.method, l.position,
      l.opened_at, l.acknowledged_at, l.cleared_at, last_state.level, last_state.value::float8, last_state.measured_at,
      last_state.threshold_id, last_state.unit, last_state.version
    FROM bandoche.alarms l JOIN bandoche.equipment e USING (equipment_id)
    LEFT JOIN LATERAL (
      SELECT a.level, a.value, m.measured_at, t.threshold_id, t.unit, t.version
      FROM bandoche.assessments a JOIN bandoche.measurements m USING (measurement_id)
      JOIN bandoche.thresholds t USING (threshold_id)
      WHERE a.alarm_id = l.alarm_id AND a.level IN ('warning','danger') AND m.measured_at <= ${clock}
      ORDER BY m.measured_at DESC, m.measurement_id DESC LIMIT 1
    ) last_state ON true`;

// The overview and LOT detail share the same recorded decisions and inspection values.
function lotQuery(windowed = false) {
  const clock = windowed ? "coalesce($1::timestamptz, now())" : "now()";
  const limit = windowed ? "" : " LIMIT $3";
  return `WITH recent AS (
      SELECT r.lot_id, min(r.started_at) AS started_at
      FROM bandoche.process_runs r JOIN bandoche.equipment e USING (equipment_id)
      WHERE e.process = 'wafer' AND r.lot_id IS NOT NULL AND r.started_at <= ${clock}
        ${windowed ? `AND r.started_at >= ${clock} - interval '24 hours 30 minutes'` :
          "AND ($1::text IS NULL OR $1 = 'wafer') AND ($2::text IS NULL OR $2 = 'INS-01') AND ($4::text IS NULL OR r.lot_id = $4)"}
      GROUP BY r.lot_id ORDER BY min(r.started_at) DESC${limit}
    ), wafer_lots AS (
      -- 위험 웨이퍼는 빼고, 30분 구간이 끝났을 때 통과가 3장 미만이면 LOT를 중지한다.
      SELECT 'wafer'::text AS process, l.lot_id, l.started_at, 'INS-01'::text AS equipment_id,
             NULL::text AS batch_id, NULL::text AS method, s.wafers, s.passed,
             CASE WHEN date_bin('30 minutes', l.started_at, timestamptz 'epoch') + interval '30 minutes' > ${clock} THEN 'running'
                  WHEN s.passed >= 3 THEN 'passed'
                  WHEN s.pending > 0 THEN 'hold' ELSE 'stopped' END AS status,
             s.last_at, s.thickness_um, s.ttv_um, NULL::float8 AS max_temp_c, NULL::float8 AS middle_nm,
             NULL::float8 AS nonuniformity_pct, d.items AS reasons, NULL::json AS inspection,
             NULL::int AS layer_no, NULL::int AS total_layers, NULL::text AS run_id, NULL::json AS inspections
      FROM recent l
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS wafers, (count(*) FILTER (WHERE i.passed))::int AS passed,
               (count(*) FILTER (WHERE i.pending))::int AS pending, max(i.measured_at) AS last_at,
               round(avg(i.thickness_um), 2)::float8 AS thickness_um, max(i.ttv_um)::float8 AS ttv_um
        FROM (
          SELECT m.wafer_id, m.measured_at, m.thickness_um, m.ttv_um,
                 count(a.level) > 0 AND bool_and(a.level IN ('normal','warning')) AS passed,
                 count(a.level) = 0 OR bool_or(a.level = 'pending') AS pending
          FROM bandoche.run_wafers w
          JOIN bandoche.measurements m ON m.run_id = w.run_id AND m.wafer_id = w.wafer_id AND m.stage = 'inspect'
          LEFT JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id
          WHERE w.lot_id = l.lot_id AND m.measured_at <= ${clock}
          GROUP BY m.measurement_id
        ) i
      ) s
      CROSS JOIN LATERAL (
        SELECT json_agg(x ORDER BY x.measured_at, x.metric) AS items FROM (
          SELECT DISTINCT ON (t.metric) t.metric, NULL::text AS position, m.measured_at, a.value::float8 AS value,
                 t.unit, t.limit_unit, t.target::float8, t.warning_limit::float8, t.version
          FROM bandoche.run_wafers w
          JOIN bandoche.measurements m ON m.run_id = w.run_id AND m.wafer_id = w.wafer_id AND m.stage = 'inspect'
          JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id AND a.level = 'danger'
          JOIN bandoche.thresholds t USING (threshold_id)
          WHERE w.lot_id = l.lot_id AND m.measured_at <= ${clock}
          ORDER BY t.metric, m.measured_at
        ) x
      ) d
    ), runs AS (
      SELECT r.run_id, r.equipment_id, r.batch_id, r.method, r.started_at,
             min(w.lot_id) AS lot_id, count(*)::int AS wafers
      FROM bandoche.process_runs r
      JOIN bandoche.equipment e USING (equipment_id)
      JOIN bandoche.run_wafers w USING (run_id)
      WHERE e.process = 'oxidation' AND r.started_at <= ${clock}
        ${windowed ? `AND r.started_at >= ${clock} - interval '24 hours 10 minutes'` :
          "AND ($1::text IS NULL OR $1 = 'oxidation') AND ($2::text IS NULL OR r.equipment_id = $2) AND ($4::text IS NULL OR w.lot_id = $4)"}
      GROUP BY r.run_id
      ORDER BY r.started_at DESC, r.run_id DESC${limit}
    ), oxidation_lots AS (
      -- 위험 판정이 하나라도 있으면 그 LOT는 산화에서 중지한다.
      SELECT 'oxidation'::text AS process, r.lot_id, r.started_at, r.equipment_id, r.batch_id, r.method,
             r.wafers, NULL::int AS passed,
             CASE WHEN d.items IS NOT NULL THEN 'stopped'
                  WHEN v.nonuniformity_pct IS NULL THEN 'running'
                  WHEN v.pending THEN 'hold' ELSE 'passed' END AS status,
             v.last_at, NULL::float8 AS thickness_um, NULL::float8 AS ttv_um, v.max_temp_c, v.middle_nm,
             v.nonuniformity_pct, d.items AS reasons, NULL::json AS inspection,
             NULL::int AS layer_no, NULL::int AS total_layers, NULL::text AS run_id, NULL::json AS inspections
      FROM runs r
      CROSS JOIN LATERAL (
        SELECT max(m.measured_at) AS last_at,
               max(m.furnace_temp_c) FILTER (WHERE m.stage = 'hold')::numeric(8,1)::float8 AS max_temp_c,
               max(m.oxide_thickness_nm) FILTER (WHERE w.position = 'middle')::float8 AS middle_nm,
               max(m.nonuniformity_pct)::float8 AS nonuniformity_pct,
               coalesce(bool_or(a.level = 'pending'), false) AS pending
        FROM bandoche.measurements m
        LEFT JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
        LEFT JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id
        WHERE m.run_id = r.run_id AND m.measured_at <= ${clock}
      ) v
      CROSS JOIN LATERAL (
        SELECT json_agg(x ORDER BY x.measured_at, x.metric) AS items FROM (
          SELECT DISTINCT ON (t.metric, w.position) t.metric, w.position, m.measured_at, a.value::float8 AS value,
                 t.unit, t.limit_unit, t.target::float8, t.warning_limit::float8, t.version
          FROM bandoche.measurements m
          JOIN bandoche.assessments a ON a.measurement_id = m.measurement_id AND a.level = 'danger'
          JOIN bandoche.thresholds t USING (threshold_id)
          LEFT JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
          WHERE m.run_id = r.run_id AND m.measured_at <= ${clock}
          ORDER BY t.metric, w.position, m.measured_at
        ) x
      ) d
    ), flow_lots AS (
      SELECT CASE WHEN r.equipment_id = 'CU-01' THEN 'metal_fill' ELSE e.process END AS process,
             r.lot_id, r.started_at, r.equipment_id, NULL::text AS batch_id, NULL::text AS method,
             (SELECT count(*)::int FROM bandoche.run_wafers w WHERE w.run_id = r.run_id) AS wafers, NULL::int AS passed,
             CASE WHEN i.reasons IS NOT NULL THEN 'stopped'
                  WHEN i.inspections->0->>'level' IN ('normal','warning') THEN 'passed'
                  WHEN r.equipment_id = 'CU-01' AND r.ended_at <= ${clock} THEN 'passed'
                  WHEN r.ended_at <= ${clock} THEN 'hold' ELSE 'running' END AS status,
             (SELECT max(m.measured_at) FROM bandoche.measurements m
              WHERE m.run_id = r.run_id AND m.measured_at <= ${clock}) AS last_at,
             NULL::float8 AS thickness_um, NULL::float8 AS ttv_um, NULL::float8 AS max_temp_c,
             NULL::float8 AS middle_nm, NULL::float8 AS nonuniformity_pct,
             i.reasons, (i.inspections->0) AS inspection,
             (to_jsonb(r)->>'layer_no')::int AS layer_no, (to_jsonb(r)->>'total_layers')::int AS total_layers,
             r.run_id::text, i.inspections
      FROM bandoche.process_runs r
      JOIN bandoche.equipment e USING (equipment_id)
      CROSS JOIN LATERAL (
        SELECT json_agg(to_jsonb(x) - 'priority' ORDER BY x.priority, x.metric) AS inspections,
               json_agg(to_jsonb(x) - 'priority' ORDER BY x.metric) FILTER (WHERE x.level = 'danger') AS reasons
        FROM (
          SELECT t.metric, NULL::text AS position, m.measured_at, a.value::float8 AS value, a.level, t.unit, t.limit_unit,
                 t.target::float8, t.normal_limit::float8, t.warning_limit::float8, t.version,
                 array_position(ARRAY['danger','pending','warning','normal'], a.level) AS priority
          FROM bandoche.measurements m
          JOIN bandoche.assessments a USING (measurement_id)
          JOIN bandoche.thresholds t USING (threshold_id)
          WHERE m.run_id = r.run_id AND m.stage = 'measure' AND m.measured_at <= ${clock}
        ) x
      ) i
      WHERE e.process IN ('implant','photo','etch','deposition','cmp','metal') AND r.started_at <= ${clock}
        ${windowed ? `AND r.started_at >= ${clock} - interval '24 hours 5 minutes'` :
          "AND ($1::text IS NULL OR e.process = $1) AND ($2::text IS NULL OR r.equipment_id = $2) AND ($4::text IS NULL OR r.lot_id = $4)"}
      ORDER BY r.started_at DESC, r.run_id DESC${limit}
    ), lot_rows AS (
    SELECT u.*, CASE WHEN u.status <> 'stopped' THEN NULL
                     WHEN u.process = 'wafer' THEN u.last_at
                     ELSE (u.reasons->0->>'measured_at')::timestamptz END AS stopped_at
    FROM (SELECT * FROM wafer_lots UNION ALL SELECT * FROM oxidation_lots
          UNION ALL SELECT * FROM flow_lots) u
    )`;
}

const overviewQuery = `
  ${lotQuery(true)}, reporting_window AS (
    SELECT coalesce($1::timestamptz, now()) AS as_of
  ), decided AS (
    SELECT process, lot_id, status, inspection, layer_no, total_layers,
           CASE WHEN process = 'wafer'
                THEN date_bin('30 minutes', started_at, timestamptz 'epoch') + interval '30 minutes'
                ELSE coalesce(stopped_at, (inspection->>'measured_at')::timestamptz, last_at) END AS decided_at
    FROM lot_rows
    WHERE process <> 'metal_fill' AND (status = 'stopped' OR
      (status = 'passed' AND (layer_no IS NULL OR layer_no = total_layers)))
  ), alarm_history AS (
    ${alarmDetails("(SELECT as_of FROM reporting_window)")}
    WHERE l.opened_at <= (SELECT as_of FROM reporting_window)
      AND (l.cleared_at IS NULL OR l.cleared_at > (SELECT as_of FROM reporting_window) - interval '24 hours')
  )
  SELECT as_of, as_of - interval '24 hours' AS from_at,
         ARRAY(SELECT to_jsonb(d) FROM decided d
               WHERE d.decided_at > as_of - interval '24 hours' AND d.decided_at <= as_of
               ORDER BY d.decided_at, d.process, d.lot_id) AS lots,
         ARRAY(SELECT to_jsonb(a) FROM alarm_history a ORDER BY a.opened_at DESC, a.alarm_id DESC) AS alarms
  FROM reporting_window`;

const queries = {
  processes: `SELECT process, name FROM bandoche.processes
    WHERE $1::text IS NULL OR process = $1 ORDER BY array_position(ARRAY['${processNames.join("','")}'], process)`,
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
      JOIN bandoche.process_runs r ON r.run_id = m.run_id
      LEFT JOIN bandoche.run_wafers w ON w.run_id = m.run_id AND w.wafer_id = m.wafer_id
      WHERE ${equipmentFilter} AND ($6::text IS NULL OR coalesce(w.lot_id, r.lot_id) = $6)
        AND ($3::timestamptz IS NULL OR m.measured_at >= $3)
        AND ($4::timestamptz IS NULL OR m.measured_at < $4)
        AND m.measured_at <= now()
      ORDER BY m.measured_at DESC, m.measurement_id DESC LIMIT $5
    )
    ${measurementDetails} ORDER BY m.measured_at DESC, m.measurement_id DESC`,
  alarms: `${alarmDetails()}
    WHERE ${equipmentFilter}
      AND ($3::timestamptz IS NULL OR l.opened_at >= $3)
      AND ($4::timestamptz IS NULL OR l.opened_at < $4)
    ORDER BY l.opened_at DESC, l.alarm_id DESC LIMIT $5`,
  lots: `${lotQuery()}
    SELECT * FROM lot_rows ORDER BY started_at DESC, process LIMIT $3`
};



async function readOverview(db, asOf = null) {
  const {rows} = await db.query(overviewQuery, [asOf]);
  return rows;
}

async function readLotRoutes(db) {
  const configs = [
    {process:"metal", table:"metal_flow_config", total_layers:3},
    {process:"implant", table:"implant_flow_config"}
  ];
  const routes = await Promise.all(configs.map(async ({table, ...route}) => {
    try {
      const {rows} = await db.query(`SELECT first_lot_at FROM bandoche.${table}`);
      return rows[0] ? {...route, first_lot_at:rows[0].first_lot_at} : null;
    } catch (error) {
      // Rolling deployments can have the earlier schema or the earlier server grants.
      if (["42P01", "42501"].includes(error.code)) return null;
      throw error;
    }
  }));
  return routes.filter(Boolean);
}

async function readProcessData(db, { view, process, equipment, from, to, limit, lot }) {
  if (view === "overview") return readOverview(db);
  if (view === "lot_routes") return readLotRoutes(db);
  const args = [process];
  if (view !== "processes") args.push(equipment);
  if (view === "history" || view === "alarms") args.push(from, to, limit);
  if (view === "lots") args.push(limit, lot);
  if (view === "history") args.push(lot);
  const { rows } = await db.query(queries[view], args);
  // 추세는 이번 조회에 포함된 증착 검사만 비교한다. 판정과 LOT 상태는 DB 원본을 유지한다.
  if (view === "lots" && !lot && (!process || process === "deposition")) {
    const deposition = rows.filter(row => row.process === "deposition");
    const signals = TrendSignals.detect(deposition);
    let i = 0;
    return rows.map(row => row.process === "deposition" ? {...row, trend_signal: signals[i++]} : row);
  }
  return rows;
}

module.exports = { parseQuery, readOverview, readProcessData };
