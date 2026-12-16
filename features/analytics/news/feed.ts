import { getPlatform } from "@shared/platform";

export interface NewsHeadline {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeXml(s: string): string {
  const unwrapped = s.replace(/^<!\[CDATA\[([\s\S]*?)\]\]>$/, "$1").trim();
  return unwrapped.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(amp|lt|gt|quot|apos));/g, (m, d?: string, h?: string, n?: string) => {
    if (n) return ENTITIES[n] ?? m;
    const code = d ? Number(d) : parseInt(h ?? "", 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });
}

function tagText(block: string, tag: string): string {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i").exec(block);
  return m?.[1] ? decodeXml(m[1]) : "";
}

/** Parses a Google News / standard RSS 2.0 XML document into clean NewsHeadline items. */
export function parseRss(xml: string): NewsHeadline[] {
  const out: NewsHeadline[] = [];
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (let i = 0; i < items.length; i++) {
    const block = items[i]!;
    const rawTitle = tagText(block, "title");
    const url = tagText(block, "link");
    if (!rawTitle || !url) continue;
    let source = tagText(block, "source");
    let title = rawTitle;
    if (!source) {
      const dash = rawTitle.lastIndexOf(" - ");
      if (dash > 10) {
        source = rawTitle.slice(dash + 3).trim();
        title = rawTitle.slice(0, dash).trim();
      } else {
        source = "Google News";
      }
    } else if (title.endsWith(` - ${source}`)) {
      title = title.slice(0, -(source.length + 3)).trim();
    }
    const pubRaw = tagText(block, "pubDate");
    const parsedTime = pubRaw ? Date.parse(pubRaw) : NaN;
    const publishedAt = Number.isFinite(parsedTime) ? new Date(parsedTime).toISOString() : null;
    out.push({ id: `${i}:${url}`, title, url, source, publishedAt });
  }
  return out;
}

/** Fetches live news headlines via Google News RSS (keyless). */
export async function fetchNewsFeed(query: string): Promise<NewsHeadline[]> {
  const q = query.trim() || "stock market equities finance";
  const path = `/rss/search?q=${encodeURIComponent(q)}&hl=en-US&gl=US&ceid=US:en`;
  const res = await getPlatform().external("google-news", path);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`News feed answered HTTP ${res.status}`);
  }
  return parseRss(res.body).slice(0, 40);
}

export const INSIDER_FORMS = new Set(["3", "3/A", "4", "4/A", "5", "5/A", "SC 13D", "SC 13D/A", "SC 13G", "SC 13G/A", "13F-HR"]);
export const EVENT_FORMS = new Set(["8-K", "8-K/A", "6-K", "6-K/A", "S-3", "S-3ASR", "424B5", "DEF 14A"]);
