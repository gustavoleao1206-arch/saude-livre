"use client";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { useCommerce, useLoad, LoadState, allPages } from "@/features/sales/shared";
import { usePackages } from "./shared";
import { PackageStatementContent } from "./statement";
import "@/features/sales/print.css";
export function PackageStatementPrintPage({ personId }: { personId: string }) {
  const { can, unitId } = useCommerce();
  return can("sales.read") || can("applications.write") ? (
    <PrintStatement key={`${personId}:${unitId}`} personId={personId} />
  ) : (
    <p>Você não tem acesso a esta área.</p>
  );
}
function PrintStatement({ personId }: { personId: string }) {
  const api = usePackages();
  const { patients, sales, can, unitId } = useCommerce();
  const [printing, setPrinting] = useState(false);
  const state = useLoad(
    useCallback(async () => {
      const [statement, name] = await Promise.all([
        api.statement(personId, unitId),
        can("patients.read")
          ? patients.get(personId).then((p) => p.displayName)
          : allPages((cursor) => sales.entitlements({ unitId, personId, cursor, limit: 100 })).then(
              (doses) =>
                doses.find((d) => d.beneficiary?.personId === personId)?.beneficiary?.name ??
                "Pessoa sem doses nesta unidade",
            ),
      ]);
      return { statement, name };
    }, [api, patients, sales, can, unitId, personId]),
  );
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add("commerce-printing");
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    const timer = window.setTimeout(() => window.print(), 100);
    return () => {
      clearTimeout(timer);
      document.body.classList.remove("commerce-printing");
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);
  const content = state.data && (
    <article className="space-y-4">
      <h1 className="text-2xl font-semibold">Extrato de pacotes</h1>
      <p>{state.data.name}</p>
      <PackageStatementContent items={state.data.statement.items} personId={personId} print />
      <p>Este documento não é nota fiscal</p>
    </article>
  );
  return (
    <div className="min-w-0 space-y-4">
      <LoadState state={state} />
      {content && (
        <>
          <Button onClick={() => setPrinting(true)}>Imprimir extrato</Button>
          {content}
          {printing && createPortal(<div className="commerce-receipt">{content}</div>, document.body)}
        </>
      )}
    </div>
  );
}
