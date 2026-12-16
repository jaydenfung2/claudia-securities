import { describe, expect, it } from "vitest";
import { parseRss } from "../feed";

describe("NEWS RSS parser", () => {
  it("parses Google News RSS items, source and timestamps cleanly", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?><rss><channel>
      <item>
        <title>NVIDIA &amp; TSMC expand AI capacity - Reuters</title>
        <link>https://news.google.com/rss/articles/abc</link>
        <pubDate>Tue, 15 Dec 2026 14:30:00 GMT</pubDate>
        <source url="https://www.reuters.com">Reuters</source>
      </item>
    </channel></rss>`;
    const items = parseRss(xml);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe("NVIDIA & TSMC expand AI capacity");
    expect(items[0]?.source).toBe("Reuters");
    expect(items[0]?.publishedAt).toBe("2026-12-15T14:30:00.000Z");
  });
});
