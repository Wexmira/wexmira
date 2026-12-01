import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import "@fontsource-variable/inter";
import "@fontsource-variable/fraunces/opsz.css";
import { App } from "./App";
import { applyThemePref } from "./prefs";
import "./styles.css";

// The app's light/dark mode before the first paint (respondent pages keep their survey's look).
if (!/^\/(s\/|__preview)/.test(location.pathname)) applyThemePref();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </StrictMode>,
);
