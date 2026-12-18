import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter } from "react-router";
import App from "./App.tsx";
import { queryClient } from "./lib/queryClient.ts";
import { UiStateProvider } from "./state/UiState.tsx";
import "./styles/base.css";
import "./styles/layout.css";
import "./styles/pages.css";

const rootElement = document.getElementById("root");
if (rootElement === null) throw new Error("root element not found");

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <UiStateProvider>
        <BrowserRouter>
          <App />
        </BrowserRouter>
      </UiStateProvider>
    </QueryClientProvider>
  </StrictMode>,
);
