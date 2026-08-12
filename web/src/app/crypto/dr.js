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
// /app/crypto/dr.js
// Minimal X3DH (initiator) + Double Ratchet (DR) helpers.
// - Pure crypto (no network / store); caller supplies peer bundle & device keys and persists state as needed.
//
// Exports:
//   x3dhInitiate(devicePriv, peerBundle) -> DR state
//   drRatchet(state, theirRatchetPubU8) -> void
//   drEncryptText(state, plaintext) -> { aead:'aes-256-gcm', header:{dr,v,device_id,ek_pub_b64,pn,n}, iv_b64,ciphertext_b64, message_key_b64 }
//   drDecryptText(state, packet) -> string
//
// Types:
//   devicePriv = {
//     ik_priv_b64, ik_pub_b64,        // Ed25519 (sign)
//     spk_priv_b64, spk_pub_b64,      // X25519 (box)
//     spk_sig_b64, next_opk_id
//   }
//   peerBundle = {
//     ik_pub, spk_pub, spk_sig,       // base64 strings
//     opk: { id, pub } | null         // base64 string or null
//   }

export * from '../../shared/crypto/dr.js';
