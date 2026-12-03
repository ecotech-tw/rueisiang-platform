import * as XLSX from "xlsx";
import { describe, expect, it } from "vitest";
import { parseCyberbizUpload } from "./cyberbiz-upload-parser.js";
import { shopFixtureRows } from "../../../../../../tools/cyberbiz-reports/test/shop-fixture.mjs";

function file(rows: unknown[][], name = "report.xlsx") {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), "報表");
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  return { name, size: buffer.byteLength, arrayBuffer: async () => buffer };
}

function payout() {
  return [
    ["日期: 2026-07-01 00:00:00 +0800 ~ 2026-07-31 23:59:59 +0800"],
    ["關帳時間", "入庫金額", "零用金變化", "收入類型", "收入金額", "POS機", "操作人員", "公司POS", "櫃位POS"],
    ["2026-07-02 12:00:00", 9999, 123, "現金", 200, "POS1", "人員", 500, 999],
    ["2026-07-02 18:00:00", 9999, 0, "信用卡", "1,200"],
    ["2026-07-03 18:00:00", 0, 0, "退款", -100],
  ];
}

function sales(range = "2026-07-01 00:00:00 +0800 ~ 2026-07-31 23:59:59 +0800") {
  return [
    [`日期: ${range}`],
    ["商品名稱", "SKU", "類別", "銷售數量", "退回數量", "淨銷售數量", "售額總計"],
    ["香皂", "SOAP-001", "沐浴", 5, 1, 4, 320],
    ["總計", "", "", 5, 1, 4, 320],
  ];
}

function shopFile(change: (sheets: Map<string, (string | number)[][]>) => void = () => {}) {
  const sheets = shopFixtureRows();
  change(sheets);
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of sheets) XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(rows), name);
  const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
  return { name: "官網.xlsx", size: buffer.byteLength, arrayBuffer: async () => buffer };
}

describe("CYBERBIZ 手動上傳解析", () => {
  it("官網依名稱選取三張表，包含退款與運費，不把第一張備註當報表", async () => {
    const { preview } = await parseCyberbizUpload(shopFile(), "shop");
    expect(preview).toMatchObject({ kind: "shop", coverageStart: "2026-07-01", coverageEnd: "2026-07-15", revenueAmount: 900, settlementAmount: 800,
      items: expect.arrayContaining([{ sku: "CYBERBIZ-CHARGE-運費", productName: "運費", category: "未分類", quantity: 1, grossAmount: 100, discountAmount: 0, salesAmount: 100 }]),
      dailyPayouts: [{ businessDate: "2026-07-01", payoutAmount: 900 }, { businessDate: "2026-07-15", payoutAmount: -100 }],
    });
  });

  it("官網缺工作表、金額不符、跨期與超過列數都拒絕預覽", async () => {
    await expect(parseCyberbizUpload(shopFile((sheets) => { sheets.delete("訂單明細"); }), "shop")).rejects.toThrow("找不到工作表");
    await expect(parseCyberbizUpload(shopFile((sheets) => { sheets.get("對帳總表")![10]![2] = 801; }), "shop")).rejects.toThrow("撥款金額對不上");
    await expect(parseCyberbizUpload(shopFile((sheets) => { sheets.get("訂單明細（依商品拆分）")![0]![0] = "對帳區間：2026/07/16 ~ 2026/07/31"; }), "shop")).rejects.toThrow("對帳區間不一致");
    await expect(parseCyberbizUpload(shopFile((sheets) => { sheets.get("訂單明細")![10002] = ["超限"]; }), "shop")).rejects.toThrow("10,000");
  });
  it("以收入金額按日彙總，忽略入庫、零用金及人工對帳欄位", async () => {
    const result = await parseCyberbizUpload(file(payout()), "payout");
    expect(result.preview).toEqual({ kind: "payout", coverageStart: "2026-07-01", coverageEnd: "2026-07-31", rows: [
      { businessDate: "2026-07-02", payoutAmount: 1400 },
      { businessDate: "2026-07-03", payoutAmount: -100 },
    ], total: 1300 });
    expect(result.sheet.maxRow).toBe(5);
  });

  it("銷售依標題找欄位，保留退貨與報表售額，不另算單價", async () => {
    const result = await parseCyberbizUpload(file(sales()), "sales");
    expect(result.preview).toMatchObject({ kind: "sales", reportMonth: "2026-07", rows: [
      { sku: "SOAP-001", productName: "香皂", category: "沐浴", grossQuantity: 5, returnQuantity: 1, netQuantity: 4, salesAmount: 320 },
    ], totals: { grossQuantity: 5, returnQuantity: 1, netQuantity: 4, salesAmount: 320 } });
  });

  it.each([
    "2026-07-02 00:00:00 +0800 ~ 2026-07-31 23:59:59 +0800",
    "2026-07-01 00:00:00 +0800 ~ 2026-08-31 23:59:59 +0800",
    "2026-12-01 00:00:00 +0800 ~ 2027-01-31 23:59:59 +0800",
  ])("自訂區間可預覽，後續僅上傳 Drive：%s", async (range) => {
    const result = await parseCyberbizUpload(file(sales(range)), "sales");
    expect(result.preview.coverageStart).toBe(range.slice(0, 10));
    expect(result.preview.coverageEnd).toBe(range.split("~ ")[1]!.slice(0, 10));
  });

  it("接受閏年完整二月", async () => {
    const result = await parseCyberbizUpload(file(sales("2028-02-01 00:00:00 +0800 ~ 2028-02-29 23:59:59 +0800")), "sales");
    expect(result.preview).toMatchObject({ reportMonth: "2028-02" });
  });

  it("總計對不上拒絕解析；缺 SKU 明確標示，保留原檔與其餘商品",  async () => {
    const mismatch = sales();
    mismatch[3]![6] = 321;
    await expect(parseCyberbizUpload(file(mismatch), "sales")).rejects.toThrow("合計不一致");
    const missing = sales();
    missing[2]![1] = "";
    expect((await parseCyberbizUpload(file(missing), "sales")).preview).toMatchObject({ skippedRows: [{ row: 3 }], rows: [] });
    const partlyMissing = sales();
    partlyMissing.splice(3, 0, ["未知商品", "", "", 1, 0, 1, 10]);
    partlyMissing[4] = ["總計", "", "", 6, 1, 5, 330];
    expect((await parseCyberbizUpload(file(partlyMissing), "sales")).preview).toMatchObject({ skippedRows: [{ row: 4 }], rows: [{ sku: "SOAP-001" }] });
  });

  it("空檔、錯誤類型、錯誤表頭不會當成零元匯入", async () => {
    await expect(parseCyberbizUpload(file(payout(), "report.csv"), "payout")).rejects.toThrow("XLSX");
    await expect(parseCyberbizUpload(file(payout().slice(0, 2)), "payout")).rejects.toThrow("沒有任何資料");
    await expect(parseCyberbizUpload(file(sales()), "payout")).rejects.toThrow("收入金額");
    const missing = payout();
    missing[2]![4] = "";
    await expect(parseCyberbizUpload(file(missing), "payout")).rejects.toThrow("缺少收入金額");
  });

  it("擋下範圍外、不存在的日期與不安全金額", async () => {
    for (const date of ["2026-06-30", "2026-07-32"]) {
      const rows = payout();
      rows[2]![0] = date;
      await expect(parseCyberbizUpload(file(rows), "payout")).rejects.toThrow();
    }
    for (const amount of [Number.MAX_SAFE_INTEGER, "不是金額"]) {
      const rows = payout();
      rows[2]![4] = amount;
      await expect(parseCyberbizUpload(file(rows), "payout")).rejects.toThrow();
    }
  });

  it("來源小數保留在預覽與原始檔，D1 後續才逐列取整", async () => {
    const rows = payout();
    rows[2]![4] = 100.4;
    expect((await parseCyberbizUpload(file(rows), "payout")).preview).toMatchObject({ total: 1200.4 });
  });

  it("保留 XLSX 儲存格型別，不把 Excel 錯誤碼當成金額", async () => {
    const workbook = XLSX.utils.book_new();
    const worksheet = XLSX.utils.aoa_to_sheet(payout());
    worksheet["E3"] = { t: "e", v: 7 };
    XLSX.utils.book_append_sheet(workbook, worksheet, "出金表");
    const buffer = XLSX.write(workbook, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
    await expect(parseCyberbizUpload({ name: "error.xlsx", size: buffer.byteLength, arrayBuffer: async () => buffer }, "payout")).rejects.toThrow("E3 含有 Excel 錯誤");
  });

  it("檔案大小限制在讀檔之前檢查", async () => {
    await expect(parseCyberbizUpload({ name: "big.xlsx", size: 26 * 1024 * 1024, arrayBuffer: async () => { throw new Error("不應讀取"); } }, "sales")).rejects.toThrow("25 MB");
  });
});
