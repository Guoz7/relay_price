import { Route, Switch } from "wouter";
import { Layout } from "./components/Layout";
import { AdminDataPage } from "./pages/AdminDataPage";
import { ComparePage } from "./pages/ComparePage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MarketPage } from "./pages/MarketPage";
import { ModelDetailPage } from "./pages/ModelDetailPage";
import { ModelsCatalogPage } from "./pages/ModelsCatalogPage";
import { SignalsPage } from "./pages/SignalsPage";
import { SiteDetailPage } from "./pages/SiteDetailPage";
import { VerifyVaultPage } from "./pages/VerifyVaultPage";

export function App() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={MarketPage} />
        <Route path="/stations" component={LeaderboardPage} />
        <Route path="/models" component={ModelsCatalogPage} />
        <Route path="/s/:domain" component={SiteDetailPage} />
        <Route path="/site/:domain" component={SiteDetailPage} />
        <Route path="/model/:slug" component={ModelDetailPage} />
        <Route path="/verify" component={VerifyVaultPage} />
        <Route path="/changes">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/trust">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/compare" component={ComparePage} />
        <Route path="/admin" component={AdminDataPage} />
        <Route>{() => <MarketPage />}</Route>
      </Switch>
    </Layout>
  );
}
