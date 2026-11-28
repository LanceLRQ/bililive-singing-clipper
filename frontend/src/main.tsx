import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./App";
import "./index.css";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
  },
});

// Block browser-level zoom (trackpad pinch/Ctrl+wheel, Safari gestures, multi-touch pinch)
// while keeping timeline-scoped zoom and standard page scrolling intact.
window.addEventListener(
  "wheel",
  (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
    }
  },
  { passive: false }
);

const preventGesture = (e: Event) => {
  e.preventDefault();
};
document.addEventListener("gesturestart", preventGesture, { passive: false });
document.addEventListener("gesturechange", preventGesture, { passive: false });
document.addEventListener("gestureend", preventGesture, { passive: false });

document.addEventListener(
  "touchmove",
  (e) => {
    if (e.touches.length > 1) {
      e.preventDefault();
    }
  },
  { passive: false }
);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>
);
