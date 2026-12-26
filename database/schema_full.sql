-- ====================================================================
-- FULL DATABASE SCHEMA (NO-DATA): INTERNSHIP SHARING BOARD 5.0
-- ====================================================================

-- ====================================================================
-- DATABASE SCHEMA: INTERNSHIP SHARING BOARD
-- Disusun berdasarkan ERD Dokumen Laporan Analisis Kebutuhan & Pemodelan
-- RDBMS Target: PostgreSQL
-- ====================================================================

-- 1. Hapus tabel jika sudah ada (urutan drop dari dependent ke parent)
DROP TABLE IF EXISTS job_verifications CASCADE;
DROP TABLE IF EXISTS bookmarks CASCADE;
DROP TABLE IF EXISTS jobs CASCADE;
DROP TABLE IF EXISTS locations CASCADE;
DROP TABLE IF EXISTS categories CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TABLE IF EXISTS companies CASCADE;
DROP TABLE IF EXISTS admins CASCADE;

-- 2. TABEL: Admin (Pengelola Sistem)
CREATE TABLE admins (
    admin_id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. TABEL: Company (Perusahaan Penyedia Lowongan)
CREATE TABLE companies (
    company_id SERIAL PRIMARY KEY,
    company_name VARCHAR(150) NOT NULL,
    company_email VARCHAR(150) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. TABEL: User (Mahasiswa Pencari Lowongan)
CREATE TABLE users (
    user_id SERIAL PRIMARY KEY,
    name VARCHAR(150) NOT NULL,
    email VARCHAR(150) UNIQUE NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. TABEL: Category (Kategori / Bidang Lowongan)
CREATE TABLE categories (
    category_id SERIAL PRIMARY KEY,
    category_name VARCHAR(100) NOT NULL UNIQUE
);

-- 6. TABEL: Location (Lokasi Penempatan Magang)
CREATE TABLE locations (
    location_id SERIAL PRIMARY KEY,
    city VARCHAR(100) NOT NULL,
    province VARCHAR(100) NOT NULL
);

-- 7. TABEL: Job (Entitas Utama Lowongan Magang)
-- Catatan ERD:
-- - company_id nullable (lowongan sumber publik dari medsos tidak terkait akun perusahaan)
-- - admin_id nullable (lowongan pengajuan langsung dari perusahaan)
-- - category_id/location_id nullable untuk data katalog lama; pengajuan perusahaan
--   dapat menyimpan teks kategori/lokasi bebas pada category_custom/location_custom
-- - work_type: 'WFH', 'WFO', 'Hybrid'
-- - status: 'PENDING' (menunggu verifikasi/publikasi), 'APPROVED' (pengajuan perusahaan disetujui), 'POSTED' (diposting), 'REJECTED' (ditolak), 'CLOSED' (tenggat waktu tercapai)
CREATE TABLE jobs (
    job_id SERIAL PRIMARY KEY,
    company_id INT REFERENCES companies(company_id) ON DELETE SET NULL,
    admin_id INT REFERENCES admins(admin_id) ON DELETE SET NULL,
    category_id INT REFERENCES categories(category_id) ON DELETE RESTRICT,
    location_id INT REFERENCES locations(location_id) ON DELETE RESTRICT,
    category_custom VARCHAR(100),
    location_custom VARCHAR(200),
    company_name VARCHAR(150) NOT NULL,
    title VARCHAR(200) NOT NULL,
    description TEXT NOT NULL,
    requirements TEXT NOT NULL,
    work_type VARCHAR(20) NOT NULL CHECK (work_type IN ('WFH', 'WFO', 'Hybrid')),
    duration VARCHAR(50) NOT NULL,
    deadline DATE NOT NULL,
    application_link VARCHAR(500) NOT NULL,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'POSTED', 'REJECTED', 'CLOSED')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT jobs_category_source_required CHECK (category_id IS NOT NULL OR category_custom IS NOT NULL),
    CONSTRAINT jobs_location_source_required CHECK (location_id IS NOT NULL OR location_custom IS NOT NULL)
);

-- Index untuk mempercepat query pencarian kata kunci dan filter bidang/lokasi (FR-05)
CREATE INDEX idx_jobs_category ON jobs(category_id);
CREATE INDEX idx_jobs_location ON jobs(location_id);
CREATE INDEX idx_jobs_status ON jobs(status);
CREATE INDEX idx_jobs_deadline ON jobs(deadline);
CREATE INDEX idx_jobs_title ON jobs USING gin(to_tsvector('indonesian', title));

-- 8. TABEL: Bookmark (Lowongan yang Disimpan Mahasiswa)
CREATE TABLE bookmarks (
    bookmark_id SERIAL PRIMARY KEY,
    user_id INT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    job_id INT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_user_job UNIQUE (user_id, job_id)
);

-- 9. TABEL: Job_Verification (Riwayat Verifikasi oleh Admin)
CREATE TABLE job_verifications (
    verification_id SERIAL PRIMARY KEY,
    job_id INT NOT NULL REFERENCES jobs(job_id) ON DELETE CASCADE,
    admin_id INT NOT NULL REFERENCES admins(admin_id) ON DELETE CASCADE,
    status VARCHAR(50) NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    note TEXT,
    verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);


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

