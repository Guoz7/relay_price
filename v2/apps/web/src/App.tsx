import type { ReactNode } from "react";
import { Route, Switch } from "wouter";
import { AuthGateWall } from "./components/AuthGateWall";
import { BusinessInquiryModal } from "./components/BusinessInquiryModal";
import { ClientConfigModal } from "./components/ClientConfigModal";
import { Layout } from "./components/Layout";
import { useAppStore } from "./lib/store";
import { AboutPage } from "./pages/AboutPage";
import { AdminDataPage } from "./pages/AdminDataPage";
import { AdvertisePage } from "./pages/AdvertisePage";
import { ComparePage } from "./pages/ComparePage";
import { GovernancePage } from "./pages/GovernancePage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MarketPage } from "./pages/MarketPage";
import { MerchantPage } from "./pages/MerchantPage";
import { ModelDetailPage } from "./pages/ModelDetailPage";
import { ModelsCatalogPage } from "./pages/ModelsCatalogPage";
import { SignalsPage } from "./pages/SignalsPage";
import { SiteDetailPage } from "./pages/SiteDetailPage";
import { SlaPage } from "./pages/SlaPage";
import { SubmitPage } from "./pages/SubmitPage";
import { VerifyVaultPage } from "./pages/VerifyVaultPage";

function RequireAuthGate({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
}) {
  const { authToken } = useAppStore();
  if (!authToken) {
    return <AuthGateWall title={title} subtitle={subtitle} />;
  }
  return <>{children}</>;
}

export function App() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={MarketPage} />
        <Route path="/stations">
          {() => (
            <RequireAuthGate title="登录后查看全库 22,320 家站点三旗舰横评">
              <LeaderboardPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/stations/">
          {() => (
            <RequireAuthGate title="登录后查看全库 22,320 家站点三旗舰横评">
              <LeaderboardPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/models">
          {() => (
            <RequireAuthGate title="登录后浏览全网 17,754 款大模型价格目录">
              <ModelsCatalogPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/models/">
          {() => (
            <RequireAuthGate title="登录后浏览全网 17,754 款大模型价格目录">
              <ModelsCatalogPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/s/:domain">
          {() => (
            <RequireAuthGate title="登录后查看站点完整档案、全模型报价与真实地址">
              <SiteDetailPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/site/:domain">
          {() => (
            <RequireAuthGate title="登录后查看站点完整档案、全模型报价与真实地址">
              <SiteDetailPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/site/:domain/">
          {() => (
            <RequireAuthGate title="登录后查看站点完整档案、全模型报价与真实地址">
              <SiteDetailPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/model/:slug">
          {() => (
            <RequireAuthGate title="登录后查看单模型全网比价明细">
              <ModelDetailPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/model/:slug/">
          {() => (
            <RequireAuthGate title="登录后查看单模型全网比价明细">
              <ModelDetailPage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/verify" component={VerifyVaultPage} />
        <Route path="/verify/" component={VerifyVaultPage} />
        <Route path="/changes">
          {() => (
            <RequireAuthGate title="登录后查看全网实时调价与降价异动">
              <SignalsPage defaultMode="changes" />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/changes/">
          {() => (
            <RequireAuthGate title="登录后查看全网实时调价与降价异动">
              <SignalsPage defaultMode="changes" />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/trust">
          {() => (
            <RequireAuthGate title="登录后查看避坑红黑榜与实测通过名单">
              <SignalsPage defaultMode="trust" />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/trust/">
          {() => (
            <RequireAuthGate title="登录后查看避坑红黑榜与实测通过名单">
              <SignalsPage defaultMode="trust" />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/compare">
          {() => (
            <RequireAuthGate title="登录后使用多站并排对比与月度预算测算">
              <ComparePage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/compare/">
          {() => (
            <RequireAuthGate title="登录后使用多站并排对比与月度预算测算">
              <ComparePage />
            </RequireAuthGate>
          )}
        </Route>
        <Route path="/submit" component={SubmitPage} />
        <Route path="/submit/" component={SubmitPage} />
        <Route path="/merchant" component={MerchantPage} />
        <Route path="/merchant/" component={MerchantPage} />
        <Route path="/about" component={AboutPage} />
        <Route path="/about/" component={AboutPage} />
        <Route path="/governance" component={GovernancePage} />
        <Route path="/governance/" component={GovernancePage} />
        <Route path="/sla" component={SlaPage} />
        <Route path="/sla/" component={SlaPage} />
        <Route path="/advertise" component={AdvertisePage} />
        <Route path="/advertise/" component={AdvertisePage} />
        <Route path="/admin" component={AdminDataPage} />
        <Route>{() => <MarketPage />}</Route>
      </Switch>
      <BusinessInquiryModal />
      <ClientConfigModal />
    </Layout>
  );
}
