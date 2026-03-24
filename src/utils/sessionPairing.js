// src/utils/sessionPairing.js
// 仿 OpenClaw DM Pairing 机制
// 用 Redis 维护 userId -> 活跃 sessionId 的绑定，无需客户端传参

const Redis = require('ioredis');
const { logger } = require('./logger');
require('dotenv').config();

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
const SESSION_TTL_SECONDS = parseInt(process.env.SESSION_PAIRING_TTL_SECONDS || '7200', 10); // 默认 2h

/**
 * 获取用户当前绑定的活跃 sessionId
 * @param {string} userId
 * @returns {Promise<string|null>}
 */
async function getActiveSession(userId) {
    return redis.get(`pairing:${userId}`);
}

/**
 * 绑定用户到 sessionId（刷新或新建）
 * 每次消息都刷新 TTL，确保活跃对话不会意外过期
 * @param {string} userId
 * @param {string} sessionId
 */
async function bindSession(userId, sessionId) {
    await redis.setex(`pairing:${userId}`, SESSION_TTL_SECONDS, sessionId);
    logger.debug({ userId, sessionId, ttl: SESSION_TTL_SECONDS }, '[Pairing] 用户 Session 绑定已刷新');
}

/**
 * 解除绑定（Session 完结时调用，让用户下次消息开新会话）
 * @param {string} userId
 */
async function unbindSession(userId) {
    await redis.del(`pairing:${userId}`);
    logger.info({ userId }, '[Pairing] 用户 Session 绑定已解除');
}

module.exports = { getActiveSession, bindSession, unbindSession };
