import { useState } from "react";

import type { Account } from "../../../common/accounts/accountSchemas";
import type { AssetClass } from "../../../common/fixedAssets/fixedAssetSchemas";
import { ModalForm } from "../common/Modal";
import { useSubmit } from "../common/useSubmit";
import { readSettings, settingsDraft, type SettingsDraft } from "./fixedAssetLogic";
import { AccountSelect, DepreciationFields } from "./FixedAssetFields";

interface AssetClassDialogProps {
  clientId: string;
  accounts: readonly Account[];
  /** The class being edited, or undefined to add one. */
  existing?: AssetClass;
  onSaved: () => void;
  onClose: () => void;
}

/**
 * Adds or edits an asset class (FR-38): its cost, accumulated depreciation
 * and depreciation expense accounts, and the depreciation new assets start
 * with.
 */
export function AssetClassDialog({ clientId, accounts, existing, onSaved, onClose }: AssetClassDialogProps) {
  const [name, setName] = useState(existing?.name ?? "");
  const [costAccountId, setCost] = useState<number | null>(existing?.costAccountId ?? null);
  const [accumulatedAccountId, setAccumulated] = useState<number | null>(existing?.accumulatedAccountId ?? null);
  const [expenseAccountId, setExpense] = useState<number | null>(existing?.expenseAccountId ?? null);
  const [settings, setSettings] = useState<SettingsDraft>(
    existing ? settingsDraft(existing) : { method: "straight_line", lifeYears: "5", ratePercent: "" },
  );
  const locked = (existing?.assetCount ?? 0) > 0;

  const { busy, error, submit } = useSubmit(async () => {
    const read = readSettings(settings);
    if (typeof read === "string") throw new Error(read);
    if (costAccountId === null || accumulatedAccountId === null || expenseAccountId === null) {
      throw new Error("Pick the class's three accounts.");
    }
    const input = { name, costAccountId, accumulatedAccountId, expenseAccountId, ...read };
    if (existing) await window.fixedAssets.updateClass(clientId, existing.id, input);
    else await window.fixedAssets.createClass(clientId, input);
    onSaved();
  }, onClose);

  return (
    <ModalForm
      title={existing ? "Edit asset class" : "Add asset class"}
      submitLabel={existing ? "Save" : "Add class"}
      busy={busy}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <label className="field">
        <span>Name</span>
        <input autoFocus value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Vehicles" />
      </label>
      <AccountSelect label="Cost account" accounts={accounts} types={["asset"]} value={costAccountId} onChange={setCost} disabled={locked} />
      <AccountSelect
        label="Accumulated depreciation account"
        accounts={accounts}
        types={["asset"]}
        value={accumulatedAccountId}
        onChange={setAccumulated}
        disabled={locked}
      />
      <AccountSelect label="Depreciation expense account" accounts={accounts} types={["expense"]} value={expenseAccountId} onChange={setExpense} disabled={locked} />
      <DepreciationFields draft={settings} onChange={setSettings} />
      <p className="hint">
        {locked
          ? "This class has assets, so its accounts can't change. The depreciation here is only the starting point for new assets."
          : "Purchases coded to the cost account show up on the Fixed assets tab, ready to add to the register. New assets start with this depreciation."}
      </p>
    </ModalForm>
  );
}
