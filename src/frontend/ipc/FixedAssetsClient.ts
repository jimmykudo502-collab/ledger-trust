import { contextBridge } from "electron";

import type { FixedAssetsApi } from "../../common/fixedAssets/fixedAssetSchemas";
import { APP_CHANNELS } from "../../common/ipc/AppChannels";
import { invokeResult } from "./invokeResult";

/**
 * The fixed asset register IPC client.
 */
const fixedAssetsClient: FixedAssetsApi = {
  overview: (clientId) => invokeResult(APP_CHANNELS.FIXED_ASSETS_OVERVIEW, { clientId }),
  createClass: (clientId, input) => invokeResult(APP_CHANNELS.FIXED_ASSETS_CREATE_CLASS, { clientId, input }),
  updateClass: (clientId, classId, input) => invokeResult(APP_CHANNELS.FIXED_ASSETS_UPDATE_CLASS, { clientId, classId, input }),
  deleteClass: (clientId, classId) => invokeResult(APP_CHANNELS.FIXED_ASSETS_DELETE_CLASS, { clientId, classId }),
  addFromLine: (clientId, entryId, lineNumber, asset, existingAssetId) =>
    invokeResult(APP_CHANNELS.FIXED_ASSETS_ADD_FROM_LINE, { clientId, entryId, lineNumber, asset, existingAssetId }),
  addManual: (clientId, asset, purchase) => invokeResult(APP_CHANNELS.FIXED_ASSETS_ADD_MANUAL, { clientId, asset, purchase }),
  updateAsset: (clientId, assetId, asset) => invokeResult(APP_CHANNELS.FIXED_ASSETS_UPDATE_ASSET, { clientId, assetId, asset }),
  deleteAsset: (clientId, assetId) => invokeResult(APP_CHANNELS.FIXED_ASSETS_DELETE_ASSET, { clientId, assetId }),
  postDepreciation: (clientId, through) => invokeResult(APP_CHANNELS.FIXED_ASSETS_POST_DEPRECIATION, { clientId, through }),
  dispose: (clientId, assetId, disposal) => invokeResult(APP_CHANNELS.FIXED_ASSETS_DISPOSE, { clientId, assetId, disposal }),
  undoDisposal: (clientId, assetId) => invokeResult(APP_CHANNELS.FIXED_ASSETS_UNDO_DISPOSAL, { clientId, assetId }),
  schedule: (clientId, range) => invokeResult(APP_CHANNELS.FIXED_ASSETS_SCHEDULE, { clientId, range: { from: range.from, to: range.to } }),
};

/**
 * Exposes the fixed asset client to the renderer as `window.fixedAssets`.
 */
export const exposeFixedAssetsClient = (): void => {
  contextBridge.exposeInMainWorld("fixedAssets", fixedAssetsClient);
};
