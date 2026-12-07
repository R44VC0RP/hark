import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import { Analytics } from "./components/Analytics";
import { DitherBackground } from "./components/DitherBackground";
import { DocumentMetadata } from "./components/DocumentMetadata";
import { CliAuthorize } from "./pages/CliAuthorize";
import {
  AgentsTab,
  AppsTab,
  DashboardLayout,
  DashboardNotFound,
  DevicesTab,
  NotificationsTab,
} from "./pages/Dashboard";
import { Docs } from "./pages/Docs";
import { AlarmsPage } from "./pages/dashboard/Alarms";
import { AsksPage } from "./pages/dashboard/Asks";
import { DashboardHome } from "./pages/dashboard/Overview";
import { Setup } from "./pages/dashboard/Setup";
import { AgentRecipe } from "./pages/dashboard/setup/Agent";
import { AppRecipe } from "./pages/dashboard/setup/App";
import { OncallRecipe } from "./pages/dashboard/setup/Oncall";
import { WebhookRecipe } from "./pages/dashboard/setup/Webhook";
import { TeamLayout } from "./pages/dashboard/TeamLayout";
import { TeamApps, TeamPeople, TeamSettings } from "./pages/dashboard/TeamMore";
import { TeamNow } from "./pages/dashboard/TeamNow";
import { TeamOncall } from "./pages/dashboard/TeamOncall";
import { TeamOncallGroup } from "./pages/dashboard/TeamOncallGroup";
import { TeamPageDetail } from "./pages/dashboard/TeamPageDetail";
import { TeamPages } from "./pages/dashboard/TeamPages";
import { TeamSourceDetail, TeamSources } from "./pages/dashboard/TeamSources";
import { Join } from "./pages/Join";
import { Landing } from "./pages/Landing";
import { Launched } from "./pages/Launched";
import { Privacy, Terms } from "./pages/Legal";
import { NotFound } from "./pages/NotFound";
import { OAuthConsent } from "./pages/OAuthConsent";
import { Unsubscribe } from "./pages/Unsubscribe";

// Development only: the component gallery. The import is dropped from production builds.
const Gallery = import.meta.env?.DEV ? lazy(() => import("./dev/Gallery")) : null;

export function App() {
  return (
    <>
      <DitherBackground />
      <Analytics />
      <DocumentMetadata />
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/dashboard" element={<DashboardLayout />}>
          <Route index element={<DashboardHome />} />
          <Route path="asks" element={<AsksPage />} />
          <Route path="alarms" element={<AlarmsPage />} />
          <Route path="notifications" element={<NotificationsTab />} />
          <Route path="agents" element={<AgentsTab />} />
          <Route path="apps" element={<AppsTab />} />
          <Route path="devices" element={<DevicesTab />} />
          <Route path="setup" element={<Setup />} />
          <Route path="setup/webhook" element={<WebhookRecipe />} />
          <Route path="setup/agent" element={<AgentRecipe />} />
          <Route path="setup/app" element={<AppRecipe />} />
          <Route path="setup/oncall" element={<OncallRecipe />} />
          <Route path="teams" element={<Navigate replace to="/dashboard" />} />
          <Route
            path="teams/new"
            element={<Navigate replace to="/dashboard/setup/oncall?new=1" />}
          />
          <Route path="teams/:teamId" element={<TeamLayout />}>
            <Route index element={<TeamNow />} />
            <Route path="pages" element={<TeamPages />} />
            <Route path="pages/:pageId" element={<TeamPageDetail />} />
            <Route path="oncall" element={<TeamOncall />} />
            <Route path="oncall/:groupId" element={<TeamOncallGroup />} />
            <Route path="sources" element={<TeamSources />} />
            <Route path="sources/:serviceId" element={<TeamSourceDetail />} />
            <Route path="people" element={<TeamPeople />} />
            <Route path="apps" element={<TeamApps />} />
            <Route path="settings" element={<TeamSettings />} />
            <Route path="*" element={<DashboardNotFound />} />
          </Route>
          {/* The Billing tab is gone; old links land on the dashboard. */}
          <Route path="billing" element={<Navigate replace to="/dashboard" />} />
          <Route path="*" element={<DashboardNotFound />} />
        </Route>
        {Gallery ? (
          <Route
            path="/dev/ui"
            element={
              <Suspense fallback={null}>
                <Gallery />
              </Suspense>
            }
          />
        ) : null}
        <Route path="/join" element={<Join />} />
        <Route path="/join/:code" element={<Join />} />
        <Route path="/cli/authorize" element={<CliAuthorize />} />
        <Route path="/docs" element={<Docs />} />
        <Route path="/pricing" element={<Navigate replace to="/" />} />
        <Route path="/a/launched" element={<Launched />} />
        <Route path="/privacy" element={<Privacy />} />
        <Route path="/terms" element={<Terms />} />
        <Route path="/oauth/consent" element={<OAuthConsent />} />
        <Route path="/unsubscribe" element={<Unsubscribe />} />
        <Route path="*" element={<NotFound />} />
      </Routes>
    </>
  );
}
