import { useCallback, useEffect, useState } from "react";

import type { Account } from "../../../common/accounts/accountSchemas";
import type { ClientSummary } from "../../../common/clients/clientSchemas";
import { formatLongDate } from "../../../common/dates";
import type {
  AssetClass,
  FixedAsset,
  FixedAssetOverview,
  FixedAssetSchedule,
  ScheduleRow,
} from "../../../common/fixedAssets/fixedAssetSchemas";
import { localToday, type DateRange } from "../../../common/fiscalYears";
import { formatCents } from "../../../common/money";
import { presetRange, RANGE_PRESET_LABELS, type RangePreset } from "../reports/reportRangeLogic";
import { AssetClassDialog } from "./AssetClassDialog";
import { AssetDialog, type AssetDialogMode } from "./AssetDialog";
import { DisposalDialog } from "./DisposalDialog";
import { describeSettings } from "./fixedAssetLogic";
import { FixedAssetScheduleView } from "./FixedAssetScheduleView";

interface FixedAssetsProps {
  client: ClientSummary;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const EMPTY: FixedAssetOverview = { classes: [], assets: [], unregistered: [] };

/**
 * The fixed asset register (FR-38 to FR-41): purchases coded to fixed asset
 * accounts waiting to be added, the continuity schedule for any dates with
 * actions to depreciate, sell or edit each asset, and the asset classes.
 */
export function FixedAssets({ client }: FixedAssetsProps) {
  const [overview, setOverview] = useState<FixedAssetOverview>(EMPTY);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [range, setRange] = useState<DateRange>(() => presetRange("thisFiscalYear", client.fiscalYearEnd, localToday()));
  const [schedule, setSchedule] = useState<FixedAssetSchedule | null>(null);
  const [through, setThrough] = useState<string>(range.to);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [classDialog, setClassDialog] = useState<{ existing?: AssetClass } | null>(null);
  const [assetDialog, setAssetDialog] = useState<AssetDialogMode | null>(null);
  const [disposing, setDisposing] = useState<FixedAsset | null>(null);

  const reload = useCallback(async () => {
    try {
      const [nextOverview, nextAccounts] = await Promise.all([window.fixedAssets.overview(client.id), window.chartOfAccounts.list(client.id)]);
      setOverview(nextOverview);
      setAccounts(nextAccounts);
      if (range.from <= range.to) setSchedule(await window.fixedAssets.schedule(client.id, range));
      setError(null);
    } catch (caught) {
      setError(messageOf(caught));
    }
  }, [client.id, range]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (work: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      setNotice(await work());
      await reload();
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const changeRange = (next: DateRange) => {
    setRange(next);
    setThrough(next.to);
  };

  const postDepreciation = (): void => {
    void run(async () => {
      const result = await window.fixedAssets.postDepreciation(client.id, through);
      return result.entryId === null
        ? `Nothing to post: depreciation is up to date to ${formatLongDate(through)}.`
        : `Posted ${formatCents(result.totalCents)} of depreciation for ${result.assetCount} asset${result.assetCount === 1 ? "" : "s"} to ${formatLongDate(through)}. It's on the Journal entries tab.`;
    });
  };

  const exportAs = (format: "pdf" | "xlsx"): void => {
    void run(async () => {
      const saved = await window.exports.exportReport(client.id, "fixedAssetSchedule", { from: range.from, to: range.to }, format);
      return saved ? `Saved ${saved.path}` : null;
    });
  };

  const assetOf = (row: ScheduleRow) => overview.assets.find((asset) => asset.id === row.assetId);

  const actions = (row: ScheduleRow) => {
    const asset = assetOf(row);
    if (!asset) return null;
    return (
      <>
        <button type="button" className="button small" onClick={() => setAssetDialog({ kind: "edit", asset })}>
          Edit
        </button>
        {asset.disposal ? (
          <button
            type="button"
            className="button small"
            disabled={busy}
            onClick={() =>
              window.confirm(`Undo the disposal of ${asset.description}? Its disposal entry will be deleted.`) &&
              void run(async () => {
                await window.fixedAssets.undoDisposal(client.id, asset.id);
                return `${asset.description} is back in the register.`;
              })
            }
          >
            Undo sale
          </button>
        ) : (
          <>
            <button type="button" className="button small" onClick={() => setDisposing(asset)}>
              Sell / write off
            </button>
            <button
              type="button"
              className="button small danger"
              disabled={busy}
              onClick={() =>
                window.confirm(`Remove ${asset.description} from the register? Its journal entries stay in the ledger, no longer linked to an asset.`) &&
                void run(async () => {
                  await window.fixedAssets.deleteAsset(client.id, asset.id);
                  return null;
                })
              }
            >
              Remove
            </button>
          </>
        )}
      </>
    );
  };

  const className = (classId: number) => overview.classes.find((c) => c.id === classId)?.name ?? "";
  const accountLabel = (accountId: number) => {
    const account = accounts.find((candidate) => candidate.id === accountId);
    return account ? `${account.code} ${account.name}` : "";
  };

  return (
    <section className="panel">
      <div className="report-toolbar">
        <div className="range-controls">
          <select
            aria-label="Date range preset"
            value=""
            onChange={(event) => event.target.value && changeRange(presetRange(event.target.value as RangePreset, client.fiscalYearEnd, localToday()))}
          >
            <option value="">Quick dates…</option>
            {(Object.keys(RANGE_PRESET_LABELS) as RangePreset[]).map((preset) => (
              <option key={preset} value={preset}>
                {RANGE_PRESET_LABELS[preset]}
              </option>
            ))}
          </select>
          <label className="inline-field">
            <span>From</span>
            <input type="date" value={range.from} onChange={(event) => event.target.value && changeRange({ ...range, from: event.target.value })} />
          </label>
          <label className="inline-field">
            <span>To</span>
            <input type="date" value={range.to} onChange={(event) => event.target.value && changeRange({ ...range, to: event.target.value })} />
          </label>
        </div>
        <div className="panel-actions">
          <label className="inline-field">
            <span>Depreciate to</span>
            <input type="date" value={through} onChange={(event) => event.target.value && setThrough(event.target.value)} />
          </label>
          <button type="button" className="button primary" disabled={busy || overview.assets.length === 0} onClick={postDepreciation}>
            Post depreciation
          </button>
          <button type="button" className="button" disabled={overview.classes.length === 0} onClick={() => setAssetDialog({ kind: "manual" })}>
            + Add asset
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => exportAs("pdf")}>
            Export PDF
          </button>
          <button type="button" className="button" disabled={busy} onClick={() => exportAs("xlsx")}>
            Export Excel
          </button>
        </div>
      </div>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {overview.classes.length === 0 ? (
        <p className="hint">
          Start by adding an asset class, such as Vehicles or Equipment, with its cost, accumulated depreciation and
          depreciation expense accounts. Bank rows coded to a class's cost account then show up here, ready to add to
          the register.
        </p>
      ) : (
        overview.unregistered.length > 0 && (
          <>
            <h4 className="section-title">
              Purchases not in the register yet <span className="warning">· {overview.unregistered.length}</span>
            </h4>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Description</th>
                  <th>Class</th>
                  <th className="money">Amount</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {overview.unregistered.map((addition) => (
                  <tr key={`${addition.entryId}-${addition.lineNumber}`}>
                    <td>{addition.date}</td>
                    <td>
                      {addition.description}
                      {addition.memo && <span className="muted"> · {addition.memo}</span>}
                    </td>
                    <td>{className(addition.classId)}</td>
                    <td className="money">{formatCents(addition.amountCents)}</td>
                    <td className="row-actions">
                      <button type="button" className="button small primary" onClick={() => setAssetDialog({ kind: "fromLine", addition })}>
                        Add to register
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )
      )}

      <h4 className="section-title">Continuity schedule</h4>
      {schedule && <FixedAssetScheduleView report={schedule} renderActions={actions} />}

      <div className="panel-header">
        <h4 className="section-title">Asset classes</h4>
        <button type="button" className="button" onClick={() => setClassDialog({})}>
          + Add class
        </button>
      </div>
      {overview.classes.length > 0 && (
        <table className="data-table">
          <thead>
            <tr>
              <th>Class</th>
              <th>Cost account</th>
              <th>Accumulated depreciation</th>
              <th>Depreciation expense</th>
              <th>Default depreciation</th>
              <th className="money">Assets</th>
              <th aria-label="Actions" />
            </tr>
          </thead>
          <tbody>
            {overview.classes.map((assetClass) => (
              <tr key={assetClass.id}>
                <td>{assetClass.name}</td>
                <td>{accountLabel(assetClass.costAccountId)}</td>
                <td>{accountLabel(assetClass.accumulatedAccountId)}</td>
                <td>{accountLabel(assetClass.expenseAccountId)}</td>
                <td>{describeSettings(assetClass)}</td>
                <td className="money">{assetClass.assetCount}</td>
                <td className="row-actions">
                  <button type="button" className="button small" onClick={() => setClassDialog({ existing: assetClass })}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="button small danger"
                    disabled={busy || assetClass.assetCount > 0}
                    onClick={() =>
                      window.confirm(`Delete the ${assetClass.name} class?`) &&
                      void run(async () => {
                        await window.fixedAssets.deleteClass(client.id, assetClass.id);
                        return null;
                      })
                    }
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {classDialog && (
        <AssetClassDialog
          clientId={client.id}
          accounts={accounts}
          existing={classDialog.existing}
          onSaved={() => void reload()}
          onClose={() => setClassDialog(null)}
        />
      )}
      {assetDialog && (
        <AssetDialog
          clientId={client.id}
          mode={assetDialog}
          classes={overview.classes}
          assets={overview.assets}
          accounts={accounts}
          onSaved={() => void reload()}
          onClose={() => setAssetDialog(null)}
        />
      )}
      {disposing && (
        <DisposalDialog
          clientId={client.id}
          asset={disposing}
          accounts={accounts}
          onSaved={() => void reload()}
          onClose={() => setDisposing(null)}
        />
      )}
    </section>
  );
}
