import type { DepreciationSettings } from "../../common/fixedAssets/fixedAssetSchemas";
import { fiscalYearContaining } from "../../common/fiscalYears";

/**
 * Depreciation arithmetic for the fixed asset register (FR-39). Pure and
 * in integer cents.
 *
 * Conventions:
 * - Depreciation is charged by whole months. The month an asset is acquired
 *   counts in full; a month counts once its last day is reached, so the
 *   month of a sale counts only if the sale is on its last day.
 * - Straight-line spreads cost less salvage evenly over the life.
 * - Declining balance charges the annual rate on the net book value at the
 *   start of each fiscal year, prorated by the months the asset is held in
 *   that year, and never takes the book value below salvage.
 */

/** What the depreciation calculation needs to know about an asset. */
export interface DepreciableAsset extends DepreciationSettings {
  readonly acquiredOn: string;
  readonly costCents: number;
  readonly salvageCents: number;
}

const monthIndex = (iso: string): number => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

const pad = (value: number) => String(value).padStart(2, "0");

/** The last day of a month index, as `YYYY-MM-DD`. */
const monthEnd = (index: number): string => {
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  return `${year}-${pad(month)}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
};

/** The last month whose final day is on or before the date. */
const lastFullMonth = (iso: string): number => (monthEnd(monthIndex(iso)) === iso ? monthIndex(iso) : monthIndex(iso) - 1);

/**
 * Whole months of depreciation an asset has had by a date.
 * @param acquiredOn When the asset was acquired.
 * @param through The date depreciation is calculated to.
 */
export const monthsHeld = (acquiredOn: string, through: string): number =>
  Math.max(0, lastFullMonth(through) - monthIndex(acquiredOn) + 1);

/**
 * Accumulated depreciation an asset should have by a date, in cents.
 * @param asset Cost, salvage, acquisition date and method.
 * @param through The date to calculate to.
 * @param fiscalYearEnd The client's fiscal year-end (declining balance works by fiscal year).
 */
export const scheduledDepreciation = (asset: DepreciableAsset, through: string, fiscalYearEnd: string): number => {
  const depreciable = Math.max(0, asset.costCents - asset.salvageCents);
  const months = monthsHeld(asset.acquiredOn, through);
  if (depreciable === 0 || months === 0) return 0;
  if (asset.method === "straight_line") {
    const life = asset.lifeMonths ?? 1;
    return months >= life ? depreciable : Math.round((depreciable * months) / life);
  }
  return decliningBalance(asset, months, fiscalYearEnd);
};

const decliningBalance = (asset: DepreciableAsset, months: number, fiscalYearEnd: string): number => {
  const rateBp = asset.rateBp ?? 0;
  const first = monthIndex(asset.acquiredOn);
  const last = first + months - 1;
  const yearOf = (index: number) => fiscalYearContaining(fiscalYearEnd, monthEnd(index)).endYear;
  let accumulated = 0;
  let index = first;
  while (index <= last) {
    const year = yearOf(index);
    let heldInYear = 0;
    let countedInYear = 0;
    for (let m = index; yearOf(m) === year; m += 1) {
      heldInYear += 1;
      if (m <= last) countedInYear += 1;
    }
    const bookValue = asset.costCents - accumulated;
    const room = Math.max(0, bookValue - asset.salvageCents);
    const yearCharge = Math.min(room, Math.round((bookValue * rateBp * heldInYear) / 120_000));
    accumulated += countedInYear === heldInYear ? yearCharge : Math.round((yearCharge * countedInYear) / heldInYear);
    index += heldInYear;
  }
  return accumulated;
};
