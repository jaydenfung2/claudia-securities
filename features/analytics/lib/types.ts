export const LINK_KINDS = ["model", "report", "presentation", "folder", "other"] as const;

export interface LibraryLink {
  id: string;
  symbol: string;
  title: string;
  kind: (typeof LINK_KINDS)[number];
  url: string;
  createdAt: string;
  createdBy: string;
  version: number;
}

export function isDriveLink(value: string): boolean {
  if (!/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  try {
    const { hostname, username, password, port, pathname, search } = new URL(value);
    if (username || password || port || (pathname === "/" && !search)) return false;
    return hostname === "1drv.ms" || hostname === "onedrive.live.com" ||
      /^[a-z0-9-]+\.sharepoint\.com$/.test(hostname);
  } catch {
    return false;
  }
}
