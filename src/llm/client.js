// src/llm/client.js
// LLM 调用层：支持 OpenAI 兼容协议 + Model Fallback 链（仿 OpenClaw fallbacks 机制）

require('dotenv').config();
const OpenAI = require('openai');
const { logger } = require('../utils/logger');

// ===== Fallback 链配置 =====
// 格式: "model_id" 或 "baseUrl|model_id|apiKey"
// 从环境变量读取，支持多级降级
const buildFallbackChain = () => {
    const primary = {
        baseURL: process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1',
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    };

    const fallbacks = [];
    // 支持 FALLBACK_1_BASE_URL / FALLBACK_1_API_KEY / FALLBACK_1_MODEL 格式
    for (let i = 1; i <= 3; i++) {
        const baseURL = process.env[`FALLBACK_${i}_BASE_URL`];
        const apiKey = process.env[`FALLBACK_${i}_API_KEY`];
        const model = process.env[`FALLBACK_${i}_MODEL`];
        if (baseURL && apiKey && model) {
            fallbacks.push({ baseURL, apiKey, model });
        }
    }

    return [primary, ...fallbacks];
};

const FALLBACK_CHAIN = buildFallbackChain();

/**
 * 创建对应配置的 OpenAI 客户端实例
 */
function createClient(config) {
    return new OpenAI({ apiKey: config.apiKey, baseURL: config.baseURL });
}

/**
 * 调用大语言模型（带 Fallback 链）
 * 主模型失败时依次尝试降级模型，全部失败才抛出异常
 *
 * @param {Array}  messages      - OpenAI 格式消息数组
 * @param {Object} toolRegistry  - 工具注册表
 * @returns {Object} - { finish_reason, content, tool_calls, raw_tool_calls }
 */
async function callLLM(messages, toolRegistry) {
    const tools = Object.values(toolRegistry).map(entry => ({
        type: 'function',
        function: entry.schema,
    }));

    let lastError;
    for (let i = 0; i < FALLBACK_CHAIN.length; i++) {
        const config = FALLBACK_CHAIN[i];
        const isFallback = i > 0;

        if (isFallback) {
            logger.warn({ model: config.model, attempt: i + 1, prevError: lastError?.message },
                '[LLM] 主模型失败，触发 Fallback 降级');
        } else {
            logger.info({ model: config.model, contextCount: messages.length, toolCount: tools.length },
                '[LLM] 调用模型');
        }

        try {
            const client = createClient(config);
            const response = await client.chat.completions.create({
                model: config.model,
                messages,
                tools: tools.length > 0 ? tools : undefined,
                tool_choice: tools.length > 0 ? 'auto' : undefined,
                parallel_tool_calls: tools.length > 0 ? false : undefined, // 核心逻辑修复：禁用并发工具调用
            });

            const choice = response.choices[0];
            const msg = choice.message;

            if (isFallback) {
                logger.info({ model: config.model }, '[LLM] Fallback 模型调用成功');
            }

            return {
                finish_reason: choice.finish_reason,
                content: msg.content || null,
                tool_calls: msg.tool_calls
                    ? msg.tool_calls.map(tc => ({
                        id: tc.id,
                        name: tc.function.name,
                        arguments: tc.function.arguments,
                    }))
                    : null,
                raw_tool_calls: msg.tool_calls || null,
                model_used: config.model, // 记录实际使用的模型
            };
        } catch (err) {
            lastError = err;
            logger.error({ model: config.model, err: err.message, attempt: i + 1 },
                '[LLM] 模型调用失败');
        }
    }

    // 全部 Fallback 耗尽
    const exhaustedErr = new Error(`[LLM] 全部 ${FALLBACK_CHAIN.length} 个模型均调用失败: ${lastError?.message}`);
    exhaustedErr.code = 'LLM_EXHAUSTED';
    throw exhaustedErr;
}

module.exports = { callLLM };
