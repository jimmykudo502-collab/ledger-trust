import type { ClientSummary } from "../../common/clients/clientSchemas";
import { UserFacingError } from "../errors";
import type { BankAccountService } from "../services/BankAccountService";
import type { BankPostingService } from "../services/BankPostingService";
import type { ChartOfAccountsService } from "../services/ChartOfAccountsService";
import type { ClientService } from "../services/ClientService";
import type { CodingRuleService } from "../services/CodingRuleService";
import type { FixedAssetService } from "../services/FixedAssetService";
import type { FsMapService } from "../services/FsMapService";
import type { StagingRepositoryProvider } from "../services/ImportService";
import type { ManualEntryService } from "../services/ManualEntryService";
import type { TransferService } from "../services/TransferService";
import {
  DEMO_ACCOUNTS,
  DEMO_ASSET_CLASSES,
  DEMO_BUILDING,
  DEMO_CLIENT_NAME,
  DEMO_ENTRIES,
  DEMO_FS_MAP,
  DEMO_POSTED_THROUGH,
  DEMO_RULES,
  DEMO_TABS,
  type DemoRow,
} from "./demoData";

/** The services the demo client is built with. */
export interface DemoDependencies {
  readonly clients: ClientService;
  readonly chartOfAccounts: ChartOfAccountsService;
  readonly bankAccounts: BankAccountService;
  readonly codingRules: CodingRuleService;
  readonly stagingFor: StagingRepositoryProvider;
  readonly transfers: TransferService;
  readonly posting: BankPostingService;
  readonly manualEntries: ManualEntryService;
  readonly fsMaps: FsMapService;
  readonly fixedAssets: FixedAssetService;
}

/**
 * Builds a fully made-up demo client (step 10: test with made-up data before
 * real files). It goes through the app's own services, so it exercises the
 * same import, rule, transfer, posting and journal code as real use:
 * January to early March is posted, and the rest of March waits in staging,
 * coded and matched, ready to post. Both FS maps start from the starter
 * lines with every account mapped.
 */
export class DemoClientService {
  /**
   * @param deps The services to build the demo with.
   */
  public constructor(private readonly deps: DemoDependencies) {}

  /**
   * Creates the demo client.
   * @returns The new client.
   */
  public create(): ClientSummary {
    const { clients, chartOfAccounts, bankAccounts, codingRules, transfers, posting, manualEntries, fsMaps, fixedAssets } = this.deps;
    const client = clients.create({ name: DEMO_CLIENT_NAME, fiscalYearEnd: "2026-12-31" });
    const tabCodes = new Set(DEMO_TABS.map((tab) => tab.code));
    for (const account of DEMO_ACCOUNTS.filter((a) => !tabCodes.has(a.code))) {
      chartOfAccounts.create(client.id, account);
    }
    const tabs = DEMO_TABS.map((tab) => ({
      ...tab,
      id: bankAccounts.create(client.id, { name: tab.name, kind: tab.kind, ledger: { mode: "new", code: tab.code } }).id,
    }));
    for (const [matchText, code] of DEMO_RULES) {
      codingRules.create(client.id, { matchText, code, bankAccountId: null }, false);
    }

    // First import: everything up to the cut-off, then post it.
    for (const tab of tabs) this.stage(client.id, tab.id, tab.rows().filter((row) => row.date <= DEMO_POSTED_THROUGH), "Demo January to early March");
    transfers.autoMatch(client.id);
    for (const tab of tabs) posting.post(client.id, tab.id);

    // Second import: the rest of March stays in staging for you to post.
    for (const tab of tabs) this.stage(client.id, tab.id, tab.rows().filter((row) => row.date > DEMO_POSTED_THROUGH), "Demo rest of March");
    transfers.autoMatch(client.id);

    const accountId = (code: string) => {
      const account = chartOfAccounts.findByCode(client.id, code);
      if (!account) throw new UserFacingError(`Demo account ${code} is missing.`);
      return account.id;
    };
    const entries = DEMO_ENTRIES.map((entry) =>
      manualEntries.create(client.id, {
        date: entry.date,
        description: entry.description,
        lines: entry.lines.map(([code, debitCents, creditCents]) => ({ accountId: accountId(code), debitCents, creditCents })),
      }),
    );

    // Fixed asset register: the building from the opening balances, depreciated for Q1.
    const classes = DEMO_ASSET_CLASSES.map(({ name, codes: [cost, accumulated, expense], lifeMonths, rateBp }) =>
      fixedAssets.createClass(client.id, {
        name,
        costAccountId: accountId(cost),
        accumulatedAccountId: accountId(accumulated),
        expenseAccountId: accountId(expense),
        method: lifeMonths === null ? "declining_balance" : "straight_line",
        lifeMonths,
        rateBp,
      }),
    );
    const buildingLine = entries[0].lines.find((line) => line.accountId === classes[0].costAccountId);
    fixedAssets.addFromLine(
      client.id,
      entries[0].id,
      buildingLine.lineNumber,
      { classId: classes[0].id, description: DEMO_BUILDING.description, acquiredOn: DEMO_BUILDING.acquiredOn, method: "straight_line", lifeMonths: 480, rateBp: null, salvageCents: DEMO_BUILDING.salvageCents },
      null,
    );
    fixedAssets.postDepreciation(client.id, DEMO_BUILDING.depreciatedThrough);

    fsMaps.addStarterLines(client.id, "internal");
    fsMaps.addStarterLines(client.id, "external");
    const lineId = (map: "internal" | "external", code: string) => {
      const line = fsMaps.findLineByCode(client.id, map, code);
      if (!line) throw new UserFacingError(`Demo FS line ${code} is missing.`);
      return line.id;
    };
    for (const [code, internal, external] of DEMO_FS_MAP) {
      fsMaps.assign(client.id, "internal", [accountId(code)], lineId("internal", internal));
      fsMaps.assign(client.id, "external", [accountId(code)], lineId("external", external));
    }
    return clients.list().find((candidate) => candidate.id === client.id) ?? client;
  }

  private stage(clientId: string, bankAccountId: number, rows: DemoRow[], sourceName: string): void {
    if (rows.length === 0) return;
    const suggest = this.deps.codingRules.suggester(clientId, bankAccountId);
    this.deps.stagingFor(clientId).insertBatch(
      bankAccountId,
      { kind: "paste", name: sourceName },
      rows.map((row, index) => ({ ...row, rowNumber: index + 2, offsetAccountId: suggest(row.description) })),
    );
  }
}
