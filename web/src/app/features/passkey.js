// /app/features/passkey.js
// WebAuthn (Passkey) 免密登录的前端封装。
// 调用 navigator.credentials.create/get，配合 passkey-device-key.js 的本地
// 设备密钥，实现"注册一次，之后免密解锁"。

import { fetchJSON } from '../core/http.js';
import { provisionDeviceKey, unwrapKekWithDeviceKey } from './passkey-device-key.js';

function b64urlToBytes(str) {
  const padded = str.length % 4 ? str + '='.repeat(4 - (str.length % 4)) : str;
  const bin = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** 本浏览器是否支持 WebAuthn（Passkey）。 */
export function isPasskeySupported() {
  return typeof window !== 'undefined'
    && typeof window.PublicKeyCredential !== 'undefined'
    && typeof navigator?.credentials?.create === 'function';
}

/**
 * 注册一个 Passkey，绑定当前账号，并把密码 KEK 用本地设备密钥加密后上传，
 * 以便之后免密登录能还原出 KEK。
 * @param {{accountToken:string, accountDigest:string, kekRaw:Uint8Array, deviceLabel?:string}} p
 */
export async function registerPasskey({ accountToken, accountDigest, kekRaw, deviceLabel }) {
  if (!isPasskeySupported()) throw new Error('此浏览器不支持 Passkey');

  const { r: r1, data: d1 } = await fetchJSON('/api/v1/auth/webauthn/register-init', {
    account_token: accountToken,
    account_digest: accountDigest
  });
  if (!r1.ok || !d1?.webauthn_session) {
    throw new Error(d1?.message || d1?.error || 'webauthn register-init failed');
  }

  const publicKey = {
    challenge: b64urlToBytes(d1.challenge_b64url),
    rp: { id: d1.rp_id, name: d1.rp_name || 'lilo' },
    user: {
      id: b64urlToBytes(d1.user_id_b64url),
      name: d1.user_name,
      displayName: d1.user_name
    },
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },  // ES256
      { type: 'public-key', alg: -8 }   // Ed25519
    ],
    authenticatorSelection: { userVerification: 'preferred', residentKey: 'preferred' },
    attestation: 'none',
    timeout: 60000
  };

  const credential = await navigator.credentials.create({ publicKey });
  if (!credential) throw new Error('用户取消了 Passkey 创建');

  const { wrappedKekB64 } = await provisionDeviceKey(accountDigest, kekRaw);

  const { r: r2, data: d2 } = await fetchJSON('/api/v1/auth/webauthn/register-finish', {
    webauthn_session: d1.webauthn_session,
    attestation_object_b64url: bytesToB64url(new Uint8Array(credential.response.attestationObject)),
    client_data_json_b64url: bytesToB64url(new Uint8Array(credential.response.clientDataJSON)),
    device_label: deviceLabel || (navigator.userAgentData?.platform || navigator.platform || 'Unknown device'),
    wrapped_kek_b64: wrappedKekB64
  });
  if (r2.status !== 204) {
    throw new Error(d2?.message || d2?.error || 'webauthn register-finish failed');
  }
  return true;
}

/**
 * 用 Passkey 登录。成功后返回 account_digest/account_token，以及（若本设备
 * 曾配置过免密登录）解密出的 kekRaw；kekRaw 为 null 时说明这是一台新设备，
 * 需要调用方回退到密码登录一次以重新 provisionDeviceKey。
 * @returns {Promise<{accountDigest:string, accountToken:string, kekRaw:Uint8Array|null}>}
 */
export async function loginWithPasskey() {
  if (!isPasskeySupported()) throw new Error('此浏览器不支持 Passkey');

  const { r: r1, data: d1 } = await fetchJSON('/api/v1/auth/webauthn/login-init', {});
  if (!r1.ok || !d1?.webauthn_session) {
    throw new Error(d1?.message || d1?.error || 'webauthn login-init failed');
  }

  const publicKey = {
    challenge: b64urlToBytes(d1.challenge_b64url),
    rpId: d1.rp_id,
    userVerification: 'preferred',
    timeout: 60000
  };

  const assertion = await navigator.credentials.get({ publicKey });
  if (!assertion) throw new Error('用户取消了 Passkey 验证');

  const { r: r2, data: d2 } = await fetchJSON('/api/v1/auth/webauthn/login-finish', {
    webauthn_session: d1.webauthn_session,
    credential_id_b64url: bytesToB64url(new Uint8Array(assertion.rawId)),
    authenticator_data_b64url: bytesToB64url(new Uint8Array(assertion.response.authenticatorData)),
    client_data_json_b64url: bytesToB64url(new Uint8Array(assertion.response.clientDataJSON)),
    signature_b64url: bytesToB64url(new Uint8Array(assertion.response.signature))
  });
  if (!r2.ok || !d2?.ok) {
    throw new Error(d2?.message || d2?.error || 'webauthn login-finish failed');
  }

  let kekRaw = null;
  if (d2.wrapped_kek_b64) {
    kekRaw = await unwrapKekWithDeviceKey(d2.account_digest, d2.wrapped_kek_b64);
  }

  return {
    accountDigest: d2.account_digest,
    accountToken: d2.account_token,
    wrappedMk: d2.wrapped_mk || null,
    kekRaw
  };
}
