import { useState } from "react";

import type { Account } from "../../../common/accounts/accountSchemas";
import type { AssetClass, AssetInput, FixedAsset, UnregisteredAddition } from "../../../common/fixedAssets/fixedAssetSchemas";
import { formatCents, parseMoney } from "../../../common/money";
import { ModalForm } from "../common/Modal";
import { useSubmit } from "../common/useSubmit";
import { readSettings, settingsDraft, type SettingsDraft } from "./fixedAssetLogic";
import { AccountSelect, DepreciationFields } from "./FixedAssetFields";

/** What the dialog is for. */
export type AssetDialogMode =
  | { kind: "fromLine"; addition: UnregisteredAddition }
  | { kind: "manual" }
  | { kind: "edit"; asset: FixedAsset };

interface AssetDialogProps {
  clientId: string;
  mode: AssetDialogMode;
  classes: readonly AssetClass[];
  assets: readonly FixedAsset[];
  accounts: readonly Account[];
  onSaved: () => void;
  onClose: () => void;
}

const money = (text: string, label: string): number => {
  if (text.trim() === "") return 0;
  const cents = parseMoney(text);
  if (cents === null || cents < 0) throw new Error(`${label}: enter a positive amount like 1,250.00.`);
  return cents;
};

/**
 * Adds an asset to the register (FR-38), from a coded purchase or by hand,
 * or edits one. A purchase can also be added to an asset already in the
 * register, e.g. an upgrade.
 */
export function AssetDialog({ clientId, mode, classes, assets, accounts, onSaved, onClose }: AssetDialogProps) {
  const addition = mode.kind === "fromLine" ? mode.addition : null;
  const editing = mode.kind === "edit" ? mode.asset : null;
  const initialClass = classes.find((c) => c.id === (addition?.classId ?? editing?.classId)) ?? classes[0];
  const [classId, setClassId] = useState<number>(initialClass?.id ?? 0);
  const [description, setDescription] = useState(editing?.description ?? addition?.memo ?? addition?.description ?? "");
  const [acquiredOn, setAcquiredOn] = useState(editing?.acquiredOn ?? addition?.date ?? "");
  const [salvage, setSalvage] = useState(editing ? formatCents(editing.salvageCents) : "");
  const [settings, setSettings] = useState<SettingsDraft>(settingsDraft(editing ?? initialClass ?? { method: "straight_line", lifeMonths: 60, rateBp: null }));
  const sameClass = assets.filter((asset) => asset.classId === addition?.classId && asset.disposal === null);
  const [existingId, setExistingId] = useState<number | null>(null);
  const [toExisting, setToExisting] = useState(false);
  const [postPurchase, setPostPurchase] = useState(true);
  const [cost, setCost] = useState("");
  const [accumulated, setAccumulated] = useState("");
  const [offsetAccountId, setOffset] = useState<number | null>(null);

  const chooseClass = (id: number) => {
    setClassId(id);
    const chosen = classes.find((c) => c.id === id);
    if (chosen && !editing) setSettings(settingsDraft(chosen));
  };

  const { busy, error, submit } = useSubmit(async () => {
    if (addition && toExisting) {
      if (existingId === null) throw new Error("Pick the asset to add this cost to.");
      await window.fixedAssets.addFromLine(clientId, addition.entryId, addition.lineNumber, null, existingId);
      onSaved();
      return;
    }
    const read = readSettings(settings);
    if (typeof read === "string") throw new Error(read);
    const asset: AssetInput = { classId, description, acquiredOn, salvageCents: money(salvage, "Salvage value"), ...read };
    if (addition) await window.fixedAssets.addFromLine(clientId, addition.entryId, addition.lineNumber, asset, null);
    else if (editing) await window.fixedAssets.updateAsset(clientId, editing.id, asset);
    else {
      const purchase = postPurchase
        ? (() => {
            if (offsetAccountId === null) throw new Error("Pick the account the purchase was paid from.");
            return { costCents: money(cost, "Cost"), accumulatedCents: money(accumulated, "Accumulated depreciation"), offsetAccountId };
          })()
        : null;
      await window.fixedAssets.addManual(clientId, asset, purchase);
    }
    onSaved();
  }, onClose);

  const title = editing ? "Edit asset" : addition ? "Add purchase to the register" : "Add asset";

  return (
    <ModalForm title={title} submitLabel={editing ? "Save" : "Add to register"} busy={busy} error={error} onSubmit={() => void submit()} onClose={onClose}>
      {addition && (
        <p className="hint">
          {addition.date} · {addition.description} · {formatCents(addition.amountCents)}
        </p>
      )}
      {addition && sameClass.length > 0 && (
        <div className="field">
          <label className="radio-line">
            <input type="radio" checked={!toExisting} onChange={() => setToExisting(false)} /> A new asset
          </label>
          <label className="radio-line">
            <input type="radio" checked={toExisting} onChange={() => setToExisting(true)} /> More cost for an asset already in the register
          </label>
        </div>
      )}
      {addition && toExisting ? (
        <label className="field">
          <span>Asset</span>
          <select value={existingId ?? ""} onChange={(event) => setExistingId(event.target.value === "" ? null : Number(event.target.value))}>
            <option value="">— Pick an asset —</option>
            {sameClass.map((asset) => (
              <option key={asset.id} value={asset.id}>
                {asset.description} (acquired {asset.acquiredOn})
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <label className="field">
            <span>Class</span>
            <select value={classId} disabled={addition !== null} onChange={(event) => chooseClass(Number(event.target.value))}>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Description</span>
            <input autoFocus value={description} onChange={(event) => setDescription(event.target.value)} placeholder="e.g. 2026 delivery van" />
          </label>
          <div className="field-row">
            <label className="field">
              <span>Date acquired</span>
              <input type="date" value={acquiredOn} onChange={(event) => setAcquiredOn(event.target.value)} />
            </label>
            <label className="field">
              <span>Salvage value</span>
              <input inputMode="decimal" value={salvage} onChange={(event) => setSalvage(event.target.value)} placeholder="0.00" />
            </label>
          </div>
          <DepreciationFields draft={settings} onChange={setSettings} />
          {mode.kind === "manual" && (
            <>
              <label className="radio-line">
                <input type="checkbox" checked={postPurchase} onChange={(event) => setPostPurchase(event.target.checked)} />
                Post the purchase now (it isn't in a bank write-up)
              </label>
              {postPurchase && (
                <>
                  <div className="field-row">
                    <label className="field">
                      <span>Cost</span>
                      <input inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value)} placeholder="0.00" />
                    </label>
                    <label className="field">
                      <span>Accumulated depreciation to date</span>
                      <input inputMode="decimal" value={accumulated} onChange={(event) => setAccumulated(event.target.value)} placeholder="0.00" />
                    </label>
                  </div>
                  <AccountSelect label="Paid from (or financed by)" accounts={accounts} types={["asset", "liability", "equity"]} value={offsetAccountId} onChange={setOffset} />
                  <p className="hint">
                    Posts a journal entry dated when the asset was acquired: debit its cost, credit any accumulated
                    depreciation, and credit this account for the rest. Use it for assets bought on a loan, or already
                    owned when you took on the client. Untick it if the purchase is already posted, then add it from
                    the purchases list instead.
                  </p>
                </>
              )}
            </>
          )}
        </>
      )}
    </ModalForm>
  );
}
