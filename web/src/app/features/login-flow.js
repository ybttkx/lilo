// /app/features/login-flow.js
// Login flows for SENTRY Message (front-end):
//  - exchangeSDM({ uidHex, sdmmac, sdmcounter, nonce })
//  - unlockAndInit({ password })
// This module updates the centralized in-memory store and calls backend APIs
// via core/http. It does not do any UI or redirection.

// core deps
import { sdmExchange, mkStore } from '../api/auth.js';
import { registerUsername, resolveUsername } from '../api/username-auth.js';
import { devkeysFetch, devkeysStore } from '../api/devkeys.js';
import { prekeysPublish } from '../api/prekeys.js';
import { fetchAccountEvidence } from '../api/account.js';
import { log } from '../core/log.js';
import { DEBUG } from '../ui/mobile/debug-flags.js';
import {
  getSession, setSession,
  getHasMK, setHasMK,
  getWrappedMK, setWrappedMK,
  getMkRaw, setMkRaw,
  getDevicePriv, setDevicePriv,
  getAccountToken, setAccountToken,
  getAccountDigest, setAccountDigest,
  getOpaqueServerId, setOpaqueServerId,
  getDeviceId, setDeviceId,
  getBrandKey, setBrandKey,
  setBrandName, setBrandLogo
} from '../core/store.js';

// crypto deps
import {
  wrapMKWithPasswordArgon2idEx,
  unwrapMKWithPasswordArgon2id,
  unwrapMKWithPasswordArgon2idEx,
  unwrapMKWithKEKRaw
} from '../crypto/kdf.js';
// iOS App secure-session: persist the KEK so the app can re-fetch + unwrap the MK
// on cold launch without the card/password. No-op on web (isNativeApp() false).
import { isNativeApp, postNativeMessage } from './native-bridge.js';

import {
  wrapDevicePrivWithMK,
  unwrapDevicePrivWithMK,
  generateInitialBundle,
  generateOpksFrom
} from '../crypto/prekeys.js';
import { ensureOpaque } from './opaque.js';
import { t } from '/locales/index.js';

/** Convert any error to a readable message */
function asMsg(e, fallback) {
  if (!e) return fallback || 'unknown error';
  if (typeof e === 'string') return e;
  const name = e.name ? String(e.name) : '';
  const msg = e.message ? String(e.message) : '';
  if (msg) return msg;
  if (name) return name;
  try { return String(e); } catch { /* noop */ }
  return fallback || 'unknown error';
}

/**
 * Normalize hex helpers
 */
function normHex(s) { return String(s || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); }

function peekWrappedDevHandoff() {
  let raw = null;
  if (typeof sessionStorage !== 'undefined') {
    try {
      raw = sessionStorage.getItem('wrapped_dev');
    } catch {
      raw = null;
    }
  }
  if (!raw && typeof localStorage !== 'undefined') {
    try {
      raw = localStorage.getItem('wrapped_dev_handoff');
    } catch {
      raw = null;
    }
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    try { console.warn('[login-flow] wrapped_dev parse failed', err?.message || err); } catch { }
    return null;
  }
}

function summarizeMkForLog(mkRaw) {
  const summary = { mkLen: mkRaw instanceof Uint8Array ? mkRaw.length : 0, mkHash12: null };
  if (!(mkRaw instanceof Uint8Array) || typeof crypto === 'undefined' || !crypto.subtle?.digest) return Promise.resolve(summary);
  return crypto.subtle.digest('SHA-256', mkRaw).then((digest) => {
    const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    summary.mkHash12 = hex.slice(0, 12);
    return summary;
  }).catch(() => summary);
}

let mkSetTraceLogged = false;
async function emitMkSetTrace(sourceTag, mkRaw) {
  if (mkSetTraceLogged) return;
  mkSetTraceLogged = true;
  try {
    const { mkLen, mkHash12 } = await summarizeMkForLog(mkRaw);
    log({
      mkSetTrace: {
        sourceTag,
        mkLen,
        mkHash12,
        accountDigestSuffix4: (getAccountDigest() || '').slice(-4) || null,
        deviceIdSuffix4: (getDeviceId() || '').slice(-4) || null
      }
    });
  } catch { }
}

let identityTraceCount = 0;
function emitIdentityTrace(payload) {
  if (!DEBUG.identityTrace || identityTraceCount >= 5) return;
  identityTraceCount += 1;
  try {
    log({ identityTrace: payload });
  } catch { }
}

function normalizeEvidencePayload(raw = {}) {
  const ev = raw?.evidence || {};
  const backupDeviceId = typeof (ev.backup_device_id || ev.backupDeviceId) === 'string' && (ev.backup_device_id || ev.backupDeviceId).trim()
    ? (ev.backup_device_id || ev.backupDeviceId).trim()
    : null;
  const backupDeviceLabel = typeof (ev.backup_device_label || ev.backupDeviceLabel) === 'string' && (ev.backup_device_label || ev.backupDeviceLabel).trim()
    ? (ev.backup_device_label || ev.backupDeviceLabel)
    : null;
  return {
    backupExists: !!(ev.backup_exists || ev.backupExists),
    vaultExists: !!(ev.vault_exists || ev.vaultExists),
    messagesExists: !!(ev.messages_exists || ev.messagesExists),
    backupDeviceId,
    backupDeviceLabel,
    backupUpdatedAt: Number(ev.backup_updated_at || ev.backupUpdatedAt) || null,
    registryDeviceId: typeof (ev.registry_device_id || ev.registryDeviceId) === 'string' && (ev.registry_device_id || ev.registryDeviceId).trim() ? (ev.registry_device_id || ev.registryDeviceId).trim() : null,
    registryDeviceLabel: typeof (ev.registry_device_label || ev.registryDeviceLabel) === 'string' && (ev.registry_device_label || ev.registryDeviceLabel).trim() ? (ev.registry_device_label || ev.registryDeviceLabel) : null
  };
}

async function fetchServerEvidenceStrict({ accountToken, accountDigest }) {
  const { r, data } = await fetchAccountEvidence({ accountToken, accountDigest });
  if (!r?.ok) {
    throw new Error(`MK_EVIDENCE_FETCH_FAILED_HTTP_${r?.status ?? 'unknown'}`);
  }
  if (!data || data.error) {
    throw new Error(typeof data?.message === 'string' ? data.message : 'MK_EVIDENCE_FETCH_FAILED');
  }
  const evidence = normalizeEvidencePayload(data);
  const hasEvidence = !!(evidence.backupExists || evidence.vaultExists || evidence.messagesExists);
  return { evidence, hasEvidence, raw: data };
}

async function maybeRestoreDeviceIdFromEvidence(evidence) {
  if (getDeviceId()) return null;
  const preferred = (typeof evidence?.registryDeviceId === 'string' && evidence.registryDeviceId.trim())
    ? evidence.registryDeviceId.trim()
    : null;
  const candidate = preferred
    || (typeof evidence?.backupDeviceId === 'string' && evidence.backupDeviceId.trim() ? evidence.backupDeviceId.trim() : null);
  if (!candidate) return null;
  setDeviceId(candidate);
  try {
    const mkSummary = await summarizeMkForLog(getMkRaw());
    log({
      deviceIdRestoreTrace: {
        sourceTag: 'login:server-evidence',
        serverHasMK: getHasMK(),
        mkHash12: mkSummary.mkHash12,
        accountDigestSuffix4: (getAccountDigest() || '').slice(-4) || null,
        deviceIdSuffix4: candidate.slice(-4) || null,
        deviceIdSource: preferred ? 'registry' : 'backup',
        registryDeviceIdSuffix4: preferred ? preferred.slice(-4) : null,
        backupDeviceIdSuffix4: evidence?.backupDeviceId ? evidence.backupDeviceId.slice(-4) : null,
        evidence: {
          backup: !!evidence?.backupExists,
          vault: !!evidence?.vaultExists,
          messages: !!evidence?.messagesExists
        }
      }
    });
  } catch { }
  return candidate;
}

/**
 * 1) SDM Exchange — call /api/v1/auth/sdm/exchange and update store
 * @param {{uidHex:string, sdmmac:string, sdmcounter:string|number, nonce?:string}} p
 * @returns {Promise<{session:string|null, hasMK:boolean, wrapped_mk?:object}>}
 */
export async function exchangeSDM(p) {
  const uidHex = normHex(p.uidHex);
  const sdmmac = normHex(p.sdmmac);
  const sdmcounter = (p.sdmcounter ?? '').toString(); // keep as string; backend will normalize hex/dec
  const nonce = p.nonce || 'n/a';

  if (!uidHex || uidHex.length < 14) throw new Error('UID hex (14) required');
  if (!sdmmac || sdmmac.length < 16) throw new Error('SDM MAC (16) required');

  const { r, data } = await sdmExchange({ uid: uidHex, sdmmac, sdmcounter, nonce });
  if (!r.ok) throw new Error(`sdm.exchange failed: ${typeof data === 'string' ? data : JSON.stringify(data)}`);

  setSession(data.session || null);
  setHasMK(!!data.has_mk);
  setWrappedMK(data.wrapped_mk || null);
  if (data.account_token) setAccountToken(data.account_token);
  if (data.account_digest) setAccountDigest(data.account_digest);
  if (Object.prototype.hasOwnProperty.call(data, 'opaque_server_id')) {
    setOpaqueServerId(data.opaque_server_id || null);
  } else {
    setOpaqueServerId(null);
  }
  if (data.brand) {
    setBrandKey(data.brand);
  }
  if (data.brand_name) {
    setBrandName(data.brand_name);
  }
  if (data.brand_logo) {
    setBrandLogo(data.brand_logo);
  }

  emitIdentityTrace({
    sourceTag: 'sdm-exchange',
    uidHexSuffix4: uidHex ? uidHex.slice(-4) : null,
    uidDigestSuffix4: data?.uid_digest ? String(data.uid_digest).slice(-4) : null,
    accountDigestSuffix4: (getAccountDigest() || data.account_digest || '').slice(-4) || null,
    hasMK: !!data?.has_mk
  });

  return {
    session: getSession(),
    hasMK: getHasMK(),
    wrapped_mk: getWrappedMK() || undefined,
    accountToken: getAccountToken() || data.account_token || null,
    accountDigest: getAccountDigest() || data.account_digest || null,
    brand: getBrandKey() || null
  };
}

/**
 * 用户名注册 — 创建全新账号并绑定用户名，等价于 exchangeSDM() 但走账号密码
 * 体系。填充 store 后前端可直接进入 unlockAndInit() 设置登录密码。
 * @param {{username:string, turnstileToken?:string}} p
 * @returns {Promise<{session, hasMK:false, recoveryKey:string, accountToken, accountDigest}>}
 */
export async function registerWithUsername({ username, turnstileToken } = {}) {
  const { r, data } = await registerUsername({ username, turnstileToken });
  if (!r.ok) throw new Error(`username.register failed: ${typeof data === 'string' ? data : JSON.stringify(data)}`);

  setSession(data.session || null);
  setHasMK(false);
  setWrappedMK(null);
  if (data.account_token) setAccountToken(data.account_token);
  if (data.account_digest) setAccountDigest(data.account_digest);
  setOpaqueServerId(data.opaque_server_id || null);

  return {
    session: getSession(),
    hasMK: false,
    recoveryKey: data.recovery_key,
    accountToken: getAccountToken() || data.account_token || null,
    accountDigest: getAccountDigest() || data.account_digest || null
  };
}

/**
 * 用户名登录前置 — 用户名解析为账号并签发一次性 session，等价于
 * exchangeSDM() 但走账号密码体系。
 * @param {{username:string}} p
 * @returns {Promise<{session, hasMK:boolean, wrapped_mk?, accountToken, accountDigest}>}
 */
export async function loginWithUsername({ username } = {}) {
  const { r, data } = await resolveUsername({ username });
  if (!r.ok) throw new Error(`username.resolve failed: ${typeof data === 'string' ? data : JSON.stringify(data)}`);

  setSession(data.session || null);
  setHasMK(!!data.has_mk);
  setWrappedMK(data.wrapped_mk || null);
  if (data.account_token) setAccountToken(data.account_token);
  if (data.account_digest) setAccountDigest(data.account_digest);
  setOpaqueServerId(data.opaque_server_id || null);

  return {
    session: getSession(),
    hasMK: getHasMK(),
    wrapped_mk: getWrappedMK() || undefined,
    accountToken: getAccountToken() || data.account_token || null,
    accountDigest: getAccountDigest() || data.account_digest || null
  };
}

/**
 * 恢复密钥换取一次性 reset_token，用于"忘记密码"场景重新设置密码。
 * 调用后请把返回的 resetToken 传给 unlockAndInit({ resetToken, password })，
 * 走"重置密码"分支——会覆盖服务器上的旧 OPAQUE 记录和旧 wrapped_mk，
 * 旧密码从此失效（用户已经证明了恢复密钥所有权，这是预期行为）。
 * @param {{username:string, recoveryKey:string}} p
 * @returns {Promise<{resetToken:string, accountToken, accountDigest}>}
 */
export async function recoverAccountWithRecoveryKey({ username, recoveryKey } = {}) {
  const { recoverInit } = await import('../api/username-auth.js');
  const { r, data } = await recoverInit({ username, recoveryKey });
  if (!r.ok) throw new Error(`recover.init failed: ${typeof data === 'string' ? data : JSON.stringify(data)}`);

  const accountDigest = data.account_digest;
  const resetToken = data.reset_token;
  if (!accountDigest || !resetToken) throw new Error('recover.init: missing account_digest or reset_token');

  // 复用 resolveUsername 拿 account_token + 签发 session，但强制清掉旧
  // hasMK/wrapped_mk，让后续 unlockAndInit() 走"首次设置密码"分支而不是
  // "解锁已有 MK"分支（密码已经丢失，解不开旧 MK 也没关系——恢复密钥场景
  // 下我们本来就是要重新生成一份新 MK，旧的加密消息会因此变得不可读，这是
  // "忘记密码"这一威胁模型下的必然代价，需要在 UI 上向用户明确提示）。
  const resolved = await loginWithUsername({ username });
  setHasMK(false);
  setWrappedMK(null);

  return { resetToken, accountToken: resolved.accountToken, accountDigest };
}

function _kekToHex(u8) {
  return Array.from(u8 || []).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** iOS App only: persist KEK + token + digest in the native Keychain so the app
 *  can re-fetch + unwrap the MK on cold launch without the card/password.
 *  No-op on web (isNativeApp() false) or when the KEK is unavailable. */
function maybePersistSecureSession(kekRaw) {
  try {
    if (!isNativeApp() || !kekRaw) return;
    const kek = _kekToHex(kekRaw);
    if (!kek) return;
    postNativeMessage('secureStore', {
      kek,
      account_token: getAccountToken() || '',
      account_digest: getAccountDigest() || ''
    });
  } catch { /* best-effort */ }
}

/**
 * 2) Unlock & Init — derive KEK from password to unwrap MK (or first-time wrap & store),
 * then ensure device prekeys exist and are replenished. Returns a summary object.
 * @param {{password:string}} p
 * @returns {Promise<{unlocked:boolean, initialized:boolean, replenished:boolean, next_opk_id?:number}>}
 */
export async function unlockAndInit({ password, onProgress, onMkReady, preBundle, onDeviceReady, resetToken, kekRawOverride } = {}) {
  const pwd = String(password || '');
  // Passkey 免密登录：本地设备密钥已经解出 KEK，跳过密码/OPAQUE 认证。
  if (!kekRawOverride && !pwd) throw new Error('password required');
  const initialSession = getSession();
  if (!kekRawOverride && !initialSession) throw new Error('SDM exchange required');

  const report = (step, status, detail) => {
    if (typeof onProgress === 'function') {
      try {
        onProgress(step, status, detail);
      } catch {
        // ignore progress callback errors
      }
    }
  };

  const runStep = async (step, fn) => {
    report(step, 'start');
    try {
      const result = await fn();
      report(step, 'success');
      return result;
    } catch (err) {
      report(step, 'error', err?.message || err);
      throw err;
    }
  };

  const hadWrappedMK = getHasMK();
  let accountToken = getAccountToken();
  let accountDigest = getAccountDigest();
  if (!accountToken || !accountDigest) throw new Error('Account info missing: please redo SDM exchange');

  if (kekRawOverride) {
    // Passkey 场景：身份已由 WebAuthn 断言证明，跳过 OPAQUE 密码认证。
    report('opaque', 'skip');
  } else {
    // Enforce OPAQUE authentication (no fallback)
    const serverId = getOpaqueServerId();
    // 恢复密钥场景：账号已有 OPAQUE 记录，但用户不知道旧密码，ensureOpaque()
    // 内部会先尝试 login（必然因密码错误失败），再自动转入 register 分支——
    // 此时必须带上 resetToken，否则服务器的"已有记录禁止覆盖"保护会拒绝请求。
    await runStep('opaque', () => ensureOpaque({ password: pwd, accountDigest, serverId, resetToken }));
    // Refresh account credentials in case ensureOpaque updated them
    accountToken = getAccountToken();
    accountDigest = getAccountDigest();
    if (!accountToken || !accountDigest) {
      throw new Error('Account info missing: please redo SDM exchange');
    }
  }

  let unlocked = false;
  let initialized = false;
  let replenished = false;
  let nextId;
  let wrappedDevEnvelope = null;
  let kekRawOut = null; // 暴露给调用方用于 Passkey 注册（本地设备密钥加密该 KEK）
  report('prekeys-sync', 'skip');

  // Start devkeys fetch in parallel with evidence fetch
  const fetchDevkeys = async () => {
    const { r, data } = await devkeysFetch({ accountToken, accountDigest });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('devkeys.fetch failed');
    return data;
  };
  report('devkeys-fetch', 'start');
  const devkeysPromise = fetchDevkeys().then(
    (result) => {
      if (!result) report('devkeys-fetch', 'info', t('bootstrap.deviceBackupNotFound'));
      else report('devkeys-fetch', 'success');
      return result;
    },
    (err) => {
      report('devkeys-fetch', 'error', err?.message || err);
      throw err;
    }
  );
  devkeysPromise.catch(() => {}); // prevent unhandled rejection if evidence fails first

  const evidenceResult = await runStep('mk-evidence', async () => {
    try {
      return await fetchServerEvidenceStrict({ accountToken, accountDigest });
    } catch (err) {
      const mkSummary = await summarizeMkForLog(getMkRaw());
      log({
        mkHardblockTrace: {
          sourceTag: 'login:evidence-fetch',
          reason: 'evidence_fetch_failed',
          serverHasMK: getHasMK(),
          mkHash12: mkSummary.mkHash12,
          accountDigestSuffix4: (accountDigest || '').slice(-4) || null,
          deviceIdSuffix4: (getDeviceId() || '').slice(-4) || null,
          evidence: null,
          errorMessage: asMsg(err, 'evidence_fetch_failed')
        }
      });
      throw err;
    }
  });
  const evidence = evidenceResult?.evidence || {};
  const hasServerEvidence = !!evidenceResult?.hasEvidence;
  const evidenceDeviceId = evidence?.registryDeviceId || evidence?.backupDeviceId || null;
  await maybeRestoreDeviceIdFromEvidence(evidence);

  if (getHasMK()) {
    report('wrap-mk', 'skip');
    report('mk-store', 'skip');
    // unwrap existing MK
    try {
      let mk, kekRaw;
      if (kekRawOverride) {
        mk = await unwrapMKWithKEKRaw(kekRawOverride, getWrappedMK());
        kekRaw = kekRawOverride;
      } else {
        ({ mk, kekRaw } = await unwrapMKWithPasswordArgon2idEx(pwd, getWrappedMK()));
      }
      if (!mk) throw new Error('wrong password or envelope mismatch');
      setMkRaw(mk);
      emitMkSetTrace('login:unwrap-existing', mk);
      unlocked = true;
      kekRawOut = kekRaw || null;
      // iOS App: persist KEK + token + digest in the Keychain for password-less
      // cold-launch restore (no-op on web).
      maybePersistSecureSession(kekRaw);
      if (typeof onMkReady === 'function') { try { onMkReady(); } catch { } }
    } catch (e) {
      const mkSummary = await summarizeMkForLog(getMkRaw());
      log({
        mkUnwrapHardblockTrace: {
          sourceTag: 'login:unwrap-existing',
          reason: 'unwrap_failed',
          serverHasMK: true,
          mkHash12: mkSummary.mkHash12,
          accountDigestSuffix4: (accountDigest || '').slice(-4) || null,
          deviceIdSuffix4: (getDeviceId() || evidenceDeviceId || '').slice(-4) || null,
          evidence: {
            backup: !!evidence?.backupExists,
            vault: !!evidence?.vaultExists,
            messages: !!evidence?.messagesExists,
            registryDeviceIdSuffix4: evidence?.registryDeviceId ? evidence.registryDeviceId.slice(-4) : null,
            backupDeviceIdSuffix4: evidence?.backupDeviceId ? evidence.backupDeviceId.slice(-4) : null
          },
          errorMessage: asMsg(e, 'unwrap_failed')
        }
      });
      throw new Error('MK_UNWRAP_FAILED_HARDBLOCK');
    }
  } else {
    // 恢复密钥场景（resetToken 存在）：服务器有旧数据但密码已丢失是预期状态，
    // 不应触发硬阻断——放行走"首次设置密码"分支重新生成 MK。
    if (hasServerEvidence && !resetToken) {
      const mkSummary = await summarizeMkForLog(getMkRaw());
      log({
        mkHardblockTrace: {
          sourceTag: 'login:hasMK=false',
          reason: 'server_evidence_present',
          serverHasMK: false,
          mkHash12: mkSummary.mkHash12,
          accountDigestSuffix4: (accountDigest || '').slice(-4) || null,
          deviceIdSuffix4: (getDeviceId() || evidenceDeviceId || '').slice(-4) || null,
          evidence: {
            backup: !!evidence?.backupExists,
            vault: !!evidence?.vaultExists,
            messages: !!evidence?.messagesExists,
            registryDeviceIdSuffix4: evidence?.registryDeviceId ? evidence.registryDeviceId.slice(-4) : null,
            backupDeviceIdSuffix4: evidence?.backupDeviceId ? evidence.backupDeviceId.slice(-4) : null
          }
        }
      });
      throw new Error('MK_MISSING_HARDBLOCK');
    }
    // first-time init MK → wrap → /mk/store
    try {
      report('wrap-mk', 'start');
      const mk = crypto.getRandomValues(new Uint8Array(32));
      setMkRaw(mk);
      emitMkSetTrace('login:init-new', mk);
      const { blob: wrapped_mk, kekRaw } = await wrapMKWithPasswordArgon2idEx(pwd, mk);
      kekRawOut = kekRaw || null;
      report('wrap-mk', 'success');
      report('mk-store', 'start');
      const { r } = await mkStore({
        session: initialSession,
        accountToken,
        accountDigest,
        wrapped_mk
      });
      if (r.status !== 204) {
        report('mk-store', 'error', 'HTTP ' + r.status);
        throw new Error('mk.store failed (status ' + r.status + ')');
      }
      report('mk-store', 'success');
      setSession(null); setHasMK(true); setWrappedMK(wrapped_mk);
      unlocked = true; initialized = true;
      if (typeof onMkReady === 'function') { try { onMkReady(); } catch { } }
    } catch (e) {
      if (!initialized) {
        const message = asMsg(e);
        if (String(message || '').includes('mk.store')) {
          report('mk-store', 'error', message);
        } else {
          report('wrap-mk', 'error', message);
        }
      }
      throw new Error('Initialize MK failed: ' + asMsg(e));
    }
  }

  // Hardblock if server evidence indicates existing data but MK is still missing
  if (hasServerEvidence && !getMkRaw()) {
    const mkSummary = await summarizeMkForLog(getMkRaw());
    log({
      mkHardblockTrace: {
        sourceTag: 'login:mk-missing-post-evidence',
        reason: 'mk_raw_missing_after_evidence',
        serverHasMK: getHasMK(),
        mkHash12: mkSummary.mkHash12,
        accountDigestSuffix4: (accountDigest || '').slice(-4) || null,
        deviceIdSuffix4: (getDeviceId() || evidenceDeviceId || '').slice(-4) || null,
        evidence: {
          backup: !!evidence?.backupExists,
          vault: !!evidence?.vaultExists,
          messages: !!evidence?.messagesExists,
          registryDeviceIdSuffix4: evidence?.registryDeviceId ? evidence.registryDeviceId.slice(-4) : null,
          backupDeviceIdSuffix4: evidence?.backupDeviceId ? evidence.backupDeviceId.slice(-4) : null
        }
      }
    });
    throw new Error('MK_MISSING_HARDBLOCK');
  }

  // Ensure device bundle / replenish OPKs
  const publishBundle = async (bundlePub, { devicePriv = null, deviceId = null, allowFallback = true } = {}) => {
    const resolvedDeviceId = deviceId || getDeviceId() || devicePriv?.device_id || devicePriv?.deviceId || null;
    const resolvedSpk = bundlePub?.signedPrekey || (devicePriv ? {
      id: devicePriv.spk_id || devicePriv.spkId || 1,
      pub: devicePriv.spk_pub_b64,
      sig: devicePriv.spk_sig_b64,
      ik_pub: devicePriv.ik_pub_b64
    } : null);
    if (!resolvedDeviceId) throw new Error('deviceId missing for prekeys publish');
    if (!resolvedSpk) throw new Error('signedPrekey missing for prekeys publish');
    const send = async (payload) => {
      const { r, data } = await prekeysPublish({
        accountToken,
        accountDigest,
        deviceId: resolvedDeviceId,
        signedPrekey: payload.signedPrekey || resolvedSpk,
        opks: payload.opks || []
      });
      if (r.ok) return { ok: true };
      let detail = '';
      if (data && typeof data === 'object') {
        if (typeof data.details === 'string') {
          try {
            const parsed = JSON.parse(data.details);
            detail = parsed?.message || parsed?.error || data.details;
          } catch {
            detail = data.details;
          }
        }
        detail = detail || data.message || data.error || '';
      } else if (typeof data === 'string') {
        detail = data;
      }
      return { ok: false, status: r.status, message: detail || `HTTP ${r.status}` };
    };

    const attempt = await send(bundlePub);
    if (attempt.ok) return true;
    throw new Error(`keys.publish failed: ${attempt.message}`);
  };

  const storeDevkeys = async (session, wrapped_dev) => {
    const { r } = await devkeysStore({ accountToken, accountDigest, wrapped_dev, session });
    if (r.status !== 204) throw new Error('devkeys.store failed');
    return true;
  };

  // Try existing backup (fetched in parallel with evidence)
  let existing = null;
  try {
    existing = await devkeysPromise;
  } catch (err) {
    throw err;
  }
  let hasExistingBackup = !!(existing && existing.wrapped_dev);
  const fallbackWrappedDev = hadWrappedMK ? peekWrappedDevHandoff() : null;
  if (!hasExistingBackup && fallbackWrappedDev) {
    try {
      report('devkeys-store', 'start');
      await storeDevkeys(undefined, fallbackWrappedDev);
      existing = { wrapped_dev: fallbackWrappedDev };
      hasExistingBackup = true;
      report('devkeys-store', 'success');
    } catch (err) {
      report('devkeys-store', 'error', err?.message || err);
      try { console.warn('[login-flow] devkeys fallback store failed', err?.message || err); } catch { }
    }
  }
  if (hasExistingBackup) {
    wrappedDevEnvelope = existing.wrapped_dev;
  }
  if (!hasExistingBackup) {
    if (hadWrappedMK && !fallbackWrappedDev) {
      try { console.warn('[login-flow] device backup missing; regenerating bundle'); } catch { }
    }
    // full init path: generate bundle, publish, store backup
    try {
      report('generate-bundle', 'start');
      const deviceId = getDeviceId() || crypto.randomUUID();
      setDeviceId(deviceId);
      try { console.log('[login-flow] deviceId:set:init', deviceId?.slice(0, 8) + '…'); } catch { }
      // Use pre-generated bundle if available (generated during idle time)
      let devicePriv, bundlePub;
      const preBundleResult = preBundle ? await preBundle : null;
      if (preBundleResult?.devicePriv && preBundleResult?.bundlePub) {
        ({ devicePriv, bundlePub } = preBundleResult);
        report('generate-bundle', 'success', { opkCount: bundlePub?.opks?.length || 0, preGenerated: true });
      } else {
        ({ devicePriv, bundlePub } = await generateInitialBundle(1, 50));
        report('generate-bundle', 'success', { opkCount: bundlePub?.opks?.length || 0 });
      }
      devicePriv.device_id = deviceId;
      devicePriv.deviceId = deviceId;
      setDevicePriv(devicePriv);
      await runStep('prekeys-publish', () => publishBundle(bundlePub, { devicePriv, deviceId }));
      // Fire onDeviceReady: profile init can start in parallel with wrap + store
      if (typeof onDeviceReady === 'function') { try { onDeviceReady({ evidence }); } catch { } }
      const wrapped_dev = await runStep('wrap-device', () => wrapDevicePrivWithMK(devicePriv, getMkRaw()));
      await runStep('devkeys-store', () => storeDevkeys(initialSession, wrapped_dev));
      initialized = true;
      nextId = devicePriv.next_opk_id;
      wrappedDevEnvelope = wrapped_dev;
    } catch (e) {
      if (!initialized) report('generate-bundle', 'error', e?.message || e);
      throw new Error('Prekeys initialization failed: ' + asMsg(e));
    }
  } else {
    // replenish path — report step-specific errors，禁止自动重建
    try {
      let devicePriv;
      devicePriv = await runStep('wrap-device', async () => {
        try {
          return await unwrapDevicePrivWithMK(existing.wrapped_dev, getMkRaw());
        } catch (e) {
          throw new Error('Device backup unwrap failed: ' + asMsg(e));
        }
      });

      setDevicePriv(devicePriv);
      const restoredDeviceId = devicePriv.device_id || devicePriv.deviceId || getDeviceId() || null;
      if (!restoredDeviceId || (typeof restoredDeviceId !== 'string') || !restoredDeviceId.trim()) {
        throw new Error('deviceId missing in device backup; please reinitialize account');
      }
      const deviceId = restoredDeviceId.trim();
      devicePriv.device_id = deviceId;
      devicePriv.deviceId = deviceId;
      setDeviceId(deviceId);
      try { console.log('[login-flow] deviceId:set:replenish', deviceId?.slice(0, 8) + '…'); } catch { }
      // Generate OPKs first, then batch SPK + OPKs into a single publish call
      report('generate-bundle', 'start');
      const { opks, opkPrivMap, next } = await generateOpksFrom(devicePriv.next_opk_id || 1, 20);
      if (opks.length > 0) {
        report('generate-bundle', 'success', { opkCount: opks.length });
      } else {
        report('generate-bundle', 'skip');
      }
      await runStep('prekeys-sync', () => publishBundle({
        ik_pub: devicePriv.ik_pub_b64,
        spk_pub: devicePriv.spk_pub_b64,
        spk_sig: devicePriv.spk_sig_b64,
        opks: opks.length > 0 ? opks : undefined
      }, { devicePriv, deviceId, allowFallback: false }));
      report('prekeys-publish', opks.length > 0 ? 'success' : 'skip');
      if (opks.length > 0) {
        devicePriv.next_opk_id = next;
        devicePriv.device_id = deviceId;
        devicePriv.deviceId = deviceId;
        if (!devicePriv.opk_priv_map) devicePriv.opk_priv_map = {};
        Object.assign(devicePriv.opk_priv_map, opkPrivMap || {});
        replenished = true;
        nextId = next;
      }
      const wrapped_dev = await runStep('wrap-device', () => wrapDevicePrivWithMK(devicePriv, getMkRaw()));
      try {
        report('devkeys-store', 'start');
        await storeDevkeys(undefined, wrapped_dev);
        report('devkeys-store', 'success');
      } catch (e) {
        report('devkeys-store', 'error', e?.message || e);
        throw new Error('devkeys.store (replenish) failed: ' + asMsg(e));
      }
      wrappedDevEnvelope = wrapped_dev;
    } catch (e) {
      if (!replenished) report('generate-bundle', 'error', e?.message || e);
      throw new Error('Prekeys replenish failed: ' + asMsg(e));
    }
  }

  return {
    unlocked,
    initialized,
    replenished,
    next_opk_id: nextId,
    wrapped_dev: wrappedDevEnvelope,
    evidence,
    kekRaw: kekRawOut
  };
}
