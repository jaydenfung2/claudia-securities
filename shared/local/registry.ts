import type { LocalData } from "./types";

let impl: LocalData | null = null;

/** Called once by the local data layer at startup (and by tests). */
export function setLocalData(data: LocalData | null): void {
  impl = data;
}

/** The device's local data. Throws if the local layer has not been started. */
export function getLocalData(): LocalData {
  if (!impl) throw new Error("Local data layer is not started.");
  return impl;
}
