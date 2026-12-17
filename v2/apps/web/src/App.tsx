import { Redirect, Route, Switch, useSearch } from "wouter";
import { BusinessInquiryModal } from "./components/BusinessInquiryModal";
import { ClientConfigModal } from "./components/ClientConfigModal";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Layout } from "./components/Layout";
import { AboutPage } from "./pages/AboutPage";
import { AdminDataPage } from "./pages/AdminDataPage";
import { AdvertisePage } from "./pages/AdvertisePage";
import { BusinessPage } from "./pages/BusinessPage";
import { ComparePage } from "./pages/ComparePage";
import { FreeWelfarePage } from "./pages/FreeWelfarePage";
import { GovernancePage } from "./pages/GovernancePage";
import { GeminiProcurementComparePage } from "./pages/GeminiProcurementComparePage";
import { SeedreamProcurementComparePage } from "./pages/SeedreamProcurementComparePage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MarketPage } from "./pages/MarketPage";
import { MerchantPage } from "./pages/MerchantPage";
import { ModelDetailPage } from "./pages/ModelDetailPage";
import { ModelsCatalogPage } from "./pages/ModelsCatalogPage";
import { PlaygroundPage } from "./pages/PlaygroundPage";
import { SelfApiPage } from "./pages/SelfApiPage";
import { SetupCenterPage } from "./pages/SetupCenterPage";
import { SignalsPage } from "./pages/SignalsPage";
import { SiteDetailPage } from "./pages/SiteDetailPage";
import { SubmitPage } from "./pages/SubmitPage";
import { VerifyVaultPage } from "./pages/VerifyVaultPage";

/** 旧地址 301 式前端跳转：保留查询串（wouter 的 useSearch 不含前导 "?"）。 */
function LegacyRedirect({ to }: { to: string }) {
  const search = useSearch();
  return <Redirect to={search ? `${to}?${search}` : to} replace />;
}

export function App() {
  return (
    <ErrorBoundary scopeLabel="RelayPrice 页面">
      <Layout>
        <ErrorBoundary scopeLabel="主视图">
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
        {import.meta.env.DEV && <Route path="/procurement/gemini" component={GeminiProcurementComparePage} />}
        {import.meta.env.DEV && <Route path="/procurement/seedream-5.5" component={SeedreamProcurementComparePage} />}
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
        </ErrorBoundary>
        <ErrorBoundary scopeLabel="商务询价" compact onReset={() => {}}>
          <BusinessInquiryModal />
        </ErrorBoundary>
        <ErrorBoundary scopeLabel="配置生成器" compact onReset={() => {}}>
          <ClientConfigModal />
        </ErrorBoundary>
      </Layout>
    </ErrorBoundary>
  );
}
