// /app/features/passkey-device-key.js
// 为 Passkey 免密登录提供本地设备密钥存储。
//
// 背景：Passkey (WebAuthn) 只能证明"是这台已注册设备的持有者"，它本身不是
// 密码学解密材料——消息主密钥(MK)是用密码派生的 Argon2id KEK 包裹的，
// Passkey 断言通过并不能直接解开 wrapped_mk。
//
// 方案（与 iOS 原生端的 Keychain+mk/fetch 模式一致，见 native-secure-session.js）：
//   1. 首次注册 Passkey 时，把当前已经算好的 KEK（deriveKEKFromPassword 的
//      kekRaw）用一把随机生成的、non-extractable 的 AES-GCM 设备密钥加密，
//      密文存服务器（配合 account_token 的 HMAC 认证，见 worker.js /mk/fetch），
//      设备密钥本身以 non-extractable CryptoKey 形式存浏览器 IndexedDB。
//   2. Passkey 登录成功后，用 IndexedDB 里的设备密钥解密出 KEK，再调用现有
//      /api/v1/mk/fetch 取回 wrapped_mk，用 unwrapMKWithKEKRaw 解锁 MK。
//   3. 设备密钥 non-extractable 意味着即使页面被 XSS，攻击者也拿不到密钥
//      原始字节，只能在当前设备当前浏览器会话内被动使用。换设备/清浏览器
//      数据后 Passkey 登录会退化为"验证了身份但解不开消息"，此时提示用户
//      改用密码登录（消息本身仍安全，不会因为这一层被绕过而泄露）。

const DB_NAME = 'sentry-passkey-device';
const DB_VERSION = 1;
const STORE = 'device-keys';

let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        db.createObjectStore(STORE, { keyPath: 'accountDigest' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

async function idbPut(record) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbGet(accountDigest) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(accountDigest);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(accountDigest) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(accountDigest);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * 生成一把 non-extractable 的设备密钥，用它加密 kekRaw，返回可上传服务器的
 * 密文（IV + ciphertext，base64），设备密钥本身写入 IndexedDB。
 * @param {string} accountDigest
 * @param {Uint8Array} kekRaw 32字节，deriveKEKFromPassword 返回的 kekRaw
 * @returns {Promise<{wrappedKekB64: string}>}
 */
export async function provisionDeviceKey(accountDigest, kekRaw) {
  const deviceKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 }, false /* non-extractable */, ['encrypt', 'decrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv }, deviceKey, kekRaw
  ));
  await idbPut({ accountDigest, deviceKey });

  const combined = new Uint8Array(iv.length + ciphertext.length);
  combined.set(iv, 0);
  combined.set(ciphertext, iv.length);
  return { wrappedKekB64: bytesToB64(combined) };
}

/**
 * 用本地设备密钥解密服务器返回的 wrappedKek，得到 kekRaw。
 * 如果这台设备/浏览器没有对应的设备密钥（换设备、清了数据），返回 null，
 * 调用方应回退到密码登录。
 * @param {string} accountDigest
 * @param {string} wrappedKekB64
 * @returns {Promise<Uint8Array|null>}
 */
export async function unwrapKekWithDeviceKey(accountDigest, wrappedKekB64) {
  const record = await idbGet(accountDigest).catch(() => null);
  if (!record?.deviceKey) return null;
  try {
    const combined = b64ToBytes(wrappedKekB64);
    const iv = combined.slice(0, 12);
    const ciphertext = combined.slice(12);
    const kekRaw = new Uint8Array(await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv }, record.deviceKey, ciphertext
    ));
    return kekRaw;
  } catch {
    return null;
  }
}

/** 本设备是否已经为该账号配置过免密登录。 */
export async function hasDeviceKey(accountDigest) {
  const record = await idbGet(accountDigest).catch(() => null);
  return !!record?.deviceKey;
}

/** 撤销本设备的免密登录能力（退出登录/关闭该功能时调用）。 */
export async function revokeDeviceKey(accountDigest) {
  await idbDelete(accountDigest).catch(() => {});
}

function bytesToB64(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
