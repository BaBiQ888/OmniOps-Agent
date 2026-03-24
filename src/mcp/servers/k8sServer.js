// src/mcp/servers/k8sServer.js
// K8s MCP Server 骨架：已接入真实 @kubernetes/client-node
// 生产部署时，此文件由 K8s 运维组独立维护。主 Agent 无需持有 K8s kubeconfig/Token。
// 高危操作（restart_pod/scale_up）已在 registry 标记 requiresApproval，HITL 审批后方可执行

const { logger } = require('../../utils/logger');
const k8s = require('@kubernetes/client-node');
require('dotenv').config();

// 初始化 K8s 客户端 (优先读取 Pod 内 ServiceAccount，失败则回退到本地 ~/.kube/config)
const kc = new k8s.KubeConfig();
try {
    kc.loadFromCluster();
    logger.info('[K8s MCP] 成功加载集群内 ServiceAccount 凭证');
} catch (e) {
    logger.warn('[K8s MCP] 无法加载集群内凭证，将回退到本地 Default KubeConfig');
    kc.loadFromDefault();
}
const coreV1Api = kc.makeApiClient(k8s.CoreV1Api);
const appsV1Api = kc.makeApiClient(k8s.AppsV1Api);

/**
 * 重启 Pod（高危操作，需人类审批后才由系统调用）
 */
async function restartPod({ ip_address, reason }) {
    logger.info({ ip_address, reason }, '[K8s MCP] 执行 Pod 重启');
    try {
        // 1. 通过 IP 查找全局 Pod
        const podsRes = await coreV1Api.listPodForAllNamespaces();
        const targetPod = podsRes.body.items.find(p => p.status.podIP === ip_address);

        if (!targetPod) {
            return JSON.stringify({ status: 'error', message: `未找到 IP 为 ${ip_address} 的 Pod` });
        }

        const name = targetPod.metadata.name;
        const namespace = targetPod.metadata.namespace;

        // 2. 执行删除让 Deployment 重建 (模拟重启)
        await coreV1Api.deleteNamespacedPod(name, namespace);

        return JSON.stringify({
            status: 'success',
            message: `Pod ${namespace}/${name} (IP: ${ip_address}) has been deleted for restart. Reason: ${reason}`,
            job_id: `job-${Date.now()}`,
        });
    } catch (err) {
        logger.error({ err: err.message }, '[K8s MCP] 重启 Pod 失败');
        throw new Error(`K8s API 执行失败: ${err.message}`);
    }
}

/**
 * 扩容 Deployment（高危操作）
 */
async function scaleUp({ deployment, namespace = 'default', replicas }) {
    logger.info({ deployment, namespace, replicas }, '[K8s MCP] 执行 Deployment 扩容');
    try {
        const patch = [
            { op: "replace", path: "/spec/replicas", value: replicas }
        ];
        const options = { headers: { "Content-Type": "application/json-patch+json" } };
        
        await appsV1Api.patchNamespacedDeploymentScale(deployment, namespace, patch, undefined, undefined, undefined, undefined, options);

        return JSON.stringify({
            status: 'success',
            message: `Deployment ${namespace}/${deployment} successfully scaled to ${replicas} replicas.`,
        });
    } catch (err) {
        logger.error({ err: err.message }, '[K8s MCP] 扩容失败');
        throw new Error(`K8s API 扩容失败: ${err.message}`);
    }
}

/**
 * 清理缓存（通过正则匹配重建 Namespace 下的特定缓存 Pod）
 */
async function deleteCache({ namespace = 'default', target = 'redis' }) {
    logger.info({ namespace, target }, '[K8s MCP] 执行缓存清理操作');
    try {
        const podsRes = await coreV1Api.listNamespacedPod(namespace);
        const pods = podsRes.body.items.filter(p => p.metadata.name.includes(target));

        if (pods.length === 0) {
            return JSON.stringify({ status: 'not_found', message: `命名空间 ${namespace} 下未找到名称包含 ${target} 的缓存 Pod，请确认目标名称。` });
        }

        let deletedCount = 0;
        for (const pod of pods) {
            await coreV1Api.deleteNamespacedPod(pod.metadata.name, namespace);
            deletedCount++;
        }

        return JSON.stringify({
            status: 'success',
            message: `成功驱逐并重建了 ${deletedCount} 个 ${target} 关联的缓存节点。`,
        });
    } catch (err) {
        logger.error({ err: err.message }, '[K8s MCP] 清理缓存失败');
        throw new Error(`K8s API 清理失败: ${err.message}`);
    }
}

const TOOLS = {
    restart_pod: restartPod,
    scale_up: scaleUp,
    delete_cache: deleteCache,
};

async function handleMCPRequest(toolName, args) {
    if (!TOOLS[toolName]) {
        throw new Error(`K8s MCP Server: unknown tool "${toolName}"`);
    }
    return TOOLS[toolName](args);
}

module.exports = { handleMCPRequest };
