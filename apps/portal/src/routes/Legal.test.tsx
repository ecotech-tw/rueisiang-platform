// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { useSession } from "../auth/session.js";
import { Login } from "./Login.js";

vi.mock("../auth/session.js", () => ({
  useSession: vi.fn(() => { throw new Error("公開政策頁不應讀取登入狀態。"); }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("政策頁不應呼叫 API。"); }));
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("公開政策與條款", () => {
  it.each([
    ["/privacy", "隱私權政策", "五、保存期間與您的權利"],
    ["/terms", "服務條款", "七、條款更新、準據法與聯絡"],
  ])("直接開啟 %s 不經登入或應用程式外殼，並設定分頁標題", async (path, title, lastSection) => {
    await act(async () => root.render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>));

    expect(container.querySelector("h1")?.textContent).toBe(title);
    expect(container.textContent).toContain(lastSection);
    expect(container.querySelector('a[href="/login"]')?.textContent).toBe("返回登入");
    expect(container.querySelector(`a[href="${path}"]`)?.getAttribute("aria-current")).toBe("page");
    expect(container.querySelector("aside")).toBeNull();
    expect(document.title).toBe(`瑞香 Ruei Siang | ${title}`);
    expect(useSession).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it("登入表單下方提供兩個可存取的政策連結，並保留登入入口", async () => {
    await act(async () => root.render(<MemoryRouter><Login /></MemoryRouter>));
    const footer = container.querySelector("footer");
    expect(footer?.querySelector('a[href="/privacy"]')?.textContent).toBe("隱私權政策");
    expect(footer?.querySelector('a[href="/terms"]')?.textContent).toBe("服務條款");
    expect(footer?.querySelector("nav")?.getAttribute("aria-label")).toBe("政策與條款");
    expect(container.querySelector('input[type="email"]')).not.toBeNull();
    expect(container.querySelector('input[type="password"]')).not.toBeNull();
    expect(container.querySelector('a[href^="/api/auth/google/start"]')).not.toBeNull();
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("隱私政策區分一般登入與報表授權，涵蓋定位、AI 及個資權利", async () => {
    await act(async () => root.render(<MemoryRouter initialEntries={["/privacy"]}><App /></MemoryRouter>));
    for (const text of ["openid", "Gmail", "Google Drive", "LINE", "GPS", "AI 服務供應商", "停止蒐集", "資訊窗口"]) {
      expect(container.textContent).toContain(text);
    }
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-09");
  });
});
