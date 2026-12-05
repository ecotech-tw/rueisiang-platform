export async function ingestShopStatement({ apiUrl, ingestToken, report }, fetcher = fetch) {
  const response = await fetcher(`${apiUrl.replace(/\/$/, "")}/api/internal/cyberbiz-reports/shop-statement`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cyberbiz-report-token": ingestToken },
    body: JSON.stringify({
      scopeId: "cyberbiz:channel:shop",
      scopeName: "官網",
      periodStart: report.period.start,
      periodEnd: report.period.end,
      settlementAmount: report.settlementAmount,
      rows: report.items.map((item) => ({
        sku: item.sku,
        productName: item.productName,
        category: item.category,
        quantity: item.quantity,
        salesAmount: item.salesAmount,
      })),
      dailyRows: report.dailyPayouts,
    }),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`匯入對帳單失敗（HTTP ${response.status}）：${text.slice(0, 300)}`);
  const payload = text ? JSON.parse(text) : {};
  if (!payload.result?.scopeId) throw new Error("平台沒有回傳有效的匯入結果。");
  return payload.result;
}
