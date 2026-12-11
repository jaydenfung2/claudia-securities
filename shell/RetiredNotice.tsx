/** Full-page notice shown instead of the terminal in a browser that is not running the bundled app. */
export function RetiredNotice() {
  return (
    <div className="app">
      <div className="retired-notice" role="status">
        <p>The terminal now runs in the Claudia Securities app. Install the latest app to keep using it.</p>
      </div>
    </div>
  );
}
