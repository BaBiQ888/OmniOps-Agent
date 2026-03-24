// src/utils/inboundDebounce.js
// 仿 OpenClaw messages.inbound.debounceMs + queue.cap + drop:"old" 机制
// 防止用户连发消息触发多次并发 Agent，同时提供队列上限保护

const Redis = require('ioredis');
const { logger } = require('./logger');
const crypto = require('crypto');
require('dotenv').config();

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

const DEBOUNCE_MS = parseInt(process.env.INBOUND_DEBOUNCE_MS || '5000', 10); // 5 秒防抖
const QUEUE_CAP = parseInt(process.env.INBOUND_QUEUE_CAP || '10', 10); // 最多积压 10 条
const DEBOUNCE_TTL = Math.ceil(DEBOUNCE_MS / 1000) + 2;                         // Redis TTL（秒）
const DEDUPE_WINDOW_MS = parseInt(process.env.ALERT_DEDUPE_WINDOW_MS || '60000', 10); // 内容查重窗口 60 秒

/**
 * 将入站消息加入用户防抖缓冲区
 * 若缓冲区已满（超过 cap），丢弃最老的消息（drop: "old"）
 *
 * @param {string} userId
 * @param {string} text   - 消息文字内容
 * @returns {{ shouldProcess: boolean, bufferedText: string }}
 *   shouldProcess: 是否应该立即触发 Agent（首条消息）
 *   bufferedText: 当前防抖窗口内所有文字的合并
 */
async function bufferInboundMessage(userId, text) {
    const bufferKey = `debounce:buffer:${userId}`;
    const triggerKey = `debounce:trigger:${userId}`;

    // 0. 基于文本内容的精确去重 (防止相同的报错瞬间刷爆入站通道)
    const textHash = crypto.createHash('md5').update(text).digest('hex');
    const dedupeKey = `dedupe:text:${textHash}`;
    
    const isDuplicate = await redis.get(dedupeKey);
    if (isDuplicate) {
        logger.warn({ userId, textHash }, '[Dedupe] 雷同警告风暴降噪：成功拦截 60s 内重复消息');
        return { shouldProcess: false, bufferedText: '' };
    }
    
    // 标记该文本内容已出现
    await redis.setex(dedupeKey, Math.ceil(DEDUPE_WINDOW_MS / 1000), '1');

    // 将新消息追加到 buffer（RPUSH，保持顺序）
    const bufLen = await redis.rpush(bufferKey, text);
    await redis.expire(bufferKey, DEBOUNCE_TTL * 2);

    // 丢弃超出上限的最老消息（drop: "old"）
    if (bufLen > QUEUE_CAP) {
        await redis.lpop(bufferKey);
        logger.warn({ userId, dropped: true, cap: QUEUE_CAP }, '[Debounce] 队列超限，丢弃最老消息');
    }

    // 检查防抖 trigger key 是否已存在（是否已在防抖窗口内）
    const alreadyTriggered = await redis.get(triggerKey);
    if (alreadyTriggered) {
        // 防抖窗口内，仅缓冲，不触发
        logger.debug({ userId }, '[Debounce] 防抖窗口内，消息已缓冲');
        return { shouldProcess: false, bufferedText: '' };
    }

    // 首条消息：设置防抖 trigger，开始计时
    await redis.setex(triggerKey, DEBOUNCE_TTL, '1');
    return { shouldProcess: true, bufferedText: text };
}

/**
 * 防抖窗口结束后，拉取并清空积压的所有消息，合并为一条
 * 由 BullMQ delayed job 或 setTimeout 在 DEBOUNCE_MS 后调用
 *
 * @param {string} userId
 * @returns {Promise<string>} - 合并后的消息文字（空字符串表示无积压）
 */
async function flushBuffer(userId) {
    const bufferKey = `debounce:buffer:${userId}`;
    const messages = await redis.lrange(bufferKey, 0, -1);
    await redis.del(bufferKey);

    if (messages.length === 0) return '';
    const merged = messages.join('\n');
    logger.info({ userId, count: messages.length }, '[Debounce] 防抖窗口结束，合并消息');
    return merged;
}

module.exports = { bufferInboundMessage, flushBuffer, DEBOUNCE_MS };
