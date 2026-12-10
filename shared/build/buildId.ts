/** Identifies this build. The client compares it with the server's to spot a newer deploy. */
export const BUILD_ID: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";
