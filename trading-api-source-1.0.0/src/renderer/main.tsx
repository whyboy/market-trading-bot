import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./shared/styles/global.css";
import { connectBrokerRefresh } from "./shared/query/brokerRefresh";
import { connectGlobalScrollbars } from "./shared/components/scrollbar/connectGlobalScrollbars";
import { App } from "./App";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
});

connectBrokerRefresh(queryClient);
const disconnectScrollbars = connectGlobalScrollbars();
import.meta.hot?.dispose(disconnectScrollbars);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
