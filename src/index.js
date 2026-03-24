// src/index.js
// 应用入口：初始化 DB → 启动 Watchdog → 启动 Worker → 启动 Express

require('dotenv').config();
const express = require('express');
const { Pool } = require('pg');
const { INIT_SCHEMA_SQL } = require('./db/schema');
const { startWorker } = require('./queue/worker');
const { startDeadLetterWatchdog } = require('./queue/deadLetter');
const webhookRouter = require('./gateway/webhook');
const { logger } = require('./utils/logger');

const PORT = process.env.PORT || 3000;

async function bootstrap() {
    // ① 幂等初始化数据库表
    logger.info('[Bootstrap] 正在初始化数据库 Schema...');
    const pool = require('./db/pool');
    try {
        await pool.query(INIT_SCHEMA_SQL);
        logger.info('[Bootstrap] ✅ 数据库 Schema 就绪');
    } catch (err) {
        logger.fatal({ err: err.message }, '[Bootstrap] ❌ 数据库初始化失败，请检查 DATABASE_URL');
        process.exit(1);
    } finally {
        await pool.end();
    }

    // ② 启动审批超时死信队列扫描器
    startDeadLetterWatchdog();

    // ③ 启动 BullMQ Worker
    startWorker();

    // ④ 启动 Express
    const app = express();
    app.use(express.json());
    // ⭐ 新增：挂载 text 解析器以接收企微 XML 回调（拦截基于 text/xml 的原始字符串到底层验证层）
    app.use(express.text({ type: ['text/xml', 'application/xml'] }));

    // 健康检查
    app.get('/health', (_req, res) => {
        res.json({ status: 'ok', timestamp: new Date().toISOString(), uptime: process.uptime() });
    });

    app.use('/', webhookRouter);

    // 全局错误兜底
    app.use((err, _req, res, _next) => {
        logger.error({ err: err.message }, '[Express] 未捕获异常');
        res.status(500).json({ error: err.message });
    });

    app.listen(PORT, () => {
        logger.info({
            port: PORT,
            routes: ['POST /wechat_message', 'POST /agent_approval', 'GET /health'],
        }, '🚀 OmniOps Agent 已启动');
    });
}

bootstrap().catch(err => {
    logger.fatal({ err: err.message }, '[Fatal] 启动失败');
    process.exit(1);
});
