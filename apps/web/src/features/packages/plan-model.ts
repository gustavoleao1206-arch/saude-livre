import * as C from "@sl/contracts";
import { z } from "zod";
import { parseBrazilianMoney } from "@/features/purchases/money";

export const planSchema = z.object({
  name: z.string().max(120),
  description: z.string().max(500),
  min: z.string().max(12),
  max: z.string().max(12),
  months: z.string().max(12),
  limited: z.boolean(),
  units: z.array(z.uuid()).max(C.PACKAGE_UNITS_MAX),
  items: z
    .array(z.object({ id: z.uuid(), count: z.string().max(12), interval: z.string().max(12) }))
    .max(C.PACKAGE_ITEMS_MAX),
  mode: z.enum(["price", "discount"]),
  amount: z.string().max(24),
  step: z.number().int().min(0).max(3),
});
export type Plan = z.infer<typeof planSchema>;
export type PlanLine = Plan["items"][number];
export function emptyPlan(source?: C.VaccinePackage): Plan {
  return {
    name: source ? ("Cópia de " + source.name).slice(0, 120) : "",
    description: source?.description ?? "",
    min: String(source?.ageFromMonths ?? ""),
    max: String(source?.ageToMonths ?? ""),
    months: String(source?.current.usageMonths ?? 12),
    limited: !!source?.current.usageMonths,
    units: source?.current.units.map((u) => u.id) ?? [],
    items:
      source?.current.items.map((i) => ({
        id: i.vaccineId,
        count: String(i.doses),
        interval: String(i.intervalDays ?? ""),
      })) ?? [],
    amount: "",
    mode: "price",
    step: 0,
  };
}
function integer(value: string) {
  return value === "" ? null : /^\d+$/.test(value) ? Number(value) : NaN;
}
export function planPayload(p: Plan) {
  return {
    name: p.name.trim(),
    description: p.description.trim() || null,
    ageFromMonths: integer(p.min),
    ageToMonths: integer(p.max),
    usageMonths: p.limited ? (integer(p.months) ?? 0) : null,
    unitIds: p.units,
    items: p.items.map((l) => ({
      vaccineId: l.id,
      doses: integer(l.count) ?? 0,
      intervalDays: Number(l.count) > 1 ? integer(l.interval) : null,
    })),
  };
}
export function planIssues(p: Plan) {
  const result = C.VaccinePackageCreateRequestSchema.safeParse(planPayload(p));
  if (result.success) return [];
  return result.error.issues.map((i) => {
    const key = String(i.path[0]);
    const step = key === "items" ? 1 : ["unitIds", "usageMonths"].includes(key) ? 2 : 0;
    return {
      step,
      field: key,
      message:
        key === "items" && i.path.length > 1 ? "Vacina " + (Number(i.path[1]) + 1) + " · " + i.message : i.message,
    };
  });
}
export function ageLabel(raw: string) {
  const n = integer(raw);
  if (n === null) return "Sem limite";
  if (!Number.isSafeInteger(n) || n > C.PACKAGE_AGE_MAX_MONTHS) return "Idade inválida";
  const y = Math.floor(n / 12),
    m = n % 12;
  return [y ? y + (y === 1 ? " ano" : " anos") : "", m || !y ? m + (m === 1 ? " mês" : " meses") : ""]
    .filter(Boolean)
    .join(" e ");
}
export function rearrange<T>(lines: T[], from: number, to: number) {
  const result = [...lines];
  if (from < 0 || from >= lines.length || to < 0 || to >= lines.length) return lines;
  result.splice(to, 0, ...result.splice(from, 1));
  return result;
}
const round = (num: bigint, den: bigint) => (num + den / 2n) / den;
const percent = (n: bigint, d: bigint) => (d > 0n ? (n < 0n ? -1n : 1n) * round((n < 0n ? -n : n) * 10000n, d) : null);
export function simulate(p: Plan, vaccines: C.PackageOfferBook["vaccines"]) {
  const refs = new Map(vaccines.map((v) => [v.id, v]));
  const lines = p.items.map((line) => {
    const v = refs.get(line.id);
    const count = integer(line.count);
    const qty = count && count > 0 && count <= C.PACKAGE_DOSES_MAX ? count : 0;
    return {
      v,
      qty,
      line,
      subtotal: !qty || !v?.price ? null : C.moneyToCents(v.price) * BigInt(qty),
      costTicks: !qty || !v?.cost ? null : C.unitPriceToTicks(v.cost) * BigInt(qty),
    };
  });
  const doses = lines.reduce((sum, l) => sum + l.qty, 0);
  const loose =
    lines.length && lines.every((i) => i.subtotal !== null) ? lines.reduce((sum, i) => sum + i.subtotal!, 0n) : null;
  const cost =
    lines.length && lines.every((i) => i.costTicks !== null)
      ? round(
          lines.reduce((sum, i) => sum + i.costTicks!, 0n),
          100n,
        )
      : null;
  let amount: bigint | null = null,
    issue = "";
  if (p.amount.trim()) {
    try {
      const n = C.moneyToCents(parseBrazilianMoney(p.amount));
      if (p.mode === "price") {
        if (n <= 0n) issue = "Informe um preço maior que zero.";
        else amount = n;
      } else if (n >= 10000n) issue = "O desconto deve ficar entre 0 e 99,99%.";
      else if (loose === null || loose <= 0n) issue = "Para simular o desconto, confira os preços avulsos.";
      else {
        amount = loose - round(loose * n, 10000n);
        if (amount <= 0n) {
          amount = null;
          issue = "O desconto deve preservar um preço positivo.";
        }
      }
    } catch {
      issue = "Use um valor como 120,50, com até duas casas decimais.";
    }
  }
  const difference = loose !== null && amount !== null ? loose - amount : null;
  const margin = cost !== null && amount !== null ? amount - cost : null;
  const shares =
    amount !== null && loose !== null && loose > 0n
      ? C.allocateLargestRemainder(
          amount,
          lines.flatMap((l) => Array<bigint>(l.qty).fill(C.moneyToCents(l.v!.price!))),
        )
      : [];
  return {
    doses,
    lines,
    amount,
    loose,
    cost,
    issue,
    shares,
    margin,
    difference,
    percent: loose && difference !== null ? percent(difference, loose) : null,
    marginPercent: amount && margin !== null ? percent(margin, amount) : null,
  };
}
export type Simulation = ReturnType<typeof simulate>;
export function percentLabel(n: bigint | null) {
  if (n === null) return "—";
  const mag = n < 0n ? -n : n;
  return (n < 0n ? "−" : "") + String(mag / 100n) + (mag % 100n ? "," + String(mag % 100n).padStart(2, "0") : "") + "%";
}
export function currency(n: bigint | null) {
  if (n === null) return "A definir";
  const mag = n < 0n ? -n : n;
  return (n < 0n ? "−" : "") + "R$ " + (mag / 100n).toLocaleString("pt-BR") + "," + String(mag % 100n).padStart(2, "0");
}
