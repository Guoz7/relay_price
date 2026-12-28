# RelayPrice（中转雷达）远程 MCP 接入文档

> 免安装、免登录、免填 API Key，1 行地址即可把全网实时测活的公益 API 雷达、1 秒避坑体检与同负载比价能力接入 **千问 Go**、**Claude Code**、**Cursor**、**Cherry Studio** 等支持 MCP 的客户端。

---

## 一、连接信息

| 项目 | 配置值 |
| --- | --- |
| **MCP 服务地址** | `https://agentied.work/mcp` |
| **传输协议** | `Streamable HTTP`（MCP `2025-03-26` 标准） |
| **鉴权方式** | 公开只读，**无需 API Key / 无需登录** |
| **网页可视化指引** | `https://agentied.work/free#mcp`（浏览器直接打开 `/mcp` 也会自动跳转至此） |

---

## 二、各客户端接入方式

### 1. 千问 Go（推荐，30 秒搭建个人应用）

1. 打开千问 Go，进入 **自定义 MCP / 插件接入**；
2. 传输类型选择 **Streamable HTTP**，填入地址：`https://agentied.work/mcp`，保存即可；
3. **直接对话使用**，或复制下方提示词发给千问 Go，一键生成 3 按钮个人应用：

```text
请帮我创建一个「AI 免费算力防坑管家」应用，接入我配置好的 RelayPrice MCP 工具。
界面做成极简的 3 个快捷按钮卡片，回复全用大白话、只给直接能用的结论：

1. 按钮一【按软件领今日免费站】：
   让用户选择正在用的软件（Cursor / Claude Code / Cherry Studio / 其他）和想用的模型（DeepSeek / Claude / GPT），调用 recommend_lazy_free_pack 筛出此刻探活在线、最省事可注册的前 2 家公益站，标注快捷登录/日签等要点，并给出回跳比价网一键配置的链接。站方赠额须写“站方公告称”，并提醒勿传隐私密钥。

2. 按钮二【扔个网址 1 秒排雷】：
   用户输入任意中转站/公益站网址，调用 check_station_health 给出红绿灯结论（在线状态、是否暂停注册、有无风险预警或近期调价），如不可用或高风险自动补 2 个活体平替。

3. 按钮三【限流急救 / 算算花钱多便宜】：
   用户反馈免费站限流或想对比付费成本时，用日常档位（轻度聊天 / 每天写代码 2 小时 / 重度任务）调用 estimate_lazy_api_cost 从精选比价橱窗算清同负载最低月费，给出可复算比价单链接，并提示可用站内多站防断流池。
```

---

### 2. Claude Code（命令行一行接入）

```bash
claude mcp add --transport http relayprice https://agentied.work/mcp
```

接入后在对话里直接问“帮我找今天能给 Claude Code 免费用的公益站”即可触发。

---

### 3. Cursor / Cherry Studio / Cline / 通用 `mcp.json`

在客户端的 MCP 配置文件（如 `.cursor/mcp.json` 或客户端设置 → MCP 服务器）中添加：

```json
{
  "mcpServers": {
    "relayprice": {
      "url": "https://agentied.work/mcp",
      "type": "streamable-http"
    }
  }
}
```

> 注：部分客户端字段名为 `"transport": "streamable-http"` 或 `"transportType": "streamable-http"`，按客户端表单选择 **Streamable HTTP** 并填入 `https://agentied.work/mcp` 即可。

---

## 三、3 个内置工具与口语示例

| 工具名 | 适用场景 | 怎么跟 AI 说话（示例） |
| --- | --- | --- |
| `recommend_lazy_free_pack` | **按软件领今日活体免费站** | “我电脑装了 Claude Code / Cursor，想免费用 DeepSeek 或 Claude，挑今天活着最好注册的给我。” |
| `check_station_health` | **扔网址 1 秒照妖排雷** | “群里有人发了 xxx.com，帮我看看现在还活着吗、靠不靠谱？不行顺手换两个平替。” |
| `estimate_lazy_api_cost` | **断流急救 & 大白话算月费** | “我每天写代码 2 小时，买付费 DeepSeek 或 Claude 一个月最便宜大概花多少钱？” |

---

## 四、快速连通性测试（可选）

如果需要在终端确认接口连通，可直接执行：

```bash
curl -s https://agentied.work/mcp -H "Accept: application/json"
```

返回包含 `"ok": true` 与 3 个工具列表即表示连通正常。

---

## 五、使用边界与说明

1. **绝不收集 API Key**：本服务纯只读，严禁在任何工具参数中传入你的 API Key（系统检测到 Key 格式会自动拦截）。
2. **第三方域名脱敏回流**：除官方公益保底通道（`free.agentied.top`）外，第三方公益与付费站点在 MCP 中均做脱敏展示，点击返回卡片中的比价网链接即可查看完整实测档案、领码攻略与安全跳转。
3. **口径客观中立**：所有推荐与比价均按实时探活和同负载估算成本中立输出，无商业改排名；未核验票据的站点一律标注「资质待核」；站方赠额统一标明「站方公告称」，不承诺必到账。
4. **安全使用提醒**：公益站适合体验与轻度使用，稳定性不保，请勿传入敏感业务或私钥；如遇单站限流，可前往 `https://agentied.work/free?tab=invoke` 使用站内多站防断流池。
