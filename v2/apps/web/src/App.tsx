import { Route, Switch } from "wouter";
import { BusinessInquiryModal } from "./components/BusinessInquiryModal";
import { ClientConfigModal } from "./components/ClientConfigModal";
import { Layout } from "./components/Layout";
import { AboutPage } from "./pages/AboutPage";
import { AdminDataPage } from "./pages/AdminDataPage";
import { AdvertisePage } from "./pages/AdvertisePage";
import { ComparePage } from "./pages/ComparePage";
import { GovernancePage } from "./pages/GovernancePage";
import { LeaderboardPage } from "./pages/LeaderboardPage";
import { MarketPage } from "./pages/MarketPage";
import { MembershipPage } from "./pages/MembershipPage";
import { MerchantPage } from "./pages/MerchantPage";
import { ModelDetailPage } from "./pages/ModelDetailPage";
import { ModelsCatalogPage } from "./pages/ModelsCatalogPage";
import { OneKeyPage } from "./pages/OneKeyPage";
import { PlaygroundPage } from "./pages/PlaygroundPage";
import { SetupCenterPage } from "./pages/SetupCenterPage";
import { SignalsPage } from "./pages/SignalsPage";
import { SiteDetailPage } from "./pages/SiteDetailPage";
import { SlaPage } from "./pages/SlaPage";
import { SubmitPage } from "./pages/SubmitPage";
import { VerifyVaultPage } from "./pages/VerifyVaultPage";

export function App() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={MarketPage} />
        <Route path="/stations" component={LeaderboardPage} />
        <Route path="/stations/" component={LeaderboardPage} />
        <Route path="/models" component={ModelsCatalogPage} />
        <Route path="/models/" component={ModelsCatalogPage} />
        <Route path="/setup" component={SetupCenterPage} />
        <Route path="/setup/" component={SetupCenterPage} />
        <Route path="/playground" component={PlaygroundPage} />
        <Route path="/playground/" component={PlaygroundPage} />
        <Route path="/one-key" component={OneKeyPage} />
        <Route path="/one-key/" component={OneKeyPage} />
        <Route path="/s/:domain" component={SiteDetailPage} />
        <Route path="/site/:domain" component={SiteDetailPage} />
        <Route path="/site/:domain/" component={SiteDetailPage} />
        <Route path="/model/:slug" component={ModelDetailPage} />
        <Route path="/model/:slug/" component={ModelDetailPage} />
        <Route path="/verify" component={VerifyVaultPage} />
        <Route path="/verify/" component={VerifyVaultPage} />
        <Route path="/changes">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/changes/">{() => <SignalsPage defaultMode="changes" />}</Route>
        <Route path="/trust">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/trust/">{() => <SignalsPage defaultMode="trust" />}</Route>
        <Route path="/compare" component={ComparePage} />
        <Route path="/compare/" component={ComparePage} />
        <Route path="/membership" component={MembershipPage} />
        <Route path="/membership/" component={MembershipPage} />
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
