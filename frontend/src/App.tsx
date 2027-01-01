import { lazy, type ReactNode, Suspense } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth/AuthContext";
import AuthPage from "./auth/AuthPage";
import LandingPage from "./landing/LandingPage";
import LoadAgain from "./LoadAgain";
import PlanListPage from "./plans/PlanListPage";
import ModesPage from "./play/modes/ModesPage";
import { PAGES } from "./play/pages";

// Babylon.js is large: the 3D pages load only when opened.
const PlanPage = lazy(() => import("./plans/PlanPage"));
const FixtureViewer = lazy(() => import("./viewer/FixtureViewer"));
const StoryPage = lazy(PAGES.story);
const CreativePage = lazy(PAGES.creative);
const DemoPage = lazy(PAGES.demo);
const ScanPage = lazy(() => import("./scan/ScanPage"));

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <LoadAgain>
          <Suspense fallback={<p className="loading">Loading the 3D view…</p>}>
            {/* Unknown paths go to the landing page; signed-in users reach their plans from there. */}
            <Routes>
              <Route path="/" element={<LandingPage />} />
              <Route path="/login" element={<AuthPage mode="login" />} />
              <Route path="/register" element={<AuthPage mode="register" />} />
              <Route path="/viewer" element={<FixtureViewer />} />
              <Route path="/play" element={<ModesPage />} />
              <Route path="/scan" element={<ScanPage />} />
              <Route path="/play/story/:job?" element={<StoryPage />} />
              <Route path="/play/creative" element={<CreativePage />} />
              <Route path="/play/demo/:preset?" element={<DemoPage />} />
              <Route path="/plans" element={<RequireAuth><PlanListPage /></RequireAuth>} />
              <Route path="/plans/:id" element={<RequireAuth><PlanPage /></RequireAuth>} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </LoadAgain>
      </BrowserRouter>
    </AuthProvider>
  );
}

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, loading, waiting } = useAuth();
  const location = useLocation();
  if (loading) return <p className="loading">{waiting ? "The server isn't answering. Trying again…" : "Signing you in…"}</p>;
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}
