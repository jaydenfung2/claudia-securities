import { themes } from "@shared/theme/themes";
import type { MeetingItem } from "../meet/types";
import { fmtPct } from "../risk/useRiskData";
import { limitValues, type Bar, type RiskRow } from "./report";

interface Packet {
  fund: string;
  prepared: string;
  stats: [string, string][];
  exposure: Bar[];
  holdings: Bar[];
  rows: RiskRow[];
  items: MeetingItem[];
  warning: string;
}

// A single A4 page with one embedded JPEG. Browser text shaping preserves non-Latin names.
function page(jpeg: Uint8Array<ArrayBuffer>, width: number, height: number) {
  const parts: BlobPart[] = [];
  const offsets = [0];
  let size = 0;
  function add(value: string | Uint8Array<ArrayBuffer>) {
    const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
    parts.push(bytes);
    size += bytes.length;
  }
  function begin(body: string) {
    const id = offsets.length;
    offsets.push(size);
    add(id + " 0 obj\n" + body);
  }
  add("%PDF-1.4\n");
  begin("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
  begin("<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n");
  begin("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im 4 0 R >> >> /Contents 5 0 R >>\nendobj\n");
  begin("<< /Type /XObject /Subtype /Image /Width " + width + " /Height " + height +
    " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + jpeg.length + " >>\nstream\n");
  add(jpeg);
  add("\nendstream\nendobj\n");
  const draw = "q 595 0 0 842 0 0 cm /Im Do Q\n";
  begin("<< /Length " + draw.length + " >>\nstream\n" + draw + "endstream\nendobj\n");
  const xref = size;
  add("xref\n0 6\n0000000000 65535 f \n");
  for (const offset of offsets.slice(1)) add(String(offset).padStart(10, "0") + " 00000 n \n");
  add("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF\n");
  return new Blob(parts, { type: "application/pdf" });
}

export function committeePdf(doc: Document, packet: Packet) {
  const canvas = doc.createElement("canvas");
  canvas.width = 1785;
  canvas.height = 2526;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("PDF rendering unavailable.");
  ctx.scale(3, 3);
  const ink = themes.light;
  function rect(x: number, y: number, w: number, h: number, color: string) {
    ctx!.fillStyle = color;
    ctx!.fillRect(x,y,w,h);
  }
  function label(text: string, x: number, y: number, width: number, size = 10, bold = false, color: string = ink.text) {
    ctx!.fillStyle = color;
    ctx!.font = (bold ? "bold " : "") + size + "px Arial, sans-serif";
    let value = text.replace(/\s+/g, " ").trim();
    if (ctx!.measureText(value).width > width) {
      let lo = 0, hi = value.length;
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (ctx!.measureText(value.slice(0, mid) + "...").width <= width) lo = mid;
        else hi = mid;
      }
      value = value.slice(0, lo) + "...";
    }
    ctx!.fillText(value,x,y);
  }
  rect(0,0,595,842,ink.bg);
  rect(0,0,595,6,ink.accent);
  label("CLAUDIA SECURITIES    /    INVESTMENT COMMITTEE",30,32,525,10,true,ink.accent);
  label(packet.fund || "Portfolio review",30,60,535,21,true);
  label(packet.prepared,30,79,535,9,false,ink.textMuted);
  rect(30,92,535,78,ink.surface);
  packet.stats.forEach(([key, value], index) => {
    const x = 40 + index % 3 * 176, y = 106 + Math.floor(index/3) * 37;
    label(key,x,y,165,9,false,ink.textMuted);
    label(value,x,y + 15,165,13,true);
  });
  function chart(x: number, title: string, bars: Bar[]) {
    label(title,x,194,250,11,true);
    const max = Math.max(...bars.map(b => Math.abs(b.value)),1);
    bars.forEach((bar, index) => {
      const y = 216 + index * 18;
      label(bar.name,x,y,65,9);
      rect(x+68,y-7,125,7,ink.surface);
      rect(x+68,y-7,125*Math.abs(bar.value)/max,7,bar.value < 0 ? ink.down : ink.accent);
      label(fmtPct(bar.value,1),x+199,y,58,9,true);
    });
  }
  if (packet.warning) label(packet.warning,30,206,535,11,true,ink.textMuted);
  else {
    chart(30,"Exposure / % NAV",packet.exposure);
    chart(307,"Largest positions / % NAV",packet.holdings);
  }
  const order = ["Breach","Warning","Unavailable","Within limit"];
  const rows = [...packet.rows].sort((a,b) => order.indexOf(a.status) - order.indexOf(b.status));
  const section = (title: string, count: number, visible: number, y: number) => {
    rect(30,y-15,535,21,ink.accentSoft);
    label(title + "    /    " + count,38,y,306,11,true,ink.link4);
    if (count > visible) label("+" + (count-visible) + " more in IC",430,y,125,9,true,ink.link4);
  };
  const top = packet.warning ? 239 : 320;
  const rowCount = Math.min(rows.length, 8);
  const referralsTop = top + 60 + Math.max(1, rowCount) * 21;
  const capacity = Math.floor((805 - referralsTop - 26) / 45);
  const includeContext = packet.items.length <= Math.floor((805 - referralsTop - 26) / 60);
  section("Active risk limits",rows.length,8,top);
  ["Limit", "Actual", "Threshold", "Status"].forEach((v,i) => label(v,[38,280,360,450][i]!,top+24,100,9,true,ink.textMuted));
  rows.slice(0,8).forEach((row,index) => {
    const y = top + 44 + index * 21;
    const v = limitValues(row);
    label(row.name || row.metricName,38,y,234);
    label(v.actual,280,y,74);
    label(v.threshold,360,y,80);
    label(row.status,450,y,110,10,true,row.status === "Breach" ? ink.down : ink.text);
    rect(30,y+6,535,0.5,ink.border);
  });
  if (!rows.length) label("No active limits.",38,top+46,520);
  section("Open PM escalations",packet.items.length,capacity,referralsTop);
  packet.items.slice(0,capacity).forEach((item,index) => {
    const y = referralsTop + 27 + index * (includeContext ? 60 : 45);
    label(item.date + "   /   " + (item.symbol || "Fund") + "   /   " + item.title,38,y,520,11,true);
    label((item.decidedBy ?? "PM") + "   /   " + item.decision,38,y+15,520);
    if (includeContext && item.note) label(item.note,38,y+30,520,9,false,ink.textMuted);
    rect(30,y+(includeContext ? 40 : 25),535,0.5,ink.border);
  });
  if (!packet.items.length) label("No open escalations.",38,referralsTop+27,520);
  label("COMMITTEE SUMMARY     /     See IC for full notes and limit details.",30,818,475,9,false,ink.textMuted);
  label("1 / 1",539,818,34,9,true);
  const bytes = atob(canvas.toDataURL("image/jpeg",0.95).split(",")[1]!);
  return page(Uint8Array.from(bytes, ch => ch.charCodeAt(0)),canvas.width,canvas.height);
}
