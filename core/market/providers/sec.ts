import { ProviderError } from "./types";

const BASE = "https://data.sec.gov";
const WWW_BASE = "https://www.sec.gov";
const MAX_IN_FLIGHT = 5;
const REPORT_FILE_RE = /^R\d+\.htm$/i;

export interface SecEdgarOptions {
  fetch: typeof fetch;
  /** Sent as User-Agent, naming the person responsible (SEC fair-access policy). */
  userAgent: string;
}

/** A companyconcept fact. Only the fields the reduction reads. */
export interface SecFact {
  start?: string;
  end: string;
  val: number;
  accn?: string;
  fy?: number | null;
  fp?: string | null;
  form?: string;
  filed?: string;
  frame?: string;
}

export interface SecConcept {
  taxonomy?: string;
  tag?: string;
  entityName?: string;
  units?: Record<string, SecFact[]>;
}

/** Columnar `filings.recent` block of a submissions document. */
export interface SecSubmissions {
  name?: string;
  sic?: string;
  sicDescription?: string;
  fiscalYearEnd?: string;
  filings?: {
    recent?: {
      accessionNumber?: string[];
      filingDate?: string[];
      reportDate?: string[];
      form?: string[];
      primaryDocument?: string[];
      primaryDocDescription?: string[];
    };
  };
}

/** Minimal data.sec.gov client: at most 5 requests in flight, errors never carry response text. */
export class SecEdgar {
  private readonly fetchFn: typeof fetch;
  private readonly userAgent: string;
  private active = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(opts: SecEdgarOptions) {
    this.fetchFn = opts.fetch;
    this.userAgent = opts.userAgent;
  }

  /** https://data.sec.gov/submissions/CIK##########.json */
  submissions(cik: string): Promise<SecSubmissions> {
    return this.get<SecSubmissions>(`/submissions/CIK${cik}.json`).then((v) => {
      if (v === null) throw new ProviderError("failed", "SEC request failed.");
      return v;
    });
  }

  /** companyconcept for one tag; null when the company never reported it (404). */
  concept(cik: string, taxonomy: string, tag: string): Promise<SecConcept | null> {
    return this.get<SecConcept>(`/api/xbrl/companyconcept/CIK${cik}/${taxonomy}/${tag}.json`);
  }

  /** Fetches raw text (XML/HTML) from www.sec.gov, sharing the MAX_IN_FLIGHT queue; null on 404. */
  async wwwGetText(path: string): Promise<string | null> {
    await this.slot();
    try {
      let res: Response;
      try {
        res = await this.fetchFn(WWW_BASE + path, {
          headers: {
            "User-Agent": this.userAgent,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        });
      } catch {
        throw new ProviderError("failed", "SEC request failed.");
      }
      if (res.status === 404) return null;
      if (!res.ok) throw new ProviderError("failed", `SEC request failed (HTTP ${res.status}).`);
      try {
        return await res.text();
      } catch {
        throw new ProviderError("failed", "SEC returned an unreadable answer.");
      }
    } finally {
      this.release();
    }
  }

  /** https://www.sec.gov/Archives/edgar/data/{cikNum}/{accNoDash}/FilingSummary.xml */
  filingSummary(cik: string, accession: string): Promise<string | null> {
    const cikNum = Number(cik);
    const accNoDash = accession.replaceAll("-", "");
    if (!Number.isFinite(cikNum) || cikNum <= 0 || !/^\d+$/.test(accNoDash)) {
      return Promise.reject(new ProviderError("failed", "Invalid SEC filing identifier."));
    }
    return this.wwwGetText(`/Archives/edgar/data/${cikNum}/${accNoDash}/FilingSummary.xml`);
  }

  /** https://www.sec.gov/Archives/edgar/data/{cikNum}/{accNoDash}/{htmlFile} (validates R*.htm). */
  filingReport(cik: string, accession: string, htmlFile: string): Promise<string | null> {
    const cikNum = Number(cik);
    const accNoDash = accession.replaceAll("-", "");
    if (!Number.isFinite(cikNum) || cikNum <= 0 || !/^\d+$/.test(accNoDash)) {
      return Promise.reject(new ProviderError("failed", "Invalid SEC filing identifier."));
    }
    if (!REPORT_FILE_RE.test(htmlFile)) {
      return Promise.reject(new ProviderError("failed", "Invalid SEC report filename."));
    }
    return this.wwwGetText(`/Archives/edgar/data/${cikNum}/${accNoDash}/${htmlFile}`);
  }

  private async slot(): Promise<void> {
    if (this.active < MAX_IN_FLIGHT) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next(); // the slot passes straight to the next waiter
    else this.active--;
  }

  private async get<T>(path: string): Promise<T | null> {
    await this.slot();
    try {
      let res: Response;
      try {
        res = await this.fetchFn(BASE + path, { headers: { "User-Agent": this.userAgent, Accept: "application/json" } });
      } catch {
        throw new ProviderError("failed", "SEC request failed.");
      }
      if (res.status === 404) return null;
      if (!res.ok) throw new ProviderError("failed", `SEC request failed (HTTP ${res.status}).`);
      try {
        return (await res.json()) as T;
      } catch {
        throw new ProviderError("failed", "SEC returned an unreadable answer.");
      }
    } finally {
      this.release();
    }
  }
}
