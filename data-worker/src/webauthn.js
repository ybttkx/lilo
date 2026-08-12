// data-worker/src/webauthn.js
// 精简版 WebAuthn (Passkey) 服务端验证逻辑，纯 Web Crypto API 实现，
// 不依赖 @simplewebauthn/server（其 CBOR/COSE 解析在 Cloudflare Workers
// nodejs_compat 下的兼容性未经验证，手写精简版更可控）。
//
// 覆盖范围：
//   - attestation format 仅支持 "none"（平台 Passkey 默认不做证书链认证，
//     这是绝大多数场景——Touch ID / Face ID / Windows Hello 都用 none）
//   - 公钥算法仅支持 ES256 (COSE alg -7) 和 Ed25519 (COSE alg -8)
//   - 不做 attestation 证书链验证（none 场景下无证书可验证）
//
// 参考：W3C WebAuthn Level 2 规范 §7.1 (registration) / §7.2 (assertion)。

// ---- 最小 CBOR 解码（仅支持 attestationObject / authenticatorData 用到的子集）----
function cborDecode(bytes, offset = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = offset;

  function readUint(len) {
    let v = 0;
    for (let i = 0; i < len; i++) { v = v * 256 + bytes[pos]; pos++; }
    return v;
  }

  function readLength(additionalInfo) {
    if (additionalInfo < 24) return additionalInfo;
    if (additionalInfo === 24) return readUint(1);
    if (additionalInfo === 25) return readUint(2);
    if (additionalInfo === 26) return readUint(4);
    throw new Error('cbor: unsupported length encoding');
  }

  function decodeValue() {
    const initial = bytes[pos]; pos++;
    const majorType = initial >> 5;
    const additionalInfo = initial & 0x1f;

    switch (majorType) {
      case 0: // unsigned int
        return readLength(additionalInfo);
      case 1: // negative int
        return -1 - readLength(additionalInfo);
      case 2: { // byte string
        const len = readLength(additionalInfo);
        const out = bytes.slice(pos, pos + len);
        pos += len;
        return out;
      }
      case 3: { // text string
        const len = readLength(additionalInfo);
        const out = new TextDecoder().decode(bytes.slice(pos, pos + len));
        pos += len;
        return out;
      }
      case 4: { // array
        const len = readLength(additionalInfo);
        const out = [];
        for (let i = 0; i < len; i++) out.push(decodeValue());
        return out;
      }
      case 5: { // map
        const len = readLength(additionalInfo);
        const out = new Map();
        for (let i = 0; i < len; i++) {
          const k = decodeValue();
          const v = decodeValue();
          out.set(k, v);
        }
        return out;
      }
      case 7: // simple/float — only need false/true/null for attStmt edge cases
        if (additionalInfo === 20) return false;
        if (additionalInfo === 21) return true;
        if (additionalInfo === 22) return null;
        throw new Error('cbor: unsupported simple value');
      default:
        throw new Error('cbor: unsupported major type ' + majorType);
    }
  }

  const value = decodeValue();
  return { value, endOffset: pos };
}

// ---- authenticatorData 解析 (§6.1) ----
// rpIdHash(32) | flags(1) | counter(4) | [attestedCredentialData] | [extensions]
function parseAuthenticatorData(authData) {
  if (authData.length < 37) throw new Error('authData too short');
  const rpIdHash = authData.slice(0, 32);
  const flags = authData[32];
  const counter = new DataView(authData.buffer, authData.byteOffset + 33, 4).getUint32(0, false);
  const userPresent = !!(flags & 0x01);
  const userVerified = !!(flags & 0x04);
  const hasAttestedCredentialData = !!(flags & 0x40);

  let credentialId = null;
  let cosePublicKey = null;
  let cosePublicKeyRawBytes = null;
  if (hasAttestedCredentialData) {
    let pos = 37;
    // aaguid(16)
    pos += 16;
    const credIdLen = new DataView(authData.buffer, authData.byteOffset + pos, 2).getUint16(0, false);
    pos += 2;
    credentialId = authData.slice(pos, pos + credIdLen);
    pos += credIdLen;
    const { value: coseMap, endOffset } = cborDecode(authData, pos);
    cosePublicKey = coseMap;
    cosePublicKeyRawBytes = authData.slice(pos, endOffset); // 原始 CBOR 字节，登录校验时无需重新序列化
  }

  return { rpIdHash, flags, counter, userPresent, userVerified, credentialId, cosePublicKey, cosePublicKeyRawBytes };
}

// ---- COSE 公钥 -> WebCrypto CryptoKey ----
// COSE key map 键（整数）: 1=kty, 3=alg, -1=crv, -2=x, -3=y (EC2) / -2=x (OKP)
async function coseKeyToCryptoKey(coseMap) {
  const kty = coseMap.get(1);
  const alg = coseMap.get(3);
  if (kty === 2) {
    // EC2 (ES256, alg -7)
    const crv = coseMap.get(-1);
    const x = coseMap.get(-2);
    const y = coseMap.get(-3);
    if (crv !== 1) throw new Error('unsupported EC curve (only P-256 supported)');
    const jwk = {
      kty: 'EC', crv: 'P-256',
      x: b64urlFromBytes(x), y: b64urlFromBytes(y), ext: true
    };
    const key = await crypto.subtle.importKey(
      'jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']
    );
    return { key, alg: 'ES256' };
  }
  if (kty === 1) {
    // OKP (EdDSA, alg -8) — Ed25519
    const x = coseMap.get(-2);
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: b64urlFromBytes(x), ext: true };
    const key = await crypto.subtle.importKey(
      'jwk', jwk, { name: 'Ed25519' }, false, ['verify']
    );
    return { key, alg: 'Ed25519' };
  }
  throw new Error('unsupported COSE key type: ' + kty);
}

function b64urlFromBytes(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlToBytes(str) {
  const padded = str.length % 4 ? str + '='.repeat(4 - (str.length % 4)) : str;
  const bin = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

/**
 * 验证注册（attestation）响应，返回可持久化的凭据信息。
 * @param {{attestationObjectB64:string, clientDataJSONB64:string, expectedChallengeB64:string, expectedOrigin:string, rpId:string}} p
 */
export async function verifyRegistration({ attestationObjectB64, clientDataJSONB64, expectedChallengeB64, expectedOrigin, rpId }) {
  const clientDataBytes = b64urlToBytes(clientDataJSONB64);
  const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
  if (clientData.type !== 'webauthn.create') throw new Error('unexpected clientData.type');
  if (clientData.challenge !== expectedChallengeB64) throw new Error('challenge mismatch');
  if (clientData.origin !== expectedOrigin) throw new Error('origin mismatch');

  const attestationBytes = b64urlToBytes(attestationObjectB64);
  const { value: attObj } = cborDecode(attestationBytes);
  const fmt = attObj.get('fmt');
  const authData = attObj.get('authData');
  if (fmt !== 'none') throw new Error('unsupported attestation fmt: ' + fmt + ' (only "none" is supported)');

  const parsed = parseAuthenticatorData(authData);
  const expectedRpIdHash = await sha256(new TextEncoder().encode(rpId));
  if (bytesToHex(parsed.rpIdHash) !== bytesToHex(expectedRpIdHash)) throw new Error('rpIdHash mismatch');
  if (!parsed.userPresent) throw new Error('user presence flag not set');
  if (!parsed.credentialId || !parsed.cosePublicKeyRawBytes) throw new Error('missing attested credential data');

  // 提前验证一次公钥能否被正确解析（未知算法/曲线在注册阶段就应该拒绝，
  // 而不是等到登录时才发现凭据不可用）。
  const { value: coseMap } = cborDecode(parsed.cosePublicKeyRawBytes);
  await coseKeyToCryptoKey(coseMap);

  return {
    credentialIdB64: b64urlFromBytes(parsed.credentialId),
    publicKeyCoseB64: b64urlFromBytes(parsed.cosePublicKeyRawBytes),
    signCount: parsed.counter
  };
}

/**
 * 验证登录（assertion）响应。
 * @param {{credentialIdB64:string, authenticatorDataB64:string, clientDataJSONB64:string, signatureB64:string, expectedChallengeB64:string, expectedOrigin:string, rpId:string, publicKeyCoseB64:string, previousSignCount:number}} p
 * @returns {Promise<{newSignCount:number}>}
 */
export async function verifyAssertion({ authenticatorDataB64, clientDataJSONB64, signatureB64, expectedChallengeB64, expectedOrigin, rpId, publicKeyCoseB64, previousSignCount }) {
  const clientDataBytes = b64urlToBytes(clientDataJSONB64);
  const clientData = JSON.parse(new TextDecoder().decode(clientDataBytes));
  if (clientData.type !== 'webauthn.get') throw new Error('unexpected clientData.type');
  if (clientData.challenge !== expectedChallengeB64) throw new Error('challenge mismatch');
  if (clientData.origin !== expectedOrigin) throw new Error('origin mismatch');

  const authDataBytes = b64urlToBytes(authenticatorDataB64);
  const parsed = parseAuthenticatorData(authDataBytes);
  const expectedRpIdHash = await sha256(new TextEncoder().encode(rpId));
  if (bytesToHex(parsed.rpIdHash) !== bytesToHex(expectedRpIdHash)) throw new Error('rpIdHash mismatch');
  if (!parsed.userPresent) throw new Error('user presence flag not set');

  // 防重放：签名计数器必须严格递增（0 表示部分平台认证器不支持计数器，放行）
  if (parsed.counter !== 0 && previousSignCount !== 0 && parsed.counter <= previousSignCount) {
    throw new Error('signCount did not increase — possible cloned authenticator');
  }

  const clientDataHash = await sha256(clientDataBytes);
  const signedData = new Uint8Array(authDataBytes.length + clientDataHash.length);
  signedData.set(authDataBytes, 0);
  signedData.set(clientDataHash, authDataBytes.length);

  const { value: coseMap } = cborDecode(b64urlToBytes(publicKeyCoseB64));
  const { key, alg } = await coseKeyToCryptoKey(coseMap);
  const signature = b64urlToBytes(signatureB64);

  let ok;
  if (alg === 'ES256') {
    // WebAuthn 签名是 DER 编码的 ECDSA，需转换为 WebCrypto 期望的 raw r||s 格式
    const rawSig = derEcdsaSignatureToRaw(signature);
    ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, rawSig, signedData);
  } else if (alg === 'Ed25519') {
    ok = await crypto.subtle.verify({ name: 'Ed25519' }, key, signature, signedData);
  } else {
    throw new Error('unsupported alg: ' + alg);
  }
  if (!ok) throw new Error('signature verification failed');

  return { newSignCount: parsed.counter };
}

// DER (ASN.1) ECDSA 签名 -> raw r(32) || s(32)，P-256 定长
function derEcdsaSignatureToRaw(der) {
  let offset = 2; // skip SEQUENCE tag + length
  if (der[0] !== 0x30) throw new Error('invalid DER signature');
  function readInt() {
    if (der[offset] !== 0x02) throw new Error('invalid DER integer tag');
    offset++;
    let len = der[offset]; offset++;
    let bytes = der.slice(offset, offset + len);
    offset += len;
    // strip leading zero padding byte if present
    while (bytes.length > 32 && bytes[0] === 0) bytes = bytes.slice(1);
    const out = new Uint8Array(32);
    out.set(bytes, 32 - bytes.length);
    return out;
  }
  const r = readInt();
  const s = readInt();
  const out = new Uint8Array(64);
  out.set(r, 0);
  out.set(s, 32);
  return out;
}

export { b64urlFromBytes, b64urlToBytes };
