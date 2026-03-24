// src/db/pool.js
// 统一的 PostgreSQL 连接池，配置高并发上限与超时
const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    max: process.env.DB_MAX_POOL_SIZE || 20, // 弹性连接池上限
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
});

module.exports = pool;
