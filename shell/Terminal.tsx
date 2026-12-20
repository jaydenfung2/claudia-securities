import { useEffect } from "react";
import { openExternalUrl } from "@shared/platform";
import { useAuthStore } from "./auth/authStore";
import { useBookmarksStore } from "./commandBar/bookmarksStore";
import { CommandBar, type CommandBarProps } from "./commandBar/CommandBar";
import { useFeedbackStore } from "./feedbackStore";
import { StatusLine } from "./StatusLine";
import { Dock } from "./windows/Dock";
import { useGlobalKeys } from "./windows/shortcuts";
import { useUrlSync } from "./urlSync";
import { useRegistry } from "./registryContext";

const TOAST_NOTICE_MS = 4000;
const TOAST_ERROR_MS = 6000;

function ToastStack() {
  const toasts = useFeedbackStore((s) => s.toasts);
  const dismissToast = useFeedbackStore((s) => s.dismissToast);

  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((t) =>
      setTimeout(() => dismissToast(t.id), t.kind === "error" ? TOAST_ERROR_MS : TOAST_NOTICE_MS),
    );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [toasts, dismissToast]);

  if (toasts.length === 0) return null;
  return (
    <div className="toast-stack" aria-live="polite" aria-label="Notifications">
      {toasts.map((t) => (
        <div
          key={t.id}
          role={t.kind === "error" ? "alert" : "status"}
          className={t.kind === "error" ? "toast toast--error" : "toast"}
        >
          <span className="toast__msg">{t.message}</span>
          <button
            type="button"
            className="toast__close"
            aria-label="Dismiss notification"
            onClick={() => dismissToast(t.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** The signed-in terminal: command bar, tiling windows, status line, non-blocking toasts. */
export function Terminal(props: CommandBarProps) {
  const registry = useRegistry();
  const phase = useAuthStore((s) => s.phase);
  useGlobalKeys(registry);
  useUrlSync(registry);

  useEffect(() => {
    if (phase !== "ok") return;
    void useBookmarksStore.getState().loadBookmarks();
  }, [phase]);

  // Tauri webviews block target="_blank" popups; route external http(s) links to the system browser.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute("href") ?? "";
      if (!/^https?:\/\//i.test(href)) return;
      if (anchor.origin === window.location.origin) return;
      e.preventDefault();
      void openExternalUrl(href);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);

  return (
    <>
      <CommandBar {...props} />
      <Dock />
      <ToastStack />
      <StatusLine />
    </>
  );
}
