import type { AppointmentItem } from "@sl/contracts";
export function AppointmentPackageCoverage({ item }: { item: AppointmentItem }) {
  if (!item.package) return null;
  return <p className="rounded border px-2 py-1 text-sm">Coberto pelo pacote · {item.package.packageName}</p>;
}
