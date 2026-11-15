"use client";
import { ProblemError } from "@/lib/api/problem";
import { formatMoney } from "@/features/purchases/money";
export async function withConflict<T>(operation: Promise<T>, reload: () => void) {
  try {
    return await operation;
  } catch (error) {
    if (error instanceof ProblemError && error.code === "resource.version_conflict") reload();
    throw error;
  }
}
export function SignedMoney({ value }: { value: string }) {
  return (
    <span>
      {value.startsWith("-") ? "−" : "+"} {formatMoney(value.replace(/^-/, ""))} ·{" "}
      {value.startsWith("-") ? "saída / débito" : "entrada / crédito"}
    </span>
  );
}
export function unitToday(timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}
