import { z } from "zod";

import { accountIdSchema } from "../accounts/accountSchemas";
import { clientIdSchema, type ClientId } from "../clients/clientSchemas";
import { isoDateSchema } from "../dates";
import type { DateRange } from "../fiscalYears";
import type { JournalSource } from "../journal/journalSchemas";

/**
 * Fixed asset register (FR-38 to FR-41). Assets belong to a class, which
 * names the cost, accumulated depreciation and depreciation expense
 * accounts. No amount is stored on an asset: journal lines are tagged with
 * their asset and the register is computed from them, so it always agrees
 * with the general ledger.
 */
export const DEPRECIATION_METHODS = ["straight_line", "declining_balance"] as const;
export type DepreciationMethod = (typeof DEPRECIATION_METHODS)[number];
export const depreciationMethodSchema = z.enum(DEPRECIATION_METHODS);

export const DEPRECIATION_METHOD_LABELS: Record<DepreciationMethod, string> = {
  straight_line: "Straight-line",
  declining_balance: "Declining balance",
};

/**
 * How an asset depreciates: straight-line over a life in months, or
 * declining balance at an annual rate in basis points (3000 = 30%).
 */
export interface DepreciationSettings {
  readonly method: DepreciationMethod;
  /** Straight-line only: useful life in months. */
  readonly lifeMonths: number | null;
  /** Declining balance only: annual rate in basis points. */
  readonly rateBp: number | null;
}

const lifeMonthsSchema = z.number().int().min(1, "Enter a useful life.").max(1200, "Useful life can be at most 100 years.");
const rateBpSchema = z.number().int().min(1, "Enter a rate above 0%.").max(10_000, "The rate can be at most 100%.");
const centsSchema = z.number().int().min(0).refine(Number.isSafeInteger, "Amount is too large.");

const depreciationFields = {
  method: depreciationMethodSchema,
  lifeMonths: lifeMonthsSchema.nullable(),
  rateBp: rateBpSchema.nullable(),
};

/** Straight-line needs a life and no rate; declining balance needs a rate and no life. */
const settingsMatch = (value: { method: DepreciationMethod; lifeMonths?: number | null; rateBp?: number | null }) =>
  value.method === "straight_line" ? value.lifeMonths != null && value.rateBp == null : value.rateBp != null && value.lifeMonths == null;
const SETTINGS_MESSAGE = { message: "Straight-line needs a useful life; declining balance needs a rate." };

/** An asset class as entered (FR-38). */
export const assetClassInputSchema = z
  .object({
    name: z.string().trim().min(1, "Enter a name.").max(100),
    costAccountId: accountIdSchema,
    accumulatedAccountId: accountIdSchema,
    expenseAccountId: accountIdSchema,
    ...depreciationFields,
  })
  .refine(settingsMatch, SETTINGS_MESSAGE);
export type AssetClassInput = z.infer<typeof assetClassInputSchema>;

/** An asset's own details as entered (FR-38). */
export const assetInputSchema = z
  .object({
    classId: z.number().int().positive(),
    description: z.string().trim().min(1, "Enter a description.").max(200),
    acquiredOn: isoDateSchema,
    salvageCents: centsSchema,
    ...depreciationFields,
  })
  .refine(settingsMatch, SETTINGS_MESSAGE);
export type AssetInput = z.infer<typeof assetInputSchema>;

/** An asset class with its accounts and default depreciation. */
export interface AssetClass extends DepreciationSettings {
  readonly id: number;
  readonly name: string;
  readonly costAccountId: number;
  readonly accumulatedAccountId: number;
  readonly expenseAccountId: number;
  readonly assetCount: number;
}

/** A sale or write-off recorded for an asset (FR-40). */
export interface AssetDisposal {
  readonly entryId: number;
  readonly date: string;
  readonly proceedsCents: number;
}

/** An asset in the register. Its amounts come from the journal. */
export interface FixedAsset extends DepreciationSettings {
  readonly id: number;
  readonly classId: number;
  readonly description: string;
  readonly acquiredOn: string;
  readonly salvageCents: number;
  /** Null while the asset is still held. */
  readonly disposal: AssetDisposal | null;
}

/**
 * A posted debit to a class's cost account that isn't linked to an asset
 * yet (FR-38), e.g. a bank row coded to Equipment.
 */
export interface UnregisteredAddition {
  readonly entryId: number;
  readonly lineNumber: number;
  readonly date: string;
  readonly description: string;
  readonly memo: string | null;
  readonly source: JournalSource;
  readonly classId: number;
  readonly amountCents: number;
}

/** Everything the register screen needs to set up and maintain assets. */
export interface FixedAssetOverview {
  readonly classes: readonly AssetClass[];
  readonly assets: readonly FixedAsset[];
  readonly unregistered: readonly UnregisteredAddition[];
}

/** One asset's row on the continuity schedule (FR-41). Accumulated depreciation is credit-positive. */
export interface ScheduleRow {
  readonly assetId: number;
  readonly description: string;
  readonly acquiredOn: string;
  readonly method: DepreciationMethod;
  readonly lifeMonths: number | null;
  readonly rateBp: number | null;
  /** Disposal date when the asset was sold or written off by the end of the range. */
  readonly disposedOn: string | null;
  readonly costOpeningCents: number;
  readonly costAdditionsCents: number;
  readonly costDisposalsCents: number;
  readonly costClosingCents: number;
  readonly accumulatedOpeningCents: number;
  readonly depreciationCents: number;
  readonly accumulatedDisposalsCents: number;
  readonly accumulatedClosingCents: number;
  readonly netBookValueCents: number;
  /** For disposals within the range. */
  readonly proceedsCents: number | null;
  /** Gain (positive) or loss (negative) for disposals within the range. */
  readonly gainLossCents: number | null;
  /** Depreciation the schedule calls for by the end of the range that isn't posted yet. */
  readonly unpostedCents: number;
}

/** The numeric columns of the schedule, totalled. */
export type ScheduleTotals = Omit<
  ScheduleRow,
  "assetId" | "description" | "acquiredOn" | "method" | "lifeMonths" | "rateBp" | "disposedOn" | "proceedsCents" | "gainLossCents"
> & { readonly proceedsCents: number; readonly gainLossCents: number };

/** One asset class on the schedule, with its totals checked against the general ledger. */
export interface ScheduleGroup {
  readonly classId: number;
  readonly name: string;
  readonly costAccount: string;
  readonly accumulatedAccount: string;
  readonly rows: readonly ScheduleRow[];
  readonly totals: ScheduleTotals;
  /** Closing balance of the cost account in the general ledger. */
  readonly ledgerCostCents: number;
  /** Closing balance of the accumulated depreciation account, credit-positive. */
  readonly ledgerAccumulatedCents: number;
}

/** Fixed asset continuity schedule for a date range (FR-41). */
export interface FixedAssetSchedule {
  readonly range: DateRange;
  readonly groups: readonly ScheduleGroup[];
  readonly totals: ScheduleTotals;
}

/** Outcome of posting depreciation (FR-39). */
export interface DepreciationResult {
  /** The entry posted, or null when nothing was due. */
  readonly entryId: number | null;
  readonly totalCents: number;
  readonly assetCount: number;
}

/** How an asset added by hand was paid for, when its purchase isn't in the journal yet. */
export const manualPurchaseSchema = z.object({
  costCents: centsSchema.refine((cents) => cents > 0, "Enter the cost."),
  /** Accumulated depreciation already charged, e.g. for an asset taken over with the client. */
  accumulatedCents: centsSchema,
  /** The account credited for the cost less accumulated depreciation (loan, credit card, owner, opening equity...). */
  offsetAccountId: accountIdSchema,
});
export type ManualPurchase = z.infer<typeof manualPurchaseSchema>;

/** A sale or write-off as entered (FR-40). */
export const disposalInputSchema = z.object({
  date: isoDateSchema,
  /** Zero for a write-off. */
  proceedsCents: centsSchema,
  /** Where the proceeds were coded on the bank write-up, normally the proceeds clearing account. */
  proceedsAccountId: accountIdSchema,
  gainLossAccountId: accountIdSchema,
});
export type DisposalInput = z.infer<typeof disposalInputSchema>;

const clientRequest = { clientId: clientIdSchema };
const idSchema = z.number().int().positive();

export const overviewRequestSchema = z.object(clientRequest);
export const createClassRequestSchema = z.object({ ...clientRequest, input: assetClassInputSchema });
export const updateClassRequestSchema = z.object({ ...clientRequest, classId: idSchema, input: assetClassInputSchema });
export const deleteClassRequestSchema = z.object({ ...clientRequest, classId: idSchema });
export const addFromLineRequestSchema = z.object({
  ...clientRequest,
  entryId: idSchema,
  lineNumber: idSchema,
  /** A new asset, or null to add the line to an existing one. */
  asset: assetInputSchema.nullable(),
  existingAssetId: idSchema.nullable(),
});
export const addManualRequestSchema = z.object({ ...clientRequest, asset: assetInputSchema, purchase: manualPurchaseSchema.nullable() });
export const updateAssetRequestSchema = z.object({ ...clientRequest, assetId: idSchema, asset: assetInputSchema });
export const deleteAssetRequestSchema = z.object({ ...clientRequest, assetId: idSchema });
export const postDepreciationRequestSchema = z.object({ ...clientRequest, through: isoDateSchema });
export const disposeRequestSchema = z.object({ ...clientRequest, assetId: idSchema, disposal: disposalInputSchema });
export const undoDisposalRequestSchema = z.object({ ...clientRequest, assetId: idSchema });
export const scheduleRequestSchema = z.object({
  ...clientRequest,
  range: z
    .object({ from: isoDateSchema, to: isoDateSchema })
    .refine((range) => range.from <= range.to, { message: "The start date must be on or before the end date." }),
});

/**
 * The fixed asset API the preload script exposes to the renderer as
 * `window.fixedAssets`.
 */
export interface FixedAssetsApi {
  overview(clientId: ClientId): Promise<FixedAssetOverview>;
  createClass(clientId: ClientId, input: AssetClassInput): Promise<AssetClass>;
  updateClass(clientId: ClientId, classId: number, input: AssetClassInput): Promise<AssetClass>;
  deleteClass(clientId: ClientId, classId: number): Promise<void>;
  /** Links an unregistered addition to a new asset, or to an existing one. */
  addFromLine(clientId: ClientId, entryId: number, lineNumber: number, asset: AssetInput | null, existingAssetId: number | null): Promise<FixedAsset>;
  /** Adds an asset by hand, optionally posting its purchase. */
  addManual(clientId: ClientId, asset: AssetInput, purchase: ManualPurchase | null): Promise<FixedAsset>;
  updateAsset(clientId: ClientId, assetId: number, asset: AssetInput): Promise<FixedAsset>;
  deleteAsset(clientId: ClientId, assetId: number): Promise<void>;
  /** Posts the depreciation due through a date for every asset held. */
  postDepreciation(clientId: ClientId, through: string): Promise<DepreciationResult>;
  dispose(clientId: ClientId, assetId: number, disposal: DisposalInput): Promise<FixedAsset>;
  undoDisposal(clientId: ClientId, assetId: number): Promise<FixedAsset>;
  schedule(clientId: ClientId, range: DateRange): Promise<FixedAssetSchedule>;
}
