import type { Database } from "better-sqlite3";

import type {
  AssetClass,
  AssetClassInput,
  AssetInput,
  DepreciationMethod,
  FixedAsset,
  UnregisteredAddition,
} from "../../common/fixedAssets/fixedAssetSchemas";
import type { JournalSource } from "../../common/journal/journalSchemas";

/**
 * The posted lines tagged to one asset on one account, split by whether
 * they are in the asset's disposal entry. `beforeCents` is the net
 * (debits less credits) dated before the range; debits and credits are
 * within it.
 */
export interface AssetLineTotal {
  readonly assetId: number;
  readonly accountId: number;
  readonly inDisposal: boolean;
  readonly beforeCents: number;
  readonly debitCents: number;
  readonly creditCents: number;
}

/**
 * Stores one client's asset classes and assets (FR-38) and reads the
 * journal lines tagged to them. Inputs are validated and business rules
 * enforced by the service; this only stores and retrieves.
 */
export interface FixedAssetRepository {
  listClasses(): AssetClass[];
  findClass(classId: number): AssetClass | undefined;
  insertClass(input: AssetClassInput): number;
  updateClass(classId: number, input: AssetClassInput): void;
  deleteClass(classId: number): void;
  listAssets(): FixedAsset[];
  findAsset(assetId: number): FixedAsset | undefined;
  insertAsset(input: AssetInput): number;
  updateAsset(assetId: number, input: AssetInput): void;
  /** Deletes an asset; its journal lines stay, untagged. */
  deleteAsset(assetId: number): void;
  /** Records (or clears, with nulls) an asset's disposal entry and proceeds. */
  setDisposal(assetId: number, entryId: number | null, proceedsCents: number | null): void;
  /** Debit lines on a class's cost account that aren't tagged to an asset. */
  unregisteredAdditions(): UnregisteredAddition[];
  /** Lines tagged to assets, dated up to `to`, totalled per asset and account. */
  lineTotals(from: string, to: string): AssetLineTotal[];
  /** How many journal lines are tagged to an asset. */
  taggedLineCount(assetId: number): number;
}

interface ClassRow {
  id: number;
  name: string;
  cost_account_id: number;
  accumulated_account_id: number;
  expense_account_id: number;
  method: DepreciationMethod;
  life_months: number | null;
  rate_bp: number | null;
  asset_count: number;
}

interface AssetRow {
  id: number;
  class_id: number;
  description: string;
  acquired_on: string;
  method: DepreciationMethod;
  life_months: number | null;
  rate_bp: number | null;
  salvage_cents: number;
  disposal_entry_id: number | null;
  disposal_date: string | null;
  proceeds_cents: number | null;
}

const SELECT_CLASSES = `
  SELECT c.*, (SELECT count(*) FROM fixed_assets a WHERE a.class_id = c.id) AS asset_count
  FROM fixed_asset_classes c`;

const SELECT_ASSETS = `
  SELECT a.*, e.entry_date AS disposal_date
  FROM fixed_assets a LEFT JOIN journal_entries e ON e.id = a.disposal_entry_id`;

const toClass = (row: ClassRow): AssetClass => ({
  id: row.id,
  name: row.name,
  costAccountId: row.cost_account_id,
  accumulatedAccountId: row.accumulated_account_id,
  expenseAccountId: row.expense_account_id,
  method: row.method,
  lifeMonths: row.life_months,
  rateBp: row.rate_bp,
  assetCount: row.asset_count,
});

const toAsset = (row: AssetRow): FixedAsset => ({
  id: row.id,
  classId: row.class_id,
  description: row.description,
  acquiredOn: row.acquired_on,
  method: row.method,
  lifeMonths: row.life_months,
  rateBp: row.rate_bp,
  salvageCents: row.salvage_cents,
  disposal:
    row.disposal_entry_id === null || row.disposal_date === null
      ? null
      : { entryId: row.disposal_entry_id, date: row.disposal_date, proceedsCents: row.proceeds_cents ?? 0 },
});

/**
 * Fixed asset repository over a client's SQLite database.
 */
export class SqliteFixedAssetRepository implements FixedAssetRepository {
  /**
   * @param db The client's open database.
   */
  public constructor(private readonly db: Database) {}

  /** @inheritdoc */
  public listClasses(): AssetClass[] {
    return (this.db.prepare(`${SELECT_CLASSES} ORDER BY c.name`).all() as ClassRow[]).map(toClass);
  }

  /** @inheritdoc */
  public findClass(classId: number): AssetClass | undefined {
    const row = this.db.prepare(`${SELECT_CLASSES} WHERE c.id = ?`).get(classId) as ClassRow | undefined;
    return row ? toClass(row) : undefined;
  }

  /** @inheritdoc */
  public insertClass(input: AssetClassInput): number {
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO fixed_asset_classes (name, cost_account_id, accumulated_account_id, expense_account_id, method, life_months, rate_bp)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.name, input.costAccountId, input.accumulatedAccountId, input.expenseAccountId, input.method, input.lifeMonths ?? null, input.rateBp ?? null);
    return Number(lastInsertRowid);
  }

  /** @inheritdoc */
  public updateClass(classId: number, input: AssetClassInput): void {
    this.db
      .prepare(
        `UPDATE fixed_asset_classes SET name = ?, cost_account_id = ?, accumulated_account_id = ?, expense_account_id = ?,
           method = ?, life_months = ?, rate_bp = ? WHERE id = ?`,
      )
      .run(input.name, input.costAccountId, input.accumulatedAccountId, input.expenseAccountId, input.method, input.lifeMonths ?? null, input.rateBp ?? null, classId);
  }

  /** @inheritdoc */
  public deleteClass(classId: number): void {
    this.db.prepare("DELETE FROM fixed_asset_classes WHERE id = ?").run(classId);
  }

  /** @inheritdoc */
  public listAssets(): FixedAsset[] {
    return (this.db.prepare(`${SELECT_ASSETS} ORDER BY a.acquired_on, a.id`).all() as AssetRow[]).map(toAsset);
  }

  /** @inheritdoc */
  public findAsset(assetId: number): FixedAsset | undefined {
    const row = this.db.prepare(`${SELECT_ASSETS} WHERE a.id = ?`).get(assetId) as AssetRow | undefined;
    return row ? toAsset(row) : undefined;
  }

  /** @inheritdoc */
  public insertAsset(input: AssetInput): number {
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO fixed_assets (class_id, description, acquired_on, method, life_months, rate_bp, salvage_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(input.classId, input.description, input.acquiredOn, input.method, input.lifeMonths ?? null, input.rateBp ?? null, input.salvageCents);
    return Number(lastInsertRowid);
  }

  /** @inheritdoc */
  public updateAsset(assetId: number, input: AssetInput): void {
    this.db
      .prepare(
        `UPDATE fixed_assets SET class_id = ?, description = ?, acquired_on = ?, method = ?, life_months = ?, rate_bp = ?,
           salvage_cents = ? WHERE id = ?`,
      )
      .run(input.classId, input.description, input.acquiredOn, input.method, input.lifeMonths ?? null, input.rateBp ?? null, input.salvageCents, assetId);
  }

  /** @inheritdoc */
  public deleteAsset(assetId: number): void {
    this.db.prepare("DELETE FROM fixed_assets WHERE id = ?").run(assetId);
  }

  /** @inheritdoc */
  public setDisposal(assetId: number, entryId: number | null, proceedsCents: number | null): void {
    this.db.prepare("UPDATE fixed_assets SET disposal_entry_id = ?, proceeds_cents = ? WHERE id = ?").run(entryId, proceedsCents, assetId);
  }

  /** @inheritdoc */
  public unregisteredAdditions(): UnregisteredAddition[] {
    return this.db
      .prepare(
        `SELECT e.id AS entryId, l.line_number AS lineNumber, e.entry_date AS date, e.description, l.memo,
                e.source, c.id AS classId, l.debit_cents AS amountCents
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.journal_entry_id
         JOIN fixed_asset_classes c ON c.cost_account_id = l.account_id
         WHERE l.fixed_asset_id IS NULL AND l.debit_cents > 0
         ORDER BY e.entry_date, e.id, l.line_number`,
      )
      .all() as (UnregisteredAddition & { source: JournalSource })[];
  }

  /** @inheritdoc */
  public lineTotals(from: string, to: string): AssetLineTotal[] {
    const rows = this.db
      .prepare(
        `SELECT l.fixed_asset_id AS assetId, l.account_id AS accountId,
                (a.disposal_entry_id IS e.id) AS inDisposal,
                coalesce(sum(CASE WHEN e.entry_date < @from THEN l.debit_cents - l.credit_cents END), 0) AS beforeCents,
                coalesce(sum(CASE WHEN e.entry_date >= @from THEN l.debit_cents END), 0) AS debitCents,
                coalesce(sum(CASE WHEN e.entry_date >= @from THEN l.credit_cents END), 0) AS creditCents
         FROM journal_lines l
         JOIN journal_entries e ON e.id = l.journal_entry_id
         JOIN fixed_assets a ON a.id = l.fixed_asset_id
         WHERE e.entry_date <= @to
         GROUP BY l.fixed_asset_id, l.account_id, inDisposal`,
      )
      .all({ from, to }) as (Omit<AssetLineTotal, "inDisposal"> & { inDisposal: number })[];
    return rows.map((row) => ({ ...row, inDisposal: row.inDisposal === 1 }));
  }

  /** @inheritdoc */
  public taggedLineCount(assetId: number): number {
    return (this.db.prepare("SELECT count(*) AS n FROM journal_lines WHERE fixed_asset_id = ?").get(assetId) as { n: number }).n;
  }
}
