// src/db/schema.js
// 导出建表 SQL 语句，项目初始化时可直接执行。
// 这些表是 OmniOpsAgent 持久化状态机的基石。

const INIT_SCHEMA_SQL = `
-- 表1：Agent 会话主状态表（The Blackboard）
CREATE TABLE IF NOT EXISTS omni_sessions (
    session_id UUID PRIMARY KEY,
    user_id VARCHAR(100) NOT NULL,            -- 发起人 ID（用于底层 RBAC 鉴权）
    status VARCHAR(50) DEFAULT 'IDLE',        -- 状态机核心: RUNNING, PENDING_APPROVAL, RESOLVED, FAILED
    blackboard_context JSONB DEFAULT '{}',    -- 黑板数据: 存储从图片提取的信息、临时变量等
    pending_tool_call JSONB,                  -- 挂起等待审批的工具快照
    version INTEGER DEFAULT 0,             -- 乐观锁版本号，防止并发写覆盖
    approval_deadline TIMESTAMP,          -- 审批截止时间，由引擎挂起时写入（用于 watchdog 扫描）
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- 表2：Agent 记忆流水表（Context Window）
CREATE TABLE IF NOT EXISTS omni_messages (
    id BIGSERIAL PRIMARY KEY,
    session_id UUID REFERENCES omni_sessions(session_id) ON DELETE CASCADE,
    role VARCHAR(20) NOT NULL,                -- 'system', 'user', 'assistant', 'tool'
    content TEXT,                             -- 消息内容或 JSON 结果
    tool_call_id VARCHAR(100),                -- 关联 LLM 的 tool call ID
    created_at TIMESTAMP DEFAULT NOW()
);

-- 索引：加速大模型提取上下文
CREATE INDEX IF NOT EXISTS idx_messages_session ON omni_messages(session_id, created_at ASC);

-- 表3：RBAC 角色权限表（替代硬编码）
CREATE TABLE IF NOT EXISTS omni_rbac_roles (
    user_id VARCHAR(100) PRIMARY KEY,
    role VARCHAR(50) NOT NULL DEFAULT 'customer_service', -- admin_ops | dev | customer_service
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- 预设角色种子数据
INSERT INTO omni_rbac_roles (user_id, role) VALUES
    ('user_architect_01', 'admin_ops'),
    ('user_dev_99',       'dev'),
    ('user_intern_02',    'customer_service')
ON CONFLICT (user_id) DO NOTHING;

-- 索引：等待审批的 Session（用于 watchdog 扫描）
CREATE INDEX IF NOT EXISTS idx_sessions_pending ON omni_sessions(status, approval_deadline)
    WHERE status = 'PENDING_APPROVAL' AND approval_deadline IS NOT NULL;
`;

module.exports = {
    INIT_SCHEMA_SQL
};