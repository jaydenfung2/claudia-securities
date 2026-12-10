import { createContext, useContext } from "react";

/** Sets the active ticker of this window's link group. Provided by the shell's window frame. */
export type SetActiveTicker = (symbol: string) => void;

export const ActiveTickerContext = createContext<SetActiveTicker>(() => undefined);

/** Pages call the returned function (for example on a row click) to change the active ticker. */
export function useSetActiveTicker(): SetActiveTicker {
  return useContext(ActiveTickerContext);
}

/** Opens another sub-page tab of this window (for example SEC's Edit button). Provided by the window frame. */
export type SetSubpage = (subpage: string) => void;

export const SubpageContext = createContext<SetSubpage>(() => undefined);

export function useSetSubpage(): SetSubpage {
  return useContext(SubpageContext);
}

/** Changes this window's options (the key=value words after the command). null removes a key. */
export type SetOptions = (patch: Record<string, string | null>) => void;

export const OptionsContext = createContext<SetOptions>(() => undefined);

export function useSetOptions(): SetOptions {
  return useContext(OptionsContext);
}
