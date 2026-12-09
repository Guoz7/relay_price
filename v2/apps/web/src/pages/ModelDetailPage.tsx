import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Link, useParams } from "wouter";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpDown,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  HelpCircle,
  RotateCcw,
  Scale,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { fmtAgeShort, fmtMoney, fmtRank, fmtTenBudget } from "@relay/shared";
import { ApiError, fetchModelDetail, type ModelDetailResponse } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { StabilityMeter } from "../components/StabilityMeter";
import { StationIdentity } from "../components/StationIdentity";

type ModelSortKey = "price" | "input" | "output" | "cache" | "score" | "speed";
type SortDir = "asc" | "desc";

const SORT_OPTIONS: Array<{ key: ModelSortKey; label: string; defaultDir: SortDir }> = [
  { key: "price", label: "月估价", defaultDir: "asc" },
  { key: "input", label: "输入价", defaultDir: "asc" },
  { key: "output", label: "输出价", defaultDir: "asc" },
  { key: "cache", label: "缓存价", defaultDir: "asc" },
  { key: "score", label: "综合稳健", defaultDir: "desc" },
  { key: "speed", label: "出字速度", defaultDir: "asc" },
];

const LANE_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "standard", label: "常规主力" },
  { value: "caveat", label: "低价特惠" },
  { value: "welfare", label: "免费福利" },
];

const KIND_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "token", label: "按量 Token" },
  { value: "call", label: "按次计费" },
];

interface ClientBuyingGuide {
  protocolBadge: string;
  summary: string;
  checklist: string[];
  pitfalls: string[];
  faqs: Array<{ q: string; a: string }>;
}

const CLIENT_MODEL_GUIDES: Record<string, ClientBuyingGuide> = {
  "deepseek-v4.1-flash": {
    protocolBadge: "推荐 OpenAI /v1/responses 或 /v1/chat/completions",
    summary:
      "高频日常编码补全、批量清洗与 Agent 子任务主力。选站核心不在于表面倍率高低，而在于前缀缓存命中计费、工具调用不丢参与 1:1 人民币真实口径。",
    checklist: [
      "优先确认缓存单价有效结算（cached_tokens 命中后通常仅为输入价的几十分之一，多轮会话省钱最显著）。",
      "复杂多工具 Agent 优选支持 /v1/responses 或已开启 Chat 转 Responses 兼容的渠道，防上游静默吞 tool_calls。",
      "正式生产业务绑定常规按量分组；避免混用带纯文本门禁的 -free 福利别名导致历史含图会话报 400/403。",
    ],
    pitfalls: [
      "警惕低倍率配合高充值汇率的障眼法，直接对照上方比价表折算好的人民币月估与输入输出单价最准确。",
      "几百 Token 的极短分类请求需留意个别网关是否存在粗暴的最低扣费向上取整。",
    ],
    faqs: [
      {
        q: "为什么调用带工具的 DeepSeek 时偶发返回空白 stop？",
        a: "部分上游 Chat 适配层在工具 Schema 较复杂时偶发吞掉函数调用。建议切换至 /v1/responses 协议，或用站内深度测 Key 的 Tool Calling 探针提前筛查。",
      },
      {
        q: "免费福利分组聊到中途突然报不支持媒体附件怎么办？",
        a: "多数免费通道设有纯文本门禁，历史消息一旦带过截图就会持续触发拦截。新建纯文本对话或换用常规按量 Key 即可恢复。",
      },
    ],
  },
  "deepseek-v4-pro": {
    protocolBadge: "OpenAI /v1/responses · 保持 reasoning_content 分离",
    summary:
      "国产高难度代码架构攻坚与严密算法推理旗舰。选站重点在于流式思考字段独立透传、工具调用防吞保障以及三十倍差价的前缀缓存是否生效。",
    checklist: [
      "确认网关将 reasoning_content 与正文 content 严格分离返回，防止思考标签混入正文炸毁下游 JSON 解析器。",
      "核验缓存读取低价（约未缓存输入的 1/30）真实生效，多轮围绕大型代码库深度追问时可省下绝大部分输入成本。",
      "观察工作日下午及晚高峰首字排队耗时，核心生产任务建议配置主备双站热备。",
    ],
    pitfalls: [
      "严防超低价小站以 V4.1 Flash 静默映射顶包或使用低精度量化小节点冒充满血权重。",
    ],
    faqs: [
      {
        q: "DeepSeek V4 Pro 与 V4.1 Flash 如何分工最省钱？",
        a: "高频代码补全、文档清洗与子任务交给 V4.1 Flash，复杂架构设计与棘手逻辑排障调用 V4 Pro。",
      },
    ],
  },
  "claude-sonnet-5-5": {
    protocolBadge: "Claude Code 必选原生 Anthropic /v1/messages",
    summary:
      "Claude Code、Cursor 与 Cline 跨文件重构头号主力。连续二三十轮工具调用会迅速推高上下文，原生缓存计费与防逆向号池限流是选站成败关键。",
    checklist: [
      "确认原生支持 /v1/messages 与 cache_control 缓存读取折扣（90% 历史前缀按缓存低价结算，否则账单贵 3–5 倍）。",
      "主力研发勾选「只看已实测」与「仅纯常规站」，避开晚高峰易触发 429 与断流的个人订阅逆向号池。",
      "留意单次上下文超过 200K Token 后的上游阶梯加价规则，大型仓库任务适时执行 /compact 压缩历史。",
    ],
    pitfalls: [
      "无缓存伪低价：输入标价便宜两成却不结算 cache_read_input_tokens，在 Claude Code 实战中反而远贵于正价站。",
      "分组限速继承：同时持有周卡与按量 Key 时，确认按量 Key 明确绑定独立按量组，避免误受订阅窗口降速影响。",
    ],
    faqs: [
      {
        q: "怎样确认中转站的 Claude Sonnet 5.5 是满血原装且缓存生效？",
        a: "前往「测 Key 验真」开启深度 4 项体检（选 Anthropic 协议），连续探测首字延迟、tool_use、第二次请求缓存命中 Token 数与算术 JSON 遵循度。",
      },
      {
        q: "为什么同站还要确认是否同时包含 claude-haiku-5-5？",
        a: "Claude Code 后台文件检索与摘要子任务会自动请求 Haiku 模型，确保令牌白名单同时放行 Sonnet 与 Haiku 可避免后台报 403。",
      },
    ],
  },
  "claude-opus-5-5": {
    protocolBadge: "原生 Anthropic /v1/messages · 建议首包超时 ≥ 60s",
    summary:
      "系统架构评审、并发疑难 Bug 攻坚与顶层 Agent 规划重器。单价约为 Sonnet 的两倍，选站首要原则是杜绝以 Sonnet 顶包冒充并保障长思考不断流。",
    checklist: [
      "认准 L2+/L4+ 持续实测认证与 98% 以上 30 天在线率，高价差旗舰切勿轻信背离成本常识的陌生超低价源。",
      "深度推理首包耗时可达 15–45 秒，优选无 30 秒前置 CDN 源站超时硬截断（防 504）的直连主力站。",
      "采用 Opus 定架构方案 + Sonnet 落盘改代码 + Haiku 搜文件的三级路由，兼顾上限质量与月度预算。",
    ],
    pitfalls: [
      "后台静默映射降级：不良渠道把 claude-opus-5-5 映射至低阶型号赚差价，务必结合深度测 Key 与高难逻辑题核验。",
    ],
    faqs: [
      {
        q: "调用 Opus 5.5 偶尔报 504 是哪里的问题？",
        a: "多为上游长思考首字耗时超过了中转站边缘 CDN 的默认等待阈值。建议开启流式输出并换用高响应评级的直连站点。",
      },
    ],
  },
  "claude-haiku-5-5": {
    protocolBadge: "Anthropic /v1/messages 与 OpenAI 双协议低延迟",
    summary:
      "毫秒级代码探索子 Agent、实时意图分流与高频摘要首选。核心看重首字响应速度（TTFT）与短请求扣费精度。",
    checklist: [
      "在上方排序栏切换「出字速度」，优选首字延迟在 350–600ms 内且晚高峰无排队的渠道。",
      "配置备用渠道时严格锁定同型号 Haiku，切勿跨型号回退至单价贵 20–40 倍的 Sonnet 或 Opus。",
      "锁定「按量 Token」计费方式，避免在几百 Token 的短调用上误用按次计费反被放大成本。",
    ],
    pitfalls: [
      "限定单模型的特惠 Key 漏加 Haiku 白名单，会导致 Claude Code 后台检索子任务持续报错。",
    ],
    faqs: [
      {
        q: "Haiku 5.5 适合哪些自动化环节？",
        a: "非常适合代码库符号扫描、Git 提交摘要生成、对话前置风控分类与浏览器划词快译，响应轻快且月均花费仅需一两元。",
      },
    ],
  },
  "claude-fable-5-2": {
    protocolBadge: "Anthropic 兼容接口 · 留意默认 temperature 约束",
    summary:
      "面向深度文学叙事、母语级本地化与去 AI 痕迹精修的高端特化型号。供货渠道稀缺且输出单价高，需重点核实独立分组实际定价与参数约束。",
    checklist: [
      "部分真实上游锁定默认采样策略，显式传非默认 temperature 会返回明确 400，移除自定义 temperature 即可正常调用。",
      "核对所选分组真实人民币单价（不少站点将该型号独立定价，不再叠加常规低倍率折扣），小额试跑核对账单。",
      "长篇创作务必把人物设定与大纲固定在消息最前端，依托缓存读取折扣压低多章续写成本。",
    ],
    pitfalls: [
      "低至几分钱且不限参数的异常低价源极高概率为普通模型伪装；同时留意旧版站点价格页未按分组取价的展示偏差。",
    ],
    faqs: [
      {
        q: "为什么传了自定义 temperature 会报 HTTP 400？",
        a: "真实 Fable 5.2 供货源站常限制非默认 temperature 参数，如实报错反而证明未做虚假静默篡改；使用默认采样请求即可。",
      },
    ],
  },
  "gpt-6-astra": {
    protocolBadge: "强烈推荐 OpenAI 原生 /v1/responses 协议",
    summary:
      "OpenAI 六代重型逻辑推演、算法证明与跨栈架构攻坚旗舰。内部思考 Token 按输出价结算，协议完整度与计费透明度至关重要。",
    checklist: [
      "接入 Codex CLI 或自研 Agent 时优先走 /v1/responses 接口，完整保留多轮推理状态与原生工具闭环。",
      "核查 usage 明细是否透明回传 reasoning_tokens，并按任务难度合理设置 reasoning_effort 控制思考开销。",
      "区分纯正文本按量组（如 0.15 倍率满血文本组）与图片或周卡席位分组，避免限速规则串扰。",
    ],
    pitfalls: [
      "警惕不良低价站拿单价低五倍的 Sol 轻量型号映射冒充 Astra；长思考任务务必开启 stream 流式防中间网关断连。",
    ],
    faqs: [
      {
        q: "为什么 GPT-6 Astra 扣费 Token 数比最终显示的正文字数多？",
        a: "深度推理在输出正文前会生成内部思考链（reasoning_tokens），行业与官方均按输出单价计入结算，可在 usage 详情中核对。",
      },
    ],
  },
  "gpt-6.1-sol": {
    protocolBadge: "OpenAI /v1/responses & /v1/chat/completions",
    summary:
      "铺货最广的六代均衡全栈主力，兼顾轻快响应、截图视觉排错与严格 JSON Schema 输出，单价仅为 Astra 的五分之一。",
    checklist: [
      "超过 1024 Token 的固定系统指令与工具定义会自动触发前缀缓存减免，优选比价表缓存列透明公示低价的站点。",
      "涉及 UI 截图排错或票据识别时，确认目标常规分组完整保留 image_url 多模态输入支持。",
      "挑选 2–4 家高稳站点加入对比篮，并排核查 30 天在线率与历史调价记录后再充值主力额度。",
    ],
    pitfalls: [
      "避开不支持 response_format json_schema 严格模式的老旧二次转发源。",
    ],
    faqs: [
      {
        q: "GPT-6.1 Sol 的提示词缓存需要手动加参数开启吗？",
        a: "无需手动加参数，保持系统提示词与工具列表前缀固定不变，达到长度阈值后上游自动按 cached_tokens 优惠计费。",
      },
    ],
  },
  "gpt-6.2-sol": {
    protocolBadge: "OpenAI /v1/responses · 注意同步老 Key 白名单",
    summary:
      "Sol 系列最新迭代主力，同档亲民定价下显著提升了长链条并行工具调用与代码局部补丁精度。",
    checklist: [
      "若复用站内旧 API Key 报无可用渠道，先检查该 Key 的模型限制白名单（model_limits）是否已勾选 gpt-6.2-sol。",
      "目录可见不等于上游畅通，正式切流前用测 Key 工具核验真实流式输出及 returnedModel 字段是否为 6.2。",
      "本地网关或客户端若采用静态模型列表，手动填入 gpt-6.2-sol 标识即可无缝调用。",
    ],
    pitfalls: [
      "购买固定套餐或周卡席位时，需确认商家已同步将 6.2 系列追加进席位渠道映射与客户令牌白名单。",
    ],
    faqs: [
      {
        q: "从 GPT-6.1 Sol 切到 GPT-6.2 Sol 会涨价吗？",
        a: "官方参考单价与主流合规中转站的中位月费均保持同档，属于平滑升级，只需确认目标站已完成上架实测。",
      },
    ],
  },
  "gpt-6.2-astra": {
    protocolBadge: "OpenAI 原生 /v1/responses · 满血前沿重推理",
    summary:
      "最新一代顶配极限推理旗舰，官方参考单价比初代 6.0 Astra 下调约 20% 且缓存折扣更高，专为高难度系统排障与严密研究设计。",
    checklist: [
      "长耗时深度推演务必开启 stream 流式模式，优选无短时 CDN 超时掐断的高评分直连渠道。",
      "复用存量自用 Key 或专属席位前先确认令牌 model_limits 白名单已补充 gpt-6.2-astra。",
      "团队共用账号建议为高单价 Astra 单独创建限额子 Key，防止误跑普通批处理任务烧穿预算。",
    ],
    pitfalls: [
      "严防无实测记录的陌生低价站以 6.2 Sol 顶替 6.2 Astra；无人值守脚本务必配置合理的 max_output_tokens 上限。",
    ],
    faqs: [
      {
        q: "GPT-6.2 Astra 与初代 GPT-6 Astra 选哪个更好？",
        a: "优先选 GPT-6.2 Astra，代码长程规划更稳且官方基础牌价与中转中位月费均更实惠。",
      },
    ],
  },
  "gpt-5.4": {
    protocolBadge: "OpenAI 标准 /v1/chat/completions 存量生产兼容",
    summary:
      "历史企业工作流与固化提示词管线常用基准型号。选站重点是确认原版直连未遭静默替换，并对比新一代 6.1/6.2 Sol 的更高性价比。",
    checklist: [
      "通过深度测 Key 检查 returnedModel 字段与固定测试用例输出，防止老渠道下线后被后台映射至其他型号。",
      "若无历史提示词强耦合，可同步对比单价更低、能力更强的 GPT-6.1 Sol 或 GPT-6.2 Sol。",
      "存量服务优先挑选站龄一年以上、30 天在线率 99%+ 的老牌常规站。",
    ],
    pitfalls: [
      "部分长期未调价站点对旧型号保留虚高倍率，对照全网中位月费可快速避开高溢价老分组。",
    ],
    faqs: [
      {
        q: "为什么 GPT-5.4 比更新的 GPT-6.1 Sol 还要贵？",
        a: "OpenAI 在六代 Sol 系列大幅下调了官方基础定价，而老款 5.4 仍按旧牌价结算，因此新项目直接升级六代 Sol 更划算。",
      },
    ],
  },
  "gpt-4o-mini": {
    protocolBadge: "OpenAI /v1/chat/completions 全生态插件通用",
    summary:
      "沉浸式网页翻译与众多开源桌面插件默认硬编码的轻量常青型号。选站核心是锁定按量计费与高并发 RPM 放行度。",
    checklist: [
      "上方计费方式务必锁定「按量 Token」，划词翻译等短输入若误用按次计费成本会放大十倍以上。",
      "网页滑屏并发请求密度高，优选不卡单 IP 瞬时并发的主力常规渠道。",
      "常用分组保留该型号可避免第三方客户端点默认「测试连接」时误报错。",
    ],
    pitfalls: [
      "避开有极低每日调用上限的免费引流池跑正式批处理任务。",
    ],
    faqs: [
      {
        q: "日常重度网页翻译一个月大概花多少钱？",
        a: "在合规按量中转站上中位月费仅约三四元人民币，充值十元通常足够个人连续使用数月。",
      },
    ],
  },
  "gemini-4-carbon": {
    protocolBadge: "推荐 Gemini 原生 /v1beta（保留多模态与思考签名）",
    summary:
      "百万级超长上下文全库代码分析与原生音视频 PDF 旗舰。选站关键在于认准商业付费 Vertex 通道，远离免费限流白嫖号池。",
    checklist: [
      "商业业务必须勾选「仅纯常规站」，免费 AI Studio 拼车池不仅有训练隐私风险，下午至晚高峰还会成片报 429。",
      "核查单次输入超 128K/200K 后的阶梯加价透明度，长文档多轮问答优先选支持缓存计费的渠道。",
      "多轮复杂工具调用或直传 PDF/音视频建议走原生 /v1beta 接口，避免二次转换丢失 thoughtSignature。",
    ],
    pitfalls: [
      "警惕把单次最大输出硬锁在 4096 Token 的劣质反代源导致长代码或长报告写到一半断尾。",
    ],
    faqs: [
      {
        q: "超长上下文请求为什么单价会比标价高一档？",
        a: "官方对超阈值长上下文采用阶梯定价，规范中转站会如实区分上下文档位，日常短请求建议及时清理冗余历史。",
      },
    ],
  },
  "gemini-4-hydrogen": {
    protocolBadge: "Gemini /v1beta 与 OpenAI 高速双协议",
    summary:
      "高吞吐多模态与长文档实时问答性价比主力，中位月费不到 Carbon 的一半，适合票据解析、截图巡检与大规模 RAG。",
    checklist: [
      "切换「出字速度」与「综合稳健」筛选低 TTFT 常规站，保障在线实时检索秒级首包。",
      "上传高清截图或多页扫描件时，确认站点反向代理放行多兆 Base64 请求体（不报 413）。",
      "固定手册批量抽取场景优先选用公示缓存读取单价的站点。",
    ],
    pitfalls: [
      "批量管线切勿挂在免费轮询池上，否则连续几十次并发即触发配额雪崩报错。",
    ],
    faqs: [
      {
        q: "Gemini 4 Hydrogen 和 Carbon 怎么分工？",
        a: "日常图文提取、长文档问答与自动化截图巡检首选 Hydrogen；跨数百文件的超复杂架构推演再上 Carbon 或 Neon。",
      },
    ],
  },
  "gemini-4-neon": {
    protocolBadge: "Gemini /v1beta & OpenAI · 需放行 32K–64K 长输出",
    summary:
      "高审美前端 UI、内联 SVG 架构图与交互可视化创意旗舰。单次输出代码极长，流式长连接不断流与足额 max_tokens 是核心指标。",
    checklist: [
      "首要确认渠道放行 16K–64K 单次最大输出，防止上千行 HTML/SVG 组件写到结尾前被硬截断。",
      "高输出占比任务建议在上方筛选栏设置合理的「输出价上限」并配合前缀缓存做多轮局部迭代。",
      "认准 L2+ 实测通过站点，防止被降级映射导致前端视觉排版质量断崖下跌。",
    ],
    pitfalls: [
      "网页端逆向伪装源极易在生成代码中间混入系统提示杂音且中途断流。",
    ],
    faqs: [
      {
        q: "生成长网页代码结尾总少闭合标签怎么办？",
        a: "显式将客户端 max_tokens 调至 16384 以上，并更换无输出长度截断限制的常规按量直连站。",
      },
    ],
  },
  "gemini-2.5-pro": {
    protocolBadge: "Gemini /v1beta & OpenAI 经典百万窗口兼容",
    summary:
      "Dify、LangChain 等存量长文档工作流广泛使用的成熟主力。选站时除了核实原版稳定供货，也可对比四代 Hydrogen 的更优价格。",
    checklist: [
      "横向对比同站 Gemini 4 Hydrogen 报价（不少渠道四代新模型中位月费反而更低、速度更快）。",
      "通过测 Key 抽检 returnedModel 与响应延迟，避开配额收缩后晚高峰排队十余秒的老旧兜底池。",
    ],
    pitfalls: [
      "历史老分组长期未随行就市下调倍率容易多花冤枉钱，定期比对市场中位线很关键。",
    ],
    faqs: [
      {
        q: "存量管线从 Gemini 2.5 Pro 升级到 Gemini 4 Hydrogen 难吗？",
        a: "接口协议高度兼容，通常仅需替换模型名并做小流量灰度核对即可，成本与延迟表现往往双双改善。",
      },
    ],
  },
  "glm-5.3": {
    protocolBadge: "OpenAI 兼容 & Anthropic 兼容编码协议",
    summary:
      "国产软件工程 Agent 与本土企业业务编排顶梁柱，中文需求理解透彻，支持接入 Claude Code 等终端开发工具。",
    checklist: [
      "坚持按 1:1 人民币真实单价与官方资源包对标，避开套用美元倍率再乘虚高充值汇率的绕弯渠道。",
      "接入编码工具前实测嵌套中文参数的 tool_calls JSON 转义与缓存命中结算是否完整。",
      "勾选「仅纯常规站」避开多人共享个人包月编码套餐导致的账号级并发锁死。",
    ],
    pitfalls: [
      "拼车共享包月号池在工作时段极易频繁触发并发排队与 429 报错。",
    ],
    faqs: [
      {
        q: "如何把 GLM-5.3 快速配进 Claude Code 使用？",
        a: "选择支持 Anthropic /v1/messages 协议的中转站后，点击本卡片「⚡ 一键配客户端」即可直接生成环境变量与配置文件。",
      },
    ],
  },
  "kimi-k3": {
    protocolBadge: "OpenAI 兼容接口 · 核心依赖自动 Context Cache",
    summary:
      "超长中文财报尽调精读、多步调研 Agent 与地道中文商业写作旗舰。未缓存与缓存命中单价相差十倍，缓存结算能力决定真实成本。",
    checklist: [
      "第一优先级确认上方比价表「缓存」列有明确低价且实测第二次请求命中缓存，否则多轮长文档追问账单会翻数倍。",
      "十万字级请求单次消耗大量 TPM，务必优选高充值等级、高吞吐评级的头部常规大站防限流。",
    ],
    pitfalls: [
      "缓存列显示「—」的无缓存渠道在长文多轮问答场景下是最大的隐形预算黑洞。",
    ],
    faqs: [
      {
        q: "怎样组织消息顺序才能最大化触发 Kimi K3 缓存？",
        a: "将长文档原文固定放在对话最前面的消息中一字不改，每次追问仅在消息数组末尾追加新问题。",
      },
    ],
  },
  "minimax-m3": {
    protocolBadge: "OpenAI & Anthropic 双协议兼容高性价比 MoE",
    summary:
      "长会话角色记忆、高并发 C 端互动应用与低成本辅助编码热门模型，全网中位月费仅约六元级。",
    checklist: [
      "配 Key 时确认绑定按量 Token 文本常规组，与同品牌按任务计费的视频语音（如 MiniMax-H3）媒体分组区分开。",
      "面向 C 端实时对话或接 TTS 语音时，重点考察晚 20:00–24:00 高峰的首字响应延迟稳定性。",
      "长人设卡片与记忆前缀保持固定，利用缓存读取折扣进一步压低长期留存会话成本。",
    ],
    pitfalls: [
      "避开目录标 M3 但底层仍映射旧版遗留型号的滞后小站，接入前先跑一次测 Key 核验。",
    ],
    faqs: [
      {
        q: "MiniMax M3 和 MiniMax-H3 有什么区别？",
        a: "M3 是按 Token 计费的文本与代码语言模型；H3 属于异步视频生成模型，走媒体专属分组按任务净额计费。",
      },
    ],
  },
  "qwen-3-max": {
    protocolBadge: "DashScope OpenAI 兼容 · 留意混合思考开关",
    summary:
      "企业级双语 RAG、复杂 Text-to-SQL 智能问数与东南亚多语种业务旗舰（覆盖 Qwen3-Max 及各迭代版本号生态）。",
    checklist: [
      "留意各站具体 canonical 登记名（如 qwen-3-max、qwen3.8-max 等），生产环境锁定带明确版本号的旗舰更稳。",
      "低延迟同步接口需确认网关完整透传混合思考开关参数（如 enable_thinking），避免被强制开启慢速思考。",
      "核查长上下文阶梯分段计价与缓存折扣规则，优选官方商业云直转的高信誉站点。",
    ],
    pitfalls: [
      "避开用云厂商短期新客赠金拼车的易断供小站，以及拿开源小尺寸量化权重冒充商用 Max 旗舰的节点。",
    ],
    faqs: [
      {
        q: "调用 Qwen 旗舰做在线接口为什么有时响应偏慢且输出 Token 偏多？",
        a: "可能是默认触发了混合深度思考模式，在请求参数中按需关闭思考开关并用测 Key 验证首字延迟即可回到百毫秒级。",
      },
    ],
  },
};

function resolveClientBuyingGuide(
  slug: string,
  model: ModelDetailResponse["model"],
): ClientBuyingGuide {
  const exact = CLIENT_MODEL_GUIDES[slug];
  if (exact) return exact;

  const fam = (model.family || "").toLowerCase();
  if (fam === "gemini" || slug.includes("gemini")) {
    return {
      protocolBadge: "推荐 Gemini 原生 /v1beta 或 OpenAI 兼容接口",
      summary: `${model.display_name || model.canonical} 擅长超长上下文理解与原生多模态解析，商业使用务必优选付费常规站并核对长输出上限。`,
      checklist: [
        "勾选「仅纯常规站」避开晚高峰高频 429 且有训练留存风险的免费 AI Studio 拼车号池。",
        "核对超过 128K/200K 后的长上下文阶梯计价规则及 max_tokens 长输出放行上限。",
        "多轮工具调用或原生 PDF/音视频输入优先走站点开放的 /v1beta 原生端点。",
      ],
      pitfalls: [
        "上传高清多图若遇 413 报错，多为网关层请求体大小限制，可适度压缩图片或换用高分主力站。",
      ],
      faqs: [
        {
          q: "重复针对长文档追问怎样控制成本？",
          a: "保持长文档前缀消息固定不改，选用比价表缓存列明确公示低价的站点即可大幅降低后续轮次费用。",
        },
      ],
    };
  }

  if (fam === "claude" || slug.includes("claude")) {
    return {
      protocolBadge: "优先原生 Anthropic /v1/messages 协议",
      summary: `${model.display_name || model.canonical} 适合高要求软件工程与工具编排，原生协议缓存命中率直接决定实际月度账单。`,
      checklist: [
        "确认渠道原生支持 /v1/messages 与 cache_read_input_tokens 折扣结算，避免二次转换丢失缓存头。",
        "优先筛选 L2+ 实测通过与近 30 天在线率 98% 以上的常规主力站，严防低阶模型掺水降级。",
      ],
      pitfalls: [
        "切勿只看未缓存输入价而忽略缓存列缺失，多轮 Agent 编码无缓存渠道实际花费会贵出数倍。",
      ],
      faqs: [
        {
          q: "接入前如何无风险验证 API Key 的真实成色？",
          a: "前往站内无日志「测 Key 验真」运行深度 4 项体检，一次测清首字延迟、工具触发、缓存命中与防降智。",
        },
      ],
    };
  }

  return {
    protocolBadge: "标准 OpenAI 兼容 /v1/chat/completions",
    summary: `选购 ${model.display_name || model.canonical} 中转渠道时，建议结合全网中位月费、30 天持续在线率与实测状态综合决策，避免单凭极端低价盲目大额充值。`,
    checklist: [
      "统一对照上方比价表按 1:1 人民币折算好的月估费用与输入、输出、缓存明细，彻底绕开站内充值汇率套路。",
      "多轮对话与长指令场景优先挑选公示缓存单价的常规按量分组，短提示高频调用注意避开按次固定计费。",
      "上线前使用站内深度测 Key 抽检流式首字延迟（TTFT）、Tool Calling 完整性与实际返回模型名。",
    ],
    pitfalls: [
      "留意同一站点不同分组的模型白名单与倍率差异，始终坚持小额试水验证账单无误后再转入主力流量。",
    ],
    faqs: [
      {
        q: "挑好心仪站点后如何快速配置到开发工具？",
        a: "在比价表点「开窗」获取站点地址与 API Key 后，点击「⚡ 一键配客户端」即可自动生成零手误的标准配置文件。",
      },
      {
        q: "如何防止正在用的中转站后续暗中涨价或掉线？",
        a: "将常用站点保存至加密 Key 仓库（Vault），即可统一管理多站凭证并随时追踪调价动态与在线异动。",
      },
    ],
  };
}

function laneBadge(lane: string) {
  if (lane === "welfare") {
    return {
      label: "免费福利",
      cls: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/70 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-900",
    };
  }
  if (lane === "caveat") {
    return {
      label: "低价特惠",
      cls: "bg-amber-50 text-amber-700 ring-1 ring-amber-200/70 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-900",
    };
  }
  return {
    label: "常规主力",
    cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
  };
}

function ModelPaginationLimitCard({ onResetPage }: { onResetPage: () => void }) {
  return (
    <div className="mx-auto max-w-lg rounded-2xl border border-blue-200/85 bg-gradient-to-b from-blue-50/75 via-white to-white p-6 text-center shadow-xs dark:border-blue-900/60 dark:from-blue-950/35 dark:via-slate-900 dark:to-slate-900">
      <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-xl bg-blue-100/90 text-blue-600 dark:bg-blue-950/80 dark:text-blue-300">
        <ShieldCheck className="h-5 w-5" />
      </div>
      <h3 className="mt-3 text-[15px] font-bold text-slate-900 dark:text-white">
        已展示前 100+ 精选结果（防批量抓库保护）
      </h3>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-300">
        普通选站建议直接在上方输入站名关键词或价格上限精准定位；或免费登录账号立即解锁全库无限制翻页。
      </p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={onResetPage}
          className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RotateCcw className="h-3.5 w-3.5" /> 返回第 1 页
        </button>
        <button
          type="button"
          onClick={() => appStore.setAuthModalOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-bold text-white shadow-xs transition-colors hover:bg-blue-700"
        >
          免费登录解锁全库
        </button>
      </div>
    </div>
  );
}

export function ModelDetailPage() {
  const params = useParams<{ slug: string }>();
  const slug = decodeURIComponent(params.slug || "").toLowerCase();
  const { compare, authToken, siteTokenMap } = useAppStore();
  const lastModelRef = useRef<ModelDetailResponse["model"] | null>(null);

  const [sort, setSort] = useState<ModelSortKey>("price");
  const [dir, setDir] = useState<SortDir>("asc");
  const [lane, setLane] = useState("all");
  const [kind, setKind] = useState("all");
  const [maxInputRaw, setMaxInputRaw] = useState("");
  const [maxOutputRaw, setMaxOutputRaw] = useState("");
  const [maxMonthlyRaw, setMaxMonthlyRaw] = useState("");
  const [debouncedCaps, setDebouncedCaps] = useState({ maxInput: "", maxOutput: "", maxMonthly: "" });
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [page, setPage] = useState(1);
  const [guideOpen, setGuideOpen] = useState(true);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const next = {
        maxInput: maxInputRaw.trim(),
        maxOutput: maxOutputRaw.trim(),
        maxMonthly: maxMonthlyRaw.trim(),
      };
      setDebouncedCaps((prev) => {
        if (
          prev.maxInput !== next.maxInput ||
          prev.maxOutput !== next.maxOutput ||
          prev.maxMonthly !== next.maxMonthly
        ) {
          setPage(1);
        }
        return next;
      });
    }, 220);
    return () => window.clearTimeout(timer);
  }, [maxInputRaw, maxOutputRaw, maxMonthlyRaw]);

  const handleSortClick = (nextKey: ModelSortKey) => {
    if (sort === nextKey) {
      setDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      const def = SORT_OPTIONS.find((o) => o.key === nextKey)?.defaultDir ?? "asc";
      setSort(nextKey);
      setDir(def);
    }
    setPage(1);
  };

  const hasActiveFilter =
    lane !== "all" ||
    kind !== "all" ||
    Boolean(maxInputRaw.trim()) ||
    Boolean(maxOutputRaw.trim()) ||
    Boolean(maxMonthlyRaw.trim()) ||
    onlyClean ||
    onlyVerified ||
    sort !== "price" ||
    dir !== "asc";

  const resetAll = () => {
    setSort("price");
    setDir("asc");
    setLane("all");
    setKind("all");
    setMaxInputRaw("");
    setMaxOutputRaw("");
    setMaxMonthlyRaw("");
    setDebouncedCaps({ maxInput: "", maxOutput: "", maxMonthly: "" });
    setOnlyClean(false);
    setOnlyVerified(false);
    setPage(1);
  };

  const { data, isLoading, isFetching, isError, error } = useQuery({
    queryKey: [
      "model-detail",
      slug,
      sort,
      dir,
      lane,
      kind,
      debouncedCaps.maxInput,
      debouncedCaps.maxOutput,
      debouncedCaps.maxMonthly,
      onlyClean,
      onlyVerified,
      page,
      Boolean(authToken),
    ],
    queryFn: () =>
      fetchModelDetail(slug, {
        sort,
        dir,
        lane,
        kind,
        maxInput: debouncedCaps.maxInput,
        maxOutput: debouncedCaps.maxOutput,
        maxMonthly: debouncedCaps.maxMonthly,
        onlyClean,
        onlyVerified,
        page,
      }),
    enabled: !!slug,
    placeholderData: keepPreviousData,
    retry: (count, err) =>
      !(err instanceof ApiError && (err.status === 403 || err.status === 429 || err.code === "pagination_limit")) &&
      count < 2,
  });

  if (data?.ok && data.model) {
    lastModelRef.current = data.model;
  }

  const isPaginationLimit = isError && error instanceof ApiError && error.code === "pagination_limit";

  if (isLoading) {
    return <div className="py-16 text-center text-sm text-slate-400">正在查库加载模型全网实时比价…</div>;
  }

  if (isPaginationLimit && !lastModelRef.current) {
    return (
      <div className="py-6">
        <ModelPaginationLimitCard onResetPage={() => setPage(1)} />
      </div>
    );
  }

  if ((!isPaginationLimit && isError) || (!data?.ok && !lastModelRef.current)) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-slate-900">
        <p className="font-bold text-slate-900 dark:text-white">未找到模型：{slug}</p>
        <div className="mt-3 flex items-center justify-center gap-4 text-sm">
          <Link href="/models" className="text-blue-600 hover:underline">
            ← 返回全模型库
          </Link>
          <Link href="/" className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
            前往选好站首页
          </Link>
        </div>
      </div>
    );
  }

  const model = data?.model ?? lastModelRef.current!;
  const rows = isPaginationLimit ? [] : (data?.rows ?? []);
  const pagination = data?.pagination ?? { page, pageSize: 30, total: 0, totalPages: 1 };
  const friendlyTitle =
    model.display_name && model.display_name.trim() ? model.display_name.trim() : model.canonical;
  const buyingGuide = resolveClientBuyingGuide(slug, model);

  return (
    <div className="space-y-4">
      {/* Breadcrumb */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-2">
          <Link
            href="/models"
            className="inline-flex items-center gap-1 font-medium text-blue-600 hover:underline dark:text-blue-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> 全模型库
          </Link>
          <span>/</span>
          <span className="font-mono text-slate-700 dark:text-slate-300">{model.canonical}</span>
        </div>
        {isFetching && <span className="text-blue-600 dark:text-blue-400">正在同步最新报价…</span>}
      </div>

      {/* Model Summary Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-blue-600 dark:text-blue-400">单模型全网实时比价</span>
            {model.family && (
              <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold uppercase text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                {model.family}
              </span>
            )}
          </div>
          <h1 className="mt-1 text-2xl font-extrabold tracking-tight text-slate-900 dark:text-white">
            {friendlyTitle}
          </h1>
          {friendlyTitle.toLowerCase() !== model.canonical.toLowerCase() && (
            <div className="mt-0.5 font-mono text-xs text-slate-500 dark:text-slate-400">{model.canonical}</div>
          )}
          <p className="mt-1.5 text-xs text-slate-500 dark:text-slate-400 tnum">
            官网参考价：
            {model.official_in_cny != null || model.official_out_cny != null ? (
              <>
                输入 <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_in_cny)}</strong> /
                输出 <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_out_cny)}</strong>
                {model.official_cache_cny != null && (
                  <>
                    {" "}
                    / 缓存{" "}
                    <strong className="text-slate-700 dark:text-slate-200">{fmtMoney(model.official_cache_cny)}</strong>
                  </>
                )}
                <span>（每百万 Token）</span>
              </>
            ) : (
              "暂无公开官网参考价"
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 tnum">
          <div className="rounded-xl bg-slate-50 px-3.5 py-2 dark:bg-slate-950">
            <div className="text-[11px] text-slate-500">在售站点</div>
            <div className="text-base font-extrabold text-slate-900 dark:text-white">
              {model.station_count.toLocaleString("zh-CN")} 家
            </div>
          </div>
          <div className="rounded-xl bg-emerald-50/70 px-3.5 py-2 dark:bg-emerald-950/40">
            <div className="text-[11px] text-emerald-700 dark:text-emerald-300">全网最低月估</div>
            <div className="text-base font-extrabold text-emerald-700 dark:text-emerald-400">
              {model.cheapest_monthly_cny != null
                ? model.cheapest_monthly_cny === 0
                  ? "¥0 免费"
                  : `≈${fmtMoney(model.cheapest_monthly_cny)}/月`
                : "—"}
            </div>
          </div>
          <div className="rounded-xl bg-rose-50/70 px-3.5 py-2 dark:bg-rose-950/40">
            <div className="text-[11px] text-rose-700 dark:text-rose-300">全网中位月费</div>
            <div className="text-base font-extrabold text-rose-700 dark:text-rose-400">
              {model.median_monthly_cny != null ? `≈${fmtMoney(model.median_monthly_cny)}/月` : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Multi-Dimensional Filter & Sort Console */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {/* Row 1: Sort & Direction + Quick Checkboxes */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-4 py-3 text-xs dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-500 dark:text-slate-400">排序：</span>
            <div className="inline-flex flex-wrap rounded-xl border border-slate-200 bg-slate-50/80 p-0.5 dark:border-slate-700 dark:bg-slate-950">
              {SORT_OPTIONS.map((opt) => {
                const active = sort === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => handleSortClick(opt.key)}
                    className={`inline-flex items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-1.5 font-semibold transition-colors ${
                      active
                        ? "bg-blue-600 text-white shadow-xs"
                        : "text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white"
                    }`}
                  >
                    <span>{opt.label}</span>
                    {active && (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setDir((d) => (d === "asc" ? "desc" : "asc"));
                setPage(1);
              }}
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              title="切换正序或倒序排列"
            >
              <ArrowUpDown className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
              {dir === "asc" ? "从低到高 ↑" : "从高到低 ↓"}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3.5">
            <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200">
              <input
                type="checkbox"
                checked={onlyVerified}
                onChange={(e) => {
                  setOnlyVerified(e.target.checked);
                  setPage(1);
                }}
                className="accent-blue-600"
              />
              只看已实测
            </label>
            <label
              className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-slate-700 dark:text-slate-200"
              title="仅保留标准常规渠道且全站不含低价特惠分组的纯粹站点"
            >
              <input
                type="checkbox"
                checked={onlyClean}
                onChange={(e) => {
                  setOnlyClean(e.target.checked);
                  setPage(1);
                }}
                className="accent-blue-600"
              />
              仅纯常规站
            </label>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetAll}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" /> 重置
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Lane, Kind & Precision Price Ceilings */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/40 px-4 py-3 text-xs dark:border-slate-800 dark:bg-slate-950/30">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-500 dark:text-slate-400">渠道类型：</span>
              {LANE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setLane(opt.value);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors ${
                    lane === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-white text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-medium text-slate-500 dark:text-slate-400">计费方式：</span>
              {KIND_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => {
                    setKind(opt.value);
                    setPage(1);
                  }}
                  className={`whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors ${
                    kind === opt.value
                      ? "bg-blue-600 text-white"
                      : "bg-white text-slate-600 ring-1 ring-slate-200/80 hover:bg-slate-100 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-700"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 tnum">
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">输入价上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxInputRaw}
                onChange={(e) => setMaxInputRaw(e.target.value)}
                placeholder="¥/百万"
                className="w-22 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">输出价上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxOutputRaw}
                onChange={(e) => setMaxOutputRaw(e.target.value)}
                placeholder="¥/百万"
                className="w-22 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <span className="whitespace-nowrap text-slate-500 dark:text-slate-400">月估上限</span>
              <input
                type="number"
                min="0"
                step="any"
                value={maxMonthlyRaw}
                onChange={(e) => setMaxMonthlyRaw(e.target.value)}
                placeholder="¥/月"
                className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </label>
          </div>
        </div>

        {/* Comparison Table */}
        {isPaginationLimit ? (
          <div className="p-6">
            <ModelPaginationLimitCard onResetPage={() => setPage(1)} />
          </div>
        ) : rows.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">当前筛选条件下暂无在售站点</p>
            <p className="mt-1 text-xs text-slate-500">请尝试放宽价格上限或切换渠道类型与计费方式</p>
            {hasActiveFilter && (
              <button
                type="button"
                onClick={resetAll}
                className="mt-3 inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
              >
                <RotateCcw className="h-3.5 w-3.5" /> 重置筛选条件
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/50 text-[11.5px] font-bold text-slate-500 dark:border-slate-800 dark:bg-slate-950/30">
                  <th className="py-2.5 pl-4 pr-3">站点</th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSortClick("price")}
                      className="inline-flex items-center gap-1 hover:text-blue-600"
                    >
                      估算月费 / 节省
                      {sort === "price" && (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                    </button>
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    单价明细（每百万 Token / 按次）· 分组
                  </th>
                  <th className="px-3 py-2.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => handleSortClick("score")}
                      className="inline-flex items-center gap-1 hover:text-blue-600"
                    >
                      稳不稳 / 响应
                      {(sort === "score" || sort === "speed") &&
                        (dir === "asc" ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
                    </button>
                  </th>
                  <th className="hidden lg:table-cell px-3 py-2.5 whitespace-nowrap">热度 / 站龄</th>
                  <th className="py-2.5 pl-3 pr-4 text-right whitespace-nowrap">对比 / 试用</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {rows.map((r) => {
                  const siteId = r.siteToken || r.domain;
                  const displayDomain =
                    "domainMasked" in r && typeof r.domainMasked === "string" && r.domainMasked
                      ? r.domainMasked
                      : r.domain;
                  const mappedDom = siteTokenMap[siteId];
                  const isFree =
                    r.monthly_cny === 0 ||
                    (r.kind !== "call" && r.input_cny === 0 && (r.output_cny == null || r.output_cny === 0)) ||
                    (r.kind === "call" && r.call_cny === 0);
                  const lb = laneBadge(r.lane);
                  const inCompare =
                    compare.includes(siteId) ||
                    compare.includes(r.domain) ||
                    Boolean(mappedDom && compare.includes(mappedDom));
                  const tenBudget = fmtTenBudget(r.monthly_cny);
                  const cappedSavings =
                    !isFree && r.savings_pct != null && r.savings_pct > 0
                      ? Math.min(99, Math.round(r.savings_pct))
                      : null;

                  return (
                    <tr
                      key={`${siteId}-${r.group_name}-${r.lane}-${r.kind}`}
                      className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                    >
                      <td className="py-3.5 pl-4 pr-3">
                        <StationIdentity
                          domain={displayDomain}
                          siteToken={r.siteToken}
                          name={r.name}
                          grade={r.grade}
                          score={r.score}
                          verifLevel={r.verif_level}
                          hasCaveatGroups={r.has_caveat_groups === 1}
                        />
                      </td>

                      {/* Monthly / Per-Call Main Price */}
                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {isFree ? (
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[16px] font-bold text-emerald-600 dark:text-emerald-400">¥0 免费</span>
                              <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                0 元可用
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-emerald-700/80 dark:text-emerald-300/80">
                              免费福利渠道
                            </div>
                          </div>
                        ) : r.kind === "call" && r.monthly_cny == null ? (
                          <div>
                            <div className="text-[15.5px] font-bold text-indigo-600 dark:text-indigo-400">
                              {fmtMoney(r.call_cny)}
                              <span className="text-[12px] font-normal text-slate-500">/次</span>
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">按次固定扣费</div>
                          </div>
                        ) : (
                          <div>
                            <div className="flex items-baseline gap-1.5">
                              <span className="text-[16px] font-bold text-rose-600 dark:text-rose-400">
                                <span className="mr-0.5 text-[12px] font-normal text-slate-500">月估</span>
                                {fmtMoney(r.monthly_cny)}
                              </span>
                              {cappedSavings != null && (
                                <span className="rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                  省 {cappedSavings}%
                                </span>
                              )}
                              {r.savings_pct != null && r.savings_pct < 0 && (
                                <span className="rounded-md bg-rose-50 px-1.5 py-0.5 text-[11px] font-medium text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                                  高 {Math.abs(Math.round(r.savings_pct))}%
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 text-[11.5px] text-slate-500 dark:text-slate-400">
                              {tenBudget ? tenBudget.replace("¥10约用", "¥10 约用 ") : "按实际用量扣费"}
                            </div>
                          </div>
                        )}
                      </td>

                      {/* Unit Breakdown: Input / Output / Cache / Per-Call + Group & Lane */}
                      <td className="px-3 py-3.5 whitespace-nowrap tnum">
                        {r.kind === "call" ? (
                          <div className="text-[12.5px] font-medium text-slate-700 dark:text-slate-200">
                            按次单价：<span className="font-bold text-indigo-600 dark:text-indigo-400">{fmtMoney(r.call_cny)} / 次</span>
                            {(r.input_cny != null || r.output_cny != null) && (
                              <span className="ml-2 text-xs text-slate-400">
                                （输入 {fmtMoney(r.input_cny)} / 输出 {fmtMoney(r.output_cny)}）
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]">
                            <span className="text-slate-600 dark:text-slate-300">
                              输入 <strong className="text-slate-900 dark:text-white">{fmtMoney(r.input_cny)}</strong>
                            </span>
                            <span className="text-slate-600 dark:text-slate-300">
                              输出 <strong className="text-slate-900 dark:text-white">{fmtMoney(r.output_cny)}</strong>
                            </span>
                            <span className="text-slate-500 dark:text-slate-400">
                              缓存{" "}
                              <strong className={r.cache_cny != null ? "text-emerald-700 dark:text-emerald-400" : "font-normal text-slate-400"}>
                                {r.cache_cny != null ? fmtMoney(r.cache_cny) : "—"}
                              </strong>
                            </span>
                            {r.call_cny != null && (
                              <span className="text-indigo-600 dark:text-indigo-400">
                                按次 <strong>{fmtMoney(r.call_cny)}/次</strong>
                              </span>
                            )}
                          </div>
                        )}

                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            分组: {r.group_name || "default"}
                          </span>
                          <span className={`rounded px-1.5 py-0.5 font-medium ${lb.cls}`}>{lb.label}</span>
                          <span className="rounded bg-blue-50/70 px-1.5 py-0.5 font-medium text-blue-700 dark:bg-blue-950/50 dark:text-blue-300">
                            {r.kind === "call" ? "按次计费" : "按量 Token"}
                          </span>
                        </div>
                      </td>

                      <td className="px-3 py-3.5 whitespace-nowrap">
                        <StabilityMeter
                          uptime30d={r.uptime_30d}
                          medianMs={r.median_ms}
                          hbStrip={r.hb_strip}
                          verifLevel={r.verif_level}
                        />
                      </td>

                      <td className="hidden lg:table-cell px-3 py-3.5 text-xs text-slate-500 tnum">
                        {r.traffic_rank ? fmtRank(r.traffic_rank) : fmtAgeShort(r.domain_age_days)}
                      </td>

                      <td className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => appStore.toggleCompare(siteId)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors ${
                              inCompare
                                ? "border-blue-600 bg-blue-600 text-white"
                                : "border-slate-200 bg-white text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                            }`}
                            title={inCompare ? "从横评篮移除" : "加入多站对比"}
                          >
                            {inCompare ? <Check className="h-3 w-3" /> : <Scale className="h-3 w-3" />}
                            对比
                          </button>
                          <button
                            type="button"
                            onClick={() => appStore.openMiniBrowser(siteId, r.name)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 text-xs font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                          >
                            <ExternalLink className="h-3 w-3" /> 开窗
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!isPaginationLimit && pagination.totalPages > 1 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 <strong className="text-slate-800 dark:text-slate-200">{pagination.page}</strong> /{" "}
              {pagination.totalPages} 页 · 共{" "}
              <strong className="text-slate-800 dark:text-slate-200">{pagination.total.toLocaleString("zh-CN")}</strong>{" "}
              条报价
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= pagination.totalPages}
                onClick={() => setPage((p) => Math.min(pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-3 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Model Buying Checklist & Pitfall-Avoidance FAQ Card */}
      <section
        aria-label="选购要点与常见避坑 FAQ"
        className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
          <button
            type="button"
            onClick={() => setGuideOpen((prev) => !prev)}
            aria-expanded={guideOpen}
            className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600 dark:bg-blue-950/70 dark:text-blue-300">
              <BookOpen className="h-4 w-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                  {friendlyTitle} 选购要点与常见避坑 FAQ
                </h2>
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  {buyingGuide.protocolBadge}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">{buyingGuide.summary}</p>
            </div>
            <span className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800">
              {guideOpen ? (
                <>
                  收起 <ChevronUp className="h-3.5 w-3.5" />
                </>
              ) : (
                <>
                  展开指南 <ChevronDown className="h-3.5 w-3.5" />
                </>
              )}
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => appStore.openConfigGenerator({ model: model.canonical })}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl bg-blue-600 px-3.5 py-2 text-xs font-bold text-white shadow-2xs transition-colors hover:bg-blue-700"
              title="一键生成 Claude Code / Codex / Cursor / Cherry Studio 客户端配置"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" />
              <span>⚡ 一键配客户端</span>
            </button>
            <Link
              href="/verify"
              className="inline-flex items-center gap-1 whitespace-nowrap rounded-xl border border-slate-200 bg-slate-50/80 px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:text-blue-300"
            >
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
              深度测 Key 验真
            </Link>
          </div>
        </div>

        {guideOpen && (
          <div className="border-t border-slate-100 px-5 py-4 dark:border-slate-800">
            <p className="mb-4 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{buyingGuide.summary}</p>

            <div className="grid gap-4 lg:grid-cols-2">
              {/* Left Column: Checklist + Low-Price Pitfalls */}
              <div className="space-y-3">
                <div className="rounded-xl border border-slate-200/80 bg-slate-50/60 p-3.5 dark:border-slate-800 dark:bg-slate-950/40">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                    <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    核心选站核验清单
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                    {buyingGuide.checklist.map((item, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-amber-200/75 bg-amber-50/50 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/25">
                  <h3 className="flex items-center gap-1.5 text-xs font-bold text-amber-900 dark:text-amber-200">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
                    常见低价套路与避坑提醒
                  </h3>
                  <ul className="mt-2 space-y-1.5 text-xs leading-relaxed text-amber-900/85 dark:text-amber-200/85">
                    {buyingGuide.pitfalls.map((item, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* Right Column: High-Frequency Developer FAQs + Action Loop */}
              <div className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-slate-50/40 p-3.5 dark:border-slate-800 dark:bg-slate-950/30">
                <div>
                  <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-800 dark:text-slate-100">
                    <HelpCircle className="h-3.5 w-3.5 text-blue-600 dark:text-blue-400" />
                    开发者常见避坑问答（FAQ）
                  </h3>
                  <div className="mt-2.5 space-y-2.5">
                    {buyingGuide.faqs.map((faq, idx) => (
                      <div
                        key={idx}
                        className="rounded-lg border border-slate-200/70 bg-white p-3 dark:border-slate-800 dark:bg-slate-900"
                      >
                        <div className="text-xs font-bold text-slate-800 dark:text-slate-100">Q：{faq.q}</div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{faq.a}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 pt-3 text-xs dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400">
                    选好渠道拿 Key 后，直接生成零手误终端 / IDE 配置：
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href="/compare"
                      className="inline-flex items-center gap-1 font-semibold text-slate-600 hover:text-blue-600 dark:text-slate-300 dark:hover:text-blue-400"
                    >
                      <Scale className="h-3.5 w-3.5" /> 多站并排 PK
                    </Link>
                    <button
                      type="button"
                      onClick={() => appStore.openConfigGenerator({ model: model.canonical })}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-2.5 py-1.5 font-bold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                    >
                      ⚡ 一键配客户端（{model.canonical}）
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
