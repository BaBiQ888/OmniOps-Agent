// src/db/sessionStore.js
// 基于 PostgreSQL 的持久化存储层，含乐观锁与完整的 tool_calls 格式支持
const pool = require('./pool');

class SessionStore {
    /**
     * 创建或获取现有 Session（同时写入初始 system prompt）
     */
    static async getOrCreateSession(sessionId, userId, systemPrompt = null) {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');

            const insertRes = await client.query(`
                INSERT INTO omni_sessions (session_id, user_id, status, version)
                VALUES ($1, $2, 'IDLE', 0)
                ON CONFLICT (session_id) DO NOTHING
                RETURNING *;
            `, [sessionId, userId]);

            // 如果是全新创建的 Session，写入初始 system 消息
            if (insertRes.rows.length > 0 && systemPrompt) {
                await client.query(`
                    INSERT INTO omni_messages (session_id, role, content)
                    VALUES ($1, 'system', $2);
                `, [sessionId, systemPrompt]);
            }

            await client.query('COMMIT');
        } catch (e) {
            await client.query('ROLLBACK');
            throw e;
        } finally {
            client.release();
        }
        return this.getSession(sessionId);
    }

    /**
     * 获取 Session 信息及黑板数据
     */
    static async getSession(sessionId) {
        const res = await pool.query('SELECT * FROM omni_sessions WHERE session_id = $1', [sessionId]);
        return res.rows[0];
    }

    /**
     * 乐观锁更新 Session 状态机
     * 若并发修改导致版本号冲突，抛出 ConcurrentModificationError
     */
    static async updateSession(session) {
        const oldVersion = session.version;
        const newVersion = oldVersion + 1;

        const res = await pool.query(`
            UPDATE omni_sessions 
            SET status = $1,
                blackboard_context = $2,
                pending_tool_call = $3,
                version = $4,
                approval_deadline = $5,
                updated_at = NOW()
            WHERE session_id = $6 AND version = $7
            RETURNING *;
        `, [
            session.status,
            session.blackboard_context,
            session.pending_tool_call ? JSON.stringify(session.pending_tool_call) : null,
            newVersion,
            session.approval_deadline || null,
            session.session_id,
            oldVersion,
        ]);

        if (res.rows.length === 0) {
            const err = new Error(`[ConcurrentModification] Session ${session.session_id} version mismatch (expected ${oldVersion}). 另一进程已修改，请重试。`);
            err.code = 'CONCURRENT_MODIFICATION';
            throw err;
        }

        return res.rows[0]; // 返回带有最新 version 的 session
    }

    /**
     * 保存消息（支持三种格式）
     * - 普通消息 (user/system/tool)：{ role, content, tool_call_id }
     * - assistant 纯文字：{ role: 'assistant', content }
     * - assistant 调用工具：{ role: 'assistant', content: null, raw_tool_calls: [...] }
     */
    static async saveMessage(sessionId, message) {
        // 若为 assistant 调用工具，将原始 tool_calls 数组序列化存储
        const content = message.raw_tool_calls
            ? JSON.stringify(message.raw_tool_calls)
            : (message.content ?? null);

        const res = await pool.query(`
            INSERT INTO omni_messages (session_id, role, content, tool_call_id)
            VALUES ($1, $2, $3, $4)
            RETURNING *;
        `, [
            sessionId,
            message.role,
            content,
            message.tool_call_id || null,
        ]);
        return res.rows[0];
    }

    /**
     * 拉取上下文窗口（供大模型构建 Prompt）
     * 自动还原 assistant 的 tool_calls 数组格式
     */
    static async getMessages(sessionId, limit = 50) {
        const res = await pool.query(`
            SELECT role, content, tool_call_id 
            FROM omni_messages 
            WHERE session_id = $1 
            ORDER BY created_at ASC
            LIMIT $2;
        `, [sessionId, limit]);

        return res.rows.map(row => {
            if (row.role === 'assistant') {
                try {
                    const parsed = JSON.parse(row.content);
                    // 如果解析出来是数组，说明是 tool_calls
                    if (Array.isArray(parsed)) {
                        return { role: 'assistant', content: null, tool_calls: parsed };
                    }
                } catch (_) { /* 纯文字消息，正常返回 */ }
                return { role: 'assistant', content: row.content };
            }

            const msg = { role: row.role, content: row.content };
            if (row.tool_call_id) msg.tool_call_id = row.tool_call_id;
            return msg;
        });
    }

    static async close() {
        await pool.end();
    }
}

module.exports = SessionStore;