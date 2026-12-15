"use client";
import Link from "next/link";
import { useCallback } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { SalePreview } from "./sale-preview";
import { allPages } from "@/features/purchases/shared";
import { fiscalSessionKey, useFiscal, useLoad, LoadState, Section, FiscalBadges, dateTime } from "./shared";
export function SaleFiscalSection({ sale }: { sale: C.Sale }) {
  const session = useSession();
  if (!session.permissions.includes("fiscal.read") && !session.networkPermissions.includes("fiscal.read")) return null;
  return <SaleNotes key={`${fiscalSessionKey(session)}:${sale.id}:${sale.version}`} sale={sale} />;
}
function SaleNotes({ sale }: { sale: C.Sale }) {
  const { api, session } = useFiscal();
  const timezone = session.units.find((u) => u.id === sale.unitId)?.timezone ?? "America/Maceio";
  const state = useLoad(
    useCallback(
      () => allPages((cursor) => api.documents({ unitId: sale.unitId, saleId: sale.id, cursor, limit: 100 })),
      [api, sale.id, sale.unitId],
    ),
  );
  const valid = state.data?.find((d) => d.status !== "cancelled");
  return (
    <Section title="Nota fiscal">
      <LoadState state={state} />
      <SalePreview sale={sale} onEmitted={state.reload} />
      {valid ? (
        <div className="space-y-3">
          <FiscalBadges document={valid} />
          <p>
            Número: {valid.number ?? "Ainda não disponível"} ·{" "}
            {valid.issuedAt ? dateTime(valid.issuedAt, timezone) : "Ainda não emitida"}
          </p>
          <Link className="underline" href={`/fiscal/${valid.id}`}>
            Ver detalhe da nota fiscal
          </Link>
        </div>
      ) : (
        !state.loading &&
        !state.error && (
          <>
            <p>Esta venda ainda não tem nota fiscal válida.</p>
          </>
        )
      )}
      <Button variant="outline" disabled={state.loading} onClick={state.reload}>
        Atualizar nota fiscal
      </Button>
      {state.data?.some((d) => d.status === "cancelled") && (
        <div className="space-y-2 text-sm text-muted-foreground">
          <h3 className="font-medium">Notas canceladas</h3>
          {state.data
            .filter((d) => d.status === "cancelled")
            .map((d) => (
              <p key={d.id}>
                <Link className="underline" href={`/fiscal/${d.id}`}>
                  Nota {d.number ?? "sem número"} · Cancelada
                </Link>{" "}
                · {d.cancelled ? dateTime(d.cancelled.at, timezone) : "Data não informada"}
              </p>
            ))}
        </div>
      )}
    </Section>
  );
}
