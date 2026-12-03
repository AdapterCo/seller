import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { App } from "./app/App";
import { Providers } from "./app/providers";
import { applyStoredTheme } from "./app/theme";
import { APP_NAME } from "./branding";
import "./styles/index.css";

document.title = APP_NAME;
applyStoredTheme();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <Providers>
        <App />
      </Providers>
    </BrowserRouter>
  </StrictMode>,
);
