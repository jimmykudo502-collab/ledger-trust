import type {
  AssetClass,
  FixedAsset,
  FixedAssetSchedule,
  ScheduleGroup,
  ScheduleRow,
  ScheduleTotals,
} from "../../common/fixedAssets/fixedAssetSchemas";
import type { DateRange } from "../../common/fiscalYears";
import type { AssetLineTotal } from "../repositories/FixedAssetRepository";
import { scheduledDepreciation } from "./depreciation";

/**
 * Pure builders for the fixed asset continuity schedule (FR-41). Every
 * amount comes from journal lines tagged to the asset, so the schedule
 * always agrees with the general ledger.
 */

/** An asset's cost and accumulated depreciation movements for a range (accumulated is credit-positive). */
export interface AssetPosition {
  readonly costOpeningCents: number;
  readonly costAdditionsCents: number;
  readonly costDisposalsCents: number;
  readonly accumulatedOpeningCents: number;
  readonly depreciationCents: number;
  readonly accumulatedDisposalsCents: number;
}

/**
 * Totals an asset's tagged lines on its class's cost and accumulated
 * depreciation accounts. Lines in the asset's disposal entry count as
 * disposals; everything else in the range counts as additions or
 * depreciation (reversals net off).
 * @param asset The asset.
 * @param assetClass Its class (which names the accounts).
 * @param totals Line totals from the repository, for any assets.
 */
export const assetPosition = (asset: FixedAsset, assetClass: AssetClass, totals: readonly AssetLineTotal[]): AssetPosition => {
  let position: AssetPosition = {
    costOpeningCents: 0,
    costAdditionsCents: 0,
    costDisposalsCents: 0,
    accumulatedOpeningCents: 0,
    depreciationCents: 0,
    accumulatedDisposalsCents: 0,
  };
  for (const total of totals) {
    if (total.assetId !== asset.id) continue;
    const net = total.debitCents - total.creditCents;
    if (total.accountId === assetClass.costAccountId) {
      position = {
        ...position,
        costOpeningCents: position.costOpeningCents + total.beforeCents,
        costAdditionsCents: position.costAdditionsCents + (total.inDisposal ? 0 : net),
        costDisposalsCents: position.costDisposalsCents + (total.inDisposal ? -net : 0),
      };
    } else if (total.accountId === assetClass.accumulatedAccountId) {
      position = {
        ...position,
        accumulatedOpeningCents: position.accumulatedOpeningCents - total.beforeCents,
        depreciationCents: position.depreciationCents + (total.inDisposal ? 0 : -net),
        accumulatedDisposalsCents: position.accumulatedDisposalsCents + (total.inDisposal ? net : 0),
      };
    }
  }
  return position;
};

/** Closing cost and accumulated depreciation from a position. */
export const closingOf = (position: AssetPosition) => ({
  costCents: position.costOpeningCents + position.costAdditionsCents - position.costDisposalsCents,
  accumulatedCents: position.accumulatedOpeningCents + position.depreciationCents - position.accumulatedDisposalsCents,
});

/** Everything the schedule is built from. */
export interface ScheduleInput {
  readonly range: DateRange;
  readonly classes: readonly AssetClass[];
  readonly assets: readonly FixedAsset[];
  /** Line totals for the range. */
  readonly totals: readonly AssetLineTotal[];
  /** Account id → "code name". */
  readonly accountLabels: ReadonlyMap<number, string>;
  /** Account id → closing balance at the end of the range, debit-positive. */
  readonly ledgerClosing: ReadonlyMap<number, number>;
  readonly fiscalYearEnd: string;
}

const NUMBER_KEYS = [
  "costOpeningCents",
  "costAdditionsCents",
  "costDisposalsCents",
  "costClosingCents",
  "accumulatedOpeningCents",
  "depreciationCents",
  "accumulatedDisposalsCents",
  "accumulatedClosingCents",
  "netBookValueCents",
  "unpostedCents",
  "proceedsCents",
  "gainLossCents",
] as const;

const addUp = (rows: readonly (ScheduleRow | ScheduleTotals)[]): ScheduleTotals =>
  Object.fromEntries(NUMBER_KEYS.map((key) => [key, rows.reduce((sum, row) => sum + (row[key] ?? 0), 0)])) as unknown as ScheduleTotals;

const isZero = (row: ScheduleRow) => NUMBER_KEYS.every((key) => !row[key]);

/**
 * One asset's schedule row for the range.
 * @param asset The asset.
 * @param assetClass Its class.
 * @param input The schedule inputs.
 */
const scheduleRow = (asset: FixedAsset, assetClass: AssetClass, input: ScheduleInput): ScheduleRow => {
  const { range } = input;
  const position = assetPosition(asset, assetClass, input.totals);
  const closing = closingOf(position);
  const disposal = asset.disposal && asset.disposal.date <= range.to ? asset.disposal : null;
  const disposedInRange = disposal !== null && disposal.date >= range.from;
  const held = disposal === null && asset.acquiredOn <= range.to;
  const scheduled = held
    ? scheduledDepreciation({ ...asset, costCents: closing.costCents }, range.to, input.fiscalYearEnd)
    : closing.accumulatedCents;
  return {
    assetId: asset.id,
    description: asset.description,
    acquiredOn: asset.acquiredOn,
    method: asset.method,
    lifeMonths: asset.lifeMonths,
    rateBp: asset.rateBp,
    disposedOn: disposal?.date ?? null,
    ...position,
    costClosingCents: closing.costCents,
    accumulatedClosingCents: closing.accumulatedCents,
    netBookValueCents: closing.costCents - closing.accumulatedCents,
    proceedsCents: disposedInRange ? disposal.proceedsCents : null,
    gainLossCents: disposedInRange
      ? disposal.proceedsCents - (position.costDisposalsCents - position.accumulatedDisposalsCents)
      : null,
    unpostedCents: scheduled - closing.accumulatedCents,
  };
};

/**
 * Fixed asset continuity schedule (FR-41): per asset, cost and accumulated
 * depreciation at the start of the range, movements within it and the
 * closing net book value, with proceeds and gain or loss on disposals and
 * any depreciation due but not yet posted. Each class's totals sit next to
 * its accounts' general ledger balances.
 * @param input Classes, assets, tagged line totals and ledger balances.
 */
export const buildFixedAssetSchedule = (input: ScheduleInput): FixedAssetSchedule => {
  const { range } = input;
  const groups: ScheduleGroup[] = [];
  for (const assetClass of input.classes) {
    const rows = input.assets
      .filter((asset) => asset.classId === assetClass.id)
      .map((asset) => scheduleRow(asset, assetClass, input))
      .filter((row) => {
        const asset = input.assets.find((candidate) => candidate.id === row.assetId);
        const inPlay = asset.acquiredOn <= range.to && !(asset.disposal && asset.disposal.date < range.from);
        return inPlay || !isZero(row);
      });
    const ledgerCostCents = input.ledgerClosing.get(assetClass.costAccountId) ?? 0;
    const ledgerAccumulatedCents = 0 - (input.ledgerClosing.get(assetClass.accumulatedAccountId) ?? 0);
    if (rows.length === 0 && ledgerCostCents === 0 && ledgerAccumulatedCents === 0) continue;
    groups.push({
      classId: assetClass.id,
      name: assetClass.name,
      costAccount: input.accountLabels.get(assetClass.costAccountId) ?? "",
      accumulatedAccount: input.accountLabels.get(assetClass.accumulatedAccountId) ?? "",
      rows,
      totals: addUp(rows),
      ledgerCostCents,
      ledgerAccumulatedCents,
    });
  }
  return { range, groups, totals: addUp(groups.map((group) => group.totals)) };
};
