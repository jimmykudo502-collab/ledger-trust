import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { addDays } from "../../common/fiscalYears";
import { monthsHeld, scheduledDepreciation, type DepreciableAsset } from "./depreciation";

const FYE = "2026-12-31";

const dateArb = fc
  .integer({ min: 0, max: 365 * 30 })
  .map((days) => addDays("2010-01-01", days));

const assetArb: fc.Arbitrary<DepreciableAsset> = fc
  .record({
    acquiredOn: dateArb,
    costCents: fc.integer({ min: 0, max: 100_000_000_00 }),
    salvagePart: fc.integer({ min: 0, max: 100 }),
    straight: fc.boolean(),
    lifeMonths: fc.integer({ min: 1, max: 480 }),
    rateBp: fc.integer({ min: 1, max: 10_000 }),
  })
  .map(({ acquiredOn, costCents, salvagePart, straight, lifeMonths, rateBp }) => ({
    acquiredOn,
    costCents,
    salvageCents: Math.floor((costCents * salvagePart) / 200),
    method: straight ? "straight_line" : "declining_balance",
    lifeMonths: straight ? lifeMonths : null,
    rateBp: straight ? null : rateBp,
  }));

const fyeArb = fc.constantFrom("2026-12-31", "2026-03-31", "2026-06-30", "2026-09-30");

describe("scheduled depreciation (FR-39)", () => {
  it("never goes negative, never exceeds cost less salvage, and never goes down over time", () => {
    fc.assert(
      fc.property(assetArb, dateArb, dateArb, fyeArb, (asset, a, b, fye) => {
        const [early, late] = a <= b ? [a, b] : [b, a];
        const first = scheduledDepreciation(asset, early, fye);
        const second = scheduledDepreciation(asset, late, fye);
        expect(first).toBeGreaterThanOrEqual(0);
        expect(second).toBeLessThanOrEqual(Math.max(0, asset.costCents - asset.salvageCents));
        expect(second).toBeGreaterThanOrEqual(first);
        expect(Number.isInteger(second)).toBe(true);
      }),
    );
  });

  it("is nothing before the first month ends", () => {
    fc.assert(
      fc.property(assetArb, fyeArb, (asset, fye) => {
        expect(scheduledDepreciation(asset, addDays(asset.acquiredOn, -1), fye)).toBe(0);
      }),
    );
  });

  it("straight-line is fully depreciated at the end of its life and linear before that", () => {
    fc.assert(
      fc.property(assetArb.filter((asset) => asset.method === "straight_line"), fc.nat(600), (asset, extra) => {
        const depreciable = Math.max(0, asset.costCents - asset.salvageCents);
        const life = asset.lifeMonths ?? 1;
        // Walk forward `life + extra` month-ends from the acquisition month.
        const months = life + (extra % 24);
        const [y, m] = asset.acquiredOn.split("-").map(Number);
        const index = y * 12 + m - 1 + months - 1;
        const through = new Date(Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0)).toISOString().slice(0, 10);
        expect(monthsHeld(asset.acquiredOn, through)).toBe(months);
        expect(scheduledDepreciation(asset, through, FYE)).toBe(depreciable);
      }),
    );
  });

  it("works through known examples", () => {
    const truck: DepreciableAsset = {
      acquiredOn: "2026-03-15",
      costCents: 12_000_00,
      salvageCents: 0,
      method: "straight_line",
      lifeMonths: 60,
      rateBp: null,
    };
    // March to December: ten months of 200.00.
    expect(scheduledDepreciation(truck, "2026-12-31", FYE)).toBe(2_000_00);
    // A sale on Dec 15 doesn't count December.
    expect(scheduledDepreciation(truck, "2026-12-15", FYE)).toBe(1_800_00);

    const equipment: DepreciableAsset = {
      acquiredOn: "2026-07-10",
      costCents: 10_000_00,
      salvageCents: 0,
      method: "declining_balance",
      lifeMonths: null,
      rateBp: 3000,
    };
    // 30% for the six months held in FY 2026: 1,500.00.
    expect(scheduledDepreciation(equipment, "2026-12-31", FYE)).toBe(1_500_00);
    // FY 2027: 30% of 8,500.00 = 2,550.00; three months of it by March 31 is 637.50.
    expect(scheduledDepreciation(equipment, "2027-03-31", FYE)).toBe(1_500_00 + 637_50);
    expect(scheduledDepreciation(equipment, "2027-12-31", FYE)).toBe(4_050_00);

    // Declining balance stops at salvage.
    expect(scheduledDepreciation({ ...equipment, salvageCents: 9_000_00 }, "2030-12-31", FYE)).toBe(1_000_00);
  });
});
