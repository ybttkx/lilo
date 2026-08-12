# 方案 B：app-inline.css 按功能拆分计划

## 现状
- `app-inline.css`：4,782 行，单一档案包含所有元件样式
- 已有独立 CSS：`styles.css`、`profile-extra.css`、`cropper.css`

## 拆分原则
1. 按 UI 功能区块分档，每档 ≥100 行才值得独立
2. `:root` 变数 + 全域 reset + 共用 keyframes 放 `base.css`，最先载入
3. 各功能档独立无相依，载入顺序不影响正确性
4. Media query 跟随所属元件（不另外抽出 responsive 档）

---

## 拆分方案（9 个档案）

### 1. `app-base.css` — 变数 / Reset / 共用工具 / 动画
| 来源行范围 | 内容 |
|-----------|------|
| 1-34 | `:root` CSS variables + 全域 reset |
| 3342-3354 | `prefers-reduced-motion` |
| 3683-3693 | `.sr-only` |
| 3062-3084 | `@keyframes` msg-shimmer / msg-reveal / msg-reveal-scan |
| 3666-3681 | `@keyframes` hintPulse |
| 3842-3850 | `@keyframes` share-spinner |
| 4103-4119 | `@keyframes` modal-spin / modal-pop |
| **合计** | **~130 行** |

### 2. `app-layout.css` — 顶栏 / 导航列 / 版面容器 / 方向锁定
| 来源行范围 | 内容 |
|-----------|------|
| 36-110 | topbar + connection indicator |
| 112-235 | user menu + avatar dropdown |
| 786-833 | content container + fullscreen |
| 834-860 | messages-header |
| 862-965 | navbar + buttons + badges + icon stacks |
| 1616-1619 | navbtn touch-action |
| 2085-2120 | orientation overlay |
| 3430-3460 | keyboard-open mode（隐藏 topbar/navbar） |
| **合计** | **~380 行** |

### 3. `app-subscription.css` — 订阅 / 频道 / 扫描结果
| 来源行范围 | 内容 |
|-----------|------|
| 236-784 | subscription status, pills, metrics, tabs, steps, channels, scan pane |
| **合计** | **~549 行** |

### 4. `app-contacts.css` — 联络人 / 表单控件 / 列表
| 来源行范围 | 内容 |
|-----------|------|
| 967-1098 | tab display + refresh spinners |
| 1100-1227 | contact items + swipe delete + empty state |
| 1229-1297 | form inputs + buttons + loading |
| 1302-1377 | breadcrumbs + list action buttons |
| **合计** | **~340 行** |

### 5. `app-drive.css` — 云端硬碟 / 档案列表 / 上传 / 资料夹
| 来源行范围 | 内容 |
|-----------|------|
| 1378-1604 | storage bar + file items + swipe + empty state |
| 1606-1614 | output pre display |
| 2144-2201 | folder modal |
| 2203-2281 | upload modal |
| **合计** | **~360 行** |

### 6. `app-modals.css` — 通用 Modal 系统 + 各功能 Modal
| 来源行范围 | 内容 |
|-----------|------|
| 1620-2070 | modal base + header + body + viewers + PDF + security modal + progress modal |
| 2071-2083 | PDF responsive |
| 2122-2142 | progress bar / loading text |
| 4067-4107 | loading modal + spinner |
| 4109-4119 | → 动画移至 base（此处删除） |
| 4121-4182 | version modal |
| 4184-4221 | confirm modal |
| 4307-4532 | settings modal + subscription modal shell + form items |
| 4534-4582 | settings switch toggle |
| 4584-4637 | change-password modal |
| 4329-4415 | logout modal + redirect cover |
| **合计** | **~940 行** |

### 7. `app-messages.css` — 讯息面板 / 对话列表 / 气泡 / Composer
| 来源行范围 | 内容 |
|-----------|------|
| 2521-2783 | messages pane + sidebar + conversation list |
| 2785-2912 | thread container + header + scroll area |
| 2914-3061 | message bubbles (不含 keyframes) |
| 3086-3255 | message files + preview |
| 3256-3340 | message colors + status indicators |
| 3356-3429 | composer |
| 3461-3531 | messages responsive (max-width: 959px) |
| 4223-4293 | toast notifications |
| 4295-4305 | message separator |
| **合计** | **~1,150 行** |

### 8. `app-profile.css` — 个人档案 / 暱称 / 头像裁切
| 来源行范围 | 内容 |
|-----------|------|
| 2283-2434 | profile card + avatar + stats + share button |
| 2436-2478 | nickname modal |
| 2480-2519 | QR placeholder + contact list header + modal-open state |
| 3533-3575 | profile responsive (max-width: 600px) |
| 3577-3665 | avatar cropper modal (不含 keyframes) |
| **合计** | **~340 行** |

### 9. `app-share.css` — 分享 Modal / QR / 扫描 + 权限 / 安全
| 来源行范围 | 内容 |
|-----------|------|
| 3695-3841 | share modal + 3D flip + countdown + refresh |
| 3851-3895 | share close + countdown empty |
| 3896-3981 | corner toggle (QR vs scan) |
| 3983-4065 | QR display + scan video + preview wrap |
| 4639-4782 | security locked + media permission overlay |
| **合计** | **~510 行** |

---

## 行数统计

| 档案 | 行数 | 占比 |
|------|-----:|-----:|
| app-base.css | ~130 | 2.7% |
| app-layout.css | ~380 | 7.9% |
| app-subscription.css | ~549 | 11.5% |
| app-contacts.css | ~340 | 7.1% |
| app-drive.css | ~360 | 7.5% |
| app-modals.css | ~940 | 19.7% |
| app-messages.css | ~1,150 | 24.1% |
| app-profile.css | ~340 | 7.1% |
| app-share.css | ~510 | 10.7% |
| **合计** | **~4,700** | **~98%** |

> 差异 ~80 行为空行与跨区块边界的重叠计算

---

## app.html 载入顺序

```html
<!-- 共用基底 -->
<link rel="stylesheet" href="/assets/styles.css" />
<link href="https://unpkg.com/boxicons@2.1.4/css/boxicons.min.css" rel="stylesheet" />
<link rel="stylesheet" href="/assets/profile-extra.css" />
<link rel="stylesheet" href="/assets/cropper.css" />

<!-- app-inline.css 拆分后 -->
<link rel="stylesheet" href="/assets/app-base.css" />
<link rel="stylesheet" href="/assets/app-layout.css" />
<link rel="stylesheet" href="/assets/app-subscription.css" />
<link rel="stylesheet" href="/assets/app-contacts.css" />
<link rel="stylesheet" href="/assets/app-drive.css" />
<link rel="stylesheet" href="/assets/app-modals.css" />
<link rel="stylesheet" href="/assets/app-messages.css" />
<link rel="stylesheet" href="/assets/app-profile.css" />
<link rel="stylesheet" href="/assets/app-share.css" />
```

## 实作步骤

1. 依上方行范围从 `app-inline.css` 提取各区块，写入对应新档
2. 共用 keyframes 统一收进 `app-base.css`（从原位置移除）
3. 更新 `app.html`：移除单一 `<link href="app-inline.css">`，换成 9 个 `<link>`
4. 删除 `app-inline.css`
5. 浏览器测试：确认所有页面样式无异
6. Commit + push

## 风险

- **极低**：纯 CSS 搬移，不改任何选择器或属性值
- **唯一风险**：如果有 CSS 规则依赖「在同一档案内的顺序」来覆盖（后写的覆盖先写的），拆档后载入顺序必须维持。上方载入顺序已按原档行号排列，与原始顺序一致。
