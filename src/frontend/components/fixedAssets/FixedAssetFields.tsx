import type { Account, AccountType } from "../../../common/accounts/accountSchemas";
import { DEPRECIATION_METHOD_LABELS, DEPRECIATION_METHODS, type DepreciationMethod } from "../../../common/fixedAssets/fixedAssetSchemas";
import type { SettingsDraft } from "./fixedAssetLogic";

interface AccountSelectProps {
  label: string;
  accounts: readonly Account[];
  value: number | null;
  onChange: (accountId: number | null) => void;
  /** Only offer accounts of these types. */
  types?: readonly AccountType[];
  disabled?: boolean;
}

/** A labelled account picker. */
export function AccountSelect({ label, accounts, value, onChange, types, disabled }: AccountSelectProps) {
  const offered = types ? accounts.filter((account) => types.includes(account.type)) : accounts;
  return (
    <label className="field">
      <span>{label}</span>
      <select
        value={value ?? ""}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value === "" ? null : Number(event.target.value))}
      >
        <option value="">— Pick an account —</option>
        {offered.map((account) => (
          <option key={account.id} value={account.id}>
            {account.code} {account.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Method plus useful life or rate. */
export function DepreciationFields({ draft, onChange }: { draft: SettingsDraft; onChange: (draft: SettingsDraft) => void }) {
  return (
    <div className="field-row">
      <label className="field">
        <span>Depreciation method</span>
        <select value={draft.method} onChange={(event) => onChange({ ...draft, method: event.target.value as DepreciationMethod })}>
          {DEPRECIATION_METHODS.map((method) => (
            <option key={method} value={method}>
              {DEPRECIATION_METHOD_LABELS[method]}
            </option>
          ))}
        </select>
      </label>
      {draft.method === "straight_line" ? (
        <label className="field">
          <span>Useful life (years)</span>
          <input inputMode="decimal" value={draft.lifeYears} onChange={(event) => onChange({ ...draft, lifeYears: event.target.value })} placeholder="e.g. 5" />
        </label>
      ) : (
        <label className="field">
          <span>Annual rate (%)</span>
          <input inputMode="decimal" value={draft.ratePercent} onChange={(event) => onChange({ ...draft, ratePercent: event.target.value })} placeholder="e.g. 30" />
        </label>
      )}
    </div>
  );
}
