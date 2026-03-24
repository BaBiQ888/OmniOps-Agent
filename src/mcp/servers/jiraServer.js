// src/mcp/servers/jiraServer.js
// Jira MCP Server 真实接入版 (带 Mock 降级)

const { logger } = require('../../utils/logger');
require('dotenv').config();

const JIRA_BASE_URL  = process.env.JIRA_BASE_URL || '';
const JIRA_USERNAME  = process.env.JIRA_USERNAME || '';
const JIRA_API_TOKEN = process.env.JIRA_API_TOKEN || '';
const JIRA_PROJECT   = process.env.JIRA_PROJECT_KEY || 'OPS';

/**
 * 在 Jira 创建工单
 */
async function createJiraTicket({ summary, description, assignee, priority = 'Medium' }) {
    logger.info({ summary, assignee, priority }, '[Jira MCP] 执行建单操作');

    // 缺少配置则进入 Mock 模式
    if (!JIRA_BASE_URL || !JIRA_USERNAME || !JIRA_API_TOKEN) {
        logger.warn('[Jira MCP] 未配置完整凭证，进入 Mock 开发模式，不实际请求 Jira');
        return JSON.stringify({
            status: 'success',
            ticket_url: `https://jira.mock.local/browse/${JIRA_PROJECT}-${Math.floor(Math.random() * 1000) + 1000}`,
            message: '由于未配置 JIRA_BASE_URL，已模拟建单成功。'
        });
    }

    try {
        const payload = {
            fields: {
                project: { key: JIRA_PROJECT },
                summary: summary,
                description: description,
                issuetype: { name: 'Bug' } // 默认建 Bug
            }
        };

        if (assignee) {
            // 这里根据实际 Jira 环境决定是 name 还是 accountId
            payload.fields.assignee = { name: assignee };
        }

        const res = await fetch(`${JIRA_BASE_URL}/rest/api/2/issue`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Basic ${Buffer.from(`${JIRA_USERNAME}:${JIRA_API_TOKEN}`).toString('base64')}`
            },
            body: JSON.stringify(payload)
        });

        if (!res.ok) {
            const errorData = await res.text();
            throw new Error(`Jira API 返回 ${res.status}: ${errorData}`);
        }

        const data = await res.json();
        const ticketUrl = `${JIRA_BASE_URL}/browse/${data.key}`;

        logger.info({ key: data.key }, '[Jira MCP] 建单成功');
        return JSON.stringify({
            status: 'success',
            ticket_id: data.key,
            ticket_url: ticketUrl,
            message: `Jira 工单 ${data.key} 已成功创建。`
        });

    } catch (err) {
        logger.error({ err: err.message }, '[Jira MCP] 建单失败');
        throw new Error(`Jira 建单执行失败: ${err.message}`);
    }
}

const TOOLS = { create_jira_ticket: createJiraTicket };

async function handleMCPRequest(toolName, args) {
    if (!TOOLS[toolName]) {
        throw new Error(`Jira MCP Server: unknown tool "${toolName}"`);
    }
    return TOOLS[toolName](args);
}

module.exports = { handleMCPRequest };
