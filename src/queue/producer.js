// src/queue/producer.js
// BullMQ 生产者：向异步队列推送 Agent 任务
require('dotenv').config();
const { Queue }  = require('bullmq');
const { logger } = require('../utils/logger');

const QUEUE_NAME = 'agent-engine';

const connection = {
    url: process.env.REDIS_URL || 'redis://localhost:6379',
};

const agentQueue = new Queue(QUEUE_NAME, { connection });

/**
 * 将 sessionId 推入 ReAct 引擎处理队列
 * @param {string} sessionId - 要处理的会话 UUID
 * @param {string} [channelId='default'] - 来源渠道/群 ID，用于 Channel 路由
 */
async function enqueueSession(sessionId, channelId = 'default') {
    await agentQueue.add('run', { sessionId, channelId }, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
    });
    logger.info({ sessionId, channelId }, `[Queue] Session 已入队 [${QUEUE_NAME}]`);
}

module.exports = { enqueueSession };
