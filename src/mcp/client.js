// src/mcp/client.js
// MCP 联邦路由层：将工具调用分发到对应的 MCP Server
// 生产环境中，每个 Server 是独立的内网微服务（JSON-RPC over HTTP/SSE）
// 当前阶段：路由到本地 Server 模块

const { TOOL_REGISTRY } = require('./registry');
const elkServer = require('./servers/elkServer');
const k8sServer = require('./servers/k8sServer');
const jiraServer = require('./servers/jiraServer');
const { logger } = require('../utils/logger');

// Server 路由表：工具名 → MCP Server 处理器
const SERVER_ROUTER = {
    query_logs:  elkServer,
    restart_pod: k8sServer,
    scale_up:    k8sServer,
    delete_cache: k8sServer,
    create_jira_ticket: jiraServer,
};

// 熔断器状态记录：{ serverName -> { failures, openUntil } }
const circuitBreakers = {};
const CIRCUIT_THRESHOLD = 3;         // 连续失败 3 次开启熔断
const CIRCUIT_OPEN_MS   = 30 * 1000; // 熔断持续 30 秒

function isCircuitOpen(serverName) {
    const cb = circuitBreakers[serverName];
    if (!cb) return false;
    if (cb.openUntil && Date.now() < cb.openUntil) return true;
    if (cb.openUntil && Date.now() >= cb.openUntil) {
        // Half-open：重置，允许一次试探
        circuitBreakers[serverName] = { failures: 0, openUntil: null };
    }
    return false;
}

function recordSuccess(serverName) {
    circuitBreakers[serverName] = { failures: 0, openUntil: null };
}

function recordFailure(serverName) {
    const cb = circuitBreakers[serverName] || { failures: 0, openUntil: null };
    cb.failures += 1;
    if (cb.failures >= CIRCUIT_THRESHOLD) {
        cb.openUntil = Date.now() + CIRCUIT_OPEN_MS;
        logger.warn({ server: serverName, openUntil: new Date(cb.openUntil).toISOString() },
            '[MCP] 熔断器已开启');
    }
    circuitBreakers[serverName] = cb;
}

/**
 * 通过 MCP 协议路由至内网微服务工具
 * @param {string} toolName - 工具名
 * @param {string|Object} argsStr - 工具参数（字符串或对象）
 */
async function executeMCPTool(toolName, argsStr) {
    let args;
    try {
        args = typeof argsStr === 'string' ? JSON.parse(argsStr) : argsStr;
    } catch (_) {
        return 'ERROR: JSON 解析失败，请检查你输出的 arguments 格式。';
    }

    const server = SERVER_ROUTER[toolName];
    const serverName = toolName.includes('jira') ? 'jira' : (toolName.includes('log') ? 'elk' : 'k8s');

    if (!server) {
        return `ERROR: Tool "${toolName}" 未在 MCP 联邦网络中注册。`;
    }

    // 熔断器检查
    if (isCircuitOpen(serverName)) {
        logger.warn({ toolName, serverName }, '[MCP] 熔断器开启，拒绝调用');
        return `ERROR: 内网微服务 [${serverName}] 暂时不可用（熔断中），请稍后重试。`;
    }

    logger.info({ toolName, args }, `[MCP] 路由至 ${serverName} Server`);

    try {
        const result = await Promise.race([
            server.handleMCPRequest(toolName, args),
            new Promise((_, reject) =>
                setTimeout(() => reject(new Error('MCP 调用超时（10s）')), 10000)
            ),
        ]);
        recordSuccess(serverName);
        return result;
    } catch (err) {
        recordFailure(serverName);
        logger.error({ toolName, serverName, err: err.message }, '[MCP] 工具执行失败');
        return `ERROR: 工具 ${toolName} 执行失败: ${err.message}`;
    }
}

function getAvailableTools() {
    return Object.values(TOOL_REGISTRY).map(t => t.schema);
}

module.exports = { executeMCPTool, getAvailableTools, TOOL_REGISTRY };