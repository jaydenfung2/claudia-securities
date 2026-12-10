import "./ui.css";

/** One line with what failed and a Retry button. Details on hover. */
export function ErrorState({
  message,
  details,
  onRetry,
}: {
  message: string;
  details?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="ui-state ui-state--error" role="alert" title={details}>
      <span>{message}</span>
      {onRetry && (
        <button type="button" className="ui-button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
