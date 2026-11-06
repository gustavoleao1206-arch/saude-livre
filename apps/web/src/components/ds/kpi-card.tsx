import { ArrowUpRight, ArrowDownRight, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
export function KpiCard({
  label,
  value,
  change,
  icon: Icon,
  inverse = false,
}: {
  label: string;
  value: string;
  change: number;
  icon: LucideIcon;
  inverse?: boolean;
}) {
  const good = inverse ? change <= 0 : change >= 0;
  return (
    <Card className="shadow-sm">
      <CardContent>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
          <span className="rounded-lg bg-secondary p-2 text-secondary-foreground">
            <Icon className="size-4" />
          </span>
        </div>
        <p className="mt-3 text-[28px] font-semibold tracking-tight tabular-nums">{value}</p>
        <div className="mt-3 flex flex-wrap items-center gap-1 text-xs">
          <span
            className={`inline-flex items-center font-medium tabular-nums ${good ? "text-success" : "text-warning"}`}
          >
            {change >= 0 ? <ArrowUpRight className="size-3.5" /> : <ArrowDownRight className="size-3.5" />}
            {Math.abs(change).toLocaleString("pt-BR")}%
          </span>
          <span className="text-muted-foreground">em relação ao período anterior</span>
        </div>
      </CardContent>
    </Card>
  );
}
