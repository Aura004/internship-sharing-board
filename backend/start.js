const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

const db = require('./src/config/db');

const BACKUP_FILE = process.env.DB_BACKUP_PATH || path.join(__dirname, '..', 'database', 'internship_board_1.backup');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const waitForDatabase = async (maxAttempts = 15) => {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await db.query('SELECT 1');
      console.log(`[Startup] Koneksi PostgreSQL siap (percobaan ${attempt}/${maxAttempts}).`);
      return true;
    } catch (error) {
      console.warn(`[Startup] Menunggu PostgreSQL (${attempt}/${maxAttempts}): ${error.message}`);
      await sleep(2000);
    }
  }
  return false;
};

const restoreBackupIfNeeded = async () => {
  if (!process.env.DATABASE_URL) {
    console.log('[Startup] DATABASE_URL tidak diset, lewati auto-restore backup.');
    return;
  }

  if (!fs.existsSync(BACKUP_FILE)) {
    console.warn(`[Startup] File backup tidak ditemukan di ${BACKUP_FILE}, lewati auto-restore.`);
    return;
  }

  const ready = await waitForDatabase();
  if (!ready) {
    console.error('[Startup] Database tidak merespons setelah beberapa percobaan.');
    return;
  }

  const check = await db.query(
    `SELECT COUNT(*)::int AS count
     FROM information_schema.tables
     WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`
  );

  const tableCount = check.rows[0]?.count || 0;
  if (tableCount > 0) {
    console.log(`[Startup] Database sudah memiliki ${tableCount} tabel. Lewati restore backup.`);
    return;
  }

  console.log(`[Startup] Database kosong. Melakukan restore dari ${BACKUP_FILE}...`);
  const result = spawnSync(
    'pg_restore',
    ['--no-owner', '--no-privileges', '--verbose', '--dbname', process.env.DATABASE_URL, BACKUP_FILE],
    { encoding: 'utf8', stdio: 'pipe' }
  );

  if (result.stdout) {
    console.log('[pg_restore stdout]', result.stdout.slice(-1500));
  }
  if (result.stderr) {
    console.log('[pg_restore stderr]', result.stderr.slice(-1500));
  }

  if (result.status !== 0) {
    console.warn(`[Startup] pg_restore selesai dengan kode ${result.status}. Mengecek jumlah tabel setelah restore...`);
  }

  const verify = await db.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`
  );
  console.log(`[Startup] Tabel aktif di database (${verify.rows.length}): ${verify.rows.map((r) => r.table_name).join(', ')}`);
};

const main = async () => {
  try {
    await restoreBackupIfNeeded();
  } catch (error) {
    console.error('[Startup] Error saat auto-restore:', error.message);
  }
  require('./src/server');
};

main();
