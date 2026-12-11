import type { LocalRoute } from "../local/types";
import { fundamentalsRoutes } from "./fundamentals";
import { marketRoutes } from "./market";

/** Device-side routes for outside data (doc 12). More specific patterns come first: routes match in order. */
export const deviceDataRoutes: LocalRoute[] = [...marketRoutes, ...fundamentalsRoutes];

export { resetDeviceData, setDeviceDataForTests } from "./deps";
