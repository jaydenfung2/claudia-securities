import { EmptyState } from "@shared/ui";
import "./pages.css";

export function SearchPage({ text }: { text: string }) {
  return (
    <div className="page" data-testid="search-page">
      <h2 className="page__heading">Search</h2>
      <EmptyState>No securities yet. Search arrives with the securities table.</EmptyState>
      <p className="muted">Searched: {text}</p>
    </div>
  );
}
