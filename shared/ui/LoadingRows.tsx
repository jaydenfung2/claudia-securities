import "./ui.css";

/** Grey placeholder rows shown while a page loads. Never a spinner. */
export function LoadingRows({ rows = 8 }: { rows?: number }) {
  return (
    <div className="ui-loading-rows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="ui-loading-row" style={{ width: `${100 - ((i * 7) % 30)}%` }} />
      ))}
    </div>
  );
}
