import type { IpcMain } from "electron";

import {
  addFromLineRequestSchema,
  addManualRequestSchema,
  createClassRequestSchema,
  deleteAssetRequestSchema,
  deleteClassRequestSchema,
  disposeRequestSchema,
  overviewRequestSchema,
  postDepreciationRequestSchema,
  scheduleRequestSchema,
  undoDisposalRequestSchema,
  updateAssetRequestSchema,
  updateClassRequestSchema,
} from "../../common/fixedAssets/fixedAssetSchemas";
import { APP_CHANNELS } from "../../common/ipc/AppChannels";
import type { FixedAssetService } from "../services/FixedAssetService";
import { handleValidated } from "./handleValidated";

/**
 * Registers the IPC handlers for the fixed asset register.
 * @param ipcMain Electron's main-process IPC.
 * @param assets The service the handlers delegate to.
 */
export const registerFixedAssetHandlers = (ipcMain: IpcMain, assets: FixedAssetService): void => {
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_OVERVIEW, overviewRequestSchema, ({ clientId }) => assets.overview(clientId));
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_CREATE_CLASS, createClassRequestSchema, ({ clientId, input }) =>
    assets.createClass(clientId, input),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_UPDATE_CLASS, updateClassRequestSchema, ({ clientId, classId, input }) =>
    assets.updateClass(clientId, classId, input),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_DELETE_CLASS, deleteClassRequestSchema, ({ clientId, classId }) =>
    assets.deleteClass(clientId, classId),
  );
  handleValidated(
    ipcMain,
    APP_CHANNELS.FIXED_ASSETS_ADD_FROM_LINE,
    addFromLineRequestSchema,
    ({ clientId, entryId, lineNumber, asset, existingAssetId }) => assets.addFromLine(clientId, entryId, lineNumber, asset, existingAssetId),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_ADD_MANUAL, addManualRequestSchema, ({ clientId, asset, purchase }) =>
    assets.addManual(clientId, asset, purchase),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_UPDATE_ASSET, updateAssetRequestSchema, ({ clientId, assetId, asset }) =>
    assets.updateAsset(clientId, assetId, asset),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_DELETE_ASSET, deleteAssetRequestSchema, ({ clientId, assetId }) =>
    assets.deleteAsset(clientId, assetId),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_POST_DEPRECIATION, postDepreciationRequestSchema, ({ clientId, through }) =>
    assets.postDepreciation(clientId, through),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_DISPOSE, disposeRequestSchema, ({ clientId, assetId, disposal }) =>
    assets.dispose(clientId, assetId, disposal),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_UNDO_DISPOSAL, undoDisposalRequestSchema, ({ clientId, assetId }) =>
    assets.undoDisposal(clientId, assetId),
  );
  handleValidated(ipcMain, APP_CHANNELS.FIXED_ASSETS_SCHEDULE, scheduleRequestSchema, ({ clientId, range }) =>
    assets.schedule(clientId, range),
  );
};
