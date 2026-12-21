import { calculateSeveranceBases, severanceService } from "@rueisiang/db";
import { describe, expect, it } from "vitest";

describe("資遣費曆年月日與基數（對照勞動部試算表）", () => {
  it.each([
    ["2023-01-01", "2026-07-16", { years: 3, months: 6, days: 15 }],
    ["2024-01-01", "2025-01-01", { years: 1, months: 0, days: 0 }],
    ["2026-01-01", "2026-01-02", { years: 0, months: 0, days: 1 }],
    ["2026-01-31", "2026-03-01", { years: 0, months: 1, days: 0 }],
    ["2024-01-31", "2024-03-01", { years: 0, months: 1, days: 0 }],
    ["2024-02-29", "2025-03-01", { years: 1, months: 0, days: 0 }],
    ["2026-01-01", "2026-01-01", { years: 0, months: 0, days: 0 }],
  ])("%s 到 %s（不含）", (start, end, service) => expect(severanceService(start, end)).toEqual(service));

  it("新制包含契約最後一天，畸零日按月 30 日、年 12 月比例，不以 365 日替代", () => {
    expect(calculateSeveranceBases("2023-01-01", "2026-07-15", "new")).toMatchObject({ newBase720ths: 1275, oldBaseTwelfths: 0 });
  });
  it("新制最高六個月，不截掉舊制保留年資", () => {
    expect(calculateSeveranceBases("2010-01-01", "2026-04-15", "new").newBase720ths).toBe(4320);
    expect(calculateSeveranceBases("2000-01-01", "2026-04-15", "mixed", "2005-07-01")).toMatchObject({ newBase720ths: 4320, oldBaseTwelfths: 66 });
  });
  it("舊制一個畸零日僅進位一個月年資，不是多給一整個月平均工資", () => {
    expect(calculateSeveranceBases("2024-01-01", "2025-01-01", "old").oldBaseTwelfths).toBe(13);
    expect(calculateSeveranceBases("2026-01-01", "2026-01-01", "old").oldBaseTwelfths).toBe(1);
  });
  it("分段不重疊計入轉換日", () => {
    expect(calculateSeveranceBases("2005-06-01", "2005-07-01", "mixed", "2005-07-01")).toEqual({ oldService: { years: 0, months: 1, days: 0 }, newService: { years: 0, months: 0, days: 1 }, oldBaseTwelfths: 1, newBase720ths: 1 });
  });
  it.each([
    ["2026-02-30", "2026-04-01", "new", null],
    ["2026-04-02", "2026-04-01", "new", null],
    ["2000-01-01", "2026-04-01", "new", null],
    ["2000-01-01", "2026-04-01", "mixed", "2005-06-30"],
    ["2026-01-01", "2026-04-01", "mixed", "2026-01-01"],
    ["2000-01-01", "2026-04-01", "mixed", "2026-04-02"],
  ] as const)("拒絕非法或未確認年資：%s %s %s %s", (start, last, regime, converted) => {
    expect(() => calculateSeveranceBases(start, last, regime, converted)).toThrow();
  });
});
