import { fmtMoney, monthlyEstimateCny } from "@relay/shared";

/**
 * Top 20 high-search-volume & flagship model slugs prioritized in sitemap.xml
 * and backed by bespoke 1,000+ Chinese-character buying & pitfall-avoidance guides.
 */
export const TOP_SEO_MODEL_SLUGS = [
  "deepseek-v4.1-flash",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
  "claude-haiku-5-5",
  "claude-fable-5-2",
  "gpt-6-astra",
  "gpt-6.1-sol",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-5.4",
  "gpt-4o-mini",
  "gemini-4-carbon",
  "gemini-4-hydrogen",
  "gemini-4-neon",
  "gemini-2.5-pro",
  "glm-5.3",
  "kimi-k3",
  "minimax-m3",
  "qwen-3-max",
  "deepseek-v4-pro",
] as const;

export type TopSeoModelSlug = (typeof TOP_SEO_MODEL_SLUGS)[number];

const TOP_SEO_SLUG_SET = new Set<string>(TOP_SEO_MODEL_SLUGS);

export interface ModelGuideFaq {
  q: string;
  a: string;
}

/**
 * Strictly compliant live model statistics allowed in public SEO & JSON-LD.
 * Intentionally excludes `cheapest_monthly_cny`, `cheapest_domain`, and `recommended_domain`
 * so shielded domains and sub-floor prices can never leak into SSR HTML or structured data.
 */
export interface ModelGuideLiveStats {
  canonical?: string | null;
  displayName?: string | null;
  family?: string | null;
  stationCount?: number | null;
  medianMonthlyCny?: number | null;
  officialInCny?: number | null;
  officialOutCny?: number | null;
  officialCacheCny?: number | null;
}

export interface ModelBuyingGuide {
  slug: string;
  isTopSeoModel: boolean;
  canonical: string;
  displayName: string;
  family: string;
  brandName: string;
  protocolHint: string;
  category: "text" | "image" | "video";
  pricingBasis: "token" | "per_call";
  monthlyReferenceEnabled: boolean;
  titleTag: string;
  metaDescription: string;
  leadSummary: string;
  useCases: string[];
  buyingChecklist: string[];
  pitfalls: string[];
  faqs: ModelGuideFaq[];
  statsSummary: {
    stationCount: number | null;
    medianMonthlyCny: number | null;
    officialInCny: number | null;
    officialOutCny: number | null;
    officialCacheCny: number | null;
    officialMonthlyCny: number | null;
  };
}

interface RawModelGuideSpec {
  canonical: string;
  displayName: string;
  family: string;
  brandName: string;
  protocolHint: string;
  category?: "text" | "image" | "video";
  pricingBasis?: "token" | "per_call";
  /** Legacy guides keep the pinned reference figure; new 2026 guides are unit-price only. */
  monthlyReferenceEnabled?: boolean;
  refOfficialInCny: number;
  refOfficialOutCny: number;
  refOfficialCacheCny: number;
  titleHeadline: string;
  leadSummary: string;
  useCases: string[];
  buyingChecklist: string[];
  pitfalls: string[];
  faqs: ModelGuideFaq[];
}

export function escapeGuideHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Serializes JSON-LD safely for embedding inside `<script type="application/ld+json">`
 * without allowing `</script>` or HTML angle-bracket breakout XSS.
 */
export function serializeJsonLd(payload: unknown): string {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

const FAMILY_META: Record<
  string,
  {
    brandName: string;
    protocolHint: string;
    refIn: number;
    refOut: number;
    refCache: number;
  }
> = {
  deepseek: {
    brandName: "DeepSeek",
    protocolHint: "OpenAI 兼容接口（/v1/chat/completions 与 /v1/responses）",
    refIn: 2,
    refOut: 8,
    refCache: 0.2,
  },
  claude: {
    brandName: "Anthropic",
    protocolHint: "Anthropic 原生 /v1/messages 及 OpenAI 兼容转发",
    refIn: 13.34,
    refOut: 66.7,
    refCache: 0.667,
  },
  gpt: {
    brandName: "OpenAI",
    protocolHint: "OpenAI 原生 /v1/responses 与 /v1/chat/completions",
    refIn: 13.34,
    refOut: 66.7,
    refCache: 0.667,
  },
  gemini: {
    brandName: "Google Gemini",
    protocolHint: "Gemini 原生 /v1beta 与 OpenAI 兼容接口",
    refIn: 10,
    refOut: 50,
    refCache: 0.5,
  },
  glm: {
    brandName: "智谱清言 (Zhipu GLM)",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 接口",
    refIn: 8,
    refOut: 28,
    refCache: 2,
  },
  kimi: {
    brandName: "月之暗面 (Moonshot Kimi)",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 接口（含自动上下文缓存）",
    refIn: 20,
    refOut: 100,
    refCache: 2,
  },
  minimax: {
    brandName: "MiniMax",
    protocolHint: "OpenAI 兼容与 Anthropic 兼容双协议接口",
    refIn: 2.1,
    refOut: 8.4,
    refCache: 0.42,
  },
  qwen: {
    brandName: "阿里云通义千问 (Alibaba Qwen)",
    protocolHint: "DashScope OpenAI 兼容 /v1/chat/completions 接口",
    refIn: 8,
    refOut: 32,
    refCache: 0.8,
  },
  grok: {
    brandName: "xAI Grok",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 与 /v1/responses",
    refIn: 13.34,
    refOut: 66.7,
    refCache: 1.334,
  },
};

const TOP_MODEL_SPECS: Record<TopSeoModelSlug, RawModelGuideSpec> = {
  "deepseek-v4.1-flash": {
    canonical: "deepseek-v4.1-flash",
    displayName: "DeepSeek V4.1 Flash",
    family: "deepseek",
    brandName: "DeepSeek",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 与 /v1/responses（多工具编排优先 Responses）",
    refOfficialInCny: 1,
    refOfficialOutCny: 4,
    refOfficialCacheCny: 0.02,
    titleHeadline: "DeepSeek V4.1 Flash API 中转比价与按量选站避坑指南",
    leadSummary:
      "DeepSeek V4.1 Flash 是目前国内研发团队日常编码补全、高并发批处理清洗、RAG 检索改写与 Agent 子任务分发使用频率最高的主力高性价比模型。由于单次调用成本极低、上下文前缀缓存折扣力度大，挑选该模型中转渠道的核心矛盾早已不在表面标价，而在于上游是否完整保留缓存命中计费、带工具调用时是否静默丢弃函数参数，以及充值额度是否执行真实 1:1 人民币口径。",
    useCases: [
      "IDE 实时代码补全与单文件重构：在 Cursor、Windsurf 或自建插件中承担高频次低延迟改写，要求首字响应时间稳定控制在 600 毫秒以内。",
      "高并发知识库 RAG 与结构化字段抽取：每日百万至千万级 Token 批量解析合同、财报与日志，高度依赖系统提示词前缀的缓存命中单价。",
      "多步 Agent 工作流中的子任务执行层：配合工具调用完成路由分发、网页摘要和 SQL 初稿生成，需要上游严格透传 tool_calls 结构。",
      "中小型产品客服与站内智能搜索底座：面向终端用户提供持续流式问答，对晚高峰 20:00 至 23:00 的在线率与排队抖动极为敏感。",
    ],
    buyingChecklist: [
      "核对真实人民币 1:1 计费与闲时高峰档位：优先选择直接按人民币明码标价的常规按量分组，确认站内倍率没有通过虚高充值汇率暗中放大，并留意是否区分空闲与高峰价格。",
      "实测 Prompt Cache 缓存读取单价：连续发送两次相同长系统提示词请求，检查返回账单中的 cached_tokens 是否独立按缓存低价结算，未透传缓存的渠道在多轮会话下实际开销会贵出数倍。",
      "验证带工具调用协议兼容性：部分上游在传统 Chat 接口并发高负载时偶发返回 stop 且吞掉函数调用，生产级 Agent 建议优选已开启 Chat 转 Responses 兼容或通过深度 Tool 探针实测的站点。",
      "区分纯文本免费福利别名与正式生产分组：不少站点提供带 -free 后缀的体验通道，这类通道通常设有纯文本门禁，历史会话一旦混入图片附件就会连续报错，正式业务务必绑定按量常规组。",
    ],
    pitfalls: [
      "充值汇率戏法：表面宣称极低分组倍率，但充值页把 1 额度定价为 2 至 3 元人民币，折算真实每百万 Token 实付反而高于官网直连。",
      "短请求最低扣费取整放大：部分配置粗糙的网关对每次极短分类请求按高额整数额度向上取整，导致几百 Token 的微服务调用实际单价飙升。",
      "静默吞工具与截断长输出：低质聚合源在工具列表较长时直接忽略 tools 字段返回纯文本闲聊，导致下游自动化流水线解析失败。",
    ],
    faqs: [
      {
        q: "DeepSeek V4.1 Flash 走中转站比直连官方 API 主要能解决什么痛点？",
        a: "除了集中管理多模型账单与部分渠道的批量采购折扣外，优质聚合中转站能在单一上游源站偶发拥塞时做多线热备切换，并同时在同一把或同站密钥下配套调用 Claude、GPT 与 Gemini 模型，省去多平台分别充值与维护多套 SDK 的工程负担。",
      },
      {
        q: "为什么我的 Agent 调用 DeepSeek V4.1 Flash 时偶尔返回空白或没有触发工具？",
        a: "这通常源于部分上游供应商的 /v1/chat/completions 适配层在处理复杂函数 Schema 时存在随机吞掉 tool_calls 的缺陷。建议优先改用 /v1/responses 协议，或在 RelayPrice 的一键测 Key 抽屉中运行深度 Tool Calling 探针提前排查。",
      },
      {
        q: "使用免费福利分组时为什么聊到一半突然提示不支持图片或媒体附件？",
        a: "多数站点的免费福利别名启用了严格的纯文本防滥用门禁，只要历史消息数组或结构化工具输出里残留了早期截图或 Base64 图像，整轮请求都会被拦截。新建纯文本会话或切换到常规按量分组即可立即恢复。",
      },
      {
        q: "评估 DeepSeek V4.1 Flash 的月度真实预算时应该看哪个指标？",
        a: "不要只看单次未缓存输入标价，应重点结合全网中位月费与缓存单价。代码助手与知识库问答通常有 50% 以上的输入可命中前缀缓存，支持缓存计费的正规渠道能显著压低月度总支出。",
      },
    ],
  },

  "claude-sonnet-5-5": {
    canonical: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    family: "claude",
    brandName: "Anthropic",
    protocolHint: "Claude Code 强烈建议原生 Anthropic /v1/messages 协议（保留 ephemeral 缓存）",
    refOfficialInCny: 13.34,
    refOfficialOutCny: 66.7,
    refOfficialCacheCny: 0.667,
    titleHeadline: "Claude Sonnet 5.5 API 中转比价与 Claude Code 选站避坑指南",
    leadSummary:
      "Claude Sonnet 5.5 是当前全球工程师在 Claude Code、Cursor、Cline 与 Roo Code 中进行跨文件重构、复杂状态调试与自动化测试修复的绝对主力模型。在多轮 Agent 编码场景下，单次任务往往连续触发二三十轮工具读写，上下文迅速累积到十万 Token 以上；中转站是否原生支持 Anthropic /v1/messages 协议与缓存读取计费，直接决定了你的日均消耗是十几元还是上百元。",
    useCases: [
      "Claude Code 终端全自动软件工程：自主检索代码库、编辑多个模块、执行单元测试并根据报错迭代修复，极度依赖多轮工具调用稳定性与高缓存命中率。",
      "Cursor 与 VS Code 插件大型重构：同时理解数十个前后端 TypeScript 或 Python 文件的依赖关系，输出零省略的完整补丁代码。",
      "高可靠企业级 Agent 编排核心：处理包含十余个复杂 JSON Schema 工具定义的业务指令，要求严格遵守参数类型且绝不臆造字段。",
      "复杂前端组件与数据可视化一次成型：根据自然语言需求或界面草图直接生成结构严谨、交互完整的可运行组件代码。",
    ],
    buyingChecklist: [
      "必须确认原生 /v1/messages 与 Prompt Cache 生效：Claude Code 依赖 cache_control 标记实现高达 90% 的历史上下文读取折扣；若中转站经过劣质 OpenAI 格式二次转译丢失缓存头，每一轮对话都会按全额未缓存输入重复扣费。",
      "区分企业按量直连渠道与逆向订阅号池：低价逆向个人订阅号池在下午与晚间高峰极易触发 429 限流、流式输出中途断流或长上下文被强制截断，主力开发建议选用明确标注按量直连的常规分组。",
      "留意 200K 超长上下文阶梯计价规则：当大型仓库会话超过 200K Token 阈值时，上游基础输入与输出单价通常会阶梯上浮，选站时应核对价格页是否透明公示长上下文档位。",
      "用深度探针核验真实返回模型防掺水：个别不良站点在负载高时把部分请求静默路由至低成本 Haiku 或轻量国产模型顶替，接入前应做指令遵循与缓存命中双重抽检。",
    ],
    pitfalls: [
      "无缓存伪低价陷阱：输入标价看似比同行便宜三成，但完全不结算 cache_read_input_tokens，在 Claude Code 连续编码一小时的实际扣费反而贵出三到五倍。",
      "分组倍率叠加迷雾：部分旧版站点前端模型广场未按所选分组动态重算单价，导致页面看到的展示价与实际 API Key 扣费账单不一致，充值前应先小额实测核对逐笔日志。",
      "流式工具调用 JSON 拼接残缺：非原生协议转换网关在长代码补丁通过 tool_use 流式输出时偶发丢失尾部括号，引发客户端反复重试白白消耗额度。",
    ],
    faqs: [
      {
        q: "在 Claude Code 中使用 Claude Sonnet 5.5 为什么一定要看缓存读取价格？",
        a: "Claude Code 每执行一步终端命令或文件读取都会把完整历史会话重新发给模型，其中 80% 至 95% 属于重复前缀。原生支持缓存读取的渠道这部分仅按约十分之一计费；一旦缓存失效，账单会在半小时内迅速膨胀。",
      },
      {
        q: "中转站的按量常规分组和周卡、日卡订阅分组该如何选择？",
        a: "如果你有突发高并发需求或同时开启多个终端并行跑任务，按量常规分组独立放行、不受滑动窗口额度排队限制；若每天编码时长固定且能接受超额后阶梯降速排队，合规订阅分组的月度封顶预期更可控，但切勿混用把按量 Key 误绑到限速分组。",
      },
      {
        q: "如何快速判断一家中转站的 Claude Sonnet 5.5 有没有降智或偷换模型？",
        a: "打开本站的一键测 Key 验真工具，切换到 Anthropic 协议运行深度四项体检，同时观察首字延迟、tool_use 触发准确度、第二次请求的 cache_read_input_tokens 数值以及严格算术 JSON 抽检结果即可一目了然。",
      },
      {
        q: "全网中位月费是按什么开发强度估算出来的？",
        a: "RelayPrice 统一按照每日 50 轮典型交互、包含 50% 提示词缓存命中的标准化月度 Token 模型折算人民币月费，抹平了不同站点五花八门的倍率与充值汇率差异，方便横向公平对比。",
      },
    ],
  },

  "claude-opus-5-5": {
    canonical: "claude-opus-5-5",
    displayName: "Claude Opus 5.5",
    family: "claude",
    brandName: "Anthropic",
    protocolHint: "Anthropic 原生 /v1/messages（建议调高客户端首包超时至 60 秒以上）",
    refOfficialInCny: 26.68,
    refOfficialOutCny: 133.4,
    refOfficialCacheCny: 1.334,
    titleHeadline: "Claude Opus 5.5 API 中转比价与深度架构推理选站指南",
    leadSummary:
      "Claude Opus 5.5 代表了 Anthropic 体系内最高水准的复杂系统架构推演、疑难并发故障根因定位与商业安全红队审计能力。由于其官方输入与输出单价约为 Sonnet 5.5 的两倍、Haiku 5.5 的四十倍，工程团队采购 Opus 5.5 中转通道时最忌盲目贪图违背成本常识的超低折扣，核心关键在于确保百分之百原装满血推理、杜绝以 Sonnet 冒充 Opus 赚取差价。",
    useCases: [
      "大型分布式系统架构评审与重构方案设计：一次性消化跨模块核心源码与业务约束，识别隐蔽的数据竞态、事务边界漏洞与扩展瓶颈。",
      "高难度疑难 Bug 终极攻坚：在常规主力模型反复修改仍无法通过测试时，交由 Opus 5.5 进行深层调用链推演并给出最小无副作用补丁。",
      "多 Agent 协同系统的顶层规划器（Coordinator）：负责拆解复杂任务边界、制定验收准则与审查子 Agent 提交物，把控全局工程质量。",
      "深度商业方案、合规合同与技术白皮书撰写：产出逻辑严密、行文自然克制且无模板化套话的高质量专业长文。",
    ],
    buyingChecklist: [
      "严防以次充好顶包冒充：Opus 5.5 与 Sonnet 5.5 存在显著采购价差，选站时务必优先筛选带有 L2+ 或 L4+ 持续真伪抽检认证、30 天在线率在 98% 以上的高信誉主力站。",
      "检查网关首包等待超时上限：Opus 5.5 在处理数十万字上下文或深度思考任务时，首字返回耗时可能达到 15 至 45 秒；若中转站前置 CDN 设置了过短的 30 秒源站超时，会频繁出现 504 断流。",
      "搭配主从模型路由控制成本：在 Claude Code 或自研框架中将顶层规划设为 Opus 5.5、文件检索子任务设为 Haiku 5.5、常规代码落盘设为 Sonnet 5.5，并确认同一中转站同时稳定供应这三款型号。",
      "核查失败请求退款与预扣结算机制：高单价模型单次请求预扣额度较大，正规 New API 网关应具备完善的上游报错自动退回预扣额度机制，确保 5xx 故障净扣费为零。",
    ],
    pitfalls: [
      "Sonnet 映射冒充 Opus：不法低价渠道通过后台 model_mapping 将 claude-opus-5-5 偷偷指向 Sonnet 甚至其他模型，普通闲聊难以察觉，但面对高复杂度逻辑题立刻露馅。",
      "超时断流仍扣预扣款：部分老旧魔改网关在客户端等待超时断开或上游 504 时未正确配对结算退款，导致昂贵请求既没拿到结果又损失余额。",
      "思考预算参数被静默剥离：部分非标准转换层会丢弃扩展思考相关配置字段，使模型退化为普通快速作答模式，丧失采购 Opus 的核心价值。",
    ],
    faqs: [
      {
        q: "日常写代码有必要全程开着 Claude Opus 5.5 吗？",
        a: "通常没有必要。最经济的工程实践是在架构设计、方案评审和卡壳难题上调用 Opus 5.5 定调，定稿后的批量文件修改与常规单元测试交回 Sonnet 5.5 执行，综合开销可降低一半以上而核心质量不打折。",
      },
      {
        q: "为什么调用 Claude Opus 5.5 时偶尔会遇到 504 Gateway Timeout？",
        a: "Opus 5.5 在长输入预填充和深度推理阶段耗时较长，如果中转站套用了默认超时较短的 CDN 边缘代理，源站尚未吐出首个 Token 就会被边缘节点掐断。更换直连高稳线路或开启流式心跳保活即可规避。",
      },
      {
        q: "如何核实中转站的 Claude Opus 5.5 扣费账单是否透明？",
        a: "建议用一段固定 Token 长度的测试请求记录接口返回的 input_tokens、output_tokens 与 cache_read_input_tokens，与后台消费日志的扣费差分交叉验算，确认与站点公开的人民币单价严丝合缝。",
      },
    ],
  },

  "claude-haiku-5-5": {
    canonical: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    family: "claude",
    brandName: "Anthropic",
    protocolHint: "Anthropic /v1/messages 与 OpenAI /v1/chat/completions 双协议低延迟直通",
    refOfficialInCny: 0.667,
    refOfficialOutCny: 3.335,
    refOfficialCacheCny: 0.0667,
    titleHeadline: "Claude Haiku 5.5 API 中转比价与低延迟子任务选站指南",
    leadSummary:
      "Claude Haiku 5.5 是 Anthropic 家族专为毫秒级首字响应与超高吞吐量设计的轻量级主力模型。在 Claude Code 等现代开发工具链中，Haiku 5.5 承担了大量后台代码搜索过滤、文件目录摘要、提交说明生成与意图路由工作；选站时除了比对单价，更要重点考察首字响应延迟（TTFT）以及小额高频请求是否存在最低扣费取整损耗。",
    useCases: [
      "Claude Code 后台探索子 Agent（Explore Subagent）：并发扫描数十个源码目录提取符号定义与调用关系，要求并发配额宽裕且极速返回。",
      "实时对话意图分类与安全风控前置网关：在主模型执行前花几百毫秒完成用户意图打标、敏感词过滤与参数预校验。",
      "Git Commit 摘要、PR 变更说明与文档目录自动生成：高频短文本生成任务，追求稳定的格式遵循与低廉的长期运行成本。",
      "高并发浏览器插件划词翻译与网页核心观点速览：面向海量日常交互请求，要求晚高峰流式吐字顺滑无卡顿。",
    ],
    buyingChecklist: [
      "优先按出字速度与中位延迟筛选：采购 Haiku 5.5 的首要目的是快，建议在比价表切换按出字速度排序，优选首字延迟在 350 至 600 毫秒以内且近 30 天在线率达标的渠道。",
      "切勿把 Sonnet 或 Opus 当作同价备用回退：在自建负载均衡路由中配置 Haiku 5.5 备用站时，必须严格锁定同型号备用，绝不能跨型号回退至单价贵出 20 至 40 倍的旗舰模型。",
      "测试极短请求的实际扣费粒度：发送一条 100 Token 的短指令查验后台扣费日志，确认网关按真实浮点精度或合理最小单位计费，没有被粗暴的最低整数额度放大成本。",
      "确认与主力 Sonnet 同站同 Key 覆盖：Claude Code 默认使用同一套凭证同时请求旗舰模型与 Haiku 辅助模型，务必核实目标分组的模型白名单同时收录了这两款型号。",
    ],
    pitfalls: [
      "单模型白名单遗漏引发后台报错：部分特惠分组或限定 Key 只放行了 Sonnet 却漏加 Haiku 5.5，导致客户端主对话看似正常但后台文件检索与标题生成频繁报 403 无可用渠道。",
      "高并发 RPM 阈值过严：个别低价站虽然标价便宜，但对轻量模型同样施加每分钟寥寥数次的严苛并发锁，子 Agent 并行扫描代码时瞬间成片触发 429。",
      "按次计费套用在短文本上反被薅：Haiku 按量调用单次往往不到一厘钱，若误选按次固定扣费渠道，成本会莫名翻上几十倍。",
    ],
    faqs: [
      {
        q: "为什么我配置好 Claude Code 后主对话能用，但扫描项目时偶发报 claude-haiku-5-5 无权限？",
        a: "这是因为 Claude Code 内部会自动调用 Haiku 模型执行快速检索与摘要。请检查你在中转站创建的令牌是否勾选了模型限制白名单，或当前绑定的分组是否完整收录了 claude-haiku-5-5。",
      },
      {
        q: "Claude Haiku 5.5 和 GPT-4o mini、DeepSeek V4.1 Flash 相比适合什么场景？",
        a: "如果你的工具链基于 Anthropic 原生协议、依赖与 Sonnet 高度一致的提示词风格和 tool_use 行为，Haiku 5.5 是零迁移成本的最佳搭档；而纯独立批处理清洗则可与 DeepSeek V4.1 Flash 对比实测单价。",
      },
      {
        q: "选购 Haiku 5.5 中转站时需要关注缓存价格吗？",
        a: "依然值得关注。虽然 Haiku 基础单价已经很低，但在多轮共享长系统指令的分类流水线中，高达九折的缓存读取优惠能进一步把大规模生产调用的边际成本压到极致。",
      },
    ],
  },

  "claude-fable-5-2": {
    canonical: "claude-fable-5-2",
    displayName: "Claude Fable 5.2",
    family: "claude",
    brandName: "Anthropic",
    protocolHint: "Anthropic /v1/messages 及兼容接口（注意上游对非默认 temperature 参数的校验约束）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 53.36,
    refOfficialOutCny: 266.8,
    refOfficialCacheCny: 1.334,
    titleHeadline: "Claude Fable 5.2 API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "Claude Fable 5.2 是面向高水准文学叙事、深度母语级本地化润色、细腻情感交互与长篇非虚构写作场景的特化高端模型。由于其单百万输出 Token 官方定价处于行业顶峰，且全网具备真实稳定上游供货能力的渠道远少于常规 Sonnet 模型，选购时必须核实渠道的独立供货状态、采样参数兼容性与分组实际计费口径。",
    useCases: [
      "出版级长篇小说、剧本台词与世界观设定创作：具备极强的角色语气一致性与去模板化表达能力，大幅减少生硬的机器翻译腔。",
      "跨国品牌文案与游戏剧情深度本地化：精准拿捏中英日多语种文化语境差异，输出自然地道的本土化营销与叙事文本。",
      "高端定制化拟人陪伴与高情商沟通顾问：在复杂情绪共情与长记忆对话中保持细腻克制、有层次感的回应品质。",
      "深度专栏文章编辑与去 AI 痕迹精修：保留原作者观点立场与事实边界的同时，消除空洞排比与机械过渡句。",
    ],
    buyingChecklist: [
      "实测采样参数边界与报错透明度：部分真实 Fable 5.2 上游源站强制锁定默认采样策略，传入非默认 temperature 会明确返回 HTTP 400；规范的中转站会如实透传参数约束，而非静默假装支持却在后台偷换其他模型。",
      "仔细核对分组隔离计费与实际倍率：由于该型号采购成本高昂，不少站点会将其放入独立默认组或按实际采购价原价直供，不再叠加普通分组折扣，下单前务必在价格页切换对应分组查看真实人民币单价。",
      "优先测试长文本流式不断流能力：单次生成四千至八千字长文耗时较久，需确认中转网关在持续 60 至 120 秒的流式输出中不会中途掐断连接。",
      "核对缓存读取配置与真实账单：长篇创作常携带数万字设定集与前文提纲，支持缓存读取计费的渠道能把每章续写的设定输入成本削减九成以上。",
    ],
    pitfalls: [
      "假货重灾区低价诱饵：任何将 Claude Fable 5.2 标出几分钱白菜价且不限量的陌生小站极高概率是用低成本模型伪装，只需测试非默认参数行为与长文文风质感即可识破。",
      "旧版价格广场显示串价：个别中转站后台已更新型号独立定价，但网页前端未按分组隔离取价而误显低倍率折扣价，务必以小额调用后的消费明细实扣为准。",
      "忽视输出单价权重：文学创作的输出字数占比远高于检索问答，比价时应重点盯紧每百万输出 Token 单价而非仅看输入价。",
    ],
    faqs: [
      {
        q: "调用 Claude Fable 5.2 时为什么设置自定义 temperature=0.8 会返回 400 错误？",
        a: "部分真实供货上游对该型号采用固定采样配置，显式携带非默认 temperature 参数会被源站直接拒绝。遇到此提示恰恰说明上游校验真实存在，只需在客户端移除自定义 temperature 参数改用默认请求即可正常生成。",
      },
      {
        q: "Claude Fable 5.2 适合用来写代码或跑自动化脚本吗？",
        a: "不建议。它的核心溢价集中在语言质感、叙事张力与人文语境把控上，输出单价约为 Sonnet 5.5 的四倍；软件工程与工具编排任务直接使用 Sonnet 5.5 或 Opus 5.5 既更擅长也划算得多。",
      },
      {
        q: "如何判断一家中转站的 Claude Fable 5.2 稳不稳、值不值得长期充值？",
        a: "先看 30 天在线率与首字延迟分位是否持续稳定，再用长文续写和非默认 temperature 行为做验真防跑路抽检，确认返回模型标识、缓存读取计费与公开单价一致；首次合作坚持小额按需试水，避免一次性大额预付。",
      },
      {
        q: "如何在长篇续写中大幅降低 Claude Fable 5.2 的使用成本？",
        a: "将人物小传、世界观设定与前情大纲固定在系统提示词或对话最前端，不频繁改动前缀字句，配合支持 Anthropic Prompt Cache 的合规中转站，后续每一轮续写都能享受极低的缓存命中读取价。",
      },
    ],
  },

  "gpt-6-astra": {
    canonical: "gpt-6-astra",
    displayName: "GPT-6 Astra",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "强烈推荐 OpenAI /v1/responses 原生接口（完整支持推理链状态与多工具循环）",
    refOfficialInCny: 66.7,
    refOfficialOutCny: 333.5,
    refOfficialCacheCny: 6.67,
    titleHeadline: "GPT-6 Astra API 中转比价与深度推理选站避坑指南",
    leadSummary:
      "GPT-6 Astra 是 OpenAI 第六代旗舰体系中主打深度多步逻辑推演、复杂数学算法证明与跨栈系统重构的顶级满血推理型号。由于其推理过程会产生大量按输出单价计费的内部思考 Token，且官方基础牌价高企，开发者在中转平台选站时必须摸清推理 Token 计费透明度、Responses 原生协议完整度以及不同倍率分组的真实线路差异。",
    useCases: [
      "Codex CLI 与全栈自主工程攻坚：处理涉及数据库迁移、后端并发锁与前端状态同步的高复杂度跨层特性开发与回归验证。",
      "核心算法优化与形式化边界验证：针对性能热点、密码学协议、量化策略或编译器转换逻辑进行严密推导与反例排查。",
      "大规模异构多源数据综合研判：结合代码解释器与多轮函数调用，对复杂财务报表、科研文献与工程监控指标做交叉归因分析。",
      "高价值企业级决策审批辅助引擎：在低容错业务环节承担规则核验与多约束条件求解，追求极高的单次推理准确率。",
    ],
    buyingChecklist: [
      "确认原生支持 /v1/responses 协议：GPT-6 系列在 Responses 接口下才能发挥完整的加密推理上下文传递与内置工具协同优势，仅支持老旧 Chat 接口拼接的网关会损失多轮推理连贯性。",
      "核查内部推理 Token（reasoning_tokens）计费透明性：深度思考消耗的推理 Token 按输出单价结算，选站前应通过实测确认 usage 明细完整回传 reasoning_tokens，不存在暗中虚增输出倍率的猫腻。",
      "认清分组定位与媒体模型隔离：正规中转站通常将满血 GPT 文本按量分组（如 0.15 倍率文本专组）与图片、周卡席位分组严格拆分，选购时确认目标分组为纯正文本按量主线而非混杂降级源。",
      "评估长思考首字等待稳定性：满血高强度推理经常需要 20 至 50 秒才输出首段正文，需挑选上游连接保活扎实、无 30 秒强制断连隐患的高分老站。",
    ],
    pitfalls: [
      "拿轻量 Sol 或旧版模型冒充 Astra：因两者价差高达五倍，不良低价渠道常将 gpt-6-astra 映射至轻量型号；用高难度算法构造题加上深度防降智探针即可快速甄别。",
      "周卡与按量 Key 限速串扰：部分综合站若未做好账号组与令牌组范围隔离，持有周卡的账号新建按量 Key 时可能误触发订阅滑动限速，选站与配 Key 时应确认按量令牌独立放行。",
      "忽略推理强度参数导致账单失控：未按任务难度合理设置 reasoning_effort，连简单格式化任务都触发满额深度思考，导致输出 Token 费用无谓激增。",
    ],
    faqs: [
      {
        q: "GPT-6 Astra 和 GPT-6.1 Sol / 6.2 Sol 在实际开发中该怎么搭配？",
        a: "Astra 是攻克硬核难题的重武器，单价高、思考深；Sol 系列则是兼顾速度与智商的日常主力，单价仅约为 Astra 的五分之一。将 85% 的日常编码与常规工具调用交给 Sol，把 15% 的架构设计与死胡同 Bug 留给 Astra 是最成熟的组合。",
      },
      {
        q: "为什么调用 GPT-6 Astra 时实际扣费比肉眼看到的回复字数多不少？",
        a: "因为深度推理模型在输出最终可见答案前，会在后台生成完整的内部思考链（reasoning_tokens），官方与中转行业标准均将其计入输出 Token 结算。你可以在响应的 completion_tokens_details 中查看具体思考消耗。",
      },
      {
        q: "如何在 Codex CLI 或 Cursor 中快速接入中转站的 GPT-6 Astra？",
        a: "可点击本页下方的一键配客户端按钮，填入所选中转站的 Base URL 与 API Key，即可直接导出适配 Codex config.toml 或客户端自定义模型的标准配置片段。",
      },
    ],
  },

  "gpt-6.1-sol": {
    canonical: "gpt-6.1-sol",
    displayName: "GPT-6.1 Sol",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI /v1/responses 与 /v1/chat/completions 双协议高速直连",
    refOfficialInCny: 13.34,
    refOfficialOutCny: 66.7,
    refOfficialCacheCny: 0.667,
    titleHeadline: "GPT-6.1 Sol API 中转比价与日常全栈开发选站指南",
    leadSummary:
      "GPT-6.1 Sol 是 OpenAI 第六代产品线中兼顾敏捷响应、多模态视觉理解与严谨工具编排的黄金均衡旗舰，也是目前全网近五千家中转站铺货最广的热门主力型号之一。相比昂贵的 Astra 重推理版本，GPT-6.1 Sol 将官方输入输出单价压低了八成，配合高比例自动前缀缓存，非常适合作为全天候日常主力开发与线上产品生产接口。",
    useCases: [
      "全栈 Web 与移动端日常特性开发：快速编写 TypeScript、Go、Rust 与 Python 业务代码，流式吐字轻快，交互等待感低。",
      "界面截图与设计稿视觉排错：直接上传报错弹窗、排版错位截图或原型草图，精准定位 CSS 布局与状态逻辑问题。",
      "严格 JSON Schema 结构化输出流水线：在电商商品治理、工单自动分派与知识图谱构建中稳定产出零格式错误的 JSON 数据。",
      "多工具并行调用的企业办公助手：在单轮响应内同时发起日历查询、数据库检索与文档摘要调用，衔接顺畅不丢参。",
    ],
    buyingChecklist: [
      "对比常规主力线与特惠低价线的稳定性差异：全网供应 GPT-6.1 Sol 的站点极多，线上生产业务应勾选仅纯常规站或只看已实测筛选，避开晚高峰频繁 502 的拼车特惠源。",
      "核验自动前缀缓存（cached_tokens）折扣：OpenAI 体系对超过 1024 Token 的重复前缀自动触发高额缓存减免，优质中转站会如实同步该缓存单价，显著降低多轮对话与固定长指令开销。",
      "检查多模态图片输入的兼容性与计费：若业务涉及界面识图或单据 OCR，需确认目标分组未剥离 image_url 内容块，且图片 Token 折算比例与官方标准一致。",
      "用本站多站对比篮并排核查 30 天在线率：将候选的 3 至 4 家高分站加入横评篮，同时比对月估成本、中位延迟与历史调价记录再拍板充值。",
    ],
    pitfalls: [
      "旧型号套壳改名：个别缺乏六代直连配额的小站通过映射旧版模型伪造 gpt-6.1-sol 目录，通过核查接口返回的 model 字段一致性与指令测试可有效排雷。",
      "虚假超低折扣跑路盘：显著背离市场合理中位成本且要求大额起充的新域名站点风险极高，遵循小额按需试水原则更为稳妥。",
      "不支持 Structured Outputs 严格模式：部分老旧二次转发程序在客户端传入 response_format 的 json_schema 字段时报 400 错误，接入前应先行验证。",
    ],
    faqs: [
      {
        q: "GPT-6.1 Sol 和 GPT-6.2 Sol 选哪一个更稳妥？",
        a: "GPT-6.1 Sol 铺货时间更长、几乎所有主流中转站和现有令牌白名单均已默认放行，生态兼容性极其成熟；若追求最新迭代的工具调用准确率且目标站已同步上架，可优先测试 GPT-6.2 Sol。",
      },
      {
        q: "GPT-6.1 Sol 的自动提示词缓存需要像 Claude 那样手动加标记吗？",
        a: "不需要手动添加标记。只要把固定不变的系统指令、工具定义和共享参考资料放在请求消息的最前面，长度达到触发阈值后上游会自动识别并按缓存读取单价结算。",
      },
      {
        q: "如何确保所选中转站在业务流量突增时不掉链子？",
        a: "建议主备双站配置：主用一家 L2+ 实测通过、30 天在线率 99% 以上的常规按量站，同时在本地加密 Key 仓库里储备一家独立上游线路的备用站，遇到上游波动可秒级切换。",
      },
    ],
  },

  "gpt-6.2-sol": {
    canonical: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI /v1/responses 与 /v1/chat/completions（注意核对现有 Key 模型白名单）",
    refOfficialInCny: 13.34,
    refOfficialOutCny: 66.7,
    refOfficialCacheCny: 0.667,
    titleHeadline: "GPT-6.2 Sol API 中转比价与新型号白名单接入避坑指南",
    leadSummary:
      "GPT-6.2 Sol 是 Sol 均衡旗舰系列的最新升级版本，在与 6.1 代保持同档亲民官方定价的前提下，显著强化了连续多步函数调用的抗干扰能力、长文件局部精确补丁生成质量以及前端自动化联调表现。由于属于近期高频上新型号，开发者在中转站接入时最常踩到的坑并非渠道无货，而是存量令牌白名单未同步或客户端静态目录未刷新。",
    useCases: [
      "自动化 CI 代码审查与合并冲突修复机器人：针对每次 Pull Request 精准输出行级审查意见与可直接应用的安全修复建议。",
      "Codex CLI 高频交互式编码与终端排障：快速读取构建报错、定位类型不匹配并连续调用本地编辑与测试命令闭环验证。",
      "复杂多轮工具链 Agent 生产服务：在十几轮连续外部 API 交互中保持极低的参数幻觉率与稳定的指令收敛速度。",
      "高吞吐技术文档翻译与 API SDK 跨语言移植：保持代码块、注释规范与术语表前后高度一致。",
    ],
    buyingChecklist: [
      "先查已有 API Key 的模型限制白名单：很多中转站后台渠道虽已上架 gpt-6.2-sol，但老用户早期创建的自用 Key 或周卡专属 Key 若开启了 model_limits 白名单，未手动勾选新型号前调用会直接报无可用模型。",
      "区分模型目录存在与真实生成验收通过：调用 /v1/models 能看到 gpt-6.2-sol 仅代表路由表已登记，正式切流前务必发起一次真实流式生成与工具调用请求确认上游通道畅通。",
      "核对返回响应中的真实 model 标识：确保网关未将 6.2 请求静默降级回退到 6.1 或更早版本，在深度测 Key 体检卡中可直接查看实际返回模型名。",
      "比对同站 6.1 与 6.2 分组倍率一致性：正规站点通常会维持两代 Sol 型号同价平滑过渡，若某站对新型号单独设置了反常高溢价，可通过本页比价表快速横向换站。",
    ],
    pitfalls: [
      "把本地客户端静态目录未更新误判为中转站不支持：部分本地网关或桌面客户端写死了静态模型下拉列表，需手动输入 gpt-6.2-sol 模型标识同步后方可正常调用。",
      "周卡席位未同步扩展型号：购买限定模型范围的套餐卡或周卡席位时，应确认商家已将 6.2 系列合并进席位渠道映射与客户令牌白名单。",
      "高峰期新老渠道混选抖动：部分站点同时挂载了稳定直连源与低优先级实验源，应观察连续多时段的心跳在线条与延迟分位表现。",
    ],
    faqs: [
      {
        q: "为什么中转站公告说已上架 GPT-6.2 Sol，我的老 Key 调用却提示该模型无权限？",
        a: "最常见的原因是你的这把老 Key 当初设置了可用模型白名单（model_limits）。登录中转站令牌管理页，把 gpt-6.2-sol 补充勾选进该 Key 的允许列表，或新建一把不限模型的常规按量 Key 即可解决。",
      },
      {
        q: "从 GPT-6.1 Sol 升级切换到 GPT-6.2 Sol 会增加月度 API 预算吗？",
        a: "基本不会。两者的官方输入、输出与缓存参考单价完全同档，全网主流合规中转站的中位月费也处于同一水平线，属于典型的加量不加价平滑升级。",
      },
      {
        q: "在自动化 Agent 中调用 GPT-6.2 Sol 推荐用什么协议？",
        a: "新项目优先推荐 OpenAI /v1/responses 协议，对工具状态衔接和前缀缓存复用最友好；既有基于 /v1/chat/completions 的存量系统也可零代码改动直接替换模型名使用。",
      },
    ],
  },

  "gpt-6.2-astra": {
    canonical: "gpt-6.2-astra",
    displayName: "GPT-6.2 Astra",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI 原生 /v1/responses（高强度推理建议设置充足流式超时并开启缓存）",
    refOfficialInCny: 53.36,
    refOfficialOutCny: 266.8,
    refOfficialCacheCny: 2.668,
    titleHeadline: "GPT-6.2 Astra API 中转比价与前沿满血推理选站指南",
    leadSummary:
      "GPT-6.2 Astra 是 OpenAI 当前面向极限工程推理、跨学科复杂研究与零容错系统验证的最新一代顶配旗舰，相比初代 6.0 Astra 进一步下调了约两成官方牌价并大幅优化了缓存读取效率，同时将深层逻辑严密性推向新高度。采购这类高单价新型号中转服务时，核验重点在于真品满血供货、长耗时首包稳定性以及现有令牌白名单同步。",
    useCases: [
      "复杂并发死锁、内存泄漏与底层内核级故障诊断：从海量堆栈跟踪、时序日志与多模块源码中精准还原触发路径并给出根治方案。",
      "大型遗留系统跨代迁移规划与高风险模块重写：在严格保持外部接口行为兼容的前提下完成核心计费、清算或权限引擎重构。",
      "深度量化投研、专利技术规避分析与法规交叉审查：需要对长篇复杂条款做多步严密逻辑推演且绝不允许跳跃性臆断的专业场景。",
      "自研 Agent 评测基准的裁判模型（LLM-as-a-Judge）：对业务主模型的输出质量进行高精度打分与错误归因。",
    ],
    buyingChecklist: [
      "实测长思考流式保活与防 504 能力：GPT-6.2 Astra 在高推理档位下首包等待时间较长，务必优选直连源站超时配置宽裕、无廉价 CDN 30 秒硬截断的高稳定度渠道。",
      "核对新模型令牌白名单与分组归属：若复用站内已有自用 Key 或专属周卡席位，先查验令牌白名单是否已追加 gpt-6.2-astra，并确认分组报价与后台实扣一致。",
      "关注缓存读取单价带来的降本空间：6.2 Astra 的官方缓存单价仅为未缓存输入的二十分之一，在连续追问同一套大型代码库时，支持真实缓存计费的站点可省下巨额预算。",
      "交叉验证推理深度与 usage 明细：通过确定性逻辑算术与严格格式探针测试渠道成色，并检查返回账单是否正确拆分输入、缓存命中与推理输出。",
    ],
    pitfalls: [
      "以轻量 6.2 Sol 顶替 6.2 Astra：两者外观命名接近但采购成本相差四倍，切勿轻信无实测记录、无历史信誉背书的极端低价新站。",
      "客户端未开启流式导致网关层断连：使用非流式同步阻塞请求调用高强度推理极易撞上中间代理超时墙，生产代码务必开启 stream 模式逐块消费。",
      "未设单次最大输出上限引发异常死循环账单：在自动化无人值守脚本中调用高单价推理模型时，应合理配置 max_output_tokens 熔断阈值以防异常提示词烧光余额。",
    ],
    faqs: [
      {
        q: "GPT-6.2 Astra 相比 GPT-6 Astra 在成本和性能上有什么变化？",
        a: "GPT-6.2 Astra 不仅提升了复杂工具编排与代码长程规划稳定性，官方每百万输入与输出参考价也比初代 GPT-6 Astra 下调了约 20%，全网中转中位月费更具性价比，是目前攻克高难任务的首选。",
      },
      {
        q: "调用 GPT-6.2 Astra 时遇到连接超时是客户本地网络问题吗？",
        a: "绝大多数情况下不是本地网络故障，而是上游供应商源站首包推理耗时较久，或中转站前置 CDN 等待源站响应超时。建议开启流式请求，并在比价表优选首字响应与 30 天稳定性评分靠前的渠道。",
      },
      {
        q: "如何避免团队成员误用 GPT-6.2 Astra 跑普通批处理任务导致超支？",
        a: "最佳实践是在中转站后台为高单价推理模型单独创建一把限定模型白名单与月度额度上限的专属 Key，与日常跑批用的 Sol 或 DeepSeek Key 物理隔离。",
      },
    ],
  },

  "gpt-5.4": {
    canonical: "gpt-5.4",
    displayName: "GPT-5.4",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI 标准 /v1/chat/completions 与 /v1/responses 全面兼容",
    refOfficialInCny: 16.675,
    refOfficialOutCny: 100.05,
    refOfficialCacheCny: 1.6675,
    titleHeadline: "GPT-5.4 API 中转比价与存量生产系统稳定选站指南",
    leadSummary:
      "GPT-5.4 作为承上启下的一代成熟企业级通用旗舰，至今仍在大量已完成严格提示词回归测试的线上客服工作流、ERP 智能助手与历史生产管线中承担核心流量。对于维护存量系统的工程团队而言，采购 GPT-5.4 中转渠道的首要诉求是上游真实保留原版模型权重与输出风格一致性，防止因供应商私自替用新型号或轻量模型而破坏既有业务逻辑。",
    useCases: [
      "已固化提示词模板的企业级生产业务：经过数月线上调优的复杂分类、工单质检与报表摘要系统，需要严格保持输出语气和字段边界零漂移。",
      "跨版本模型迁移的基线对照测试：在评估升级至 GPT-6.1 Sol 或 6.2 Sol 前，作为线上 A/B 黄金基准验证新模型的兼容性。",
      "传统 Assistants 与 Function Calling 存量应用：兼容早期 SDK 参数习惯与标准多轮对话状态管理。",
      "中等复杂度双语文档审校与知识问答：提供均衡稳健的指令理解与结构化排版输出。",
    ],
    buyingChecklist: [
      "重点核查上游是否仍为原版直连供货：随着六代模型普及，部分小型中转站已下线真实 5.4 渠道并用后台映射转接到其他型号，务必通过一键测 Key 检查 returnedModel 字段与输出特征。",
      "对比 GPT-5.4 与 GPT-6.1 Sol 的倒挂性价比：由于新一代 GPT-6.1 Sol 官方与市场中位价均低于老款 5.4，若非历史提示词强绑定，新项目直接选用 6.1 或 6.2 Sol 往往既更强又更省钱。",
      "核对长期在线稳定性与站龄指标：存量生产管线最怕频繁换接口，建议在比价表优先挑选运营满一年以上、30 天在线率超过 99% 的老牌常规站。",
      "检查函数调用与 JSON 模式回归表现：切换新中转站前用业务真实测试集跑一遍自动化回归，确认特殊字符转义与停止词行为完全一致。",
    ],
    pitfalls: [
      "静默模型重定向导致提示词失效：部分站点虽在目录保留 gpt-5.4，底层却偷偷指向 mini 型号或异构模型，导致精细调教过的正则解析与少样本示例突然高频出错。",
      "老型号遗留虚高倍率未下调：少数长期未维护价格表的中转站仍对旧款模型保留早期高昂倍率，横向比对全网中位月费可轻松避开价格刺客。",
      "冷门分组备用线路匮乏：小站为老型号仅挂载单把上游 Key，一旦额度耗尽便长时间报 503 无人维护。",
    ],
    faqs: [
      {
        q: "为什么 GPT-5.4 在不少中转站的价格反而比更新的 GPT-6.1 Sol 还贵？",
        a: "这是大模型迭代的正常现象。OpenAI 在推出 GPT-6.1 Sol 时优化了推理架构并大幅下调了官方基础定价，而老款 GPT-5.4 仍维持原有官方牌价，因此中转站按真实上游采购成本折算后会出现新款比老款更便宜的情况。",
      },
      {
        q: "老项目从 GPT-5.4 迁移到 GPT-6.2 Sol 需要注意什么？",
        a: "建议重点回归测试强依赖输出字数长度与特定口癖的提示词，六代模型对系统指令的字面遵循更严格；接口协议层面完全兼容，只需修改 model 参数即可灰度切流。",
      },
      {
        q: "如何确认中转站提供的 GPT-5.4 没有被偷换成其他模型？",
        a: "除了在测 Key 抽屉查验响应体回传的真实模型标识外，还可以使用你熟悉的历史固定 temperature=0 测试用例比对输出结构与延迟特征，优先认准具备持续实测记录的站点。",
      },
    ],
  },

  "gpt-4o-mini": {
    canonical: "gpt-4o-mini",
    displayName: "GPT-4o mini",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI 经典 /v1/chat/completions 全生态通用兼容",
    refOfficialInCny: 1.0005,
    refOfficialOutCny: 4.002,
    refOfficialCacheCny: 0.5002,
    titleHeadline: "GPT-4o mini API 中转比价与海量开源插件兼容选站指南",
    leadSummary:
      "GPT-4o mini 是全球开源社区、浏览器翻译扩展、沉浸式阅读工具与早期企业工作流中硬编码默认兼容率最高的长青轻量模型。尽管新一代轻量模型层出不穷，大量现成第三方软件与自动化脚本依然将 gpt-4o-mini 作为默认健康检查与日常批处理型号；选站关键在于避开按次计费反薅陷阱与极短请求扣费取整损耗。",
    useCases: [
      "沉浸式双语网页翻译与电子书批量本地化：并发请求密度极高、单次输入几百至上千字，要求响应极快且极少触发限流。",
      "第三方开源桌面软件与 Obsidian/Notion 插件即插即用：直接兼容默认写死 gpt-4o-mini 模型名的各类成熟生产力工具。",
      "海量用户评论情感分析、垃圾内容过滤与标签提取：离线或准实时跑批任务，追求极低且可预测的每百万 Token 成本。",
      "轻量级图文 OCR 辅助识别：以低廉成本快速读取简单表格截图与网页验证码之外的常规界面文字。",
    ],
    buyingChecklist: [
      "严格区分按量 Token 与按次计费两种模式：在划词翻译等短输入场景下，按量计费调用一次仅需几毫钱；若误选按次固定扣费渠道，同样预算能跑的请求量会缩水十倍以上，务必在比价表锁定按量 Token 筛选。",
      "验证高并发 RPM 吞吐宽容度：沉浸式网页翻译一滑屏就会瞬间并发十几条请求，选站时应优先挑选网关吞吐充裕、不卡单 IP 瞬时并发的主力常规站。",
      "检查连接测试默认模型的可用性：许多客户端在填完 API Key 点测试连接时默认请求 gpt-4o-mini，确保你选用的分组包含该型号可省去客户端假报错困扰。",
      "核对小额请求扣费精度：用几十条真实短句测试一次批量翻译，核算实际消耗额度是否与公开每百万 Token 单价相符。",
    ],
    pitfalls: [
      "引流免费口号背后的严苛日限额：部分站点以 0 元免费 gpt-4o-mini 引流，但每天仅放行几十次调用且晚间全面拥塞，正式翻译或跑批仍应选用透明低价按量组。",
      "按次计费混排误导：部分站点在特惠分组将轻量模型设为固定按次收费，单看数字似乎很小，折算成百万 Token 单价却远超官方原价。",
      "老旧反代源乱码与流式断句异常：个别廉价拼车源对中文 UTF-8 多字节流式切块处理不当，偶发在翻译插件中出现末尾乱码字符。",
    ],
    faqs: [
      {
        q: "拿 GPT-4o mini 做沉浸式网页翻译，一个月大概需要多少预算？",
        a: "按重度日常阅读与文档查阅测算，全网合规按量中转站的中位月费通常仅需三四元人民币左右，充十元往往足够个人连续使用两三个月。",
      },
      {
        q: "如果是新开发的自有项目，还建议首选 GPT-4o mini 吗？",
        a: "若是维护第三方硬编码插件，直接选 GPT-4o mini 兼容性最好；若是自研新业务，可以同时对比同价位的 DeepSeek V4.1 Flash 或 Claude Haiku 5.5，在代码与中文理解上往往表现更优。",
      },
      {
        q: "为什么有些客户端填对 Key 点测试连接却失败？",
        a: "不少客户端点击测试按钮时后台固定发送 gpt-4o-mini 请求。如果你购买的是仅包含 Claude 或仅包含 DeepSeek 的专项分组 Key，就会因分组不含该模型报错；在客户端把测试模型改成你分组内的实际型号即可。",
      },
    ],
  },

  "gemini-4-carbon": {
    canonical: "gemini-4-carbon",
    displayName: "Gemini 4 Carbon",
    family: "gemini",
    brandName: "Google Gemini",
    protocolHint: "Gemini 原生 /v1beta（完整多模态与思考签名）及 OpenAI 兼容接口",
    refOfficialInCny: 13.34,
    refOfficialOutCny: 66.7,
    refOfficialCacheCny: 0.667,
    titleHeadline: "Gemini 4 Carbon API 中转比价与百万长上下文多模态选站指南",
    leadSummary:
      "Gemini 4 Carbon 是 Google 第四代旗舰矩阵中专为百万级超长上下文全库综合理解、原生音视频 PDF 多模态深度解析与复杂跨界工程推理打造的核心主力型号。在国内网络环境下通过中转站调用 Gemini 4 Carbon，不仅免去了跨境网络代理与海外信用卡绑卡门槛，更关键的是要甄别付费企业 Vertex 通道与极不稳定的免费白嫖号池。",
    useCases: [
      "整座中型代码仓库一次性全量喂入分析：利用超大上下文窗口跨数百个源文件梳理架构演进、全局调用链与重构影响面。",
      "数小时会议录音、产品演示视频与扫描版百页 PDF 原生理解：无需繁琐切片转写直接做跨模态时间轴定位与结构化纪要生成。",
      "大型标书、招股说明书与学术文献库交叉比对：在超长篇幅内精准检索细微数据矛盾与条款遗漏，降低传统切片 RAG 丢上下文的风险。",
      "前端复杂交互界面与动效工程实现：结合出色的视觉空间感知能力，将高保真设计稿或录屏直接还原为现代前端代码。",
    ],
    buyingChecklist: [
      "务必区分付费企业直连源与免费 AI Studio 号池：免费拼车号池不仅存在数据被用于官方模型训练的隐私隐患，而且每天下午至晚间配额耗尽后大面积报 429 资源枯竭，商业项目必须认准常规付费按量渠道。",
      "核对超长上下文阶梯分段计价规则：Gemini 旗舰型号在单次输入超过 128K 或 200K Token 后，官方输入与输出单价通常会阶梯翻倍，选站时应优先选择如实区分上下文档位且计费表达式公开透明的站点。",
      "检查原生 /v1beta 接口与 thoughtSignature 透传：使用多步工具调用或原生多模态文件输入时，经过简陋 OpenAI 兼容层转译可能丢失思考签名导致第二轮对话报 400，优选同时开放原生 Gemini 路径的网关。",
      "验证上下文缓存（Context Caching）结算支持：反复针对同一套百页文档或代码库提问时，支持缓存读取的渠道可将后续轮次输入成本压降八至九成。",
    ],
    pitfalls: [
      "白嫖号池冒充企业专线售卖：不良商家用脚本批量注册免费开发号组成号池按正常价格售卖，表现为并发稍高即连续 429 且完全不支持大体积长上下文请求。",
      "最大输出长度被私自截断：部分低质反代把单次最大输出硬限制在 4096 Token，导致生成完整单文件应用或长篇报告时总是写到一半戛然而止。",
      "安全过滤器报错被粗暴包装成 500：不规范网关未透传上游 finishReason 状态，让开发者误以为接口宕机而陷入无效重试。",
    ],
    faqs: [
      {
        q: "调用 Gemini 4 Carbon 应该用 OpenAI 兼容格式还是 Google 原生 /v1beta 格式？",
        a: "如果只是纯文本对话或常规代码生成，OpenAI 兼容格式可直接复用现有 SDK；但若涉及原生 PDF/音视频输入、多轮复杂工具调用或显式思考预算控制，强烈建议使用中转站提供的原生 /v1beta 接口以规避协议转换损耗。",
      },
      {
        q: "为什么同样调用 Gemini 4 Carbon，超过 20 万 Token 的大请求单价会变贵？",
        a: "Google 官方对超长上下文请求采用阶梯定价机制，超过阈值后的输入与输出单价按高档位计算。规范的中转站会同步这一上下文档位区分，建议对常规短任务控制不必要的历史堆积。",
      },
      {
        q: "国内业务数据通过中转站调用 Gemini 4 Carbon 怎样保障隐私安全？",
        a: "核心底线是避开免费公益或特惠白嫖分组（免费层默认允许上游留存训练），选择明确采购自 Google Cloud / Vertex AI 商业付费配额的高分常规渠道，并在应用层做好敏感凭据脱敏。",
      },
    ],
  },

  "gemini-4-hydrogen": {
    canonical: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen",
    family: "gemini",
    brandName: "Google Gemini",
    protocolHint: "Gemini /v1beta 与 OpenAI /v1/chat/completions 高速双协议",
    refOfficialInCny: 10.005,
    refOfficialOutCny: 50.025,
    refOfficialCacheCny: 0.5002,
    titleHeadline: "Gemini 4 Hydrogen API 中转比价与高速多模态实战选站指南",
    leadSummary:
      "Gemini 4 Hydrogen 是 Google 第四代模型家族中主打高吞吐响应速度与多模态性价比的敏捷主力型号。它在保留超长上下文窗口与精准图文文档识别优势的同时，比 Carbon 与 Neon 拥有更轻快的首字延迟和更低廉的月度使用门槛，非常适合构建高频知识库检索、自动化截图巡检与实时多语种交互服务。",
    useCases: [
      "高并发票据、合同扫描件与复杂多栏表格视觉解析：无需额外部署传统 OCR 管线，一步输出对齐良好的结构化 JSON 数据。",
      "自动化前端 UI 视觉回归与移动端截图巡检：结合端到端测试脚本批量比对页面渲染截图，自动发现遮挡、白屏与文案截断。",
      "企业大文档知识库实时问答助手：利用长窗口一次装载多篇完整手册，以秒级首包速度向员工返回带原文出处引用的精准解答。",
      "跨境电商多语种商品图文审核与卖点改写：同时理解商品主图细节与多国语言标题规范，适合日均数万次调用的批处理管线。",
    ],
    buyingChecklist: [
      "重点考察高峰期首字延迟（TTFT）与吞吐稳定性：Hydrogen 的核心定位是快，选站时应在比价表结合 30 天在线率与中位响应耗时双重筛选，剔除频繁超时重试的慢速中转源。",
      "警惕免费层 RPM 限速导致的批量任务雪崩：批处理管线一旦落入免费 API Key 轮询池，跑不了几十条就会遭遇成片 429 报错，生产跑批请锁定常规按量主力分组。",
      "核验多模态 Base64 请求体大小上限：上传高清截图或多页 PDF 时请求体往往达到数兆至十余兆，需确认中转站网关未将请求体大小卡死在过小的 1MB 限制。",
      "检查缓存单价与多轮查询计费明细：针对固定产品手册做批量字段提取时，确认渠道支持前缀缓存计费可大幅压缩整体账单。",
    ],
    pitfalls: [
      "请求体网关层 413 拦截：不少套用默认 Nginx 配置的小站未放宽 client_max_body_size，纯文本聊天测试一切正常，一传高清图片就报 413 Request Entity Too Large。",
      "混淆 Hydrogen 与旧版低配 Flash：个别不规范站点在模型映射里将第四代 Hydrogen 降级指向老一代轻量模型，实测复杂图表识读准确率会明显下滑。",
      "忽略多模态图像 Token 折算标准：高分辨率大图按分块计算输入 Token，接入前应小批量试跑评估单张图片的实际额度消耗。",
    ],
    faqs: [
      {
        q: "Gemini 4 Hydrogen 和 Gemini 4 Carbon 该如何分工选型？",
        a: "日常图文提取、长文档问答、自动化 UI 巡检与高并发线上接口优先选 Gemini 4 Hydrogen，速度更快且中位月费不到 Carbon 的一半；遇到跨数百文件的极复杂系统架构推理或硬核代码攻坚再切上 Carbon 或 Neon。",
      },
      {
        q: "为什么纯文本测试很顺畅，上传两张高清截图就报网络错误或 413？",
        a: "这是中转站反向代理层限制了单次 HTTP POST 请求体体积所致。建议将截图压缩至合理分辨率，或在比价站挑选已针对多模态大包请求调优过的成熟高分站点。",
      },
      {
        q: "使用 OpenAI SDK 调用 Gemini 4 Hydrogen 传图片写法一样吗？",
        a: "主流基于新版 New API 的中转站均支持标准 OpenAI image_url（含 data:image/...;base64 格式）自动转译；若需直接上传 PDF 或音视频流，则推荐改用站点开放的 Gemini 原生 /v1beta 端点。",
      },
    ],
  },

  "gemini-4-neon": {
    canonical: "gemini-4-neon",
    displayName: "Gemini 4 Neon",
    family: "gemini",
    brandName: "Google Gemini",
    protocolHint: "Gemini 原生 /v1beta 与 OpenAI 兼容接口（确保单次最大输出支持 32K–64K）",
    refOfficialInCny: 20.01,
    refOfficialOutCny: 100.05,
    refOfficialCacheCny: 1.0005,
    titleHeadline: "Gemini 4 Neon API 中转比价与高精度前端生成选站指南",
    leadSummary:
      "Gemini 4 Neon 是 Google 第四代高端产品线中专攻高审美前端界面生成、精细矢量图形与交互可视化构建、复杂空间视觉推理的创意工程旗舰。在一次生成上千行完整 HTML/SVG/Tailwind 交互看板或全栈原型时，单次输出 Token 极易突破一两万，中转站的长流式连接稳定性与最大输出长度放行能力是选站成败的分水岭。",
    useCases: [
      "高审美交互式架构图、数据仪表盘与单文件 Web 应用生成：一次性输出内联 SVG、暗亮双主题与动画完备的高完成度前端界面。",
      "高保真 UI 设计稿像素级转生产代码：准确理解间距层级、响应式断点与复杂组件状态，减少前端工程师反复微调样式的返工成本。",
      "复杂多模态科学图表、工程图纸与流程图逆向解析：从密集节点连线图中准确还原拓扑结构或转换为标准 Mermaid 与结构化代码。",
      "跨语言创意交互原型与教育演示课件自动化制作：兼顾视觉表现力与严谨代码可执行性。",
    ],
    buyingChecklist: [
      "首要核验单次最大输出 Token（max_tokens）是否足额放行：生成完整交互页面动辄输出 12,000 至 32,000 Token，务必避开将输出上限硬锁在 4,096 或 8,192 的廉价转发源。",
      "测试长耗时流式 SSE 连接抗断流表现：上万 Token 的连续代码输出往往持续一分钟以上，应在站内深度测 Key 与实际长输出任务中确认无半截断尾现象。",
      "关注输出单价与缓存命中组合性价比：Neon 的输出单价高于 Hydrogen 与 Carbon，迭代修改前端细节时配合长上下文前缀缓存可显著降低多轮微调的总花费。",
      "优选具备 L2+ 真伪与速度实测认证的常规主力站：高审美生成能力对模型降级极其敏感，一旦被偷换为普通轻量模型，生成的页面布局和视觉细节会立刻大幅劣化。",
    ],
    pitfalls: [
      "代码写到三分之二被静默截断：最典型的劣质渠道症状是 finish_reason 异常终止或固定卡在八千字附近断流，导致生成的 HTML/TSX 缺少闭合标签根本无法运行。",
      "逆向网页端接口伪装官方 API：部分超低价特惠源通过逆向网页版对话转接 API，不仅无法精确控制输出结构，还经常在代码中间夹杂网页端系统提示废话。",
      "忽视输出与输入五倍价差结构：前端全量代码重写属于典型的高输出占比场景，比价时应重点设置输出价上限过滤虚高站点。",
    ],
    faqs: [
      {
        q: "做前端界面和可视化图表生成，Gemini 4 Neon 和 Claude Sonnet 5.5 怎么配合？",
        a: "行业内非常流行双强互补打法：用 Gemini 4 Neon 负责从零构建视觉冲击力强、排版舒展的 UI 骨架、SVG 架构图与动效设计，再用 Claude Sonnet 5.5 接入真实复杂业务状态与多文件工程化集成。",
      },
      {
        q: "为什么调用 Gemini 4 Neon 生成长网页代码时总是结尾少半截？",
        a: "一是检查客户端请求参数里的 max_tokens 是否设得过小（建议显式设为 16384 或更高），二是排查所选中转站上游是否对输出长度做了硬截断，更换常规付费直连渠道即可彻底解决。",
      },
      {
        q: "如何用最低成本在多轮对话里反复打磨 Gemini 4 Neon 生成的组件？",
        a: "开启支持缓存计费的渠道保持前缀稳定，同时在提示词中要求模型针对后续局部样式调整输出精确差异块或独立子组件，避免每一轮都把两千行未改动代码全量重吐一遍。",
      },
    ],
  },

  "gemini-2.5-pro": {
    canonical: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    family: "gemini",
    brandName: "Google Gemini",
    protocolHint: "Gemini /v1beta 与 OpenAI /v1/chat/completions 成熟生产兼容",
    refOfficialInCny: 5.0025,
    refOfficialOutCny: 25.0125,
    refOfficialCacheCny: 0.5002,
    titleHeadline: "Gemini 2.5 Pro API 中转比价与长文档存量管线选站指南",
    leadSummary:
      "Gemini 2.5 Pro 是经过长期大规模生产验证的经典百万上下文推理与代码多模态主力模型，在众多基于 Dify、FastGPT、LangChain 及企业内部知识中台的存量工作流中拥有极高的保有量。当前选购该型号中转渠道时，一方面要确认老牌渠道供货稳定不偷换，另一方面也可结合全网实时中位月费评估是否平滑升级至第四代 Hydrogen 或 Carbon。",
    useCases: [
      "Dify 与 LangChain 存量企业知识库管线维护：保持已上线的长文档切片汇总、多轮追问与引用溯源提示词稳定运行。",
      "整本书籍、学术论文集与长篇技术规范摘要：依托成熟的百万级上下文窗口，低成本完成全篇脉络梳理与跨章节检索。",
      "中等规模代码库阅读注释生成与单元测试补齐：一次性读入完整模块上下文生成高覆盖率测试用例。",
      "多语种音视频字幕校对与时间轴摘要归档：在教育培训和媒体内容生产流水线中稳定承担批量后处理。",
    ],
    buyingChecklist: [
      "横向对比与第四代 Gemini 型号的市场中位月费倒挂情况：受上游配额结构变化影响，部分老渠道上 Gemini 2.5 Pro 的中位月费甚至高于更新的 Gemini 4 Hydrogen，选站时可结合本页与全模型库并排比价。",
      "核验思考预算（thinkingConfig）与流式输出兼容性：若存量代码依赖可控思考开关，需实测网关在关闭或限制思考预算时能否按预期低延迟返回。",
      "排查是否被后台静默映射至轻量 Flash 变体：通过深度测 Key 抽检返回模型标识与复杂逻辑准确率，确保付费购买的是正牌 Pro 推理通道。",
      "优先选用近 30 天无频繁涨跌异动的稳健渠道：存量自动化服务对账单可预期性要求高，可在调价动态页与站点档案核查历史价格曲线。",
    ],
    pitfalls: [
      "老渠道配额收缩引发隐性排队与高延迟：部分供应商将主力配额迁往四代新模型后，老款 2.5 Pro 仅留少量兜底号池，导致晚高峰首包耗时飙升至十余秒。",
      "历史遗留高倍率未随行就市调整：不加筛选直接沿用一年前的老分组可能多付成倍费用，定期通过比价表核对当前市场中位线非常有必要。",
      "免费拼车源频繁触发配额耗尽报错：存量定时跑批脚本若挂在免费池上，极易在夜间批量任务执行到一半时中断。",
    ],
    faqs: [
      {
        q: "现有业务正在用 Gemini 2.5 Pro，现在值得切换到 Gemini 4 Hydrogen 或 Carbon 吗？",
        a: "非常值得做一次灰度对比。目前全网主流中转站上 Gemini 4 Hydrogen 的在售站点更多、中位月费反而更亲民，且多模态与工具遵循准确度全面占优；接口参数高度兼容，迁移成本极低。",
      },
      {
        q: "为什么有些中转站调用 Gemini 2.5 Pro 时首字等待时间波动很大？",
        a: "Gemini 2.5 Pro 默认启用动态思考机制，面对复杂问题会先在内部生成推理步骤再吐出正文；此外若中转站混用了跨区域高延迟节点也会放大波动，建议按出字速度筛选低延迟常规站。",
      },
      {
        q: "如何在不修改现有业务代码的前提下监控所选中转站是否暗中涨价？",
        a: "登录 RelayPrice 将正在使用的站点登记进加密 Key 仓库（Vault），即可开启站点调价与掉线异动巡检提醒，一旦目标站上调主力模型倍率可第一时间收到止损预警。",
      },
    ],
  },

  "glm-5.3": {
    canonical: "glm-5.3",
    displayName: "GLM-5.3",
    family: "glm",
    brandName: "智谱清言 (Zhipu GLM)",
    protocolHint: "标准 OpenAI 兼容 /v1/chat/completions 及 Anthropic 兼容编码端点",
    refOfficialInCny: 8,
    refOfficialOutCny: 28,
    refOfficialCacheCny: 2,
    titleHeadline: "GLM-5.3 API 中转比价与国产工程编码 Agent 选站指南",
    leadSummary:
      "GLM-5.3 是智谱面向软件工程 Agent、复杂中文企业业务编排与前端全栈生成推出的新一代国产顶梁柱模型，在中文语境指令理解、多工具长链条调用与本土前后端工程栈适配上表现亮眼。通过中转平台选购 GLM-5.3 时，核心在于拿中转站实际人民币按量单价与官方大额资源包对标，并严格核验工具调用 JSON 转义与缓存计费完整性。",
    useCases: [
      "中文需求文档驱动的国内业务系统开发：精准理解国内财税、电商促销、OA 审批等本土行业术语，直接生成符合团队规范的业务代码。",
      "Claude Code 与各类终端编码工具的高性价比国产主力：在日常增删改查、组件封装与脚本编写任务中以较低月费替代昂贵海外旗舰。",
      "企业内网知识库与政务金融智能问答底座：中文事实抽取稳健、表意地道自然，适合高并发本土客服与办公助手场景。",
      "多工具联动的自动化运营流水线：串联企业微信/飞书机器人、数据库查询与报表汇总工具，中文参数槽位填充准确率高。",
    ],
    buyingChecklist: [
      "坚持以纯人民币 1:1 口径对比官方牌价与套餐折算价：国产模型天然以人民币计价，选站时应避开先折算美元额度再乘虚高汇率的绕弯计费站，直接在比价表按每百万人民币单价直观筛选。",
      "核验 Anthropic 兼容协议与 OpenAI 协议的工具调用表现：若打算将 GLM-5.3 接入 Claude Code 使用，需实测目标站点的工具返回拼接与 cache 命中是否顺畅无报错。",
      "实测中文复杂 JSON 参数与引号转义稳定性：通过深度测 Key 抽检包含嵌套中文字符串的 tool_calls 请求，确认网关未破坏 UTF-8 编码或截断长参数。",
      "关注并发配额与国内骨干网低延迟优势：优选国内访问直连或优质 BGP 接入的常规站点，正常首字响应应稳定在 500 毫秒左右。",
    ],
    pitfalls: [
      "美元倍率换算暗亏：部分沿用海外模型模板的中转站把国产模型标为看似很低的美元倍率，乘上站内高充值汇率后每百万实付比直充官方资源包还贵。",
      "拼车包月编程套餐转卖并发锁死：个别低价特惠源拿个人低价包月编码账号共享反代，一旦多人同时跑代码重构便瞬间触发账号级并发封禁与排队。",
      "未同步上下文缓存优惠：长会话编码场景下若站点全部按未缓存全价扣费，整体性价比会大打折扣。",
    ],
    faqs: [
      {
        q: "GLM-5.3 直接去官方买和在中转站按量调用分别适合什么团队？",
        a: "如果团队只固定使用智谱单一模型且月消耗稳定，可对比官方资源包；如果开发过程中需要随时在同一套客户端里无缝切换 Claude Sonnet、GPT-6.2 Sol、DeepSeek 与 GLM-5.3，通过高分聚合中转站一把 Key 统一调度和结算效率高得多。",
      },
      {
        q: "GLM-5.3 能否放进 Claude Code 当日常编码模型用？",
        a: "完全可以。配合支持 Anthropic /v1/messages 协议转换或原生兼容端点的中转站，使用本页下方的一键配客户端生成器导出环境变量，即可在终端顺畅驱动常规开发任务。",
      },
      {
        q: "挑选 GLM-5.3 中转站时怎样避开共享包月号池？",
        a: "在比价表筛选栏勾选仅纯常规站与只看已实测，避开标注为特惠拼车或并发极易报 429 的超低价异常分组，优先选择综合稳健分 A 级以上的渠道。",
      },
    ],
  },

  "kimi-k3": {
    canonical: "kimi-k3",
    displayName: "Kimi K3",
    family: "kimi",
    brandName: "月之暗面 (Moonshot Kimi)",
    protocolHint: "OpenAI 兼容 /v1/chat/completions（强烈依赖自动 Context Cache 降本）",
    refOfficialInCny: 20,
    refOfficialOutCny: 100,
    refOfficialCacheCny: 2,
    titleHeadline: "Kimi K3 API 中转比价与超长中文文档 Agent 选站指南",
    leadSummary:
      "Kimi K3 是月之暗面推出的新一代万亿参数级长程推理与深度中文智能体旗舰，在超长中文财报研报精读、多步联网与工具调研编排以及高品质中文商业写作上口碑出众。由于 Kimi K3 的官方未缓存基础牌价与海外一线旗舰相当，而命中上下文缓存后的单价直降九成，中转站是否真实透传缓存折扣是决定月度账单高低的头号关键。",
    useCases: [
      "百页中文招股书、年报与法律尽调卷宗深度交互问答：连续追问数十个细粒度财务勾稽与合同风险问题，长距离大海捞针精准度高。",
      "自主多步信息搜集与深度行业研究报告撰写：擅长连续数十轮调用搜索、网页抓取与数据分析工具，产出行文流畅自然的深度中文研报。",
      "高质量中文公文、品牌深度稿件与商业策划案起草：中文语感地道克制，极少出现生硬的英式倒装句与翻译腔。",
      "复杂前端与全栈中文需求一步落地：对模糊口语化的中文产品需求拆解透彻，补全边界交互考虑周全。",
    ],
    buyingChecklist: [
      "第一优先级核查缓存单价（cache_cny）是否公示且真实生效：Kimi K3 未缓存输入与缓存命中单价相差十倍，多轮长文档问答若选到不支持缓存结算的站点，每次追问都会重复烧掉整篇文档的全额费用。",
      "核对上游账号等级对应的并发 RPM/TPM 水位：上游官方对不同累计充值等级的 API 账号实施严格并发分级，低等级小站极易在并发请求时卡死 429，应优选高吞吐大站。",
      "测试多步工具调用链中的思考与参数格式稳定性：确保长链条 Agent 调用超过十轮后依然严格产出合法的 JSON 函数入参。",
      "用月估上限筛选器锁定合理折扣区间：结合全网中位月费剔除溢价过高的二道贩子渠道，同时远离无稳定保障的异常超低价风险源。",
    ],
    pitfalls: [
      "缓存栏显示横杠或按原价全扣：这是使用 Kimi K3 最昂贵的隐形大坑，表面输入价打八折但无缓存折扣，实际多轮长文成本比有缓存的正价站贵出四五倍。",
      "低等级上游 Key 池频繁触发 TPM 限流：长文档单次请求动辄十万 Token，小站单 Key 每分钟 Token 限额瞬间打满，导致业务连续报错等待。",
      "逆向网页对话冒充标准 API：网页端逆向源无法保证精确的上下文窗口控制，超长文本会被后台静默抽样截断导致关键段落漏读。",
    ],
    faqs: [
      {
        q: "为什么 Kimi K3 在比价表上的中位月费看起来比部分国产轻量模型高？",
        a: "Kimi K3 定位于对标国际顶配旗舰的重型推理与长程 Agent 模型，官方未缓存牌价为输入 20 元、输出 100 元每百万 Token。通过支持缓存计费的优质中转站调用，实际高频多轮任务的月支出可比官方直连大幅下降。",
      },
      {
        q: "使用 Kimi K3 分析长文档时怎样才能最大化触发缓存省钱？",
        a: "将整篇长文档正文固定放在对话开头的前几条消息中且后续轮次一字不改，把每次新提的问题追加在消息列表末尾，并在一键测 Key 中确认所选中转站第二次请求返回了缓存命中计数。",
      },
      {
        q: "Kimi K3 与 DeepSeek V4 Pro 在中文任务上该如何取舍？",
        a: "长篇中文商业写作、多文档精细阅读与多步调研报告生成方面 Kimi K3 语感和长程整合优势明显；纯算法推导、高密度代码重构与极致成本敏感型推理则可优先对比 DeepSeek V4 Pro。",
      },
    ],
  },

  "minimax-m3": {
    canonical: "minimax-m3",
    displayName: "MiniMax M3",
    family: "minimax",
    brandName: "MiniMax",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 与 Anthropic 兼容 /v1/messages",
    refOfficialInCny: 2.1,
    refOfficialOutCny: 8.4,
    refOfficialCacheCny: 0.42,
    titleHeadline: "MiniMax M3 API 中转比价与高并发对话编码选站指南",
    leadSummary:
      "MiniMax M3 是国内极具性价比优势的新一代大规模混合专家（MoE）文本与编码主力模型，凭借亲民的官方基础定价、出色的长会话角色记忆保持能力以及对编程 Agent 工作流的良好兼容，成为众多消费级社交应用、游戏 NPC 引擎与中小研发团队降本增效的热门之选。选站重点在于区分文本按量渠道与多媒体插件渠道，并保障晚间C端流量高峰的低抖动表现。",
    useCases: [
      "高并发拟人角色扮演、互动剧情游戏与情感陪伴应用：对人物人设口吻、长轮次对话细节记忆与自然口语节奏把控扎实，单用户长期留存成本低。",
      "日常全栈辅助编码与自动化脚本生成：以约海外旗舰十分之一的成本在编码客户端中流畅处理常规代码补全、接口联调与测试编写。",
      "语音数字人与实时客服系统的文本大脑：配合低首字延迟流式输出，为下游 TTS 语音合成争取宝贵的百毫秒级响应窗口。",
      "海量社交媒体文案改写、舆情摘要与内容质检：适合需要7×24小时持续高吞吐运转的互联网内容生产线。",
    ],
    buyingChecklist: [
      "明确区分文本语言模型与视频语音媒体分组：MiniMax 旗下同时拥有文本 M 系列与视频 H 系列、语音系列，选站配 Key 时确认绑定的是纯正按量 Token 文本常规组，避免与按任务计费的媒体渠道混淆。",
      "核验晚间 20:00 至 24:00 消费级流量高峰的 TTFT 稳定性：面向 C 端实时对话或配接语音合成时，首字延迟一旦抖动超过 1.5 秒就会产生明显冷场感，建议按出字速度与 30 天在线率双重优选。",
      "检查 Anthropic 兼容协议与缓存计费支持：若将 MiniMax M3 作为日常低成本编码备用源接入 Claude Code，需确认缓存读取单价与 tool_use 回传正常。",
      "查验真实人民币单价与十元可用时长指标：比价表已直观换算好月估费用与十元预算可用周期，可一键过滤隐藏汇率溢价的渠道。",
    ],
    pitfalls: [
      "共享体验包限速导致晚高峰断流：部分极低价特惠分组采用限量包月开发套餐多人混用，白天测试飞快，一到晚上互动高峰便大面积排队超时。",
      "长会话系统人设未走缓存计费：角色陪伴应用每轮都携带数千字世界观与记忆卡片，若中转站不支持缓存折扣，长期对话成本会无谓翻倍。",
      "模型映射指向旧版 M2/abab 遗留型号：少数更新滞后的小站目录虽标名 minimax-m3，底层仍映射老版本接口，接入前建议通过深度测 Key 核验返回型号。",
    ],
    faqs: [
      {
        q: "MiniMax M3 和同站里的 MiniMax-H3 是同一类模型吗？",
        a: "不是。MiniMax M3 是按输入输出 Token 计费的文本与代码大语言模型；而 MiniMax-H3 等型号通常属于异步视频或多媒体生成模型，走媒体专属分组按任务计费且支持失败退款，切勿混用。",
      },
      {
        q: "做高并发 C 端聊天产品用 MiniMax M3 月度成本大概在什么水平？",
        a: "MiniMax M3 本身官方单价仅输入约 2.1 元、输出约 8.4 元每百万 Token，全网合规中转站的中位月费普遍在六元左右，叠加系统人设缓存后非常适合大规模 C 端商业化落地。",
      },
      {
        q: "如何在现有 OpenAI SDK 代码里最快验证一家站的 MiniMax M3 响应速度？",
        a: "无需先改项目代码，直接在当前页面点击候选站点的开窗或使用站内一键测 Key 抽屉发起流式 TTFT 探针，几秒钟就能看到真实的首字毫秒数与每秒吐字吞吐率。",
      },
    ],
  },

  "qwen-3-max": {
    canonical: "qwen-3-max",
    displayName: "Qwen 3 Max",
    family: "qwen",
    brandName: "阿里云通义千问 (Alibaba Qwen)",
    protocolHint: "DashScope OpenAI 兼容 /v1/chat/completions（留意混合思考开关参数）",
    refOfficialInCny: 8,
    refOfficialOutCny: 32,
    refOfficialCacheCny: 0.8,
    titleHeadline: "Qwen 3 Max API 中转比价与企业级双语数据智能选站指南",
    leadSummary:
      "Qwen 3 Max 是通义千问旗舰序列中面向复杂企业级 RAG 知识引擎、高精度 Text-to-SQL 数据分析、多语种跨境业务与严谨工具链编排打造的核心商用大模型（涵盖 Qwen3-Max 及其迭代子版本生态）。在聚合中转站选购 Qwen 旗舰系列时，开发者应重点核查型号别名对齐、混合思考模式开关透传能力以及阶梯上下文计费规则。",
    useCases: [
      "企业级 BI 智能问数与复杂 SQL/Python 生成：深刻理解多表关联 Schema 与国内财务统计口径，稳定输出可执行查询语句与图表配置。",
      "中英东南亚多语种跨境客服与商品合规治理：凭借深厚的多语种语料积淀，在东南亚小语种及中英混排业务文档处理上准确率突出。",
      "高可靠企业内部工作流与 ERP/CRM 插件编排：严格遵循复杂函数调用 Schema，适合审批摘要、合同要素提取与供应链异常归因。",
      "混合推理模式下的弹性任务处理：简单指令快速直出，复杂逻辑按需开启深度思考，一套模型兼顾在线交互与后台深度分析。",
    ],
    buyingChecklist: [
      "核对站内具体型号命名与迭代子版本映射：不同中转站对千问旗舰可能登记为 qwen-3-max、qwen-max 或具体的 qwen3.7-max / qwen3.8-max 版本号，配 Key 前可在全模型库检索站内精确 canonical 标识。",
      "实测混合思考参数（enable_thinking）控制权：部分同步低延迟接口需要显式关闭深度思考以保证秒级返回，需确认中转网关不会吞掉扩展请求参数导致强制慢速思考。",
      "关注上下文分段阶梯单价与缓存命中：通义旗舰系列在官方体系中普遍采用按输入长度阶梯计价并提供上下文缓存折扣，优选计费规则与官方对齐透明的常规主力站。",
      "对比聚合按量调用与官方资源包适用边界：多模型混合编排研发团队选用高信誉中转站可免去单独维护阿里云 RAM 鉴权与多套账单的运维开销。",
    ],
    pitfalls: [
      "免费新客赠送额度拼车源过期断供：部分超低价小站依赖批量注册云账号薅取短期免费体验额度，额度耗尽或风控封号时整条渠道毫无征兆中断。",
      "默认强制开启思考导致普通接口超时：若网关层写死开启思考模式且未透传 reasoning 字段，既拖慢常规分类接口响应又额外增加数倍输出 Token 账单。",
      "用开源小尺寸权重自建推理冒充商用 Max 闭源旗舰：自建 32B/72B 量化显卡节点的逻辑上限与商用 Max 旗舰差距明显，通过深度智商与工具探针即可快速识别。",
    ],
    faqs: [
      {
        q: "在中转站搜索 Qwen 3 Max 时看到 qwen3.8-max、qwen3.7-max 等多个型号该如何选？",
        a: "通义千问旗舰迭代节奏较快，部分上游直接暴露具体版本号，部分提供统一滚动别名。生产环境若追求行为绝对稳定，建议锁定带明确版本号的最新旗舰型号并做回归抽检。",
      },
      {
        q: "调用 Qwen 3 Max 做实时接口时怎样避免思考耗时过长？",
        a: "在请求体参数中显式确认混合思考开关配置（如按上游兼容规范传入 enable_thinking: false 或对应 reasoning_effort 控制项），并在测 Key 工具里验证首字延迟是否回到数百毫秒区间。",
      },
      {
        q: "如何辨别一家中转站的 Qwen 旗舰是不是官方云商业接口直转？",
        a: "官方商业接口拥有极高的流式输出稳定性、完整的 usage 缓存统计字段以及高达百万级的长上下文承载力；用本地自建小显卡冒充的劣质源在长上下文与并发请求下会迅速显露原形。",
      },
    ],
  },

  "deepseek-v4-pro": {
    canonical: "deepseek-v4-pro",
    displayName: "DeepSeek V4 Pro",
    family: "deepseek",
    brandName: "DeepSeek",
    protocolHint: "OpenAI /v1/responses 与 /v1/chat/completions（注意保留 reasoning_content 字段）",
    refOfficialInCny: 4.5,
    refOfficialOutCny: 13.5,
    refOfficialCacheCny: 0.15,
    titleHeadline: "DeepSeek V4 Pro API 中转比价与深度算法推理选站指南",
    leadSummary:
      "DeepSeek V4 Pro 是 DeepSeek 第四代架构中专攻高难度代码架构攻坚、严密数学竞赛级推理与复杂多约束问题求解的深度旗舰型号。它以不到海外同类重推理旗舰十分之一的亲民人民币定价提供了极具竞争力的硬核推理上限；在中转站选型时，必须重点把关流式思考链字段透传完整性、工具调用防吞保障以及高峰时段源站队列延迟。",
    useCases: [
      "高复杂度后端核心逻辑、编译器与算法模块开发：在预算受限无法全量使用海外昂贵推理模型时，以极高性价比解决棘手的逻辑漏洞与性能瓶颈。",
      "结合工具调用的自主代码审查与安全漏洞挖掘 Agent：边深度推理边按需读取关联定义文件，大幅降低误报率。",
      "科研数据处理、数学建模求解与形式化逻辑校验：适合高校实验室、量化团队与硬科技研发部门批量运行推演实验。",
      "作为高成本海外旗舰的影子评测与降本替代主力：在企业多模型网关中承担 70% 以上的中高难度推理流量。",
    ],
    buyingChecklist: [
      "确认流式响应完整保留 reasoning_content 独立字段：规范网关应将思考过程与最终正文严格分字段返回；劣质魔改网关若将思考文本粗暴混入 content 正文，会直接炸毁下游所有 JSON 解析器。",
      "排查带工具调用时的空回复隐患：与同系模型一样，部分上游供应商的传统 Chat 接口在挂载复杂工具列表时偶发返回 stop 空内容，强烈推荐优先选用已做 Responses 协议优化的高分渠道。",
      "核验高达三十倍差价的前缀缓存是否生效：DeepSeek V4 Pro 官方缓存读取价极低（约 0.15 元每百万 Token），连续多轮围绕同一代码库深度追问时，真实结算缓存的站点能省下绝大部分输入开销。",
      "观察工作日下午及晚高峰的首包排队耗时：热门国产重推理型号在算力紧张时段容易出现上游排队，建议对比多站实测中位响应毫秒数并准备主备双线。",
    ],
    pitfalls: [
      "蒸馏小模型或量化节点冒充满血 V4 Pro：少数超低价野鸡站用第三方低精度量化权重顶替官方满血参数，面对复杂代码边界条件和长上下文时错误百出。",
      "吞掉思考链却照收思考 Token 费用：个别网关在转发层过滤掉了 reasoning_content 不回传给用户，但账单依旧按完整思考加正文字数计费，既影响排障又极不透明。",
      "用 V4.1 Flash 静默降级顶包：在用户未察觉时将 Pro 请求映射至单价低三倍的 Flash 型号赚取差价，接入前务必通过深度测 Key 核查返回模型名与推理特征。",
    ],
    faqs: [
      {
        q: "DeepSeek V4 Pro 和 DeepSeek V4.1 Flash 在研发团队里怎么分工最合理？",
        a: "V4.1 Flash 响应极快、单价仅约为 Pro 的四分之一，适合高频代码补全、文档清洗与常规子任务；V4 Pro 思考更深、复杂多文件逻辑闭环能力更强，适合放在架构设计、核心难点编码与代码审查环节。",
      },
      {
        q: "为什么调用 DeepSeek V4 Pro 要求输出 JSON 时解析报错？",
        a: "请检查所选中转站是否把思考过程直接拼接到了 message.content 开头（例如混入了 <think> 标签而未拆分到 reasoning_content）。更换遵循官方标准字段分离的常规主力站即可立即解决。",
      },
      {
        q: "与 GPT-6.2 Astra 或 Claude Opus 5.5 相比，DeepSeek V4 Pro 能省多少预算？",
        a: "从全网合规中转站的中位月费来看，DeepSeek V4 Pro 通常仅需十几元人民币/月，约为海外顶配重推理型号月费的三分之一到五分之一，是国内中小研发团队实现高强度推理自由的首选型号。",
      },
    ],
  },
};

/**
 * 2026 flagship model guides that are not part of the static Top-20 sitemap list
 * but resolve to full dedicated guides (unit-price / per-call copy, zero monthly estimates)
 * whenever the model exists in live snapshot/DB rows or is requested directly.
 */
const EXTRA_MODEL_GUIDE_SPECS: Record<string, RawModelGuideSpec> = {
  "gpt-6.3-astra": {
    canonical: "gpt-6.3-astra",
    displayName: "GPT-6.3 Astra",
    family: "gpt",
    brandName: "OpenAI",
    protocolHint: "OpenAI 原生 /v1/responses 与 /v1/chat/completions（长思考请使用流式并调高客户端超时）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 53.36,
    refOfficialOutCny: 266.8,
    refOfficialCacheCny: 2.668,
    titleHeadline: "GPT-6.3 Astra API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "GPT-6.3 Astra 是 OpenAI 新一代面向高难度架构推演、跨模块疑难故障定位与长程 Agent 编排的旗舰推理模型。由于深度思考阶段会持续产生按输出计费的推理 Token，单看表面倍率很容易误判真实成本；挑选 AI API 中转站时应当同时核对每百万 Token 公开输入、输出与缓存读取单价、30 天在线稳定性、流式长耗时请求是否被网关截断，以及返回模型名与工具调用参数是否完整透传，按公开证据而不是口头承诺选站。",
    useCases: [
      "复杂系统架构设计与核心模块重构：一次性消化跨服务源码与业务约束，输出可逐步落地的拆分方案与接口迁移步骤，适合交由旗舰推理模型把关关键决策。",
      "长程多工具 Agent 任务编排：在 Codex CLI 或自建 Agent 框架中连续调用终端、代码检索与测试工具，要求上游完整保留推理上下文并稳定回传函数参数。",
      "高难度算法与并发故障根因分析：从海量堆栈、时序日志与多模块代码中还原竞态、死锁或事务边界漏洞，给出最小副作用的修复补丁。",
      "高价值技术方案评审与安全审计：对权限模型、计费清算与数据合规流程做多步逻辑核查，降低上线后的返工与隐性风险。",
    ],
    buyingChecklist: [
      "逐项对比每百万 Token 公开单价：分别查看输入、输出与缓存读取三列人民币报价，警惕只展示输入低价却在输出与推理 Token 上加价的渠道。",
      "核验 /v1/responses 原生协议与流式保活：确认中转网关完整透传 reasoning_tokens、工具调用状态与长耗时 SSE 心跳，避免固定短超时导致 504 断流。",
      "查看 30 天在线稳定性与首字延迟分位：优先选择持续实测样本充足、晚高峰在线率稳定且首字延迟波动可控的常规主力站，不轻信单次测速截图。",
      "用深度探针做验真防跑路：核对响应 model 字段、严格 JSON 输出、算术推理与工具调用是否一致，首次充值坚持小额按需试水并保留消费明细。",
    ],
    pitfalls: [
      "用 Sol 等轻量型号冒充 Astra：同代命名接近但采购成本相差数倍，不做指令遵循与推理深度抽检很难从简短闲聊中察觉。",
      "只盯输入单价忽略输出与推理 Token：深度思考模型的输出账单占比往往超过一半，按旧习惯估算成本容易出现数倍偏差。",
      "异常低价诱导大额预付后降级或失联：明显背离合理采购成本的长期折扣套餐常伴随偷换模型、限速或关站风险，务必分散渠道并保留证据。",
    ],
    faqs: [
      {
        q: "GPT-6.3 Astra API 中转哪家便宜？应该比较哪些公开指标？",
        a: "不要只看单一输入标价，应在同一分组口径下比较每百万 Token 输入、输出与缓存读取单价，再结合 30 天在线稳定性、首字延迟分位与失败退款规则综合判断；把公开单价和真实小额账单交叉核对后再决定主力站。",
      },
      {
        q: "如何做 GPT-6.3 Astra 中转稳定性评测，避免高峰期断流？",
        a: "建议在下午与晚高峰各做一组带长上下文与工具调用的流式请求，记录首字耗时、总耗时、SSE 完成率与 429/504 比例；优先选择已实测记录持续更新、异常会自动切换上游并透传真实错误码的站点。",
      },
      {
        q: "怎样验真防跑路，确认中转站没有用轻量模型冒充 GPT-6.3 Astra？",
        a: "先用固定难度的多步算法与严格 JSON 任务测试推理一致性，再核对接口返回 model 字段、usage 中的推理 Token 明细以及工具调用参数是否完整；同时确认站点公开披露利益关系与调价记录，避免一次性大额预付。",
      },
      {
        q: "GPT-6.3 Astra 的缓存命中怎么计费，长会话如何降低公开单价成本？",
        a: "把稳定不变的系统提示词、工具定义与共享代码库上下文固定放在请求前缀，不频繁改动前段文本，再通过二次请求核查 cache 读取字段是否按公开缓存单价结算；配合按任务难度调整推理强度可减少无效输出消耗。",
      },
    ],
  },

  "gemini-4-argon": {
    canonical: "gemini-4-argon",
    displayName: "Gemini 4 Argon",
    family: "gemini",
    brandName: "Google Gemini",
    protocolHint: "Gemini 原生 /v1beta 与 OpenAI 兼容接口（多模态文件与长上下文优先原生路径）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 13.34,
    refOfficialOutCny: 66.7,
    refOfficialCacheCny: 0.667,
    titleHeadline: "Gemini 4 Argon API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "Gemini 4 Argon 是 Google 第四代旗舰矩阵中面向复杂多模态理解、超长上下文推理与高精度代码生成的核心型号。国内团队通过 AI API 中转站接入时，既要对比每百万 Token 公开输入、输出与缓存读取单价，也要核实上游是否为企业付费直连渠道、是否完整透传长上下文与多模态文件输入、30 天在线稳定性是否可靠，以及能否用验真探针排查以轻量型号顶包或超长请求被静默截断的风险。",
    useCases: [
      "超长技术文档、合同与研报综合研判：一次性载入数百页资料做跨章节对比、数据勾稽与风险点归纳，减少反复切片造成的上下文丢失。",
      "原生多模态理解：直接输入 PDF、图表、界面截图或音视频内容，完成结构化摘要、缺陷识别与时间轴定位，适合尽调与内容审核场景。",
      "大型代码库阅读与跨文件重构：结合长上下文窗口梳理调用链、依赖关系与潜在边界问题，输出可执行的修改计划与测试要点。",
      "企业知识库与研发助手后端：作为高难度问答与复杂分析的主力模型，配合稳定上游线路服务内部研发、运营与客服团队。",
    ],
    buyingChecklist: [
      "对比每百万 Token 公开单价与上下文档位：分别核对输入、输出与缓存读取的人民币报价，超长上下文是否另设高档位单价应以公开价表与实测账单为准。",
      "确认付费直连接口与多模态透传：优先选择明确标注商业付费上游、能完整处理 PDF 与图片内容的常规分组，避开高峰期频繁资源耗尽的免费号池。",
      "用 30 天在线稳定性与长请求完成率做筛选：重点观察大请求是否被网关超时截断、流式输出是否中途断连以及晚高峰首字延迟是否明显抖动。",
      "做好验真防跑路抽检：核对返回 model 标识、多模态问答一致性与长上下文关键信息抽取准确率，首次充值小额试水并保存订单与消费明细。",
    ],
    pitfalls: [
      "免费号池冒充商业专线：低质渠道用免费额度拼车，并发稍高就连续限流，且可能不保证长上下文与数据隐私。",
      "最大输出被硬截断：部分廉价转发把单次输出限制在很小长度，长报告或完整代码生成写到一半戛然而止。",
      "上下文档位与缓存单价未公示：只报基础输入价却在超长请求或输出阶段翻倍计费，导致真实账单远超公开单价对比时的预期。",
    ],
    faqs: [
      {
        q: "Gemini 4 Argon API 中转哪家便宜？公开单价对比该看哪些列？",
        a: "优先在同一分组下核对每百万 Token 输入、输出与缓存读取单价，并确认超长上下文是否分档计价；再结合 30 天在线稳定性、最大输出放行长度与失败退款记录综合选择，避免被单一低价输入列误导。",
      },
      {
        q: "如何评测 Gemini 4 Argon 中转站的稳定性？",
        a: "用真实业务长度的多模态或长文本请求在高峰时段连续测试，观察首字延迟、整体完成率、断流与 429/504 比例，并核对流式返回的 finishReason 与 usage 明细是否完整；优先选择有持续实测样本的常规渠道。",
      },
      {
        q: "怎样验真防跑路并确认不是轻量模型顶包？",
        a: "用固定难度的跨章节信息抽取、图表读数与代码逻辑题做对比测试，同时检查响应返回的模型标识与 token 统计是否匹配；正规站点会公开上游与分组计费口径，并支持先小额试用再决定是否长期使用。",
      },
      {
        q: "调用 Gemini 4 Argon 时上传大文件报 413 或超时怎么办？",
        a: "先确认中转网关是否放宽了请求体大小与长连接超时，再检查所用分组是否支持对应的多模态文件类型；必要时改用原生 /v1beta 接口，并对超大文件做合理压缩或拆分，接入前先用小批量样本验证。",
      },
    ],
  },

  "qwen3.8-max": {
    canonical: "qwen3.8-max",
    displayName: "Qwen 3.8 Max",
    family: "qwen",
    brandName: "阿里云通义千问 (Alibaba Qwen)",
    protocolHint: "DashScope OpenAI 兼容 /v1/chat/completions（留意混合思考开关与版本别名映射）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 12,
    refOfficialOutCny: 36,
    refOfficialCacheCny: 1.2,
    titleHeadline: "Qwen 3.8 Max API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "Qwen 3.8 Max 是阿里云通义千问 3.8 代旗舰模型，面向中文企业知识库、复杂工具调用、多语种业务与高难度代码任务。选择 AI API 中转站时，应重点核对每百万 Token 公开输入、输出与缓存单价是否按人民币透明展示，模型标识是否准确映射至 qwen3.8-max，混合思考参数能否按需控制，以及站点 30 天在线稳定性与历史调价记录是否可查，避免用旧版本别名或小尺寸权重顶包。",
    useCases: [
      "中文企业知识库与复杂 RAG 问答：准确理解本土财税、电商与政务术语，结合检索结果输出带依据的结构化回答。",
      "复杂工具调用与业务自动化：在 Agent 流程中串联数据库查询、表单写入与报表生成，要求函数参数 JSON 严格合法。",
      "多语种跨境业务与商品内容治理：处理中英及东南亚语种商品文案、标题合规与客服质检任务，保持术语一致。",
      "企业级代码辅助与数据分析：生成可执行 SQL、Python 与接口代码，并通过关闭或调节思考模式平衡响应速度与推理深度。",
    ],
    buyingChecklist: [
      "确认精确型号标识与版本映射：核对站点目录中的 qwen3.8-max 与后台返回模型名是否一致，防止旧版别名或轻量版本混用。",
      "对比每百万 Token 输入、输出与缓存单价：优先选择按人民币明码标价、缓存命中可单独核验的常规按量分组，避免美元额度与充值比例绕弯计费。",
      "测试混合思考开关与响应延迟：通过实际请求确认可关闭或控制深度思考，避免常规分类任务被强制长思考拖慢并放大输出费用。",
      "查看 30 天在线稳定性并做验真抽检：关注高峰时段成功率、首字延迟与失败退款；核对返回模型标识、工具调用与长上下文表现，小额试水后再扩大使用。",
    ],
    pitfalls: [
      "只写 qwen-max 或旧版本别名偷换型号：目录名称看似相近但实际路由到旧版或小尺寸模型，复杂任务准确率明显下降。",
      "强制开启思考且不透传控制参数：简单请求也被拖成慢响应，输出 Token 账单无故增加。",
      "异常低价共享号池或短期免费额度：并发稍高就触发限流，额度耗尽或风控后渠道突然中断，影响生产稳定性。",
    ],
    faqs: [
      {
        q: "Qwen 3.8 Max API 中转哪家便宜？公开单价怎么对比才准确？",
        a: "应在同一分组口径下对比每百万 Token 输入、输出与缓存读取单价，并核对该站是否明确标注 qwen3.8-max 精确版本；再结合 30 天在线稳定性、高峰延迟和失败退款记录判断，而不是只看宣传页上的单个最低数字。",
      },
      {
        q: "如何做 Qwen 3.8 Max 中转稳定性评测？",
        a: "挑选中文长文档问答、复杂 JSON 工具调用与批量并发三类真实请求在高峰时段测试，记录成功率、首字延迟、输出截断与限流比例；优先选择实测记录持续更新、异常有明确错误码的常规渠道。",
      },
      {
        q: "怎样验真防跑路，确认不是旧版本或轻量模型顶包？",
        a: "通过版本相关能力测试、严格格式指令和工具调用探针交叉验证，并核对接口响应中的 model 字段与 usage 明细；同时查看站点是否公开调价历史与利益披露，避免一次性大额预付。",
      },
      {
        q: "调用 Qwen 3.8 Max 时如何避免思考模式拖慢响应？",
        a: "在请求参数中按上游兼容规范显式设置思考控制项，并通过测 Key 或小额请求确认首字延迟确实回到合理区间；对简单分类与抽取任务关闭深度思考，只在复杂推理场景开启。",
      },
    ],
  },

  "minimax-m4": {
    canonical: "minimax-m4",
    displayName: "MiniMax M4",
    family: "minimax",
    brandName: "MiniMax",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 与 Anthropic 兼容接口（区分文本按量与媒体按次分组）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 4.9965,
    refOfficialOutCny: 19.9853,
    refOfficialCacheCny: 0.2995,
    titleHeadline: "MiniMax M4 API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "MiniMax M4 是 MiniMax 新一代面向高并发对话、长上下文推理与代码辅助的文本主力模型。它的公开单价相对亲民，但不同中转站在分组倍率、缓存计费、并发限流与上游线路质量上差异很大；选购时应以每百万 Token 公开输入、输出、缓存单价和 30 天在线稳定性为依据，严格区分文本按量分组与视频等按次媒体分组，并用验真工具确认返回模型名与工具调用行为正常。",
    useCases: [
      "高并发客服与社区互动应用：支撑大量短文本对话、意图识别与内容审核，要求流式输出顺畅且限流阈值宽裕。",
      "长上下文中文创作与摘要：处理长文改写、剧本设定延续与会议纪要整理，依赖稳定的缓存读取计费降低重复前缀成本。",
      "日常代码辅助与自动化脚本：接入编码客户端完成接口联调、单元测试生成与日志排查，追求低延迟与可预期的公开单价。",
      "语音或数字人系统的文本大脑：与下游语音合成衔接，需要首字响应稳定并为后续链路留出足够时间窗口。",
    ],
    buyingChecklist: [
      "核对每百万 Token 公开单价与缓存列：分别查看输入、输出、缓存读取报价，确认缓存命中真实结算而不是只展示未缓存低价。",
      "区分文本按量与媒体按次分组：选用纯文本按量常规组，避免误选按任务或按条计费的视频、语音分组导致账单口径混乱。",
      "实测晚高峰并发与 30 天在线稳定性：关注 429 比例、首字延迟分位与流式断连情况，优先选择持续实测记录完整的渠道。",
      "执行验真防跑路检查：核对返回模型标识与工具调用参数，避开异常低价拼车池与要求大额预付的陌生站点，先小额试水。",
    ],
    pitfalls: [
      "模型映射指向旧版本：目录标为 MiniMax M4 但实际路由到更早版本或轻量变体，复杂指令与工具调用表现明显退化。",
      "共享套餐导致晚高峰限速：低价拼车渠道在流量集中时大面积排队或返回 429，影响在线产品可用性。",
      "文本与媒体分组混淆：把文本模型误放进按次计费分组，或把视频任务当文本调用，都会造成扣费异常与调用失败。",
    ],
    faqs: [
      {
        q: "MiniMax M4 API 中转哪家便宜？公开单价对比该关注什么？",
        a: "重点比较每百万 Token 输入、输出与缓存读取单价是否清晰公示，再结合 30 天在线稳定性、并发限流阈值与失败退款政策筛选；不要只凭倍率名称判断，最好用小额请求核对实际账单。",
      },
      {
        q: "如何评测 MiniMax M4 中转渠道的稳定性？",
        a: "在晚高峰用多轮长上下文对话与带工具调用的请求连续测试，记录成功率、首字延迟、断流和限流情况，并核对缓存命中字段是否稳定返回；优先选择有持续实测样本与历史在线率记录的常规站。",
      },
      {
        q: "怎样验真防跑路，避免买到降级模型？",
        a: "用固定难度的指令遵循、严格 JSON 与工具调用用例测试，同时检查接口返回的 model 字段和 usage 统计；确认站点公开分组计费与调价记录，先小额按需充值，避免大额长期预付。",
      },
    ],
  },

  "deepseek-v4.1-flash-1214": {
    canonical: "deepseek-v4.1-flash-1214",
    displayName: "DeepSeek V4.1 Flash 1214",
    family: "deepseek",
    brandName: "DeepSeek",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 与 /v1/responses（多工具编排优先 Responses）",
    monthlyReferenceEnabled: false,
    refOfficialInCny: 1,
    refOfficialOutCny: 4,
    refOfficialCacheCny: 0.02,
    titleHeadline: "DeepSeek V4.1 Flash 1214 API 中转哪家便宜？公开单价对比、稳定性评测与验真防跑路指南",
    leadSummary:
      "DeepSeek V4.1 Flash 1214 是 DeepSeek V4.1 Flash 系列在 1214 快照迭代的版本标识，延续低门槛按量定价、高并发吞吐与前缀缓存优惠，常用于代码补全、批处理清洗与多步 Agent 子任务。由于同一系列存在多个日期快照，挑选 AI API 中转站时更要确认站内是否明确区分型号标识、是否公开每百万 Token 输入输出与缓存单价、30 天在线稳定性是否可查，以及模型调整时能否通过验真探针及时发现。",
    useCases: [
      "IDE 代码补全与单文件重构：在高频低延迟场景中完成语法修正、函数改写与注释补全，要求首字响应平稳。",
      "批量数据清洗与结构化抽取：处理日志、合同与客服工单的字段提取任务，重点关注缓存读取计费与高并发稳定性。",
      "多步 Agent 子任务分发：作为工具调用路由层与轻量执行层，需要上游完整透传函数参数和工具结果。",
      "知识库问答与内容改写：配合检索结果完成摘要、翻译与格式规范化，适合成本敏感型长期运行接口。",
    ],
    buyingChecklist: [
      "核对精确版本标识：确认目录与后台实际路由均为 deepseek-v4.1-flash-1214 或站点明确说明的对应版本，防止与旧快照混用。",
      "对比每百万 Token 公开单价与缓存读取价：选择人民币明码标价、缓存命中可独立核验的常规按量分组，避免充值比例放大实际成本。",
      "实测工具调用与 Responses 兼容性：用带工具定义的请求检查参数透传、长输出截断与空回复风险，确认高峰期稳定性。",
      "查看 30 天在线率并做验真抽检：关注首字延迟、失败退款与流量高峰表现，小额试水后再作为主备线路扩容。",
    ],
    pitfalls: [
      "版本快照混淆：站内不同分组实际指向不同日期版本，却统一展示同一名称，导致评测结果不可复现。",
      "短请求取整放大成本：部分网关对极短请求按最低整数额度计费，批量小任务实际单价远高于公开报价。",
      "缓存未结算或工具参数被吞：多轮任务若未真实按缓存价计费，或工具调用被静默丢弃，会直接拉高成本并破坏自动化流程。",
    ],
    faqs: [
      {
        q: "DeepSeek V4.1 Flash 1214 API 中转哪家便宜？怎么对比公开单价？",
        a: "应在相同分组口径下比较每百万 Token 输入、输出与缓存读取单价，同时确认型号标识是否明确对应 1214 版本；再结合 30 天在线稳定性、峰值延迟与失败退款规则综合筛选，并用小额账单复核。",
      },
      {
        q: "如何做 DeepSeek V4.1 Flash 1214 中转稳定性评测？",
        a: "在业务高峰时段用流式问答、长输出与带工具调用的请求连续测试，记录首字延迟、完成率、429 与截断比例；优先选择实测样本持续更新、缓存命中字段正常返回的常规渠道。",
      },
      {
        q: "怎样验真防跑路，确认没有被替换成其他版本？",
        a: "用版本相关能力与固定格式任务交叉核验，检查响应 model 字段、usage 明细与工具调用结构是否完整；同时核对站点公开调价记录与计费口径，保持小额按需充值并保留消费凭证。",
      },
    ],
  },
};

function buildFamilyFallbackSpec(slug: string, stats: ModelGuideLiveStats): RawModelGuideSpec {
  const canonical = (stats.canonical || slug).trim();
  const displayName = (stats.displayName || canonical).trim();
  const rawFamily = (stats.family || "").trim().toLowerCase();
  const inferredFamily =
    rawFamily && rawFamily !== "other"
      ? rawFamily
      : slug.includes("claude")
        ? "claude"
        : slug.includes("deepseek")
          ? "deepseek"
          : slug.includes("gpt") || slug.startsWith("o1") || slug.startsWith("o3") || slug.startsWith("o4")
            ? "gpt"
            : slug.includes("gemini")
              ? "gemini"
              : slug.includes("qwen")
                ? "qwen"
                : slug.includes("glm")
                  ? "glm"
                  : slug.includes("kimi") || slug.includes("moonshot")
                    ? "kimi"
                    : slug.includes("minimax")
                      ? "minimax"
                      : slug.includes("grok")
                        ? "grok"
                        : "other";

  const meta = FAMILY_META[inferredFamily] ?? {
    brandName: rawFamily ? rawFamily.toUpperCase() : "主流大模型厂商",
    protocolHint: "OpenAI 兼容 /v1/chat/completions 标准接口",
    refIn: 8,
    refOut: 32,
    refCache: 0.8,
  };

  return {
    canonical,
    displayName,
    family: inferredFamily,
    brandName: meta.brandName,
    protocolHint: meta.protocolHint,
    refOfficialInCny: stats.officialInCny ?? meta.refIn,
    refOfficialOutCny: stats.officialOutCny ?? meta.refOut,
    refOfficialCacheCny: stats.officialCacheCny ?? meta.refCache,
    titleHeadline: `${displayName} (${canonical}) API 中转实时比价与选站避坑指南`,
    leadSummary: `${displayName}（接口调用标识：${canonical}）属于 ${meta.brandName} 体系下在全网聚合中转站广泛流通的实用模型。不同中转平台在分组倍率折算、充值人民币汇率口径、前缀缓存命中结算以及上游源站并发水位上差异悬殊；开发者在接入生产环境或个人开发客户端前，不能只盯表面最低数字，而应综合核对全网中位月费、30 天持续在线率与真实协议兼容性。`,
    useCases: [
      `日常研发辅助与代码工程集成：通过 ${meta.protocolHint} 接入 Cursor、Claude Code、Cherry Studio 或自研内部工具链，承担代码解释、局部重构与自动化脚本编写。`,
      `企业知识库问答与非结构化文本处理：围绕业务文档、工单记录与多语种资料执行高精度摘要、关键字段抽取及规范化 JSON 输出。`,
      `多步 Agent 工作流与外部工具编排：结合函数调用（Tool Calling）连接业务数据库、搜索服务与内部微服务接口，要求上游完整透传结构化工具参数。`,
      `多模型路由架构中的弹性主备节点：在团队统一网关中与 DeepSeek、Claude、GPT 及 Gemini 主力型号互为补充，平衡响应延迟与月度算力预算。`,
    ],
    buyingChecklist: [
      "统一按 1:1 人民币真实口径核算单价：避开充值比例与账面美元额度分离的障眼法，优先使用本站统一折算后的每百万 Token 人民币输入、输出单价与标准化月估费用做横向对比。",
      "核验 Prompt Cache 缓存读取计费与上下文上限：多轮对话与携带长系统指令的业务应重点查看比价表缓存列是否有明确报价，并用深度测 Key 探针验证第二次请求能否真实命中缓存。",
      "实测流式首字延迟（TTFT）与工具调用完整性：上线前发送带单个确定性函数的流式测试请求，排查上游是否存在静默吞掉工具调用、截断长输出或晚高峰严重排队抖动的问题。",
      "优选具备持续实测记录与高在线率的常规主力渠道：线上关键业务建议勾选只看已实测与仅纯常规站筛选条件，远离来路不明、频繁改价或依赖短期免费号池拼车的风险源。",
    ],
    pitfalls: [
      "异常超低价充值跑路与掺水风险：显著背离市场合理采购成本线且要求高额起充的陌生站点，往往伴随后台偷换轻量模型（降智）或短期关站风险，务必要坚持小额试水验证。",
      "分组白名单与旧令牌权限拦截：同一家站点不同分组（如常规按量组、特惠组、订阅限制组）支持的模型目录与实际扣费倍率可能完全不同，配 Key 后应第一时间实测目标型号连通性。",
      "按次计费与按量计费混选吃亏：短提示高频请求误选按次固定扣费分组会导致成本放大数倍，长上下文重输入任务则应仔细对比输入与缓存单价权重。",
    ],
    faqs: [
      {
        q: `如何在众多中转站中快速挑出既稳又划算的 ${displayName} 渠道？`,
        a: `建议在当前模型比价页先勾选「只看已实测」或按「综合稳健」排序锁定近 30 天在线率在 98% 以上的前排站点，再结合「全网中位月费」衡量报价是否处于合理健康区间，挑选 2 至 3 家加入对比篮并排核查。`,
      },
      {
        q: `接入中转站的 ${canonical} 后怎样验证没有被偷换模型或吞掉工具？`,
        a: `可使用 RelayPrice 站内无日志「一键测 Key」深度四项验真功能，一次性完成流式首字延迟（TTFT）、Tool Calling 函数触发、Prompt Cache 缓存命中与算术 JSON 指令防降智抽检，API Key 全程不落盘。`,
      },
      {
        q: `为什么不同中转站对 ${displayName} 标注的倍率差不多，算出来的月估人民币却差很多？`,
        a: `因为各站点的「分组基础倍率 × 模型倍率 × 站内充值兑换汇率」三层乘积各不相同。RelayPrice 已经把全网各站最终实付成本统一折算为直观的人民币每百万 Token 单价与标准月费，直接看月估列即可避开汇率套路。`,
      },
    ],
  };
}

function inferMediaCategory(slug: string, family: string): "image" | "video" | null {
  const s = (slug || "").trim().toLowerCase();
  const f = (family || "").trim().toLowerCase();
  if (
    /(^|[-_.\d])(video|kling|sora|veo|seedance|vidu|hailuo|runway|cogvideo|pika|luma|minimax-h3|wan\d[\d.]*)([-_.\d]|$)/.test(
      s,
    ) ||
    s.includes("video") ||
    s.startsWith("vidu") ||
    s.startsWith("kling") ||
    s.startsWith("sora-") ||
    s.startsWith("veo-") ||
    s.startsWith("seedance") ||
    s.startsWith("wan3") ||
    f === "video"
  ) {
    return "video";
  }
  if (
    /(^|[-_.\d])(image|img|seedream|flux|nano-banana|midjourney|imagen|dall-e|dalle|cogview|kolors|recraft|ideogram)([-_.\d]|$)/.test(
      s,
    ) ||
    s.includes("image") ||
    s.startsWith("seedream") ||
    s.startsWith("flux") ||
    s.startsWith("nano-banana") ||
    s.startsWith("midjourney") ||
    s.startsWith("ideogram") ||
    s.startsWith("recraft") ||
    f === "image"
  ) {
    return "image";
  }
  return null;
}

function resolveMediaBrand(slug: string, fallback: string): string {
  const s = slug.toLowerCase();
  if (s.startsWith("gpt-image") || s.startsWith("dall-e") || s.startsWith("dalle") || s.startsWith("sora")) {
    return "OpenAI";
  }
  if (s.startsWith("gemini") || s.startsWith("nano-banana") || s.startsWith("imagen")) return "Google Gemini";
  if (s.startsWith("seedream") || s.startsWith("doubao") || s.startsWith("seedance")) return "字节跳动豆包 / 即梦";
  if (s.startsWith("qwen")) return "阿里云通义千问 (Alibaba Qwen)";
  if (s.startsWith("kling")) return "快手可灵 (Kling)";
  if (s.startsWith("veo")) return "Google Veo";
  if (s.startsWith("flux")) return "Black Forest Labs";
  if (s.startsWith("midjourney")) return "Midjourney";
  if (s.startsWith("grok")) return "xAI Grok";
  if (s.startsWith("vidu")) return "生数科技 Vidu";
  if (s.startsWith("wan")) return "阿里云通义万相";
  if (s.startsWith("minimax")) return "MiniMax";
  return fallback || "主流媒体生成模型厂商";
}

function buildMediaFallbackSpec(
  slug: string,
  stats: ModelGuideLiveStats,
  brandName: string,
  category: "image" | "video",
): RawModelGuideSpec {
  const canonical = (stats.canonical || slug).trim();
  const displayName = (stats.displayName || canonical).trim();
  const mediaWord = category === "video" ? "视频生成" : "图像生成";
  const unitWord = category === "video" ? "按条成片 / 按秒或按任务" : "按张 / 按次";
  const protocolHint =
    category === "video"
      ? "异步媒体任务接口（提交生成任务、轮询任务状态并获取成片地址，具体字段以站点公开文档为准）"
      : "OpenAI 兼容 /v1/images/generations 等图像生成接口与站点媒体任务接口（以实际公开文档为准）";

  return {
    canonical,
    displayName,
    family: category,
    brandName,
    protocolHint,
    category,
    pricingBasis: "per_call",
    monthlyReferenceEnabled: false,
    refOfficialInCny: stats.officialInCny ?? 0,
    refOfficialOutCny: stats.officialOutCny ?? 0,
    refOfficialCacheCny: stats.officialCacheCny ?? 0,
    titleHeadline: `${displayName} API 中转哪家便宜？按次公开单价对比、稳定性评测与验真防跑路指南`,
    leadSummary: `${displayName}（接口调用标识：${canonical}）属于 ${brandName} 体系的${mediaWord}模型，常用于海报插画、电商素材、分镜概念图与批量创意生产。该类模型与文本对话模型采用完全不同的计费口径，通常${unitWord}计费，输出分辨率、清晰度、时长与并发队列都会影响最终单价；挑选 AI API 中转站时不能套用文本对话的计量方式，而应核对按次公开报价、任务成功率、失败是否自动退款、成片下载与排队耗时，以及 30 天在线稳定性与验真记录。`,
    useCases: [
      `电商主图、活动海报与社媒配图批量生成：按统一风格与尺寸规范持续产出素材，重点考察单次公开报价与批量并发时的成功率。`,
      `游戏、动画与短片分镜概念设计：围绕角色设定与镜头描述反复迭代画面，需要渠道稳定支持多轮修改提示词并返回可用成片地址。`,
      `营销素材 A/B 版本快速制作：同一主题批量生成多种构图与文案搭配，用于投放测试和社媒日常更新，强调按次成本透明可核算。`,
      `创意工作台与自动化素材流水线接入：通过异步任务提交、状态轮询与结果下载接口批量处理需求，要求失败重试与退款规则清晰可查。`,
    ],
    buyingChecklist: [
      `确认计费口径为${unitWord}：核对分组公开报价、分辨率与清晰度档位是否单独计价，避免把按次价格与文本按量价格混在一起比较。`,
      `查看任务成功率与失败退款规则：优先选择明确说明生成失败、超时或内容审核拦截时是否自动退回额度的站点，并用小额任务实测账单。`,
      `确认异步任务接口与结果保存能力：视频或批量出图通常需要提交任务后轮询状态，应验证任务编号查询、结果地址有效期与并发队列说明是否完整。`,
      `实测出图或成片耗时并查看 30 天在线稳定性：记录排队时间、完成率与晚高峰表现，同时用验真方式核对返回模型与输出规格，防止被低配模型或低分辨率悄悄替换。`,
    ],
    pitfalls: [
      "按文本单价误判媒体成本：媒体生成按任务或按张结算，只看看似很低的输入数字容易低估真实费用并选错分组。",
      "失败任务不退款或重复扣费：部分网关在任务超时、审核拦截或轮询失败时仍扣额度，长期批量使用前必须核对消费明细。",
      "异常低价渠道偷换低清模型或关站跑路：明显低于合理成本且要求大额预付的陌生站点风险极高，可能出现分辨率缩水、排队严重或突然失联。",
    ],
    faqs: [
      {
        q: `${displayName} API 中转哪家便宜？按次报价应该怎么对比？`,
        a: `先统一到相同分辨率、清晰度与生成数量口径下比较单次公开报价，再核对失败是否退款、并发排队是否额外计费以及任务结果有效期；同时查看 30 天在线稳定性与实测记录，优先小额试水验证真实账单。`,
      },
      {
        q: `如何做 ${displayName} 中转稳定性评测，避免生成任务排队超时？`,
        a: `在晚高峰提交一批真实尺寸任务，记录提交成功率、平均排队时长、完成率、超时与失败原因，并观察是否支持稳定的任务状态轮询；优先选择持续更新实测样本、明确给出队列与超时说明的常规渠道。`,
      },
      {
        q: `怎样验真防跑路，确认按次计费没有虚标或偷换模型？`,
        a: `用固定提示词与规格生成样张，检查成片分辨率、细节一致性与任务返回的模型标识；同时核对公开报价、消费明细与退款记录是否一致，首次合作坚持小额按需充值并保存订单与对话凭证。`,
      },
      {
        q: `调用 ${displayName} 遇到任务长时间处理中或查询失败怎么办？`,
        a: `先核对站点公开的任务轮询间隔与最长等待时间，确认请求参数中的分辨率、时长等是否超出所选分组限制；若同一渠道高峰持续排队或频繁失败，应切换到有稳定实测记录且退款规则透明的备用分组。`,
      },
    ],
  };
}

/**
 * Resolves a rich, original Chinese buying & pitfall-avoidance guide for any Top 20 SEO model
 * (even when snapshot/DB row is absent) or any indexed model present in snapshot/DB via family fallback.
 * Media models get a dedicated per-call pricing guide without text-token/monthly copy.
 * Returns `null` only for unknown arbitrary slugs that are neither in Top 20, extra specs, nor in snapshot/DB.
 */
export function getModelBuyingGuide(
  slug: string,
  liveStats?: ModelGuideLiveStats | null,
): ModelBuyingGuide | null {
  const cleanSlug = (slug || "").trim().toLowerCase();
  if (!cleanSlug || cleanSlug.length > 120 || !/^[a-z0-9._-]+$/.test(cleanSlug)) {
    return null;
  }

  const isTop = TOP_SEO_SLUG_SET.has(cleanSlug);
  const topSpec = isTop ? TOP_MODEL_SPECS[cleanSlug as TopSeoModelSlug] : undefined;
  const extraSpec = topSpec ? undefined : EXTRA_MODEL_GUIDE_SPECS[cleanSlug];
  const liveFamily = (liveStats?.family || "").trim().toLowerCase();
  const mediaCategory = inferMediaCategory(cleanSlug, liveFamily);
  const spec =
    topSpec ??
    extraSpec ??
    (liveStats
      ? mediaCategory
        ? buildMediaFallbackSpec(
            cleanSlug,
            liveStats,
            resolveMediaBrand(cleanSlug, liveFamily && liveFamily !== "other" ? liveFamily : "主流媒体生成模型厂商"),
            mediaCategory,
          )
        : buildFamilyFallbackSpec(cleanSlug, liveStats)
      : undefined);
  if (!spec) {
    return null;
  }
  const canonical = (liveStats?.canonical && liveStats.canonical.trim()) || spec.canonical;
  const displayName = (liveStats?.displayName && liveStats.displayName.trim()) || spec.displayName;
  const family = (liveStats?.family && liveStats.family.trim().toLowerCase()) || spec.family;
  const category: "text" | "image" | "video" =
    spec.category ?? (mediaCategory ?? (family === "image" ? "image" : family === "video" ? "video" : "text"));
  const pricingBasis: "token" | "per_call" = spec.pricingBasis ?? (category === "text" ? "token" : "per_call");
  const monthlyReferenceEnabled = pricingBasis === "token" && spec.monthlyReferenceEnabled !== false;

  const stationCount =
    liveStats?.stationCount != null && Number.isFinite(liveStats.stationCount) && liveStats.stationCount > 0
      ? Math.floor(liveStats.stationCount)
      : null;

  const medianMonthlyCny =
    liveStats?.medianMonthlyCny != null && Number.isFinite(liveStats.medianMonthlyCny) && liveStats.medianMonthlyCny > 0
      ? Number(liveStats.medianMonthlyCny)
      : null;

  const officialInCny =
    liveStats?.officialInCny != null && Number.isFinite(liveStats.officialInCny) && liveStats.officialInCny >= 0
      ? Number(liveStats.officialInCny)
      : spec.refOfficialInCny;

  const officialOutCny =
    liveStats?.officialOutCny != null && Number.isFinite(liveStats.officialOutCny) && liveStats.officialOutCny >= 0
      ? Number(liveStats.officialOutCny)
      : spec.refOfficialOutCny;

  const officialCacheCny =
    liveStats?.officialCacheCny != null &&
    Number.isFinite(liveStats.officialCacheCny) &&
    liveStats.officialCacheCny >= 0
      ? Number(liveStats.officialCacheCny)
      : spec.refOfficialCacheCny;

  const officialMonthlyCny = monthlyEstimateCny(officialInCny, officialOutCny, officialCacheCny);

  const stationPart = stationCount != null ? `实时横评 ${stationCount.toLocaleString("zh-CN")} 家在售站点，` : "";
  const medianPart = medianMonthlyCny != null ? `全网合规中位月费约 ${fmtMoney(medianMonthlyCny)}/月，` : "";
  const officialPart = `参考输入 ${fmtMoney(officialInCny)} / 输出 ${fmtMoney(officialOutCny)}（每百万 Token）。`;

  const titleTag =
    monthlyReferenceEnabled && medianMonthlyCny != null
      ? `${spec.titleHeadline}（中位 ${fmtMoney(medianMonthlyCny)}/月）`
      : spec.titleHeadline;

  const metaDescription =
    category !== "text"
      ? `${displayName} (${canonical}) API 中转哪家便宜？${stationPart}按次公开单价对比、任务成功率、30 天稳定性评测与验真防跑路核验清单，附${category === "video" ? "视频生成" : "图像生成"}计费口径与失败退款说明。`
      : !monthlyReferenceEnabled
        ? `${displayName} (${canonical}) API 中转哪家便宜？${stationPart}每百万 Token 公开单价对比：${officialPart}附 30 天稳定性评测、工具调用验真与防跑路核验清单。`
        : `${displayName} (${canonical}) API 中转站比价与稳定性监测：${stationPart}${medianPart}${officialPart}附缓存命中、工具调用与 1:1 人民币计费避坑清单。`;

  return {
    slug: cleanSlug,
    isTopSeoModel: isTop,
    canonical,
    displayName,
    family,
    brandName: spec.brandName,
    protocolHint: spec.protocolHint,
    category,
    pricingBasis,
    monthlyReferenceEnabled,
    titleTag,
    metaDescription,
    leadSummary: spec.leadSummary,
    useCases: spec.useCases,
    buyingChecklist: spec.buyingChecklist,
    pitfalls: spec.pitfalls,
    faqs: spec.faqs,
    statsSummary: {
      stationCount,
      medianMonthlyCny,
      officialInCny,
      officialOutCny,
      officialCacheCny,
      officialMonthlyCny,
    },
  };
}

/**
 * Builds dual Schema.org structured JSON-LD objects (`Product` with compliant median price range Offer + `FAQPage`).
 * Guaranteed never to expose any shielded domain or sub-floor ultra-low price.
 */
export function buildModelGuideJsonLd(
  guide: ModelBuyingGuide,
  canonicalUrl: string,
  _siteName = "RelayPrice",
  imageUrl?: string,
): [Record<string, unknown>, Record<string, unknown>] {
  const { medianMonthlyCny, officialMonthlyCny, stationCount } = guide.statsSummary;
  const safeBaseLow =
    medianMonthlyCny != null && medianMonthlyCny > 0
      ? medianMonthlyCny
      : officialMonthlyCny != null && officialMonthlyCny > 0
        ? officialMonthlyCny
        : 10;
  const safeHigh = Math.max(
    safeBaseLow,
    officialMonthlyCny != null && officialMonthlyCny > 0 ? officialMonthlyCny : Number((safeBaseLow * 1.5).toFixed(2)),
  );
  let resolvedImageUrl = imageUrl?.trim() || "";
  if (!resolvedImageUrl) {
    try {
      resolvedImageUrl = `${new URL(canonicalUrl).origin}/og-cover.png`;
    } catch {
      resolvedImageUrl = "https://agentied.work/og-cover.png";
    }
  }

  const productLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: `${guide.displayName} (${guide.canonical}) API 中转比价与稳定性档案`,
    description: guide.leadSummary,
    image: [resolvedImageUrl],
    sku: guide.canonical,
    mpn: guide.slug,
    category:
      guide.category === "video"
        ? "AI 视频生成 API 接口服务"
        : guide.category === "image"
          ? "AI 图像生成 API 接口服务"
          : "AI 大模型 API 接口服务",
    brand: {
      "@type": "Brand",
      name: guide.brandName,
    },
    url: canonicalUrl,
    offers: {
      "@type": "AggregateOffer",
      priceCurrency: "CNY",
      lowPrice: safeBaseLow.toFixed(2),
      highPrice: safeHigh.toFixed(2),
      offerCount: Math.max(1, Math.round(stationCount ?? 1)),
      availability: "https://schema.org/InStock",
      url: canonicalUrl,
    },
  };

  const faqPageLd: Record<string, unknown> = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: guide.faqs.map((item) => ({
      "@type": "Question",
      name: item.q,
      acceptedAnswer: {
        "@type": "Answer",
        text: item.a,
      },
    })),
  };

  return [productLd, faqPageLd];
}

/**
 * Renders semantic static SSR HTML `<section id="rp-ssr-guide">` injected inside `<div id="root">`
 * for `/model/:slug`. React replaces `#root` seamlessly on client mount, while search engines and
 * no-JS crawlers index 1,000+ characters of original Chinese buying guidance, compliant median
 * benchmark metrics, FAQs, and canonical internal navigation links.
 */
export function renderModelGuideSsrHtml(guide: ModelBuyingGuide, siteOrigin: string): string {
  const originClean = (siteOrigin || "").replace(/\/+$/, "");
  const { stationCount, medianMonthlyCny, officialInCny, officialOutCny, officialCacheCny, officialMonthlyCny } =
    guide.statsSummary;

  const stationText =
    stationCount != null ? `${stationCount.toLocaleString("zh-CN")} 家在售站点持续巡检中` : "全网主流在售中转渠道持续巡检中";
  const officialUnitText = `输入 ${fmtMoney(officialInCny)} · 输出 ${fmtMoney(officialOutCny)} · 缓存读取 ${fmtMoney(officialCacheCny)}（人民币 / 每百万 Token）`;

  const peerLinks = TOP_SEO_MODEL_SLUGS.filter((s) => s !== guide.slug).slice(0, 6);

  const headerLines: string[] = [
    `  <article>`,
    `    <header>`,
    `      <p class="text-xs font-semibold text-blue-600">${escapeGuideHtml(guide.brandName)} · 单模型全网 API 中转实时比价与选站指南</p>`,
    `      <h1 class="mt-1 text-2xl font-bold">${escapeGuideHtml(guide.titleTag)}</h1>`,
    `      <p class="mt-2 text-sm leading-relaxed">${escapeGuideHtml(guide.leadSummary)}</p>`,
    `    </header>`,
  ];

  let benchmarkLines: string[];
  if (guide.category === "image" || guide.category === "video") {
    const mediaWord = guide.category === "video" ? "视频生成" : "图像生成";
    const unitText =
      guide.category === "video"
        ? "按条成片 / 按秒或按任务计费（以目标分组公开报价为准）"
        : "按张 / 按次计费（以目标分组公开报价为准）";
    benchmarkLines = [
      `    <section aria-label="媒体模型计费口径与公开报价对比" class="mt-6">`,
      `      <h2 class="text-lg font-bold">${escapeGuideHtml(guide.displayName)}（${escapeGuideHtml(guide.canonical)}）${mediaWord}计费口径与公开报价对比</h2>`,
      `      <dl class="mt-2 space-y-1 text-sm">`,
      `        <div><dt class="inline font-semibold">标准模型标识：</dt><dd class="inline">${escapeGuideHtml(guide.canonical)}（归属类别：${escapeGuideHtml(guide.category)}）</dd></div>`,
      `        <div><dt class="inline font-semibold">推荐接入方式：</dt><dd class="inline">${escapeGuideHtml(guide.protocolHint)}</dd></div>`,
      `        <div><dt class="inline font-semibold">在售监测覆盖：</dt><dd class="inline">${escapeGuideHtml(stationText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">公开计费口径：</dt><dd class="inline">${escapeGuideHtml(unitText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">公开报价对比：</dt><dd class="inline">以目标分组实时明码标价为准，结合任务成功率与失败退款规则横向核对。</dd></div>`,
      `      </dl>`,
      `      <p class="mt-2 text-xs text-slate-500">注：本页仅展示按次公开报价、任务成功率与 30 天稳定性等可核验证据，不套用文本对话计量方式；仅对明确列入风险黑名单的渠道做隐藏处理，不重写、不抬高任何公开报价，实际扣费以分组报价与消费明细为准。</p>`,
      `    </section>`,
    ];
  } else if (!guide.monthlyReferenceEnabled) {
    benchmarkLines = [
      `    <section aria-label="公开单价对比与协议基准" class="mt-6">`,
      `      <h2 class="text-lg font-bold">${escapeGuideHtml(guide.displayName)}（${escapeGuideHtml(guide.canonical)}）公开单价对比与协议基准</h2>`,
      `      <dl class="mt-2 space-y-1 text-sm">`,
      `        <div><dt class="inline font-semibold">标准模型标识：</dt><dd class="inline">${escapeGuideHtml(guide.canonical)}（归属家族：${escapeGuideHtml(guide.family)}）</dd></div>`,
      `        <div><dt class="inline font-semibold">推荐接入协议：</dt><dd class="inline">${escapeGuideHtml(guide.protocolHint)}</dd></div>`,
      `        <div><dt class="inline font-semibold">在售监测覆盖：</dt><dd class="inline">${escapeGuideHtml(stationText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">公开单价基准：</dt><dd class="inline">${escapeGuideHtml(officialUnitText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">公开单价对比口径：</dt><dd class="inline">按每百万 Token 输入、输出与缓存读取单价横向比较，以目标分组公开报价与真实账单为准。</dd></div>`,
      `      </dl>`,
      `      <p class="mt-2 text-xs text-slate-500">注：本页仅展示每百万 Token 公开单价、30 天在线稳定性与实测验证证据，不生成基于假设用量的推算报价；仅对明确列入风险黑名单的渠道做隐藏处理，不重写、不抬高任何公开报价。</p>`,
      `    </section>`,
    ];
  } else {
    const medianText =
      medianMonthlyCny != null
        ? `${fmtMoney(medianMonthlyCny)} / 月（标准化每日 50 轮、50% 缓存命中模型）`
        : "按实时在售合规渠道动态折算";
    const officialMonText =
      officialMonthlyCny != null ? `约 ${fmtMoney(officialMonthlyCny)} / 月` : "以官方最新公开牌价为准";
    benchmarkLines = [
      `    <section aria-label="合规行情与官方基准对比" class="mt-6">`,
      `      <h2 class="text-lg font-bold">${escapeGuideHtml(guide.displayName)}（${escapeGuideHtml(guide.canonical)}）市场中位价格与协议基准</h2>`,
      `      <dl class="mt-2 space-y-1 text-sm">`,
      `        <div><dt class="inline font-semibold">标准模型标识：</dt><dd class="inline">${escapeGuideHtml(guide.canonical)}（归属家族：${escapeGuideHtml(guide.family)}）</dd></div>`,
      `        <div><dt class="inline font-semibold">推荐接入协议：</dt><dd class="inline">${escapeGuideHtml(guide.protocolHint)}</dd></div>`,
      `        <div><dt class="inline font-semibold">在售监测覆盖：</dt><dd class="inline">${escapeGuideHtml(stationText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">全网合规中位月费：</dt><dd class="inline">${escapeGuideHtml(medianText)}</dd></div>`,
      `        <div><dt class="inline font-semibold">官方参考单价：</dt><dd class="inline">${escapeGuideHtml(officialUnitText)}（同口径直连月估 ${escapeGuideHtml(officialMonText)}）</dd></div>`,
      `      </dl>`,
      `      <p class="mt-2 text-xs text-slate-500">注：仅对明确列入风险黑名单的渠道做隐藏处理，不重写、不抬高任何公开报价；本页展示公开单价、合规在售渠道参考行情与官方公开基准，实际扣费以所选分组报价与消费明细为准。</p>`,
      `    </section>`,
    ];
  }

  const lines: string[] = [
    `<section id="rp-ssr-guide" data-model-slug="${escapeGuideHtml(guide.slug)}" class="mx-auto max-w-5xl px-4 py-8 text-slate-800 dark:text-slate-200">`,
    ...headerLines,
    ...benchmarkLines,
    `    <section aria-label="典型开发与生产适用场景" class="mt-6">`,
    `      <h2 class="text-lg font-bold">典型开发与生产适用场景</h2>`,
    `      <ul class="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">`,
    ...guide.useCases.map((item) => `        <li>${escapeGuideHtml(item)}</li>`),
    `      </ul>`,
    `    </section>`,
    `    <section aria-label="中转选站四项核心核验清单" class="mt-6">`,
    `      <h2 class="text-lg font-bold">中转选站避坑与技术核验清单</h2>`,
    `      <ul class="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">`,
    ...guide.buyingChecklist.map((item) => `        <li>${escapeGuideHtml(item)}</li>`),
    `      </ul>`,
    `    </section>`,
    `    <section aria-label="常见低价陷阱与排雷警示" class="mt-6">`,
    `      <h2 class="text-lg font-bold">常见低价套路与排雷警示</h2>`,
    `      <ul class="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed">`,
    ...guide.pitfalls.map((item) => `        <li>${escapeGuideHtml(item)}</li>`),
    `      </ul>`,
    `    </section>`,
    `    <section aria-label="开发者高频常见问题解答" class="mt-6">`,
    `      <h2 class="text-lg font-bold">${escapeGuideHtml(guide.displayName)} 中转接入常见问题（FAQ）</h2>`,
    `      <div class="mt-2 space-y-3 text-sm leading-relaxed">`,
    ...guide.faqs.map(
      (f) =>
        `        <div><h3 class="font-semibold">${escapeGuideHtml(f.q)}</h3><p class="mt-1">${escapeGuideHtml(f.a)}</p></div>`,
    ),
    `      </div>`,
    `    </section>`,
    `    <nav aria-label="站内比价与验真工具导航" class="mt-6 border-t border-slate-200 pt-4 text-sm">`,
    `      <h2 class="text-base font-bold">站内比价、多站横评与测 Key 验真入口</h2>`,
    `      <ul class="mt-2 flex flex-wrap gap-4">`,
    `        <li><a href="${escapeGuideHtml(`${originClean}/stations`)}">三旗舰横评与全站稳定性排行榜</a></li>`,
    `        <li><a href="${escapeGuideHtml(`${originClean}/compare`)}">多站并排对比公开单价与稳定性证据</a></li>`,
    `        <li><a href="${escapeGuideHtml(`${originClean}/models`)}">全模型库与按量实时比价目录</a></li>`,
    `        <li><a href="${escapeGuideHtml(`${originClean}/verify`)}">一键测 Key 深度四项验真与加密仓库</a></li>`,
    `      </ul>`,
    `      <p class="mt-3 text-xs text-slate-500">热门相关模型比价指南：${peerLinks
      .map((s) => `<a href="${escapeGuideHtml(`${originClean}/model/${encodeURIComponent(s)}`)}">${escapeGuideHtml(s)}</a>`)
      .join(" · ")}</p>`,
    `    </nav>`,
    `  </article>`,
    `</section>`,
  ];

  return lines.join("\n");
}
