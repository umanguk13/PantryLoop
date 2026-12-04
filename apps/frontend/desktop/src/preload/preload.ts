// Desktop_Preload entry point (PL-001 Requirements 27.1, 26.8). Runs in the sandboxed preload context.
// Exposes only the Bridge. `ipcRenderer` itself, `require`, `process`, `fs` and `shell` are never exposed.
import { contextBridge, ipcRenderer } from "electron";
import { BRIDGE_GLOBAL_NAME, createBridge } from "./bridge.ts";

contextBridge.exposeInMainWorld(
  BRIDGE_GLOBAL_NAME,
  createBridge((channel, payload) => ipcRenderer.invoke(channel, payload)),
);
