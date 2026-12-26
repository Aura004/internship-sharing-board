const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const db = require('../config/db');
const { closeExpiredJobs } = require('./jobExpiryService');
const { ensureAgentSchema } = require('./agentSchemaService');

const SEED_DATA_PATH = path.join(__dirname, '..', 'data', 'agentOpportunities.json');
const DEFAULT_CRON = process.env.AGENT_CRON_SCHEDULE || '0 8 * * *';
const DEFAULT_TIMEZONE = process.env.AGENT_TIMEZONE || 'Asia/Jakarta';
const MAX_RETRY_ATTEMPTS = 2;

let scheduledTask = null;
let isRunInProgress = false;

const calculateFitScore = (item) => {
  const undergrad = Math.min(30, Math.max(0, Number(item.undergrad_score ?? 20)));
  const remoteId = Math.min(25, Math.max(0, Number(item.remote_id_score ?? 15)));
  const relevance = Math.min(20, Math.max(0, Number(item.relevance_score ?? 15)));
  const comp = Math.min(15, Math.max(0, Number(item.comp_score ?? 5)));
  const flex = Math.min(10, Math.max(0, Number(item.flex_score ?? 5)));
  return Math.round(undergrad + remoteId + relevance + comp + flex);
};

const isValidHttpUrl = (value) => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value.trim());
    return ['http:', 'https:'].includes(parsed.protocol);
  } catch {
    return false;
  }
};

const isValidDateString = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
};

const getNextScheduledRunIso = (scheduleEnabled, timezone = DEFAULT_TIMEZONE) => {
  if (!scheduleEnabled) return null;
  // Daily 08:00 WIB (UTC+7 -> 01:00 UTC)
  const now = new Date();
  const next = new Date(now);
  if (timezone === 'Asia/Jakarta') {
    next.setUTCHours(1, 0, 0, 0);
    if (next <= now) {
      next.setUTCDate(next.getUTCDate() + 1);
    }
    return next.toISOString();
  }
  next.setHours(8, 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next.toISOString();
};

const loadAgentOpportunities = () => {
  if (!fs.existsSync(SEED_DATA_PATH)) {
    throw new Error(`Dataset agent tidak ditemukan di ${SEED_DATA_PATH}`);
  }
  const raw = fs.readFileSync(SEED_DATA_PATH, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('Format dataset agent tidak valid (harus berupa array JSON).');
  }
  return parsed;
};

const validateOpportunity = (item) => {
  const required = ['external_id', 'company_name', 'title', 'category', 'location', 'work_type', 'application_link'];
  for (const field of required) {
    if (!item?.[field] || typeof item[field] !== 'string' || !item[field].trim()) {
      return `Kolom wajib "${field}" kosong atau tidak valid.`;
    }
  }
  if (!['WFH', 'WFO', 'Hybrid'].includes(item.work_type)) {
    return `work_type "${item.work_type}" tidak valid.`;
  }
  if (!isValidHttpUrl(item.application_link)) {
    return 'application_link bukan URL HTTP/HTTPS valid.';
  }
  if (!isValidDateString(item.deadline)) {
    return 'deadline bukan format YYYY-MM-DD valid.';
  }
  return null;
};

const upsertOpportunity = async (client, item, nowIso) => {
  const fitScore = calculateFitScore(item);
  const verificationStatus = ['VERIFIED', 'NEEDS_REVIEW', 'UNVERIFIED'].includes(item.verification_status)
    ? item.verification_status
    : 'NEEDS_REVIEW';

  // Aturan penting: jangan mempublikasikan otomatis jika kelayakan belum terverifikasi
  const targetStatus = verificationStatus === 'VERIFIED' ? 'POSTED' : 'PENDING';

  // 1. Cek berdasarkan external_id
  const byExternalId = await client.query(
    'SELECT job_id, source_type, status, title, description, requirements, deadline, compensation, verification_status, fit_score FROM jobs WHERE external_id = $1',
    [item.external_id.trim()]
  );

  // 2. Dedup fallback: cek kombinasi (company_name, title) atau application_link
  const existing = byExternalId.rows[0]
    ? byExternalId.rows[0]
    : (
        await client.query(
          `SELECT job_id, source_type, status, title, description, requirements, deadline, compensation, verification_status, fit_score
           FROM jobs
           WHERE (LOWER(company_name) = LOWER($1) AND LOWER(title) = LOWER($2))
              OR application_link = $3
           LIMIT 1`,
          [item.company_name.trim(), item.title.trim(), item.application_link.trim()]
        )
      ).rows[0];

  if (existing) {
    // Aturan mutlak: JANGAN pernah mengubah atau menghapus data manual (COMMUNITY)
    if (existing.source_type !== 'AI_AGENT') {
      return { action: 'skipped', reason: 'manual_entry_protected' };
    }

    // Perbarui metadata & informasi bila berubah, tanpa menimpa keputusan admin (REJECTED/POSTED manual/CLOSED)
    const nextDeadline = item.deadline;
    await client.query(
      `UPDATE jobs
       SET external_id = COALESCE(external_id, $2),
           category_custom = $3,
           location_custom = $4,
           description = $5,
           requirements = $6,
           duration = $7,
           deadline = CASE WHEN status IN ('REJECTED', 'CLOSED') THEN deadline ELSE $8 END,
           application_link = $9,
           source_platform = $10,
           source_url = $11,
           country = $12,
           compensation = $13,
           eligibility_note = $14,
           verification_status = $15,
           fit_score = $16,
           is_deadline_estimated = $17,
           last_verified_at = $18,
           updated_at = CURRENT_TIMESTAMP
       WHERE job_id = $1 AND source_type = 'AI_AGENT'`,
      [
        existing.job_id,
        item.external_id.trim(),
        item.category.trim(),
        item.location.trim(),
        (item.description || '').trim(),
        (item.requirements || '').trim(),
        (item.duration || 'Belum terverifikasi').trim(),
        nextDeadline,
        item.application_link.trim(),
        (item.source_platform || '').trim() || null,
        (item.source_url || '').trim() || null,
        (item.country || '').trim() || null,
        (item.compensation || 'Belum terverifikasi').trim(),
        (item.eligibility_note || '').trim() || null,
        verificationStatus,
        fitScore,
        Boolean(item.is_deadline_estimated),
        nowIso,
      ]
    );
    return { action: 'updated', job_id: existing.job_id };
  }

  // Insert baru
  const inserted = await client.query(
    `INSERT INTO jobs (
       company_id, admin_id, category_id, location_id,
       category_custom, location_custom, company_name, title,
       description, requirements, work_type, duration, deadline,
       application_link, status,
       source_type, source_platform, source_url, external_id,
       country, compensation, eligibility_note, verification_status,
       fit_score, discovered_at, last_verified_at, is_deadline_estimated
     )
     VALUES (
       NULL, NULL, NULL, NULL,
       $1, $2, $3, $4,
       $5, $6, $7, $8, $9,
       $10, $11,
       'AI_AGENT', $12, $13, $14,
       $15, $16, $17, $18,
       $19, $20, $20, $21
     )
     RETURNING job_id`,
    [
      item.category.trim(),
      item.location.trim(),
      item.company_name.trim(),
      item.title.trim(),
      (item.description || '').trim(),
      (item.requirements || '').trim(),
      item.work_type,
      (item.duration || 'Belum terverifikasi').trim(),
      item.deadline,
      item.application_link.trim(),
      targetStatus,
      (item.source_platform || '').trim() || null,
      (item.source_url || '').trim() || null,
      item.external_id.trim(),
      (item.country || '').trim() || null,
      (item.compensation || 'Belum terverifikasi').trim(),
      (item.eligibility_note || '').trim() || null,
      verificationStatus,
      fitScore,
      nowIso,
      Boolean(item.is_deadline_estimated),
    ]
  );

  return { action: 'inserted', job_id: inserted.rows[0].job_id, status: targetStatus };
};

const runAgentOnce = async (triggerType) => {
  await ensureAgentSchema();

  const opportunities = loadAgentOpportunities();
  const nowIso = new Date().toISOString();
  const sourceSummary = {};

  let insertedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let rejectedCount = 0;

  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    for (const item of opportunities) {
      const platform = item.source_platform || 'Unknown';
      sourceSummary[platform] = (sourceSummary[platform] || 0) + 1;

      const validationError = validateOpportunity(item);
      if (validationError) {
        rejectedCount += 1;
        console.warn(`[Agent] Lowongan ditolak (${item?.title || 'tanpa judul'}): ${validationError}`);
        continue;
      }

      const outcome = await upsertOpportunity(client, item, nowIso);
      if (outcome.action === 'inserted') insertedCount += 1;
      else if (outcome.action === 'updated') updatedCount += 1;
      else skippedCount += 1;
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }

  // Nonaktifkan lowongan kedaluwarsa tanpa menghapus riwayat
  const closedRows = await closeExpiredJobs();
  const expiredCount = closedRows.length;

  await db.query(
    `UPDATE agent_settings
     SET last_successful_run_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1`
  );

  return {
    found_count: opportunities.length,
    inserted_count: insertedCount,
    updated_count: updatedCount,
    skipped_count: skippedCount,
    rejected_count: rejectedCount,
    expired_count: expiredCount,
    source_summary: sourceSummary,
  };
};

const executeAgentRun = async (triggerType = 'MANUAL') => {
  if (isRunInProgress) {
    const err = new Error('AI Agent sedang berjalan. Tunggu hingga proses selesai.');
    err.statusCode = 409;
    throw err;
  }

  isRunInProgress = true;
  let runId = null;

  try {
    await ensureAgentSchema();
    const runInsert = await db.query(
      `INSERT INTO agent_runs (trigger_type, status, attempts)
       VALUES ($1, 'RUNNING', 1)
       RETURNING run_id`,
      [triggerType]
    );
    runId = runInsert.rows[0].run_id;

    let lastError = null;
    for (let attempt = 1; attempt <= MAX_RETRY_ATTEMPTS; attempt += 1) {
      try {
        if (attempt > 1) {
          await db.query('UPDATE agent_runs SET attempts = $2 WHERE run_id = $1', [runId, attempt]);
        }
        const stats = await runAgentOnce(triggerType);
        const finalRun = await db.query(
          `UPDATE agent_runs
           SET status = 'SUCCESS',
               finished_at = CURRENT_TIMESTAMP,
               attempts = $2,
               found_count = $3,
               inserted_count = $4,
               updated_count = $5,
               skipped_count = $6,
               rejected_count = $7,
               expired_count = $8,
               source_summary = $9::jsonb
           WHERE run_id = $1
           RETURNING *`,
          [
            runId,
            attempt,
            stats.found_count,
            stats.inserted_count,
            stats.updated_count,
            stats.skipped_count,
            stats.rejected_count,
            stats.expired_count,
            JSON.stringify(stats.source_summary),
          ]
        );
        return finalRun.rows[0];
      } catch (error) {
        lastError = error;
        console.error(`[Agent] Percobaan ${attempt}/${MAX_RETRY_ATTEMPTS} gagal:`, error.message);
      }
    }

    if (runId) {
      await db.query(
        `UPDATE agent_runs
         SET status = 'FAILED',
             finished_at = CURRENT_TIMESTAMP,
             error_message = $2
         WHERE run_id = $1`,
        [runId, lastError?.message || 'Unknown agent error']
      );
    }
    throw lastError;
  } finally {
    isRunInProgress = false;
  }
};

const getAgentSettings = async () => {
  await ensureAgentSchema();
  const result = await db.query('SELECT * FROM agent_settings WHERE id = 1');
  return result.rows[0] || {
    id: 1,
    schedule_enabled: true,
    cron_schedule: DEFAULT_CRON,
    timezone: DEFAULT_TIMEZONE,
    last_successful_run_at: null,
  };
};

const setScheduleEnabled = async (enabled) => {
  await ensureAgentSchema();
  const result = await db.query(
    `UPDATE agent_settings
     SET schedule_enabled = $1, updated_at = CURRENT_TIMESTAMP
     WHERE id = 1
     RETURNING *`,
    [Boolean(enabled)]
  );
  return result.rows[0];
};

const getAgentDashboardStatus = async () => {
  await ensureAgentSchema();
  const [settings, recentRuns, totalsResult, byCategory, byCountry, bySource] = await Promise.all([
    getAgentSettings(),
    db.query('SELECT * FROM agent_runs ORDER BY started_at DESC, run_id DESC LIMIT 10'),
    db.query(`
      SELECT
        COUNT(*) FILTER (WHERE source_type = 'AI_AGENT')::int AS ai_total,
        COUNT(*) FILTER (WHERE source_type = 'AI_AGENT' AND status = 'POSTED')::int AS ai_posted,
        COUNT(*) FILTER (WHERE source_type = 'AI_AGENT' AND status = 'PENDING')::int AS ai_pending,
        COUNT(*) FILTER (WHERE source_type = 'AI_AGENT' AND status = 'CLOSED')::int AS ai_closed,
        COUNT(*) FILTER (WHERE source_type = 'AI_AGENT' AND status = 'REJECTED')::int AS ai_rejected,
        COUNT(*) FILTER (WHERE source_type = 'COMMUNITY')::int AS community_total
      FROM jobs
    `),
    db.query(`
      SELECT COALESCE(category_custom, categories.category_name, 'Lainnya') AS label, COUNT(*)::int AS count
      FROM jobs
      LEFT JOIN categories ON categories.category_id = jobs.category_id
      WHERE source_type = 'AI_AGENT'
      GROUP BY 1
      ORDER BY count DESC, label ASC
    `),
    db.query(`
      SELECT COALESCE(country, 'Belum terverifikasi') AS label, COUNT(*)::int AS count
      FROM jobs
      WHERE source_type = 'AI_AGENT'
      GROUP BY 1
      ORDER BY count DESC, label ASC
    `),
    db.query(`
      SELECT COALESCE(source_platform, 'Lainnya') AS label, COUNT(*)::int AS count
      FROM jobs
      WHERE source_type = 'AI_AGENT'
      GROUP BY 1
      ORDER BY count DESC, label ASC
    `),
  ]);

  const lastSuccessful = recentRuns.rows.find((run) => run.status === 'SUCCESS') || null;

  return {
    settings,
    is_running: isRunInProgress,
    last_successful_run_at: settings.last_successful_run_at || lastSuccessful?.finished_at || null,
    next_scheduled_run_at: getNextScheduledRunIso(settings.schedule_enabled, settings.timezone),
    totals: totalsResult.rows[0],
    last_run: recentRuns.rows[0] || null,
    recent_runs: recentRuns.rows,
    distributions: {
      by_category: byCategory.rows,
      by_country: byCountry.rows,
      by_source: bySource.rows,
    },
  };
};

const startAgentScheduler = () => {
  if (scheduledTask) return scheduledTask;
  if (!cron.validate(DEFAULT_CRON)) {
    console.error(`[Agent] Jadwal cron tidak valid: "${DEFAULT_CRON}".`);
    return null;
  }

  scheduledTask = cron.schedule(
    DEFAULT_CRON,
    async () => {
      try {
        const settings = await getAgentSettings();
        if (!settings.schedule_enabled) {
          console.log('[Agent] Jadwal harian 08:00 WIB dilewati karena dinonaktifkan admin.');
          return;
        }
        console.log('[Agent] Menjalankan pencarian terjadwal harian (08:00 WIB)...');
        await executeAgentRun('SCHEDULED');
      } catch (error) {
        console.error('[Agent] Eksekusi terjadwal gagal:', error.message);
      }
    },
    { timezone: DEFAULT_TIMEZONE }
  );

  console.log(`[Agent] Scheduler IT Internship Hunter aktif (${DEFAULT_CRON}, ${DEFAULT_TIMEZONE}).`);
  return scheduledTask;
};

const seedAgentOpportunitiesIfEmpty = async () => {
  try {
    await ensureAgentSchema();
    const check = await db.query(
      "SELECT COUNT(*)::int AS count FROM jobs WHERE source_type = 'AI_AGENT'"
    );
    if ((check.rows[0]?.count || 0) === 0) {
      console.log('[Agent] Belum ada data AI_AGENT. Menjalankan initial seeding...');
      await executeAgentRun('SEED');
    } else {
      console.log(`[Agent] Database sudah memiliki ${check.rows[0].count} lowongan AI_AGENT.`);
    }
  } catch (error) {
    console.error('[Agent] Gagal menjalankan initial seeding:', error.message);
  }
};

module.exports = {
  calculateFitScore,
  validateOpportunity,
  getNextScheduledRunIso,
  executeAgentRun,
  getAgentSettings,
  setScheduleEnabled,
  getAgentDashboardStatus,
  startAgentScheduler,
  seedAgentOpportunitiesIfEmpty,
};
