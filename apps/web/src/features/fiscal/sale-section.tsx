"use client";
import Link from "next/link";
import { useCallback, useRef, useState } from "react";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { allPages } from "@/features/purchases/shared";
import {
  fiscalSessionKey,
  useFiscal,
  useLoad,
  LoadState,
  Section,
  SupplyError,
  FiscalBadges,
  Result,
  dateTime,
} from "./shared";
export function SaleFiscalSection({ sale }: { sale: C.Sale }) {
  const session = useSession();
  if (!session.permissions.includes("fiscal.read")) return null;
  return <SaleNotes key={`${fiscalSessionKey(session)}:${sale.id}:${sale.version}`} sale={sale} />;
}
function SaleNotes({ sale }: { sale: C.Sale }) {
  const { api, canWriteAt, session } = useFiscal();
  const canWrite = canWriteAt(sale.unitId);
  const timezone = session.units.find((u) => u.id === sale.unitId)?.timezone ?? "America/Maceio";
  const state = useLoad(
    useCallback(
      () => allPages((cursor) => api.documents({ unitId: sale.unitId, saleId: sale.id, cursor, limit: 100 })),
      [api, sale.id, sale.unitId],
    ),
  );
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const latch = useRef(false);
  const [message, setMessage] = useState("");
  const valid = state.data?.find((d) => d.status !== "cancelled");
  async function enqueue() {
    if (latch.current) return;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    setMessage("");
    try {
      await api.enqueue({ saleId: sale.id });
      setMessage("Nota adicionada à fila de emissão.");
      state.reload();
    } catch (e) {
      setError(e);
    } finally {
      latch.current = false;
      setBusy(false);
    }
  }
  return (
    <Section title="Nota fiscal">
      {error instanceof ProblemError && error.code === "fiscal.not_configured" ? (
        <p role="alert" className="text-sm text-danger">
          A emissão está desligada para o CNPJ desta venda
        </p>
      ) : (
        <SupplyError error={error} />
      )}
      <LoadState state={state} />
      <Result focusKey={message}>{message}</Result>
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
            {canWrite && sale.paymentStatus === "paid" && (
              <Button disabled={busy} onClick={() => void enqueue()}>
                Emitir nota
              </Button>
            )}
          </>
        )
      )}
      <Button variant="outline" disabled={state.loading || busy} onClick={state.reload}>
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
