import { contextBridge, ipcRenderer } from "electron";

import { IPC } from "../shared/ipc";
import type {
  QuickPromptBoxResult,
  QuickPromptContext,
  QuickPromptFile,
  QuickPromptOpenRef,
  QuickPromptSubmit,
} from "../shared/quickPrompt";

/**
 * The quick prompt box's preload, and nothing else. The box gets these few
 * calls and no `window.ade`: it has no project, no machine and no runtime of
 * its own. Main answers them only for this one window, and a project window
 * does the sending (`components/quickPrompt/QuickPromptHost.tsx`).
 */
const subscribe = <T>(channel: string, cb: (payload: T) => void): (() => void) => {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
};

contextBridge.exposeInMainWorld("adeQuickPrompt", {
  platform: process.platform,
  getContext: (): Promise<QuickPromptContext> => ipcRenderer.invoke(IPC.quickPromptBoxGetContext),
  submit: (submit: QuickPromptSubmit): Promise<{ requestId: string }> => ipcRenderer.invoke(IPC.quickPromptBoxSubmit, submit),
  onResult: (cb: (result: QuickPromptBoxResult) => void): (() => void) => subscribe(IPC.quickPromptBoxResult, cb),
  open: (ref: QuickPromptOpenRef): Promise<{ ok: boolean }> => ipcRenderer.invoke(IPC.quickPromptBoxOpen, ref),
  pickFiles: (): Promise<{ files: QuickPromptFile[]; refused: string | null }> => ipcRenderer.invoke(IPC.quickPromptBoxPickFiles),
  hide: (): void => ipcRenderer.send(IPC.quickPromptBoxHide),
  fit: (height: number): void => ipcRenderer.send(IPC.quickPromptBoxFit, height),
  onShown: (cb: () => void): (() => void) => subscribe(IPC.quickPromptBoxShown, () => cb()),
});
