// src/gateway/webhook.js
// 接入层终极版：Session Pairing + 入站防抖 + Channel 路由 + 语音 ASR + 签名验证

const express    = require('express');
const { randomUUID } = require('crypto');
const db         = require('../db/sessionStore');
const { executeMCPTool }     = require('../mcp/client');
const { enqueueSession }     = require('../queue/producer');
const { wechatAuth }         = require('../middleware/wechatAuth');
const { transcribeVoice }    = require('./voice');
const { getAgentProfile }    = require('../config/agentProfiles');
const { getActiveSession, bindSession } = require('../utils/sessionPairing');
const { bufferInboundMessage, flushBuffer, DEBOUNCE_MS } = require('../utils/inboundDebounce');
const { logger }  = require('../utils/logger');
const OpenAI = require('openai');

const dashscopeClient = new OpenAI({
    apiKey: process.env.DASHSCOPE_API_KEY || 'dummy_key',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
});

const router = express.Router();

// =====================================================================
// 企微 GET 接入验证
// =====================================================================
router.get('/wechat_message', wechatAuth, (_req, res) => res.send('ok'));

/**
 * 视觉降维：对接通义千问 Qwen-VL 解析严重报警截图
 */
async function parseImageToBlackboard(imageUrl, sessionId) {
    const log = logger.child({ session_id: sessionId });
    log.info({ imageUrl }, '[Vision] 调用 Qwen-VL 解析图片');
    try {
        if (!process.env.DASHSCOPE_API_KEY) {
            log.warn('[Vision] 未配置 DASHSCOPE_API_KEY，降级为 Mock');
            return { extracted_error: 'OOM', trace_id: 'req-123', severity: 'HIGH' };
        }
        
        const response = await dashscopeClient.chat.completions.create({
            model: "qwen-vl-max",
            messages: [
                {
                    role: "user",
                    content: [
                        { type: "image_url", image_url: { url: imageUrl } },
                        { type: "text", text: "你是一个运维图片解析器。提取截图中的 trace_id，报错主要内容 (extracted_error)，并判断危害等级 (severity: LOW/MEDIUM/HIGH/CRITICAL)。请只返回合法的 JSON 对象，包含字段 extracted_error, trace_id, severity，绝对不要包括 md 代码块标记和其他文本。" }
                    ]
                }
            ]
        });
        
        const content = response.choices[0].message.content.trim();
        const jsonStr = content.replace(/^```json|^```/i, '').replace(/```$/, '').trim();
        const result = JSON.parse(jsonStr);
        
        log.info({ result }, '[Vision] 图片降维解析成功');
        return {
            extracted_error: result.extracted_error || '未知报错',
            trace_id: result.trace_id || 'UNKNOWN',
            severity: result.severity || 'MEDIUM',
        };
    } catch (err) {
        log.error({ err: err.message }, '[Vision] Qwen-VL 解析失败');
        return { extracted_error: '降维解析失败', trace_id: 'UNKNOWN', severity: 'UNKNOWN' };
    }
}

/**
 * 获取或创建 Session
 * 优先级：① Redis Pairing（已有活跃 session）→ ② 客户端传入 session_id → ③ 新建
 */
async function resolveSession(userId, clientSessionId, channelId) {
    // ① Redis Pairing（最优先，无需客户端传参）
    const pairedId = await getActiveSession(userId);
    if (pairedId) {
        const existing = await db.getSession(pairedId);
        if (existing && existing.status !== 'RESOLVED' && existing.status !== 'FAILED') {
            logger.debug({ userId, sessionId: pairedId }, '[Pairing] 复用已绑定 Session');
            return { session: existing, isNew: false };
        }
        // Pairing 指向的 session 已完结，清理后新建
    }

    // ② 客户端传入（兼容旧调用方）
    if (clientSessionId) {
        const existing = await db.getSession(clientSessionId);
        if (existing && existing.status !== 'RESOLVED' && existing.status !== 'FAILED') {
            await bindSession(userId, clientSessionId); // 同步到 Pairing
            return { session: existing, isNew: false };
        }
    }

    // ③ 新建 Session，使用 Channel 专属 System Prompt
    const profile = getAgentProfile(channelId);
    const newId   = randomUUID();
    const session = await db.getOrCreateSession(newId, userId, profile.systemPrompt);
    // 将 channel_id 写入黑板，供 HITL 回调和 deadLetter 复苏时读取
    session.blackboard_context = { ...session.blackboard_context, channel_id: channelId };
    await db.updateSession(session);
    await bindSession(userId, newId);
    logger.info({ userId, sessionId: newId, channel: channelId, agent: profile.name }, '[Pairing] 新建并绑定 Session');
    return { session: await db.getSession(newId), isNew: true };
}

// =====================================================================
// 接口 1 & 2 融合：企微消息入口（文字/图片/语音/事件）与防抖
// =====================================================================
router.post('/wechat_message', wechatAuth, async (req, res) => {
    try {
        let user_id, text, image_url, voice_url, clientSessionId;
        let channelId = 'default';

        // 1. 数据来源嗅探与格式打平
        if (req.wechatPayload) {
            const xml = req.wechatPayload;
            user_id = xml.FromUserName;

            // 审批事件分支 (template_card_event)
            if (xml.MsgType === 'event' && xml.Event === 'template_card_event') {
                const session_id = xml.TaskId;
                const approver_id = xml.FromUserName;
                
                // 提取用户点击的按钮标识
                let action = xml.EventKey; 
                if (!action && xml.SelectedItems && xml.SelectedItems.SelectedItem) {
                    const item = Array.isArray(xml.SelectedItems.SelectedItem) 
                        ? xml.SelectedItems.SelectedItem[0] 
                        : xml.SelectedItems.SelectedItem;
                    action = item.OptionIds;
                }
                
                await handleApprovalEvent(session_id, action, approver_id, res);
                return; // 直接返回，不进入排障 Agent 对话流
            }

            // 常规消息分支
            if (xml.MsgType === 'text') {
                text = xml.Content;
            } else if (xml.MsgType === 'image') {
                image_url = xml.PicUrl;
            } else if (xml.MsgType === 'voice') {
                voice_url = xml.MediaId;
                text = xml.Recognition || '';
            } else {
                logger.info({ msgType: xml.MsgType }, '收到暂不支持的企微消息类型');
                return res.status(200).send('success');
            }
        } else {
            // 降级：走直连 JSON 模式（供测试或内部服务直接发起）
            ({
                user_id, text, image_url, voice_url,
                session_id: clientSessionId,
                channel_id: channelId = 'default'
            } = req.body);
        }

        if (!user_id) {
            return res.status(400).json({ error: 'user_id 提取失败' });
        }

        // ━━━ 入站防抖（仿 OpenClaw debounceMs + cap + drop:"old"）━━━
        const incomingText = text || '';
        const { shouldProcess, bufferedText } = await bufferInboundMessage(user_id, incomingText);

        // 企微要求 5s 内收包回复，否则会重试
        if (!res.headersSent) {
            if (req.wechatPayload) res.status(200).send('success');
            else res.status(200).json({ status: 'received' });
        }

        if (!shouldProcess && !image_url && !voice_url) return;

        await new Promise(r => setTimeout(r, DEBOUNCE_MS));
        const flushedText  = await flushBuffer(user_id);
        const finalText    = [incomingText, flushedText].filter(Boolean).join('\n').trim();

        // ━━━ Session Pairing 解析 ━━━
        const { session, isNew } = await resolveSession(user_id, clientSessionId, channelId);
        let { session_id: sessionId } = session;
        const log = logger.child({ session_id: sessionId, user_id, channel: channelId });

        let messageText = finalText;
        if (voice_url) {
            try {
                messageText = await transcribeVoice(voice_url, sessionId);
                log.info({ transcribed: messageText }, '[ASR] 语音转录完成');
            } catch (err) {
                log.warn({ err: err.message }, '[ASR] 转录失败，降级为原文字');
                messageText = finalText || '（语音转录失败）';
            }
        }

        if (image_url) {
            const extracted = await parseImageToBlackboard(image_url, sessionId);
            session.blackboard_context = { ...session.blackboard_context, ...extracted };
            await db.updateSession(session);
        }

        if (messageText) {
            await db.saveMessage(sessionId, { role: 'user', content: messageText });
        }

        await enqueueSession(sessionId, channelId);
        log.info({ isNew }, '工单已入队');

    } catch (err) {
        logger.error({ err: err.message }, '[Gateway] /wechat_message 异常');
        if (!res.headersSent) res.status(500).send('Internal Error');
    }
});

// =====================================================================
// 抽取独立审批执行逻辑
// =====================================================================
async function handleApprovalEvent(session_id, action, approver_id, res) {
    let session = await db.getSession(session_id);
    const log   = logger.child({ session_id, approver_id });

    if (!session || session.status !== 'PENDING_APPROVAL') {
        log.warn('工单状态异常或未挂起，忽略该事件');
        if (!res.headersSent) res.status(200).send('success');
        return;
    }

    const tool = session.pending_tool_call;
    log.info({ action, tool: tool?.name }, '[HITL] 审批回调抵达');

    if (action === 'APPROVE') {
        let result;
        try {
            result = await executeMCPTool(tool.name, tool.arguments);
        } catch(e) {
            result = `ERROR: ${e.message}`;
        }
        await db.saveMessage(session_id, {
            role: 'tool', tool_call_id: tool.id,
            content: `[Human Approved by ${approver_id}] Result: ${result}`,
        });
        log.info('[HITL] ✅ 审批通过，工具已执行');
    } else {
        await db.saveMessage(session_id, {
            role: 'tool', tool_call_id: tool.id,
            content: `[REJECTED by ${approver_id}] 操作被主管拒绝，请向提单人致歉并给出替代建议。`,
        });
        log.info('[HITL] ❌ 审批拒绝');
    }

    session.status = 'RUNNING';
    session.pending_tool_call = null;
    await db.updateSession(session);

    const channelId = session.blackboard_context?.channel_id || 'default';
    await enqueueSession(session_id, channelId);
    log.info('Agent 已复苏并重新入队');

    if (!res.headersSent) {
        if (res.req && res.req.wechatPayload) res.status(200).send('success');
        else res.status(200).json({ status: 'resumed', session_id });
    }
}

// 兼容老调用方：如果还有用 JSON POST /agent_approval 的
router.post('/agent_approval', wechatAuth, async (req, res) => {
    try {
        const { session_id, action, approver_id } = req.body;
        if (!session_id || !action || !approver_id) {
            return res.status(400).json({ error: '缺少必填字段' });
        }
        await handleApprovalEvent(session_id, action, approver_id, res);
    } catch (err) {
        logger.error({ err: err.message }, '[Gateway] /agent_approval 异常');
        if (!res.headersSent) res.status(500).json({ error: '内部错误' });
    }
});

module.exports = router;