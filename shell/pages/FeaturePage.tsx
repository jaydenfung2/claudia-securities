import { Component, lazy, Suspense, useMemo, useState, type ComponentType, type ReactNode } from "react";
import { ROLES, type FeatureManifest, type FeaturePageProps } from "@shared/feature/defineFeature";
import { EmptyState, ErrorState, LoadingRows } from "@shared/ui";
import { useAuthStore } from "@shell/auth/authStore";
import { useRegistry } from "@shell/registryContext";
import "./pages.css";

type PageComponent = ComponentType<FeaturePageProps>;

/** One lazy component per manifest sub-page, so re-renders do not reload it. */
const lazyCache = new WeakMap<FeatureManifest, Map<string, PageComponent>>();

function pageFor(manifest: FeatureManifest, subpage: string): PageComponent | null {
  const def = manifest.subpages[subpage];
  if (!def) return null;
  let perManifest = lazyCache.get(manifest);
  if (!perManifest) lazyCache.set(manifest, (perManifest = new Map()));
  let page = perManifest.get(subpage);
  if (!page) perManifest.set(subpage, (page = lazy(def.page)));
  return page;
}

export function roleAllows(userRole: (typeof ROLES)[number] | undefined, needed: (typeof ROLES)[number]): boolean {
  if (!userRole) return false;
  return ROLES.indexOf(userRole) >= ROLES.indexOf(needed);
}

interface BoundaryProps {
  children: ReactNode;
  onRetry: () => void;
}
class PageBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <ErrorState
          message="This page failed to load."
          details={this.state.error.message}
          onRetry={() => {
            this.setState({ error: null });
            this.props.onRetry();
          }}
        />
      );
    }
    return this.props.children;
  }
}

export function FeaturePage({
  command,
  subpage,
  options,
  ticker,
}: {
  command: string;
  subpage: string;
  options: Record<string, string>;
  ticker: string | null;
}) {
  const manifest = useRegistry().resolve(command);
  const role = useAuthStore((s) => s.user?.role);
  const [attempt, setAttempt] = useState(0);
  const Page = useMemo(() => (manifest ? pageFor(manifest, subpage) : null), [manifest, subpage]);

  if (!manifest) return <EmptyState>{command} is not available.</EmptyState>;
  if (!roleAllows(role, manifest.minRole)) {
    return <div className="page"><p>Your role cannot do this. Needs {manifest.minRole}.</p></div>;
  }
  if (!Page) return <EmptyState>{command} has no sub-page {subpage}. Type {command} to see the pages.</EmptyState>;
  return (
    <PageBoundary key={attempt} onRetry={() => setAttempt((n) => n + 1)}>
      <Suspense fallback={<LoadingRows />}>
        <Page ticker={ticker} subpage={subpage} options={options} />
      </Suspense>
    </PageBoundary>
  );
}
