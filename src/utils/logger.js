// src/utils/logger.js
// 统一结构化日志层，基于 Pino
// 所有模块通过此 logger 输出，支持 session_id 贯穿全链路

const pino = require('pino');

const logger = pino({
    level: process.env.LOG_LEVEL || 'info',
    transport: (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test')
        ? { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:standard', ignore: 'pid,hostname' } }
        : undefined,  // 生产环境输出原始 JSON，测试环境不使用 worker
});

/**
 * 创建携带 session_id 的子 logger，贯穿整条请求链路
 * @param {string} sessionId
 * @returns {pino.Logger}
 */
function childLogger(sessionId) {
    return logger.child({ session_id: sessionId });
}

module.exports = { logger, childLogger };
