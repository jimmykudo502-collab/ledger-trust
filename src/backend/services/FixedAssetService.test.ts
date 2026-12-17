import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { AccountType } from "../../common/accounts/accountSchemas";
import type { AssetInput } from "../../common/fixedAssets/fixedAssetSchemas";
import { addDays } from "../../common/fiscalYears";
import { SqliteFixedAssetRepository } from "../repositories/FixedAssetRepository";
import { SqliteJournalRepository } from "../repositories/JournalRepository";
import { SqliteReportRepository } from "../repositories/ReportRepository";
import { SqliteAccountRepository } from "../repositories/SqliteAccountRepository";
import { TempClientWorkspace } from "../testing/TempClientWorkspace";
import { ChartOfAccountsService } from "./ChartOfAccountsService";
import { ClientService } from "./ClientService";
import { FixedAssetService } from "./FixedAssetService";
import { JournalService } from "./JournalService";
import { ManualEntryService } from "./ManualEntryService";

let workspace: TempClientWorkspace;
let chart: ChartOfAccountsService;
let journal: JournalService;
let assets: FixedAssetService;

beforeEach(() => {
  workspace = new TempClientWorkspace();
  chart = new ChartOfAccountsService((id) => new SqliteAccountRepository(workspace.pool.get(id)));
  journal = new JournalService((id) => new SqliteJournalRepository(workspace.pool.get(id)), chart);
  assets = new FixedAssetService(
    (id) => new SqliteFixedAssetRepository(workspace.pool.get(id)),
    journal,
    chart,
    (id) => new SqliteReportRepository(workspace.pool.get(id)),
    workspace.clients,
    workspace.inTransaction,
  );
});

afterEach(() => {
  workspace.dispose();
});

const ACCOUNTS: [string, string, AccountType][] = [
  ["1000", "Chequing", "asset"],
  ["1500", "Equipment", "asset"],
  ["1510", "Accumulated depreciation - equipment", "asset"],
  ["1600", "Vehicles", "asset"],
  ["1610", "Accumulated depreciation - vehicles", "asset"],
  ["1990", "Proceeds on disposal of assets", "asset"],
  ["2500", "Loan payable", "liability"],
  ["4900", "Gain or loss on disposal of assets", "revenue"],
  ["6000", "Depreciation", "expense"],
];

const setup = () => {
  const clientId = new ClientService(workspace.clients, [chart]).create({ name: "Made-up Rentals", fiscalYearEnd: "2026-12-31" }).id;
  const id = Object.fromEntries(ACCOUNTS.map(([code, name, type]) => [code, chart.create(clientId, { code, name, type }).id]));
  const equipment = assets.createClass(clientId, {
    name: "Equipment",
    costAccountId: id["1500"],
    accumulatedAccountId: id["1510"],
    expenseAccountId: id["6000"],
    method: "declining_balance",
    lifeMonths: null,
    rateBp: 2000,
  });
  const vehicles = assets.createClass(clientId, {
    name: "Vehicles",
    costAccountId: id["1600"],
    accumulatedAccountId: id["1610"],
    expenseAccountId: id["6000"],
    method: "straight_line",
    lifeMonths: 60,
    rateBp: null,
  });
  return { clientId, id, equipment, vehicles };
};

/** Posts a bank-style entry: debit one account, credit another. */
const post = (clientId: string, date: string, description: string, debitId: number, creditId: number, cents: number) =>
  journal.post(clientId, {
    date,
    description,
    source: "manual",
    lines: [
      { accountId: debitId, debitCents: cents, creditCents: 0 },
      { accountId: creditId, debitCents: 0, creditCents: cents },
    ],
  });

const balance = (clientId: string, accountId: number) => journal.accountBalance(clientId, accountId);

describe("FixedAssetService (FR-38 to FR-41)", () => {
  it("registers a coded purchase, depreciates it and records its sale with the gain or loss", () => {
    const { clientId, id, vehicles } = setup();
    const purchase = post(clientId, "2026-03-15", "Made-up Motors - truck", id["1600"], id["1000"], 12_000_00);

    const [addition] = assets.overview(clientId).unregistered;
    expect(addition).toEqual(expect.objectContaining({ entryId: purchase, lineNumber: 1, classId: vehicles.id, amountCents: 12_000_00 }));

    const truckInput: AssetInput = {
      classId: vehicles.id,
      description: "Delivery truck",
      acquiredOn: "2026-03-15",
      method: "straight_line",
      lifeMonths: 60,
      rateBp: null,
      salvageCents: 0,
    };
    const truck = assets.addFromLine(clientId, purchase, 1, truckInput, null);
    expect(assets.overview(clientId).unregistered).toEqual([]);
    expect(() => assets.addFromLine(clientId, purchase, 1, truckInput, null)).toThrow(/already in the register/);

    // March to December: ten months at 200.00.
    const first = assets.postDepreciation(clientId, "2026-12-31");
    expect(first).toEqual(expect.objectContaining({ totalCents: 2_000_00, assetCount: 1 }));
    expect(balance(clientId, id["6000"])).toBe(2_000_00);
    expect(assets.postDepreciation(clientId, "2026-12-31").entryId).toBeNull();
    expect(() => assets.postDepreciation(clientId, "2026-11-30")).toThrow(/already has amounts posted after November 30, 2026/);

    // The proceeds come through the bank write-up, coded to the clearing account.
    post(clientId, "2027-06-20", "Truck sold", id["1000"], id["1990"], 8_500_00);
    const sold = assets.dispose(clientId, truck.id, {
      date: "2027-06-20",
      proceedsCents: 8_500_00,
      proceedsAccountId: id["1990"],
      gainLossAccountId: id["4900"],
    });
    expect(sold.disposal).toEqual(expect.objectContaining({ date: "2027-06-20", proceedsCents: 8_500_00 }));
    // Five more months of depreciation (Jan to May): 3,000.00 in all, book value 9,000.00, loss 500.00.
    expect(balance(clientId, id["6000"])).toBe(3_000_00);
    expect(balance(clientId, id["1600"])).toBe(0);
    expect(balance(clientId, id["1610"])).toBe(0);
    expect(balance(clientId, id["1990"])).toBe(0);
    expect(balance(clientId, id["4900"])).toBe(500_00);

    const schedule = assets.schedule(clientId, { from: "2027-01-01", to: "2027-12-31" });
    const [row] = schedule.groups.find((group) => group.classId === vehicles.id).rows;
    expect(row).toEqual(
      expect.objectContaining({
        costOpeningCents: 12_000_00,
        costDisposalsCents: 12_000_00,
        costClosingCents: 0,
        accumulatedOpeningCents: 2_000_00,
        depreciationCents: 1_000_00,
        accumulatedDisposalsCents: 3_000_00,
        accumulatedClosingCents: 0,
        proceedsCents: 8_500_00,
        gainLossCents: -500_00,
        unpostedCents: 0,
        disposedOn: "2027-06-20",
      }),
    );

    // Undoing the sale puts the asset back; depreciation to the sale date stays.
    assets.undoDisposal(clientId, truck.id);
    expect(balance(clientId, id["1600"])).toBe(12_000_00);
    expect(balance(clientId, id["1990"])).toBe(-8_500_00);
    expect(balance(clientId, id["4900"])).toBe(0);
    expect(assets.overview(clientId).assets[0].disposal).toBeNull();
  });

  it("adds an asset by hand with its purchase entry, and adds later costs to an existing asset", () => {
    const { clientId, id, equipment } = setup();
    const press = assets.addManual(
      clientId,
      { classId: equipment.id, description: "Made-up press", acquiredOn: "2025-07-01", method: "declining_balance", lifeMonths: null, rateBp: 2000, salvageCents: 0 },
      { costCents: 5_000_00, accumulatedCents: 1_000_00, offsetAccountId: id["2500"] },
    );
    expect(balance(clientId, id["1500"])).toBe(5_000_00);
    expect(balance(clientId, id["1510"])).toBe(-1_000_00);
    expect(balance(clientId, id["2500"])).toBe(-4_000_00);

    const upgrade = post(clientId, "2026-02-10", "Press upgrade", id["1500"], id["1000"], 1_000_00);
    assets.addFromLine(clientId, upgrade, 1, null, press.id);
    const schedule = assets.schedule(clientId, { from: "2026-01-01", to: "2026-12-31" });
    const group = schedule.groups.find((g) => g.classId === equipment.id);
    expect(group.rows[0]).toEqual(expect.objectContaining({ costOpeningCents: 5_000_00, costAdditionsCents: 1_000_00, costClosingCents: 6_000_00 }));
    expect(group.totals.costClosingCents).toBe(group.ledgerCostCents);

    expect(() => assets.addFromLine(clientId, upgrade, 2, null, press.id)).toThrow(/isn't a purchase/);
    expect(() => assets.deleteClass(clientId, equipment.id)).toThrow(/assets first/);
  });

  it("keeps an asset link when a register entry is edited on the journal entry screen", () => {
    const { clientId, id, vehicles } = setup();
    const purchase = post(clientId, "2026-01-05", "Van", id["1600"], id["1000"], 6_000_00);
    const van = assets.addFromLine(clientId, purchase, 1, { classId: vehicles.id, description: "Van", acquiredOn: "2026-01-05", method: "straight_line", lifeMonths: 60, rateBp: null, salvageCents: 0 }, null);
    const manual = new ManualEntryService(journal);
    manual.update(clientId, purchase, {
      date: "2026-01-05",
      description: "Van (edited)",
      lines: [
        { accountId: id["1600"], debitCents: 6_500_00, creditCents: 0 },
        { accountId: id["1000"], debitCents: 0, creditCents: 6_500_00 },
      ],
    });
    expect(journal.require(clientId, purchase).lines[0].fixedAssetId).toBe(van.id);
    expect(assets.schedule(clientId, { from: "2026-01-01", to: "2026-12-31" }).totals.costClosingCents).toBe(6_500_00);
  });

  it("always ties to the general ledger, leaves nothing unposted after posting, and books gain = proceeds less book value", () => {
    const opArb = fc.record({
      cost: fc.integer({ min: 1_00, max: 50_000_00 }),
      day: fc.integer({ min: 0, max: 900 }),
      straight: fc.boolean(),
      life: fc.integer({ min: 1, max: 120 }),
      rate: fc.integer({ min: 500, max: 10_000 }),
      salvagePct: fc.integer({ min: 0, max: 50 }),
      sellAfter: fc.option(fc.integer({ min: 0, max: 700 }), { nil: null }),
      proceeds: fc.integer({ min: 0, max: 60_000_00 }),
    });
    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 4 }), fc.integer({ min: 0, max: 1500 }), (ops, postDay) => {
        const { clientId, id, equipment, vehicles } = setup();
        const start = "2025-01-01";
        const created = ops.map((op, index) => {
          const acquiredOn = addDays(start, op.day);
          const assetClass = index % 2 === 0 ? equipment : vehicles;
          const entry = post(clientId, acquiredOn, `Purchase ${index}`, assetClass.costAccountId, id["1000"], op.cost);
          const asset = assets.addFromLine(clientId, entry, 1, {
            classId: assetClass.id,
            description: `Asset ${index}`,
            acquiredOn,
            method: op.straight ? "straight_line" : "declining_balance",
            lifeMonths: op.straight ? op.life : null,
            rateBp: op.straight ? null : op.rate,
            salvageCents: Math.floor((op.cost * op.salvagePct) / 100),
          }, null);
          return { op, asset, acquiredOn };
        });
        for (const { op, asset, acquiredOn } of created) {
          if (op.sellAfter === null) continue;
          const date = addDays(acquiredOn, op.sellAfter);
          post(clientId, date, "Sale", id["1000"], id["1990"], Math.max(op.proceeds, 1));
          assets.dispose(clientId, asset.id, { date, proceedsCents: Math.max(op.proceeds, 1), proceedsAccountId: id["1990"], gainLossAccountId: id["4900"] });
        }
        const latest = created.reduce((max, { op, acquiredOn }) => {
          const sold = op.sellAfter === null ? acquiredOn : addDays(acquiredOn, op.sellAfter);
          return sold > max ? sold : max;
        }, start);
        const through = addDays(latest, postDay);
        assets.postDepreciation(clientId, through);

        const schedule = assets.schedule(clientId, { from: start, to: through });
        let gainTotal = 0;
        for (const group of schedule.groups) {
          expect(group.totals.costClosingCents).toBe(group.ledgerCostCents);
          for (const row of group.rows) {
            expect(row.unpostedCents).toBe(0);
            expect(row.netBookValueCents).toBe(row.costClosingCents - row.accumulatedClosingCents);
            expect(row.accumulatedClosingCents).toBeLessThanOrEqual(row.costClosingCents);
            if (row.gainLossCents !== null) gainTotal += row.gainLossCents;
          }
        }
        // Both classes share the depreciation account, so check accumulated depreciation across classes.
        const accumulated = schedule.groups.reduce((sum, group) => sum + group.totals.accumulatedClosingCents, 0);
        expect(accumulated).toBe(0 - (balance(clientId, id["1510"]) + balance(clientId, id["1610"])));
        expect(balance(clientId, id["1990"])).toBe(0);
        expect(0 - balance(clientId, id["4900"])).toBe(gainTotal);
        expect(schedule.totals.depreciationCents).toBe(balance(clientId, id["6000"]));
      }),
      { numRuns: 15 },
    );
  });
});
