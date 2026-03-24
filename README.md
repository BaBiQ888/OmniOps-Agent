# 🚀 OmniOps Agent
> **企业级多模态自动化运维中枢 (Enterprise Omni-Modal IT Operations Agent)**

OmniOps Agent 是一款专为高并发现网运维打造的 AI 原生排障机器人。它深度集成了**企业微信**工作流，并基于纯粹的 Node.js 异步状态机重写了传统的 ReAct 引擎。它不仅能看懂监控截图、听懂故障语音，还能直接操作 K8s、ELK 弹性伸缩和重启止损。

最重要的是：**它带有极高防御级别的人类在回路（HITL）拦截体系，不会在这个世界上干出一件不受您控制的高危事故。**

---

## 🌟 核心特性 (Key Features)

### 1. 📲 多模态企微原生体验
*   **长图降维解析**：运维团队随手丢进群里的 grafana 报错图，会被 Qwen-VL-Max 秒级抽取出 `trace_id` 与严重级别，并转化为高信噪比 JSON，从根本上防止把图喂给主 LLM 造成的推理降智与高昂 Token。
*   **语音懒加载转录**：开会时随手说一句“白屏了”，底层 Whisper ASR 将无缝流式转录。
*   **合并防抖与会话追踪**：针对一秒内连发的 5 条急躁排障废话，我们在入站侧加注了基于 `user_id` 和文本内容的 MD5 双防抖，保护您的 OpenAI 并发通道。

### 2. 🛡️ 工业级状态流转
*   **100% 告别 LangChain**：抛弃了黑盒般的上层框架，核心引擎就是一行透明的 `while (loopCount < 8)`。所有的状态数据均序列化至 PostgreSQL 的 `omni_sessions` 持久层。
*   **版本控制的乐观锁**：采用数据库级锁定（`version = X`），天生免疫网络抖动引起的并发执行错乱。
*   **断点续传（Saga-like）**：死机了？强推了？都没事。BullMQ 队列系统支持从上一次断点的 Tool Call 中原地满血复活。

### 3. 🚦 人类在回路与高危零信任 (HITL)
*   **强制交互卡片**：如果 Agent 想删缓存（`delete_cache`）、重启 Pod（`restart_pod`）或扩容机器（`scale_up`）。它会被引擎在第一时间强行挂起（`PENDING_APPROVAL`）。
*   **真·无服务架构挂起**：与某些轮询等结果的玩具框架不同。OmniOps 会直接弹出企微卡片给总监，然后 **杀掉自身 Node 进程并释放内存**。只有当主管点击了【同意重启】后，进程才会被 Webhook 唤醒复苏。
*   **看门狗熔断**：如果没有人点同意，半小时后看门狗 `deadLetter.js` 将自动判定拒绝，Agent 将体面地回群里道歉并自动关闭工单。

### 4. 🕸️ L3 联邦工具网络支持 (MCP)
基于 MCP 协议打造的标准化运维中枢，工具挂载随插随用并带有独立熔断器：
1. **ELK 日志溯源** (`query_logs`)：精准深挖 TraceID。
2. **K8s 集群实操** (`restart_pod`, `scale_up`, `delete_cache`)：基于自适应鉴权（LoadFromCluster fallback），安全下发原生动作。
3. **Jira 工单留痕** (`create_jira_ticket`)：疑难杂症修不好怎么办？让 Agent 自己建 Jira 工单艾特对应开发流转！

---

## 🛠️ 项目架构概览

```
src/
├── config/           # Agent 多渠道设定 (客服通道、核心运维通道)
├── engine/           # 核心原生 ReAct Loop 流水线与 WallClock 计时器
├── gateway/          # API 接入层 (企微、防抖、图片降维、语音挂载)
├── llm/              # LLM 通信层并带有严格的串行 Fallback 熔断降级链
├── mcp/              # MCP 工具联邦系统与 registry
├── middleware/       # 企微消息 AES/XML 编解码拦截器
├── queue/            # 异步任务高可用调度系统
├── utils/            # 抽离的核心小工具 (防暴日志截断、上下文压缩保障等)
└── db/               # PostgreSQL 底层单例弹性连接池及状态机
```

## 🚀 极速部署指南

本项目内置了所有线上部署所需的环境，您只需要三分钟即可看到效果：

### 前置要求
- 获取您专属的企业微信 **开发者凭证** (CorpID / Token / AES)
- 配置一套 LLM **API Key** (推荐 OpenAI GPT-4o 系列，内置 DashScope 降级支持)

### 选项 A：本地测试一键拉起
复制一份 `.env.example` 改名为 `.env` 并填入密钥参数，随后执行：
```bash
docker-compose up -d --build
```
即可在本地生成附带 PostgreSQL 15 与 Redis 7 的完整闭环系统！

### 选项 B：推入 Kubernetes (纯血生产环境)
针对最高安全级别的私有云，在 `k8s/` 目录下准备了标准清单文件。
不仅有 `deployment.yaml`，还涵盖了针对 Agent 的精细化原生授权。
```bash
kubectl apply -f k8s/rbac.yaml
kubectl apply -f k8s/deployment.yaml
# 为 Agent 赋予恰到好处的能力边界（如只能重启 / 重建特定 Pod）
```

---
> *“用最传统的软件工程手腕，缝合不可控的奇点大模型。” —— OmniOps Architectural Vision*
