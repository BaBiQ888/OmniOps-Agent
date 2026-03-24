// src/utils/contextWindow.js
// 上下文窗口保护：Safeguard 模式（仿 OpenClaw compaction.mode: "safeguard"）
// 关键改进：在调用 LLM 前预判是否会溢出，提前压缩，而非溢出后补救

const { callLLM } = require('../llm/client');
const { logger } = require('./logger');

// 模型实际 context window 大小（字符估算，1 token ≈ 4 chars）
const MODEL_CONTEXT_WINDOW  = parseInt(process.env.MODEL_CONTEXT_WINDOW  || '128000', 10); // tokens
const MAX_OUTPUT_RESERVE     = parseInt(process.env.MAX_OUTPUT_RESERVE    || '4096',   10); // 为 LLM 输出预留
const SAFEGUARD_RATIO        = parseFloat(process.env.SAFEGUARD_RATIO     || '0.75');       // 达到 75% 触发压缩
const CHARS_PER_TOKEN        = 4;

// 安全上限（字符数）
const SAFEGUARD_CHAR_LIMIT = Math.floor(
    (MODEL_CONTEXT_WINDOW - MAX_OUTPUT_RESERVE) * SAFEGUARD_RATIO * CHARS_PER_TOKEN
);

/**
 * 估算消息数组的总字符数（代理 token 数）
 */
function estimateChars(messages) {
    return messages.reduce((total, msg) => {
        const c = typeof msg.content === 'string'
            ? msg.content
            : JSON.stringify(msg.content || '');
        return total + c.length + 20; // +20 for role/overhead
    }, 0);
}

/**
 * Safeguard 上下文压缩器（预防性压缩，仿 OpenClaw safeguard 模式）
 *
 * 策略：
 * 1. 分离 system prompt（永不压缩）
 * 2. 保留最近 RECENT_KEEP 条消息（确保 LLM 有足够近期上下文）
 * 3. 对中间历史调用 LLM 生成摘要（摘要失败降级硬截断）
 * 4. 若压缩后仍超限，继续减少保留窗口
 *
 * @param {Array}  messages   - 当前完整消息数组
 * @param {string} sessionId  - 用于日志
 * @returns {Promise<Array>}  - 安全范围内的消息数组
 */
async function guardContextWindow(messages, sessionId) {
    if (messages.length === 0) return messages;

    const totalChars = estimateChars(messages);

    // Safeguard：提前在 75% 时触发，而不是等到真正溢出
    if (totalChars <= SAFEGUARD_CHAR_LIMIT) {
        return messages;
    }

    const log = logger.child({ session_id: sessionId });
    log.warn({
        estimated_tokens: Math.ceil(totalChars / CHARS_PER_TOKEN),
        safeguard_limit_tokens: Math.ceil(SAFEGUARD_CHAR_LIMIT / CHARS_PER_TOKEN),
        mode: 'safeguard',
    }, '[Context] 预防性压缩触发（Safeguard 75% 阈值）');

    // 分离 system prompt
    const systemMsg = messages.find(m => m.role === 'system');
    const nonSystem = messages.filter(m => m.role !== 'system');

    let RECENT_KEEP = 8;
    let compressed = null;

    // 尝试压缩，若压缩后仍超限，继续缩小保留窗口
    while (RECENT_KEEP >= 2) {
        if (nonSystem.length <= RECENT_KEEP) break; // 无法再压缩，直接用

        const historyToSummarize = nonSystem.slice(0, nonSystem.length - RECENT_KEEP);
        const recentMessages     = nonSystem.slice(-RECENT_KEEP);

        try {
            const summaryResponse = await callLLM([
                {
                    role: 'system',
                    content: '将以下运维排障对话历史压缩为简洁的中文摘要（≤200字），保留：关键报错代码、已执行操作结果、已确定的根因结论。不要分析，只保留已知事实。',
                },
                { role: 'user', content: JSON.stringify(historyToSummarize) },
            ], {});

            const summaryMsg = {
                role: 'system',
                content: `[历史摘要（已压缩 ${historyToSummarize.length} 条）]:\n${summaryResponse.content}`,
            };

            const candidate = [systemMsg, summaryMsg, ...recentMessages].filter(Boolean);
            const candidateChars = estimateChars(candidate);

            if (candidateChars <= SAFEGUARD_CHAR_LIMIT) {
                compressed = candidate;
                log.info({ original: messages.length, compressed: candidate.length, recent_kept: RECENT_KEEP },
                    '[Context] Safeguard 压缩成功');
                break;
            }

            // 压缩后仍超限，缩小保留窗口
            log.warn({ RECENT_KEEP, candidateChars }, '[Context] 压缩后仍超限，缩小保留窗口');
            RECENT_KEEP = Math.max(2, RECENT_KEEP - 2);

        } catch (err) {
            log.error({ err: err.message }, '[Context] 摘要生成失败，降级硬截断');
            compressed = [systemMsg, ...nonSystem.slice(-RECENT_KEEP)].filter(Boolean);
            break;
        }
    }

    return compressed || [systemMsg, ...nonSystem.slice(-RECENT_KEEP)].filter(Boolean);
}

module.exports = { guardContextWindow, estimateChars, SAFEGUARD_CHAR_LIMIT };
