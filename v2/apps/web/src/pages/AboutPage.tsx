import { useState } from "react";
import { Link } from "wouter";
import { Check, Copy, Scale, ShieldCheck, Sparkles } from "lucide-react";
import { usePageSeo } from "../lib/usePageSeo";

const QQ_GROUP = "132871458";

const SCORE_DIMS = [
  {
    name: "稳定",
    weight: "18%",
    detail: "公开价格接口刷新成功率（贝叶斯平滑：先验 5 次、70% 成功），最近每连续失败一次扣 15 分，最多扣 45 分。",
  },
  {
    name: "价稳",
    weight: "17%",
    detail: "近 30 日公开报价稳定分：降价与 <2% 舍入微调不扣分；小幅上调每次 −6、≥20% 急涨每次 −15，叠加大幅涨价与多型号同涨扣分。",
  },
  {
    name: "口碑",
    weight: "16%",
    detail: "被多少个独立导航/社区/榜单收录（1 个 30 分、3 个 65 分、6 个以上 90 分），进入 Tranco / Umbrella / Majestic 流量榜加 10–25 分。",
  },
  {
    name: "纯净",
    weight: "15%",
    detail: "45% 纯净线路（无 Kiro/Cursor/逆向/特惠自认标签占比）＋ 25% 价差克制 ＋ 30% 旗舰协议（Anthropic / Responses）与缓存公开覆盖率。",
  },
  {
    name: "资历",
    weight: "14%",
    detail: "主域名注册时长（ICANN RDAP / CNNIC WHOIS）：1 个月 15 分、半年 55 分、1 年 75 分、2 年 90 分、3 年以上 100 分，结合域名续费跑道修正。",
  },
  {
    name: "透明",
    weight: "14%",
    detail: "公开充值比例 35 分；已定价型号占比 25 分；可选分组说明占比 20 分；异常低价占比越少越高（20 分）。",
  },
  {
    name: "响应",
    weight: "6%",
    detail: "公开接口中位响应时间：0.6 秒内 100 分、1.5 秒 85 分、3 秒 60 分、6 秒 30 分。",
  },
];

export function AboutPage() {
  usePageSeo({
    title: "关于 RelayPrice · AI API 中转站独立比价与零加权中立承诺",
    description:
      "了解 RelayPrice 的评分与计价方法、防跑路与验真流程、每百万 Token 公开单价及缓存计费口径，以及利益披露与对自营及合作站零加权的独立承诺。",
    canonicalPath: "/about",
  });
  const [copied, setCopied] = useState(false);

  const copyQq = async () => {
    try {
      await navigator.clipboard.writeText(QQ_GROUP);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="min-w-0 space-y-3 pb-10">
      <section className="rounded-xl border border-slate-200/80 bg-white p-6 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-xs font-medium text-blue-600 dark:text-blue-400">
          <ShieldCheck className="h-4 w-4" />
          <span>公开可复核 · 绝不接受付费改分</span>
        </div>
        <h1 className="mt-1.5 text-[20px] font-semibold leading-tight text-slate-900 sm:text-[22px] dark:text-white">
          AI API 中转站怎么选、防跑路与验真
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
          RelayPrice（<code className="font-mono">agentied.work</code>）采用公开透明的<strong>「平台 + 自营」</strong>模式，每一项评分均基于可复核的公开只读接口、统一探活监控与独立真实调用探针结果。未实测站点严格封顶 B 级（&lt; 74 分），自然排序对自营站严格零加权（0% 身份加分），绝不卖分、绝不删差评。
        </p>
        <div className="mt-3 flex flex-wrap items-center gap-2.5 text-xs">
          <Link
            href="/governance"
            className="inline-flex items-center gap-1 rounded-lg bg-blue-50 px-3 py-1.5 font-semibold text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300"
          >
            查看完整治理与透明度宪章 →
          </Link>
          <Link
            href="/business"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            查看企业采购与开票说明 →
          </Link>
        </div>
      </section>

      {/* Stage 0 / 1 / 2 */}
      <section className="rounded-xl border border-slate-200/80 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">一、三档认证与 L0–L3 真伪 / 智商双分否决</h2>
        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">阶段</th>
                <th className="px-3.5 py-2.5 font-semibold">评级上限</th>
                <th className="px-3.5 py-2.5 font-semibold">准入与降级条件</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              <tr>
                <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap">Stage 0 · 仅建档</td>
                <td className="px-3.5 py-2.5 whitespace-nowrap">不评分</td>
                <td className="px-3.5 py-2.5">接口返回 401/403（需登录或 WAF 拦截），仅保留基础档案，不参与比价与打分。</td>
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap">Stage 1 · 公开校验</td>
                <td className="px-3.5 py-2.5 font-semibold text-blue-600 whitespace-nowrap dark:text-blue-400">最高 B 级（&lt; 74 分）</td>
                <td className="px-3.5 py-2.5">仅凭七维公开信号经单调平滑封顶映射到 [0, 74)，未实测永远拿不到 A / S 级。</td>
              </tr>
              <tr>
                <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap">Stage 2 · 实测认证</td>
                <td className="px-3.5 py-2.5 font-semibold text-emerald-600 whitespace-nowrap dark:text-emerald-400">解锁 A / S 级</td>
                <td className="px-3.5 py-2.5">
                  连续 7 天真金白银探针（≥20 样本，含连通/TTFT/TPOT、Tool-calling、Prompt Cache 与账单实扣对账）。实测分占 35%、公开分占 65%；成功率 &lt; 90% 或实扣偏差超过 ±15% 强制封顶 C 级（64 分）。
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="mt-4 rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 text-xs leading-relaxed text-slate-700 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
          <div className="mb-1.5 flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
            <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
            L0–L3 动态防作弊抽检（Mulberry32 随机种子）
          </div>
          <p>
            每次抽检现场生成随机题目（无固定正则题库），分别给出<strong>真伪特征分</strong>与<strong>智商保真分</strong>（不互相抵消）：
            L1 覆盖协议指纹、Thinking 签名回传与篡改负检、动态工具调用与缓存命中；L2 增加 6 步状态机与 4×3 唯一解逻辑推理；L3 增加长上下文 3 跳指针追踪与 token 静默截断比对。
            7 天内篡改签名被接受 &gt; 0 次、真伪通过率 &lt; 85% 或智商通过率 &lt; 65%，即使延迟极低也强制降级封顶 C 级（64 分）。
          </p>
        </div>
      </section>

      {/* 7 Dimensions */}
      <section className="rounded-xl border border-slate-200/80 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2">
          <Scale className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          <h2 className="text-base font-bold text-slate-900 dark:text-white">二、公开信号七维评分（0–100）</h2>
        </div>
        <p className="mt-1.5 text-xs text-slate-600 dark:text-slate-300">
          站点信誉分衡量<strong>可信度、可靠性、价格稳定、分组纯净与协议完备</strong>，不包含便宜程度（避免低价被重复计分）。等级划分：
          <span className="font-mono"> S ≥ 85 · A ≥ 75 · B ≥ 65 · C ≥ 50 · D &lt; 50</span>。
        </p>

        <div className="mt-3 overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-slate-500 dark:bg-slate-950 dark:text-slate-400">
              <tr>
                <th className="px-3.5 py-2.5 font-semibold">维度</th>
                <th className="px-3.5 py-2.5 font-semibold">权重</th>
                <th className="px-3.5 py-2.5 font-semibold">计算依据</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-slate-700 dark:divide-slate-800 dark:text-slate-300">
              {SCORE_DIMS.map((d) => (
                <tr key={d.name}>
                  <td className="px-3.5 py-2.5 font-semibold whitespace-nowrap">{d.name}</td>
                  <td className="px-3.5 py-2.5 font-mono font-semibold text-blue-600 whitespace-nowrap dark:text-blue-400">
                    {d.weight}
                  </td>
                  <td className="px-3.5 py-2.5">{d.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
          <li>
            <strong>短板拖累（弱链惩罚）</strong>：对价稳（T=85）、纯净（T=60）、透明（T=60）、资历（T=60）设置健康线，低于健康线按凸函数追加扣分（最多 −20 分），避免高口碑掩盖暗涨价或逆向混池。
          </li>
          <li>
            <strong>Stage 1 平滑封顶</strong>：未实测站点经软拐点压缩（K=45, m=0.65）与指数逼近映射至严格 &lt; 74 分，既守住实测红线又拉开头部真实差距。
          </li>
        </ul>

        <div className="mt-4 rounded-xl border border-blue-200/80 bg-blue-50/45 p-4 text-xs leading-relaxed text-slate-700 dark:border-blue-900/60 dark:bg-blue-950/25 dark:text-slate-300">
          <div className="font-bold text-slate-900 dark:text-white">
            行情默认「综合性价比（value）」五因子反唯低价公式
          </div>
          <p className="mt-1.5">
            主比价表的默认综合性价比分由五个公开因子加权并乘以风险折损乘数得出：
            <strong>稳定性 35%</strong>（近 30 天探活在线率，无监控样本保守按 0.50 计）＋
            <strong>延迟 20%</strong>（实测 TTFT 或接口中位耗时，300ms 满分、3000ms 归零）＋
            <strong>价格 ≤ 20%</strong>（相对同模型市场中位价：0.15x–1.00x 线性得分 1.00→0.50，
            <strong>低于 0.15x 封顶 0.50 不再加分</strong>，高于 1.00x 按 <code className="font-mono">max(0, 0.50 × (2 − ratio))</code> 在 1.0x→2.0x 连续从 0.50 降至 0）＋
            <strong>信任与资历 15%</strong>（60% 实测等级 + 40% 域名注册时长）＋
            <strong>综合功能特性 10%</strong>（来自上方七维基础信誉分）。
          </p>
          <p className="mt-1.5">
            风险折损乘数：预警站点 <span className="font-mono font-semibold">×0.50</span>、含陷阱或特殊限制分组 <span className="font-mono font-semibold">×0.80</span>、极低价风险带（&lt;0.15x 中位价或按次 &lt;¥0.05）非预警站点再叠乘 <span className="font-mono font-semibold">×0.90</span>。公式严格禁止读取域名或自营身份。完整细则见{" "}
            <Link href="/governance" className="font-semibold text-blue-600 hover:underline dark:text-blue-400">
              /governance 治理与透明度宪章
            </Link>
            。
          </p>
        </div>
      </section>

      {/* Pricing & Cache Semantics */}
      <section className="rounded-xl border border-slate-200/80 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">三、人民币计价口径、防踩雷与三值缓存口径</h2>
        <ul className="mt-2.5 list-disc space-y-2 pl-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <li>
            <strong>双计费视角</strong>：对话 3:1 综合价 = (输入 × 3 + 输出 × 1) ÷ 4；编程缓存 7:2:1 综合价 = 70% 缓存读 + 20% 未缓存输入 + 10% 输出（贴近 Claude Code / Cursor / Agent 场景）。
          </li>
          <li>
            <strong>常规区与特惠 / 逆向区隔离</strong>：绝不根据营销词盖章「满血/官转」，只展示可核验协议与站点自认标签（Kiro / Cursor / 逆向 / 特惠限时），常规 Top 推荐自动隔离异常低价与福利分组。
          </li>
          <li>
            <strong>三值缓存口径</strong>：严格区分「免费（明确 ×0）」「未公开（站点未填写，不等于免费）」「不适用（生图/向量/按次）」，自动过滤 New API 结构体默认零值误报。
          </li>
          <li>
            <strong>最终价口径</strong>：基础价（或分档最低档）× 分组倍率 × 公开充值比例；卡密折扣与临时活动不计入，大额充值前务必先小额试跑并用本站「测 Key」实测。
          </li>
        </ul>
      </section>

      {/* Independence & Disclosure */}
      <section className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-6 dark:border-amber-900/50 dark:bg-amber-950/25">
        <h2 className="text-base font-bold text-slate-900 dark:text-white">
          四、「平台 + 官方试运行通道」利益披露与零优待独立性声明
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          本站（<code className="font-mono">agentied.work</code>）由 Agentied 团队维护，当前仅保留一个已跑通的官方试运行通道：
          <code className="font-mono">agentied.top</code>（Agentied API，DeepSeek 1:1 人民币按量；完整多档位自营体系尚未达到验收标准）。该通道在全站强制展示「官方试运行」徽章；站内商业推广位永久标明「推广 / 赞助」，返佣合作站透明标注「合作伙伴」。
        </p>
        <p className="mt-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300">
          <strong>零优待原则</strong>：官方试运行通道与所有认证、合作或普通第三方站点执行完全相同的公开抓取、探活脚本、超时阈值、分层封顶、否决与综合性价比公式（0% 身份加分），且竞争性低价本身不构成屏蔽理由。
        </p>
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs">
          <Link
            href="/governance"
            className="rounded-xl bg-blue-600 px-3.5 py-2 font-semibold text-white hover:bg-blue-700"
          >
            查看治理与透明度宪章 →
          </Link>
          <Link
            href="/business"
            className="rounded-xl border border-emerald-300 bg-white px-3.5 py-2 font-semibold text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300"
          >
            企业采购与开票说明
          </Link>
          <Link
            href="/submit"
            className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            提交收录 / 纠错
          </Link>
          <Link
            href="/merchant"
            className="rounded-xl border border-slate-300 bg-white px-3.5 py-2 font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            商家认领中心
          </Link>
          <button
            type="button"
            onClick={copyQq}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            QQ 交流群：{QQ_GROUP}（{copied ? "已复制" : "点击复制"}）
          </button>
        </div>
      </section>
    </div>
  );
}
