# Media & Attachment Security

> 基于 repo 程式码扫描。分析媒体档案从选择到传输、储存、下载的完整安全流程。

## 1. 上传流程

### 1.1 档案处理

```
使用者选择档案
    │
    ├── 格式侦测
    │     ├── 影片 → WebCodecs 转码至 720p H.264 fMP4
    │     │          → segment-aligned chunking
    │     └── 非影片 → 直接 byte-range chunking
    │
    ├── Chunk 分割
    │     ├── Byte-range: 固定 5MB chunks
    │     └── Segment-aligned: fMP4 segment 边界
    │
    └── Per-chunk 加密 + 上传
```

- 来源：`features/chunked-upload.js`

### 1.2 Per-Chunk 加密

每个 chunk 独立加密，使用不同的 HKDF salt 和 IV：

```
Per Chunk:
    salt = crypto.getRandomValues(new Uint8Array(16))   // 16 bytes
    key  = HKDF-SHA256(MK, salt, 'media/chunk-v1')      // 256 bit
    iv   = crypto.getRandomValues(new Uint8Array(12))   // 12 bytes

    encrypted_chunk = AES-256-GCM(key, iv, chunk_data)
    // 无 AAD
```

| 参数 | 值 | 说明 |
|------|-----|------|
| 演算法 | AES-256-GCM | 认证加密 |
| 金钥衍生 | HKDF-SHA256(MK, salt, 'media/chunk-v1') | 每 chunk 独立金钥 |
| Salt | 16 bytes random | Per-chunk unique |
| IV | 12 bytes random | Per-chunk unique |
| AAD | 无 | ⚠️ 不含 chunk index 或其他 context |
| Info Tag | `'media/chunk-v1'` | AEAD 白名单中的合法 tag |

- 来源：`features/chunked-upload.js:276-293`

### 1.3 Manifest 格式

manifest 记录所有 chunk 的 metadata，本身也被加密：

```json
{
  "v": 3,
  "segment_aligned": false,
  "chunkSize": 5242880,
  "totalSize": 15728640,
  "totalChunks": 3,
  "contentType": "image/jpeg",
  "name": "photo.jpg",
  "chunks": [
    {
      "index": 0,
      "size": 5242880,
      "cipher_size": 5242896,
      "iv_b64": "...",
      "salt_b64": "...",
      "trackIndex": 0
    }
  ],
  "tracks": [{ "type": "muxed", "codec": "jpeg" }],
  "duration": 0
}
```

### 1.4 Manifest 加密

```
manifest_json = JSON.stringify(manifest)

salt = crypto.getRandomValues(new Uint8Array(16))
key  = HKDF-SHA256(MK, salt, 'media/manifest-v1')
iv   = crypto.getRandomValues(new Uint8Array(12))

manifest_ct = AES-256-GCM(key, iv, manifest_json)
```

**Manifest Envelope**（随讯息传送）：

```json
{
  "v": 3,
  "aead": "aes-256-gcm",
  "iv_b64": "...",
  "hkdf_salt_b64": "...",
  "info_tag": "media/manifest-v1",
  "key_type": "mk"
}
```

- `key_type: 'mk'` — 使用 Master Key 衍生解密金钥
- `key_type: 'shared'` — 使用 envelope 中的 `key_b64`（用于共享场景）
- 来源：`features/chunked-upload.js:1031-1053`

### 1.5 目录路径杂凑

储存路径透过 HMAC-SHA256 迭代衍生，防止伺服器推知档案结构：

```
token_0 = HMAC-SHA256(MK, 'drive-dir:' + root_token + ':' + segment_0)
token_1 = HMAC-SHA256(MK, 'drive-dir:' + token_0 + ':' + segment_1)
...
path = hex(token_N)[0:32]
```

- 来源：`features/chunked-upload.js:60-80`

## 2. 上传安全机制

### 2.1 Presigned URL

- 每个 chunk 透过 API 取得 presigned URL
- chunk 数量预先配置
- 来源：`features/chunked-upload.js`

### 2.2 上传重试

| 参数 | 值 |
|------|-----|
| 超时 | 120 秒/chunk |
| 重试次数 | 最多 2 次 |
| 重试条件 | timeout 或 network error |

- 来源：`features/chunked-upload.js:132-133`

### 2.3 自适应并发

上传使用 AIMD（Additive Increase Multiplicative Decrease）控制并发：

- 成功 → 并发 +1
- 失败 → 并发 /2
- 避免过度使用网路频宽

## 3. 下载流程

### 3.1 Manifest 下载与解密

```
1. GET /api/v1/media/manifest-url → presigned URL
2. Fetch manifest (ciphertext)
3. Decrypt:
   key = HKDF-SHA256(MK, manifest_envelope.hkdf_salt_b64, 'media/manifest-v1')
   manifest = AES-256-GCM.decrypt(key, iv, manifest_ct)
4. Parse JSON → chunk list
```

### 3.2 Chunk 下载与解密

```
Per Chunk:
    1. GET /api/v1/media/chunk-urls (batch of 20)
    2. Fetch encrypted chunk
    3. key = HKDF-SHA256(resolve_key, chunk.salt_b64, 'media/chunk-v1')
    4. plaintext = AES-256-GCM.decrypt(key, chunk.iv, chunk_ct)
    5. Yield plaintext chunk (有序)
```

### 3.3 下载安全参数

| 参数 | 值 |
|------|-----|
| 超时 | 30 秒/chunk |
| 重试次数 | 最多 3 次 |
| 重试退避 | 指数退避（最高 8 秒） |
| 并发 | AIMD: floor=3, ceiling=12, initial=6 |
| URL 批次 | 20 chunks/request |
| 预取 | 下载当前批次时预取下批 URL |

- 来源：`features/chunked-download.js`

## 4. 金钥解析

下载时根据 `key_type` 决定解密金钥：

| key_type | 金钥来源 | 使用场景 |
|----------|----------|----------|
| `'mk'`（预设） | Master Key from store | 一般媒体 |
| `'shared'` | `manifestEnvelope.key_b64` | 共享或临时对话媒体 |

- 来源：`features/chunked-download.js:32-44`

## 5. 储存安全

### 5.1 R2 物件安全

| 属性 | 状态 |
|------|------|
| 加密 at rest | ✓ Per-chunk AES-256-GCM |
| 加密 in transit | ✓ TLS |
| 存取控制 | Presigned URL（时限） |
| 伺服器可读 | ✗ 仅见密文 |

### 5.2 伺服器可推知资讯

| 资讯 | 可推知？ | 说明 |
|------|----------|------|
| 档案大小 | ✓ | R2 object 总大小 |
| Chunk 数量 | ✓ | R2 objects per upload |
| 媒体类型 | 部分 | 影片通常更多 chunks，更大 |
| 档案名称 | ✗ | 在加密 manifest 中 |
| MIME type | ✗ | 在加密 manifest 中 |
| 存取时间 | ✓ | R2 access logs |
| 上传者 | ✓ | API 认证资讯 |

## 6. 影片特殊处理

### 6.1 转码

- 使用 WebCodecs API
- 目标：720p H.264 fMP4
- 客户端完成（伺服器不接触原始影片）

### 6.2 Segment-Aligned Chunking

fMP4 影片使用 segment-aligned chunking（而非固定 5MB byte-range）：

```json
{
  "segment_aligned": true,
  "chunkSize": 0,
  "tracks": [
    { "type": "video", "codec": "avc1.42E01E" },
    { "type": "audio", "codec": "mp4a.40.2" }
  ]
}
```

- 每个 segment 独立可解密（支援 streaming playback）
- Track index 记录于 chunk metadata

## 7. 安全分析

### 7.1 优点

1. **Per-chunk 独立加密**：每个 chunk 使用独立 HKDF salt + random IV，一个 chunk 的 key 泄漏不影响其他 chunks
2. **Manifest 加密**：metadata（档案名称、类型、大小）在加密 manifest 中，伺服器不可见
3. **客户端转码**：影片转码在客户端完成，伺服器不接触原始媒体
4. **目录路径杂凑**：HMAC 衍生路径防止伺服器推知档案结构
5. **Presigned URL**：限时存取，防止未授权下载

### 7.2 已知问题

1. ⚠️ **无 Chunk AAD**：chunk 加密不使用 AAD（无 chunk index binding），理论上 chunk 可被替换或重新排列（manifest integrity 提供间接保护）
2. ⚠️ **Manifest 无独立签章**：manifest 依赖 AES-GCM auth tag 验证完整性，无额外的数位签章
3. ⚠️ **Chunk 大小泄漏**：每个 chunk 的密文大小可推知明文大小（GCM overhead 固定 16 bytes）
4. ⚠️ **所有 chunks 使用同一 MK 衍生**：若 MK 泄漏，所有媒体可被解密
5. ⚠️ **头像加密待确认**：使用者头像是否经过加密上传需确认
6. ⚠️ **上传时序可推知通讯行为**：R2 写入时间与讯息时间可关联
