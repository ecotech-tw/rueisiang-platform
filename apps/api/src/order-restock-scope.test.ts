import { createDatabase } from "@rueisiang/db";
import { cyberbizProducts, items, wmsItems } from "@rueisiang/db/schema";
import { eq, sql } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { readOutsideWmsRestockGuard } from "../../../packages/db/src/order-restock-scope.js";
import { createTargetOnlyD1 } from "./local-d1/d1.js";

let db: ReturnType<typeof createDatabase>;
const soap = { productId: "100", variantId: "200", sku: "SOAP" };
const box = { productId: "110", variantId: "210", sku: "BOX" };
const isOutsideWmsRestockScope = async (database: typeof db, identity: typeof box) => Boolean(await readOutsideWmsRestockGuard(database, identity));

beforeEach(async () => {
  db = createDatabase(createTargetOnlyD1() as never);
  await db.insert(items).values({ id: "soap", sku: "SOAP", name: "香皂", source: "cyberbiz" });
  await db.insert(wmsItems).values({ itemId: "soap", quantity: 0 });
  await db.insert(cyberbizProducts).values({ itemId: "soap", cyberbizProductId: soap.productId, cyberbizVariantId: soap.variantId });
});

describe("以 WMS 登錄範圍判斷回補", () => {
  it("沒有 WMS 品項即可略過，不需要另外設定排除", async () => {
    expect(await isOutsideWmsRestockScope(db, box)).toBe(true);
  });
  it("官網鏡像有商品但未入庫，仍不屬於 WMS 列管範圍", async () => {
    await db.insert(items).values({ id: "box", sku: "BOX", name: "組合", source: "cyberbiz" });
    await db.insert(cyberbizProducts).values({ itemId: "box", cyberbizProductId: box.productId, cyberbizVariantId: box.variantId });
    expect(await isOutsideWmsRestockScope(db, box)).toBe(true);
  });
  it("零庫存及停用主檔仍有 WMS 登錄，不能視為不列管", async () => {
    await db.update(items).set({ active: 0 });
    expect(await isOutsideWmsRestockScope(db, soap)).toBe(false);
  });
  it("WMS 有同 SKU 但缺少外部連結，不能直接略過", async () => {
    await db.delete(cyberbizProducts);
    expect(await isOutsideWmsRestockScope(db, { ...soap, variantId: "999", sku: " soap " })).toBe(false);
  });
  it("WMS 有同款式但 SKU 或商品 ID 不符，不能直接略過", async () => {
    expect(await isOutsideWmsRestockScope(db, { ...soap, productId: "999", sku: "OTHER" })).toBe(false);
  });
  it("同商品的另一款式與另一個 SKU，不因母商品相同就假定已列管", async () => {
    expect(await isOutsideWmsRestockScope(db, { ...box, productId: soap.productId })).toBe(true);
  });
  it.each(["productId", "variantId", "sku"] as const)("缺少 %s 不能宣稱已確認在 WMS 範圍之外", async (field) => {
    expect(await isOutsideWmsRestockScope(db, { ...box, [field]: "" })).toBe(false);
  });
  it.each([{ stored: "é", incoming: "é" }, { stored: "é", incoming: "É" }, { stored: "ß", incoming: "SS" }, { stored: "soap\t", incoming: "SOAP" }])("Unicode／空白正規化 $stored 與 $incoming 不會藏掉缺連結", async ({ stored, incoming }) => {
    await db.delete(cyberbizProducts);
    await db.update(items).set({ sku: stored });
    expect(await isOutsideWmsRestockScope(db, { ...box, sku: incoming })).toBe(false);
  });
  it("同一 SQL guard 能看見讀取後才新增的 WMS 品項", async () => {
    const guard = await readOutsideWmsRestockGuard(db, box);
    expect(await isOutsideWmsRestockScope(db, box)).toBe(true);
    await db.insert(items).values({ id: "box", sku: "BOX", name: "新列管", source: "custom" });
    await db.insert(wmsItems).values({ itemId: "box", quantity: 0 });
    expect(await db.get<{ outside: number }>(sql`SELECT ${guard} AS outside`)).toEqual({ outside: 0 });
  });
  it("不同 SKU 的已列管品項修復成相同款式後，guard 也拒絕略過", async () => {
    const guard = await readOutsideWmsRestockGuard(db, box);
    await db.update(cyberbizProducts).set({ cyberbizVariantId: box.variantId }).where(eq(cyberbizProducts.itemId, "soap"));
    expect(await db.get<{ outside: number }>(sql`SELECT ${guard} AS outside`)).toEqual({ outside: 0 });
  });
  it("列管數量變動不影響未列管判斷", async () => {
    const guard = await readOutsideWmsRestockGuard(db, box);
    await db.update(wmsItems).set({ quantity: 12 });
    expect(await db.get<{ outside: number }>(sql`SELECT ${guard} AS outside`)).toEqual({ outside: 1 });
  });
  it("列管快照以單一 JSON 綁定，輸入 SKU 不插入 SQL 或當作寫入連結", async () => {
    const identity = { ...box, sku: "BOX' OR 1=1 --" };
    const query = db.select({ id: items.id }).from(items).where(await readOutsideWmsRestockGuard(db, identity)).toSQL();
    expect(query.params).toHaveLength(1); expect(query.sql).not.toContain(identity.sku);
    expect(await isOutsideWmsRestockScope(db, identity)).toBe(true);
  });
});
