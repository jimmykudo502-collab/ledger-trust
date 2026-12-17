import path from "node:path";

import { ClientConnectionPool } from "./db/ClientConnectionPool";
import { ClientDatabaseFactory } from "./db/ClientDatabaseFactory";
import { ClientFileStore } from "./db/ClientFileStore";
import { DemoClientService } from "./demo/DemoClientService";
import type { TransactionRunner } from "./db/TransactionRunner";
import { SpreadsheetReader } from "./import/SpreadsheetReader";
import { SqliteBankAccountRepository } from "./repositories/BankAccountRepository";
import { SqliteCodingRuleRepository } from "./repositories/CodingRuleRepository";
import { SqliteJournalRepository } from "./repositories/JournalRepository";
import { SqliteAccountRepository } from "./repositories/SqliteAccountRepository";
import { SqliteClientRepository } from "./repositories/SqliteClientRepository";
import { SqliteFsMapRepository } from "./repositories/FsMapRepository";
import { SqliteFixedAssetRepository } from "./repositories/FixedAssetRepository";
import { SqliteFiscalYearRepository } from "./repositories/FiscalYearRepository";
import { SqliteReportRepository } from "./repositories/ReportRepository";
import { SqliteStagingRepository } from "./repositories/StagingRepository";
import { SqliteTransferMatchRepository } from "./repositories/TransferMatchRepository";
import { AccountTemplateService } from "./services/AccountTemplateService";
import { BankAccountService } from "./services/BankAccountService";
import { BankPostingService } from "./services/BankPostingService";
import { ChartOfAccountsService } from "./services/ChartOfAccountsService";
import { ClientService } from "./services/ClientService";
import { ExportService, type PdfPrinter } from "./services/ExportService";
import { CodingRuleService } from "./services/CodingRuleService";
import { CodingService } from "./services/CodingService";
import { ImportService } from "./services/ImportService";
import { JournalService } from "./services/JournalService";
import { FsMapService } from "./services/FsMapService";
import { FiscalYearService } from "./services/FiscalYearService";
import { FixedAssetService } from "./services/FixedAssetService";
import { ManualEntryService } from "./services/ManualEntryService";
import { MappedStatementService } from "./services/MappedStatementService";
import { ReportService } from "./services/ReportService";
import { StagingService } from "./services/StagingService";
import { TransferService } from "./services/TransferService";
import { JsonFileTemplateStore } from "./templates/TemplateStore";

/** The wired-up backend services plus a way to shut them down. */
export interface Backend {
  readonly clients: ClientService;
  readonly chartOfAccounts: ChartOfAccountsService;
  readonly fsMaps: FsMapService;
  readonly accountTemplates: AccountTemplateService;
  readonly bankAccounts: BankAccountService;
  readonly imports: ImportService;
  readonly staging: StagingService;
  readonly coding: CodingService;
  readonly posting: BankPostingService;
  readonly codingRules: CodingRuleService;
  readonly transfers: TransferService;
  readonly manualEntries: ManualEntryService;
  readonly reports: ReportService;
  readonly mappedStatements: MappedStatementService;
  readonly fiscalYears: FiscalYearService;
  readonly fixedAssets: FixedAssetService;
  readonly exports: ExportService;
  readonly journal: JournalService;
  readonly demo: DemoClientService;
  /** Closes every open client database. */
  dispose(): void;
}

/**
 * Composition root: builds the backend services and their dependencies.
 * @param dataDirectory Folder for app data (Electron's `userData`); client
 *   databases go in its `clients` subfolder and the master chart of accounts
 *   template in `templates/master-chart-of-accounts.json`.
 * @param pdfPrinter Turns report HTML into PDF (Electron's print-to-PDF).
 */
export const createBackend = (dataDirectory: string, pdfPrinter: PdfPrinter): Backend => {
  const fileStore = new ClientFileStore(path.join(dataDirectory, "clients"));
  const pool = new ClientConnectionPool(fileStore, new ClientDatabaseFactory());
  const chartOfAccounts = new ChartOfAccountsService(
    (clientId) => new SqliteAccountRepository(pool.get(clientId)),
  );
  const clientRepository = new SqliteClientRepository(fileStore, pool);
  const clients = new ClientService(clientRepository, [chartOfAccounts]);

  const inTransaction: TransactionRunner = (clientId, work) => pool.get(clientId).transaction(work)();
  const fsMapsFor = (clientId: string) => new SqliteFsMapRepository(pool.get(clientId));
  const fsMaps = new FsMapService(fsMapsFor, chartOfAccounts, inTransaction);
  const accountTemplates = new AccountTemplateService(
    new JsonFileTemplateStore(
      path.join(dataDirectory, "templates", "master-chart-of-accounts.json"),
    ),
    chartOfAccounts,
    undefined,
    fsMaps,
  );

  const bankAccounts = new BankAccountService(
    (clientId) => new SqliteBankAccountRepository(pool.get(clientId)),
    chartOfAccounts,
  );

  const stagingFor = (clientId: string) => new SqliteStagingRepository(pool.get(clientId));
  const codingRules = new CodingRuleService(
    (clientId) => new SqliteCodingRuleRepository(pool.get(clientId)),
    stagingFor,
    bankAccounts,
    chartOfAccounts,
  );
  const staging = new StagingService(stagingFor, bankAccounts);
  const journal = new JournalService((clientId) => new SqliteJournalRepository(pool.get(clientId)), chartOfAccounts);
  const coding = new CodingService(stagingFor, bankAccounts, chartOfAccounts);
  const reportsFor = (clientId: string) => new SqliteReportRepository(pool.get(clientId));
  const reports = new ReportService(reportsFor);
  const mappedStatements = new MappedStatementService(reportsFor, fsMapsFor);
  const fiscalYears = new FiscalYearService(
    (clientId) => new SqliteFiscalYearRepository(pool.get(clientId)),
    reportsFor,
    clientRepository,
    journal,
    chartOfAccounts,
    inTransaction,
  );
  // Nothing dated in a locked fiscal year can be posted, changed or removed.
  journal.usePeriodGuard(fiscalYears);
  const posting = new BankPostingService(stagingFor, bankAccounts, journal, inTransaction);
  const transfers = new TransferService(
    stagingFor,
    (clientId) => new SqliteTransferMatchRepository(pool.get(clientId)),
    bankAccounts,
    chartOfAccounts,
    journal,
    inTransaction,
  );
  const imports = new ImportService(new SpreadsheetReader(), bankAccounts, stagingFor, codingRules, transfers);

  const manualEntries = new ManualEntryService(journal);
  const fixedAssets = new FixedAssetService(
    (clientId) => new SqliteFixedAssetRepository(pool.get(clientId)),
    journal,
    chartOfAccounts,
    reportsFor,
    clientRepository,
    inTransaction,
  );
  const demo = new DemoClientService({
    clients,
    chartOfAccounts,
    bankAccounts,
    codingRules,
    stagingFor,
    transfers,
    posting,
    manualEntries,
    fsMaps,
    fixedAssets,
  });

  return {
    clients,
    chartOfAccounts,
    fsMaps,
    accountTemplates,
    bankAccounts,
    imports,
    staging,
    coding,
    posting,
    codingRules,
    transfers,
    manualEntries,
    demo,
    journal,
    reports,
    mappedStatements,
    fiscalYears,
    fixedAssets,
    exports: new ExportService(reports, clientRepository, pdfPrinter, mappedStatements, fixedAssets),
    dispose: () => pool.closeAll(),
  };
};
