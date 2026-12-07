import { Route, Switch } from "wouter";
import { Layout } from "./components/Layout";
import { ComparePage } from "./pages/ComparePage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MarketPage } from "./pages/MarketPage";
import { ModelDetailPage } from "./pages/ModelDetailPage";
import { SignalsPage } from "./pages/SignalsPage";
import { SiteDetailPage } from "./pages/SiteDetailPage";
import { VerifyVaultPage } from "./pages/VerifyVaultPage";

export function App() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={MarketPage} />
        <Route path="/stations" component={LeaderboardPage} />
        <Route path="/site/:domain" component={SiteDetailPage} />
        <Route path="/model/:slug" component={ModelDetailPage} />
        <Route path="/verify" component={VerifyVaultPage} />
        <Route path="/changes">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/trust">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/compare" component={ComparePage} />
        <Route>{() => <MarketPage />}</Route>
      </Switch>
    </Layout>
  );
}
