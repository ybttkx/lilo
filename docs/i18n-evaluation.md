# SENTRY Messenger — i18n 导入可行性评估

## 1. 现状分析

### 1.1 技术架构
- **前端框架**: Vanilla JavaScript（无 React/Vue）
- **打包工具**: esbuild（支援 ES module、code splitting）
- **部署**: Cloudflare Pages（静态 + Pages Functions）
- **后端**: Node.js Express（API 回传结构化资料，无 UI 文字）

### 1.2 目前语系状态
- **完全没有 i18n 基础设施**，所有 UI 文字为繁体中文硬编码
- HTML 已标记 `lang="zh-Hant"`
- 无任何翻译档案、语言切换机制

### 1.3 需要翻译的字串规模

| 类别 | 涉及档案数 | 预估字串数 | 说明 |
|------|-----------|-----------|------|
| JS UI 元件（DOM 操作） | 27 个档案 | ~142 处 | `.textContent`、`.innerHTML` 等赋值 |
| JS 全部中文字串 | 65 个档案 | ~860 处 | 含 log、error message、状态文字等 |
| HTML 模板 | 3 个档案 | ~50 处 | `placeholder`、`aria-label`、静态文字 |
| **合计** | **~68 个档案** | **~910 处** | 部分为 debug/log 用途，不一定需要翻译 |

### 1.4 字串分布热点（前 10）

| 档案 | 中文字串数 |
|------|-----------|
| `drive-pane.js` | 88 |
| `share-controller.js` | 76 |
| `app.html` | 41 |
| `subscription-modal.js` | 40 |
| `call-overlay.js` | 38 |
| `media-handling-controller.js` | 37 |
| `renderer.js` | 26 |
| `ui-utils.js` | 26 |
| `app-mobile.js` | 25 |
| `composer-controller.js` | 23 |

---

## 2. 建议架构

### 2.1 目录结构

```
web/src/locales/
├── index.js          # i18n 核心模组（语言载入、fallback、t() 函式）
├── en.json           # English（fallback 预设语言）
├── zh-Hant.json      # 繁体中文（目前主要语言）
├── zh-Hans.json      # 简体中文（未来可扩充）
└── ja.json           # 日文（未来可扩充）
```

### 2.2 核心模组设计（`locales/index.js`）

```js
// web/src/locales/index.js
let currentLang = 'zh-Hant';
let messages = {};
let fallbackMessages = {};  // 永远载入 en.json 作为 fallback

/**
 * 初始化 i18n — 载入语言包
 * @param {string} lang - BCP 47 语言标签，例如 'en', 'zh-Hant', 'ja'
 */
export async function initI18n(lang = detectLang()) {
  // 永远先载入 fallback（英文）
  fallbackMessages = await loadJSON('/locales/en.json');

  if (lang !== 'en') {
    try {
      messages = await loadJSON(`/locales/${lang}.json`);
    } catch {
      // 不支援的语言 → fallback 到英文
      console.warn(`[i18n] Locale "${lang}" not found, falling back to English`);
      messages = {};
    }
  }

  currentLang = lang;
  document.documentElement.lang = lang;
}

/**
 * 取得翻译字串
 * 支援巢状 key（如 'messages.send'）和插值（如 '{name}'）
 */
export function t(key, params = {}) {
  const val = resolve(messages, key) ?? resolve(fallbackMessages, key) ?? key;
  return typeof val === 'string'
    ? val.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? `{${k}}`)
    : val;
}

/**
 * 侦测使用者语言偏好
 */
function detectLang() {
  // 1. localStorage 使用者设定 > 2. 浏览器偏好 > 3. fallback
  return localStorage.getItem('sentry-lang')
    ?? navigator.language
    ?? 'en';
}

function resolve(obj, path) {
  return path.split('.').reduce((o, k) => o?.[k], obj);
}

async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
```

### 2.3 语言包范例

**`en.json`**（English — fallback）：
```json
{
  "common": {
    "loading": "Loading…",
    "loadMore": "Load more",
    "refreshing": "Refreshing…",
    "delete": "Delete",
    "cancel": "Cancel",
    "confirm": "Confirm",
    "save": "Save",
    "send": "Send"
  },
  "status": {
    "online": "Online",
    "offline": "Offline",
    "connecting": "Connecting…",
    "unstableNetwork": "Unstable network"
  },
  "contacts": {
    "noFriends": "No friends added yet",
    "selectToChat": "Select a friend to start chatting",
    "addFriend": "Add friend",
    "deleteFriend": "Delete friend",
    "createGroup": "Create group"
  },
  "messages": {
    "noMessages": "No messages",
    "newMessage": "New message",
    "sendFailed": "Send failed",
    "systemMessage": "System message",
    "secureConnectionEstablished": "Secure connection established"
  },
  "calls": {
    "callLog": "Call log",
    "answer": "Answer",
    "answerVideo": "Answer video call",
    "micPermissionRequired": "Microphone permission is required for voice calls"
  },
  "settings": {
    "title": "Settings",
    "changePassword": "Change password",
    "editNickname": "Edit nickname",
    "updateAvatar": "Update avatar"
  },
  "auth": {
    "accountExpired": "Account expired",
    "accountLoggedInElsewhere": "Account logged in on another device",
    "accountCleared": "Account has been cleared",
    "subscription": "Subscription / Top-up"
  }
}
```

**`zh-Hant.json`**（繁体中文）：
```json
{
  "common": {
    "loading": "载入中…",
    "loadMore": "载入更多",
    "refreshing": "刷新中…",
    "delete": "删除",
    "cancel": "取消",
    "confirm": "确认",
    "save": "储存",
    "send": "送出"
  },
  "status": {
    "online": "在线",
    "offline": "离线",
    "connecting": "连线中…",
    "unstableNetwork": "网路不稳"
  },
  "contacts": {
    "noFriends": "尚未新增好友",
    "selectToChat": "选择好友开始聊天",
    "addFriend": "新增好友",
    "deleteFriend": "删除好友",
    "createGroup": "建立群组"
  }
}
```

### 2.4 使用方式（改造前后对比）

**改造前：**
```js
el.textContent = '载入中…';
toast.show('传送失败');
btn.textContent = `已选择 ${count} 个档案`;
```

**改造后：**
```js
import { t } from '/locales/index.js';

el.textContent = t('common.loading');
toast.show(t('messages.sendFailed'));
btn.textContent = t('files.selected', { count });
```

### 2.5 HTML 静态文字处理

对于 `app.html`、`login.html` 中的静态文字，使用 `data-i18n` attribute 标记：

```html
<!-- 改造前 -->
<span>搜寻好友名称…</span>
<input placeholder="输入讯息…">

<!-- 改造后 -->
<span data-i18n="contacts.searchPlaceholder">Search friends…</span>
<input data-i18n-placeholder="messages.inputPlaceholder" placeholder="Type a message…">
```

在 `initI18n()` 完成后扫描 DOM：

```js
function applyDOMTranslations() {
  document.querySelectorAll('[data-i18n]').forEach(el => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach(el => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
}
```

---

## 3. Fallback 机制

```
使用者设定语言 (localStorage)
       ↓ 有对应语言包？
      YES → 使用该语言包
       NO ↓
浏览器语言 (navigator.language)
       ↓ 有对应语言包？
      YES → 使用该语言包
       NO ↓
      English (en.json) ← 最终 fallback
```

**Key-level fallback**：即使载入了某语言包，若特定 key 缺失，`t()` 函式会自动回退到英文。这允许渐进式翻译——不需要一次翻译完所有字串。

---

## 4. 与 esbuild 的整合

### 方案 A：Runtime 载入（推荐）
- 语言包作为静态 JSON 档案，放在 `dist/locales/` 目录
- 透过 `fetch()` 在 runtime 动态载入
- **优点**：新增语言无需重新打包；语言包可独立快取
- **缺点**：首次载入多一个 HTTP request
- **整合方式**：修改 `build.mjs`，将 `src/locales/*.json` 复制到 `dist/locales/`

```js
// build.mjs 新增
cpSync(resolve(src, 'locales'), resolve(dist, 'locales'), { recursive: true });
```

### 方案 B：Build-time 内嵌
- 透过 esbuild plugin 将语言包 inline 进 JS bundle
- **优点**：零额外 HTTP request
- **缺点**：新增语言需重新打包；bundle 体积增加
- **不推荐**：不利于未来扩充

---

## 5. 实施计划

### Phase 1：基础设施建立（1-2 天）
1. 建立 `web/src/locales/` 目录结构
2. 实作 `index.js` 核心模组（`t()`、`initI18n()`、`detectLang()`）
3. 建立 `en.json` 和 `zh-Hant.json` 初始语言包
4. 修改 `build.mjs` 复制语言包到 `dist/`
5. 在 `app-mobile.js` 和 `login-ui.js` 启动时呼叫 `initI18n()`

### Phase 2：高频元件改造（3-5 天）
优先改造字串密度最高的档案：
1. `drive-pane.js`（88 处）
2. `share-controller.js`（76 处）
3. `app.html`（41 处）
4. `subscription-modal.js`（40 处）
5. `call-overlay.js`（38 处）

### Phase 3：全面改造（5-7 天）
- 改造剩余 60+ 个档案
- 处理 `login.html` 静态文字
- 处理动态生成的文字（template literals）

### Phase 4：语言切换 UI（1 天）
- 在设定页面新增语言选择器
- 切换后储存至 `localStorage` 并重载页面

### Phase 5：新增语言（按需）
- 每新增一个语言只需建立对应 JSON 档案
- 缺失的 key 自动 fallback 到英文

---

## 6. 风险与注意事项

### 6.1 不需要 npm 套件
此方案为**纯手写 i18n 模组**，不引入任何第三方 i18n 函式库（如 i18next、FormatJS），原因：
- 本专案使用 Vanilla JS，无框架绑定需求
- 字串用途单纯（无复杂的复数规则、日期格式化等）
- 减少依赖有利于安全审计（符合 SENTRY 的安全理念）
- 自行实作的模组约 50 行程式码，完全可控

### 6.2 需注意的风险
| 风险 | 影响 | 缓解措施 |
|------|------|---------|
| 字串遗漏 | 部分 UI 显示英文 | Key-level fallback 确保不会 crash |
| Template literal 中的中文 | 翻译困难 | 改为 `t(key, params)` 插值语法 |
| HTML 中的行内文字 | 需手动标记 | `data-i18n` attribute 批次处理 |
| SRI hash 变动 | build 产出改变 | build.mjs 已自动处理 SRI |
| 首次载入延迟 | 语言包 fetch | JSON 档案极小（< 10KB），影响微乎其微 |
| 后端 error message | 客户端无法翻译 | 后端回传 error code，前端查表翻译 |

### 6.3 不在范围内
- **后端 API 回应讯息**：后端应回传结构化 error code，前端负责翻译
- **日期/数字格式化**：可直接使用 `Intl.DateTimeFormat` / `Intl.NumberFormat`，无需 i18n 函式库
- **RTL 语系支援**：目前不在需求范围

---

## 7. 结论

| 面向 | 评估 |
|------|------|
| **技术可行性** | ✅ 高 — Vanilla JS + esbuild 架构可直接支援，无技术障碍 |
| **实施难度** | ⚠️ 中 — 主要工作量在字串提取（~910 处），但可渐进式完成 |
| **对现有功能影响** | ✅ 低 — Key-level fallback 确保不会因缺少翻译而 crash |
| **维护成本** | ✅ 低 — 新增语言只需加 JSON 档案 |
| **推荐方案** | Runtime 载入 + 自行实作 i18n 模组（约 50 行程式码） |
| **预估总工时** | 10-15 天（含全面改造） |
