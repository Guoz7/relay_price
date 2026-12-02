"""Consumer-friendly visual model advantage dashboard (zero dependencies, pure inline SVG).

Renders:
1. Homepage showcase section (`home_showcase`): interactive scenario filter tabs +
   6 flagship visual advantage cards with inline SVG 4-bar capability meters,
   official-vs-relay visual cost bar, and plain-Chinese real-task cost translation
   computed live from current standard-lane CNY quotes.
2. Model detail hero board (`model_detail_board`): inline SVG 5-axis capability
   radar chart (or media visual card for image/video models) + "适合谁用 / 避坑提醒"
   + live 3-task plain-Chinese cost board ("聊 100 轮 / 读万字文 / 写代码 1 小时").

All colours resolve to CSS custom properties in assets/style.css so both light
and dark themes render crisply with zero external assets or chart libraries.
"""
from __future__ import annotations

import math
from html import escape
from typing import Any

import model_benchmarks as MB
import model_specs as MS
import pricing as P


def _e(s: Any) -> str:
    return escape(str(s), quote=True)


def _n(x: float) -> str:
    v = round(float(x), 1)
    return str(int(v)) if v == int(v) else f"{v:g}"


SCENARIO_TABS: tuple[tuple[str, str], ...] = (
    ("all", "全部主力"),
    ("code", "写代码 / Agent"),
    ("write", "写作 / 翻译"),
    ("longdoc", "读论文 / 长文档"),
    ("budget", "极省钱"),
    ("reason", "深度推理"),
)

# 5-axis order for the model detail radar chart; first 4 (with value swapped in) for homepage cards
RADAR_AXES: tuple[tuple[str, str], ...] = (
    ("code", "写代码"),
    ("reason", "深度推理"),
    ("write", "中文写作"),
    ("longdoc", "长文吞吐"),
    ("value", "省钱指数"),
)

CARD_BAR_AXES: tuple[tuple[str, str], ...] = (
    ("code", "写代码"),
    ("reason", "深度推理"),
    ("write", "中文写作"),
    ("value", "省钱指数"),
)

# Curated consumer positioning profiles for flagship & top popular models.
# Base scores are capability guides (0-100); `value` is recomputed live from actual CNY prices.
CURATED_PROFILES: dict[str, dict[str, Any]] = {
    "claude-sonnet-5-5": {
        "label": "Claude Sonnet 5.5",
        "role": "程序员首选",
        "tone": "claude",
        "tagline": "改大项目代码最稳，中文表达自然不生硬，编程工具默认主力",
        "scenarios": ("code", "write", "longdoc"),
        "scores": {"code": 96, "reason": 89, "write": 95, "longdoc": 90, "value": 76},
        "best_for": ("写大项目 / 改 Bug / 重构", "Claude Code / Cursor 日常主力", "中文长文润色与自然对话"),
        "avoid": "纯闲聊或简单翻译用它略贵，换 DeepSeek 能省 80% 以上。",
    },
    "claude-opus-5-5": {
        "label": "Claude Opus 5.5",
        "role": "难题压轴",
        "tone": "claude",
        "tagline": "啃复杂系统架构和疑难 Bug 最强，代价是单价偏高",
        "scenarios": ("code", "reason", "write"),
        "scores": {"code": 99, "reason": 96, "write": 97, "longdoc": 91, "value": 64},
        "best_for": ("攻坚架构设计 / 疑难排查", "高要求深度写作与审校", "多文件复杂 Agent 长链路"),
        "avoid": "日常问答和小改代码性价比低，建议主力用 Sonnet、遇难题再切 Opus。",
    },
    "gpt-6-astra": {
        "label": "GPT-6 Astra",
        "role": "深度推理王",
        "tone": "gpt",
        "tagline": "数学逻辑与复杂决策拉满，官网极贵但中转价差最大",
        "scenarios": ("reason", "code", "longdoc"),
        "scores": {"code": 94, "reason": 98, "write": 90, "longdoc": 92, "value": 72},
        "best_for": ("复杂数学 / 算法 / 逻辑推演", "科研分析与高难方案决策", "多步骤工具调用与规划"),
        "avoid": "官网直连极贵且超长上下文加价明显；日常轻任务不必动用重炮。",
    },
    "gpt-6.1-sol": {
        "label": "GPT-6.1 Sol",
        "role": "全能均衡",
        "tone": "gpt",
        "tagline": "响应快、各项无明显短板，办公写文案与改代码都不挑活",
        "scenarios": ("code", "write", "budget"),
        "scores": {"code": 90, "reason": 88, "write": 91, "longdoc": 89, "value": 88},
        "best_for": ("日常办公 / 润色 / 信息整理", "性价比写代码与自动化脚本", "高频多轮对话与翻译"),
        "avoid": "遇到极深架构难题不如 Opus / Astra，超大文档需留意站点长文加价。",
    },
    "deepseek-v4.1-flash": {
        "label": "DeepSeek V4.1 Flash",
        "role": "性价比王",
        "tone": "deepseek",
        "tagline": "国产白菜价主力，写中文、翻译、日常聊天和轻代码几乎不心疼",
        "scenarios": ("budget", "write", "code", "longdoc"),
        "scores": {"code": 85, "reason": 86, "write": 93, "longdoc": 88, "value": 99},
        "best_for": ("高频日常问答 / 批量翻译", "中文公众号 / 报告起草", "低成本自动化批处理与轻代码"),
        "avoid": "超复杂跨文件前端/工程重构稳定性弱于 Claude Sonnet/Opus。",
    },
    "gemini-4-carbon": {
        "label": "Gemini 4 Carbon",
        "role": "长文多模态",
        "tone": "gemini",
        "tagline": "百万级超长文档 + 看图读表能力突出，整本财报论文一次喂进去",
        "scenarios": ("longdoc", "reason", "write"),
        "scores": {"code": 88, "reason": 91, "write": 88, "longdoc": 98, "value": 82},
        "best_for": ("整篇论文 / 财报 / 合同精读", "看图识表 / 截图解析", "多资料汇总对比与资料研究"),
        "avoid": "单次最大输出相对克制，写超长工程代码文件通常不如 Claude 顺手。",
    },
    "claude-haiku-5-5": {
        "label": "Claude Haiku 5.5",
        "role": "极速轻量",
        "tone": "claude",
        "tagline": "Claude 家族里的轻量快枪手，响应极快、价格只有 Sonnet 的零头",
        "scenarios": ("budget", "write"),
        "scores": {"code": 78, "reason": 76, "write": 85, "longdoc": 84, "value": 95},
        "best_for": ("快速客服 / 分类 / 摘要", "高频低延迟对话与草稿", "作为 Agent 里的便宜子任务模型"),
        "avoid": "复杂推理和大项目重构能力有限，重要代码建议交给 Sonnet。",
    },
    "claude-fable-5-2": {
        "label": "Claude Fable 5.2",
        "role": "旗舰高阶",
        "tone": "claude",
        "tagline": "面向高难推理与长文创作的高阶旗舰，适合极高容错成本的专业任务",
        "scenarios": ("reason", "code", "write"),
        "scores": {"code": 98, "reason": 97, "write": 96, "longdoc": 92, "value": 52},
        "best_for": ("极高难度推理与代码审计", "专业长文创作与深度研究", "关键生产决策辅助"),
        "avoid": "成本很高，不适合做日常闲聊或批量简单文本处理。",
    },
    "gemini-3.8-flash": {
        "label": "Gemini 3.8 Flash",
        "role": "省钱长文",
        "tone": "gemini",
        "tagline": "超便宜又带大上下文和多模态，批量读文档和看图非常划算",
        "scenarios": ("budget", "longdoc"),
        "scores": {"code": 79, "reason": 80, "write": 82, "longdoc": 93, "value": 96},
        "best_for": ("批量长文档摘要 / 信息抽取", "低成本图片文字解析", "高频日常问答与轻度辅助"),
        "avoid": "深度逻辑推理与复杂代码能力弱于主力旗舰。",
    },
    "gpt-6.2-astra": {
        "label": "GPT-6.2 Astra",
        "role": "新代旗舰",
        "tone": "gpt",
        "tagline": "OpenAI 最新高阶推理旗舰，Artificial Analysis 综合榜稳居前列",
        "scenarios": ("reason", "code", "longdoc"),
        "scores": {"code": 96, "reason": 99, "write": 92, "longdoc": 94, "value": 66},
        "best_for": ("高难度算法与科学推理", "复杂工程拆解与长程决策", "百万级长上下文复杂任务"),
        "avoid": "单次调用成本高于 GPT-6.1 Sol，日常轻度办公优先选轻量或中等型号。",
    },
    "gemini-4-neon": {
        "label": "Gemini 4 Neon",
        "role": "全能高速",
        "tone": "gemini",
        "tagline": "Google 新一代高智高速旗舰，百万上下文且推理与代码能力齐头并进",
        "scenarios": ("reason", "code", "longdoc"),
        "scores": {"code": 94, "reason": 96, "write": 90, "longdoc": 98, "value": 74},
        "best_for": ("整仓代码或整篇资料一次读完", "兼顾智能度与生成速度", "跨文档分析与研究"),
        "avoid": "部分中转站高思考档位计费不同，下单前核对是否按通用倍率计价。",
    },
    "kimi-k3.1-pro": {
        "label": "Kimi K3.1 Pro",
        "role": "国产尖兵",
        "tone": "deepseek",
        "tagline": "OpenRouter 开发者付费市占前三，长文本中文与深度编程兼备",
        "scenarios": ("code", "write", "longdoc"),
        "scores": {"code": 91, "reason": 90, "write": 95, "longdoc": 94, "value": 85},
        "best_for": ("长文中文研报与报告撰稿", "较高性价比的编程与工具调用", "长篇技术文档理解与摘要"),
        "avoid": "极端复杂架构重构稳定性略逊于 Claude Opus 5.5，不同渠道延迟差异较大。",
    },
    "glm-5.3": {
        "label": "GLM-5.3",
        "role": "国产通用",
        "tone": "deepseek",
        "tagline": "OpenRouter 热门中文与工具调用模型，综合成本低于海外同档旗舰",
        "scenarios": ("write", "budget", "code"),
        "scores": {"code": 86, "reason": 85, "write": 92, "longdoc": 88, "value": 92},
        "best_for": ("中文业务文案与客服问答", "常规自动化流程与工具调用", "预算敏感的日常生产接入"),
        "avoid": "高阶科研数学推理与极深前端重构不如第一梯队海外旗舰。",
    },
    "glm-5.3-flash": {
        "label": "GLM-5.3 Flash",
        "role": "极速省钱",
        "tone": "deepseek",
        "tagline": "OpenRouter 全网 Token 消耗前三的国产极速版，低延迟高并发极省钱",
        "scenarios": ("budget", "write"),
        "scores": {"code": 78, "reason": 78, "write": 87, "longdoc": 84, "value": 98},
        "best_for": ("海量高频问答与自动摘要", "低成本客服与结构化提取", "并发吞吐敏感型应用"),
        "avoid": "深度逻辑推演与大型项目架构能力有限，难题建议切主力旗舰。",
    },
    "gpt-6.2-sol": {
        "label": "GPT-6.2 Sol",
        "role": "新款均衡",
        "tone": "gpt",
        "tagline": "OpenAI 新代日常主力，推理显著增强的同时比 Astra 更快更省钱",
        "scenarios": ("code", "write", "reason"),
        "scores": {"code": 93, "reason": 93, "write": 92, "longdoc": 91, "value": 80},
        "best_for": ("高性价比复杂办公与分析", "日常编程与自动化 Agent", "均衡速度与准确率的生产场景"),
        "avoid": "超难科研数学仍略低于 Astra，日常批处理可选更便宜的轻量档。",
    },
    "gpt-6-sol": {
        "label": "GPT-6 Sol",
        "role": "成熟全能",
        "tone": "gpt",
        "tagline": "接入站点最广的通用 GPT 型号之一，稳定兼容各类客户端与插件",
        "scenarios": ("write", "code", "budget"),
        "scores": {"code": 88, "reason": 87, "write": 90, "longdoc": 88, "value": 86},
        "best_for": ("通用对话、翻译与文档整理", "老项目稳定替换与工具调用", "多站比价选择空间极大"),
        "avoid": "新项目可优先看同价位的 GPT-6.1 Sol 或 6.2 Sol 获得更高能力上限。",
    },
    "gpt-6-luna": {
        "label": "GPT-6 Luna",
        "role": "OpenAI 轻量",
        "tone": "gpt",
        "tagline": "OpenRouter Token 用量榜前列，低延迟高性价比的轻量级 GPT 主力",
        "scenarios": ("budget", "write"),
        "scores": {"code": 80, "reason": 79, "write": 86, "longdoc": 85, "value": 95},
        "best_for": ("高频分类标注、摘要与翻译", "高并发对话与轻量 Agent 节点", "预算有限但必须走 OpenAI 生态"),
        "avoid": "不适合独立承担复杂跨文件重构或高难数学证明。",
    },
    "gpt-6.1-terra": {
        "label": "GPT-6.1 Terra",
        "role": "稳健办公",
        "tone": "gpt",
        "tagline": "面向通用企业任务与长文处理的稳健型 GPT 档位，输出风格克制规范",
        "scenarios": ("write", "longdoc"),
        "scores": {"code": 86, "reason": 87, "write": 89, "longdoc": 90, "value": 84},
        "best_for": ("长文结构化汇总与公文写作", "企业流程问答与知识库检索", "稳定工具调用"),
        "avoid": "复杂代码工程通常不如 Claude Sonnet/Opus 或 GPT-6.2 Astra。",
    },
    "gpt-5": {
        "label": "GPT-5",
        "role": "经典主力",
        "tone": "gpt",
        "tagline": "在 Aider Polyglot 等权威编程评测拿下高分的经典全能旗舰，生态极成熟",
        "scenarios": ("code", "reason", "write"),
        "scores": {"code": 93, "reason": 92, "write": 90, "longdoc": 89, "value": 82},
        "best_for": ("成熟项目代码生成与修改", "稳定多步逻辑推理", "广泛适配旧版工具链"),
        "avoid": "新代 GPT-6.1/6.2 系列在同价位上进一步拉高了上限，可对比后选用。",
    },
    "o3": {
        "label": "OpenAI o3",
        "role": "专精推理",
        "tone": "gpt",
        "tagline": "主打长链深度思考的经典推理模型，擅长竞赛级数学与复杂逻辑拆解",
        "scenarios": ("reason", "code"),
        "scores": {"code": 91, "reason": 95, "write": 82, "longdoc": 85, "value": 74},
        "best_for": ("算法题、数理推导与科学分析", "高难度 Bug 根因定位", "需要严谨分步验证的决策"),
        "avoid": "思考耗时较长，不适合简单问答、文案润色或即时对话。",
    },
    "o4-mini": {
        "label": "OpenAI o4-mini",
        "role": "轻量推理",
        "tone": "gpt",
        "tagline": "高性价比轻量推理型号，用极低花费换取不错的数学与代码推理能力",
        "scenarios": ("reason", "budget", "code"),
        "scores": {"code": 86, "reason": 88, "write": 80, "longdoc": 83, "value": 92},
        "best_for": ("低成本刷题、脚本编写与数据校验", "批量推理型流水线任务", "预算有限的逻辑辅助"),
        "avoid": "中文文采和开放式创意写作不是它的强项。",
    },
    "claude-fable-5-1": {
        "label": "Claude Fable 5.1",
        "role": "高阶创作",
        "tone": "claude",
        "tagline": "兼具高深度推理与细腻表达的 Claude 高阶型号，覆盖 1,300+ 中转站",
        "scenarios": ("write", "reason", "code"),
        "scores": {"code": 93, "reason": 92, "write": 96, "longdoc": 90, "value": 68},
        "best_for": ("深度长文写作与专业内容审校", "复杂代码分析与设计文档", "高语感要求的双语创作"),
        "avoid": "与 Fable 5.2 价格接近时优先看新版 5.2，日常轻问答用 Haiku/DeepSeek 更划算。",
    },
    "claude-opus-5": {
        "label": "Claude Opus 5",
        "role": "稳健重器",
        "tone": "claude",
        "tagline": "全网接入站点数领先的经典 Claude 旗舰，复杂任务表现稳定",
        "scenarios": ("code", "reason", "write"),
        "scores": {"code": 95, "reason": 93, "write": 95, "longdoc": 89, "value": 66},
        "best_for": ("系统架构分析与高要求写作", "多站比价寻找稳定渠道", "已有成熟 Prompt 的生产迁移"),
        "avoid": "同价位优先评估新一代 Opus 5.5，可获得更强榜单表现。",
    },
    "claude-sonnet-5": {
        "label": "Claude Sonnet 5",
        "role": "高覆盖主力",
        "tone": "claude",
        "tagline": "超 1,500 家站点收录的均衡编程写作模型，价格与能力兼顾",
        "scenarios": ("code", "write"),
        "scores": {"code": 93, "reason": 86, "write": 93, "longdoc": 88, "value": 78},
        "best_for": ("常规工程开发与代码补全", "中文文案起草与润色", "需要极多备用渠道的稳定业务"),
        "avoid": "若同站已有同价 Sonnet 5.5，建议直接选用 5.5。",
    },
    "claude-opus-4-8": {
        "label": "Claude Opus 4.8",
        "role": "经典高分",
        "tone": "claude",
        "tagline": "LiveBench 无污染评测高分代表，代码工程与指令遵循口碑极佳",
        "scenarios": ("code", "reason"),
        "scores": {"code": 94, "reason": 92, "write": 93, "longdoc": 88, "value": 70},
        "best_for": ("复杂工程排障与严谨代码审查", "遵循长指令集的自动化流程", "稳定替代旧版工作流"),
        "avoid": "单价不低，简单摘要与闲聊性价比偏弱。",
    },
    "claude-opus-4-5": {
        "label": "Claude Opus 4.5",
        "role": "SWE 高分",
        "tone": "claude",
        "tagline": "SWE-bench Verified 历史单模型高分纪录保持者之一，真实修 Bug 实力过硬",
        "scenarios": ("code", "reason"),
        "scores": {"code": 94, "reason": 90, "write": 92, "longdoc": 87, "value": 72},
        "best_for": ("真实开源仓库 Bug 修复与工程验证", "成熟 Claude Code 工作流", "高质量中文润色"),
        "avoid": "新版 Opus 5.5 / Sonnet 5.5 在综合推理上更进一步，可按差价灵活选择。",
    },
    "gemini-4-hydrogen": {
        "label": "Gemini 4 Hydrogen",
        "role": "百万长文",
        "tone": "gemini",
        "tagline": "Artificial Analysis 综合前十的 Google 旗舰档，长文档解析与推理兼具",
        "scenarios": ("longdoc", "reason", "code"),
        "scores": {"code": 90, "reason": 93, "write": 88, "longdoc": 97, "value": 80},
        "best_for": ("超长 PDF / 代码仓库整体研读", "多模态图表提取与问答", "兼顾高智与较大吞吐"),
        "avoid": "高阶编程细粒度改写略逊于 Claude Sonnet/Opus。",
    },
    "gemini-4-argon": {
        "label": "Gemini 4 Argon",
        "role": "高性价比长文",
        "tone": "gemini",
        "tagline": "OpenRouter 信息抽取与角色扮演热门主力，大上下文下保持友好价格",
        "scenarios": ("longdoc", "budget", "write"),
        "scores": {"code": 86, "reason": 88, "write": 89, "longdoc": 95, "value": 89},
        "best_for": ("大批量资料抽取与知识库问答", "长剧情互动对话与创意辅助", "预算友好的长文多模态任务"),
        "avoid": "极端复杂数学/代码攻坚建议切 Neon 或 Carbon。",
    },
    "gemini-3-pro": {
        "label": "Gemini 3 Pro",
        "role": "多模态经典",
        "tone": "gemini",
        "tagline": "SWE-bench Verified 与多语言榜均有亮眼成绩的成熟多模态长文模型",
        "scenarios": ("longdoc", "code"),
        "scores": {"code": 88, "reason": 88, "write": 86, "longdoc": 94, "value": 85},
        "best_for": ("整篇文档、音视频及图文综合理解", "多语言代码与文档处理", "成熟渠道稳定接入"),
        "avoid": "同价位可优先对比新一代 Gemini 4 系列。",
    },
    "gemini-2.5-pro": {
        "label": "Gemini 2.5 Pro",
        "role": "口碑长文",
        "tone": "gemini",
        "tagline": "在 Aider Polyglot 拿下 83%+ 高分的经典口碑型号，长文代码理解扎实",
        "scenarios": ("longdoc", "code", "budget"),
        "scores": {"code": 88, "reason": 87, "write": 85, "longdoc": 94, "value": 88},
        "best_for": ("长上下文代码库问答与排障", "高性价比论文与财报阅读", "多站低价备用路由"),
        "avoid": "最新榜单实力已被 Gemini 4 系列拉开差距。",
    },
    "deepseek-v4-pro": {
        "label": "DeepSeek V4 Pro",
        "role": "国产深度",
        "tone": "deepseek",
        "tagline": "国产高性价比深度思考主力，中文逻辑写作与日常开发开销极低",
        "scenarios": ("budget", "write", "reason"),
        "scores": {"code": 86, "reason": 88, "write": 93, "longdoc": 85, "value": 96},
        "best_for": ("中文深度分析、文章撰写与润色", "低成本代码辅助与数学推导", "国内业务稳定主力"),
        "avoid": "原生看图多模态支持依赖中转站配置，使用前核对接口能力。",
    },
    "deepseek-v4-flash": {
        "label": "DeepSeek V4 Flash",
        "role": "极速白菜价",
        "tone": "deepseek",
        "tagline": "OpenRouter 请求量榜常客，首字响应快、极低单价适合海量调用",
        "scenarios": ("budget", "write"),
        "scores": {"code": 80, "reason": 81, "write": 89, "longdoc": 84, "value": 99},
        "best_for": ("海量翻译、摘要、标签分类", "个人高频日常问答完全不心疼", "低延迟自动化流水线"),
        "avoid": "新版 DeepSeek V4.1 Flash 速度与能力更强，优先选 4.1。",
    },
    "hy4-flash": {
        "label": "腾讯混元 HY4 Flash",
        "role": "国产爆量",
        "tone": "deepseek",
        "tagline": "OpenRouter 周调用量稳居前二（30T+/周），中文理解与高并发极具性价比",
        "scenarios": ("budget", "write"),
        "scores": {"code": 79, "reason": 80, "write": 90, "longdoc": 85, "value": 98},
        "best_for": ("高并发中文内容生成与营销文案", "极低成本客服问答与批处理", "需要极快吞吐的轻量业务"),
        "avoid": "高阶英文科研或大型多文件代码工程建议使用顶级旗舰。",
    },
    "hy4": {
        "label": "腾讯混元 HY4",
        "role": "开源强将",
        "tone": "deepseek",
        "tagline": "Artificial Analysis 开源模型榜前列，中文创作与综合推理兼顾",
        "scenarios": ("write", "budget", "reason"),
        "scores": {"code": 84, "reason": 85, "write": 92, "longdoc": 86, "value": 93},
        "best_for": ("中文报告写作与逻辑梳理", "开源权重生态低成本替代", "常规代码与办公自动化"),
        "avoid": "支持该型号的中转站数量较 DeepSeek 略少，注意核对可用站。",
    },
    "minimax-m3.1-flash": {
        "label": "MiniMax M3.1 Flash",
        "role": "高并发对话",
        "tone": "deepseek",
        "tagline": "OpenRouter 周榜前十热门国产模型，对话自然流畅、高频调用成本极低",
        "scenarios": ("budget", "write"),
        "scores": {"code": 81, "reason": 82, "write": 90, "longdoc": 88, "value": 97},
        "best_for": ("多轮陪伴对话与角色扮演", "高并发中文文案与轻量 Agent", "极低预算下的日常主力"),
        "avoid": "极端复杂的数学/系统架构任务建议交由顶级闭源旗舰。",
    },
    "kimi-k3": {
        "label": "Kimi K3",
        "role": "长文经典",
        "tone": "deepseek",
        "tagline": "超千家中转站收录的国产长文本主力，中文资料总结与办公体验扎实",
        "scenarios": ("longdoc", "write", "budget"),
        "scores": {"code": 85, "reason": 86, "write": 93, "longdoc": 93, "value": 92},
        "best_for": ("长篇中文文档精读与摘要", "公文/研报起草与润色", "多站低价渠道丰富"),
        "avoid": "需要更强编程与推理上限时，优先看升级版 Kimi K3.1 Pro。",
    },
    "qwen3.8-27b": {
        "label": "Qwen3.8 27B",
        "role": "极速开源",
        "tone": "deepseek",
        "tagline": "OpenRouter 生产实测吞吐高达 700+ tok/s，首字延迟极低的轻量开源快枪手",
        "scenarios": ("budget", "code"),
        "scores": {"code": 82, "reason": 81, "write": 86, "longdoc": 84, "value": 98},
        "best_for": ("对延迟极度敏感的实时补全与交互", "低成本批量数据提取与格式化", "轻量中文业务自动化"),
        "avoid": "参数量级受限，复杂长程规划与深度代码重构不及大型旗舰。",
    },
    "grok-4": {
        "label": "Grok 4",
        "role": "直率强推理",
        "tone": "gpt",
        "tagline": "在 Aider Polyglot 等硬核榜单跻身前列，回答直接少废话、擅长技术排障",
        "scenarios": ("reason", "code"),
        "scores": {"code": 90, "reason": 93, "write": 85, "longdoc": 88, "value": 78},
        "best_for": ("硬核数理推理与开放式技术排查", "直截了当的观点对比与分析", "双语资料快速剖析"),
        "avoid": "中文文风偏直译感，细腻中文创作不如 Claude 或国产大模型。",
    },
}

FAMILY_FALLBACKS: dict[str, dict[str, Any]] = {
    "claude": {
        "role": "编程写作系",
        "tone": "claude",
        "tagline": "Anthropic Claude 系列，普遍擅长代码工程、指令遵循与自然中文表达",
        "scores": {"code": 88, "reason": 84, "write": 90, "longdoc": 84, "value": 74},
        "best_for": ("代码编写与重构", "自然流畅的中文写作", "工具调用与多轮协作"),
        "avoid": "中转站常混有低价逆向分组，生产使用建议选常规按量组并核对缓存价。",
    },
    "gpt": {
        "role": "通用全能系",
        "tone": "gpt",
        "tagline": "OpenAI GPT 系列，生态兼容性最好，覆盖日常办公、推理与开发全场景",
        "scores": {"code": 86, "reason": 86, "write": 86, "longdoc": 82, "value": 78},
        "best_for": ("日常问答 / 办公写作", "通用代码与工具调用", "几乎所有客户端开箱即用"),
        "avoid": "高阶旗舰档单价偏高，高频日常使用建议挑选轻中量型号或关注中转折扣。",
    },
    "deepseek": {
        "role": "国产省钱系",
        "tone": "deepseek",
        "tagline": "DeepSeek 系列，主打极高性价比、强中文语感与不错的数学代码能力",
        "scores": {"code": 83, "reason": 85, "write": 91, "longdoc": 82, "value": 96},
        "best_for": ("高频中文写作与翻译", "极致省钱的日常对话与批处理", "性价比较高的代码与推理辅助"),
        "avoid": "部分旧版或精简版不支持看图；选站时留意是否支持缓存读进一步省钱。",
    },
    "gemini": {
        "role": "长文多模态",
        "tone": "gemini",
        "tagline": "Google Gemini 系列，以大上下文吞吐和图片/文档多模态理解见长",
        "scores": {"code": 82, "reason": 84, "write": 83, "longdoc": 94, "value": 85},
        "best_for": ("长文档 / PDF / 资料精读", "截图、图表等多模态理解", "大上下文信息汇总"),
        "avoid": "部分中转站走兼容转换层可能丢失原生多模态细节，看图场景建议先实测。",
    },
    "qwen": {
        "role": "中文实用系",
        "tone": "deepseek",
        "tagline": "通义千问 Qwen 系列，中文理解扎实、调用成本友好，适合国内业务与日常助手",
        "scores": {"code": 82, "reason": 82, "write": 89, "longdoc": 82, "value": 92},
        "best_for": ("中文文案与电商/办公内容", "低成本业务自动化调用", "代码与多语言翻译辅助"),
        "avoid": "不同尺寸版本能力差异较大，选型时请核对具体参数规模与上下文长度。",
    },
    "grok": {
        "role": "直率推理系",
        "tone": "gpt",
        "tagline": "xAI Grok 系列，风格直接、推理响应快，适合开放式问答与信息分析",
        "scores": {"code": 83, "reason": 86, "write": 82, "longdoc": 82, "value": 80},
        "best_for": ("直接不绕弯的问答分析", "逻辑推理与技术排查", "轻量英文/双语资料解读"),
        "avoid": "中文细腻文风与代码生态适配略弱于 Claude/DeepSeek。",
    },
    "other": {
        "role": "特色型号",
        "tone": "neutral",
        "tagline": "按站点公开报价收录的特色模型，建议结合下方规格与站点报价按需选用",
        "scores": {"code": 75, "reason": 75, "write": 78, "longdoc": 76, "value": 82},
        "best_for": ("特定业务或生态兼容需求", "对比多站差价与可用分组", "按实际测试效果灵活切换"),
        "avoid": "小众模型各站映射与计费差异较大，大额充值前建议先小额实测。",
    },
}

MEDIA_KEYWORDS = ("image", "flux", "dall", "midjourney", "mj-", "ideogram", "recraft", "sdxl", "kling", "sora", "veo", "runway", "luma", "vidu", "minimax-h", "hailuo", "wan2", "seedance", "jimeng", "tts", "whisper", "speech", "audio")


def _is_media(canon: str, family: str, cheap: P.Quote | None) -> bool:
    low = canon.lower()
    if family in ("image", "video", "audio"):
        return True
    if cheap and cheap.kind == "call":
        return True
    return any(k in low for k in MEDIA_KEYWORDS)


def fmt_task_cny(v: float | None) -> str:
    """Ordinary-person CNY formatter for real-world task costs."""
    if v is None or v < 0:
        return "—"
    if v == 0:
        return "¥0"
    if v < 0.005:
        return "不到 1 分"
    if v < 0.1:
        return f"约 {v * 100:.1f} 分"
    if v < 10:
        return f"¥{v:.2f}"
    if v < 100:
        return f"¥{v:.1f}"
    return f"¥{v:.0f}"


def compute_value_score(in_cny: float | None, out_cny: float | None, fallback: int = 75) -> int:
    """Monotonic 20-99 cost-effectiveness index derived live from 3:1 CNY mix price."""
    if in_cny is None or in_cny < 0:
        return fallback
    o = out_cny if (out_cny is not None and out_cny >= 0) else in_cny * 4.0
    mix_cny = (3.0 * in_cny + o) / 4.0
    if mix_cny <= 0.05:
        return 99
    raw = 95.0 - 24.0 * math.log10(max(0.1, mix_cny) / 0.2)
    return int(round(max(20.0, min(99.0, raw))))


def real_task_costs(
    in_cny: float | None,
    out_cny: float | None,
    cache_cny: float | None = None,
) -> dict[str, float | None]:
    """Translate per-1M-token CNY prices into 3 concrete consumer task budgets.

    - chat100: 100 turns casual chat (0.15M input + 0.03M output)
    - doc10k:  reading/translating one 10k-Chinese-char article (0.02M input + 0.006M output)
    - code1h:  1 hour coding agent session (0.35M cache read + 0.10M input + 0.05M output;
               if cache_cny unavailable, falls back to 0.45M input + 0.05M output)
    """
    if in_cny is None or in_cny < 0:
        return {"chat100": None, "doc10k": None, "code1h": None}
    o = out_cny if (out_cny is not None and out_cny >= 0) else in_cny
    chat100 = 0.15 * in_cny + 0.03 * o
    doc10k = 0.02 * in_cny + 0.006 * o
    if cache_cny is not None and cache_cny >= 0:
        code1h = 0.35 * cache_cny + 0.10 * in_cny + 0.05 * o
    else:
        code1h = 0.45 * in_cny + 0.05 * o
    return {"chat100": chat100, "doc10k": doc10k, "code1h": code1h}


# Plain-language monthly usage profiles ("中度" level). Token volumes are in millions and reuse the same
# per-task assumptions as real_task_costs (1 万汉字 ≈ 2 万 token input; chat turn ≈ 1.5k in + 300 out).
OFFICIAL_PLAN_USD_DEFAULT = 20.0
MONTHLY_PROFILES: dict[str, dict[str, Any]] = {
    "chat": {"label": "每天聊 30 轮", "in": 1.35, "out": 0.27},                      # 9 × chat100
    "pdf": {"label": "每天读 1 篇 3 万字 PDF", "in": 1.8, "out": 0.54},               # 90 × doc10k
    "translate": {"label": "每天翻译 3 万字网页 / 文献", "in": 1.8, "out": 1.8},      # 译文约与原文等长
    "code": {"label": "每月写代码 22 小时", "in": 2.2, "out": 1.1, "cache": 7.7},     # 22 × code1h
    "media": {"label": "每月画 30 张图", "calls": 30},
}
USAGE_LEVELS: tuple[tuple[str, str, float], ...] = (("light", "轻度", 1 / 3), ("mid", "中度", 1.0), ("heavy", "重度", 3.0))


def official_plan_cny(cfg: dict[str, Any]) -> float:
    """Official consumer membership reference (e.g. ChatGPT Plus / Claude Pro list price) in CNY, from config rate."""
    usd = float(cfg.get("official_plan_usd_month", OFFICIAL_PLAN_USD_DEFAULT) or OFFICIAL_PLAN_USD_DEFAULT)
    return round(usd * float(cfg.get("usd_cny_rate", 6.67)))


def monthly_cost(
    task: str,
    in_cny: float | None = None,
    out_cny: float | None = None,
    cache_cny: float | None = None,
    call_cny: float | None = None,
    level: float = 1.0,
) -> float | None:
    """Monthly CNY for a plain-language usage profile; None when the needed real price is missing (never guessed)."""
    prof = MONTHLY_PROFILES.get(task)
    if not prof:
        return None
    if "calls" in prof:
        if call_cny is None or call_cny < 0:
            return None
        return prof["calls"] * call_cny * level
    if in_cny is None or in_cny < 0:
        return None
    o = out_cny if (out_cny is not None and out_cny >= 0) else in_cny
    tok_in, tok_cache = prof["in"], prof.get("cache", 0.0)
    if tok_cache and (cache_cny is None or cache_cny < 0):
        tok_in, tok_cache = tok_in + tok_cache, 0.0
    return (tok_in * in_cny + prof["out"] * o + tok_cache * (cache_cny or 0.0)) * level


def fmt_month_cny(v: float | None) -> str:
    """Monthly budget formatter (mirrored by assets/app.js fmtMon)."""
    if v is None or v < 0:
        return "—"
    if v == 0:
        return "¥0"
    if v < 0.01:
        return "不到 1 分"
    if v < 10:
        return f"¥{v:.2f}"
    if v < 100:
        return f"¥{v:.1f}"
    return f"¥{v:.0f}"


def plan_share_txt(v: float | None, plan_cny: float) -> str:
    """'约官方会员的 x%' helper (mirrored by assets/app.js)."""
    if v is None or v < 0 or not plan_cny:
        return ""
    pct = v / plan_cny * 100.0
    if pct < 1:
        return "不到官方会员的 1%"
    if pct > 300:
        return f"约官方会员的 {pct / 100:.1f} 倍"
    return f"约官方会员的 {pct:.0f}%"


def plan_share_short(v: float | None, plan_cny: float) -> str:
    """Compact badge variant: '约官方 5%' (mirrored by assets/app.js shareShort)."""
    if v is None or v < 0 or not plan_cny:
        return ""
    pct = v / plan_cny * 100.0
    if pct < 1:
        return "不到官方 1%"
    if pct > 300:
        return f"约官方 {pct / 100:.1f} 倍"
    return f"约官方 {pct:.0f}%"


def profile_for(canon: str, family: str, sp: dict[str, Any] | None, cheap: P.Quote | None) -> dict[str, Any]:
    """Return a clean consumer profile dict (never mutates module constants)."""
    sp = sp or {}
    base = CURATED_PROFILES.get(canon)
    curated = base is not None
    if not base:
        base = FAMILY_FALLBACKS.get(family, FAMILY_FALLBACKS["other"])
    scores = dict(base["scores"])
    # Reflect real spec capabilities on fallback models
    if not curated:
        ctx = sp.get("context")
        if isinstance(ctx, (int, float)):
            if ctx >= 900_000:
                scores["longdoc"] = max(scores["longdoc"], 93)
            elif ctx <= 65_536:
                scores["longdoc"] = min(scores["longdoc"], 68)
        if sp.get("reasoning") is True:
            scores["reason"] = min(95, max(scores["reason"], 86))
        elif sp.get("reasoning") is False:
            scores["reason"] = min(scores["reason"], 72)
    if cheap and cheap.kind == "token" and cheap.input_cny is not None:
        scores["value"] = compute_value_score(cheap.input_cny, cheap.output_cny, scores["value"])
    return {
        "label": base.get("label") or canon,
        "role": base["role"],
        "tone": base["tone"],
        "tagline": base["tagline"],
        "scenarios": tuple(base.get("scenarios") or ()),
        "scores": scores,
        "best_for": tuple(base["best_for"]),
        "avoid": base["avoid"],
        "curated": curated,
    }


# ---------------------------------------------------------------- inline SVGs
def brand_icon_svg(tone: str, is_media: bool = False) -> str:
    """Lightweight geometric vector emblem (zero trademark logos, pure theme-aware SVG)."""
    if is_media:
        inner = (
            '<rect x="4" y="6" width="24" height="20" rx="4" fill="none" stroke="currentColor" stroke-width="2.2"/>'
            '<circle cx="11.5" cy="12.5" r="2.2" fill="currentColor"/>'
            '<path d="M6.5 22.5l6-6 4.5 4.2 3.5-3.2 5 5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'
        )
    elif tone == "claude":
        inner = (
            '<path d="M16 5v22M5 16h22M8.2 8.2l15.6 15.6M23.8 8.2L8.2 23.8" '
            'stroke="currentColor" stroke-width="2.3" stroke-linecap="round"/>'
            '<circle cx="16" cy="16" r="3.2" fill="var(--surface)" stroke="currentColor" stroke-width="2"/>'
        )
    elif tone == "gpt":
        inner = (
            '<polygon points="16,4.5 26,10.2 26,21.8 16,27.5 6,21.8 6,10.2" '
            'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>'
            '<circle cx="16" cy="16" r="4.2" fill="none" stroke="currentColor" stroke-width="2"/>'
        )
    elif tone == "deepseek":
        inner = (
            '<path d="M5 18c2.8-5.2 6.8-8 11-8 5.2 0 8.6 3.1 11 6-2.4 2.9-5.8 6-11 6-4.2 0-8.2-2.8-11-4z" '
            'fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/>'
            '<circle cx="19" cy="15.5" r="2.2" fill="currentColor"/>'
        )
    elif tone == "gemini":
        inner = (
            '<path d="M16 4c1.6 7 5 10.4 12 12-7 1.6-10.4 5-12 12-1.6-7-5-10.4-12-12 7-1.6 10.4-5 12-12z" '
            'fill="currentColor" fill-opacity=".22" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>'
        )
    else:
        inner = (
            '<circle cx="16" cy="16" r="10.5" fill="none" stroke="currentColor" stroke-width="2.2"/>'
            '<circle cx="16" cy="16" r="3.5" fill="currentColor"/>'
        )
    return f'<svg class="ms-ico" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">{inner}</svg>'


def mini_bars_svg(scores: dict[str, int], label: str) -> str:
    """Compact 4-row horizontal capability graphic for homepage showcase cards."""
    w, h = 256, 88
    lx, bx, bw, rx = 0, 56, 166, 254
    parts: list[str] = []
    summary_bits: list[str] = []
    for i, (key, cn) in enumerate(CARD_BAR_AXES):
        val = max(0, min(100, int(scores.get(key, 75))))
        y = 14 + i * 20
        fw = max(6.0, bw * val / 100.0)
        hi = " ms-hi" if val >= 92 else ""
        parts.append(
            f'<text class="ms-bl" x="{lx}" y="{y + 3}">{_e(cn)}</text>'
            f'<rect class="ms-bt" x="{bx}" y="{y - 5}" width="{bw}" height="8" rx="4"/>'
            f'<rect class="ms-bf{hi}" x="{bx}" y="{y - 5}" width="{_n(fw)}" height="8" rx="4"/>'
            f'<text class="ms-bv" x="{rx}" y="{y + 3}" text-anchor="end">{val}</text>'
        )
        summary_bits.append(f"{cn}{val}")
    summary = f"{label}能力指数：" + "、".join(summary_bits)
    return (
        f'<svg class="ch ms-bars" viewBox="0 0 {w} {h}" role="img" aria-label="{_e(summary)}">'
        f'<title>{_e(summary)}</title>{"".join(parts)}</svg>'
    )


def cost_compare_svg(relay_task: float | None, off_task: float | None, task_label: str = "聊 100 轮") -> str:
    """Visual 2-bar cost contrast: official direct price vs cheapest standard relay."""
    if relay_task is None or off_task is None or off_task <= 0 or relay_task <= 0:
        return ""
    w, h = 256, 44
    bx, bw = 56, 132
    mx = max(off_task, relay_task)
    ow = max(8.0, bw * (off_task / mx))
    rw = max(6.0, bw * (relay_task / mx))
    save_pct = (1.0 - relay_task / off_task) * 100.0
    save_txt = f"省 {save_pct:.0f}%" if save_pct >= 5 else ("近官网价" if save_pct >= -5 else f"贵 {-save_pct:.0f}%")
    summary = f"{task_label}花费对比：官网 {fmt_task_cny(off_task)}，中转最低 {fmt_task_cny(relay_task)}（{save_txt}）"
    body = (
        f'<text class="ms-bl" x="0" y="14">官网直连</text>'
        f'<rect class="ms-bo" x="{bx}" y="6" width="{_n(ow)}" height="8" rx="4"/>'
        f'<text class="ms-bv muted-t" x="254" y="14" text-anchor="end">{_e(fmt_task_cny(off_task))}</text>'
        f'<text class="ms-bl" x="0" y="34">中转最低</text>'
        f'<rect class="ms-br" x="{bx}" y="26" width="{_n(rw)}" height="8" rx="4"/>'
        f'<text class="ms-bv ok-t" x="254" y="34" text-anchor="end">{_e(fmt_task_cny(relay_task))}</text>'
    )
    return (
        f'<svg class="ch ms-cbar" viewBox="0 0 {w} {h}" role="img" aria-label="{_e(summary)}">'
        f'<title>{_e(summary)}</title>{body}</svg>'
    )


def model_radar_svg(scores: dict[str, int], name: str) -> str:
    """5-axis capability pentagon radar chart for /model/<slug>/ hero dashboard."""
    w, h = 308, 232
    cx, cy, rad = 154.0, 118.0, 66.0
    n = len(RADAR_AXES)

    def pt(i: int, v: float, r: float = rad) -> tuple[float, float]:
        a = -math.pi / 2 + 2 * math.pi * i / n
        rr = r * max(0.0, min(100.0, v)) / 100.0
        return cx + rr * math.cos(a), cy + rr * math.sin(a)

    def poly(vals: list[float]) -> str:
        return " ".join(f"{_n(x)},{_n(y)}" for x, y in (pt(i, v) for i, v in enumerate(vals)))

    rings = "".join(f'<polygon class="gl" points="{poly([lv] * n)}"/>' for lv in (33, 66, 100))
    spokes = "".join(f"M{_n(cx)} {_n(cy)}L{_n(x)} {_n(y)}" for x, y in (pt(i, 100) for i in range(n)))
    vals = [max(0, min(100, int(scores.get(k, 75)))) for k, _ in RADAR_AXES]
    body = rings + f'<path class="gl" d="{spokes}"/>'
    body += f'<polygon class="ms-poly" points="{poly([float(v) for v in vals])}"/>'
    dots: list[str] = []
    texts: list[str] = []
    for i, ((_k, cn), v) in enumerate(zip(RADAR_AXES, vals)):
        x, y = pt(i, float(v))
        dots.append(f'<circle class="ms-dot" cx="{_n(x)}" cy="{_n(y)}" r="3.4"/>')
        lx, ly = pt(i, 100.0, rad + 16.0)
        if i == 0:
            ly -= 5
            anchor = "middle"
        elif i in (2, 3):
            ly += 8
            anchor = "start" if lx > cx else "end"
        elif lx > cx:
            anchor = "start"
        else:
            anchor = "end"
        texts.append(
            f'<text class="ms-rl" x="{_n(lx)}" y="{_n(ly + 3)}" text-anchor="{anchor}">'
            f'{_e(cn)} <tspan class="ms-rv">{v}</tspan></text>'
        )
    summary = f"{name} 五维优势雷达图：" + "，".join(f"{cn} {v}" for (_k, cn), v in zip(RADAR_AXES, vals))
    return (
        f'<svg class="ch ms-radar" viewBox="0 0 {w} {h}" role="img" aria-label="{_e(summary)}">'
        f'<title>{_e(summary)}</title>{body}{"".join(dots)}{"".join(texts)}</svg>'
    )


def _spec_chips(sp: dict[str, Any] | None) -> str:
    sp = sp or {}
    bits: list[str] = []
    ctx = sp.get("context")
    if isinstance(ctx, (int, float)) and ctx > 0:
        bits.append(f"{MS.fmt_ctx(int(ctx))} 上下文")
    if sp.get("reasoning"):
        bits.append("深度思考")
    if sp.get("vision"):
        bits.append("可看图")
    if sp.get("tool_call"):
        bits.append("支持工具")
    return "".join(f'<span class="ms-sp">{_e(b)}</span>' for b in bits[:4])


def _min_std_cache(mp: dict[str, Any]) -> float | None:
    caches = [
        q.cache_cny for q in mp.get("rows") or []
        if q.kind == "token" and q.lane == "standard" and not (q.free or q.welfare or q.anomaly)
        and q.cache_cny is not None and q.cache_cny >= 0
    ]
    return min(caches) if caches else None


def _save_badge(relay_v: float | None, off_v: float | None) -> str:
    if not (relay_v and off_v and relay_v > 0 and off_v > 0):
        return ""
    pct = (1.0 - relay_v / off_v) * 100.0
    if pct >= 15:
        return f'<span class="badge ok">省 {pct:.0f}%</span>'
    if pct <= -10:
        return f'<span class="badge warn">高于官网</span>'
    return '<span class="badge">近官网价</span>'


def _bench_pills_compact(bench: dict[str, Any] | None) -> str:
    """Up to 3 concise verifiable ranking / market-share pills for cards & model tables."""
    if not isinstance(bench, dict):
        return ""
    pills: list[str] = []
    aa = bench.get("aa") if isinstance(bench.get("aa"), dict) else {}
    orr = bench.get("openrouter") if isinstance(bench.get("openrouter"), dict) else {}
    vals = bench.get("vals") if isinstance(bench.get("vals"), dict) else {}
    lb = bench.get("livebench") if isinstance(bench.get("livebench"), dict) else {}

    if aa.get("intelligence_index") is not None:
        rk = f"#{aa['rank']} · " if aa.get("rank") else ""
        ii_v = aa["intelligence_index"]
        pills.append(f'<span class="ms-bp aa" title="Artificial Analysis 综合智力指数">{_e(f"AA {rk}{ii_v:.1f}")}</span>')
    elif vals.get("score") is not None:
        rk = f"#{vals['rank']} · " if vals.get("rank") else ""
        vs = vals["score"]
        pills.append(f'<span class="ms-bp aa" title="Vals Index 综合评分">{_e(f"Vals {rk}{vs:.1f}")}</span>')
    elif lb.get("avg") is not None:
        lb_v = lb["avg"]
        pills.append(f'<span class="ms-bp aa" title="LiveBench 无污染评测均分">{_e(f"LiveBench {lb_v:.1f}")}</span>')

    if orr.get("spend_share_min_pct") is not None:
        pills.append(f'<span class="ms-bp share" title="OpenRouter 近 30 天开发者消费占比（Top 10 场景下界）">消费占比 ≥{orr["spend_share_min_pct"]:.1f}%</span>')
    elif orr.get("token_share_min_pct") is not None:
        pills.append(f'<span class="ms-bp share" title="OpenRouter 近 30 天全网 Token 用量占比（Top 10 场景下界）">Token 占比 ≥{orr["token_share_min_pct"]:.1f}%</span>')

    if orr.get("weekly_rank") is not None and orr.get("weekly_tokens_b"):
        tok_t = orr["weekly_tokens_b"] / 1000.0
        vol_s = f"{tok_t:.1f}T" if tok_t >= 1.0 else f"{orr['weekly_tokens_b']:.0f}B"
        pills.append(f'<span class="ms-bp vol" title="OpenRouter 近一周总调用量">周榜 #{orr["weekly_rank"]} · {vol_s}</span>')
    return "".join(pills[:3])


def bench_summary_badge(bench: dict[str, Any] | None) -> tuple[float, str]:
    """Return `(sort_value, html_badge)` for `/models/` table column."""
    if not isinstance(bench, dict):
        return (-1.0, '<span class="muted">—</span>')
    aa = bench.get("aa") if isinstance(bench.get("aa"), dict) else {}
    orr = bench.get("openrouter") if isinstance(bench.get("openrouter"), dict) else {}
    vals = bench.get("vals") if isinstance(bench.get("vals"), dict) else {}
    lb = bench.get("livebench") if isinstance(bench.get("livebench"), dict) else {}
    bits: list[str] = []
    sort_v = 0.0
    if aa.get("intelligence_index") is not None:
        rk = f"#{aa['rank']} " if aa.get("rank") else ""
        ii_v = aa["intelligence_index"]
        bits.append(f'<span class="ms-bp aa">{_e(f"AA {rk}{ii_v:.1f}")}</span>')
        sort_v = float(ii_v) * 100.0
    elif vals.get("score") is not None:
        vs = vals["score"]
        bits.append(f'<span class="ms-bp aa">{_e(f"Vals {vs:.1f}")}</span>')
        sort_v = float(vs) * 80.0
    elif lb.get("avg") is not None:
        lb_v = lb["avg"]
        bits.append(f'<span class="ms-bp aa">{_e(f"LB {lb_v:.1f}")}</span>')
        sort_v = float(lb_v) * 60.0
    if orr.get("spend_share_min_pct") is not None:
        bits.append(f'<span class="ms-bp share">≥{orr["spend_share_min_pct"]:.1f}%</span>')
        sort_v = max(sort_v, float(orr["spend_share_min_pct"]) * 50.0)
    elif orr.get("token_share_min_pct") is not None:
        bits.append(f'<span class="ms-bp share">Tok ≥{orr["token_share_min_pct"]:.1f}%</span>')
        sort_v = max(sort_v, float(orr["token_share_min_pct"]) * 30.0)
    elif orr.get("weekly_rank") is not None:
        bits.append(f'<span class="ms-bp vol">周榜 #{orr["weekly_rank"]}</span>')
        sort_v = max(sort_v, 30.0 - float(orr["weekly_rank"]))
    if not bits:
        return (-1.0, '<span class="muted">—</span>')
    return (sort_v, f'<span class="ms-tbl-bp">{"".join(bits[:2])}</span>')


def _fmt_price_cny(v: float | None) -> str:
    if v is None:
        return "—"
    if v == 0:
        return "¥0"
    if v >= 100:
        return f"¥{v:.0f}"
    if v >= 1:
        return f"¥{v:.2f}"
    if v >= 0.01:
        return f"¥{v:.3f}".rstrip("0").rstrip(".")
    return f"¥{v:.4f}".rstrip("0").rstrip(".")


def authority_panel(bench: dict[str, Any] | None, updated_date: str = "") -> str:
    """Compact 1-line verifiable authority strip + folded `<details>` breakdown table for `/model/<slug>/`."""
    if not isinstance(bench, dict) or not bench:
        return ""
    aa = bench.get("aa") if isinstance(bench.get("aa"), dict) else {}
    vals = bench.get("vals") if isinstance(bench.get("vals"), dict) else {}
    orr = bench.get("openrouter") if isinstance(bench.get("openrouter"), dict) else {}
    lb = bench.get("livebench") if isinstance(bench.get("livebench"), dict) else {}
    swe = bench.get("swebench_verified") if isinstance(bench.get("swebench_verified"), dict) else {}
    aider = bench.get("aider") if isinstance(bench.get("aider"), dict) else {}

    strip_items: list[str] = []
    tbl_rows: list[str] = []
    preview_bits: list[str] = []

    if aa.get("intelligence_index") is not None:
        ii = float(aa["intelligence_index"])
        tot = int(aa.get("total_ranked") or 0)
        rk_short = f'#{aa["rank"]}/{tot}' if (aa.get("rank") and tot) else (f'#{aa["rank"]}' if aa.get("rank") else "实测")
        ow_tag = ' <span class="badge ok">开源</span>' if aa.get("open_weights") else ""
        strip_items.append(f'<span>AA 智力 <b>{ii:.1f}</b> <small class="muted">({rk_short})</small>{ow_tag}</span>')
        aa_notes: list[str] = []
        if aa.get("variant"):
            aa_notes.append(f'{aa["variant"]} 档')
        if aa.get("coding") is not None:
            aa_notes.append(f'代码 FrontierCode {aa["coding"]:.1f}%')
            preview_bits.append(f'FrontierCode {aa["coding"]:.1f}%')
        if aa.get("hle") is not None:
            aa_notes.append(f'高难 HLE {aa["hle"]:.1f}%')
        if aa.get("gpqa") is not None:
            aa_notes.append(f'GPQA {aa["gpqa"]:.1f}%')
        if aa.get("omniscience") is not None:
            aa_notes.append(f'知识准确 {aa["omniscience"]:.1f}')
        if aa.get("open_weights"):
            aa_notes.append("开源权重")
        tbl_rows.append(
            f'<tr><td class="mn">Artificial Analysis 智力指数</td><td class="n"><b>{ii:.1f}</b> / 100</td>'
            f'<td class="n">{_e(rk_short)}</td><td class="muted">{_e(" · ".join(aa_notes) or "综合基准")}</td></tr>'
        )

    sh_val = orr.get("spend_share_min_pct")
    tk_val = orr.get("token_share_min_pct")
    if sh_val is not None or tk_val is not None or orr.get("weekly_rank") is not None:
        or_notes: list[str] = []
        if sh_val is not None:
            rk_s = f'#{orr["spend_rank"]}' if orr.get("spend_rank") else "Top 10 汇总"
            strip_items.append(f'<span>消费市占 <b class="ok-txt">≥{float(sh_val):.2f}%</b> <small class="muted">({rk_s})</small></span>')
            if tk_val is not None:
                or_notes.append(f'Token 占比 ≥{float(tk_val):.1f}%')
        elif tk_val is not None:
            rk_s = f'#{orr["token_rank"]}' if orr.get("token_rank") else "Top 10 汇总"
            strip_items.append(f'<span>Token 占比 <b class="ok-txt">≥{float(tk_val):.1f}%</b> <small class="muted">({rk_s})</small></span>')
        if orr.get("weekly_rank") is not None and orr.get("weekly_tokens_b"):
            tok_t = float(orr["weekly_tokens_b"]) / 1000.0
            vol_s = f"{tok_t:.1f}T/周" if tok_t >= 1.0 else f'{float(orr["weekly_tokens_b"]):.0f}B/周'
            strip_items.append(f'<span>周榜 <b>#{orr["weekly_rank"]}</b> <small class="muted">({vol_s})</small></span>')
            or_notes.append(f'周榜 #{orr["weekly_rank"]}（{vol_s}）')
        top_scenes = orr.get("top_scenes") if isinstance(orr.get("top_scenes"), list) else []
        if top_scenes:
            sc_txts = [f'{s["label"]} #{s["rank"]} ({s["share_pct"]:.1f}%)' for s in top_scenes[:3] if isinstance(s, dict) and s.get("label")]
            if sc_txts:
                or_notes.append("热门场景：" + " · ".join(sc_txts))
                preview_bits.append(sc_txts[0])
        main_lbl = "OpenRouter 30天消费市占" if sh_val is not None else ("OpenRouter 30天 Token 占比" if tk_val is not None else "OpenRouter 周调用热度")
        main_val = f"≥{float(sh_val):.2f}%" if sh_val is not None else (f"≥{float(tk_val):.2f}%" if tk_val is not None else f'#{orr["weekly_rank"]}')
        main_rk = f'#{orr["spend_rank"]}' if (sh_val is not None and orr.get("spend_rank")) else (f'#{orr["token_rank"]}' if (tk_val is not None and orr.get("token_rank")) else "—")
        tbl_rows.append(
            f'<tr><td class="mn">{_e(main_lbl)}</td><td class="n"><b class="ok-txt">{_e(main_val)}</b></td>'
            f'<td class="n">{_e(main_rk)}</td><td class="muted">{_e(" · ".join(or_notes) or "真实开发者流量下界")}</td></tr>'
        )

    if orr.get("p50_throughput_tps"):
        tps = float(orr["p50_throughput_tps"])
        lat = orr.get("p50_latency_ms")
        lat_s = f' · 首字 {int(lat)}ms' if lat is not None else ""
        strip_items.append(f'<span>实测 <b>{tps:.0f} tok/s</b><small class="muted">{lat_s}</small></span>')
        req_n = int(orr.get("p50_requests") or 0)
        req_txt = f"样本约 {req_n / 1_000_000:.1f}M 次生产请求" if req_n >= 1_000_000 else (f"样本 {req_n:,} 次请求" if req_n >= 1000 else "生产节点中位数")
        tbl_rows.append(
            f'<tr><td class="mn">OpenRouter 实测速度</td><td class="n"><b>{tps:.0f} tok/s</b></td>'
            f'<td class="n">{f"首字 {int(lat)}ms" if lat is not None else "P50"}</td><td class="muted">{_e(req_txt)}</td></tr>'
        )

    if swe.get("resolved") is not None:
        stot = int(swe.get("total_ranked") or 0)
        srk = f'#{swe["rank"]}/{stot}' if (swe.get("rank") and stot) else (f'#{swe["rank"]}' if swe.get("rank") else "—")
        strip_items.append(f'<span>SWE-bench <b>{swe["resolved"]:.1f}%</b> <small class="muted">({srk})</small></span>')
        s_note = f'评测日期 {swe["date"]} · 单模型提交' if swe.get("date") else "单模型真实仓库修 Bug 率"
        tbl_rows.append(
            f'<tr><td class="mn">SWE-bench Verified</td><td class="n"><b>{swe["resolved"]:.1f}%</b></td>'
            f'<td class="n">{_e(srk)}</td><td class="muted">{_e(s_note)}</td></tr>'
        )

    if aider.get("pass_rate") is not None:
        atot = int(aider.get("total_ranked") or 0)
        ark = f'#{aider["rank"]}/{atot}' if (aider.get("rank") and atot) else (f'#{aider["rank"]}' if aider.get("rank") else "—")
        strip_items.append(f'<span>Aider <b>{aider["pass_rate"]:.1f}%</b> <small class="muted">({ark})</small></span>')
        a_parts = [str(x) for x in (aider.get("variant"), aider.get("date")) if x]
        tbl_rows.append(
            f'<tr><td class="mn">Aider Polyglot 编程榜</td><td class="n"><b>{aider["pass_rate"]:.1f}%</b></td>'
            f'<td class="n">{_e(ark)}</td><td class="muted">{_e(" · ".join(a_parts) or "多语言代码编辑通过率")}</td></tr>'
        )

    if vals.get("score") is not None:
        vtot = int(vals.get("total_ranked") or 0)
        vrk = f'#{vals["rank"]}/{vtot}' if (vals.get("rank") and vtot) else (f'#{vals["rank"]}' if vals.get("rank") else "—")
        if len(strip_items) < 4:
            strip_items.append(f'<span>Vals <b>{vals["score"]:.1f}</b> <small class="muted">({vrk})</small></span>')
        tbl_rows.append(
            f'<tr><td class="mn">Vals AI Index</td><td class="n"><b>{vals["score"]:.1f}</b> / 100</td>'
            f'<td class="n">{_e(vrk)}</td><td class="muted">综合任务评测基准</td></tr>'
        )

    if lb.get("avg") is not None:
        lbtot = int(lb.get("total_ranked") or 0)
        lbrk = f'#{lb["rank"]}/{lbtot}' if (lb.get("rank") and lbtot) else (f'#{lb["rank"]}' if lb.get("rank") else "—")
        if len(strip_items) < 4:
            strip_items.append(f'<span>LiveBench <b>{lb["avg"]:.1f}</b> <small class="muted">({lbrk})</small></span>')
        lb_sub = []
        if lb.get("coding") is not None:
            lb_sub.append(f'编码 {lb["coding"]:.1f}')
        if lb.get("math") is not None:
            lb_sub.append(f'数学 {lb["math"]:.1f}')
        if lb.get("version"):
            lb_sub.append(f'版本 {lb["version"]}')
        tbl_rows.append(
            f'<tr><td class="mn">LiveBench 无污染均分</td><td class="n"><b>{lb["avg"]:.1f}</b> / 100</td>'
            f'<td class="n">{_e(lbrk)}</td><td class="muted">{_e(" · ".join(lb_sub) or "无污染评测")}</td></tr>'
        )

    if not tbl_rows:
        return ""

    prev_txt = f'（{" · ".join(preview_bits[:2])}）' if preview_bits else f"（共 {len(tbl_rows)} 项权威记录）"
    dt_s = f" · 同步 {updated_date}" if updated_date else ""
    return (
        '<div class="ms-auth-compact">'
        '<div class="ms-auth-strip">'
        '<b class="ms-auth-lbl">权威实绩</b>'
        f'<div class="ms-auth-items">{"".join(strip_items)}</div>'
        '<a class="ms-auth-more" href="/leaderboard/">完整榜单 →</a>'
        '</div>'
        '<details class="ms-auth-fold">'
        f'<summary><span>展开完整多榜分项与场景明细</span><small class="muted">{_e(prev_txt)}</small></summary>'
        '<div class="tbl-wrap"><table class="plain lb-mini"><thead><tr>'
        '<th>榜单 / 维度</th><th class="n">得分 / 数值</th><th class="n">排名</th><th>补充说明</th>'
        f'</tr></thead><tbody>{"".join(tbl_rows)}</tbody></table></div>'
        '<div class="ms-auth-foot muted">来源：'
        '<a href="https://artificialanalysis.ai/leaderboards/models" target="_blank" rel="noopener noreferrer">Artificial Analysis</a> · '
        '<a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer">OpenRouter Rankings</a> · '
        '<a href="https://www.swebench.com/" target="_blank" rel="noopener noreferrer">SWE-bench</a> · '
        '<a href="https://aider.chat/docs/leaderboards/" target="_blank" rel="noopener noreferrer">Aider</a> · '
        '<a href="https://livebench.ai/" target="_blank" rel="noopener noreferrer">LiveBench</a>'
        f'{_e(dt_s)}</div>'
        '</details>'
        '</div>'
    )


# ---------------------------------------------------------------- homepage leaderboard overview
def _resolve_mp(key: str, model_pages: dict[str, Any]) -> dict[str, Any] | None:
    if key in model_pages:
        return model_pages[key]
    for cand in MB.lookup_candidates(key):
        if cand in model_pages:
            return model_pages[cand]
    return None


def _resolve_model_href(key: str, model_pages: dict[str, Any]) -> str | None:
    mp = _resolve_mp(key, model_pages)
    return f'/model/{mp["slug"]}/' if mp else None


def leaderboard_section(benchmarks_doc: dict[str, Any] | None, model_pages: dict[str, Any]) -> str:
    """Compact tabbed Top-10 comparison table + folded vendor market-share `<details>` for `/` & `/models/`."""
    if not isinstance(benchmarks_doc, dict):
        return ""
    lbs = benchmarks_doc.get("leaderboards")
    if not isinstance(lbs, dict):
        return ""
    models_map = benchmarks_doc.get("models") if isinstance(benchmarks_doc.get("models"), dict) else {}
    aa_top = lbs.get("aa_top") or []
    spend_top = lbs.get("or_spend_top") or []
    token_top = lbs.get("or_token_top") or []
    open_top = lbs.get("aa_open_top") or []
    if not (aa_top or spend_top or token_top):
        return ""

    def _clean_disp(s: str) -> str:
        s = str(s or "").strip()
        import re as _re
        return _re.sub(r"\s+\d{4}$", "", s).strip() or s

    def _build_panel(
        panel_id: str,
        col_title: str,
        rows: list[dict[str, Any]],
        val_key: str,
        unit: str,
        prefix: str,
        tone: str,
        is_default: bool,
    ) -> str:
        if not rows:
            return ""
        sliced = rows[:8]
        max_v = max((float(r.get(val_key) or 0) for r in sliced), default=1.0) or 1.0
        trs: list[str] = []
        for r in sliced:
            v = float(r.get(val_key) or 0)
            pct = max(6.0, min(100.0, (v / max_v) * 100.0))
            key = str(r.get("key") or "")
            disp = _clean_disp(str(r.get("display") or key))
            mp = _resolve_mp(key, model_pages)
            ent = models_map.get(key) if isinstance(models_map.get(key), dict) else {}
            aa_e = ent.get("aa") if isinstance(ent.get("aa"), dict) else {}
            or_e = ent.get("openrouter") if isinstance(ent.get("openrouter"), dict) else {}
            is_open = bool(r.get("open_weights") or aa_e.get("open_weights"))
            ow = ' <span class="badge ok">开源</span>' if is_open else ""
            var = f' <small class="muted">({_e(r["variant"])})</small>' if r.get("variant") else ""
            name_html = f'<a href="/model/{_e(mp["slug"])}/"><b>{_e(disp)}</b></a>{var}{ow}' if mp else f'<b>{_e(disp)}</b>{var}{ow}'
            val_txt = f"{prefix}{v:.1f}{unit}" if unit == "%" else f"{v:.1f}"
            tps = or_e.get("p50_throughput_tps")
            tps_txt = f'{float(tps):.0f} t/s' if tps else "—"
            px_txt = '<span class="muted">—</span>'
            n_txt = "—"
            if mp:
                c = mp.get("cheap") or mp.get("rec")
                n_txt = str(mp.get("n") or 0)
                if c is not None and c.kind == "token" and c.input_cny is not None:
                    px_txt = f'<span class="lb-px">{_fmt_price_cny(c.input_cny)} / {_fmt_price_cny(c.output_cny)}</span>'
                elif c is not None and c.call_cny is not None:
                    px_txt = f'<span class="lb-px">{_fmt_price_cny(c.call_cny)}/次</span>'
            trs.append(
                f'<tr><td class="n muted">#{r.get("rank", "")}</td>'
                f'<td class="mn">{name_html}</td>'
                f'<td class="n"><div class="lb-cell-bar"><span>{_e(val_txt)}</span>'
                f'<span class="lb-mbar {tone}"><i style="--w:{pct:.1f}%"></i></span></div></td>'
                f'<td class="n muted">{_e(tps_txt)}</td>'
                f'<td class="n">{px_txt}</td>'
                f'<td class="n">{_e(n_txt)}</td></tr>'
            )
        hid = "" if is_default else " hidden"
        return (
            f'<div class="tbl-wrap" data-lbpanel="{_e(panel_id)}"{hid}>'
            '<table class="qt lb-home-tbl"><thead><tr>'
            f'<th>#</th><th>模型</th><th class="n">{_e(col_title)}</th>'
            '<th class="n">实测速度</th><th class="n">全网常规最低价（¥/M）</th><th class="n">站点数</th>'
            f'</tr></thead><tbody>{"".join(trs)}</tbody></table></div>'
        )

    tab_defs = [
        ("aa", "Artificial Analysis 综合实力榜", "AA 智力指数", aa_top, "score", "", "", "aa"),
        ("spend", "OpenRouter 消费市占", "30天消费占比", spend_top, "share_pct", "%", "≥", "share"),
        ("token", "OpenRouter Token 用量", "30天 Token 占比", token_top, "share_pct", "%", "≥", "vol"),
        ("open", "开源模型实力", "AA 智力（开源）", open_top, "score", "", "", "aa"),
    ]
    active_tabs = [t for t in tab_defs if t[3]]
    btns = "".join(
        f'<button type="button" class="ms-tab{" on" if i == 0 else ""}" data-lbtab="{_e(t[0])}" '
        f'aria-pressed="{"true" if i == 0 else "false"}">{_e(t[1])}</button>'
        for i, t in enumerate(active_tabs)
    )
    panels = "".join(
        _build_panel(t[0], t[2], t[3], t[4], t[5], t[6], t[7], i == 0)
        for i, t in enumerate(active_tabs)
    )

    # Folded vendor market-share summary drawer
    ms_doc = benchmarks_doc.get("market_share") if isinstance(benchmarks_doc.get("market_share"), dict) else {}
    ps_rows = ms_doc.get("providers_spend") or []
    pt_rows = ms_doc.get("providers_tokens") or []
    prov_fold = ""
    if ps_rows or pt_rows:
        def _pv_tbl(title: str, rows: list[dict[str, Any]], tone: str) -> str:
            if not rows:
                return ""
            top_v = max((float(x.get("share_pct") or 0) for x in rows[:6]), default=1.0) or 1.0
            trs = "".join(
                f'<tr><td class="n muted">{i}</td><td class="mn">{_e(x["label"])}</td>'
                f'<td class="lb-bcol"><span class="lb-mbar {tone}"><i style="--w:{max(8.0, min(100.0, float(x["share_pct"]) / top_v * 100.0)):.1f}%"></i></span></td>'
                f'<td class="n"><b>≥{float(x["share_pct"]):.1f}%</b></td></tr>'
                for i, x in enumerate(rows[:6], 1)
            )
            return f'<div class="lb-sub-tbl"><h3>{_e(title)}</h3><table class="plain lb-mini"><tbody>{trs}</tbody></table></div>'

        hint = (
            f'消费第一 {ps_rows[0]["label"]} ≥{ps_rows[0]["share_pct"]:.1f}% · Token 用量第一 {pt_rows[0]["label"]} ≥{pt_rows[0]["share_pct"]:.1f}%'
            if (ps_rows and pt_rows) else "点击展开厂商份额对比表"
        )
        prov_fold = (
            '<details class="lb-fold">'
            f'<summary><span>AI 厂商市占格局（OpenRouter 近 30 天）</span><small class="muted">{_e(hint)}</small></summary>'
            '<div class="lb-fold-grid">'
            + _pv_tbl("谁最吸金 · 30 天开发者消费占比下界", ps_rows, "share")
            + _pv_tbl("谁用量最大 · 30 天全网 Token 占比下界", pt_rows, "vol")
            + "</div></details>"
        )

    upd = str(benchmarks_doc.get("updated_at") or "")[:10]
    dt_note = f"同步 {upd}" if upd else ""
    return (
        '<div class="lb-shell" data-lbtab-root>'
        f'<div class="lb-bar"><div class="lb-views" role="tablist" aria-label="切换权威排行榜">{btns}</div>'
        f'<span class="lb-cnt muted">{_e(dt_note)}</span></div>'
        f'{panels}'
        '</div>'
        f'{prov_fold}'
        '<p class="ms-note muted">数据源：'
        '<a href="https://artificialanalysis.ai/leaderboards/models" target="_blank" rel="noopener noreferrer">Artificial Analysis</a> · '
        '<a href="https://openrouter.ai/rankings" target="_blank" rel="noopener noreferrer">OpenRouter Rankings</a> · '
        '<a href="/leaderboard/">进入完整 6 榜高密度总表（含筛选 / 展开明细 / SWE-bench / Aider）→</a></p>'
    )


# ---------------------------------------------------------------- homepage showcase
def home_showcase(
    model_pages: dict[str, Any],
    specs: dict[str, dict[str, Any]],
    cfg: dict[str, Any],
    flagships: tuple[str, ...],
    benchmarks: dict[str, Any] | None = None,
) -> str:
    """Interactive consumer Model Advantage Board for `/` (returns '' if no flagships indexed)."""
    rate = float(cfg.get("usd_cny_rate", 6.67))
    cards: list[str] = []
    for canon in flagships:
        mp = model_pages.get(canon)
        if not mp:
            continue
        sp = specs.get(canon) or {}
        cheap: P.Quote | None = mp.get("cheap") or mp.get("rec")
        prof = profile_for(canon, mp.get("family") or P.classify_family(canon), sp, cheap)
        in_cny = cheap.input_cny if (cheap and cheap.kind == "token") else None
        out_cny = cheap.output_cny if (cheap and cheap.kind == "token") else None
        cache_cny = _min_std_cache(mp)
        rel_tasks = real_task_costs(in_cny, out_cny, cache_cny)

        off_in, off_out, off_cache = MS.official_cny(sp, rate)
        off_tasks = real_task_costs(off_in, off_out, off_cache)

        save_tag = _save_badge(rel_tasks["chat100"], off_tasks["chat100"])
        cmp_svg = cost_compare_svg(rel_tasks["chat100"], off_tasks["chat100"], "聊 100 轮")
        tags_attr = " ".join(prof["scenarios"])
        best_pills = "".join(f'<span class="ms-use">{_e(b)}</span>' for b in prof["best_for"][:2])
        spec_html = _spec_chips(sp)
        bench_pills = _bench_pills_compact(MB.lookup_benchmark(canon, benchmarks))
        bench_row = f'<div class="ms-bps">{bench_pills}</div>' if bench_pills else ""
        cost_strip = (
            '<div class="ms-tasks">'
            f'<div title="按 15 万输入 + 3 万输出估算，采用当前常规按量最低价"><span>聊 100 轮</span><b>{_e(fmt_task_cny(rel_tasks["chat100"]))}</b></div>'
            f'<div title="按 2 万输入 + 6 千输出估算（约 1 万汉字长文）"><span>读万字文</span><b>{_e(fmt_task_cny(rel_tasks["doc10k"]))}</b></div>'
            f'<div title="按 50 万 token 编程对话估算（70% 缓存读 + 20% 输入 + 10% 输出）"><span>写代码 1 小时</span><b>{_e(fmt_task_cny(rel_tasks["code1h"]))}</b></div>'
            '</div>'
        )
        cards.append(
            f'<article class="ms-card tone-{_e(prof["tone"])}" data-ms-tags="{_e(tags_attr)}">'
            f'<div class="ms-top">'
            f'<div class="ms-id">{brand_icon_svg(prof["tone"])}'
            f'<div><h3><a href="/model/{_e(mp["slug"])}/">{_e(prof["label"])}</a></h3>'
            f'<span class="ms-role">{_e(prof["role"])}</span></div></div>'
            f'{save_tag}</div>'
            f'<p class="ms-tag">{_e(prof["tagline"])}</p>'
            f'{bench_row}'
            f'{mini_bars_svg(prof["scores"], prof["label"])}'
            f'<div class="ms-uses">{best_pills}</div>'
            f'{cmp_svg}'
            f'{cost_strip}'
            f'<div class="ms-foot"><div class="ms-specs">{spec_html}</div>'
            f'<a class="ms-go" href="/model/{_e(mp["slug"])}/">看 {mp["n"]} 家报价 →</a></div>'
            f'</article>'
        )
    if not cards:
        return ""
    tabs = "".join(
        f'<button type="button" class="ms-tab{" on" if k == "all" else ""}" '
        f'data-ms-tab="{_e(k)}" aria-pressed="{"true" if k == "all" else "false"}">{_e(lbl)}</button>'
        for k, lbl in SCENARIO_TABS
    )
    return (
        '<div class="ms-wrap" id="model-showcase">'
        f'<div class="ms-tabs" role="group" aria-label="按使用目的筛选主力模型">{tabs}</div>'
        f'<div class="ms-grid">{"".join(cards)}</div>'
        '<p class="ms-note muted">花费按当前常规按量最低价实时换算（聊 100 轮≈18万 token；读万字文≈2.6万 token；写代码 1 小时≈50万 token 含 70% 缓存）；能力条为基于公开规格与主流定位的选型参考。</p>'
        '</div>'
    )


# ---------------------------------------------------------------- model detail hero board
def model_detail_board(
    canon: str,
    mp: dict[str, Any],
    sp: dict[str, Any] | None,
    cfg: dict[str, Any],
    bench: dict[str, Any] | None = None,
    bench_updated: str = "",
) -> str:
    """Consumer-friendly visual advantage dashboard for `/model/<slug>/`."""
    sp = sp or {}
    rate = float(cfg.get("usd_cny_rate", 6.67))
    family = mp.get("family") or P.classify_family(canon)
    cheap: P.Quote | None = mp.get("cheap") or mp.get("rec")
    is_media = _is_media(canon, family, cheap)

    if is_media:
        call_cny = cheap.call_cny if (cheap and cheap.kind == "call") else None
        per_10 = fmt_task_cny(call_cny * 10) if call_cny is not None else "—"
        per_100 = fmt_task_cny(call_cny * 100) if call_cny is not None else "—"
        per_1 = fmt_task_cny(call_cny) if call_cny is not None else "—"
        kind_lbl = "视频生成模型" if family == "video" else ("语音 / 音频模型" if family == "audio" else "生图 / 视觉模型")
        return (
            '<div class="ms-hero tone-media">'
            '<div class="ms-hero-media">'
            f'{brand_icon_svg("media", is_media=True)}'
            f'<div><span class="ms-role">{_e(kind_lbl)}</span>'
            f'<p class="ms-hero-lead">按次计费更直观：不需要算 token，看单次出图/出片成本即可。</p></div>'
            '</div>'
            '<div class="ms-hero-costs">'
            f'<div><small>生成 1 次（常规最低）</small><b>{_e(per_1)}</b></div>'
            f'<div><small>连做 10 次</small><b>{_e(per_10)}</b></div>'
            f'<div><small>批量做 100 次</small><b>{_e(per_100)}</b></div>'
            '</div>'
            '<p class="ms-avoid"><b>避坑提醒：</b>生图/视频类不同分辨率和时长差价极大，使用前请点开下方表格分组说明核对尺寸与是否按次包干。</p>'
            '</div>'
        )

    prof = profile_for(canon, family, sp, cheap)
    in_cny = cheap.input_cny if (cheap and cheap.kind == "token") else None
    out_cny = cheap.output_cny if (cheap and cheap.kind == "token") else None
    cache_cny = _min_std_cache(mp)
    rel_tasks = real_task_costs(in_cny, out_cny, cache_cny)

    off_in, off_out, off_cache = MS.official_cny(sp, rate)
    off_tasks = real_task_costs(off_in, off_out, off_cache)

    radar = model_radar_svg(prof["scores"], prof["label"])
    best_lis = "".join(f'<li>{_e(x)}</li>' for x in prof["best_for"])
    src_note = (
        "能力画像基于公开规格与主流实测定位整理" if prof["curated"]
        else "能力画像按所属系列与公开规格估算，供普通选型参考"
    )

    def _tile(title: str, tip: str, key: str) -> str:
        rv, ov = rel_tasks[key], off_tasks[key]
        off_s = f'<small class="muted">官网约 {_e(fmt_task_cny(ov))}</small>' if ov is not None else ""
        return (
            f'<div title="{_e(tip)}"><span>{_e(title)}</span>'
            f'<b>{_e(fmt_task_cny(rv))}</b>{off_s}</div>'
        )

    cache_tip = (
        "按 50 万 token 编程对话估算（含 70% 缓存读，采用当前常规最低价）" if cache_cny is not None
        else "按 50 万 token 编程对话估算（当前无公开缓存价，按常规输入/输出估算）"
    )
    tiles = (
        _tile("日常聊 100 轮", "按 15 万输入 + 3 万输出估算，采用当前常规最低价", "chat100")
        + _tile("读 / 译万字文", "按 2 万输入 + 6 千输出估算（约 1 万汉字长文）", "doc10k")
        + _tile("写代码 1 小时", cache_tip, "code1h")
    )
    save_tag = _save_badge(rel_tasks["chat100"], off_tasks["chat100"])
    auth_html = authority_panel(bench, bench_updated)
    return (
        f'<div class="ms-hero tone-{_e(prof["tone"])}">'
        f'<div class="ms-hero-left">{radar}</div>'
        '<div class="ms-hero-right">'
        f'<div class="ms-hero-head">{brand_icon_svg(prof["tone"])}'
        f'<span class="ms-role">{_e(prof["role"])}</span>{save_tag}</div>'
        f'<p class="ms-hero-lead">{_e(prof["tagline"])}</p>'
        f'<div class="ms-fit"><b>最适合拿来做：</b><ul>{best_lis}</ul></div>'
        f'<p class="ms-avoid"><b>避坑提醒：</b>{_e(prof["avoid"])}</p>'
        '<div class="ms-cost-box">'
        '<div class="ms-cost-h"><b>普通人花费换算</b><small class="muted">按常规最低价实时算</small></div>'
        f'<div class="ms-hero-costs">{tiles}</div>'
        '</div>'
        f'{auth_html}'
        f'<p class="ms-note muted">{_e(src_note)}；省钱指数按当前全网常规最低价实时计算。</p>'
        '</div>'
        '</div>'
    )
