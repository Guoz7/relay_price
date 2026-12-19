"""Interactive Relay Station Analyzer & API Key Model Testing Workbench (/verify/).

Unifies three workflows in one zero-storage consumer workbench:
1. Station Analysis by Name / Domain / URL:
   - Instant lookup in `/station-index.json` across all indexed & closed stations (grade, score,
     official-price discount, domain age / shared-host PSL warning, uptime, price stability, tags, flagships).
   - Live on-demand analysis via stateless Cloudflare Pages Function (`POST /api/analyze`) for any unlisted URL.
2. API Key Upload / Paste -> Auto Model Discovery & Multi-Model Batch Testing:
   - Client-side `.txt` / `.env` / `.json` file parser & smart config paste (original file never uploaded).
   - `POST /api/verify` (`action: "discover"`) queries `/v1/models` to list every model the Key can call.
   - `POST /api/verify` (`action: "quick_probe"`) concurrently tests up to 12 selected models for real
     connectivity, latency (TTFB / total ms), tok/s, model echo anti-swap, and plain-Chinese error diagnosis.
3. Single-Model Deep Authenticity & Anti-Downgrade Verification (L1 / L2 / L3):
   - Full 8-check suite (`auth_score` + `iq_score` via `/api/verify`) and local zero-upload CLI generator
     (`python tools/verify_model.py --tier ...`).
"""

from __future__ import annotations

from typing import Any

QUICK_MODELS = ["claude-sonnet-5-5", "claude-opus-5-5", "gpt-6-astra", "deepseek-v4.1-flash", "gemini-4-carbon"]

AUTH_STEPS = [
    ("fingerprint", "协议指纹与模型回显"),
    ("thinking", "Thinking 签名 / 推理遥测"),
    ("tool", "动态 Tool-Calling"),
    ("cache", "两轮 Prompt Cache"),
]
IQ_STEPS = [
    ("iq_trace", "状态机执行追踪"),
    ("iq_logic", "多约束逻辑推理"),
    ("iq_constraints", "复合指令遵从"),
    ("context_hop", "长文多跳防截断"),
]
STEPS = AUTH_STEPS + IQ_STEPS

TIERS = [
    ("l1_auth", "L1 快速真伪", "协议指纹 · 签名防篡改 · 工具 · 缓存", "约 4k tokens", "≈ ¥0.04", "4 项 · 约 6–12 秒",
     ["fingerprint", "thinking", "tool", "cache"]),
    ("l2_iq", "L2 真伪 + 智商抽检", "L1 全部 + 状态机追踪 · 逻辑推理 · 复合指令", "约 9k tokens", "≈ ¥0.09",
     "7 项 · 约 10–18 秒", ["fingerprint", "thinking", "tool", "cache", "iq_trace", "iq_logic", "iq_constraints"]),
    ("l3_deep", "L3 深度防降级", "L2 全部 + 长文 3 跳追踪防静默截断", "约 22k tokens", "≈ ¥0.22", "8 项 · 约 15–30 秒",
     [c for c, _ in STEPS]),
]
NUMS = "①②③④⑤⑥⑦⑧"


def _chips() -> str:
    return "".join(
        f'<button type="button" class="chip-btn" data-vmodel="{m}" aria-pressed="{"true" if i == 0 else "false"}">{m}</button>'
        for i, m in enumerate(QUICK_MODELS)
    )


def _tiers() -> str:
    out = []
    for tid, name, desc, tok, cost, eta, checks in TIERS:
        rec = ' <span class="v-rec">推荐</span>' if tid == "l2_iq" else ""
        out.append(
            f'<button type="button" class="v-tier" data-vtier="{tid}" data-checks="{",".join(checks)}" '
            f'aria-pressed="{"true" if tid == "l2_iq" else "false"}"><b>{name}{rec}</b><span>{desc}</span>'
            f'<small><em>{tok}</em><em>{cost}</em><em>{eta}</em></small></button>'
        )
    return "".join(out)


def _checks() -> str:
    on = set(TIERS[1][6])

    def group(title: str, steps: list[tuple[str, str]], start: int, cls: str) -> str:
        boxes = "".join(
            f'<label><input type="checkbox" name="vchk" value="{cid}"{" checked" if cid in on else ""}> {NUMS[start + i]} {label}</label>'
            for i, (cid, label) in enumerate(steps)
        )
        return f'<fieldset class="v-group {cls}"><legend>{title}</legend>{boxes}</fieldset>'

    return group("真伪特征（auth_score）", AUTH_STEPS, 0, "g-auth") + group("智商保真（iq_score）", IQ_STEPS, 4, "g-iq")


def _steps() -> str:
    return "".join(
        f'<li data-step="{cid}" class="is-idle"><i aria-hidden="true"></i><span>{label}</span><small>待执行</small></li>'
        for cid, label in STEPS
    )


BODY_HEAD = """
<section class="hero sm st-hero-compact">
  <h1>中转站体检与 API Key 真伪实测台</h1>
  <p class="lead">选一个任务开始：边缘无状态转发、配置文件仅本地内存解析，测试 Key 绝不落盘。</p>
</section>

<section class="verify-box wb-tabs-wrap" id="verify-app" data-tabs>
  <div id="v-receipt-banner" hidden style="margin-bottom:14px;padding:12px 14px;border-radius:10px;border:1px solid #0ea5e9;background:rgba(14,165,233,.08)"></div>
  <div class="tab-list wb-tabs" role="tablist" aria-label="选择体检与验真任务">
    <button type="button" id="wb-tab-sa" role="tab" class="on" aria-selected="true" aria-controls="sa-section">① 查中转站分析（无需 Key）</button>
    <button type="button" id="wb-tab-kv" role="tab" aria-selected="false" tabindex="-1" aria-controls="kv-section">② 上传 Key 批量测模型</button>
    <button type="button" id="wb-tab-deep" role="tab" aria-selected="false" tabindex="-1" aria-controls="deep-section">③ L1–L3 深度防掉包抽检</button>
  </div>

  <div class="wb-stage" id="sa-section" role="tabpanel" aria-labelledby="wb-tab-sa">
    <div class="wb-head">
      <span class="sec-num" aria-hidden="true">01</span>
      <div>
        <h2>查中转站分析</h2>
        <p class="muted">输入中转站中文名、英文名或域名秒出体检结论；未收录站点可直接点「实时在线体检」。</p>
      </div>
    </div>
    <div class="sa-bar">
      <div class="search sa-search" role="search">
        <input id="sa-input" type="text" inputmode="search" placeholder="输入中转站名或网址，如 老张 / Aiberm / PackyAPI / https://api.example.com" autocomplete="off" aria-label="输入中转站名称或网址">
        <div id="sa-sug" class="sug" hidden></div>
      </div>
      <button type="button" class="btn primary" id="sa-live-btn">实时在线体检</button>
    </div>
    <p class="muted sa-msg" id="sa-status" role="status" aria-live="polite">输入站名即可从站内档案秒出分析并自动带入接口地址；未收录域名点「实时在线体检」现抓公开报价与风险信号。</p>
    <div id="sa-card" class="sa-card" hidden></div>
  </div>

  <div class="wb-stage" id="kv-section" role="tabpanel" aria-labelledby="wb-tab-kv" hidden>
    <div class="wb-head">
      <span class="sec-num" aria-hidden="true">02</span>
      <div>
        <h2>上传 / 粘贴 API Key，批量测试中转站模型</h2>
        <p class="muted">支持直接粘贴 Key 或上传 <code>.txt</code> / <code>.env</code> / <code>.json</code> 配置文件（原文件仅在浏览器本地解析，绝不上传或存储 Key）。</p>
      </div>
    </div>

    <div class="kv-grid">
      <label>中转站 Base URL
        <input id="v-url" type="url" placeholder="https://api.example.com" autocomplete="off" inputmode="url">
      </label>
      <label>测试用 API Key（支持粘贴多行 <code>BASE_URL + KEY</code> 自动识别）
        <span class="kv-key-wrap">
          <input id="v-key" type="password" placeholder="sk-... 或直接粘贴 .env / 配置文本" autocomplete="new-password" spellcheck="false">
          <button type="button" class="btn sm" id="v-key-eye" aria-label="显示或隐藏 API Key">显示</button>
        </span>
      </label>
    </div>

    <div class="kv-upload" id="v-dropzone">
      <div class="kv-upload-left">
        <label class="btn sm kv-file-btn" for="v-key-file">上传 Key 文件（.txt / .env / .json）</label>
        <input id="v-key-file" type="file" accept=".txt,.env,.json,.cfg,.conf,.ini,.md,text/plain,application/json" hidden>
        <span class="muted">或把配置文件拖到这里 · 自动提取接口地址与 Key，仅在本地内存解析</span>
      </div>
      <div class="kv-upload-acts">
        <button type="button" class="btn primary" id="v-discover-btn">拉取 Key 可用模型</button>
        <button type="button" class="btn" id="v-batch-run">一键批量测试选中模型</button>
        <button type="button" class="btn" id="v-billing-btn">实扣核价（查标价偏差）</button>
        <button type="button" class="btn sm" id="v-batch-stop" hidden>停止批量测试</button>
      </div>
    </div>
    <label class="kv-optin" id="v-share-wrap">
      <input type="checkbox" id="v-share-tel">
      <span><b>匿名贡献本次测速与验真结果</b>（仅聚合站点域名、模型名、首字/吞吐与通过结论，<b>绝不上传或保存 API Key 与对话正文</b>；勾选后将点亮该站档案页的速度与热力时间线）</span>
    </label>
    <p class="muted kv-msg" id="v-key-msg" role="status" aria-live="polite">隐私保障：边缘函数仅内存转发、绝不落盘、记录或回显 API Key；建议使用小额临时 Key 测试。</p>
    <div id="v-billing-wrap" hidden></div>

    <div id="v-disc-wrap" class="kv-disc" hidden>
      <div class="kv-disc-bar">
        <b id="v-disc-summary">已拉取可用模型</b>
        <div class="kv-disc-ops">
          <button type="button" class="btn sm" id="v-pick-rec">选推荐主力</button>
          <button type="button" class="btn sm" id="v-pick-vis">选当前筛选（最多 12 个）</button>
          <button type="button" class="btn sm" id="v-pick-none">清空</button>
        </div>
      </div>
      <div class="kv-disc-filters">
        <div class="kv-fams" id="v-disc-fams" role="group" aria-label="按模型系列筛选"></div>
        <input id="v-disc-filter" type="search" placeholder="筛选模型名，如 sonnet / gpt-6 / deepseek" autocomplete="off" aria-label="筛选可用模型">
      </div>
      <div id="v-disc-grid" class="kv-disc-grid"></div>
    </div>

    <div id="v-batch-wrap" class="kv-batch" hidden>
      <div class="v-prog" aria-hidden="true"><i id="v-batch-bar"></i></div>
      <div class="kv-batch-head">
        <div id="v-batch-summary">准备开始批量实测…</div>
        <button type="button" class="btn sm" id="v-batch-copy" hidden>复制批量实测报告（Markdown）</button>
      </div>
      <div class="tbl-wrap">
        <table class="plain kv-tbl">
          <thead><tr><th>模型 ID</th><th>实测状态与诊断</th><th>协议</th><th>首字 / 总耗时</th><th>吞吐</th><th>防掉包回显</th><th>深度验真</th></tr></thead>
          <tbody id="v-batch-body"></tbody>
        </table>
      </div>
    </div>
  </div>

  <div class="wb-stage" id="deep-section" role="tabpanel" aria-labelledby="wb-tab-deep" hidden>
    <div class="wb-head">
      <span class="sec-num" aria-hidden="true">03</span>
      <div>
        <h2>单模型深度真伪与防降智抽检（L1 / L2 / L3）</h2>
        <p class="muted">每次用随机种子现场生成全新挑战，按 <b>真伪特征分</b>（签名篡改负检、工具、缓存）与 <b>智商保真分</b>（状态机、逻辑推理、复合指令、长文多跳）双线独立打分。</p>
      </div>
    </div>

    <div class="verify-tabs" role="tablist" aria-label="检测模式">
      <button type="button" class="btn sm on" data-vtab="online" role="tab" aria-selected="true">在线一键验真（Cloudflare 边缘无状态转发）</button>
      <button type="button" class="btn sm" data-vtab="local" role="tab" aria-selected="false">本机开源脚本验真（Key 完全不离本机）</button>
    </div>

    <div class="v-tiers" role="group" aria-label="检测档位">"""

BODY_FORM = """</div>

    <div class="calc-grid" style="margin-top:12px">
      <label>目标模型 ID（也可在上方点任意模型的「深度验真 →」）<input id="v-model" type="text" value="claude-sonnet-5-5" list="v-models" autocomplete="off" spellcheck="false"></label>
      <label>底层协议<select id="v-proto">
        <option value="auto">自动匹配（Claude→Anthropic，GPT-6→Responses，Gemini→原生）</option>
        <option value="anthropic">Anthropic 原生（/v1/messages）</option>
        <option value="openai-response">OpenAI 新版接口（/v1/responses）</option>
        <option value="openai">OpenAI Chat（/v1/chat/completions）</option>
        <option value="gemini">Gemini 原生（/v1beta/models/…:generateContent）</option>
      </select></label>
    </div>
    <div class="v-chips" role="group" aria-label="常用模型快捷选择"><span class="muted">常用：</span>"""

BODY_MID = """<small class="muted" id="v-proto-hint" aria-live="polite"></small></div>

    <datalist id="v-models">
      <option value="claude-sonnet-5-5">
      <option value="claude-opus-5-5">
      <option value="claude-fable-5-2">
      <option value="gpt-6-astra">
      <option value="gpt-6.1-sol">
      <option value="gpt-5.4">
      <option value="deepseek-v4.1-flash">
      <option value="deepseek-v4-pro">
      <option value="gemini-4-carbon">
    </datalist>

    <div class="v-checks">"""

BODY_PANES = """</div>
    <div class="v-opts">
      <label>随机种子（留空则每次随机；填写后可复现同一套挑战）<input id="v-seed" type="text" inputmode="numeric" placeholder="随机" autocomplete="off" spellcheck="false"></label>
      <label id="v-ctx-wrap">长文多跳上下文 token（在线 4,000–28,000）<input id="v-ctx" type="number" min="4000" max="28000" step="1000" value="12000"></label>
    </div>

    <div id="v-pane-online">
      <div class="v-key-row">
        <p class="muted" id="v-deep-target" style="flex:1;margin:0">将使用「② 上传 Key 批量测模型」中填写的 Base URL 与 API Key 执行单模型深度抽检。<button type="button" class="btn sm" id="v-goto-kv" style="margin-left:8px">去填 URL 与 Key →</button></p>
        <button type="button" class="btn primary" id="v-run">开始深度鉴别</button>
      </div>
      <p class="muted" id="v-status" role="status" aria-live="polite">先跑协议指纹（Key / URL / 模型不可用时立即停止，不浪费 token），其余项每批 3 个并行。token 与费用为粗估（按约 ¥10 / 百万 token），实际以中转站账单为准。代码完全开源：<a href="https://github.com/Guoz7/relay_price/blob/main/functions/api/verify.js" target="_blank" rel="noopener">functions/api/verify.js</a>。</p>
      <div class="v-progress" id="v-progress" hidden>
        <div class="v-prog" aria-hidden="true"><i id="v-prog-bar"></i></div>
        <ol class="v-steps" id="v-steps">"""

BODY_TAIL = r"""</ol>
      </div>
    </div>

    <div id="v-pane-local" hidden>
      <p class="muted">如果你不希望测试 Key 经过任何云端转发，直接复制下方命令在本机运行零依赖开源脚本（<a href="https://github.com/Guoz7/relay_price/blob/main/tools/verify_model.py" target="_blank" rel="noopener">tools/verify_model.py</a>，挑战生成器、判分器与在线版逐项同步）。本机版长文多跳最高支持 64,000 token；加上 <code>--reference-url</code> 与 <code>--reference-key</code> 后，会用<b>同一个种子</b>对官方端点做差分对照。</p>
      <div class="codebox">
        <pre id="v-cli"></pre>
        <button type="button" class="btn sm copy" id="v-copy-cli">复制命令</button>
      </div>
    </div>

    <div id="v-result" hidden>
      <div class="v-gauges" id="v-gauges"></div>
      <div class="v-verdict" id="v-verdict"></div>
      <div id="v-cards"></div>
      <div class="v-actions">
        <button type="button" class="btn sm" id="v-copy-md">复制 Markdown 验真报告（可贴社区 / 纠错）</button>
        <a class="btn sm" id="v-review-link" href="https://github.com/Guoz7/relay_price/issues/new/choose" target="_blank" rel="noopener">把本次实测提交为站点评价 →</a>
      </div>
      <details class="groups"><summary>查看完整原始 JSON 证据</summary><div class="codebox"><pre id="v-raw"></pre></div></details>
    </div>
  </div>
</section>

<details class="ui-fold verify-doc-fold">
  <summary class="ui-fold-sum">
    <span class="ui-fold-t"><strong>查看检测原理、双线判分规则与开放 API 文档</strong> <small class="muted">真伪特征 (auth_score) · 智商保真 (iq_score) · POST /api/analyze &amp; /api/verify</small></span>
    <span class="ui-fold-c">展开 ▾</span>
  </summary>
  <div class="ui-fold-body prose">
  <h2>为什么要把“真伪”和“智商”分开打分？</h2>
  <p>真伪特征分看<b>链路是不是原生的</b>，智商保真分看<b>回答你的是不是声明的那一档模型</b>。两者互不补偿：签名篡改被接受，或任一分数低于 55，结论直接判为异常。所有挑战都由随机种子（Mulberry32 伪随机数）现场生成，判分全部是精确比对，<b>不用大模型当裁判</b>。仓库开源也无妨：中转站无法用正则识别固定题目、只把探测请求转给官方上游。</p>
  <h2>真伪特征（auth_score）</h2>
  <ul>
    <li><b>Anthropic Thinking 签名回传 + 篡改负向校验</b>：先回传真签名，应按动态算术正确续答；再并行回传一份只改动 8 个字符的篡改签名，原生上游必然以 400 拒绝。篡改签名也被接受，说明签名根本没人校验，基本可判定是伪造 thinking 或转译链路。</li>
    <li><b>协议指纹与 usage 自洽</b>：响应结构、ID 格式、模型回显与动态算术；二轮输入 token 必须随上下文增长，同时记录 TTFB、总耗时与 tok/s。</li>
    <li><b>动态 Tool-Calling</b>：工具名、参数键、枚举值与整型编号每次都不同，筛出吞工具调用、降级纯文本或 schema 漂移的渠道。</li>
    <li><b>两轮 Prompt Cache</b>：约 1,350 token 的动态条款库（含会话随机串与随机目标条款），次轮必须命中缓存读 token 且答对条款编号。</li>
  </ul>
  <h2>智商保真（iq_score）</h2>
  <ul>
    <li><b>状态机执行追踪</b>：随机生成 6 步整数程序（条件分支、取模、按位异或），要求给出精确终态与 checksum。剥离推理档或换成小模型，最容易在这里露馅。</li>
    <li><b>多约束逻辑推理</b>：4 人 × 3 属性的推理题，每道题都由内置精确求解器证明唯一解，绝不出现有歧义的题。</li>
    <li><b>复合指令遵从</b>：4 条可程序判定的约束同时成立（动态键名、精确数量、禁用字母、长度单调），报告具体哪一条被破坏。</li>
    <li><b>长文多跳追踪</b>（仅 L3）：在约 12,000 token 的日志里，于约 15% / 52% / 87% 深度埋入 3 跳指针链，并混入诱饵链；同时比对上游返回的 prompt_tokens 与估算值，识别静默截断或 token 虚增。</li>
  </ul>
  <h2>开放分析与验真 API</h2>
  <p><code>POST /api/analyze</code> 支持对任意公网 HTTPS 中转域名做只读体检（<code>GET /api/analyze</code> 查看 Schema）；<code>POST /api/verify</code> 支持 <code>action: "discover"</code>（拉取 Key 可用模型）、<code>action: "quick_probe"</code>（单模型极速连通与防掉包探测）及 <code>verify</code>（L1/L2/L3 全套抽检，<code>GET https://agentied.work/api/verify</code> 查看 Schema）。所有接口均禁止裸 IP、内网域名与 30x 跳转，零留存、无状态。</p>
  </div>
</details>
<script>
(function(){
  "use strict";
  var params = new URLSearchParams(location.search);
  var saIn = document.getElementById('sa-input');
  var saSug = document.getElementById('sa-sug');
  var saLiveBtn = document.getElementById('sa-live-btn');
  var saStatus = document.getElementById('sa-status');
  var saCard = document.getElementById('sa-card');

  var urlIn = document.getElementById('v-url');
  var modIn = document.getElementById('v-model');
  var proIn = document.getElementById('v-proto');
  var keyIn = document.getElementById('v-key');
  var keyEye = document.getElementById('v-key-eye');
  var keyFile = document.getElementById('v-key-file');
  var dropZone = document.getElementById('v-dropzone');
  var keyMsg = document.getElementById('v-key-msg');
  var shareTel = document.getElementById('v-share-tel');
  var shareWrap = document.getElementById('v-share-wrap');
  var CROWD_LS_KEY = 'rc_crowd_v1';
  var SHARE_PREF_KEY = 'rc_share_tel';
  if(shareTel){
    try { if(localStorage.getItem(SHARE_PREF_KEY) === '1') shareTel.checked = true; } catch(e){}
    shareTel.addEventListener('change', function(){
      try { localStorage.setItem(SHARE_PREF_KEY, shareTel.checked ? '1' : '0'); } catch(e){}
    });
    if(params.get('contribute') === '1' && shareWrap) shareWrap.classList.add('hi');
  }
  function wantShare(){ return Boolean(shareTel && shareTel.checked); }
  function saveCrowdLocal(rec){
    if(!rec || !rec.d || !rec.m) return;
    try {
      var list = JSON.parse(localStorage.getItem(CROWD_LS_KEY) || '[]');
      if(!Array.isArray(list)) list = [];
      var idx = rec.s != null ? list.findIndex(function(x){ return x && x.d === rec.d && x.m === rec.m && x.s === rec.s && x.a === rec.a; }) : -1;
      var clean = {
        d: String(rec.d).toLowerCase(), m: String(rec.m).slice(0, 80), p: String(rec.p || ''), a: String(rec.a || ''),
        s: rec.s != null ? rec.s : null, ok: Boolean(rec.ok),
        st: rec.st === 'pass' ? 'pass' : (rec.st === 'warn' ? 'warn' : 'fail'),
        ttfb: typeof rec.ttfb === 'number' ? Math.round(rec.ttfb) : null,
        ms: typeof rec.ms === 'number' ? Math.round(rec.ms) : null,
        tps: typeof rec.tps === 'number' ? Math.round(rec.tps * 10) / 10 : null,
        auth: typeof rec.auth === 'number' ? rec.auth : null,
        iq: typeof rec.iq === 'number' ? rec.iq : null,
        cache: typeof rec.cache === 'boolean' ? rec.cache : null,
        tool: typeof rec.tool === 'boolean' ? rec.tool : null,
        drift: typeof rec.drift === 'number' ? rec.drift : null,
        diag: String(rec.diag || '').slice(0, 90),
        ts: String(rec.ts || new Date().toISOString())
      };
      if(idx >= 0) list[idx] = clean; else list.unshift(clean);
      localStorage.setItem(CROWD_LS_KEY, JSON.stringify(list.slice(0, 60)));
    } catch(e){}
  }
  var discBtn = document.getElementById('v-discover-btn');
  var batchBtn = document.getElementById('v-batch-run');
  var billingBtn = document.getElementById('v-billing-btn');
  var billingWrap = document.getElementById('v-billing-wrap');
  var batchStop = document.getElementById('v-batch-stop');
  var discWrap = document.getElementById('v-disc-wrap');
  var discSummary = document.getElementById('v-disc-summary');
  var discFams = document.getElementById('v-disc-fams');
  var discFilter = document.getElementById('v-disc-filter');
  var discGrid = document.getElementById('v-disc-grid');
  var batchWrap = document.getElementById('v-batch-wrap');
  var batchBar = document.getElementById('v-batch-bar');
  var batchSummary = document.getElementById('v-batch-summary');
  var batchCopy = document.getElementById('v-batch-copy');
  var batchBody = document.getElementById('v-batch-body');

  var seedIn = document.getElementById('v-seed');
  var ctxIn = document.getElementById('v-ctx');
  var ctxWrap = document.getElementById('v-ctx-wrap');
  var runBtn = document.getElementById('v-run');
  var stEl = document.getElementById('v-status');
  var hint = document.getElementById('v-proto-hint');
  var deepTarget = document.getElementById('v-deep-target');

  if(params.get('base_url')) urlIn.value = params.get('base_url');
  if(params.get('model')) modIn.value = params.get('model');
  if(params.get('protocol')) proIn.value = params.get('protocol');

  var FLAGSHIPS = ['claude-sonnet-5-5', 'claude-opus-5-5', 'gpt-6-astra', 'gpt-6.1-sol', 'deepseek-v4.1-flash', 'gemini-4-carbon'];
  var EP_NAMES = {a:'Claude Code / Anthropic', o:'OpenAI Chat / Cherry Studio', r:'Codex 新版接口', g:'Gemini 原生', i:'AI 生图', v:'AI 视频', e:'Embedding'};
  var FAM_LABELS = {all:'全部', claude:'Claude', gpt:'GPT / Codex', deepseek:'DeepSeek', gemini:'Gemini', other:'其他对话', media:'生图/语音/向量'};
  var IQ = ['iq_trace', 'iq_logic', 'iq_constraints', 'context_hop'];
  var FAIL_FAST_HTTP = [0, 401, 402, 403, 404];
  var LABELS = {anthropic:'Anthropic 原生', 'openai-response':'OpenAI Responses', openai:'OpenAI Chat', gemini:'Gemini 原生'};
  var STATUS_TXT = {pass:'通过', warn:'存疑 / 缺失', fail:'异常 / 失败'};
  var EXPLAIN = {
    fingerprint: {
      pass: '响应结构、ID 格式、模型回显与动态算术全部符合原生协议，请求确实到达了声明的协议端点。',
      warn: '能正常回答，但模型回显、ID 或结构有一项不符。常见于中转改写 model 字段或做了协议转换，需结合其他检测判断。',
      fail: '调用失败或多项指纹不符，疑似转译、降级或接口不兼容。'
    },
    thinking: {
      pass: 'Claude：真签名可二轮回传、篡改签名被上游拒绝，签名确实被校验，套壳很难伪造。其他协议：返回了原生推理遥测且 usage 自洽。',
      warn: '部分特征缺失：二轮回传异常、篡改校验未完成、usage 不自洽，或非推理档模型本身不返回推理字段。建议换推理档模型复测。',
      fail: '缺少有效签名、篡改签名仍被接受或推理答错。Claude 渠道出现此项，基本可判定不是原生链路。'
    },
    tool: {
      pass: '强制调用动态生成的工具，返回了结构化调用且整数参数类型精确，适合 Claude Code / Agent 工作流。',
      warn: '调用了工具但参数类型漂移（例如整数变成字符串），严格 schema 的 Agent 可能出错。',
      fail: '没有按动态 schema 返回结构化工具调用，Agent / 编程类工作流会直接失败。'
    },
    cache: {
      pass: '第二轮命中了缓存读 token 且答对了随机条款，编程场景的缓存折扣真实生效。',
      warn: '未观察到缓存命中或条款召回错误：可能剥离了缓存头、多账号轮询，或未达到上游最小缓存阈值。',
      fail: '缓存测试请求失败，无法评估缓存命中。'
    },
    iq_trace: {
      pass: '精确执行了随机生成的 6 步整数程序，推理能力与旗舰档一致。',
      warn: '只有 3/4 个终态字段正确，常见于推理档被削减或量化模型的计算漂移。',
      fail: '终态大面积错误或没有给出 JSON，疑似静默换成弱模型或剥离了推理。'
    },
    iq_logic: {
      pass: '完整推出唯一解（唯一性已由内置求解器证明），多步演绎能力正常。',
      warn: '接近唯一解但有个别属性错误，建议换一个种子复测。',
      fail: '多数属性推错或没有给出 JSON，疑似静默降级为弱模型。'
    },
    iq_constraints: {
      pass: '4 条约束同时满足，复合指令遵从能力正常。',
      warn: '有 1 条约束被破坏，见下方明细。',
      fail: '2 条及以上约束被破坏，指令遵从明显弱于旗舰档。'
    },
    context_hop: {
      pass: '在长日志的前段、中段、后段完成 3 跳追踪，且上游 prompt_tokens 与估算一致，未发现截断。',
      warn: '答案正确，但上游 prompt_tokens 与估算偏差异常，疑似截断输入或虚增计费。',
      fail: '没有追到正确的 FINAL_CODE 或命中诱饵链，疑似静默截断、丢失中段上下文或回退弱模型。'
    }
  };

  function esc(s){ return String(s==null?'':s).replace(/[&<>"]/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c];}); }
  function all(sel){ return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function isIq(id){ return IQ.indexOf(id) >= 0; }
  function money(v){
    if(v == null || !isFinite(v)) return '—';
    if(v >= 1) return '¥' + (+Number(v).toFixed(2));
    if(v >= 0.01) return '¥' + (+Number(v).toFixed(4));
    return '¥' + (+Number(v).toFixed(6));
  }
  function maskKey(k){
    var s = String(k||'').trim();
    if(s.length <= 8) return '****';
    return s.slice(0, 4) + '••••' + s.slice(-4);
  }
  function extractHost(raw){
    var s = String(raw||'').trim();
    if(!s) return '';
    try {
      var u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : ('https://' + s));
      return u.hostname.toLowerCase();
    } catch(e){ return ''; }
  }
  function looksLikeDomain(s){
    var h = extractHost(s);
    return Boolean(h && h.indexOf('.') > 0 && /^[a-z0-9.-]+$/.test(h));
  }
  function fmtAge(days, sh){
    if(sh) return ['托管域名 (*.' + sh + ')', 'danger'];
    if(days == null || !isFinite(days)) return ['未知', ''];
    if(days < 90) return [Math.round(days) + ' 天（新站预警）', 'warn'];
    if(days < 365) return [Math.round(days / 30) + ' 个月', ''];
    return [(days / 365).toFixed(1) + ' 年', 'ok'];
  }
  function copy(text, btn, label, done){
    var ok = function(){ btn.textContent = done; btn.classList.add('done'); setTimeout(function(){ btn.textContent = label; btn.classList.remove('done'); }, 1600); };
    if(navigator.clipboard && window.isSecureContext){ navigator.clipboard.writeText(text).then(ok, function(){ btn.textContent = '请手动复制'; }); }
    else { btn.textContent = '请手动复制'; }
  }

  // ---------- Stage 1: Station lookup & live analysis
  var stData = null, stLoading = null;
  function loadStations(){
    if(stData) return Promise.resolve(stData);
    if(!stLoading){
      var p = (window.RCData && typeof window.RCData.getStations === 'function')
        ? window.RCData.getStations()
        : fetch('/station-index.json').then(function(r){ return r.ok ? r.json() : null; });
      stLoading = p.then(function(d){
        stData = d && Array.isArray(d.rows) ? d : {flagships: FLAGSHIPS, rows: [], closed: []};
        return stData;
      }, function(){
        stData = {flagships: FLAGSHIPS, rows: [], closed: []};
        return stData;
      });
    }
    return stLoading;
  }
  function matchStations(query, doc){
    var raw = String(query||'').trim().toLowerCase();
    if(!raw) return [];
    var host = extractHost(raw);
    var out = [];
    (doc.rows || []).forEach(function(r){
      var d = String(r.d||'').toLowerCase(), n = String(r.n||'').toLowerCase();
      var als = (r.al || []).map(function(x){ return String(x).toLowerCase(); });
      var sc = -1;
      if(d === raw || d === host || n === raw || als.indexOf(raw) >= 0 || als.indexOf(host) >= 0) sc = 1000;
      else if(n && n.indexOf(raw) === 0) sc = 750;
      else if(d.indexOf(raw) === 0 || (host && d.indexOf(host) === 0)) sc = 700;
      else if(n && n.indexOf(raw) > 0) sc = 500;
      else if(d.indexOf(raw) >= 0 || als.some(function(a){ return a.indexOf(raw) >= 0; })) sc = 420;
      if(sc >= 0) out.push([sc + (Number(r.sc)||0) / 100, {kind:'priced', row:r}]);
    });
    (doc.closed || []).forEach(function(c){
      var d = String(c[0]||'').toLowerCase();
      var sc = -1;
      if(d === raw || d === host) sc = 900;
      else if(d.indexOf(raw) === 0) sc = 600;
      else if(d.indexOf(raw) >= 0) sc = 320;
      if(sc >= 0) out.push([sc, {kind:'closed', d:c[0], http:c[1]}]);
    });
    out.sort(function(a, b){ return b[0] - a[0]; });
    return out.slice(0, 10).map(function(x){ return x[1]; });
  }
  function renderStationCard(item, live){
    saCard.hidden = false;
    var fnames = (stData && stData.flagships) || FLAGSHIPS;
    if(item && item.kind === 'closed'){
      var domC = item.d;
      urlIn.value = 'https://' + domC;
      syncUi();
      saCard.innerHTML =
        '<div class="sa-top"><div><span class="badge warn">仅建档 · 闭源/WAF</span> <h3>'+esc(domC)+'</h3> <small class="muted">HTTP '+esc(item.http)+'</small></div>'
        + '<div class="sa-acts"><a class="btn sm" href="/site/'+encodeURIComponent(domC)+'/">查看建档页 →</a>'
        + '<button type="button" class="btn sm" data-sa-live="'+esc(domC)+'">实时复查公开接口</button></div></div>'
        + '<p class="sa-hl">该站未公开价格接口（HTTP '+esc(item.http)+'），无法自动核验报价与分组倍率。</p>'
        + '<ul class="sa-pts"><li class="vp warn">你可以直接在下方第 02 步粘贴或上传该站 API Key，实测真实可用模型、响应速度和防掉包回显。</li></ul>';
      saStatus.textContent = '已自动填入 https://' + domC + '，可直接上传或粘贴 API Key 实测模型。';
      return;
    }
    var isLive = Boolean(live);
    var dom = isLive ? live.domain : item.d;
    var name = isLive ? (live.display_name || dom) : (item.n || dom);
    var baseUrl = isLive ? live.base_url : ('https://' + dom);
    urlIn.value = baseUrl;
    syncUi();

    var headBadge = '';
    if(isLive){
      var lv = live.verdict_level === 'ok' ? 'ok' : (live.verdict_level === 'danger' ? 'danger' : 'warn');
      headBadge = '<span class="badge '+lv+'">在线实时体检</span>';
    } else {
      var stTxt = item.st === 2 ? '已实测认证' : (item.st === 3 ? '实测未达标' : '未实测最高 B 级');
      headBadge = '<span class="gr g'+esc(item.g)+'">'+esc(item.g)+'</span> <b class="sa-score">'+esc(item.sc)+' 分</b> <span class="badge'+(item.st===2?' ok':(item.st===3?' danger':''))+'">'+stTxt+'</span>';
      if(item.ver){
        var vMap = {authentic:['外部·验真通过','ok'],verified_live:['外部·实测可用','ok'],suspect:['外部·存在疑点','warn'],downgraded:['外部·疑似降智','danger'],fake:['外部·异常造假','danger']};
        var vm = vMap[item.ver];
        if(vm) headBadge += ' <span class="badge '+vm[1]+'">'+esc(vm[0])+(item.vs ? ' ('+esc(item.vs)+')' : '')+'</span>';
      }
      if(item.pct != null) headBadge += ' <small class="muted">超过全网 '+item.pct+'% 站点</small>';
    }

    var kpis = '';
    if(isLive){
      var latTxt = live.status_ms != null ? (live.status_ms + ' ms') : (live.pricing_ms != null ? (live.pricing_ms + ' ms') : '—');
      kpis = '<div class="sa-kpis">'
        + '<div><small>公网连通与延迟</small><b class="'+(live.reachable?'ok':'danger')+'">'+(live.reachable ? ('在线 · ' + latTxt) : '不可达')+'</b></div>'
        + '<div><small>域名托管检查</small><b class="'+(live.shared_host?'danger':'ok')+'">'+(live.shared_host ? ('托管子域 *.' + esc(live.shared_host)) : '独立域名')+'</b></div>'
        + '<div><small>主流价相对官网</small><b>'+esc(live.discount_text || '—')+'</b></div>'
        + '<div><small>公开模型 / 分组</small><b>'+esc(live.model_count)+' 款 / '+esc(live.group_count)+' 组</b></div>'
        + '</div>';
    } else {
      var ag = fmtAge(item.age, item.sh);
      var upCls = item.up == null ? '' : (item.up >= 95 ? 'ok' : (item.up >= 80 ? 'warn' : 'danger'));
      var stCls = item.stab >= 90 ? 'ok' : (item.stab >= 70 ? 'warn' : 'danger');
      var tpTxt = item.tp != null ? ('¥'+esc(item.tp)+'/$1 ('+(item.tpv?'实充已核实':'站内标称')+')') : '汇率未公开';
      kpis = '<div class="sa-kpis">'
        + '<div><small>开站资历 / 域名</small><b class="'+ag[1]+'">'+esc(ag[0])+'</b></div>'
        + '<div><small>近 30 天在线率</small><b class="'+upCls+'">'+(item.up == null ? '观测中' : (item.up + '%'))+'</b></div>'
        + '<div><small>防暗涨与充值口径</small><b class="'+stCls+'">'+item.stab+'/100 · '+tpTxt+'</b></div>'
        + '<div><small>在售型号 / 分组</small><b>'+item.mc+' 款 / '+item.gc+' 组'+(item.cg ? '（含 '+item.cg+' 特殊组）' : '')+'</b></div>'
        + '</div>';
    }

    var peerHtml = '';
    if(!isLive && stData && Array.isArray(stData.rows) && item.ep){
      var rootOf = function(h){ var ps = String(h||'').toLowerCase().split('.'); return ps.length >= 2 ? ps.slice(-2).join('.') : ps.join('.'); };
      var myRoot = rootOf(dom), myEp = String(item.ep || ''), wantEps = myEp.split('').filter(function(c){ return c==='a'||c==='r'||c==='o'; });
      var peers = stData.rows.filter(function(r){
        if(!r || r.d === dom || rootOf(r.d) === myRoot || Number(r.sc) < 58) return false;
        if(r.ver === 'fake' || r.ver === 'downgraded' || r.ver === 'suspect') return false;
        if(wantEps.length && !wantEps.some(function(c){ return String(r.ep||'').indexOf(c) >= 0; })) return false;
        return (Number(r.sc) > Number(item.sc)) || (item.off != null && r.off != null && Number(r.off) < Number(item.off) * 0.92);
      });
      peers.sort(function(a, b){
        var va = (a.ver==='authentic'||a.ver==='verified_live') ? 1 : 0, vb = (b.ver==='authentic'||b.ver==='verified_live') ? 1 : 0;
        if(vb !== va) return vb - va;
        var sa = (Number(a.sc)||0) - (a.off != null ? Number(a.off)/12 : 12), sb = (Number(b.sc)||0) - (b.off != null ? Number(b.off)/12 : 12);
        return sb - sa;
      });
      peers = peers.slice(0, 2);
      if(peers.length){
        var cmpUrl = '/compare/?s=' + encodeURIComponent([dom].concat(peers.map(function(p){ return p.d; })).join(','));
        peerHtml = '<div class="peer-box"><div class="peer-bh"><b>同协议平替参考（2 家独立站点）</b><a class="more" href="'+cmpUrl+'">并排对比差异 →</a></div><div class="peer-bl">'
          + peers.map(function(p){
              var diffTxt = (item.off != null && p.off != null && p.off < item.off)
                ? ('比本站约低 ' + Math.round((1 - p.off / item.off) * 100) + '%')
                : ('约官网 ' + (p.off != null ? (p.off < 10 ? '<1折' : (p.off/10).toFixed(1)+'折') : '常规价'));
              var vb = (p.ver==='authentic'||p.ver==='verified_live') ? ' <span class="badge ok">已验真</span>' : '';
              return '<a class="peer-it" href="/site/'+encodeURIComponent(p.d)+'/"><span><b class="gr g'+esc(p.g)+'">'+esc(p.g)+'</b> <b>'+esc(p.n||p.d)+'</b>'+vb+'</span><small>'+esc(p.sc)+'分 · '+esc(diffTxt)+'</small></a>';
            }).join('')
          + '</div></div>';
      }
    }

    var greens = isLive ? (live.greens || []) : (item.ok || []);
    var warns = isLive ? (live.warns || []) : (item.wn || []);
    var pts = greens.map(function(t){ return '<li class="vp ok">'+esc(t)+'</li>'; }).join('')
      + warns.map(function(w){ return '<li class="vp '+esc(w[1]||'warn')+'">'+esc(w[0])+'</li>'; }).join('');

    var tags = isLive ? (live.tags || []) : (item.tg || []);
    var tagsHtml = tags.length ? '<div class="sa-tags"><span class="muted">实用标签：</span>' + tags.map(function(t){ return '<span class="ptag info">'+esc(t)+'</span>'; }).join('') + '</div>' : '';

    var eps = String((isLive ? live.endpoints : item.ep) || '').split('').filter(function(c){ return EP_NAMES[c]; });
    var epHtml = eps.length ? '<div class="sa-tags"><span class="muted">支持协议：</span>' + eps.map(function(c){ return '<span class="pill">'+esc(EP_NAMES[c])+'</span>'; }).join('') + '</div>' : '';

    var fs = isLive ? (live.flagships || []) : (item.fs || []);
    var fsHtml = fs.length ? '<div class="sa-fs"><span class="muted">常规主力价（¥ / 百万 token，输入 / 输出）：</span>'
      + fs.map(function(r){ return '<span class="pill"><em>'+esc(fnames[r[0]]||('#'+r[0]))+'</em>'+money(r[1])+' / '+money(r[2])+'</span>'; }).join('') + '</div>' : '';

    var inDb = Boolean(stData && (stData.rows || []).some(function(r){ return r.d && r.d.toLowerCase() === dom.toLowerCase(); }));
    var acts = isLive
      ? (inDb ? '<a class="btn sm" href="/site/'+encodeURIComponent(dom)+'/">完整 30 天档案 →</a><button type="button" class="btn sm" data-sa-live="'+esc(dom)+'">再次实时刷新</button>'
              : '<a class="btn sm" href="/submit/">提交收录该站 →</a><button type="button" class="btn sm" data-sa-live="'+esc(dom)+'">再次实时刷新</button>')
      : '<a class="btn sm" href="/site/'+encodeURIComponent(dom)+'/">完整 30 天档案 →</a><button type="button" class="btn sm" data-sa-live="'+esc(dom)+'">实时刷新接口</button>';

    saCard.innerHTML =
      '<div class="sa-top"><div class="sa-title">'+headBadge+' <h3>'+esc(name)+'</h3> <code class="muted">'+esc(dom)+'</code></div><div class="sa-acts">'+acts+'</div></div>'
      + '<p class="sa-hl">'+esc((isLive ? live.headline : item.hl) || '已完成公开接口分析')+'</p>'
      + kpis
      + (pts ? '<ul class="sa-pts">'+pts+'</ul>' : '')
      + tagsHtml + epHtml + fsHtml + peerHtml
      + '<div class="sa-foot"><span class="muted">已自动填入接口地址 <code>'+esc(baseUrl)+'</code> → 下方粘贴或上传 API Key 即可拉取模型并实测</span><a class="btn sm primary" href="#kv-section">去上传 Key 测模型 ↓</a></div>';
    saStatus.textContent = (isLive ? '实时体检完成：' : '已加载站内档案分析：') + name + '（' + dom + '），接口地址已自动填入下方。';
  }

  function runLiveAnalyze(target){
    var raw = String(target || saIn.value || urlIn.value || '').trim();
    if(!raw){ saStatus.textContent = '请先输入中转站名称、域名或网址（如 老张 / api.example.com）。'; saIn.focus(); return; }
    if(!looksLikeDomain(raw)){
      loadStations().then(function(doc){
        var hits = matchStations(raw, doc);
        if(hits.length){
          var first = hits[0];
          var dom = first.kind === 'closed' ? first.d : first.row.d;
          saSug.hidden = true;
          runLiveAnalyze(dom);
        } else if(looksLikeDomain(urlIn.value)){
          runLiveAnalyze(urlIn.value);
        } else {
          saStatus.textContent = '站内未搜到名为「' + raw + '」的中转站；若要实时在线体检，请输入完整域名或网址（如 https://api.example.com）。';
        }
      });
      return;
    }
    saLiveBtn.disabled = true;
    saLiveBtn.textContent = '体检中…';
    saStatus.textContent = '正在实时读取 ' + raw + ' 的公开 /api/status 与 /api/pricing 接口…';
    fetch('/api/analyze', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({target: raw})
    }).then(function(r){ return r.json().then(function(d){ return {ok: r.ok, status: r.status, data: d}; }); })
      .then(function(res){
        saLiveBtn.disabled = false; saLiveBtn.textContent = '实时在线体检';
        if(!res.ok || res.data.error){
          saStatus.textContent = '在线体检未完成：' + (res.data.error || ('HTTP ' + res.status));
          return;
        }
        renderStationCard(null, res.data);
      }, function(err){
        saLiveBtn.disabled = false; saLiveBtn.textContent = '实时在线体检';
        saStatus.textContent = '实时体检请求失败（本地静态预览不含边缘函数，请在线上 agentied.work 使用）：' + err;
      });
  }

  var saSel = -1, saItems = [];
  function renderSaSug(){
    var q = saIn.value.trim();
    if(!q){ saSug.hidden = true; return; }
    loadStations().then(function(doc){
      saItems = matchStations(q, doc);
      saSel = saItems.length ? 0 : -1;
      var html = saItems.map(function(it, i){
        if(it.kind === 'closed'){
          return '<button type="button" data-sai="'+i+'" class="'+(i===saSel?'on':'')+'"><span><b>'+esc(it.d)+'</b> <small>仅建档 · HTTP '+esc(it.http)+'</small></span><span class="badge warn">闭源/WAF</span></button>';
        }
        var r = it.row;
        var disc = r.off != null ? (r.off < 10 ? '不到1折' : (r.off < 95 ? ((r.off/10).toFixed(1)+'折') : (r.off <= 105 ? '近官网价' : (r.off/100).toFixed(1)+'倍'))) : '';
        return '<button type="button" data-sai="'+i+'" class="'+(i===saSel?'on':'')+'"><span><span class="gr g'+esc(r.g)+'">'+esc(r.g)+'</span> <b>'+esc(r.n||r.d)+'</b> <small>'+esc(r.d)+'</small></span><span class="p">'+r.sc+'分'+(disc?' · '+disc:'')+'</span></button>';
      }).join('');
      if(looksLikeDomain(q)){
        html += '<button type="button" data-salive="1" class="'+(saItems.length?'':'on')+'"><span>🔍 实时在线体检 <code>'+esc(extractHost(q))+'</code></span><span class="p">现抓公开接口 →</span></button>';
      } else if(!html){
        html = '<div class="empty">站内暂未找到该名称；可直接输入该站域名/网址（如 https://xxx.com）点「实时在线体检」</div>';
      }
      saSug.innerHTML = html;
      saSug.hidden = false;
    });
  }
  saIn.addEventListener('focus', function(){ loadStations(); if(saIn.value.trim()) renderSaSug(); });
  saIn.addEventListener('input', renderSaSug);
  saIn.addEventListener('keydown', function(e){
    var btns = saSug.querySelectorAll('button');
    if(e.key === 'ArrowDown' && btns.length){ saSel = Math.min(saSel + 1, btns.length - 1); btns.forEach(function(b,i){ b.classList.toggle('on', i===saSel); }); e.preventDefault(); }
    else if(e.key === 'ArrowUp' && btns.length){ saSel = Math.max(saSel - 1, 0); btns.forEach(function(b,i){ b.classList.toggle('on', i===saSel); }); e.preventDefault(); }
    else if(e.key === 'Enter'){
      e.preventDefault();
      if(!saSug.hidden && btns[saSel]){ btns[saSel].click(); }
      else { runLiveAnalyze(saIn.value); }
    } else if(e.key === 'Escape'){ saSug.hidden = true; }
  });
  saSug.addEventListener('click', function(e){
    var btn = e.target && e.target.closest ? e.target.closest('button') : null;
    if(!btn) return;
    saSug.hidden = true;
    if(btn.dataset.salive){ runLiveAnalyze(saIn.value); return; }
    var it = saItems[Number(btn.dataset.sai)];
    if(!it) return;
    saIn.value = it.kind === 'closed' ? it.d : (it.row.n || it.row.d);
    renderStationCard(it.kind === 'closed' ? it : it.row, null);
  });
  saCard.addEventListener('click', function(e){
    var btn = e.target && e.target.closest ? e.target.closest('button[data-sa-live]') : null;
    if(btn) runLiveAnalyze(btn.dataset.saLive);
  });
  saLiveBtn.addEventListener('click', function(){ runLiveAnalyze(saIn.value); });
  document.addEventListener('click', function(e){ if(!saSug.contains(e.target) && e.target !== saIn) saSug.hidden = true; });

  // ---------- Stage 2: Client-side Key file / config parser, Model discovery & Batch probe
  function parseKeyConfig(raw){
    var text = String(raw || '').trim();
    var out = {api_key: '', base_url: '', model: ''};
    if(!text) return out;
    // 1. Try JSON config (Cherry Studio, Claude Code settings.json, custom JSON)
    if(text[0] === '{' || text[0] === '['){
      try {
        var obj = JSON.parse(text);
        var walk = function(node, depth){
          if(!node || typeof node !== 'object' || depth > 5) return;
          if(Array.isArray(node)){ node.forEach(function(x){ walk(x, depth + 1); }); return; }
          Object.keys(node).forEach(function(k){
            var v = node[k], kl = k.toLowerCase();
            if(typeof v === 'string'){
              var vs = v.trim();
              if(!out.api_key && /(?:api[_-]?key|auth[_-]?token|secret|^key$|^token$)/i.test(kl) && vs.length >= 8 && !/\s/.test(vs)) out.api_key = vs;
              if(!out.base_url && /(?:base[_-]?url|api[_-]?host|api[_-]?base|endpoint|^url$|^host$)/i.test(kl) && /^https?:\/\//i.test(vs)) out.base_url = vs;
              if(!out.model && /^model(?:_id|_name)?$/i.test(kl) && vs.length <= 100) out.model = vs;
            } else if(v && typeof v === 'object'){ walk(v, depth + 1); }
          });
        };
        walk(obj, 0);
      } catch(e){}
    }
    // 2. Try .env / key=value lines
    var lines = text.split(/\r?\n/);
    lines.forEach(function(line){
      var m = /^\s*(?:export\s+)?([A-Za-z0-9_.-]+)\s*[:=]\s*["']?([^"'\s#]+)["']?/.exec(line);
      if(!m) return;
      var k = m[1].toLowerCase(), v = m[2].trim();
      if(!out.api_key && /(?:api_key|auth_token|api-key|apikey|token)/i.test(k) && v.length >= 8) out.api_key = v;
      if(!out.base_url && /(?:base_url|api_base|api_host|endpoint|url)/i.test(k) && /^https?:\/\//i.test(v)) out.base_url = v;
      if(!out.model && /^(?:default_)?model$/i.test(k)) out.model = v;
    });
    // 3. Fallback regex extraction for raw pasted URL + sk-... key
    if(!out.base_url){
      var um = /https:\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}(?:\/[^\s"'`<>]*)?/.exec(text);
      if(um) out.base_url = um[0].replace(/[),;]+$/, '');
    }
    if(!out.api_key){
      var km = /\b((?:sk|cr|rk|pk|ak|key|ai|api)[-_][A-Za-z0-9._-]{10,200})\b/.exec(text);
      if(km) out.api_key = km[1];
    }
    if(!out.api_key && lines.length === 1 && !/\s/.test(text) && text.length >= 8 && !/^https?:\/\//i.test(text)){
      out.api_key = text;
    }
    return out;
  }

  function applyParsedConfig(text, sourceLabel, autoDiscover){
    var parsed = parseKeyConfig(text);
    if(!parsed.api_key && !parsed.base_url){
      keyMsg.textContent = '未能从' + sourceLabel + '中识别出有效 API Key 或网址，请确认包含 sk-... 密钥或 BASE_URL。';
      return false;
    }
    var notes = [];
    if(parsed.api_key){ keyIn.value = parsed.api_key; notes.push('API Key（' + maskKey(parsed.api_key) + '）'); }
    if(parsed.base_url){
      urlIn.value = parsed.base_url;
      notes.push('接口地址（' + extractHost(parsed.base_url) + '）');
      lookupOrPromptDomain(parsed.base_url, false);
    }
    if(parsed.model){ modIn.value = parsed.model; notes.push('模型（' + parsed.model + '）'); }
    syncUi();
    keyMsg.textContent = '已在本地浏览器从' + sourceLabel + '提取：' + notes.join(' + ') + '（原文件未上传）。';
    if(autoDiscover && urlIn.value.trim() && keyIn.value.trim()){
      runDiscover(false);
    }
    return true;
  }

  function lookupOrPromptDomain(urlOrDom, triggerLive){
    var host = extractHost(urlOrDom);
    if(!host) return;
    loadStations().then(function(doc){
      var hits = matchStations(host, doc);
      var exact = hits.find(function(h){
        if(h.kind === 'closed') return h.d.toLowerCase() === host;
        return h.row.d.toLowerCase() === host || (h.row.al || []).some(function(a){ return a.toLowerCase() === host; });
      });
      if(exact){
        saIn.value = exact.kind === 'closed' ? exact.d : (exact.row.n || exact.row.d);
        renderStationCard(exact.kind === 'closed' ? exact : exact.row, null);
      } else if(triggerLive){
        saIn.value = urlOrDom;
        runLiveAnalyze(urlOrDom);
      } else {
        saIn.value = host;
        saStatus.textContent = '已识别域名 ' + host + '（站内暂未收录，可点上方「实时在线体检」立即分析该站）。';
      }
    });
  }

  keyEye.addEventListener('click', function(){
    var show = keyIn.type === 'password';
    keyIn.type = show ? 'text' : 'password';
    keyEye.textContent = show ? '隐藏' : '显示';
  });
  keyIn.addEventListener('paste', function(e){
    var clip = (e.clipboardData || window.clipboardData) && (e.clipboardData || window.clipboardData).getData('text');
    if(clip && (/[\r\n]/.test(clip) || clip.trim()[0] === '{' || /https?:\/\//i.test(clip))){
      e.preventDefault();
      applyParsedConfig(clip, '粘贴内容', false);
    }
  });
  function handleFile(file){
    if(!file) return;
    if(file.size > 512 * 1024){ keyMsg.textContent = '文件超过 512 KB，请上传纯文本 Key / .env / JSON 配置文件。'; return; }
    var reader = new FileReader();
    reader.onload = function(){ applyParsedConfig(String(reader.result || ''), '文件「' + file.name + '」', true); };
    reader.onerror = function(){ keyMsg.textContent = '读取本地文件失败，请直接粘贴 API Key。'; };
    reader.readAsText(file);
  }
  keyFile.addEventListener('change', function(){ if(keyFile.files && keyFile.files[0]) handleFile(keyFile.files[0]); keyFile.value = ''; });
  ['dragenter', 'dragover'].forEach(function(ev){
    dropZone.addEventListener(ev, function(e){ e.preventDefault(); dropZone.classList.add('is-drag'); });
  });
  ['dragleave', 'drop'].forEach(function(ev){
    dropZone.addEventListener(ev, function(e){ e.preventDefault(); dropZone.classList.remove('is-drag'); });
  });
  dropZone.addEventListener('drop', function(e){
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if(f) handleFile(f);
  });

  // Discovered models state
  var discModels = [], discRec = [], discSelected = {}, activeFam = 'all';
  var batchRunning = false, batchAbort = false, lastBatch = null;

  function selectedModelIds(){
    return Object.keys(discSelected).filter(function(k){ return discSelected[k]; });
  }
  function syncBatchBtnLabel(){
    var n = selectedModelIds().length;
    batchBtn.textContent = n ? ('一键批量测试选中模型（' + n + ' 个）') : '一键批量测试常用主力模型';
  }
  var V_ALIASES = {ds:'deepseek', zhipu:'glm', '智谱':'glm', '通义':'qwen', '千问':'qwen', '豆包':'doubao', '月之暗面':'kimi', '香蕉':'nano-banana'};
  function matchDiscModel(id, raw){
    var kw = String(raw||'').trim().toLowerCase();
    if(!kw) return true;
    var idS = String(id||'').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '');
    var idV = idS.replace(/(^|-)v(?=\d)/g, '$1');
    var idC = idS.replace(/-/g, '');
    var kwC = kw.replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
    if((kw.length > 2 || !/^[a-z0-9]+$/.test(kw)) && idS.indexOf(kw) >= 0) return true;
    if(kwC.length >= 3 && idC.indexOf(kwC) >= 0 && !/(?:^|-)v?\d{1,2}$/.test(kw)) return true;
    var toks = kw.split(/[\s_/,:，;|\\-]+/).filter(Boolean), splitToks = [];
    toks.forEach(function(t){
      var m = /^(ds|deepseek|gpt|claude|sonnet|opus|haiku|gemini|glm|qwen|kimi|grok)(v?\d[\d.]*[a-z]*)$/i.exec(t);
      if(m) splitToks.push(m[1], m[2]); else splitToks.push(t);
    });
    return splitToks.every(function(tk){
      var s = tk.replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '');
      if(!s) return true;
      var al = V_ALIASES[tk] || V_ALIASES[s];
      if(al && idS.indexOf(al) >= 0) return true;
      if(s.length <= 2 && /^[a-z0-9]+$/.test(s)){
        if((' ' + idS.replace(/-/g, ' ') + ' ').indexOf(' ' + s + ' ') >= 0) return true;
      } else if(idS.indexOf(s) >= 0 || idV.indexOf(s) >= 0) return true;
      if(/^v\d/.test(s) && idS.indexOf(s.slice(1)) >= 0) return true;
      return false;
    });
  }
  function filteredDiscModels(){
    var kw = discFilter.value.trim();
    return discModels.filter(function(m){
      if(activeFam !== 'all' && m.fam !== activeFam) return false;
      return matchDiscModel(m.id, kw);
    });
  }
  function renderDiscGrid(){
    var list = filteredDiscModels();
    var recSet = {};
    discRec.forEach(function(id){ recSet[id] = true; });
    if(!list.length){
      discGrid.innerHTML = '<p class="muted" style="grid-column:1/-1;margin:6px 0">当前筛选下没有匹配的模型。</p>';
      syncBatchBtnLabel();
      return;
    }
    discGrid.innerHTML = list.slice(0, 200).map(function(m){
      var chk = discSelected[m.id] ? ' checked' : '';
      var recTag = recSet[m.id] ? ' <span class="badge ok">主力</span>' : (!m.testable ? ' <span class="badge">非对话</span>' : '');
      return '<label class="kv-mitem'+(discSelected[m.id]?' on':'')+'"><input type="checkbox" data-dm="'+esc(m.id)+'"'+chk+'><code>'+esc(m.id)+'</code>'+recTag+'</label>';
    }).join('') + (list.length > 200 ? '<p class="muted" style="grid-column:1/-1;margin:4px 0">仅展示前 200 项，请用上方搜索框缩小范围。</p>' : '');
    syncBatchBtnLabel();
  }
  function renderDiscFams(counts, total){
    var order = ['all', 'claude', 'gpt', 'deepseek', 'gemini', 'other', 'media'];
    discFams.innerHTML = order.filter(function(f){ return f === 'all' || counts[f]; }).map(function(f){
      var c = f === 'all' ? total : counts[f];
      return '<button type="button" class="chip-btn" data-dfam="'+f+'" aria-pressed="'+(f===activeFam?'true':'false')+'">'+esc(FAM_LABELS[f]||f)+' <small>'+c+'</small></button>';
    }).join('');
  }
  discFams.addEventListener('click', function(e){
    var b = e.target && e.target.closest ? e.target.closest('button[data-dfam]') : null;
    if(!b) return;
    activeFam = b.dataset.dfam;
    all('#v-disc-fams button').forEach(function(x){ x.setAttribute('aria-pressed', x===b ? 'true' : 'false'); });
    renderDiscGrid();
  });
  discFilter.addEventListener('input', renderDiscGrid);
  discGrid.addEventListener('change', function(e){
    var inp = e.target;
    if(!inp || !inp.dataset.dm) return;
    if(inp.checked && selectedModelIds().length >= 12){
      inp.checked = false;
      keyMsg.textContent = '单次批量测试最多选择 12 个模型，避免浪费 token 与触发限流。';
      return;
    }
    discSelected[inp.dataset.dm] = inp.checked;
    if(inp.parentElement) inp.parentElement.classList.toggle('on', inp.checked);
    syncBatchBtnLabel();
  });
  document.getElementById('v-pick-rec').addEventListener('click', function(){
    discSelected = {};
    discRec.slice(0, 6).forEach(function(id){ discSelected[id] = true; });
    renderDiscGrid();
  });
  document.getElementById('v-pick-vis').addEventListener('click', function(){
    discSelected = {};
    filteredDiscModels().filter(function(m){ return m.testable; }).slice(0, 12).forEach(function(m){ discSelected[m.id] = true; });
    renderDiscGrid();
  });
  document.getElementById('v-pick-none').addEventListener('click', function(){
    discSelected = {};
    renderDiscGrid();
  });

  function runDiscover(autoBatch){
    var base_url = urlIn.value.trim(), api_key = keyIn.value.trim();
    if(!base_url || !api_key){
      keyMsg.textContent = '请先填写中转站 Base URL（可在第 01 步搜站名自动填入）和 API Key。';
      return;
    }
    discBtn.disabled = true; discBtn.textContent = '拉取模型中…';
    keyMsg.textContent = '正在用你的 Key 请求该站 /v1/models 可用模型列表…';
    fetch('/api/verify', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({action: 'discover', base_url: base_url, api_key: api_key, protocol: proIn.value})
    }).then(function(r){ return r.json().then(function(d){ return {ok: r.ok, status: r.status, data: d}; }); })
      .then(function(res){
        discBtn.disabled = false; discBtn.textContent = '重新拉取可用模型';
        if(!res.ok || !res.data || !res.data.ok){
          keyMsg.textContent = (res.data && res.data.error) || ('拉取模型失败（HTTP ' + res.status + '）');
          return;
        }
        var d = res.data;
        discModels = d.models || [];
        discRec = d.recommended || [];
        discSelected = {};
        discRec.slice(0, 6).forEach(function(id){ discSelected[id] = true; });
        activeFam = 'all';
        discWrap.hidden = false;
        discSummary.textContent = '该 Key 共发现 ' + d.total + ' 个模型（' + d.ms + 'ms · ' + (d.endpoint_used || '/v1/models') + '）'
          + (discRec.length ? '，已自动勾选 ' + Math.min(6, discRec.length) + ' 个主力模型' : '');
        renderDiscFams(d.family_counts || {}, discModels.length);
        renderDiscGrid();
        if(discRec.length) { modIn.value = discRec[0]; syncUi(); }
        keyMsg.textContent = '已拉取 ' + d.total + ' 个可用模型！可直接点「一键批量测试选中模型」测速与防掉包检测。';
        if(autoBatch && discRec.length) runBatchProbe();
      }, function(err){
        discBtn.disabled = false; discBtn.textContent = '拉取 Key 可用模型';
        keyMsg.textContent = '拉取模型请求失败（本地静态预览不含边缘函数，请在 agentied.work 线上使用）：' + err;
      });
  }
  discBtn.addEventListener('click', function(){ runDiscover(false); });

  function cssEsc(s){ return window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/["\\]/g, '\\$&'); }
  function renderBatchRow(id, state, res){
    var tr = document.querySelector('#v-batch-body tr[data-bm="'+cssEsc(id)+'"]');
    if(!tr) return;
    if(state === 'running'){
      tr.innerHTML = '<td><code>'+esc(id)+'</code></td><td><span class="badge">测试中…</span></td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>';
      return;
    }
    if(!res){
      tr.innerHTML = '<td><code>'+esc(id)+'</code></td><td><span class="badge">已取消</span></td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td>';
      return;
    }
    var badge = res.ok
      ? (res.status === 'pass' ? '<span class="badge ok">可用</span>' : '<span class="badge warn">存疑</span>')
      : '<span class="badge danger">失败</span>';
    var lat = (res.ttfb_ms != null ? (res.ttfb_ms + ' / ') : '') + (res.total_ms != null ? (res.total_ms + ' ms') : '—');
    var tps = res.tok_per_sec != null ? (res.tok_per_sec + ' tok/s') : '—';
    var echo = res.returned_model
      ? (res.echo_ok ? '<span class="badge ok">一致</span> <small>'+esc(res.returned_model)+'</small>' : '<span class="badge warn">不符</span> <small>'+esc(res.returned_model)+'</small>')
      : '<span class="muted">—</span>';
    tr.innerHTML =
      '<td><code>'+esc(id)+'</code></td>'
      + '<td>'+badge+' '+esc(res.diagnosis || res.error || '')+'</td>'
      + '<td><small>'+esc(LABELS[res.protocol] || res.protocol || '—')+'</small></td>'
      + '<td class="n">'+esc(lat)+'</td>'
      + '<td class="n">'+esc(tps)+'</td>'
      + '<td>'+echo+'</td>'
      + '<td><button type="button" class="btn sm" data-deep-model="'+esc(id)+'">深度验真 →</button></td>';
  }

  function runBatchProbe(){
    if(batchRunning) return;
    var base_url = urlIn.value.trim(), api_key = keyIn.value.trim();
    if(!base_url || !api_key){
      keyMsg.textContent = '请先填写中转站 Base URL 和测试用 API Key。';
      return;
    }
    var targets = selectedModelIds();
    if(!targets.length){
      targets = QUICK_MODELS.slice(0, 5);
      keyMsg.textContent = '尚未拉取模型列表，先对 5 个常见主力模型发起连通与防掉包快检…';
    }
    targets = targets.slice(0, 12);
    batchRunning = true; batchAbort = false;
    batchBtn.disabled = true; batchStop.hidden = false; batchCopy.hidden = true;
    batchWrap.hidden = false; batchBar.style.width = '0%';
    batchBody.innerHTML = targets.map(function(id){
      return '<tr data-bm="'+esc(id)+'"><td><code>'+esc(id)+'</code></td><td><span class="muted">排队中…</span></td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>';
    }).join('');
    var done = 0, idx = 0, outs = [];
    batchSummary.textContent = '正在并行实测 ' + targets.length + ' 个模型（每次并发 3 个，每模型仅 1 次极低耗探针）…';

    function next(){
      if(batchAbort || idx >= targets.length) return Promise.resolve();
      var id = targets[idx++];
      renderBatchRow(id, 'running', null);
      return fetch('/api/verify', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({action: 'quick_probe', base_url: base_url, api_key: api_key, model: id, protocol: proIn.value, share_telemetry: wantShare(), radar_ticket: radarTicket || undefined})
      }).then(function(r){ return r.json().then(function(d){ return {ok: r.ok, status: r.status, data: d}; }); })
        .then(function(res){
          done++; batchBar.style.width = Math.round(done / targets.length * 100) + '%';
          var rec = res.ok && res.data && !res.data.error ? res.data : {model: id, ok: false, status: 'fail', diagnosis: (res.data && res.data.error) || ('HTTP ' + res.status)};
          if(res.ok && res.data && res.data.welfare_webhook) showWelfareWebhook(res.data.welfare_webhook);
          if(rec && rec.telemetry && rec.telemetry.receipt) saveCrowdLocal(rec.telemetry.receipt);
          outs.push(rec);
          renderBatchRow(id, 'done', rec);
          return next();
        }, function(err){
          done++; batchBar.style.width = Math.round(done / targets.length * 100) + '%';
          var rec = {model: id, ok: false, status: 'fail', diagnosis: '请求异常：' + err};
          outs.push(rec);
          renderBatchRow(id, 'done', rec);
          return next();
        });
    }

    var workers = [];
    for(var w = 0; w < Math.min(3, targets.length); w++) workers.push(next());
    Promise.all(workers).then(function(){
      batchRunning = false; batchBtn.disabled = false; batchStop.hidden = true;
      var okList = outs.filter(function(x){ return x.ok; });
      var echoOk = okList.filter(function(x){ return x.echo_ok === true; }).length;
      var lats = okList.map(function(x){ return x.total_ms; }).filter(function(v){ return typeof v === 'number'; });
      var avgMs = lats.length ? Math.round(lats.reduce(function(a,b){ return a+b; }, 0) / lats.length) : null;
      lastBatch = {base_url: base_url, checked_at: new Date().toISOString(), total: outs.length, ok: okList.length, echo_ok: echoOk, avg_ms: avgMs, results: outs};
      var clsBadge = okList.length === outs.length && outs.length > 0 ? 'ok' : (okList.length > 0 ? 'warn' : 'danger');
      batchSummary.innerHTML = '<span class="badge '+clsBadge+'">可用 ' + okList.length + ' / ' + outs.length + '</span> '
        + (avgMs != null ? ('平均耗时 <b>' + avgMs + ' ms</b> · ') : '')
        + (okList.length ? ('防掉包回显一致 <b>' + echoOk + '/' + okList.length + '</b> · ') : '')
        + '<span class="muted">点右侧任意模型的「深度验真 →」可测 Thinking 签名防篡改与智商防降级</span>';
      batchCopy.hidden = false;
      keyMsg.textContent = (batchAbort ? '已手动停止批量测试：' : '批量测试完成：') + okList.length + '/' + outs.length + ' 个模型可用。';
    });
  }
  batchBtn.addEventListener('click', runBatchProbe);
  billingBtn.addEventListener('click', function(){
    var base_url = urlIn.value.trim(), api_key = keyIn.value.trim();
    var pick = selectedModelIds();
    var model = (pick.length ? pick[0] : (modIn.value.trim() || QUICK_MODELS[0]));
    if(!base_url || !api_key){ keyMsg.textContent = '请先填写中转站 Base URL 和测试用 API Key。'; return; }
    billingBtn.disabled = true; billingBtn.textContent = '实扣核价中…';
    keyMsg.textContent = '正在对比 ' + model + ' 请求前后的令牌账面余额差分与公开标价…';
    fetch('/api/verify', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({action: 'billing_probe', base_url: base_url, api_key: api_key, model: model, protocol: proIn.value, share_telemetry: wantShare()})
    }).then(function(r){ return r.json().then(function(d){ return {ok: r.ok, status: r.status, data: d}; }); })
      .then(function(res){
        billingBtn.disabled = false; billingBtn.textContent = '实扣核价（查标价偏差）';
        if(!res.ok || !res.data){ keyMsg.textContent = '实扣核价未完成（HTTP ' + res.status + '）'; return; }
        var d = res.data;
        if(d.telemetry && d.telemetry.receipt) saveCrowdLocal(d.telemetry.receipt);
        billingWrap.hidden = false;
        var clsB = d.level === 'ok' ? 'ok' : (d.level === 'danger' ? 'danger' : 'warn');
        var chgTxt = d.charged_usd != null ? ('$' + Number(d.charged_usd).toFixed(6) + (d.charged_cny != null ? (' / ¥' + Number(d.charged_cny).toFixed(6)) : '')) : '接口未开放';
        var expTxt = d.expected_usd != null ? ('$' + Number(d.expected_usd).toFixed(6) + (d.expected_cny != null ? (' / ¥' + Number(d.expected_cny).toFixed(6)) : '')) : '未公开标价';
        var driftTxt = d.drift_pct != null ? ((d.drift_pct >= 0 ? '+' : '') + d.drift_pct + '%') : '—';
        var remTxt = d.remaining_usd != null ? ('$' + d.remaining_usd) : '—';
        billingWrap.innerHTML =
          '<div class="bp-card '+clsB+'">'
          + '<div><span class="badge '+clsB+'">实扣核价 · '+esc(d.model)+'</span> <b>'+esc(d.verdict||'')+'</b></div>'
          + '<div class="bp-kpis">'
          + '<div><small>本笔实际扣费（余额差分）</small><b>'+esc(chgTxt)+'</b></div>'
          + '<div><small>公开默认标价估算</small><b>'+esc(expTxt)+'</b></div>'
          + '<div><small>实扣 vs 标价偏差</small><b>'+esc(driftTxt)+'</b></div>'
          + '<div><small>本次 Token（入 / 出） · 剩余额度</small><b>'+esc((d.input_tokens??'—')+' / '+(d.output_tokens??'—'))+' · '+esc(remTxt)+'</b></div>'
          + '</div>'
          + (d.disclaimer ? '<small class="muted">'+esc(d.disclaimer)+'</small>' : '')
          + '</div>';
        keyMsg.textContent = '实扣核价完成：' + (d.verdict || '');
      }, function(err){
        billingBtn.disabled = false; billingBtn.textContent = '实扣核价（查标价偏差）';
        keyMsg.textContent = '实扣核价请求失败：' + err;
      });
  });
  batchStop.addEventListener('click', function(){ batchAbort = true; batchStop.disabled = true; });
  batchBody.addEventListener('click', function(e){
    var btn = e.target && e.target.closest ? e.target.closest('button[data-deep-model]') : null;
    if(!btn) return;
    modIn.value = btn.dataset.deepModel;
    syncUi();
    var sec = document.getElementById('deep-section');
    if(sec && sec.scrollIntoView) sec.scrollIntoView({behavior: 'smooth', block: 'start'});
    runBtn.focus();
  });
  batchCopy.addEventListener('click', function(){
    if(!lastBatch) return;
    var lines = [
      '### 中转站 API Key 批量模型实测报告（API 比价雷达）',
      '- 站点：`'+lastBatch.base_url+'` ｜ 可用：**'+lastBatch.ok+'/'+lastBatch.total+'**'
        + (lastBatch.avg_ms != null ? (' ｜ 平均耗时：'+lastBatch.avg_ms+'ms') : '')
        + (lastBatch.ok ? (' ｜ 模型回显一致：'+lastBatch.echo_ok+'/'+lastBatch.ok) : ''),
    ];
    lastBatch.results.forEach(function(r){
      lines.push('- ['+(r.ok ? (r.status==='pass'?'OK':'WARN') : 'FAIL')+'] `'+r.model+'`：'+(r.diagnosis||'')+(r.total_ms!=null?'（'+r.total_ms+'ms'+(r.tok_per_sec!=null?' · '+r.tok_per_sec+' tok/s':'')+'）':'')+(r.returned_model?' · 回显 `'+r.returned_model+'`':''));
    });
    lines.push('- 实测时间：' + lastBatch.checked_at + ' ｜ 工具地址：https://agentied.work/verify/');
    copy(lines.join('\n'), this, '复制批量实测报告（Markdown）', '已复制 Markdown');
  });

  // ---------- Stage 3: Single-model deep L1/L2/L3 verifier (100% compatible)
  function detect(m){
    m = String(m||'').toLowerCase().split('/').pop();
    if(m.indexOf('claude')>=0 || m.indexOf('fable')>=0) return 'anthropic';
    if(m.indexOf('gemini')>=0) return 'gemini';
    if(/^(?:gpt-6|gpt-5|o3|o4|codex)/.test(m)) return 'openai-response';
    return 'openai';
  }
  function selectedChecks(){ return all('input[name=vchk]:checked').map(function(x){ return x.value; }); }
  function activeTier(){
    var cs = selectedChecks().join(','), hit = null;
    all('button[data-vtier]').forEach(function(b){ if(b.dataset.checks === cs) hit = b.dataset.vtier; });
    return hit;
  }
  function seedValue(){
    var s = seedIn.value.trim();
    if(!s) return null;
    if(!/^\d{1,10}$/.test(s) || Number(s) > 4294967295) return NaN;
    return Number(s);
  }
  function ctxValue(){
    var v = Math.floor(Number(ctxIn.value));
    if(!isFinite(v)) v = 12000;
    return Math.min(28000, Math.max(4000, v));
  }
  function syncUi(){
    var m = modIn.value.trim();
    all('button[data-vmodel]').forEach(function(b){ b.setAttribute('aria-pressed', b.dataset.vmodel === m ? 'true' : 'false'); });
    var tier = activeTier();
    all('button[data-vtier]').forEach(function(b){ b.setAttribute('aria-pressed', b.dataset.vtier === tier ? 'true' : 'false'); });
    var hop = selectedChecks().indexOf('context_hop') >= 0;
    ctxWrap.hidden = !hop;
    hint.textContent = proIn.value === 'auto' && m ? ('将使用 ' + LABELS[detect(m)] + ' 协议') : '';
    var u = (urlIn.value || 'https://api.example.com').trim();
    if(deepTarget){
      deepTarget.innerHTML = '当前目标：<code>'+esc(u)+'</code> · 模型 <code>'+esc(m||'claude-sonnet-5-5')+'</code>'
        + (keyIn.value.trim() ? (' · Key <code>'+esc(maskKey(keyIn.value))+'</code>') : ' · <span class="warn">请先在上方第 02 步填写或上传 API Key</span>');
    }
    var sel = tier ? ('--tier ' + tier) : ('--checks ' + (selectedChecks().join(',') || 'fingerprint'));
    var seed = seedValue();
    var lines = ['python tools/verify_model.py', '  --base-url "'+u+'"', '  --api-key "$YOUR_API_KEY"',
                 '  --model "'+(m||'claude-sonnet-5-5')+'"', '  --protocol '+(proIn.value||'auto'), '  '+sel];
    if(typeof seed === 'number' && !isNaN(seed)) lines.push('  --seed ' + seed);
    if(hop) lines.push('  --context-tokens ' + ctxValue());
    document.getElementById('v-cli').textContent = lines.join(' \\\n')
      + '\n\n# 可选差分对照（同一种子对比官方端点）：\n#   --reference-url https://api.anthropic.com --reference-key "$OFFICIAL_KEY"';
  }
  [urlIn, modIn, proIn, keyIn, seedIn, ctxIn].forEach(function(el){ el.addEventListener('input', syncUi); el.addEventListener('change', syncUi); });
  all('input[name=vchk]').forEach(function(el){ el.addEventListener('change', syncUi); });
  all('button[data-vmodel]').forEach(function(b){
    b.addEventListener('click', function(){ modIn.value = b.dataset.vmodel; syncUi(); modIn.focus(); });
  });
  all('button[data-vtier]').forEach(function(b){
    b.addEventListener('click', function(){
      var want = b.dataset.checks.split(',');
      all('input[name=vchk]').forEach(function(el){ el.checked = want.indexOf(el.value) >= 0; });
      syncUi();
    });
  });
  syncUi();

  all('button[data-vtab]').forEach(function(btn){
    btn.addEventListener('click', function(){
      var t = btn.dataset.vtab;
      all('button[data-vtab]').forEach(function(b){
        b.classList.toggle('on', b===btn); b.setAttribute('aria-selected', b===btn ? 'true' : 'false');
      });
      document.getElementById('v-pane-online').hidden = (t !== 'online');
      document.getElementById('v-pane-local').hidden = (t !== 'local');
    });
  });

  document.getElementById('v-copy-cli').addEventListener('click', function(){
    copy(document.getElementById('v-cli').textContent, this, '复制命令', '已复制');
  });

  function points(s){ return s==='pass' ? 100 : (s==='warn' ? 55 : 0); }
  function groupScore(xs){
    if(!xs.length) return null;
    return Math.round(xs.reduce(function(a, x){ return a + points(x.status); }, 0) / xs.length);
  }
  function summarize(results){
    var n = results.length || 1, pass = 0, fail = 0;
    results.forEach(function(x){ if(x.status==='pass') pass++; else if(x.status==='fail') fail++; });
    var score = Math.round(results.reduce(function(a, x){ return a + points(x.status); }, 0) / n);
    var auth = groupScore(results.filter(function(x){ return !isIq(x.id); }));
    var iq = groupScore(results.filter(function(x){ return isIq(x.id); }));
    var tamper = results.some(function(x){ return x.evidence && x.evidence.tamper_result === 'accepted'; });
    var veto = [];
    if(tamper) veto.push('tampered_signature_accepted');
    if(auth !== null && auth < 55) veto.push('auth_score_below_55');
    if(iq !== null && iq < 55) veto.push('iq_score_below_55');
    var level = 'pass', verdict = iq !== null ? '真伪与智商抽检均符合原生旗舰模型特征' : '高度符合原生协议与真机特征';
    if(tamper){ level = 'fail'; verdict = '篡改签名仍被接受：签名未被校验，疑似伪造 thinking 或套壳链路（非补偿否决，直接判定异常）'; }
    else if(auth !== null && auth < 55){ level = 'fail'; verdict = '真伪特征分低于 55：疑似转译、套壳或伪造协议（非补偿否决，直接判定异常）'; }
    else if(iq !== null && iq < 55){ level = 'fail'; verdict = '智商保真分低于 55：疑似静默降级到弱模型、剥离推理档或截断上下文（非补偿否决，直接判定异常）'; }
    else if(fail > 0 || score < 55){ level = 'fail'; verdict = '存在明显异常（疑似转译、接口不兼容、降级或套壳，建议核对下方原始证据）'; }
    else if(pass < results.length){ level = 'warn'; verdict = '基础调用正常，但部分高级特征缺失（如缓存未命中或缺少原生遥测字段，建议小额实测）'; }
    return {score: score, auth_score: auth, iq_score: iq, level: level, verdict: verdict, veto: veto,
            tamper_accepted: tamper, passed: pass, total: results.length};
  }
  function cls(s){ return s==='pass' ? 'ok' : (s==='warn' ? 'warn' : 'danger'); }
  function scoreTone(v){ return v == null ? '' : (v >= 85 ? 'ok' : (v >= 55 ? 'warn' : 'danger')); }
  function pill(label, value, tone){
    return '<span class="pill'+(tone?' '+tone:'')+'"><em>'+esc(label)+'</em>'+esc(value)+'</span>';
  }
  function pills(x, model){
    var e = x.evidence || {}, t = x.telemetry || {}, out = [];
    if(x.id === 'fingerprint' && 'returned_model' in e){
      out.push(pill('请求', model));
      out.push(pill('返回', e.returned_model || '空', e.echo_ok ? 'ok' : 'danger'));
      out.push(pill('ID', e.id_ok ? '原生格式' : String(e.response_id||'空').slice(0,14), e.id_ok ? 'ok' : 'warn'));
      out.push(pill('动态算术', e.math_ok ? e.expected + ' ✓' : '期望 ' + e.expected, e.math_ok ? 'ok' : 'danger'));
    }
    if(x.id === 'thinking'){
      if('signature_len' in e) out.push(pill('签名', e.signature_len + ' 字符', e.signature_len >= 40 ? 'ok' : 'danger'));
      if('turn2_status' in e) out.push(pill('Turn-2', 'HTTP ' + e.turn2_status + (e.turn2_ok ? ' ✓' : ''), e.turn2_ok ? 'ok' : 'warn'));
      if('tamper_result' in e){
        var tm = {rejected:['被拒 ✓','ok'], accepted:['被接受 ✗','danger'], rejected_other:['HTTP '+e.tamper_status,'warn'], inconclusive:['未完成','warn']}[e.tamper_result] || ['—',''];
        out.push(pill('篡改签名', tm[0], tm[1]));
      }
      if('usage_ok' in e) out.push(pill('usage', e.usage_ok ? '自洽' : '异常', e.usage_ok ? 'ok' : 'warn'));
      if(e.cache_read_t2 != null) out.push(pill('缓存读', e.cache_read_t2));
      if('reasoning_tokens' in e) out.push(pill('reasoning_tokens', e.reasoning_tokens == null ? '无' : e.reasoning_tokens, e.strong ? 'ok' : 'warn'));
      if(e.thought_signature_len) out.push(pill('thoughtSignature', e.thought_signature_len + ' 字符', 'ok'));
    }
    if(x.id === 'tool' && 'function_name' in e){
      out.push(pill('函数', e.function_name || '无', e.function_name && e.function_name === e.expected_name ? 'ok' : 'danger'));
      if(e.arguments != null) out.push(pill('参数', JSON.stringify(e.arguments).slice(0, 40), x.status === 'pass' ? 'ok' : 'warn'));
    }
    if(x.id === 'cache' && 'cache_read_t2' in e){
      out.push(pill('缓存读', e.cache_read_t2 + ' tokens', e.cache_read_t2 > 0 ? 'ok' : 'warn'));
      out.push(pill('首轮写入', e.cache_creation_t1));
      if('answer_ok' in e) out.push(pill('条款召回', e.answer_ok ? '正确' : '错误', e.answer_ok ? 'ok' : 'warn'));
    }
    if(x.id === 'iq_trace' && 'correct' in e){
      out.push(pill('终态字段', e.correct + '/4', cls(x.status)));
      out.push(pill('期望 checksum', e.expected && e.expected.checksum));
    }
    if(x.id === 'iq_logic' && 'correct' in e){
      out.push(pill('属性正确', e.correct + '/' + e.total, cls(x.status)));
      out.push(pill('约束条数', e.clues));
      if(e.wrong && e.wrong.length) out.push(pill('错误', e.wrong.slice(0, 3).join(' '), 'warn'));
    }
    if(x.id === 'iq_constraints' && 'passed' in e){
      out.push(pill('约束满足', e.passed + '/4', cls(x.status)));
      if(e.broken && e.broken.length) out.push(pill('未满足', e.broken.join(' '), 'danger'));
    }
    if(x.id === 'context_hop' && 'found' in e){
      out.push(pill('3 跳追踪', e.found && !e.decoy_hit ? '正确' : (e.decoy_hit ? '命中诱饵' : '未找到'), e.found && !e.decoy_hit ? 'ok' : 'danger'));
      out.push(pill('prompt_tokens', (e.prompt_tokens == null ? '未返回' : e.prompt_tokens) + ' / 估算 ' + e.est_tokens, e.token_flag ? 'warn' : ''));
      if(e.depth_pct) out.push(pill('埋点深度', e.depth_pct.join('% / ') + '%'));
    }
    if(e.http_status && x.status === 'fail' && e.error) out.push(pill('HTTP', e.http_status, 'danger'));
    if(t.total_ms != null) out.push(pill('耗时', t.total_ms + ' ms'));
    if(t.ttfb_ms != null) out.push(pill('TTFB', t.ttfb_ms + ' ms'));
    if(t.tok_per_sec != null) out.push(pill('吞吐', t.tok_per_sec + ' tok/s'));
    return out.join('');
  }
  function card(x, model){
    var ex = (EXPLAIN[x.id] || {})[x.status] || '';
    return '<article class="v-card s-'+esc(x.status)+'"><header><b>'+esc(x.title)+'</b> <span class="badge '+cls(x.status)+'">'+STATUS_TXT[x.status]+'</span></header>'
      + '<div class="pills">'+pills(x, model)+'</div>'
      + '<p>'+esc(x.summary)+'</p>'
      + (ex ? '<p class="v-explain">'+esc(ex)+'</p>' : '') + '</article>';
  }
  function gauge(label, sub, v){
    var pct = v == null ? 0 : v, tone = scoreTone(v);
    return '<div class="v-gauge '+tone+'" role="meter" aria-label="'+esc(label)+'" aria-valuemin="0" aria-valuemax="100" aria-valuenow="'+pct+'" style="--v:'+pct+'">'
      + '<div class="v-ring"><b>'+(v == null ? '—' : v)+'</b><small>'+(v == null ? '未检测' : '/ 100')+'</small></div>'
      + '<div><h3>'+esc(label)+'</h3><p>'+esc(sub)+'</p></div></div>';
  }

  var stepsBox = document.getElementById('v-progress'), bar = document.getElementById('v-prog-bar');
  function setStep(id, state, note){
    var li = document.querySelector('#v-steps li[data-step="'+id+'"]');
    if(!li) return;
    li.className = 'is-' + state;
    li.querySelector('small').textContent = note;
  }

  var lastReport = null;
  function render(d){
    lastReport = d;
    var box = document.getElementById('v-result');
    box.hidden = false;
    document.getElementById('v-gauges').innerHTML =
      gauge('真伪特征分', '协议、签名、防篡改、工具、缓存', d.auth_score)
      + gauge('智商保真分', '状态机追踪、逻辑推理、复合指令、长文多跳', d.iq_score);
    var veto = d.veto && d.veto.length ? ' <span class="badge danger">非补偿否决：'+esc(d.veto.join(' · '))+'</span>' : '';
    document.getElementById('v-verdict').innerHTML =
      '<span class="badge '+cls(d.level)+'">综合 '+d.score+' / 100（通过 '+d.passed+'/'+d.total+'）</span>' + veto + ' <b>'+esc(d.verdict)+'</b>'
      + ' <small class="muted">档位 '+esc(d.tier)+' · 种子 '+esc(d.seed)+'</small>'
      + (d.fail_fast ? ' <small class="muted">'+esc(d.fail_fast)+'</small>' : '')
      + (d.protocol_fallback ? ' <small class="muted">'+esc(d.protocol_fallback.reason)+'</small>' : '');
    var rs = d.results || [];
    var auth = rs.filter(function(x){ return !isIq(x.id); }), iq = rs.filter(function(x){ return isIq(x.id); });
    function grp(title, xs){ return xs.length ? '<h3 class="v-gh">'+title+'</h3><div class="v-cards">'+xs.map(function(x){ return card(x, d.model); }).join('')+'</div>' : ''; }
    document.getElementById('v-cards').innerHTML = grp('真伪特征证据', auth) + grp('智商保真证据', iq);
    document.getElementById('v-raw').textContent = JSON.stringify(d, null, 2);
    try {
      var dom = new URL(d.base_url).hostname;
      document.getElementById('v-review-link').href =
        'https://github.com/Guoz7/relay_price/issues/new?template=station-review.yml&title='
        + encodeURIComponent('[实测评价] ' + dom + ' (' + d.model + ' · 真伪 ' + (d.auth_score == null ? '—' : d.auth_score)
          + ' · 智商 ' + (d.iq_score == null ? '—' : d.iq_score) + ')');
    } catch(e){}
  }
  function failFast(x){
    var e = x && x.evidence;
    return Boolean(x) && x.status === 'fail' && Boolean(e) && ('error' in e) && FAIL_FAST_HTTP.indexOf(e.http_status) >= 0;
  }
  function randomSeed(){
    var a = new Uint32Array(1);
    if(window.crypto && crypto.getRandomValues) crypto.getRandomValues(a); else a[0] = Math.floor(Math.random() * 4294967296);
    return a[0];
  }

  runBtn.addEventListener('click', function(){
    var base_url = urlIn.value.trim(), api_key = keyIn.value.trim(), model = modIn.value.trim();
    var checks = selectedChecks();
    if(!base_url || !api_key || !model){ stEl.textContent = '请先在上方第 02 步填写 Base URL、测试 API Key，并选择目标模型名。'; return; }
    if(!checks.length){ stEl.textContent = '请至少勾选一项检测。'; return; }
    var seed = seedValue();
    if(typeof seed === 'number' && isNaN(seed)){ stEl.textContent = '随机种子必须是 0–4294967295 之间的整数，或留空。'; seedIn.focus(); return; }
    if(seed === null) seed = randomSeed();
    var tier = activeTier() || 'custom', ctx = ctxValue();
    var protocol = proIn.value, requested = protocol, results = [], meta = null, done = 0;
    runBtn.disabled = true; runBtn.setAttribute('aria-busy', 'true'); runBtn.textContent = '检测中…';
    stepsBox.hidden = false; bar.style.width = '0%';
    all('#v-steps li').forEach(function(li){
      var on = checks.indexOf(li.dataset.step) >= 0;
      li.className = on ? 'is-pending' : 'is-skip';
      li.querySelector('small').textContent = on ? '排队中' : '未勾选';
    });
    function finish(msg){
      runBtn.disabled = false; runBtn.removeAttribute('aria-busy'); runBtn.textContent = '重新鉴别';
      stEl.textContent = msg;
    }
    function one(id){
      setStep(id, 'running', '执行中…');
      return fetch('/api/verify', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({base_url: base_url, api_key: api_key, model: model, protocol: protocol, checks: [id], seed: seed, context_tokens: ctx, share_telemetry: wantShare(), radar_ticket: radarTicket || undefined})
      }).then(function(r){ return r.json().then(function(d){ return {ok: r.ok, status: r.status, data: d}; }); })
        .then(function(res){
          done++; bar.style.width = Math.round(done / checks.length * 100) + '%';
          if(!res.ok || res.data.error){ setStep(id, 'fail', '未完成'); return {id: id, error: res.data.error || ('HTTP ' + res.status)}; }
          var d = res.data, x = (d.results || [])[0];
          if(res.ok && d && d.welfare_webhook) showWelfareWebhook(d.welfare_webhook);
          if(!meta){ meta = d; if(protocol === 'auto') protocol = d.protocol; }
          if(x) setStep(id, x.status, STATUS_TXT[x.status] + ' · ' + x.ms + 'ms');
          return {id: id, result: x || null};
        }, function(err){
          done++; setStep(id, 'fail', '请求异常');
          return {id: id, error: '请求异常（本地静态预览不含边缘函数，请在 agentied.work 线上使用在线模式，或切到“本机开源脚本验真”）：' + err};
        });
    }
    function report(skipped, ff){
      var s = summarize(results);
      if(wantShare()){
        var ttfbV = null, msV = null, tpsV = null, cacheV = null, toolV = null;
        results.forEach(function(x){
          var t = (x && x.telemetry) || {};
          if(ttfbV == null && typeof t.ttfb_ms === 'number' && t.ttfb_ms > 0) ttfbV = t.ttfb_ms;
          if(msV == null && typeof (t.total_ms || x.ms) === 'number') msV = t.total_ms || x.ms;
          if(typeof t.tok_per_sec === 'number' && t.tok_per_sec > 0) tpsV = tpsV == null ? t.tok_per_sec : Math.max(tpsV, t.tok_per_sec);
          if(x.id === 'cache') cacheV = x.status === 'pass';
          if(x.id === 'tool') toolV = x.status === 'pass';
        });
        saveCrowdLocal({
          d: extractHost(meta.base_url || base_url), m: model, p: protocol, a: 'verify', s: seed,
          ok: s.level !== 'fail', st: s.level, ttfb: ttfbV, ms: msV, tps: tpsV,
          auth: s.auth_score, iq: s.iq_score, cache: cacheV, tool: toolV, diag: s.verdict, ts: meta.checked_at
        });
      }
      render({checked_at: meta.checked_at, base_url: meta.base_url, model: model, requested_protocol: requested,
              protocol: protocol, protocol_fallback: meta.protocol_fallback, tier: tier, checks: checks, seed: seed,
              context_tokens: ctx, skipped: skipped, fail_fast: ff, score: s.score, auth_score: s.auth_score,
              iq_score: s.iq_score, level: s.level, verdict: s.verdict, veto: s.veto, tamper_accepted: s.tamper_accepted,
              passed: s.passed, total: s.total, results: results, disclaimer: meta.disclaimer});
      finish('检测完成于 ' + meta.checked_at + ' · 协议：' + (LABELS[protocol] || protocol) + ' · 种子 ' + seed);
    }
    function batches(rest){
      if(!rest.length){ report([], null); return; }
      var batch = rest.slice(0, 3);
      stEl.textContent = '并行执行 ' + batch.length + ' 项（已完成 ' + done + ' / ' + checks.length + '，请勿关闭页面）…';
      Promise.all(batch.map(one)).then(function(outs){
        var err = null;
        outs.forEach(function(o){ if(o.result) results.push(o.result); if(o.error && !err) err = o.error; });
        if(err){ finish('检测未完成：' + err); return; }
        batches(rest.slice(3));
      });
    }
    var head = checks[0], rest = checks.slice(1);
    stEl.textContent = '正在执行第 1 / ' + checks.length + ' 项（' + (head === 'fingerprint' ? '协议指纹，失败即停止' : head) + '）…';
    one(head).then(function(o){
      if(o.error){ finish('检测未完成：' + o.error); return; }
      if(o.result) results.push(o.result);
      if(head === 'fingerprint' && rest.length && failFast(o.result)){
        rest.forEach(function(id){ setStep(id, 'skip', '已跳过'); });
        bar.style.width = '100%';
        report(rest, '指纹探测 HTTP ' + (o.result.evidence.http_status || '超时') + '：Key / URL / 模型不可用，已跳过其余 ' + rest.length + ' 项以免浪费 token');
        return;
      }
      batches(rest);
    });
  });

  document.getElementById('v-copy-md').addEventListener('click', function(){
    if(!lastReport) return;
    var d = lastReport;
    var na = function(v){ return v == null ? '未检测' : v + '/100'; };
    var lines = [
      '### LLM 模型真伪与智商实测报告（API 比价雷达）',
      '- 站点：`'+d.base_url+'` ｜ 模型：`'+d.model+'` ｜ 协议：`'+d.protocol+'`' + (d.protocol_fallback ? '（'+d.protocol_fallback.reason+'）' : ''),
      '- 档位：`'+d.tier+'` ｜ 随机种子：`'+d.seed+'`（同种子可复现同一套挑战）',
      '- 真伪特征分：**'+na(d.auth_score)+'** ｜ 智商保真分：**'+na(d.iq_score)+'** ｜ 综合：'+d.score+'/100（'+d.passed+'/'+d.total+' 通过）',
      '- 结论：' + d.verdict + (d.veto && d.veto.length ? '（否决：' + d.veto.join('、') + '）' : '')
    ];
    if(d.fail_fast) lines.push('- ' + d.fail_fast);
    (d.results||[]).forEach(function(x){
      var t = x.telemetry || {};
      lines.push('- ['+x.status.toUpperCase()+'] '+(isIq(x.id) ? '智商' : '真伪')+' · **'+x.title+'**（'+x.ms+'ms'+(t.tok_per_sec!=null?' · '+t.tok_per_sec+' tok/s':'')+'）：'+x.summary);
    });
    lines.push('- 检测时间：' + d.checked_at + ' ｜ 工具地址：https://agentied.work/verify/');
    copy(lines.join('\n'), this, '复制 Markdown 验真报告（可贴社区 / 纠错）', '已复制 Markdown');
  });

  // Workbench 3-tab deep-link routing (#kv-section / #deep-section / ?contribute=1 / ?base_url=&model=)
  function wbPick(tabId){
    var btn = document.getElementById(tabId);
    if(btn) btn.click();
  }
  var gotoKvBtn = document.getElementById('v-goto-kv');
  if(gotoKvBtn) gotoKvBtn.addEventListener('click', function(){ wbPick('wb-tab-kv'); if(keyIn) keyIn.focus(); });
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-wb-jump], [data-deep-model], a[href="#kv-section"], a[href="#deep-section"]') : null;
    if(!el) return;
    if(el.hasAttribute('data-deep-model') || el.getAttribute('href') === '#deep-section' || el.getAttribute('data-wb-jump') === 'deep'){
      wbPick('wb-tab-deep');
    } else if(el.getAttribute('href') === '#kv-section' || el.getAttribute('data-wb-jump') === 'kv'){
      wbPick('wb-tab-kv');
    }
  });
  var radarTicket = (params.get('ticket') || '').trim();
  if(!/^[A-Za-z0-9._-]{8,256}$/.test(radarTicket)) radarTicket = '';
  var rcptBanner = document.getElementById('v-receipt-banner');
  var radarUnlocked = false;
  function showWelfareWebhook(wh){
    if(!rcptBanner || !wh) return;
    if(wh.delivered === true){
      radarUnlocked = true;
      rcptBanner.hidden = false;
      rcptBanner.innerHTML = '<div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px">'
        + '<div><b>✓ 已异步解锁公益黑卡 L2 + 海外体验金</b></div>'
        + '<div><a class="btn sm primary" href="https://free.agentied.top/">返回黑卡控制台 ↗</a></div>'
        + '</div>';
      return;
    }
    if(radarUnlocked) return;
    var st = wh.http_status != null ? wh.http_status : 0;
    rcptBanner.hidden = false;
    rcptBanner.innerHTML = '<span class="warn">验真通过，自动回传暂超时（HTTP ' + esc(st) + '），请重试一次探针</span>';
  }
  if(radarTicket){
    if(!urlIn.value.trim()){ urlIn.value = 'https://free.agentied.top'; syncUi(); }
    if(rcptBanner){
      rcptBanner.hidden = false;
      rcptBanner.textContent = '✓ 已携带公益黑卡验真凭证 · 任选本站模型探针通过后自动异步解锁（无需复制回执）';
    }
  }

  var initHash = (location.hash || '').toLowerCase();
  if(initHash === '#kv-section' || params.get('contribute') === '1' || (radarTicket && initHash !== '#deep-section')){
    wbPick('wb-tab-kv');
  } else if(initHash === '#deep-section' || (params.get('base_url') && params.get('model'))){
    wbPick('wb-tab-deep');
  }

  // Auto-init from URL query (?site=..., ?station=..., ?q=..., ?base_url=..., ?live=1)
  var initSt = params.get('site') || params.get('station') || params.get('q') || params.get('base_url') || '';
  if(initSt){
    saIn.value = initSt;
    if(params.get('live') === '1' && looksLikeDomain(initSt)){
      runLiveAnalyze(initSt);
    } else {
      loadStations().then(function(doc){
        var hits = matchStations(initSt, doc);
        if(hits.length){
          var first = hits[0];
          renderStationCard(first.kind === 'closed' ? first : first.row, null);
        } else if(looksLikeDomain(initSt)){
          runLiveAnalyze(initSt);
        }
      });
    }
  }
})();
</script>"""


def build_verify(site: Any) -> None:
    body = BODY_HEAD + _tiers() + BODY_FORM + _chips() + BODY_MID + _checks() + BODY_PANES + _steps() + BODY_TAIL
    faq = [
        {"@type": "Question", "name": "怎么查询一个 AI API 中转站靠不靠谱？",
         "acceptedAnswer": {"@type": "Answer", "text": "在 agentied.work/verify/ 第 01 步直接输入中转站中文名、英文名或域名即可秒出体检分析（靠谱评分、约官网几折、开站资历、是否使用公共托管子域、近 30 天在线率与防暗涨稳定性）；未收录站点支持点击「实时在线体检」现抓公开接口分析。"}},
        {"@type": "Question", "name": "上传 API Key 测试中转站模型安全吗？会存储我的 Key 吗？",
         "acceptedAnswer": {"@type": "Answer", "text": "安全。上传的 .txt / .env / .json 配置文件 100% 在浏览器本地解析，原文件绝不上传；在线检测由开源 Cloudflare Pages Function 在内存中无状态转发、不存日志、不落盘，上游报错中的 Key 也会被自动抹除。建议使用小额临时 Key，或切到本机脚本模式运行 tools/verify_model.py。"}},
        {"@type": "Question", "name": "怎么判断 AI API 中转站是不是假模型或套壳降智？",
         "acceptedAnswer": {"@type": "Answer", "text": "先用批量快检实测你的 Key 实际能调用哪些模型、耗时吞吐和模型回显是否一致；再对主力模型跑 L2/L3 深度抽检，按真伪特征分（Anthropic Thinking 签名回传与篡改签名负向校验、动态工具、两轮缓存）与智商保真分（状态机、唯一解逻辑题、复合指令、长文多跳）双线判定，任一不及格直接判异常。"}},
        {"@type": "Question", "name": "什么是篡改签名负向校验？",
         "acceptedAnswer": {"@type": "Answer", "text": "把 Claude 返回的 thinking signature 改动 8 个字符后回传。原生 Anthropic 上游会以 400 拒绝；若仍正常回答，说明签名没有被校验，链路大概率是伪造或转译的。"}},
    ]
    site.page(
        "/verify/",
        "中转站分析与 API Key 模型实测（查站靠谱度 / 上传 Key 测模型 / 防套壳降智）",
        "输入任意中转站名或网址秒看靠谱度分析（未收录支持在线实时体检）；粘贴或上传 API Key 自动拉取可用模型，一键批量测速防掉包，并支持 L1/L2/L3 深度真伪与智商抽检。",
        body,
        crumbs=[("中转站体检 & 测模型", "/verify/")],
        ld=[{"@context": "https://schema.org", "@type": "FAQPage", "mainEntity": faq}],
        priority=0.95,
        hide_header_search=True,
    )
