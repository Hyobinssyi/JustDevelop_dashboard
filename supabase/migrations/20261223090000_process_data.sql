BEGIN;
CREATE SCHEMA IF NOT EXISTS bandoche;

CREATE TABLE bandoche.processes (
  process text PRIMARY KEY,
  name text NOT NULL
);

CREATE TABLE bandoche.equipment (
  equipment_id text PRIMARY KEY,
  process text NOT NULL REFERENCES bandoche.processes,
  name text NOT NULL
);

INSERT INTO bandoche.processes VALUES ('wafer','웨이퍼 제조'), ('oxidation','산화');
INSERT INTO bandoche.equipment VALUES
  ('SAW-01','wafer','절단기'),
  ('POL-01','wafer','연마기'),
  ('INS-01','wafer','두께 검사기'),
  ('FUR-01','oxidation','확산로');

-- 한 설비에서 진행한 한 작업. 산화 조건은 배치 시작 시각을 기준으로 조회한다.
CREATE TABLE bandoche.process_runs (
  run_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  equipment_id text NOT NULL REFERENCES bandoche.equipment,
  lot_id text,
  batch_id text UNIQUE,
  method text CHECK (method IN ('dry','wet')),
  started_at timestamptz NOT NULL,
  ended_at timestamptz CHECK (ended_at >= started_at),
  UNIQUE (run_id, equipment_id),
  CHECK ((lot_id IS NOT NULL AND batch_id IS NULL AND method IS NULL)
      OR (lot_id IS NULL AND batch_id IS NOT NULL AND method IS NOT NULL))
);

-- 같은 웨이퍼 번호로 절단, 연마, 검사 및 산화 투입 이력을 연결한다.
CREATE TABLE bandoche.run_wafers (
  run_id bigint NOT NULL REFERENCES bandoche.process_runs,
  wafer_id text NOT NULL,
  lot_id text NOT NULL,
  position text CHECK (position IN ('inlet','middle','outlet')),
  PRIMARY KEY (run_id, wafer_id),
  UNIQUE (run_id, position)
);

-- 30초마다 가동 단계의 값만 한 행에 기록한다. 검사 결과는 완료 시 별도 행으로 남긴다.
CREATE TABLE bandoche.measurements (
  measurement_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id bigint NOT NULL,
  equipment_id text NOT NULL,
  measured_at timestamptz NOT NULL,
  stage text NOT NULL CHECK (stage IN ('cut','polish','inspect','heat','hold','cool','oxide','uniformity')),
  recovered boolean NOT NULL DEFAULT false,
  wafer_id text,
  wire_speed_m_s real,
  feed_mm_min real,
  polish_pressure_kpa real,
  points_um numeric[] CHECK (array_ndims(points_um) = 1 AND cardinality(points_um) = 5),
  thickness_um numeric,
  ttv_um numeric,
  furnace_temp_c real,
  elapsed_s integer CHECK (elapsed_s >= 0),
  gas_flow_slm real,
  oxide_thickness_nm numeric,
  nonuniformity_pct numeric,
  FOREIGN KEY (run_id, equipment_id) REFERENCES bandoche.process_runs (run_id, equipment_id),
  FOREIGN KEY (run_id, wafer_id) REFERENCES bandoche.run_wafers (run_id, wafer_id),
  CHECK ((stage IN ('inspect','oxide')) = (wafer_id IS NOT NULL)),
  UNIQUE NULLS NOT DISTINCT (equipment_id, measured_at, stage, wafer_id)
);
CREATE UNIQUE INDEX wafer_inspection_once ON bandoche.measurements (wafer_id) WHERE stage = 'inspect';
CREATE UNIQUE INDEX oxide_inspection_once ON bandoche.measurements (run_id, wafer_id) WHERE stage = 'oxide';
CREATE UNIQUE INDEX batch_uniformity_once ON bandoche.measurements (run_id) WHERE stage = 'uniformity';

CREATE TABLE bandoche.thresholds (
  threshold_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  equipment_id text NOT NULL REFERENCES bandoche.equipment,
  metric text NOT NULL,
  method text CHECK (method IN ('dry','wet')),
  unit text NOT NULL,
  limit_unit text NOT NULL,
  target numeric CHECK (target > 0),
  normal_limit numeric NOT NULL CHECK (normal_limit >= 0),
  warning_limit numeric NOT NULL CHECK (warning_limit > normal_limit),
  version integer NOT NULL CHECK (version > 0),
  effective_from timestamptz NOT NULL,
  changed_by text NOT NULL,
  reason text NOT NULL,
  UNIQUE NULLS NOT DISTINCT (equipment_id, metric, method, version),
  UNIQUE NULLS NOT DISTINCT (equipment_id, metric, method, effective_from)
);

-- 알람은 작업이 바뀌어도 유지한다. 개별 검사 결과는 당시 기준 버전과 함께 저장한다.
CREATE TABLE bandoche.alarms (
  alarm_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  equipment_id text NOT NULL REFERENCES bandoche.equipment,
  metric text NOT NULL,
  method text CHECK (method IN ('dry','wet')),
  position text CHECK (position IN ('inlet','middle','outlet')),
  opened_at timestamptz NOT NULL,
  acknowledged_at timestamptz CHECK (acknowledged_at >= opened_at),
  cleared_at timestamptz CHECK (cleared_at >= opened_at)
);
CREATE UNIQUE INDEX one_active_alarm ON bandoche.alarms
  (equipment_id, metric, method, position) NULLS NOT DISTINCT WHERE cleared_at IS NULL;
CREATE INDEX alarm_history ON bandoche.alarms (equipment_id, opened_at DESC);

CREATE TABLE bandoche.assessments (
  measurement_id bigint NOT NULL REFERENCES bandoche.measurements ON DELETE CASCADE,
  threshold_id bigint NOT NULL REFERENCES bandoche.thresholds,
  level text NOT NULL CHECK (level IN ('normal','warning','danger','pending')),
  value numeric,
  alarm_id bigint REFERENCES bandoche.alarms,
  PRIMARY KEY (measurement_id, threshold_id)
);
CREATE INDEX alarm_assessments ON bandoche.assessments (alarm_id) WHERE alarm_id IS NOT NULL;

-- 운영 및 README의 신규 설치 계정에 존재하는 경우에만 조회 권한을 부여한다.
DO $$
DECLARE
  relation text;
  reader text;
BEGIN
  FOREACH relation IN ARRAY ARRAY['processes','equipment','process_runs','run_wafers',
                                  'measurements','thresholds','alarms','assessments'] LOOP
    EXECUTE format('ALTER TABLE bandoche.%I ENABLE ROW LEVEL SECURITY', relation);
    EXECUTE format('REVOKE ALL ON bandoche.%I FROM PUBLIC, anon, authenticated', relation);
    FOR reader IN SELECT rolname FROM pg_roles WHERE rolname IN ('fabscope_dashboard','bandoche_app') LOOP
      EXECUTE format('GRANT USAGE ON SCHEMA bandoche TO %I', reader);
      EXECUTE format('GRANT SELECT ON bandoche.%I TO %I', relation, reader);
      EXECUTE format('CREATE POLICY %I ON bandoche.%I FOR SELECT TO %I USING (true)',
                     reader || '_select', relation, reader);
    END LOOP;
  END LOOP;
END $$;
COMMIT;
