import { Hono } from "hono";
import type { AppEnv } from "../env.js";

function sourceKey(requestId: string, token: string): string | null {
  return /^cf-upload-[A-Za-z0-9-]{16,80}$/.test(requestId) && /^[A-Za-z0-9-]{16,80}$/.test(token)
    ? `cyberbiz-upload/${requestId}/${token}.xlsx` : null;
}

// 隨機 capability token 只由 Worker 交給 Runner，不暴露給前端；排隊最長 24 小時。
export const cyberbizReportSource = new Hono<AppEnv>()
  .get("/source/:requestId", async (c) => {
    const key = sourceKey(c.req.param("requestId"), c.req.query("token") ?? "");
    if (!key || !c.env.UPLOADS) return c.text("Not found", 404);
    const object = await c.env.UPLOADS.get(key);
    if (!object) return c.text("Not found", 404);
    if (Number(object.customMetadata?.expiresAt ?? 0) <= Date.now()) {
      await c.env.UPLOADS.delete(key);
      return c.text("Expired", 410);
    }
    return new Response(object.body, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    } });
  })
  .post("/cleanup/:requestId", async (c) => {
    const key = sourceKey(c.req.param("requestId"), c.req.query("token") ?? "");
    if (!key || !c.env.UPLOADS) return c.text("Not found", 404);
    await c.env.UPLOADS.delete(key);
    return c.json({ ok: true });
  });
