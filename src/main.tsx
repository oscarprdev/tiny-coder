import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import "./styles/app.css";

const root = document.getElementById("root");
if (!root) throw new Error("#root is missing from index.html");

createRoot(root).render(
  <StrictMode>
    <ErrorBoundary
      fallback={(error, reset) => (
        <div className="panel-empty" style={{ height: "100vh" }}>
          <span>Something went wrong.</span>
          <span className="text-3">{error.message}</span>
          <button type="button" className="btn" onClick={reset}>
            Reload view
          </button>
        </div>
      )}
    >
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
