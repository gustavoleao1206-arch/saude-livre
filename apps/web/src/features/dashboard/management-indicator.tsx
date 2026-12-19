import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { formatValue, indicatorHelp } from "./management-shared";

export type OpenDetail = (indicator: C.DashboardIndicator, trigger: HTMLElement) => void;
export function ManagementIndicator({
  indicator,
  compare,
  onDetail,
}: {
  indicator: C.DashboardIndicatorValue;
  compare: C.DashboardComparison;
  onDetail: OpenDetail;
}) {
  const label = C.DASHBOARD_INDICATOR_LABELS[indicator.key];
  const help = indicatorHelp[indicator.key];
  const change = indicator.variation === null ? null : Number(indicator.variation);
  const inverse = ["vaccine_cost", "expenses", "losses_cost"].includes(indicator.key);
  const reference = compare === "last_year" ? "o mesmo período do ano anterior" : "o período anterior";
  return (
    <Card className="min-w-0 shadow-sm">
      <CardContent className="flex h-full flex-col gap-3">
        <div>
          <h3 className="text-sm font-medium text-muted-foreground">{label}</h3>
          {help && <p className="mt-1 text-xs text-muted-foreground">{help}</p>}
        </div>
        <p className="break-words text-2xl font-semibold tracking-tight tabular-nums">
          {formatValue(indicator.current, indicator.kind)}
        </p>
        <p className="text-sm tabular-nums">
          {change === null
            ? "Sem comparação"
            : `${change > 0 ? "↑" : change < 0 ? "↓" : "→"} ${formatValue(Math.abs(change), "percent")} sobre ${reference}`}
          {change !== null && inverse && (
            <span className="mt-1 block text-xs">
              {change > 0
                ? "Aumento de custo — desfavorável"
                : change < 0
                  ? "Redução de custo — favorável"
                  : "Custo sem alteração"}
            </span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">Comparado: {formatValue(indicator.compared, indicator.kind)}</p>
        {C.DASHBOARD_BREAKDOWNS[indicator.key] && (
          <Button
            className="mt-auto h-auto min-h-9 w-full whitespace-normal text-left"
            variant="outline"
            onClick={(e) => onDetail(indicator.key, e.currentTarget)}
          >
            Detalhar {label}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
