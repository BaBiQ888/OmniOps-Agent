// src/queue/worker.js
// BullMQ 消费者：仿 OpenClaw 分层并发控制
// 主 Agent（maxConcurrent: 2）vs 视觉子 Agent（maxConcurrent: 4）

require('dotenv').config();
const { Worker } = require('bullmq');
const { runAgentEngine } = require('../engine/reactLoop');
const { logger } = require('../utils/logger');

const connection = { url: process.env.REDIS_URL || 'redis://localhost:6379' };

// ━━━ 主 Agent Worker：低并发，处理核心排障（耗时长、LLM 调用密集）━━━
const MAIN_CONCURRENCY   = parseInt(process.env.MAIN_AGENT_CONCURRENCY   || '2', 10);
// ━━━ 视觉子 Agent Worker：高并发，处理图片解析（低成本模型、快速返回）━━━
const VISION_CONCURRENCY = parseInt(process.env.VISION_AGENT_CONCURRENCY || '4', 10);

/**
 * 启动所有 Worker
 */
function startWorker() {
    // 主排障 Agent 队列
    const mainWorker = new Worker(
        'agent-engine',
        async (job) => {
            const { sessionId, channelId = 'default' } = job.data;
            logger.info({ jobId: job.id, sessionId, channelId }, '[Worker:main] 开始处理');
            await runAgentEngine(sessionId, channelId);
            logger.info({ jobId: job.id, sessionId }, '[Worker:main] 处理完成');
        },
        { connection, concurrency: MAIN_CONCURRENCY }
    );

    mainWorker.on('failed', (job, err) => {
        logger.error({ jobId: job?.id, err: err.message }, '[Worker:main] Job 处理失败（重试已耗尽）');
    });

    // 视觉子 Agent 队列（未来扩展：可将图片解析单独入此队列）
    const visionWorker = new Worker(
        'vision-engine',
        async (job) => {
            const { sessionId, imageUrl } = job.data;
            logger.info({ jobId: job.id, sessionId, imageUrl }, '[Worker:vision] 开始图片解析');
            // TODO: await runVisionSubAgent(sessionId, imageUrl);
            // 当前占位：视觉解析内联在 webhook 中，此队列供未来独立化
            logger.info({ jobId: job.id, sessionId }, '[Worker:vision] 图片解析完成');
        },
        { connection, concurrency: VISION_CONCURRENCY }
    );

    visionWorker.on('failed', (job, err) => {
        logger.error({ jobId: job?.id, err: err.message }, '[Worker:vision] Job 处理失败');
    });

    logger.info({
        mainConcurrency:   MAIN_CONCURRENCY,
        visionConcurrency: VISION_CONCURRENCY,
    }, '[Worker] 分层 Worker 已启动（仿 OpenClaw maxConcurrent 分级）');

    return { mainWorker, visionWorker };
}

module.exports = { startWorker };
