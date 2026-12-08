# RelayPrice 4窗站内伴侣（Chrome / Edge MV3 扩展）

在您自己的电脑本地合法、安全地解除 `X-Frame-Options` / `CSP frame-ancestors` 限制（**严格仅在 RelayPrice 站内多窗工作台打开的子框架中生效**），实现全部中转站真·站内 4 窗同屏打开、本地零上传一键填表，以及主动确认回填 API Key。

## 核心能力

1. **最小作用域站内 4 窗直开（`rules.json`）**
   - 使用 Chrome MV3 静态 `declarativeNetRequest` 规则，仅在 `initiatorDomains` 属于 RelayPrice（`relay-price-v2.pages.dev`、`agentied.work`、`www.agentied.work`、`localhost`、`127.0.0.1`）且资源类型为 `sub_frame` 时移除 `x-frame-options`、`content-security-policy`、`content-security-policy-report-only`。
   - **绝不影响您平时访问任何其他网站的浏览器安全头。**
2. **用户主动点击才触发的本地填表（`bridge-relayprice.js` + `background.js` + `autofill-frame.js`）**
   - 仅当您在 RelayPrice 4 窗工作台主动点击「⚡ 本地填表」按钮时，将邮箱、用户名、密码经本机内存路由至严格匹配 `location.origin === targetOrigin` 的目标子框架。
   - 使用原生 `HTMLInputElement.prototype.value` setter 并触发标准 `input`/`change` 事件，兼容 React / Vue / Semi / Ant Design / Element Plus。
   - **绝不自动点击提交按钮，绝不触碰任何验证码 / Turnstile / reCAPTCHA / hCaptcha / 短信或邮箱验证码输入框。**
3. **被动发现、主动确认回填 API Key（`autofill-frame.js`）**
   - 仅在 RelayPrice 站内打开的子框架中，当您复制或生成未打码的 `sk-...` Key 时，在子窗右下角弹出非阻塞提示条。
   - **只有您亲自点击「回填到 RelayPrice」按钮时**，才通过本机消息传回工作台自动填单。

## 3 步本地安装指南（约 30 秒）

1. **解压插件包**
   将 `relayprice-companion-ext.zip` 解压到一个常驻本地文件夹（安装后请勿删除该文件夹）。
2. **打开浏览器扩展管理页并开启「开发者模式」**
   - Chrome / Brave / Arc：地址栏访问 `chrome://extensions/`
   - Microsoft Edge：地址栏访问 `edge://extensions/`
   - 打开右上角（或左侧）的 **「开发者模式」** 开关。
3. **加载已解压的扩展程序**
   - 点击 **「加载已解压的扩展程序」**（或直接将解压后的文件夹拖入页面），选中包含 `manifest.json` 的目录。
   - 返回 RelayPrice 页面刷新一次，顶栏即亮起绿色 **「⚡ 伴侣已连 v1.0.0」**。

## 安全与隐私审计清单

本扩展完全开源，无构建混淆，所有文件均可直接阅读核查：

| 文件 | 职责与安全边界 |
| --- | --- |
| `manifest.json` | MV3 清单，仅声明 `declarativeNetRequest`、`webNavigation` 及受限注入规则 |
| `rules.json` | 静态 DNR 规则：限定 `initiatorDomains` + `sub_frame`，仅移除防嵌响应头 |
| `background.js` | 纯本地内存消息路由器：**零 `fetch`/外网请求、零云端上报、零密码存储** |
| `bridge-relayprice.js` | 仅注入 RelayPrice 顶层页面，严格校验 `event.source === window` 与 `origin` |
| `autofill-frame.js` | 仅在 RelayPrice 嵌套子框架内工作，严格核对 `location.origin === targetOrigin`，禁止自动提交与触碰人机校验 |
| `popup.html` / `popup.js` | 展示插件实时运行状态、安全承诺与一键进入 RelayPrice 实战舱 |

## 双向通信协议（`window.postMessage`）

- 网页探测插件：`{ type: "RELAYPRICE_COMPANION_PING" }`
- 插件就绪回执：`{ type: "RELAYPRICE_COMPANION_READY", version: "1.0.0", capabilities: ["iframe_unblock", "local_autofill", "key_capture"] }`
- 网页触发本地填表：`{ type: "RELAYPRICE_AUTOFILL_REQUEST", targetOrigin: "https://example.com", email, username, password }`
- 填表结果回执：`{ type: "RELAYPRICE_AUTOFILL_RESULT", targetOrigin, ok, filledCount, fields, reason }`
- 用户主动回填 Key：`{ type: "RELAYPRICE_KEY_CAPTURED", domain, apiKey }`
