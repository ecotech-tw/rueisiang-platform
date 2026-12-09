import { API_BASE_URL } from "./config.js";
import { LEGAL_DOCUMENTS } from "@rueisiang/ui/legal";
import { createAuthRedirectFetch } from "@rueisiang/auth/fetch-redirect";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, RouterProvider } from "react-router";
import { initializeLiff } from "./auth/liff.js";
import { App } from "./App.js";
import "./styles.css";

window.fetch = createAuthRedirectFetch(window.fetch.bind(window), window.location, API_BASE_URL);

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, refetchOnWindowFocus: false },
  },
});

const root = document.getElementById("root");
if (!root) throw new Error("找不到 #root。");

const reactRoot = createRoot(root);
// 政策頁不依賴 LINE，避免 LIFF 故障時連個資告知內容也無法閱讀。
const isLegalPage = Object.values(LEGAL_DOCUMENTS).some(({ path }) => path === window.location.pathname.replace(/\/+$/, ""));
void (isLegalPage ? Promise.resolve() : initializeLiff()).then(() => {
  // 保留 App 的宣告式 Routes，只提供 data router，讓排班的返回／前進也能阻擋離頁。
  const router = createBrowserRouter([{ path: "*", element: <App /> }]);
  reactRoot.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </StrictMode>,
  );
}).catch((error: unknown) => {
  console.error("LIFF 初始化失敗。", error);
  reactRoot.render(
    <main className="grid min-h-screen content-center justify-items-center gap-3 p-6 text-center" role="alert">
      <h1>LINE 打卡載入失敗</h1>
      <p className="max-w-[34rem] text-muted">無法連線到 LINE 登入服務，請確認網路後重新開啟打卡頁。</p>
      <button type="button" className="min-h-12 rounded-full border-0 bg-brand px-6 font-bold text-white focus-visible:outline-2 focus-visible:outline-offset-3 focus-visible:outline-ink" onClick={() => window.location.reload()}>重新載入</button>
    </main>,
  );
});
