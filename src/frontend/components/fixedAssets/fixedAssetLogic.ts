import type { Account } from "../../../common/accounts/accountSchemas";
import {
  DEPRECIATION_METHOD_LABELS,
  type DepreciationMethod,
  type DepreciationSettings,
} from "../../../common/fixedAssets/fixedAssetSchemas";

/** Depreciation settings as typed: life in years, rate in percent. */
export interface SettingsDraft {
  method: DepreciationMethod;
  lifeYears: string;
  ratePercent: string;
}

/**
 * Reads typed depreciation settings. Life is in years (decimals allowed,
 * rounded to whole months) and the rate in percent (up to two decimals).
 * @param draft What was typed.
 * @returns The settings, or a message saying what to fix.
 */
export const readSettings = (draft: SettingsDraft): DepreciationSettings | string => {
  if (draft.method === "straight_line") {
    const years = Number(draft.lifeYears.trim());
    const lifeMonths = Math.round(years * 12);
    if (draft.lifeYears.trim() === "" || !Number.isFinite(years) || lifeMonths < 1 || lifeMonths > 1200) {
      return "Enter a useful life between 1 month (0.08) and 100 years.";
    }
    return { method: "straight_line", lifeMonths, rateBp: null };
  }
  const percent = Number(draft.ratePercent.trim().replace(/%$/, ""));
  const rateBp = Math.round(percent * 100);
  if (draft.ratePercent.trim() === "" || !Number.isFinite(percent) || rateBp < 1 || rateBp > 10_000) {
    return "Enter a rate above 0% and up to 100%.";
  }
  return { method: "declining_balance", lifeMonths: null, rateBp };
};

/**
 * Settings shown back in a form.
 * @param settings Stored settings.
 */
export const settingsDraft = (settings: DepreciationSettings): SettingsDraft => ({
  method: settings.method,
  lifeYears: settings.lifeMonths === null ? "" : String(Number((settings.lifeMonths / 12).toFixed(2))),
  ratePercent: settings.rateBp === null ? "" : String(settings.rateBp / 100),
});

/**
 * A short description, e.g. "Straight-line, 5 yrs" or "Declining balance, 30%".
 * @param settings Stored settings.
 */
export const describeSettings = (settings: DepreciationSettings): string =>
  settings.method === "straight_line"
    ? `${DEPRECIATION_METHOD_LABELS.straight_line}, ${formatLife(settings.lifeMonths ?? 0)}`
    : `${DEPRECIATION_METHOD_LABELS.declining_balance}, ${(settings.rateBp ?? 0) / 100}%`;

const formatLife = (months: number): string =>
  months % 12 === 0 ? `${months / 12} yr${months === 12 ? "" : "s"}` : `${months} mo`;

/**
 * The account to offer first for proceeds or gain/loss on disposal: the
 * first whose name matches, else none.
 * @param accounts The client's accounts.
 * @param kind Which account.
 */
export const suggestedAccountId = (accounts: readonly Account[], kind: "proceeds" | "gainLoss"): number | null => {
  const pattern = kind === "proceeds" ? /proceeds/i : /(gain|loss).*dispos|dispos.*(gain|loss)/i;
  return accounts.find((account) => pattern.test(account.name))?.id ?? null;
};
