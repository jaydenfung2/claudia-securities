import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { PositionsList } from "./PositionsList";
import { TickerView } from "./TickerView";

export default function Holdings({ ticker, options }: FeaturePageProps) {
  if (ticker) return <TickerView ticker={ticker} />;
  return <PositionsList closed={false} sort={options["sort"]} emptyText="No holdings yet. Book a trade with TRADE." />;
}
