import { lazy, Suspense } from "react";
import { Redirect, Route, Switch, useSearch } from "wouter";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout, LazyOverlay } from "./components/Layout";
import { RouteLoadingFallback } from "./components/RouteLoadingFallback";
import { useAppStore } from "./lib/store";
import { MarketPage } from "./pages/MarketPage";

const BusinessInquiryModal = lazy(() =>
  import("./components/BusinessInquiryModal").then((m) => ({ default: m.BusinessInquiryModal })),
);
const ClientConfigModal = lazy(() =>
  import("./components/ClientConfigModal").then((m) => ({ default: m.ClientConfigModal })),
);

const FreeWelfarePage = lazy(() => import("./pages/FreeWelfarePage").then((m) => ({ default: m.FreeWelfarePage })));
const LeaderboardPage = lazy(() => import("./pages/LeaderboardPage").then((m) => ({ default: m.LeaderboardPage })));
const ModelsCatalogPage = lazy(() => import("./pages/ModelsCatalogPage").then((m) => ({ default: m.ModelsCatalogPage })));
const SetupCenterPage = lazy(() => import("./pages/SetupCenterPage").then((m) => ({ default: m.SetupCenterPage })));
const PlaygroundPage = lazy(() => import("./pages/PlaygroundPage").then((m) => ({ default: m.PlaygroundPage })));
const SelfApiPage = lazy(() => import("./pages/SelfApiPage").then((m) => ({ default: m.SelfApiPage })));
const SiteDetailPage = lazy(() => import("./pages/SiteDetailPage").then((m) => ({ default: m.SiteDetailPage })));
const ModelDetailPage = lazy(() => import("./pages/ModelDetailPage").then((m) => ({ default: m.ModelDetailPage })));
const VerifyVaultPage = lazy(() => import("./pages/VerifyVaultPage").then((m) => ({ default: m.VerifyVaultPage })));
const SignalsPage = lazy(() => import("./pages/SignalsPage").then((m) => ({ default: m.SignalsPage })));
const ComparePage = lazy(() => import("./pages/ComparePage").then((m) => ({ default: m.ComparePage })));
const SubmitPage = lazy(() => import("./pages/SubmitPage").then((m) => ({ default: m.SubmitPage })));
const MerchantPage = lazy(() => import("./pages/MerchantPage").then((m) => ({ default: m.MerchantPage })));
const AboutPage = lazy(() => import("./pages/AboutPage").then((m) => ({ default: m.AboutPage })));
const GovernancePage = lazy(() => import("./pages/GovernancePage").then((m) => ({ default: m.GovernancePage })));
const BusinessPage = lazy(() => import("./pages/BusinessPage").then((m) => ({ default: m.BusinessPage })));
const AdvertisePage = lazy(() => import("./pages/AdvertisePage").then((m) => ({ default: m.AdvertisePage })));
const AdminDataPage = lazy(() => import("./pages/AdminDataPage").then((m) => ({ default: m.AdminDataPage })));

// 同时保护导入与路由，避免生产构建生成采购页及其静态数据包。
const GeminiProcurementComparePage = import.meta.env.DEV && lazy(() =>
  import("./pages/GeminiProcurementComparePage").then((m) => ({ default: m.GeminiProcurementComparePage })),
);
const SeedreamProcurementComparePage = import.meta.env.DEV && lazy(() =>
  import("./pages/SeedreamProcurementComparePage").then((m) => ({ default: m.SeedreamProcurementComparePage })),
);

/** 旧地址 301 式前端跳转：保留查询串（wouter 的 useSearch 不含前导 "?"）。 */
function LegacyRedirect({ to }: { to: string }) {
  const search = useSearch();
  return <Redirect to={search ? `${to}?${search}` : to} replace />;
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
        <Route path="/setup" component={SetupCenterPage} />
        <Route path="/setup/" component={SetupCenterPage} />
        <Route path="/playground" component={PlaygroundPage} />
        <Route path="/playground/" component={PlaygroundPage} />
        <Route path="/api" component={SelfApiPage} />
        <Route path="/api/" component={SelfApiPage} />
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
    </>
  );
}

export function App() {
  return (
    <ErrorBoundary scopeLabel="RelayPrice 页面">
      <Layout>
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
