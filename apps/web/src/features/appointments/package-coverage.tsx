"use client";
import { useCallback } from "react";
import { useCommerce, useLoad, allPages, LoadState } from "@/features/sales/shared";
export function AppointmentPackageCoverage({
  entitlementIds,
  personId,
}: {
  entitlementIds: string[];
  personId: string;
}) {
  const { sales, unitId, can } = useCommerce();
  const ids = entitlementIds.join();
  const state = useLoad(
    useCallback(async () => {
      if (!ids || (!can("sales.read") && !can("applications.write"))) return [];
      const doses = await allPages((cursor) => sales.entitlements({ unitId, personId, cursor, limit: 100 }));
      return doses.filter((d) => ids.split(",").includes(d.id) && d.package);
    }, [sales, unitId, personId, ids, can]),
  );
  return (
    <div className="space-y-2">
      <LoadState state={state} />
      {state.data?.map((d) => (
        <p key={d.id} className="rounded border px-2 py-1 text-sm">
          {d.vaccineName}: Coberto pelo pacote · {d.package!.packageName}
        </p>
      ))}
    </div>
  );
}
