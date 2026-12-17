import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { Account } from "../../../common/accounts/accountSchemas";
import type { DepreciationSettings } from "../../../common/fixedAssets/fixedAssetSchemas";
import { describeSettings, readSettings, settingsDraft, suggestedAccountId } from "./fixedAssetLogic";

const settingsArb: fc.Arbitrary<DepreciationSettings> = fc.oneof(
  fc.integer({ min: 1, max: 1200 }).map((lifeMonths) => ({ method: "straight_line" as const, lifeMonths, rateBp: null as number | null })),
  fc.integer({ min: 1, max: 10_000 }).map((rateBp) => ({ method: "declining_balance" as const, lifeMonths: null as number | null, rateBp })),
);

describe("fixed asset form logic", () => {
  it("reads back whatever settings it shows (yearly lives and whole-percent rates)", () => {
    fc.assert(
      fc.property(settingsArb, (settings) => {
        const shown = settingsDraft(settings);
        const read = readSettings(shown);
        if (settings.method === "straight_line") {
          // Lives shown in years with two decimals come back within a month.
          expect(typeof read === "object" && Math.abs((read.lifeMonths ?? 0) - (settings.lifeMonths ?? 0)) <= 1).toBe(true);
        } else {
          expect(read).toEqual(settings);
        }
      }),
    );
  });

  it("refuses blank or out-of-range settings", () => {
    expect(readSettings({ method: "straight_line", lifeYears: "", ratePercent: "" })).toMatch(/useful life/);
    expect(readSettings({ method: "straight_line", lifeYears: "abc", ratePercent: "" })).toMatch(/useful life/);
    expect(readSettings({ method: "declining_balance", lifeYears: "", ratePercent: "150" })).toMatch(/rate/);
    expect(readSettings({ method: "declining_balance", lifeYears: "", ratePercent: "30%" })).toEqual({ method: "declining_balance", lifeMonths: null, rateBp: 3000 });
    expect(readSettings({ method: "straight_line", lifeYears: "2.5", ratePercent: "" })).toEqual({ method: "straight_line", lifeMonths: 30, rateBp: null });
  });

  it("describes settings and suggests disposal accounts by name", () => {
    expect(describeSettings({ method: "straight_line", lifeMonths: 60, rateBp: null })).toBe("Straight-line, 5 yrs");
    expect(describeSettings({ method: "straight_line", lifeMonths: 30, rateBp: null })).toBe("Straight-line, 30 mo");
    expect(describeSettings({ method: "declining_balance", lifeMonths: null, rateBp: 3000 })).toBe("Declining balance, 30%");
    const accounts = [
      { id: 1, code: "1000", name: "Chequing" },
      { id: 2, code: "1990", name: "Proceeds on disposal of assets" },
      { id: 3, code: "4900", name: "Gain or loss on disposal of assets" },
    ] as Account[];
    expect(suggestedAccountId(accounts, "proceeds")).toBe(2);
    expect(suggestedAccountId(accounts, "gainLoss")).toBe(3);
    expect(suggestedAccountId(accounts.slice(0, 1), "gainLoss")).toBeNull();
  });
});
