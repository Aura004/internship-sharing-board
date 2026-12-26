const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const MIGRATION_FILE = path.join(
  __dirname,
  '..',
  '..',
  '..',
  'database',
  'migrations',
  '2026-12-25-ai-agent-integration.sql'
);

const ensureAgentSchema = async () => {
  if (!fs.existsSync(MIGRATION_FILE)) {
    console.warn(`[AgentSchema] File migrasi tidak ditemukan: ${MIGRATION_FILE}`);
    return false;
  }

  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  await db.query(sql);
  console.log('[AgentSchema] Skema integrasi AI Agent siap (idempoten).');
  return true;
};

module.exports = {
  ensureAgentSchema,
};
