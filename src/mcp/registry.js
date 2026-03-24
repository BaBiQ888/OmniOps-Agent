// src/mcp/registry.js
// 联邦工具的 Schema 注册表。
// 注意：这里的 description 是写给大模型（文科生）看的，必须包含详尽的业务上下文和防呆指南。

const TOOL_REGISTRY = {
    "query_logs": {
        requiresApproval: false, // 读操作，无需人类审批
        schema: {
            name: "query_logs",
            description: "当用户提供报错截图、TraceID 或要求排查系统异常时调用此工具。必须传入精确的 trace_id 或 error_keyword。注意：该工具去 ELK 查日志耗时较长，请先告知用户‘正在检索日志’。如果返回的数据为空，不要瞎编原因，请如实告知用户未查到相关日志。",
            parameters: {
                type: "object",
                properties: {
                    trace_id: { type: "string", description: "从截图或对话中提取的唯一追踪 ID，如 req-123" },
                    time_range: { type: "string", description: "查询时间范围，如 'last_10_mins', 'today'" }
                },
                required: ["trace_id"]
            }
        }
    },
    "restart_pod": {
        requiresApproval: true, // ⚠️ 高危写操作，底层引擎会强制挂起并推企微审批卡片
        schema: {
            name: "restart_pod",
            description: "危险操作！当且仅当查明日志确认是 OOM（内存溢出）或连接池爆满，且需要紧急恢复服务时调用。必须传入需要重启的 Pod IP。调用此工具后，系统会自动向总监发送审批卡片，你不需要自己发确认消息。",
            parameters: {
                type: "object",
                properties: {
                    ip_address: { type: "string", description: "需要重启的目标服务器或 Pod IP" },
                    reason: { type: "string", description: "重启原因的简短总结，将显示在审批卡片上" }
                },
                required: ["ip_address", "reason"]
            }
        }
    },
    "scale_up": {
        requiresApproval: true, // ⚠️ 高危写操作
        schema: {
            name: "scale_up",
            description: "当监测到业务流量激增、CPU/Memory 占用过高导致性能瓶颈时调用此工具扩容目标服务。执行完毕后，K8s 会自动拉起新的实例以分担压力。",
            parameters: {
                type: "object",
                properties: {
                    deployment: { type: "string", description: "需要扩容的目标 Deployment 名称" },
                    namespace: { type: "string", description: "Deployment 所在的 Kubernetes Namespace，默认 default" },
                    replicas: { type: "number", description: "需要扩容达到的目标副本总数 (如 3 或 5)" }
                },
                required: ["deployment", "replicas"]
            }
        }
    },
    "delete_cache": {
        requiresApproval: true, // ⚠️ 高危操作
        schema: {
            name: "delete_cache",
            description: "当分析出可能因为缓存脏数据、上游配置更新未生效引起的业务白屏或一致性异常时调用此工具。它会直接重建对应的缓存 Pod 以强制刷新状态。",
            parameters: {
                type: "object",
                properties: {
                    target: { type: "string", description: "需要清理的缓存节点关键字，例如 'redis' 或 'memcached'" },
                    namespace: { type: "string", description: "缓存节点所在的 Namespace，默认 default" }
                },
                required: ["target"]
            }
        }
    },
    "create_jira_ticket": {
        requiresApproval: false, // 建单为无害记录操作，视需求可改为 true
        schema: {
            name: "create_jira_ticket",
            description: "当查明故障原因且自动修复失败，或需要转由对应研发/运维团队跟进时调用。必须传入标题、描述和指派人。这会在 Jira 项目中自动建立一个 Ticket 并返回 Issue URL 给用户。",
            parameters: {
                type: "object",
                properties: {
                    summary: { type: "string", description: "故障摘要或问题标题" },
                    description: { type: "string", description: "详细报错上下文、诊断结果及建议动作" },
                    assignee: { type: "string", description: "建议处理人的研发或运维账号名 (可选)" },
                    priority: { type: "string", description: "问题的严重程度：Highest, High, Medium, Low，默认 Medium" }
                },
                required: ["summary", "description"]
            }
        }
    }
};

module.exports = {
    TOOL_REGISTRY
};