// /app/api/username-auth.js
// 账号密码注册/登录/恢复相关的前端 API 封装（独立于 NFC 卡片体系）。
// ESM only; depends on core/http. No UI logic here.

import { fetchJSON } from '../core/http.js';

/**
 * 注册新账号：分配 account_digest/account_token，绑定用户名，
 * 返回恢复密钥明文（服务器不会再次返回，前端必须提示用户妥善保存）。
 * @param {{username:string, turnstileToken?:string}} p
 * @returns {Promise<{ r: Response, data: any }>}
 *   data: { account_digest, account_token, recovery_key, turnstile_skipped }
 */
export async function registerUsername({ username, turnstileToken } = {}) {
  return await fetchJSON('/api/v1/auth/username/register', {
    username,
    turnstile_token: turnstileToken || undefined
  });
}

/**
 * 登录前置：用户名 -> account_digest，供后续 OPAQUE login-init 使用。
 * @param {{username:string}} p
 * @returns {Promise<{ r: Response, data: any }>} data: { account_digest }
 */
export async function resolveUsername({ username } = {}) {
  return await fetchJSON('/api/v1/auth/username/resolve', { username });
}

/**
 * 恢复密钥换取一次性 reset_token，用于重置密码。
 * @param {{username:string, recoveryKey:string}} p
 * @returns {Promise<{ r: Response, data: any }>} data: { reset_token, account_digest }
 */
export async function recoverInit({ username, recoveryKey } = {}) {
  return await fetchJSON('/api/v1/auth/recover/init', {
    username,
    recovery_key: recoveryKey
  });
}
