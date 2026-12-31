import "./ui.css";

/** One line with what failed, visible details when provided, and a Retry button. */
export function ErrorState({
  message,
  details,
  onRetry,
}: {
  message: string;
  details?: string;
  onRetry?: () => void;
}) {
  const showDetails = Boolean(details && details.trim() && details.trim() !== message.trim());
  return (
    <div className="ui-state ui-state--error" role="alert" title={details}>
      <div className="ui-state__body">
        <span>{message}</span>
        {showDetails && <span className="ui-state__details">{details}</span>}
      </div>
      {onRetry && (
        <button type="button" className="ui-button" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}
