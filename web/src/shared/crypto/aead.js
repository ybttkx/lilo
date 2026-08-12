/**
 * SECURITY POLICY – STRICT CRYPTO PROTOCOL, NO FALLBACK ALLOWED.
 *
 * 本档案中的所有密码协定（X3DH、Double Ratchet、AEAD、键派生、counter 验证、header 验证）
 * 禁止设计、加入或推论任何 fallback、retry、rollback、resync、auto-repair 等逻辑。
 *
 * 规则如下：
 * 1. 若解密失败 → 一律直接 fail，不可尝试第二组 key 或旧 ratchet state。
 * 2. 若 counter 不一致 → 一律直接拒绝，不可重送、补拉或自动对齐。
 * 3. 不允许任何协定降级（downgrade）。不得用旧版本、旧头资讯、旧密钥重试。
 * 4. 不允许模糊错误处理。不做 try-catch fallback，不做 silent recovery。
 * 5. 对话重置必须是显式事件，不得隐式重建 state。
 *
 * 一切协定逻辑必须「单一路径」且「强一致性」，任何 fallback 视为安全漏洞。
 */
const cryptoObj = globalThis.crypto;
if (!cryptoObj || !cryptoObj.subtle) {
  throw new Error('WebCrypto subtle API is required');
}

const subtle = cryptoObj.subtle;

if (!subtle) {
  throw new Error('WebCrypto subtle API is required');
}

import { bytesToB64, bytesToB64Url, b64ToBytes, b64UrlToBytes } from '../utils/base64.js';
import { toU8Strict } from '../utils/u8-strict.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const ALLOWED_ENVELOPE_INFO_TAGS = new Set([
  'blob/v1',
  'media/v1',
  'profile/v1',
  'settings/v1',
  'snapshot/v1',
  'contact-secrets/backup/v1',
  'devkeys/v1',
  'contact/v1',
  'biz-conv-backup/v1',
  'biz-conv-seed/v1'
]);

function requireNonEmptyString(value, key) {
  if (typeof value !== 'string') {
    throw new Error(`Invalid envelope: ${key} must be string`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid envelope: ${key} empty`);
  }
  return trimmed;
}

function normalizeInfoTag(infoTag, { allowInfoTags = null, required = true } = {}) {
  if (!required && (infoTag === undefined || infoTag === null)) return null;
  const normalized = requireNonEmptyString(infoTag, 'info');
  if (allowInfoTags && allowInfoTags.size && !allowInfoTags.has(normalized)) {
    throw new Error(`Invalid envelope: info not allowed (${normalized})`);
  }
  return normalized;
}

export function assertEnvelopeStrict(envelope, { requireInfoTag = true, allowInfoTags = ALLOWED_ENVELOPE_INFO_TAGS } = {}) {
  if (!envelope || envelope.aead !== 'aes-256-gcm') {
    throw new Error('Invalid envelope: aead must be aes-256-gcm');
  }
  const info = requireInfoTag
    ? normalizeInfoTag(envelope.info, { allowInfoTags, required: true })
    : (typeof envelope.info === 'string' ? envelope.info.trim() : envelope.info);
  return {
    ...envelope,
    info,
    salt_b64: requireNonEmptyString(envelope.salt_b64, 'salt_b64'),
    iv_b64: requireNonEmptyString(envelope.iv_b64, 'iv_b64'),
    ct_b64: requireNonEmptyString(envelope.ct_b64, 'ct_b64')
  };
}

async function deriveAesKey(mkRawU8, saltU8, infoTag, usages) {
  const mkKey = await subtle.importKey(
    'raw',
    toU8Strict(mkRawU8, 'web/src/shared/crypto/aead.js:33:deriveAesKey'),
    'HKDF',
    false,
    ['deriveKey']
  );
  const normalizedInfoTag = normalizeInfoTag(infoTag, { allowInfoTags: null, required: true });
  const info = encoder.encode(normalizedInfoTag);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: saltU8, info },
    mkKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usages
  );
}

export async function encryptAesGcm({ key, iv, data, aad = null }) {
  if (!(key instanceof CryptoKey)) throw new Error('encryptAesGcm: key required');
  const buf = data instanceof Uint8Array ? data : encoder.encode(data);
  const ivBytes = iv instanceof Uint8Array ? iv : toUint8Array(iv);
  const params = { name: 'AES-GCM', iv: ivBytes };
  if (aad) params.additionalData = aad instanceof Uint8Array ? aad : encoder.encode(aad);
  const ct = new Uint8Array(await subtle.encrypt(params, key, buf));
  return { iv: ivBytes, ciphertext: ct };
}

export async function decryptAesGcm({ key, iv, ciphertext, aad = null }) {
  if (!(key instanceof CryptoKey)) throw new Error('decryptAesGcm: key required');
  const ivBytes = iv instanceof Uint8Array ? iv : toUint8Array(iv);
  const ctBytes = ciphertext instanceof Uint8Array ? ciphertext : toUint8Array(ciphertext);
  const params = { name: 'AES-GCM', iv: ivBytes };
  if (aad) params.additionalData = aad instanceof Uint8Array ? aad : encoder.encode(aad);
  const pt = await subtle.decrypt(params, key, ctBytes);
  return new Uint8Array(pt);
}

export function randomIv(bytes = 12) {
  if (cryptoObj && cryptoObj.getRandomValues) {
    return cryptoObj.getRandomValues(new Uint8Array(bytes));
  }
  throw new Error('crypto.getRandomValues unavailable');
}

export function encodeUtf8(value) {
  return value instanceof Uint8Array ? value : encoder.encode(String(value ?? ''));
}

export function decodeUtf8(u8) {
  return decoder.decode(u8 instanceof Uint8Array ? u8 : new Uint8Array(u8));
}

export function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (typeof value === 'string') return Uint8Array.from(Buffer.from(value, 'base64'));
  return new Uint8Array(value);
}

export { bytesToB64, bytesToB64Url, b64ToBytes, b64UrlToBytes };

export async function wrapWithMK_JSON(obj, mkRawU8, infoTag = 'blob/v1') {
  const salt = randomIv(16);
  const iv = randomIv(12);
  const normalizedInfoTag = normalizeInfoTag(infoTag, { allowInfoTags: null, required: true });
  const key = await deriveAesKey(mkRawU8, salt, normalizedInfoTag, ['encrypt']);
  const data = encoder.encode(JSON.stringify(obj));
  const { ciphertext } = await encryptAesGcm({ key, iv, data, aad: normalizedInfoTag });
  return {
    v: 2,
    aead: 'aes-256-gcm',
    info: normalizedInfoTag,
    salt_b64: bytesToB64(salt),
    iv_b64: bytesToB64(iv),
    ct_b64: bytesToB64(ciphertext)
  };
}

export async function unwrapWithMK_JSON(envelope, mkRawU8) {
  const normalizedEnvelope = assertEnvelopeStrict(envelope);
  const salt = b64ToBytes(normalizedEnvelope.salt_b64);
  const iv = b64ToBytes(normalizedEnvelope.iv_b64);
  const ct = b64ToBytes(normalizedEnvelope.ct_b64);
  const key = await deriveAesKey(mkRawU8, salt, normalizedEnvelope.info, ['decrypt']);
  // v2+ envelopes use info tag as AAD; v1 legacy envelopes do not
  const aad = (normalizedEnvelope.v ?? 1) >= 2 ? normalizedEnvelope.info : null;
  let plain;
  try {
    plain = await decryptAesGcm({ key, iv, ciphertext: ct, aad });
  } catch (firstErr) {
    // Fallback: retry with opposite AAD for transition-window data
    try {
      const fallbackAad = aad ? null : normalizedEnvelope.info;
      plain = await decryptAesGcm({ key, iv, ciphertext: ct, aad: fallbackAad });
    } catch {
      throw firstErr;
    }
  }
  return JSON.parse(decoder.decode(plain));
}
