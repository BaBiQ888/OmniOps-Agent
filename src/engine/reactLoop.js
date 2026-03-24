// src/engine/reactLoop.js
// 核心编排引擎：集成 Wall Clock 超时 + Channel Agent 路由 + 全量功能

const db        = require('../db/sessionStore');
const { checkPermission } = require('../db/rbacStore');
const { executeMCPTool }  = require('../mcp/client');
const { TOOL_REGISTRY }   = require('../mcp/registry');
const { callLLM }         = require('../llm/client');
const { guardContextWindow } = require('../utils/contextWindow');
const { childLogger }     = require('../utils/logger');
const { getAgentProfile } = require('../config/agentProfiles');
const { unbindSession }   = require('../utils/sessionPairing');
const { sendTextMessage, sendTemplateCard } = require('../gateway/wechatApi');

// ===== 默认 System Prompt（Channel 路由未指定时的兜底）=====
const SYSTEM_PROMPT = getAgentProfile('default').systemPrompt;

// Wall Clock 总超时（仿 OpenClaw timeoutSeconds: 300）
const AGENT_TIMEOUT_MS = parseInt(process.env.AGENT_TIMEOUT_SECONDS || '300', 10) * 1000;

/**
 * 核心 Worker 循环
 *
 * @param {string} sessionId
 * @param {string} [channelId='default'] - 来源渠道/群 ID，用于 Channel 路由
 */
async function runAgentEngine(sessionId, channelId = 'default') {
    const log = childLogger(sessionId);

    let session = await db.getSession(sessionId);
    if (!session) { log.error('Session 不存在，跳出'); return; }

    if (session.status === 'PENDING_APPROVAL') {
        log.info('处于 PENDING_APPROVAL，进程安全退出');
        return;
    }

    // ━━━ Channel Routing：按来源群加载专属 Agent 配置 ━━━
    const agentProfile = getAgentProfile(channelId);
    log.info({ channel: channelId, agent: agentProfile.name }, '加载 Agent Profile');

    // 过滤工具注册表，只暴露该 Agent Profile 允许的工具
    const filteredRegistry = Object.fromEntries(
        Object.entries(TOOL_REGISTRY).filter(([name]) =>
            agentProfile.allowedTools.includes(name)
        )
    );

    session.status = 'RUNNING';
    session = await db.updateSession(session);

    let loopCount = 0;
    const MAX_LOOPS      = 8;
    const failureCounter = {};
    const START_TIME     = Date.now(); // ⏱️ Wall Clock 起点

    while (loopCount < MAX_LOOPS) {
        loopCount++;

        // ━━━ Wall Clock 总超时检查（仿 OpenClaw timeoutSeconds）━━━
        const elapsed = Date.now() - START_TIME;
        if (elapsed >= AGENT_TIMEOUT_MS) {
            log.error({ elapsed_ms: elapsed, limit_ms: AGENT_TIMEOUT_MS }, '⏰ Wall Clock 超时，强制熔断');
            session.status = 'FAILED';
            await db.updateSession(session);
            await unbindSession(session.user_id); // 超时后解绑，让用户重发触发新会话
            return;
        }

        log.info({ loop: loopCount, max: MAX_LOOPS, elapsed_ms: elapsed }, 'ReAct 循环');

        // ① 拉取历史上下文
        let messages = await db.getMessages(sessionId);
        if (messages.length === 0) { log.error('无上下文消息，跳出'); break; }

        // ② 黑板注入（优先注入到 system 消息末尾）
        const systemIndex = messages.findIndex(m => m.role === 'system');
        const blackboard  = session.blackboard_context;
        if (systemIndex !== -1 && Object.keys(blackboard).length > 0) {
            messages[systemIndex] = {
                ...messages[systemIndex],
                content: messages[systemIndex].content +
                    `\n\n[已收集情报]:\n${JSON.stringify(blackboard, null, 2)}`,
            };
        }

        // ③ Safeguard 上下文压缩（75% 阈值预防性触发）
        messages = await guardContextWindow(messages, sessionId);

        // ④ 调用 LLM（含 Fallback 链）
        let response;
        try {
            response = await callLLM(messages, filteredRegistry);
            log.info({ model: response.model_used, finish: response.finish_reason }, 'LLM 响应');
        } catch (err) {
            log.error({ err: err.message, code: err.code }, 'LLM 全部 Fallback 耗尽');
            session.status = 'FAILED';
            await db.updateSession(session);
            return;
        }

        // ⑤ Assistant 消息落库
        await db.saveMessage(sessionId, {
            role: 'assistant',
            content: response.content,
            raw_tool_calls: response.raw_tool_calls,
        });

        // ⑥ 任务完成
        if (response.finish_reason === 'stop') {
            session.status = 'RESOLVED';
            session = await db.updateSession(session);
            log.info({ reply: response.content }, '✅ 任务完成');
            
            // 真正将 LLM 的分析报告和执行反馈推送到企微用户端
            await sendTextMessage(session.user_id, response.content);
            
            // Session 完结 → 解绑 Pairing，让用户下次触发新会话
            await unbindSession(session.user_id);
            break;
        }

        // ⑦ Function Calling
        if (response.tool_calls) {
            for (const tool of response.tool_calls) {
                log.info({ tool: tool.name }, '大模型请求工具');

                // 防线 A：DB-RBAC
                const permitted = await checkPermission(session.user_id, tool.name);
                if (!permitted) {
                    log.warn({ user_id: session.user_id, tool: tool.name }, 'RBAC 越权拦截');
                    await db.saveMessage(sessionId, {
                        role: 'tool', tool_call_id: tool.id,
                        content: `ERROR 403: 用户 ${session.user_id} 无权执行 ${tool.name}。礼貌告知权限不足，建议联系 admin_ops 角色负责人审批。`,
                    });
                    continue;
                }

                // 防线 B：Channel 级别工具限制（双重保险）
                if (!agentProfile.allowedTools.includes(tool.name)) {
                    log.warn({ tool: tool.name, channel: channelId }, 'Channel 限制拦截');
                    await db.saveMessage(sessionId, {
                        role: 'tool', tool_call_id: tool.id,
                        content: `ERROR: 工具 ${tool.name} 在当前渠道（${agentProfile.name}）中不可用。如需操作，请前往对应的运维群提交工单。`,
                    });
                    continue;
                }

                // 防线 C：高危 HITL 挂起
                const toolConfig = TOOL_REGISTRY[tool.name] || {};
                if (toolConfig.requiresApproval) {
                    session.status = 'PENDING_APPROVAL';
                    session.pending_tool_call = tool;
                    // 写入审批截止时间，供 watchdog 精确扫描
                    session.approval_deadline = new Date(Date.now() + parseInt(process.env.APPROVAL_TIMEOUT_MS || '1800000', 10));
                    session = await db.updateSession(session);
                    log.info({ tool: tool.name, deadline: session.approval_deadline }, '⏸️ 高危操作挂起，等待人工审批');
                    
                    // 将交互卡片推给主管或当前直接申请人进行复核授权 (使用 WECHAT_ADMIN_ID 环境变量或直接用 session_id 作为 fallback)
                    const approver = process.env.WECHAT_ADMIN_ID || session.user_id;
                    const parsedArgs = typeof tool.arguments === 'string' ? JSON.parse(tool.arguments) : tool.arguments;
                    await sendTemplateCard(approver, sessionId, tool.name, parsedArgs.reason || '管理员审查');
                    
                    return;
                }

                // 退避干预
                if ((failureCounter[tool.name] || 0) >= 3) {
                    log.warn({ tool: tool.name }, '退避干预：连续 3 次失败，注入系统警告');
                    await db.saveMessage(sessionId, {
                        role: 'tool', tool_call_id: tool.id,
                        content: `[系统干预] 工具 ${tool.name} 已连续失败 3 次，请停止调用，转换思路或建议人工介入。`,
                    });
                    continue;
                }

                // 正常执行
                log.info({ tool: tool.name, args: tool.arguments }, '执行工具');
                let result;
                try {
                    result = await executeMCPTool(tool.name, tool.arguments);
                    failureCounter[tool.name] = 0;
                } catch (execErr) {
                    result = `ERROR: ${execErr.message}`;
                    failureCounter[tool.name] = (failureCounter[tool.name] || 0) + 1;
                    log.error({ tool: tool.name, count: failureCounter[tool.name] }, '工具执行失败');
                }

                await db.saveMessage(sessionId, {
                    role: 'tool', tool_call_id: tool.id, content: result,
                });
            }
        }
    }

    if (loopCount >= MAX_LOOPS) {
        session.status = 'FAILED';
        await db.updateSession(session);
        log.error({ max: MAX_LOOPS }, '🔴 步骤超限，强行熔断');
    }
}

module.exports = { runAgentEngine, SYSTEM_PROMPT };