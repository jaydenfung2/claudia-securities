import type { FeaturePageProps } from "@shared/feature/defineFeature";
import { PositionsList } from "./PositionsList";
import { TickerView } from "./TickerView";

export default function Closed({ ticker, options }: FeaturePageProps) {
  if (ticker) return <TickerView ticker={ticker} />;
  return <PositionsList closed sort={options["sort"]} emptyText="No closed positions yet." />;
}
