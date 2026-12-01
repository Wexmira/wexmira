import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider, createBrowserRouter } from "react-router";
import "@fontsource-variable/inter";
import "@fontsource-variable/fraunces/opsz.css";
import { App } from "./App";
import { applyThemePref } from "./prefs";
import "./styles.css";

// The app's light/dark mode before the first paint (respondent pages and the renderers keep their own look).
if (!/^\/(s\/|__preview|__dashboard)/.test(location.pathname)) applyThemePref();

// A data router (one catch-all route; App keeps its own <Routes>) so pages can use useBlocker.
const router = createBrowserRouter([{ path: "*", element: <App /> }]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RouterProvider router={router} />
  </StrictMode>,
);
