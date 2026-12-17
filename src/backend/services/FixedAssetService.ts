import { clientIdSchema } from "../../common/clients/clientSchemas";
import { formatLongDate } from "../../common/dates";
import {
  assetClassInputSchema,
  assetInputSchema,
  disposalInputSchema,
  manualPurchaseSchema,
  type AssetClass,
  type AssetClassInput,
  type AssetInput,
  type DepreciationResult,
  type DisposalInput,
  type FixedAsset,
  type FixedAssetOverview,
  type FixedAssetSchedule,
  type ManualPurchase,
} from "../../common/fixedAssets/fixedAssetSchemas";
import { addDays, type DateRange } from "../../common/fiscalYears";
import type { JournalLineInput } from "../../common/journal/journalSchemas";
import type { TransactionRunner } from "../db/TransactionRunner";
import { UserFacingError } from "../errors";
import { scheduledDepreciation } from "../fixedAssets/depreciation";
import { assetPosition, buildFixedAssetSchedule, closingOf } from "../fixedAssets/schedule";
import type { ClientRepository } from "../repositories/ClientRepository";
import type { AssetLineTotal, FixedAssetRepository } from "../repositories/FixedAssetRepository";
import type { ChartOfAccountsService } from "./ChartOfAccountsService";
import type { JournalService } from "./JournalService";
import type { ReportRepositoryProvider } from "./ReportService";

/** Gives the fixed asset repository for one client. */
export type FixedAssetRepositoryProvider = (clientId: string) => FixedAssetRepository;

const FAR_FUTURE = "9999-12-31";

/** One asset's depreciation still to post through a date. */
interface DepreciationDue {
  readonly asset: FixedAsset;
  readonly assetClass: AssetClass;
  readonly cents: number;
}

/**
 * The fixed asset register (FR-38 to FR-41). Assets are added from posted
 * debits to a class's cost account (e.g. a bank row coded to Equipment) or
 * by hand; the register posts depreciation and disposals through the
 * journal, tagging each line with its asset, and builds the continuity
 * schedule from those lines.
 */
export class FixedAssetService {
  /**
   * @param assetsFor Returns the fixed asset repository for a client.
   * @param journal Posts and tags journal entries.
   * @param chartOfAccounts Checks the accounts classes and entries use.
   * @param reportsFor Ledger balances for the schedule's reconciliation.
   * @param clients The client's fiscal year-end.
   * @param inTransaction Runs multi-step changes all or nothing.
   */
  public constructor(
    private readonly assetsFor: FixedAssetRepositoryProvider,
    private readonly journal: JournalService,
    private readonly chartOfAccounts: ChartOfAccountsService,
    private readonly reportsFor: ReportRepositoryProvider,
    private readonly clients: ClientRepository,
    private readonly inTransaction: TransactionRunner,
  ) {}

  /**
   * Classes, assets and the additions not yet in the register.
   * @param clientId The client.
   */
  public overview(clientId: string): FixedAssetOverview {
    const repo = this.repo(clientId);
    return { classes: repo.listClasses(), assets: repo.listAssets(), unregistered: repo.unregisteredAdditions() };
  }

  /**
   * Adds an asset class.
   * @param clientId The client.
   * @param input Name, accounts and default depreciation.
   */
  public createClass(clientId: string, input: AssetClassInput): AssetClass {
    const valid = this.validClass(clientId, assetClassInputSchema.parse(input), null);
    const repo = this.repo(clientId);
    return repo.findClass(repo.insertClass(valid));
  }

  /**
   * Changes an asset class. Its accounts can only change while it has no assets.
   * @param clientId The client.
   * @param classId The class.
   * @param input The new details.
   */
  public updateClass(clientId: string, classId: number, input: AssetClassInput): AssetClass {
    const existing = this.requireClass(clientId, classId);
    const valid = this.validClass(clientId, assetClassInputSchema.parse(input), classId);
    const accountsChanged =
      valid.costAccountId !== existing.costAccountId ||
      valid.accumulatedAccountId !== existing.accumulatedAccountId ||
      valid.expenseAccountId !== existing.expenseAccountId;
    if (accountsChanged && existing.assetCount > 0) {
      throw new UserFacingError("This class has assets, so its accounts can't change.");
    }
    this.repo(clientId).updateClass(classId, valid);
    return this.requireClass(clientId, classId);
  }

  /**
   * Deletes an asset class that has no assets.
   * @param clientId The client.
   * @param classId The class.
   */
  public deleteClass(clientId: string, classId: number): void {
    if (this.requireClass(clientId, classId).assetCount > 0) {
      throw new UserFacingError("Move or delete this class's assets first.");
    }
    this.repo(clientId).deleteClass(classId);
  }

  /**
   * Puts a posted debit to a class's cost account into the register (FR-38),
   * as a new asset or as an addition to an existing one.
   * @param clientId The client.
   * @param entryId The journal entry.
   * @param lineNumber The debit line.
   * @param asset Details of a new asset, or null to use `existingAssetId`.
   * @param existingAssetId An asset in the same class, or null.
   */
  public addFromLine(
    clientId: string,
    entryId: number,
    lineNumber: number,
    asset: AssetInput | null,
    existingAssetId: number | null,
  ): FixedAsset {
    const line = this.journal.require(clientId, entryId).lines.find((candidate) => candidate.lineNumber === lineNumber);
    const assetClass = this.repo(clientId).listClasses().find((candidate) => candidate.costAccountId === line?.accountId);
    if (!line || !assetClass || line.debitCents === 0) {
      throw new UserFacingError("That line isn't a purchase on a fixed asset account.");
    }
    if (line.fixedAssetId !== null) {
      throw new UserFacingError("That purchase is already in the register.");
    }
    return this.inTransaction(clientId, () => {
      let assetId: number;
      if (asset) {
        const valid = this.validAsset(clientId, assetInputSchema.parse(asset));
        if (valid.classId !== assetClass.id) {
          throw new UserFacingError(`This purchase is on the ${assetClass.name} account, so the asset must be in that class.`);
        }
        assetId = this.repo(clientId).insertAsset(valid);
      } else {
        const existing = this.requireAsset(clientId, existingAssetId ?? 0);
        if (existing.classId !== assetClass.id) {
          throw new UserFacingError(`Pick an asset in the ${assetClass.name} class.`);
        }
        if (existing.disposal) throw new UserFacingError("That asset has been sold or written off.");
        assetId = existing.id;
      }
      this.journal.tagLine(clientId, entryId, lineNumber, assetId);
      return this.requireAsset(clientId, assetId);
    });
  }

  /**
   * Adds an asset by hand (FR-38). With a purchase, posts an entry dated
   * when it was acquired: debit cost, credit any accumulated depreciation
   * already charged, and credit the offset account for the rest.
   * @param clientId The client.
   * @param asset The asset's details.
   * @param purchase Its cost and how it was paid, or null when the cost is
   *   posted some other way.
   */
  public addManual(clientId: string, asset: AssetInput, purchase: ManualPurchase | null): FixedAsset {
    const valid = this.validAsset(clientId, assetInputSchema.parse(asset));
    const paid = purchase === null ? null : manualPurchaseSchema.parse(purchase);
    const assetClass = this.requireClass(clientId, valid.classId);
    if (paid && paid.accumulatedCents > paid.costCents) {
      throw new UserFacingError("Accumulated depreciation can't be more than the cost.");
    }
    if (paid && !this.chartOfAccounts.find(clientId, paid.offsetAccountId)) {
      throw new UserFacingError("Pick the account the purchase was paid from.");
    }
    return this.inTransaction(clientId, () => {
      const assetId = this.repo(clientId).insertAsset(valid);
      if (paid) {
        const fixedAssetId = assetId;
        const lines: JournalLineInput[] = [
          { accountId: assetClass.costAccountId, debitCents: paid.costCents, creditCents: 0, memo: valid.description, fixedAssetId },
        ];
        if (paid.accumulatedCents > 0) {
          lines.push({ accountId: assetClass.accumulatedAccountId, debitCents: 0, creditCents: paid.accumulatedCents, memo: valid.description, fixedAssetId });
        }
        if (paid.costCents > paid.accumulatedCents) {
          lines.push({ accountId: paid.offsetAccountId, debitCents: 0, creditCents: paid.costCents - paid.accumulatedCents, memo: valid.description });
        }
        this.journal.post(clientId, {
          date: valid.acquiredOn,
          description: `Fixed asset added: ${valid.description}`,
          source: "manual",
          lines,
        });
      }
      return this.requireAsset(clientId, assetId);
    });
  }

  /**
   * Changes an asset's details. Its class can only change while no journal
   * lines are linked to it.
   * @param clientId The client.
   * @param assetId The asset.
   * @param asset The new details.
   */
  public updateAsset(clientId: string, assetId: number, asset: AssetInput): FixedAsset {
    const existing = this.requireAsset(clientId, assetId);
    const valid = this.validAsset(clientId, assetInputSchema.parse(asset));
    if (valid.classId !== existing.classId && this.repo(clientId).taggedLineCount(assetId) > 0) {
      throw new UserFacingError("This asset has posted amounts, so its class can't change.");
    }
    this.repo(clientId).updateAsset(assetId, valid);
    return this.requireAsset(clientId, assetId);
  }

  /**
   * Removes an asset from the register. Its journal lines stay in the
   * ledger, no longer linked to an asset.
   * @param clientId The client.
   * @param assetId The asset.
   */
  public deleteAsset(clientId: string, assetId: number): void {
    if (this.requireAsset(clientId, assetId).disposal) {
      throw new UserFacingError("Undo this asset's sale first.");
    }
    this.repo(clientId).deleteAsset(assetId);
  }

  /**
   * Posts the depreciation due through a date for every asset still held
   * (FR-39), as one entry dated that day: for each asset, the schedule's
   * accumulated depreciation less what is already posted. Over-posted
   * amounts are taken back the same way.
   * @param clientId The client.
   * @param through The date to depreciate to.
   */
  public postDepreciation(clientId: string, through: string): DepreciationResult {
    const repo = this.repo(clientId);
    const classes = new Map(repo.listClasses().map((assetClass) => [assetClass.id, assetClass]));
    const held = repo.listAssets().filter((asset) => asset.disposal === null && asset.acquiredOn <= through);
    const due = this.depreciationDue(clientId, held.map((asset) => ({ asset, assetClass: classes.get(asset.classId) })), through);
    if (due.length === 0) return { entryId: null, totalCents: 0, assetCount: 0 };
    const entryId = this.journal.post(clientId, {
      date: through,
      description: `Depreciation to ${formatLongDate(through)} (fixed asset register)`,
      source: "manual",
      lines: depreciationLines(due),
    });
    return { entryId, totalCents: due.reduce((sum, item) => sum + item.cents, 0), assetCount: due.length };
  }

  /**
   * Records a sale or write-off (FR-40). Posts any depreciation due up to the
   * sale date, then the disposal entry: the cost and accumulated
   * depreciation come off, the proceeds are moved out of the account they
   * were coded to, and the difference is the gain or loss.
   * @param clientId The client.
   * @param assetId The asset.
   * @param input Date, proceeds and the proceeds and gain/loss accounts.
   */
  public dispose(clientId: string, assetId: number, input: DisposalInput): FixedAsset {
    const disposal = disposalInputSchema.parse(input);
    const asset = this.requireAsset(clientId, assetId);
    const assetClass = this.requireClass(clientId, asset.classId);
    if (asset.disposal) throw new UserFacingError("This asset has already been sold or written off.");
    if (disposal.date < asset.acquiredOn) throw new UserFacingError("The sale date can't be before the asset was acquired.");
    for (const accountId of [disposal.proceedsAccountId, disposal.gainLossAccountId]) {
      if (!this.chartOfAccounts.find(clientId, accountId)) throw new UserFacingError("Pick the proceeds and gain/loss accounts.");
    }
    if ([disposal.proceedsAccountId, disposal.gainLossAccountId].some((id) => id === assetClass.costAccountId || id === assetClass.accumulatedAccountId)) {
      throw new UserFacingError("The proceeds and gain/loss accounts must differ from the asset's cost and accumulated depreciation accounts.");
    }
    return this.inTransaction(clientId, () => {
      const due = this.depreciationDue(clientId, [{ asset, assetClass }], disposal.date);
      if (due.length > 0) {
        this.journal.post(clientId, {
          date: disposal.date,
          description: `Depreciation to ${formatLongDate(disposal.date)} on disposal of ${asset.description}`,
          source: "manual",
          lines: depreciationLines(due),
        });
      }
      const { costCents, accumulatedCents } = closingOf(assetPosition(asset, assetClass, this.repo(clientId).lineTotals(disposal.date, disposal.date)));
      if (costCents <= 0) throw new UserFacingError("This asset has no cost posted, so there is nothing to dispose of.");
      const gainCents = disposal.proceedsCents - (costCents - accumulatedCents);
      const memo = asset.description;
      const fixedAssetId = asset.id;
      const lines: JournalLineInput[] = [
        { accountId: assetClass.costAccountId, debitCents: 0, creditCents: costCents, memo, fixedAssetId },
      ];
      if (accumulatedCents !== 0) lines.push(side(assetClass.accumulatedAccountId, accumulatedCents, memo, fixedAssetId));
      if (disposal.proceedsCents > 0) lines.push(side(disposal.proceedsAccountId, disposal.proceedsCents, memo, fixedAssetId));
      if (gainCents !== 0) lines.push(side(disposal.gainLossAccountId, -gainCents, memo, fixedAssetId));
      const entryId = this.journal.post(clientId, {
        date: disposal.date,
        description: `${disposal.proceedsCents > 0 ? "Sale" : "Write-off"} of ${asset.description} (fixed asset register)`,
        source: "manual",
        lines,
      });
      this.repo(clientId).setDisposal(asset.id, entryId, disposal.proceedsCents);
      return this.requireAsset(clientId, asset.id);
    });
  }

  /**
   * Undoes a sale or write-off by deleting its disposal entry (its period
   * must be open). Depreciation posted up to the sale date stays.
   * @param clientId The client.
   * @param assetId The asset.
   */
  public undoDisposal(clientId: string, assetId: number): FixedAsset {
    const asset = this.requireAsset(clientId, assetId);
    if (!asset.disposal) throw new UserFacingError("This asset hasn't been sold or written off.");
    this.inTransaction(clientId, () => {
      this.journal.delete(clientId, asset.disposal.entryId);
      this.repo(clientId).setDisposal(asset.id, null, null);
    });
    return this.requireAsset(clientId, assetId);
  }

  /**
   * Fixed asset continuity schedule for a date range (FR-41).
   * @param clientId The client.
   * @param range The dates.
   */
  public schedule(clientId: string, range: DateRange): FixedAssetSchedule {
    if (range.from > range.to) throw new UserFacingError("The start date must be on or before the end date.");
    const repo = this.repo(clientId);
    const balances = this.reportsFor(clientIdSchema.parse(clientId)).balances({ ...range, includeClosingEntries: true });
    return buildFixedAssetSchedule({
      range,
      classes: repo.listClasses(),
      assets: repo.listAssets(),
      totals: repo.lineTotals(range.from, range.to),
      accountLabels: new Map(balances.map((row) => [row.accountId, `${row.code} ${row.name}`])),
      ledgerClosing: new Map(balances.map((row) => [row.accountId, row.closingCents])),
      fiscalYearEnd: this.fiscalYearEnd(clientId),
    });
  }

  /**
   * The depreciation each asset still needs through a date. Refuses when
   * depreciation or cost is already posted after that date, since the
   * schedule could no longer be trued up there.
   */
  private depreciationDue(
    clientId: string,
    assets: readonly { asset: FixedAsset; assetClass: AssetClass }[],
    through: string,
  ): DepreciationDue[] {
    const totals: AssetLineTotal[] = this.repo(clientId).lineTotals(addDays(through, 1), FAR_FUTURE);
    const fiscalYearEnd = this.fiscalYearEnd(clientId);
    const due: DepreciationDue[] = [];
    for (const { asset, assetClass } of assets) {
      const later = assetPosition(asset, assetClass, totals);
      if (later.costAdditionsCents !== 0 || later.depreciationCents !== 0) {
        throw new UserFacingError(
          `${asset.description} already has amounts posted after ${formatLongDate(through)}. Pick that date or later.`,
        );
      }
      const costCents = later.costOpeningCents;
      if (costCents <= 0) continue;
      const scheduled = scheduledDepreciation({ ...asset, costCents }, through, fiscalYearEnd);
      const cents = scheduled - later.accumulatedOpeningCents;
      if (cents !== 0) due.push({ asset, assetClass, cents });
    }
    return due;
  }

  private validClass(clientId: string, input: AssetClassInput, classId: number | null): AssetClassInput {
    const account = (id: number) => this.chartOfAccounts.find(clientId, id);
    const cost = account(input.costAccountId);
    const accumulated = account(input.accumulatedAccountId);
    const expense = account(input.expenseAccountId);
    if (!cost || !accumulated || !expense) throw new UserFacingError("Pick the class's three accounts.");
    if (cost.type !== "asset" || accumulated.type !== "asset") {
      throw new UserFacingError("The cost and accumulated depreciation accounts must be asset accounts.");
    }
    if (expense.type !== "expense") throw new UserFacingError("The depreciation account must be an expense account.");
    if (cost.id === accumulated.id) throw new UserFacingError("The cost and accumulated depreciation accounts must differ.");
    const others = this.repo(clientId).listClasses().filter((other) => other.id !== classId);
    const clash = others.find((other) => other.costAccountId === cost.id);
    if (clash) throw new UserFacingError(`${cost.code} ${cost.name} is already the cost account of ${clash.name}.`);
    if (others.some((other) => other.name.toLowerCase() === input.name.toLowerCase())) {
      throw new UserFacingError(`There is already a class called ${input.name}.`);
    }
    return input;
  }

  private validAsset(clientId: string, input: AssetInput): AssetInput {
    this.requireClass(clientId, input.classId);
    return input;
  }

  private requireClass(clientId: string, classId: number): AssetClass {
    const found = this.repo(clientId).findClass(classId);
    if (!found) throw new UserFacingError("That asset class no longer exists.");
    return found;
  }

  private requireAsset(clientId: string, assetId: number): FixedAsset {
    const found = this.repo(clientId).findAsset(assetId);
    if (!found) throw new UserFacingError("That asset is no longer in the register.");
    return found;
  }

  private fiscalYearEnd(clientId: string): string {
    const client = this.clients.find(clientIdSchema.parse(clientId));
    if (!client) throw new UserFacingError("That client no longer exists.");
    return client.fiscalYearEnd;
  }

  private repo(clientId: string): FixedAssetRepository {
    return this.assetsFor(clientIdSchema.parse(clientId));
  }
}

/** A debit-positive amount as a one-sided line. */
const side = (accountId: number, debitPositive: number, memo: string, fixedAssetId: number): JournalLineInput => ({
  accountId,
  debitCents: Math.max(debitPositive, 0),
  creditCents: Math.max(-debitPositive, 0),
  memo,
  fixedAssetId,
});

/** Debit depreciation expense and credit accumulated depreciation, per asset (reversed for take-backs). */
const depreciationLines = (due: readonly DepreciationDue[]): JournalLineInput[] =>
  due.flatMap(({ asset, assetClass, cents }) => [
    side(assetClass.expenseAccountId, cents, asset.description, asset.id),
    side(assetClass.accumulatedAccountId, -cents, asset.description, asset.id),
  ]);
