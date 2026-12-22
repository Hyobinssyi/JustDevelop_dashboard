BEGIN;
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE SCHEMA IF NOT EXISTS bandoche;
CREATE TABLE IF NOT EXISTS bandoche.demo_samples (
  measured_at timestamptz PRIMARY KEY,
  readings jsonb NOT NULL CHECK (jsonb_array_length(readings) = 4)
);
ALTER TABLE bandoche.demo_samples ENABLE ROW LEVEL SECURITY;
ALTER TABLE bandoche.demo_samples ADD COLUMN IF NOT EXISTS recovered boolean NOT NULL DEFAULT false;

-- 성공한 작업과 함께 다음 시각을 저장한다. 기존 이력의 빈칸은 소급 생성하지 않는다.
CREATE TABLE IF NOT EXISTS bandoche.sample_clock (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  next_at timestamptz NOT NULL
);
ALTER TABLE bandoche.sample_clock ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON bandoche.sample_clock FROM PUBLIC, anon, authenticated;
INSERT INTO bandoche.sample_clock (next_at)
VALUES (date_bin('30 seconds', now(), timestamptz 'epoch'))
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bandoche.tick_samples()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  slot timestamptz := date_bin('30 seconds', now(), timestamptz 'epoch');
  first_slot timestamptz;
BEGIN
  SELECT next_at INTO STRICT first_slot FROM bandoche.sample_clock WHERE singleton FOR UPDATE;
  IF first_slot > slot THEN RETURN; END IF;
  first_slot := greatest(first_slot, slot - interval '90 days' + interval '30 seconds');

  INSERT INTO bandoche.demo_samples (measured_at, readings, recovered)
  SELECT ts, jsonb_agg(jsonb_build_array(
      round((y + (random()*2-1)*0.9)::numeric, 1),
      round((t + (random()*2-1)*3.5)::numeric, 1)
    ) ORDER BY line), ts < slot
  FROM generate_series(first_slot, slot, interval '30 seconds') AS series(ts)
  CROSS JOIN (VALUES (1,99.1,68),(2,96.7,73),(3,95.7,82),(4,98.5,65)) AS centers(line,y,t)
  GROUP BY ts
  ON CONFLICT (measured_at) DO NOTHING;

  UPDATE bandoche.sample_clock SET next_at = slot + interval '30 seconds' WHERE singleton;
END;
$$;
REVOKE EXECUTE ON FUNCTION bandoche.tick_samples() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION bandoche.prune_samples()
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM bandoche.demo_samples WHERE measured_at <= now() - interval '90 days';
  DELETE FROM cron.job_run_details
  WHERE end_time <= now() - interval '7 days'
    AND jobid IN (SELECT jobid FROM cron.job
      WHERE jobname IN ('fabscope-samples','fabscope-cleanup') AND username = current_user);
END;
$$;
REVOKE EXECUTE ON FUNCTION bandoche.prune_samples() FROM PUBLIC, anon, authenticated;
SELECT bandoche.tick_samples();
SELECT cron.schedule('fabscope-samples','30 seconds','SELECT bandoche.tick_samples()');
-- 매일 한국 시간 03시 (UTC 18시)
SELECT cron.schedule('fabscope-cleanup','0 18 * * *','SELECT bandoche.prune_samples()');
COMMIT;
