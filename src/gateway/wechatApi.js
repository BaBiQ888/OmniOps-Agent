// src/gateway/wechatApi.js
// 企微 API 通信封装：获取 Token、发普通文本、发互动审批卡片

const { logger } = require('../utils/logger');
require('dotenv').config();

const CORP_ID = process.env.WECHAT_CORP_ID;
const CORP_SECRET = process.env.WECHAT_CORP_SECRET;
const AGENT_ID = process.env.WECHAT_AGENT_ID;

let accessTokenObj = { token: null, expiresAt: 0 };

async function getAccessToken() {
    if (!CORP_ID || !CORP_SECRET) {
        throw new Error('Missing WECHAT_CORP_ID or WECHAT_CORP_SECRET');
    }
    
    // Check cache
    if (accessTokenObj.token && Date.now() < accessTokenObj.expiresAt) {
        return accessTokenObj.token;
    }

    logger.info('[WeCom] 正在向企微服务器获取新的 Access Token');
    const url = `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${CORP_ID}&corpsecret=${CORP_SECRET}`;
    const res = await fetch(url);
    const data = await res.json();
    
    if (data.errcode !== 0) {
        throw new Error(`[WeCom] 获取 Token 失败: ${data.errmsg}`);
    }

    // 预留 5 分钟安全缓冲期（微信默认 7200s）
    accessTokenObj = {
        token: data.access_token,
        expiresAt: Date.now() + (data.expires_in - 300) * 1000
    };
    
    return accessTokenObj.token;
}

/**
 * 发送普通文本消息
 */
async function sendTextMessage(userId, text) {
    if (!CORP_ID) {
        logger.info({ userId, length: text.length }, '[WeCom Mock] 下发文本消息已打印 (未实际发出，因环境变量缺失)');
        return;
    }

    try {
        const token = await getAccessToken();
        const url = `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${token}`;
        
        const payload = {
            touser: userId,
            msgtype: 'text',
            agentid: AGENT_ID,
            text: { content: text },
            safe: 0
        };

        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        const data = await res.json();
        if (data.errcode !== 0) {
            logger.error({ err: data.errmsg, code: data.errcode }, '[WeCom] 文本消息下发失败');
        } else {
            logger.info({ userId }, '[WeCom] 文本下发到达');
        }
    } catch (err) {
        logger.error({ err: err.message }, '[WeCom] 文本消息下发异常');
    }
}

/**
 * 发送任务审批交互卡片
 */
async function sendTemplateCard(userId, sessionId, toolName, reason) {
    if (!CORP_ID) {
        logger.info({ userId, sessionId, toolName, reason }, '[WeCom Mock] 下发审批交互卡片 (未实际发出，仅演示结构)');
        return;
    }

    try {
        const token = await getAccessToken();
        const url = `https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=${token}`;
        
        const payload = {
            touser: userId,
            msgtype: 'template_card',
            agentid: AGENT_ID,
            template_card: {
                card_type: 'button_interaction',
                main_title: {
                    title: '⚠️ 运维 Agent 高危操作审批',
                    desc: `即将执行工具: ${toolName}`
                },
                sub_title_text: `原因说明: ${reason || 'Registry 配置拦截'}`,
                task_id: sessionId, // 这个 id 将会随着按钮点击 POST 到我们的网关 webhook
                button_selection: {
                    question_key: 'action', // 这个代表用户点击后回传的 key 名称
                    title: '请审阅风险并作出决定',
                    option_list: [
                        { id: 'APPROVE', text: '🟢 同意执行授权' },
                        { id: 'REJECT', text: '🔴 驳回危险请求' }
                    ]
                },
                button_list: [
                    { type: 1, text: '提交最终审批', style: 1, key: 'submit_approval' }
                ]
            }
        };

        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload)
        });
        
        const data = await res.json();
        if (data.errcode !== 0) {
            logger.error({ err: data.errmsg }, '[WeCom] 审批卡片下发失败');
        } else {
            logger.info({ userId, sessionId }, '[WeCom] 互动审批任务卡片已触达手机端');
        }
    } catch (err) {
        logger.error({ err: err.message }, '[WeCom] 审批卡片下发网络异常');
    }
}

module.exports = { sendTextMessage, sendTemplateCard };
