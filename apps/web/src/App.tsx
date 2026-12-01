import { NavLink, Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./auth";
import { Brand } from "./components/Brand";
import { Admin } from "./pages/admin/Admin";
import { Account } from "./pages/Account";
import { Email } from "./pages/Email";
import { Login } from "./pages/Login";
import { Respond } from "./pages/Respond";
import { PreviewFrame } from "./pages/PreviewFrame";
import { DashboardFrame, SharedDashboard } from "./pages/SharedDashboard";
import { MediaPage } from "./pages/Media";
import { SurveyDetail } from "./pages/SurveyDetail";
import { Surveys } from "./pages/Surveys";
import { Users } from "./pages/Users";

export function App() {
  return (
    <Routes>
      {/* Respondents need no account: the survey page lives outside the signed-in app. */}
      <Route path="/s/:id" element={<Respond />} />
      {/* The screenshot renderer's page: one screen, handed over in window.__WX_PREVIEW__. */}
      <Route path="/__preview" element={<PreviewFrame />} />
      {/* Read-only dashboard links, and the dashboard renderer's page (window.__WX_DASHBOARD__). */}
      <Route path="/share/d/:token" element={<SharedDashboard />} />
      <Route path="/__dashboard" element={<DashboardFrame />} />
      <Route
        path="*"
        element={
          <AuthProvider>
            <Shell />
          </AuthProvider>
        }
      />
    </Routes>
  );
}

function Shell() {
  const { user, loading, logout } = useAuth();
  if (loading) return <div className="center muted">Loading…</div>;
  if (!user) return <Login />;
  return (
    <div className="shell">
      <header className="topbar">
        <NavLink to="/" className="brand">
          <Brand />
        </NavLink>
        <nav>
          <NavLink to="/surveys">Surveys</NavLink>
          <NavLink to="/email">Email</NavLink>
          <NavLink to="/media">Media</NavLink>
          {user.role === "admin" && <NavLink to="/users">Users</NavLink>}
          {user.role === "admin" && <NavLink to="/admin">Admin</NavLink>}
        </nav>
        <div className="me">
          <NavLink to="/account" className="who" title="Your account">
            {user.name || user.email} <span className={`role role-${user.role}`}>{user.role}</span>
          </NavLink>
          <button className="ghost" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>
      <main>
        <Routes>
          <Route path="/" element={<Navigate to="/surveys" replace />} />
          <Route path="/surveys" element={<Surveys />} />
          <Route path="/surveys/:id/*" element={<SurveyDetail />} />
          <Route path="/email/*" element={<Email />} />
          <Route path="/media" element={<MediaPage />} />
          <Route path="/users" element={user.role === "admin" ? <Users /> : <Navigate to="/surveys" replace />} />
          <Route path="/admin/*" element={user.role === "admin" ? <Admin /> : <Navigate to="/surveys" replace />} />
          <Route path="/account" element={<Account />} />
          <Route path="*" element={<p className="muted">Page not found.</p>} />
        </Routes>
      </main>
    </div>
  );
}
