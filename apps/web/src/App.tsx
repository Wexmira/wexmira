import { useEffect } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { AuthProvider, useAuth } from "./auth";
import { AppShell } from "./components/Shell";
import { PageSkeleton, ToastProvider } from "./components/ui";
import { Admin } from "./pages/admin/Admin";
import { Account } from "./pages/Account";
import { Email } from "./pages/Email";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Respond } from "./pages/Respond";
import { PreviewFrame } from "./pages/PreviewFrame";
import { DashboardFrame, SharedDashboard } from "./pages/SharedDashboard";
import { MediaPage } from "./pages/Media";
import { SurveyDetail } from "./pages/SurveyDetail";
import { Surveys } from "./pages/Surveys";
import { Users } from "./pages/Users";
import { PrivacyCenter } from "./pages/privacy/PrivacyCenter";
import { applyThemePref, clearThemePref } from "./prefs";

export function App() {
  return (
    <ToastProvider>
      <Routes>
        {/* Respondents need no account: the survey page lives outside the signed-in app. */}
        <Route path="/s/:id" element={<PlainPage><Respond /></PlainPage>} />
        {/* The screenshot renderer's page: one screen, handed over in window.__WX_PREVIEW__. */}
        <Route path="/__preview" element={<PlainPage><PreviewFrame /></PlainPage>} />
        {/* Read-only dashboard links, and the dashboard renderer's page (window.__WX_DASHBOARD__). */}
        <Route path="/share/d/:token" element={<SharedDashboard />} />
        <Route path="/__dashboard" element={<PlainPage><DashboardFrame /></PlainPage>} />
        <Route
          path="*"
          element={
            <AuthProvider>
              <Shell />
            </AuthProvider>
          }
        />
      </Routes>
    </ToastProvider>
  );
}

/** Respondent pages and the renderers keep their own look: the app's light/dark choice is not applied there. */
function PlainPage({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    clearThemePref();
    return () => applyThemePref();
  }, []);
  return <>{children}</>;
}

function Shell() {
  const { user, loading } = useAuth();
  const { pathname } = useLocation();
  if (loading)
    return (
      <div className="boot">
        <PageSkeleton />
      </div>
    );
  if (!user) return <Login />;
  return (
    <AppShell>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/surveys" element={<Surveys />} />
        <Route path="/surveys/:id/*" element={<SurveyDetail />} />
        <Route path="/email/*" element={<Email />} />
        <Route path="/media" element={<MediaPage />} />
        <Route path="/users" element={user.role === "admin" ? <Users /> : <Navigate to="/surveys" replace />} />
        <Route path="/admin/*" element={user.role === "admin" ? <Admin /> : <Navigate to="/surveys" replace />} />
        <Route path="/privacy/*" element={user.role === "admin" || user.privacyOfficer ? <PrivacyCenter /> : <Navigate to="/surveys" replace />} />
        <Route path="/account" element={<Account />} />
        <Route path="*" element={<p className="muted">Page not found: {pathname}</p>} />
      </Routes>
    </AppShell>
  );
}
