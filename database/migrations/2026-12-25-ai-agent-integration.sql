-- ====================================================================
-- MIGRATION: AI AGENT INTEGRATION (IT Internship Opportunity Hunter)
-- Bersifat idempoten dan tidak mengubah/menghapus data manual existing.
-- ====================================================================

ALTER TABLE jobs
  ADD COLUMN IF NOT EXISTS source_type VARCHAR(20) NOT NULL DEFAULT 'COMMUNITY',
  ADD COLUMN IF NOT EXISTS source_platform VARCHAR(100),
  ADD COLUMN IF NOT EXISTS source_url VARCHAR(500),
  ADD COLUMN IF NOT EXISTS external_id VARCHAR(255),
  ADD COLUMN IF NOT EXISTS country VARCHAR(100),
  ADD COLUMN IF NOT EXISTS compensation VARCHAR(200),
  ADD COLUMN IF NOT EXISTS eligibility_note TEXT,
  ADD COLUMN IF NOT EXISTS verification_status VARCHAR(30) NOT NULL DEFAULT 'VERIFIED',
  ADD COLUMN IF NOT EXISTS fit_score SMALLINT,
  ADD COLUMN IF NOT EXISTS discovered_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMP WITH TIME ZONE,
  ADD COLUMN IF NOT EXISTS is_deadline_estimated BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'jobs'::regclass AND conname = 'jobs_source_type_check'
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_source_type_check
      CHECK (source_type IN ('COMMUNITY', 'AI_AGENT'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'jobs'::regclass AND conname = 'jobs_verification_status_check'
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_verification_status_check
      CHECK (verification_status IN ('VERIFIED', 'NEEDS_REVIEW', 'UNVERIFIED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'jobs'::regclass AND conname = 'jobs_fit_score_check'
  ) THEN
    ALTER TABLE jobs
      ADD CONSTRAINT jobs_fit_score_check
      CHECK (fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100));
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_external_id_unique
  ON jobs(external_id)
  WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_jobs_source_type ON jobs(source_type);
CREATE INDEX IF NOT EXISTS idx_jobs_verification_status ON jobs(verification_status);

CREATE TABLE IF NOT EXISTS agent_settings (
  id INT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  schedule_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  cron_schedule VARCHAR(50) NOT NULL DEFAULT '0 8 * * *',
  timezone VARCHAR(50) NOT NULL DEFAULT 'Asia/Jakarta',
  last_successful_run_at TIMESTAMP WITH TIME ZONE,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO agent_settings (id, schedule_enabled, cron_schedule, timezone)
VALUES (1, TRUE, '0 8 * * *', 'Asia/Jakarta')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS agent_runs (
  run_id SERIAL PRIMARY KEY,
  trigger_type VARCHAR(20) NOT NULL CHECK (trigger_type IN ('MANUAL', 'SCHEDULED', 'SEED')),
  status VARCHAR(20) NOT NULL CHECK (status IN ('RUNNING', 'SUCCESS', 'FAILED')),
  started_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP WITH TIME ZONE,
  attempts SMALLINT NOT NULL DEFAULT 1,
  found_count INT NOT NULL DEFAULT 0,
  inserted_count INT NOT NULL DEFAULT 0,
  updated_count INT NOT NULL DEFAULT 0,
  skipped_count INT NOT NULL DEFAULT 0,
  rejected_count INT NOT NULL DEFAULT 0,
  expired_count INT NOT NULL DEFAULT 0,
  error_message TEXT,
  source_summary JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_started_at ON agent_runs(started_at DESC);
