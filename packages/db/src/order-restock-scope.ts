import { sql, type SQL } from "drizzle-orm";
import type { Database } from "./client.js";
import { cyberbizProducts, items } from "./schema/items.js";
import { wmsItems } from "./schema/wms.js";

interface OrderRestockIdentity {
  productId: string;
  variantId: string;
  sku: string;
}

/** 同 SKU 只能阻擋略過、提示修復連結，不能據此配對或寫入庫存。 */
export function outsideWmsRestockGuard(identity: OrderRestockIdentity): SQL<number> {
  if (!identity.productId || !identity.variantId || !identity.sku.trim()) return sql<number>`0`;
  return sql<number>`NOT EXISTS (
    SELECT 1 FROM ${wmsItems}
    INNER JOIN ${items} ON ${items.id} = ${wmsItems.itemId}
    LEFT JOIN ${cyberbizProducts} ON ${cyberbizProducts.itemId} = ${items.id}
    WHERE upper(trim(${items.sku})) = ${identity.sku.trim().toUpperCase()}
       OR ${cyberbizProducts.cyberbizVariantId} = ${identity.variantId}
  )`;
}

export async function isOutsideWmsRestockScope(db: Database, identity: OrderRestockIdentity): Promise<boolean> {
  const row = await db.get<{ outside: number }>(sql`SELECT ${outsideWmsRestockGuard(identity)} AS outside`);
  return row?.outside === 1;
}
