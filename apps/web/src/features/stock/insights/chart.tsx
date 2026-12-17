"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis, Tooltip, Legend } from "recharts";
import { ChartCard } from "@/components/ds/chart-card";
import { ChartContainer } from "@/components/ui/chart";
import { Table } from "../shared";
import { cell, focus, integer, type CellType } from "./common";

export type ChartRow = { id: string; label: string; href: string; values: Record<string, string | number | null> };
export type Column = { key: string; label: string; type?: CellType; estimate?: boolean };
export type Series = Column & { color?: string };
const colors = ["var(--primary)", "var(--info)", "var(--success)"];
export function DataChart({
  title,
  description,
  summary,
  rows,
  series,
  columns = series,
  empty = "Sem dados nesta seleção.",
  rowLabel = "Mês",
}: {
  title: string;
  description?: string;
  summary?: string;
  rows: ChartRow[];
  series: Series[];
  columns?: Column[];
  empty?: string;
  rowLabel?: string;
}) {
  const router = useRouter();
  const axes = [...new Set(series.map((s) => (s.type === "money" ? "money" : "quantity")))];
  const data = rows.map((r) => ({
    label: r.label,
    ...Object.fromEntries(series.map((s) => [s.key, r.values[s.key] == null ? null : Number(r.values[s.key])])),
  }));
  const valueLabel = (value: string | number | null | undefined, col: Column) =>
    `${col.estimate && value != null ? "≈ " : ""}${cell(value, col.type)}`;
  return (
    <ChartCard title={title} description={description}>
      {!rows.length ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{empty}</p>
      ) : (
        <div className="grid min-w-0 gap-5 xl:grid-cols-2">
          <div
            role="img"
            aria-label={`${title}${summary ? `, ${summary}` : ""}. ${series.map((s) => s.label).join(", ")}. Valores na tabela.`}
            className="min-w-0"
          >
            <ChartContainer
              config={Object.fromEntries(series.map((s) => [s.key, { label: s.label }]))}
              className="h-72 w-full"
            >
              <BarChart data={data} accessibilityLayer={false} margin={{ top: 12, right: 4, left: 0, bottom: 10 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tick={rowLabel === "Mês" ? { fontSize: 11 } : false} />
                {axes.map((axis, i) => (
                  <YAxis
                    key={axis}
                    yAxisId={axis}
                    orientation={i ? "right" : "left"}
                    width={56}
                    allowDecimals={axis === "money" || series.some((s) => s.type === "percent")}
                    tickFormatter={(v: number) =>
                      `${series.every((s) => s.estimate) ? "≈ " : ""}${axis === "money" ? "R$ " : ""}${integer(v)}${series.some((s) => s.type === "percent") ? "%" : ""}`
                    }
                  />
                ))}
                <Tooltip
                  content={({ active, payload }) => {
                    const label = payload?.[0]?.payload?.label as string | undefined;
                    const row = rows.find((r) => r.label === label);
                    return active && row ? (
                      <div className="max-w-72 rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
                        <p className="font-medium">{row.label}</p>
                        {series.map((s) => (
                          <p key={s.key}>
                            {s.label}: {valueLabel(row.values[s.key], s)}
                          </p>
                        ))}
                      </div>
                    ) : null;
                  }}
                />
                <Legend
                  wrapperStyle={{ color: "var(--foreground)" }}
                  formatter={(value) => <span className="text-foreground">{value}</span>}
                />
                {series.map((s, i) => (
                  <Bar
                    key={s.key}
                    dataKey={s.key}
                    name={s.label}
                    yAxisId={s.type === "money" ? "money" : "quantity"}
                    fill={s.color ?? colors[i % colors.length]}
                    radius={[3, 3, 0, 0]}
                    isAnimationActive={false}
                    cursor="pointer"
                    onClick={(_, index) => {
                      if (rows[index]) router.push(rows[index].href);
                    }}
                  />
                ))}
              </BarChart>
            </ChartContainer>
          </div>
          <div className="min-w-0">
            <Table caption={title} labels={[rowLabel, ...columns.map((c) => c.label)]}>
              {rows.map((row) => (
                <tr
                  key={row.id}
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={(e) => {
                    if (!(e.target as HTMLElement).closest("a")) router.push(row.href);
                  }}
                >
                  <th scope="row" className="border-b p-3 font-medium">
                    <Link href={row.href} className={`inline-block rounded py-2 underline underline-offset-4 ${focus}`}>
                      {row.label}
                    </Link>
                  </th>
                  {columns.map((col) => (
                    <td key={col.key} className="tabular-nums">
                      {valueLabel(row.values[col.key], col)}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          </div>
        </div>
      )}
    </ChartCard>
  );
}
