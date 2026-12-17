import { Fragment, type ReactNode } from "react";

import type { FixedAssetSchedule, ScheduleRow, ScheduleTotals } from "../../../common/fixedAssets/fixedAssetSchemas";
import { formatCents, formatStatement } from "../../../common/money";
import { describeSettings } from "./fixedAssetLogic";

interface FixedAssetScheduleViewProps {
  report: FixedAssetSchedule;
  /** Buttons for an asset's row, e.g. Edit and Sell; none on the Reports tab. */
  renderActions?: (row: ScheduleRow) => ReactNode;
}

const amount = (cents: number) => (cents === 0 ? "" : formatCents(cents));

const MoneyCells = ({ values }: { values: ScheduleTotals | ScheduleRow }) => (
  <>
    <td className="money">{amount(values.costOpeningCents)}</td>
    <td className="money">{amount(values.costAdditionsCents)}</td>
    <td className="money">{amount(values.costDisposalsCents)}</td>
    <td className="money">{formatCents(values.costClosingCents)}</td>
    <td className="money">{amount(values.accumulatedOpeningCents)}</td>
    <td className="money">{amount(values.depreciationCents)}</td>
    <td className="money">{amount(values.accumulatedDisposalsCents)}</td>
    <td className="money">{formatCents(values.accumulatedClosingCents)}</td>
    <td className="money">{formatCents(values.netBookValueCents)}</td>
    <td className="money">{values.proceedsCents ? formatCents(values.proceedsCents) : ""}</td>
    <td className="money">{values.gainLossCents ? formatStatement(values.gainLossCents) : ""}</td>
  </>
);

/**
 * Fixed asset continuity schedule (FR-41): cost and accumulated
 * depreciation from the start of the range to the end, net book value,
 * and proceeds and gain or loss on disposals, by asset class, with each
 * class checked against its general ledger accounts.
 */
export function FixedAssetScheduleView({ report, renderActions }: FixedAssetScheduleViewProps) {
  const extra = renderActions ? 1 : 0;
  const unposted = report.totals.unpostedCents;
  return (
    <>
      {unposted !== 0 && (
        <p className="warning" role="status">
          {unposted > 0
            ? `${formatCents(unposted)} of depreciation is due by the end of this range but not posted yet.`
            : `${formatCents(-unposted)} more depreciation is posted than the schedule calls for by the end of this range.`}{" "}
          Post depreciation to the end date to bring the books in line.
        </p>
      )}
      <table className="data-table report-table asset-schedule">
        <thead>
          <tr>
            <th rowSpan={2}>Asset</th>
            <th colSpan={4} className="group-head">
              Cost
            </th>
            <th colSpan={4} className="group-head">
              Accumulated depreciation
            </th>
            <th rowSpan={2} className="money">
              Net book value
            </th>
            <th rowSpan={2} className="money">
              Proceeds
            </th>
            <th rowSpan={2} className="money">
              Gain (loss)
            </th>
            {extra > 0 && <th rowSpan={2} aria-label="Actions" />}
          </tr>
          <tr>
            <th className="money">Opening</th>
            <th className="money">Additions</th>
            <th className="money">Disposals</th>
            <th className="money">Closing</th>
            <th className="money">Opening</th>
            <th className="money">Depreciation</th>
            <th className="money">Disposals</th>
            <th className="money">Closing</th>
          </tr>
        </thead>
        <tbody>
          {report.groups.map((group) => {
            const costDiff = group.ledgerCostCents - group.totals.costClosingCents;
            const accumulatedDiff = group.ledgerAccumulatedCents - group.totals.accumulatedClosingCents;
            return (
              <Fragment key={group.classId}>
                <tr className="section-row">
                  <td colSpan={12 + extra}>
                    {group.name} <span className="muted">· {group.costAccount} · {group.accumulatedAccount}</span>
                  </td>
                </tr>
                {group.rows.map((row) => (
                  <tr key={row.assetId}>
                    <td>
                      {row.description}
                      <div className="muted small">
                        Acquired {row.acquiredOn} · {describeSettings(row)}
                        {row.disposedOn && ` · Disposed ${row.disposedOn}`}
                        {row.unpostedCents !== 0 && <span className="warning"> · {formatStatement(row.unpostedCents)} not posted</span>}
                      </div>
                    </td>
                    <MoneyCells values={row} />
                    {extra > 0 && <td className="row-actions">{renderActions(row)}</td>}
                  </tr>
                ))}
                {group.rows.length === 0 && (
                  <tr>
                    <td colSpan={12 + extra} className="muted">
                      No assets in the register for this class.
                    </td>
                  </tr>
                )}
                <tr className="subtotal-row">
                  <td>Total {group.name.toLowerCase()}</td>
                  <MoneyCells values={group.totals} />
                  {extra > 0 && <td />}
                </tr>
                <tr className={costDiff === 0 && accumulatedDiff === 0 ? "muted small" : "problem small"}>
                  <td>
                    General ledger{costDiff === 0 && accumulatedDiff === 0 ? " · Agrees" : " · Lines on these accounts not in the register"}
                  </td>
                  <td colSpan={3} />
                  <td className="money">{formatCents(group.ledgerCostCents)}</td>
                  <td colSpan={3} />
                  <td className="money">{formatCents(group.ledgerAccumulatedCents)}</td>
                  <td colSpan={3 + extra} />
                </tr>
              </Fragment>
            );
          })}
          {report.groups.length === 0 && (
            <tr>
              <td colSpan={12 + extra} className="muted">
                No fixed assets in this range.
              </td>
            </tr>
          )}
        </tbody>
        {report.groups.length > 0 && (
          <tfoot>
            <tr className="totals-row">
              <td>Total</td>
              <MoneyCells values={report.totals} />
              {extra > 0 && <td />}
            </tr>
          </tfoot>
        )}
      </table>
    </>
  );
}
