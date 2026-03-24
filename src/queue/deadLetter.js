// src/queue/deadLetter.js
// 审批超时死信处理器
// 当 PENDING_APPROVAL 的 Session 超过 30 分钟无人审批，自动注入拒绝并复苏 Agent

const { enqueueSession } = require('./producer');
const { logger } = require('../utils/logger');
require('dotenv').config();
const pool = require('../db/pool');
const APPROVAL_TIMEOUT_MS = parseInt(process.env.APPROVAL_TIMEOUT_MS || String(30 * 60 * 1000), 10); // 默认 30 分钟
const SCAN_INTERVAL_MS   = parseInt(process.env.WATCHDOG_INTERVAL_MS || String(60 * 1000), 10);     // 每分钟扫描一次

/**
 * 扫描已超时的 PENDING_APPROVAL Session，触发自动拒绝并重新入队
 */
async function scanAndRejectExpiredApprovals() {
    const now = new Date();

    const res = await pool.query(`
        SELECT session_id, pending_tool_call, version, blackboard_context
        FROM omni_sessions
        WHERE status = 'PENDING_APPROVAL'
          AND approval_deadline IS NOT NULL
          AND approval_deadline < $1
    `, [now]);

    if (res.rows.length === 0) return;

    logger.info({ count: res.rows.length }, '[Watchdog] 发现审批超时 Session，启动自动拒绝流程');

    for (const session of res.rows) {
        const log = logger.child({ session_id: session.session_id });
        try {
            const tool = session.pending_tool_call;

            // 1. 注入超时拒绝消息
            await pool.query(`
                INSERT INTO omni_messages (session_id, role, content, tool_call_id)
                VALUES ($1, 'tool', $2, $3)
            `, [
                session.session_id,
                `[系统自动拒绝] 审批等待超时（超过 ${APPROVAL_TIMEOUT_MS / 60000} 分钟无人响应）。操作 ${tool?.name || '未知'} 已被系统取消。请向提单人说明原因，并建议其重新在工作时间提交审批。`,
                tool?.id || null,
            ]);

            // 2. 重置状态机（乐观锁更新，清除 approval_deadline）
            await pool.query(`
                UPDATE omni_sessions
                SET status = 'RUNNING',
                    pending_tool_call = NULL,
                    approval_deadline = NULL,
                    version = version + 1,
                    updated_at = NOW()
                WHERE session_id = $1 AND version = $2
            `, [session.session_id, session.version]);

            // 3. 重新入队（从黑板中恢复 channelId）
            const channelId = session.blackboard_context?.channel_id || 'default';
            await enqueueSession(session.session_id, channelId);
            log.info('[Watchdog] 审批超时自动处理完成，Agent 已复苏');
        } catch (err) {
            log.error({ err: err.message }, '[Watchdog] 处理超时 Session 失败');
        }
    }
}

/**
 * 启动死信队列扫描器（定时轮询）
 */
function startDeadLetterWatchdog() {
    logger.info(`[Watchdog] 审批超时死信扫描器已启动，超时阈值: ${APPROVAL_TIMEOUT_MS / 60000} 分钟，扫描间隔: ${SCAN_INTERVAL_MS / 1000} 秒`);
    setInterval(async () => {
        try {
            await scanAndRejectExpiredApprovals();
        } catch (err) {
            logger.error({ err: err.message }, '[Watchdog] 扫描任务异常');
        }
    }, SCAN_INTERVAL_MS);
}

module.exports = { startDeadLetterWatchdog };
