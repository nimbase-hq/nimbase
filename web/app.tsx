import { MarketplaceReview, RepoPage } from "./pages/stack-repos";
import { Welcome } from "./pages/welcome";
import { Stacks, StackPage } from "./pages/stack";
import { PageHeader } from "./components/page-header";
import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router";
import { AllSkills } from "./pages/all-skills";
import { AppShell } from "./components/app-shell";

import { Consent, ResumeAuthorization } from "./pages/consent";
import { JoinGate, SessionGate } from "./session";

import { Usage } from "./pages/usage";
import { People } from "./pages/people";
import { Integrations } from "./pages/integrations";
import { Settings } from "./pages/settings";
const Skill = lazy(() => import("./pages/skill"));
const PublicStack = lazy(() => import("./pages/public-stack"));
const PublicSkill = lazy(async () => ({
  default: (await import("./pages/skill")).PublicSkill,
}));
const Components = import.meta.env.DEV
  ? lazy(() => import("./dev/components"))
  : null;
const previews = import.meta.env.DEV
  ? [
      {
        path: "/preview/skills/:state",
        Screen: lazy(() => import("./dev/empty-skills")),
      },
      { path: "/preview/skills", Screen: lazy(() => import("./dev/skills")) },
      { path: "/preview/skill", Screen: lazy(() => import("./dev/skill")) },
      {
        path: "/preview/skill-history",
        Screen: lazy(() => import("./dev/skill-history")),
      },
      {
        path: "/preview/new-skill",
        Screen: lazy(() => import("./dev/new-skill")),
      },
      {
        path: "/preview/welcome/:state",
        Screen: lazy(() => import("./dev/welcome")),
      },
      { path: "/preview/connect", Screen: lazy(() => import("./dev/connect")) },
      { path: "/preview/share", Screen: lazy(() => import("./dev/share")) },
      { path: "/preview/stack", Screen: lazy(() => import("./dev/stack")) },
      ...["stack-repos", "add-to-repos", "stack-repo"].map((slug) => ({
        path: "/preview/" + slug,
        Screen: lazy(() => import("./dev/stack-repos")),
      })),
      { path: "/preview/people", Screen: lazy(() => import("./dev/people")) },
    ]
  : [];
export function App() {
  return (
    <Routes>
      {previews.map(({ path, Screen }) => (
        <Route
          key={path}
          path={path}
          element={
            <Suspense>
              <Screen />
            </Suspense>
          }
        />
      ))}
      {Components && (
        <Route
          path="/components"
          element={
            <Suspense>
              <Components />
            </Suspense>
          }
        />
      )}
      <Route
        path="/s/:token"
        element={
          <Suspense>
            <PublicSkill />
          </Suspense>
        }
      />
      <Route
        path="/k/:token/:member?"
        element={
          <Suspense>
            <PublicStack />
          </Suspense>
        }
      />
      <Route element={<SessionGate />}>
        <Route
          path="/k/:token/action/signin"
          element={<PublicStack resume />}
        />
      </Route>
      <Route path="/join/:token" element={<JoinGate />} />
      <Route element={<SessionGate />}>
        <Route path="/welcome" element={<Welcome />} />
        <Route path="/consent" element={<Consent />} />
        <Route path="/login" element={<ResumeAuthorization />} />
        <Route element={<AppShell />}>
          <Route path="/" element={<AllSkills />} />
          <Route
            path="/created"
            element={<Navigate replace to="/?owner=me" />}
          />
          <Route
            path="/skills/:name/history?"
            element={
              <Suspense>
                <Skill />
              </Suspense>
            }
          />
          <Route path="/stacks" element={<Stacks />} />
          <Route
            path="/integrations/marketplace"
            element={<MarketplaceReview />}
          />
          <Route path="/stacks/:name/repos/:id" element={<RepoPage />} />
          <Route path="/stacks/:name" element={<StackPage />} />
          <Route path="*" element={<PageHeader>Page not found</PageHeader>} />
          <Route
            path="/shared"
            element={<Navigate replace to="/?owner=shared" />}
          />
          <Route path="/usage" element={<Usage />} />
          <Route path="/people" element={<People />} />
          <Route path="/integrations" element={<Integrations />} />
          <Route path="/settings" element={<Settings />} />
        </Route>
      </Route>
    </Routes>
  );
}
