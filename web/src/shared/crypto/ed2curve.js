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

// Ed25519 → X25519 key conversion using libsodium built-in functions.
// Replaces the previous hand-rolled curve25519 arithmetic.
import { ensureNacl } from './nacl.js';

export async function convertEd25519PublicKey(edPublicU8) {
  if (!(edPublicU8 instanceof Uint8Array) || edPublicU8.length !== 32) return null;
  const sodium = await ensureNacl();
  try {
    return sodium.crypto_sign_ed25519_pk_to_curve25519(edPublicU8);
  } catch {
    return null;
  }
}

export async function convertEd25519SecretKey(edSeedU8) {
  if (!(edSeedU8 instanceof Uint8Array) || edSeedU8.length !== 32) return null;
  const sodium = await ensureNacl();
  try {
    // Expand 32-byte seed to 64-byte Ed25519 secret key, then convert
    const fullSecret = sodium.crypto_sign_seed_keypair(edSeedU8).privateKey;
    return sodium.crypto_sign_ed25519_sk_to_curve25519(fullSecret);
  } catch {
    return null;
  }
}
