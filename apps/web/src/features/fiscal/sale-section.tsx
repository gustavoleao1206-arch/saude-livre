"use client";
import Link from "next/link";
import { useCallback, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { SalePreview } from "./sale-preview";
import { allPages, SupplyBadge } from "@/features/purchases/shared";
import { formatDate } from "@/lib/format";
import {
  fiscalSessionKey,
  useFiscal,
  useLoad,
  LoadState,
  Section,
  FiscalBadges,
  dateTime,
  formatMoney,
} from "./shared";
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
  // Só a venda com pacote pode ter a nota em cada dose (ADR-0055 §4).
  const withPackage = sale.items.some((i) => i.itemKind === "package");
  const notes = useLoad(
    useCallback(() => (withPackage ? api.saleNotes(sale.id) : Promise.resolve(null)), [api, sale.id, withPackage]),
  );
  // Até saber qual é o caso, a prévia da venda inteira não aparece.
  const ready = !withPackage || !!notes.data;
  const byDose = notes.data?.timing === "application" ? notes.data : null;
  const reload = () => {
    state.reload();
    notes.reload();
  };
  const valid = state.data?.find((d) => d.status !== "cancelled" && !d.dose);
  return (
    <Section title="Nota fiscal">
      <LoadState state={state} />
      {withPackage && <LoadState state={notes} />}
      {ready && !byDose && <SalePreview sale={sale} onEmitted={reload} />}
      {byDose ? (
        <DoseNotes sale={sale} notes={byDose} onEmitted={reload} />
      ) : valid ? (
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
      <Button variant="outline" disabled={state.loading || notes.loading} onClick={reload}>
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
                </Link>
                {d.dose && ` · Dose: ${d.dose.vaccine}`} ·{" "}
                {d.cancelled ? dateTime(d.cancelled.at, timezone) : "Data não informada"}
              </p>
            ))}
        </div>
      )}
    </Section>
  );
}

/** A nota do pacote em cada dose: o que não é pacote numa nota, e uma nota por dose aplicada. */
function DoseNotes({ sale, notes, onEmitted }: { sale: C.Sale; notes: C.FiscalSaleNotes; onEmitted: () => void }) {
  const waiting = notes.waitingDoses;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Nesta venda, o pacote tem uma nota em cada dose aplicada.</p>
      {(notes.note || notes.doses.length > 0) && (
        <ul className="space-y-3">
          {notes.note && (
            <NoteRow
              title="Itens fora do pacote"
              amount={notes.note.amount}
              note={notes.note}
              preview={<SalePreview sale={sale} onEmitted={onEmitted} />}
            />
          )}
          {notes.doses.map((dose) => {
            const label = `${dose.vaccine}, ${dose.appliedOn ? formatDate(dose.appliedOn) : "estornada"}`;
            return (
              <NoteRow
                key={dose.entitlementId}
                title={`${dose.vaccine} · ${dose.appliedOn ? `aplicada em ${formatDate(dose.appliedOn)}` : "aplicação estornada"}`}
                amount={dose.amount}
                note={dose}
                label={label}
                preview={
                  dose.appliedOn && (
                    <SalePreview
                      sale={sale}
                      dose={{ entitlementId: dose.entitlementId, label }}
                      onEmitted={onEmitted}
                    />
                  )
                }
              />
            );
          })}
        </ul>
      )}
      {waiting > 0 && (
        <p className="text-sm">
          {waiting === 1
            ? "1 dose ainda não foi aplicada. A nota dela sai na aplicação."
            : `${waiting} doses ainda não foram aplicadas. A nota de cada uma sai na aplicação.`}
        </p>
      )}
    </div>
  );
}

function NoteRow({
  title,
  amount,
  note: { document, review, missing },
  label = title,
  preview,
}: {
  title: string;
  amount: string;
  note: Pick<C.FiscalSaleNotes["doses"][number], "document" | "review" | "missing">;
  label?: string;
  preview: ReactNode;
}) {
  return (
    <li className="space-y-2 rounded-lg border p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{title}</span>
        <span className="tabular-nums">{formatMoney(amount)}</span>
      </div>
      {document && (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <SupplyBadge warning={document.status === "rejected"}>
            {C.FISCAL_DOCUMENT_STATUS_LABELS[document.status]}
          </SupplyBadge>
          <Link className="underline" href={`/fiscal/${document.id}`} aria-label={`Abrir nota: ${label}`}>
            {document.number ? `Nota ${document.number}` : "Abrir nota"}
          </Link>
        </div>
      )}
      {review && <p className="text-sm text-warning">{C.FISCAL_NOTE_REVIEW_LABELS[review]}. Confira a nota.</p>}
      {missing && <p className="text-sm text-warning">Sem nota na fila.</p>}
      {/* Fica na linha depois de emitir: a confirmação aparece na própria prévia. */}
      {preview}
    </li>
  );
}
