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

// Backed by libsodium-wrappers-sumo (audited by multiple security firms).
// Replaces the previous TweetNaCl (nacl-fast.min.js) backend.
import _sodium from 'libsodium-wrappers-sumo';

let sodiumReady = false;

async function ensureSodium() {
  if (sodiumReady) return _sodium;
  await _sodium.ready;
  sodiumReady = true;
  return _sodium;
}

export async function ensureNacl() {
  return ensureSodium();
}

export async function loadNacl() {
  await ensureSodium();
}

export async function genEd25519Keypair() {
  const sodium = await ensureSodium();
  const kp = sodium.crypto_sign_keypair();
  // Return 64-byte secretKey (seed‖publicKey) matching TweetNaCl format
  return { publicKey: kp.publicKey, secretKey: kp.privateKey };
}

export async function genX25519Keypair() {
  const sodium = await ensureSodium();
  const kp = sodium.crypto_box_keypair();
  return { publicKey: kp.publicKey, secretKey: kp.privateKey };
}

export async function signDetached(messageU8, secretKeyU8) {
  const sodium = await ensureSodium();
  return sodium.crypto_sign_detached(messageU8, secretKeyU8);
}

export async function verifyDetached(messageU8, signatureU8, publicKeyU8) {
  const sodium = await ensureSodium();
  return sodium.crypto_sign_verify_detached(signatureU8, messageU8, publicKeyU8);
}

export async function scalarMult(secretKey32, publicKey32) {
  const sodium = await ensureSodium();
  return sodium.crypto_scalarmult(secretKey32, publicKey32);
}

export function b64(u8) {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(u8).toString('base64');
  }
  let s = '';
  const arr = u8 instanceof Uint8Array ? u8 : new Uint8Array(u8);
  for (let i = 0; i < arr.length; i += 1) s += String.fromCharCode(arr[i]);
  return btoa(s);
}

export function b64u8(b64s) {
  if (typeof Buffer !== 'undefined') {
    return Uint8Array.from(Buffer.from(String(b64s || ''), 'base64'));
  }
  const bin = atob(String(b64s || ''));
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) u8[i] = bin.charCodeAt(i);
  return u8;
}
