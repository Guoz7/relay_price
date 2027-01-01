import { Suspense, useEffect } from "react";
import { Redirect, Route, Switch, useLocation, useSearch } from "wouter";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { FirstLoginVerifyPrompt } from "./components/FirstLoginVerifyPrompt";
import { Layout, LazyOverlay } from "./components/Layout";
import { RouteLoadingFallback } from "./components/RouteLoadingFallback";
import { lazyWithRecovery } from "./lib/chunkRecovery";
import { useAppStore } from "./lib/store";
import { applyPageSeo, normalizeCanonicalPath } from "./lib/usePageSeo";
import { MarketPage } from "./pages/MarketPage";

const BusinessInquiryModal = lazyWithRecovery(() =>
  import("./components/BusinessInquiryModal").then((m) => ({ default: m.BusinessInquiryModal })),
);
const ClientConfigModal = lazyWithRecovery(() =>
  import("./components/ClientConfigModal").then((m) => ({ default: m.ClientConfigModal })),
);

const FreeWelfarePage = lazyWithRecovery(() => import("./pages/FreeWelfarePage").then((m) => ({ default: m.FreeWelfarePage })));
const LeaderboardPage = lazyWithRecovery(() => import("./pages/LeaderboardPage").then((m) => ({ default: m.LeaderboardPage })));
const ModelsCatalogPage = lazyWithRecovery(() => import("./pages/ModelsCatalogPage").then((m) => ({ default: m.ModelsCatalogPage })));
const UncensoredModelsPage = lazyWithRecovery(() => import("./pages/UncensoredModelsPage").then((m) => ({ default: m.UncensoredModelsPage })));
const SetupCenterPage = lazyWithRecovery(() => import("./pages/SetupCenterPage").then((m) => ({ default: m.SetupCenterPage })));
const PlaygroundPage = lazyWithRecovery(() => import("./pages/PlaygroundPage").then((m) => ({ default: m.PlaygroundPage })));
const SelfApiPage = lazyWithRecovery(() => import("./pages/SelfApiPage").then((m) => ({ default: m.SelfApiPage })));
const SiteDetailPage = lazyWithRecovery(() => import("./pages/SiteDetailPage").then((m) => ({ default: m.SiteDetailPage })));
const ModelDetailPage = lazyWithRecovery(() => import("./pages/ModelDetailPage").then((m) => ({ default: m.ModelDetailPage })));
const VerifyVaultPage = lazyWithRecovery(() => import("./pages/VerifyVaultPage").then((m) => ({ default: m.VerifyVaultPage })));
const SignalsPage = lazyWithRecovery(() => import("./pages/SignalsPage").then((m) => ({ default: m.SignalsPage })));
const ComparePage = lazyWithRecovery(() => import("./pages/ComparePage").then((m) => ({ default: m.ComparePage })));
const SubmitPage = lazyWithRecovery(() => import("./pages/SubmitPage").then((m) => ({ default: m.SubmitPage })));
const MerchantPage = lazyWithRecovery(() => import("./pages/MerchantPage").then((m) => ({ default: m.MerchantPage })));
const AboutPage = lazyWithRecovery(() => import("./pages/AboutPage").then((m) => ({ default: m.AboutPage })));
const GovernancePage = lazyWithRecovery(() => import("./pages/GovernancePage").then((m) => ({ default: m.GovernancePage })));
const BusinessPage = lazyWithRecovery(() => import("./pages/BusinessPage").then((m) => ({ default: m.BusinessPage })));
const PartnerPage = lazyWithRecovery(() => import("./pages/PartnerPage").then((m) => ({ default: m.PartnerPage })));
const AdvertisePage = lazyWithRecovery(() => import("./pages/AdvertisePage").then((m) => ({ default: m.AdvertisePage })));
const AdminDataPage = lazyWithRecovery(() => import("./pages/AdminDataPage").then((m) => ({ default: m.AdminDataPage })));

// 同时保护导入与路由，避免生产构建生成采购页及其静态数据包。
const GeminiProcurementComparePage = import.meta.env.DEV && lazyWithRecovery(() =>
  import("./pages/GeminiProcurementComparePage").then((m) => ({ default: m.GeminiProcurementComparePage })),
);
const SeedreamProcurementComparePage = import.meta.env.DEV && lazyWithRecovery(() =>
  import("./pages/SeedreamProcurementComparePage").then((m) => ({ default: m.SeedreamProcurementComparePage })),
);

/** 旧地址 301 式前端跳转：保留查询串（wouter 的 useSearch 不含前导 "?"）。 */
function LegacyRedirect({ to }: { to: string }) {
  const search = useSearch();
  return <Redirect to={search ? `${to}?${search}` : to} replace />;
}

/**
 * 静态路由的 head 兜底同步：先于页面子树执行 effect，
 * 页面自身的 usePageSeo 随后写入更精确的标题/描述/canonical。
 * 动态路由（/model/:slug、/s/:token、/site/:domain）由对应页面负责，不在此覆盖 SSR 输出。
 */
const ROUTE_SEO_DEFAULTS: Record<string, { title: string; description: string; noindex?: boolean }> = {
  "/": {
    title: "AI中转站比价 · 按模型对比真实单价、稳定性与起充门槛",
    description:
      "按模型对比全网 AI API 中转站真实输入、输出与缓存读取每百万 Token 单价，结合近 30 天在线率、实测延迟与起充门槛，帮你挑便宜又稳的站。",
  },
  "/verify": {
    title: "AI 中转站 Key 验真与模型真伪检测 | AI中转站比价",
    description:
      "填写或上传 API Key，按协议指纹、工具调用、缓存命中与账单对账多维度核验中转站是否降级、掺假或偷换模型；检测结果仅作公开证据参考。",
  },
  "/trust": {
    title: "AI 中转站防跑路与避坑红黑榜 | AI中转站比价",
    description:
      "汇总中转站异常预警、疑似跑路、降智与模型替换线索，结合公开公告、域名资历与实测记录帮助识别低价陷阱；所有结论标注证据范围。",
  },
  "/changes": {
    title: "AI 中转站调价监控与价格变动记录 | AI中转站比价",
    description:
      "追踪 Claude、GPT、DeepSeek 等模型在各 AI API 中转站的公开报价调整、分组改名与倍率变动，保留可复核的变更记录。",
  },
  "/community": {
    title: "AI 中转站社区实测交流与反馈 | AI中转站比价",
    description:
      "查看使用者对 AI API 中转站的真实反馈、稳定性体验与验真线索，按时间线记录并区分个人体验与平台实测证据。",
  },
  "/api": {
    title: "官方自营 API · 人民币 1:1 按量直连 | AI中转站比价",
    description:
      "AI中转站比价官方自营 API，共用当前账号免重登，一把 Key 直连 DeepSeek、Claude、GPT 主力模型，人民币 1:1 结算，报错零扣费。",
  },
  "/console": {
    title: "官方自营 API 控制台 | AI中转站比价",
    description: "管理自营 API 密钥、钱包充值与调用明细。",
    noindex: true,
  },
  "/setup": {
    title: "AI 编程工具接入中转站配置生成器 | AI中转站比价",
    description:
      "选择 Claude Code、Codex、Cursor 等客户端并填入中转站地址与 Key，生成可复制的环境变量与配置文件。",
  },
  "/playground": {
    title: "AI 中转站在线对话与模型实测台 | AI中转站比价",
    description:
      "在浏览器内直接测试中转站模型响应、工具调用与流式输出，辅助核对公开报价对应的实际可用性。",
  },
  "/submit": {
    title: "提交 AI 中转站收录与信息纠错 | AI中转站比价",
    description:
      "提交新的 AI API 中转站收录线索或纠正既有站点的价格、渠道与稳定性信息，提交后由公开规则复核。",
  },
  "/merchant": {
    title: "AI 中转站商家认领中心 | AI中转站比价",
    description:
      "中转站商家可认领档案并补充公开渠道说明、客服公告与验真材料；认领不影响评分权重与排序。",
  },
  "/governance": {
    title: "平台治理与透明度宪章 | AI中转站比价",
    description:
      "公开评分公式、数据来源、利益披露、零加权中立承诺与站点申诉纠错流程。",
  },
  "/business": {
    title: "企业采购与可复算比价单 · 同负载对比与规范开票 | AI中转站比价",
    description:
      "按团队真实月用量同屏复算自营与全网候选差价，支持免留资导出比价采购单、规范对公签约与开票咨询。",
  },
  "/partner": {
    title: "自营 API 合伙人计划 · 审核制推广与净消费返佣 | AI中转站比价",
    description:
      "面向技术博主、开源作者与开发者社群的审核制自营 API 推广计划，与比价公榜严格隔离，仅按有效付费消耗结算。",
  },
  "/advertise": {
    title: "广告与推广合作披露 | AI中转站比价",
    description:
      "查看推广位规范、返佣合作披露与广告标识规则；商业合作不参与评分与自然排序。",
  },
  "/uncensored": {
    title: "无审查顶级模型汇总 · 文本/生图/视频显式无审查比价 | AI中转站比价",
    description:
      "汇总全网中转站显式标称无审查（uncensored / abliterated / spicy / nsfw / 无限制）的顶级文本、生图与视频模型，实时对比在售站数与价格。",
  },
  "/admin": {
    title: "运营数据后台 | AI中转站比价",
    description: "内部运营数据后台。",
    noindex: true,
  },
};

import { recordView } from "./lib/traffic";

function RouteHeadFallback() {
  const [location] = useLocation();
  useEffect(() => { recordView(location); }, [location]);
  useEffect(() => {
    const path = normalizeCanonicalPath(location);
    const meta = ROUTE_SEO_DEFAULTS[path];
    if (!meta) return;
    applyPageSeo({ ...meta, canonicalPath: path });
  }, [location]);
  return null;
}

function PageRoutes() {
  return (
    <>
      {import.meta.env.DEV && (
        <Route path="/compare">
          <div className="mb-3 flex flex-wrap gap-4 text-sm font-bold">
            <a className="text-blue-600 hover:underline" href="/procurement/gemini">Gemini 采购对比 →</a>
            <a className="text-emerald-600 hover:underline" href="/procurement/seedream-5.5">Seedream 5.5 采购工作台 →</a>
          </div>
        </Route>
      )}
      <Switch>
        <Route path="/" component={MarketPage} />
        <Route path="/free" component={FreeWelfarePage} />
        <Route path="/free/" component={FreeWelfarePage} />
        <Route path="/stations" component={LeaderboardPage} />
        <Route path="/stations/" component={LeaderboardPage} />
        <Route path="/models" component={ModelsCatalogPage} />
        <Route path="/models/" component={ModelsCatalogPage} />
        <Route path="/uncensored" component={UncensoredModelsPage} />
        <Route path="/uncensored/" component={UncensoredModelsPage} />
        <Route path="/setup" component={SetupCenterPage} />
        <Route path="/setup/" component={SetupCenterPage} />
        <Route path="/playground" component={PlaygroundPage} />
        <Route path="/playground/" component={PlaygroundPage} />
        <Route path="/api" component={SelfApiPage} />
        <Route path="/api/" component={SelfApiPage} />
        <Route path="/api/console">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/api/console/">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/console">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/console/">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/console/models">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/console/keys">{() => <LegacyRedirect to="/api?tab=keys" />}</Route>
        <Route path="/console/wallet">{() => <LegacyRedirect to="/api?tab=recharge" />}</Route>
        <Route path="/console/logs">{() => <LegacyRedirect to="/api?tab=usage" />}</Route>
        <Route path="/console/docs">{() => <LegacyRedirect to="/api?tab=docs" />}</Route>
        <Route path="/console/:rest*">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/one-key">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/one-key/">{() => <LegacyRedirect to="/api" />}</Route>
        <Route path="/s/:domain" component={SiteDetailPage} />
        <Route path="/site/:domain" component={SiteDetailPage} />
        <Route path="/site/:domain/" component={SiteDetailPage} />
        <Route path="/model/:slug" component={ModelDetailPage} />
        <Route path="/model/:slug/" component={ModelDetailPage} />
        <Route path="/verify" component={VerifyVaultPage} />
        <Route path="/verify/" component={VerifyVaultPage} />
        <Route path="/community">{() => <SignalsPage defaultMode="feed" />}</Route>
        <Route path="/community/">{() => <SignalsPage defaultMode="feed" />}</Route>
        <Route path="/changes">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/changes/">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/trust">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/trust/">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/compare" component={ComparePage} />
        <Route path="/compare/" component={ComparePage} />
        {GeminiProcurementComparePage && <Route path="/procurement/gemini" component={GeminiProcurementComparePage} />}
        {SeedreamProcurementComparePage && <Route path="/procurement/seedream-5.5" component={SeedreamProcurementComparePage} />}
        <Route path="/membership">{() => <LegacyRedirect to="/community" />}</Route>
        <Route path="/membership/">{() => <LegacyRedirect to="/community" />}</Route>
        <Route path="/submit" component={SubmitPage} />
        <Route path="/submit/" component={SubmitPage} />
        <Route path="/merchant" component={MerchantPage} />
        <Route path="/merchant/" component={MerchantPage} />
        <Route path="/about" component={AboutPage} />
        <Route path="/about/" component={AboutPage} />
        <Route path="/governance" component={GovernancePage} />
        <Route path="/governance/" component={GovernancePage} />
        <Route path="/business" component={BusinessPage} />
        <Route path="/business/" component={BusinessPage} />
        <Route path="/partner" component={PartnerPage} />
        <Route path="/partner/" component={PartnerPage} />
        <Route path="/sla">{() => <LegacyRedirect to="/business" />}</Route>
        <Route path="/sla/">{() => <LegacyRedirect to="/business" />}</Route>
        <Route path="/advertise" component={AdvertisePage} />
        <Route path="/advertise/" component={AdvertisePage} />
        <Route path="/admin" component={AdminDataPage} />
        <Route>{() => <MarketPage />}</Route>
      </Switch>
    </>
  );
}

function AppModals() {
  const { inquiryModalOpen, configModalOpen } = useAppStore();
  return (
    <>
      <ErrorBoundary scopeLabel="商务询价" compact onReset={() => {}}>
        <LazyOverlay active={inquiryModalOpen}>
          <BusinessInquiryModal />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="配置生成器" compact onReset={() => {}}>
        <LazyOverlay active={configModalOpen}>
          <ClientConfigModal />
        </LazyOverlay>
      </ErrorBoundary>
      <ErrorBoundary scopeLabel="首次登录提示" compact onReset={() => {}}>
        <FirstLoginVerifyPrompt />
      </ErrorBoundary>
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary scopeLabel="中转雷达页面">
      <Layout>
        <RouteHeadFallback />
        <ErrorBoundary scopeLabel="主视图">
          <Suspense fallback={<RouteLoadingFallback />}>
            <PageRoutes />
          </Suspense>
        </ErrorBoundary>
        <AppModals />
      </Layout>
    </ErrorBoundary>
  );
}
