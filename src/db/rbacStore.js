// src/db/rbacStore.js
// 数据库驱动的 RBAC 权限管理（替代 rbac.js 中的硬编码）

const { Pool } = require('pg');
const { logger } = require('../utils/logger');
const pool = require('./pool');

// 每个角色允许调用的工具白名单
const ROLE_PERMISSIONS = {
    'admin_ops':        ['restart_pod', 'delete_cache', 'query_logs', 'scale_up'],
    'dev':              ['query_logs', 'restart_pod'],
    'customer_service': ['query_logs', 'query_order'],
};

// 本地缓存：避免每次鉴权都查 DB（TTL 5分钟）
const roleCache = new Map(); // userId -> { role, expiresAt }
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * 从 DB 获取用户角色（带内存缓存）
 */
async function getUserRole(userId) {
    const cached = roleCache.get(userId);
    if (cached && cached.expiresAt > Date.now()) {
        return cached.role;
    }
    const res = await pool.query('SELECT role FROM omni_rbac_roles WHERE user_id = $1', [userId]);
    const role = res.rows[0]?.role || null;
    if (role) {
        roleCache.set(userId, { role, expiresAt: Date.now() + CACHE_TTL_MS });
    }
    return role;
}

/**
 * 异步鉴权：校验用户是否有权限执行该工具
 * @param {string} userId
 * @param {string} toolName
 * @returns {Promise<boolean>}
 */
async function checkPermission(userId, toolName) {
    try {
        const role = await getUserRole(userId);
        if (!role) {
            logger.warn({ user_id: userId }, '[RBAC] 零信任：未找到用户角色，拒绝。');
            return false;
        }
        const allowed = ROLE_PERMISSIONS[role] || [];
        return allowed.includes(toolName);
    } catch (err) {
        logger.error({ err: err.message, user_id: userId }, '[RBAC] 数据库查询失败，保守拒绝');
        return false; // 数据库异常时保守拒绝（Fail-Closed 原则）
    }
}

/**
 * 管理接口：更新用户角色（动态权限管理）
 */
async function setUserRole(userId, role) {
    if (!ROLE_PERMISSIONS[role]) throw new Error(`未知角色: ${role}`);
    await pool.query(`
        INSERT INTO omni_rbac_roles (user_id, role) VALUES ($1, $2)
        ON CONFLICT (user_id) DO UPDATE SET role = $2, updated_at = NOW()
    `, [userId, role]);
    roleCache.delete(userId); // 清除缓存强制刷新
    logger.info({ user_id: userId, role }, '[RBAC] 用户角色已更新');
}

module.exports = { checkPermission, setUserRole, getUserRole };
