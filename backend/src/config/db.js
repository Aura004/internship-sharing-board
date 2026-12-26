const { Pool } = require('pg');
require('dotenv').config();

const isInternalOrLocal = (connStr) => {
  if (!connStr) return true;
  return /localhost|127\.0\.0\.1|\.railway\.internal/.test(connStr);
};

const poolConfig = process.env.DATABASE_URL
  ? {
      connectionString: process.env.DATABASE_URL,
      ...(process.env.DB_SSL === 'true' || !isInternalOrLocal(process.env.DATABASE_URL)
        ? { ssl: { rejectUnauthorized: false } }
        : {}),
    }
  : {
      host: process.env.DB_HOST || 'localhost',
      port: parseInt(process.env.DB_PORT || '5432', 10),
      user: process.env.DB_USER || 'postgres',
      password: process.env.DB_PASSWORD || 'postgres',
      database: process.env.DB_NAME || 'internship_board',
    };

const pool = new Pool(poolConfig);

pool.on('connect', () => {
  console.log('[PostgreSQL] Terhubung ke basis data.');
});

pool.on('error', (err) => {
  console.error('[PostgreSQL Error] Masalah tak terduga pada client basis data:', err);
});

module.exports = {
  query: (text, params) => pool.query(text, params),
  pool,
};
