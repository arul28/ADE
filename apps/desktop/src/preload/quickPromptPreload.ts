import { contextBridge, ipcRenderer } from "electron";

import { IPC } from "../shared/ipc";
import type { QuickPromptBridge } from "../shared/quickPrompt";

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

const bridge = {
  getContext: () => ipcRenderer.invoke(IPC.quickPromptBoxGetContext),
  submit: (submit) => ipcRenderer.invoke(IPC.quickPromptBoxSubmit, submit),
  onResult: (cb) => subscribe(IPC.quickPromptBoxResult, cb),
  open: (ref) => ipcRenderer.invoke(IPC.quickPromptBoxOpen, ref),
  pickFiles: () => ipcRenderer.invoke(IPC.quickPromptBoxPickFiles),
  hide: (reason) => ipcRenderer.send(IPC.quickPromptBoxHide, reason),
  fit: (height) => ipcRenderer.send(IPC.quickPromptBoxFit, height),
  onShown: (cb) => subscribe(IPC.quickPromptBoxShown, () => cb()),
} satisfies QuickPromptBridge;

contextBridge.exposeInMainWorld("adeQuickPrompt", bridge);
