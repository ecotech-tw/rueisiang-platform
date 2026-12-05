import { eq, sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import { cyberbizProducts, items } from "./schema/items.js";
import { wmsItems } from "./schema/wms.js";

interface OrderRestockIdentity {
  productId: string;
  variantId: string;
  sku: string;
}

/** 同 SKU 只能阻擋略過、提示修復連結，不能據此配對或寫入庫存。 */
export async function readOutsideWmsRestockGuard(db: Database, identity: OrderRestockIdentity): Promise<SQL<number> | undefined> {
  if (!identity.productId || !identity.variantId || !identity.sku.trim()) return undefined;
  const scope = await db.select({ itemId: wmsItems.itemId, sku: items.sku, variantId: cyberbizProducts.cyberbizVariantId })
    .from(wmsItems).innerJoin(items, eq(items.id, wmsItems.itemId))
    .leftJoin(cyberbizProducts, eq(cyberbizProducts.itemId, items.id));
  const sku = identity.sku.trim().toUpperCase();
  // SQLite upper/trim 不等價於 JS 的 Unicode 正規化，判斷只維持同一個來源。
  if (scope.some((row) => row.sku.trim().toUpperCase() === sku || row.variantId === identity.variantId)) return undefined;
  const snapshot = JSON.stringify(scope.map((row) => [row.itemId, row.sku, row.variantId]));
  // EXCEPT 比對集合，避免逐列掃 JSON 的平方成本；數量變動不影響列管範圍。
  return sql<number>`NOT EXISTS (
    SELECT ${wmsItems.itemId}, ${items.sku}, ${cyberbizProducts.cyberbizVariantId}
    FROM ${wmsItems}
    INNER JOIN ${items} ON ${items.id} = ${wmsItems.itemId}
    LEFT JOIN ${cyberbizProducts} ON ${cyberbizProducts.itemId} = ${items.id}
    EXCEPT
    SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]')
    FROM json_each(${snapshot})
  )`;
}
