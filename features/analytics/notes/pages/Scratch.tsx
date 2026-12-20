import { useEffect, useMemo, useRef, useState } from "react";
import { api, errorText, useConnectivityStore } from "@shared/api";
import { noPermissionText, useHasRole } from "@shared/auth";
import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { formatTimestamp } from "@shared/format";
import { hasIndexedDb, kvGet, kvSet } from "@shared/local/db";
import { Button, FormMessage, useSetSubpage, useWindowStatus } from "@shared/ui";
import { countCharsAndWords, SCRATCH_KV_KEY } from "../notesLib";
import type { NoteDoc, ScratchState } from "../types";
import "../notes.css";

const EMPTY_SCRATCH: ScratchState = { title: "", body: "", updatedAt: null };

export default function Scratch({ ticker }: FeaturePageProps) {
  const canWrite = useHasRole("research");
  const online = useConnectivityStore((s) => s.online);
  const setSubpage = useSetSubpage();

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [promoting, setPromoting] = useState(false);
  const [msg, setMsg] = useState<{ kind: "success" | "error" | "info"; text: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!hasIndexedDb()) {
      setLoaded(true);
      setSaveErr("IndexedDB is unavailable in this environment. Changes stay in memory only.");
      return;
    }
    kvGet<ScratchState | string>(SCRATCH_KV_KEY)
      .then((val) => {
        if (cancelled) return;
        if (typeof val === "string") {
          setBody(val);
        } else if (val && typeof val === "object") {
          setTitle(typeof val.title === "string" ? val.title : "");
          setBody(typeof val.body === "string" ? val.body : "");
          setSavedAt(typeof val.updatedAt === "string" ? val.updatedAt : null);
        }
        setLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setSaveErr("Could not read local scratchpad from IndexedDB.");
        setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Debounced autosave to IndexedDB kv store
  useEffect(() => {
    if (!loaded || !hasIndexedDb()) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      const now = new Date().toISOString();
      const payload: ScratchState = { title, body, updatedAt: now };
      kvSet(SCRATCH_KV_KEY, payload)
        .then(() => {
          setSavedAt(now);
          setSaveErr(null);
        })
        .catch(() => {
          setSaveErr("Failed to save local scratchpad.");
        });
    }, 250);
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [title, body, loaded]);

  const counts = useMemo(() => countCharsAndWords(body), [body]);

  useWindowStatus({
    source: "Local IndexedDB scratchpad (notes:scratch)",
    rows: counts.words,
    updatedAt: savedAt,
    stale: false,
  });

  const clearScratch = async () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const now = new Date().toISOString();
    setTitle("");
    setBody("");
    setConfirmClear(false);
    setMsg({ kind: "info", text: "Local scratchpad cleared." });
    if (hasIndexedDb()) {
      try {
        await kvSet(SCRATCH_KV_KEY, { ...EMPTY_SCRATCH, updatedAt: now });
        setSavedAt(now);
      } catch {
        setSaveErr("Could not clear local storage.");
      }
    }
  };

  const promoteToTeamNote = async () => {
    if (!online || !canWrite) return;
    const finalTitle = title.trim() || `Scratch note (${counts.words} words)`;
    if (!body.trim() && !title.trim()) {
      setMsg({ kind: "error", text: "Write something before promoting to a team note." });
      return;
    }
    setPromoting(true);
    setMsg(null);
    try {
      const symbols = ticker ? [ticker.trim().toUpperCase()] : [];
      const res = await api.post<{ doc: NoteDoc }>("/api/notes/docs", {
        title: finalTitle,
        body,
        folder: "scratch",
        tags: ["from-scratch"],
        symbols,
        pinned: false,
      });
      setMsg({
        kind: "success",
        text: `Promoted "${res.doc.title}" to shared team notes (v${res.doc.version}).`,
      });
    } catch (e) {
      setMsg({ kind: "error", text: errorText(e) });
    } finally {
      setPromoting(false);
    }
  };

  return (
    <div className="nt-root">
      <div className="rs-head">
        <div>
          <h2 className="rs-head__title">Local Scratchpad</h2>
          <span className="rs-head__sub">
            Stored on this device only (IndexedDB <code>notes:scratch</code>). Works offline and never syncs until promoted.
          </span>
        </div>
        <div className="rs-actions">
          <Button onClick={() => setSubpage("")}>Workspace</Button>
          <Button onClick={() => setSubpage("ALL")}>All Terminal Notes</Button>
        </div>
      </div>

      {saveErr ? <FormMessage kind="error">{saveErr}</FormMessage> : null}

      <div className="nt-editor__head">
        <input
          type="text"
          className="nt-title-input"
          aria-label="Scratchpad title"
          placeholder="Optional title (used when promoting)"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <Button
          primary
          disabled={!online || !canWrite || promoting || (!title.trim() && !body.trim())}
          title={
            !online
              ? "Offline: reconnect to promote to team notes."
              : !canWrite
                ? noPermissionText("research")
                : "Create a shared team note from this scratchpad"
          }
          onClick={() => void promoteToTeamNote()}
        >
          {promoting ? "Promoting…" : "Promote to Team Note"}
        </Button>
        {confirmClear ? (
          <span className="rs-actions">
            <Button onClick={() => void clearScratch()}>Confirm Clear</Button>
            <Button onClick={() => setConfirmClear(false)}>Cancel</Button>
          </span>
        ) : (
          <Button disabled={!title && !body} onClick={() => setConfirmClear(true)}>
            Clear
          </Button>
        )}
      </div>

      {!online ? (
        <div className="nt-banner">
          <span>Offline — local autosave keeps working. Team promotion re-enables when back online.</span>
        </div>
      ) : !canWrite ? (
        <div className="nt-banner">
          <span>Local scratchpad is yours to edit. Team note promotion requires more access: {noPermissionText("research")}</span>
        </div>
      ) : null}

      {msg ? <FormMessage kind={msg.kind}>{msg.text}</FormMessage> : null}

      <textarea
        className="nt-textarea"
        aria-label="Local scratchpad body"
        placeholder="Jot down quick desk notes, trade ideas, meeting bullets… autosaves locally."
        value={body}
        onChange={(e) => setBody(e.target.value)}
      />

      <div className="nt-foot">
        <span>
          {counts.words.toLocaleString("en-GB")} words · {counts.chars.toLocaleString("en-GB")} chars
        </span>
        <span>
          {savedAt ? `Autosaved ${formatTimestamp(savedAt)}` : loaded ? "Ready (not yet saved)" : "Loading local copy…"}
        </span>
      </div>
    </div>
  );
}
