import { useState } from "react";

import type { Account } from "../../../common/accounts/accountSchemas";
import type { FixedAsset } from "../../../common/fixedAssets/fixedAssetSchemas";
import { parseMoney } from "../../../common/money";
import { ModalForm } from "../common/Modal";
import { useSubmit } from "../common/useSubmit";
import { suggestedAccountId } from "./fixedAssetLogic";
import { AccountSelect } from "./FixedAssetFields";

interface DisposalDialogProps {
  clientId: string;
  asset: FixedAsset;
  accounts: readonly Account[];
  onSaved: () => void;
  onClose: () => void;
}

/**
 * Records a sale or write-off (FR-40). The register posts depreciation to
 * the sale date, takes the asset's cost and accumulated depreciation off
 * the books, moves the proceeds out of the account they were coded to, and
 * books the gain or loss.
 */
export function DisposalDialog({ clientId, asset, accounts, onSaved, onClose }: DisposalDialogProps) {
  const [date, setDate] = useState("");
  const [proceeds, setProceeds] = useState("");
  const [proceedsAccountId, setProceedsAccount] = useState<number | null>(suggestedAccountId(accounts, "proceeds"));
  const [gainLossAccountId, setGainLossAccount] = useState<number | null>(suggestedAccountId(accounts, "gainLoss"));

  const { busy, error, submit } = useSubmit(async () => {
    const proceedsCents = proceeds.trim() === "" ? 0 : parseMoney(proceeds);
    if (proceedsCents === null || proceedsCents < 0) throw new Error("Enter the proceeds like 8,500.00, or 0 for a write-off.");
    if (proceedsAccountId === null || gainLossAccountId === null) throw new Error("Pick the proceeds and gain/loss accounts.");
    await window.fixedAssets.dispose(clientId, asset.id, { date, proceedsCents, proceedsAccountId, gainLossAccountId });
    onSaved();
  }, onClose);

  return (
    <ModalForm title={`Sell or write off ${asset.description}`} submitLabel="Record disposal" busy={busy} error={error} onSubmit={() => void submit()} onClose={onClose}>
      <div className="field-row">
        <label className="field">
          <span>Date sold or written off</span>
          <input type="date" autoFocus value={date} onChange={(event) => setDate(event.target.value)} />
        </label>
        <label className="field">
          <span>Proceeds (0 for a write-off)</span>
          <input inputMode="decimal" value={proceeds} onChange={(event) => setProceeds(event.target.value)} placeholder="0.00" />
        </label>
      </div>
      <AccountSelect
        label="Proceeds were coded to (on the bank write-up)"
        accounts={accounts}
        value={proceedsAccountId}
        onChange={setProceedsAccount}
      />
      <AccountSelect label="Gain or loss on disposal account" accounts={accounts} types={["revenue", "expense"]} value={gainLossAccountId} onChange={setGainLossAccount} />
      <p className="hint">
        Code the sale's bank deposit to a clearing account such as “Proceeds on disposal of assets”. This posts
        depreciation up to the sale date, then one entry that takes the asset's cost and accumulated depreciation off
        the books, clears the proceeds from that account, and books the difference as a gain or loss. A clearing
        account with a balance means a sale still needs recording here.
      </p>
    </ModalForm>
  );
}
