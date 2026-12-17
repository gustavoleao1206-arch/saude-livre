"use client";
import { useCallback, type ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useCommerce, useLoad, LoadState, formatMoney } from "@/features/sales/shared";
import { date, dateTime } from "@/features/applications/shared";
import { usePackages } from "./shared";
import { journeyOf, doseState } from "./journey-model";
import { SaleShortcut, ScheduleDose } from "@/features/sales/quick-sale-shortcut";
export function PackageTable({
  caption,
  labels,
  rows,
}: {
  caption: string;
  labels: string[];
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    <table className="block w-full text-left text-sm lg:table lg:table-fixed">
      <caption className="sr-only">{caption}</caption>
      <thead className="sr-only lg:not-sr-only lg:table-header-group">
        <tr>
          {labels.map((l) => (
            <th className="p-2" scope="col" key={l}>
              {l}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="block space-y-3 lg:table-row-group lg:space-y-0">
        {rows.map((r) => (
          <tr key={r.key} className="block rounded-lg border p-3 lg:table-row lg:p-0">
            {r.cells.map((c, i) => (
              <td key={labels[i]} className="block min-w-0 break-words py-2 lg:table-cell lg:border-b lg:p-2">
                <span className="mr-2 font-medium lg:hidden">{labels[i]}:</span>
                {c}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
export function PackageStatementContent({
  items,
  personId,
  print = false,
}: {
  personId: string;
  items: C.PatientPackage[];
  print?: boolean;
}) {
  const { session, can, unitId } = useCommerce();
  const timezone = (id?: string) => session.units.find((u) => u.id === (id ?? unitId))?.timezone ?? "America/Maceio";
  const day = (at: string, id?: string) =>
    new Intl.DateTimeFormat("pt-BR", { timeZone: timezone(id) }).format(new Date(at));
  return (
    <div className="space-y-6">
      {!items.length && <p>Nenhum pacote nesta unidade.</p>}
      {items.map((p) => {
        const progress = journeyOf(p.doses);
        return (
          <article key={p.saleItemId} className="min-w-0 space-y-4 rounded-xl border bg-card p-4 sm:p-6">
            <h2 className="text-xl font-semibold">{p.packageName}</h2>
            <p>
              Compra em {day(p.sold.at, p.soldUnit.id)}
              {p.soldUnit.id !== unitId && ` · Venda da unidade ${p.soldUnit.name}`}
            </p>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
              {[
                ["Contratadas", p.contracted],
                ["Aplicadas", progress.applied.length],
                ["Disponíveis", progress.available],
                ...(progress.expired.length ? [["Vencidas", progress.expired.length]] : []),
                ...(progress.review.length ? [["A conferir", progress.review.length]] : []),
                ...(p.cancelled ? [["Canceladas", p.cancelled]] : []),
                ...(p.paid !== null && p.toReceive !== null
                  ? [
                      ["Pago", formatMoney(p.paid)],
                      ["A receber", formatMoney(p.toReceive)],
                    ]
                  : []),
              ].map(([label, value]) => (
                <div key={label}>
                  <dt className="text-sm text-muted-foreground">{label}</dt>
                  <dd className="break-words text-2xl font-semibold">{value}</dd>
                </div>
              ))}
            </dl>
            {p.total === null && (
              <p className="text-sm text-muted-foreground">Valores restritos à equipe da unidade de venda.</p>
            )}
            {progress.scheduled.length > 0 && (
              <p className="text-sm text-muted-foreground">
                O saldo disponível inclui{" "}
                {progress.scheduled.length === 1 ? "1 dose agendada" : progress.scheduled.length + " doses agendadas"}.
                Faltam agendar {progress.unscheduled.length}.
              </p>
            )}
            <p className="text-lg font-semibold">
              Próximo retorno:{" "}
              {p.nextReturn && progress.available > 0
                ? p.nextReturn.kind === "scheduled"
                  ? `${dateTime(p.nextReturn.at, timezone(p.nextReturn.unit?.id))} · ${p.nextReturn.unit?.name ?? ""}`
                  : `${day(p.nextReturn.at)} · sem agendamento · previsão a confirmar com a equipe clínica`
                : progress.scheduled.length
                  ? "Horário de acesso restrito"
                  : "Sem retorno previsto"}
            </p>
            <p>
              Prazo de uso: {p.usableUntil ? `até ${date(p.usableUntil)}` : "sem prazo"}{" "}
              {p.doses.some((d) => d.expired) && (
                <strong className="rounded border border-danger px-2 text-danger">Vencido</strong>
              )}
            </p>
            {!print && p.soldUnit.id === unitId && progress.available > 0 && (
              <SaleShortcut personId={personId} saleItemId={p.saleItemId} />
            )}
            <details open={print || undefined}>
              <summary className="cursor-pointer py-2 font-medium">Detalhes</summary>
              {p.total !== null && <p>Pagador: {p.payer?.name ?? "Não informado"}</p>}
              {p.sold.name && <p>Quem vendeu: {p.sold.name}</p>}
              <p>Versão do pacote: {p.versionNumber}</p>
              {!print && can("sales.read") && p.soldUnit.id === unitId && (
                <Link className="underline" href={`/vendas/${p.saleId}`}>
                  Ver venda {p.saleNumber}
                </Link>
              )}
            </details>
            <PackageTable
              caption={`Doses de ${p.packageName}`}
              labels={["Vacina e dose", "Situação", "Data prevista", "Data agendada", "Aplicação", "Ações"]}
              rows={p.doses.map((d) => ({
                key: d.entitlementId,
                cells: [
                  `${d.vaccineName} · ${d.doseIndex}ª de ${d.vaccineDoses}`,
                  doseState(d) === "review"
                    ? "A conferir"
                    : doseState(d) === "expired"
                      ? "Vencida"
                      : C.DOSE_ENTITLEMENT_STATUS_LABELS[d.status],
                  day(d.dueAt),
                  d.scheduled
                    ? `${dateTime(d.scheduled.startsAt, timezone(d.scheduled.unit.id))} · ${d.scheduled.unit.name}`
                    : d.scheduledRestricted
                      ? "Horário de acesso restrito"
                      : "Sem agendamento",
                  d.application ? (
                    <>
                      <p>{dateTime(d.application.appliedAt, timezone(d.application.unit.id))}</p>
                      <p>
                        {d.application.unit.name} · Lote {d.application.lot.number}
                      </p>
                      <p>Profissional: {d.application.professional.name}</p>
                    </>
                  ) : d.applicationRestricted ? (
                    "Aplicada · detalhes restritos"
                  ) : (
                    "Ainda não aplicada"
                  ),
                  doseState(d) === "expired" ? (
                    "Prazo vencido. Não é possível aplicar ou agendar. Confira o cancelamento e a devolução na venda."
                  ) : !print && !d.scheduledRestricted && ["unscheduled", "scheduled"].includes(doseState(d)) ? (
                    <div className="flex flex-col gap-3">
                      {d.scheduled ? (
                        d.scheduled.unit.id === unitId &&
                        can("appointments.manage") &&
                        can("appointments.read") && (
                          <Link
                            prefetch={false}
                            className="underline"
                            href={`/agendamentos/${d.scheduled.appointmentId}`}
                          >
                            Reagendar
                          </Link>
                        )
                      ) : (
                        <ScheduleDose personId={personId} entitlementId={d.entitlementId} />
                      )}
                      {can("applications.write") && (!d.scheduled || d.scheduled.unit.id === unitId) && (
                        <Link className="underline" href={`/aplicacoes?entitlementId=${d.entitlementId}`}>
                          Registrar aplicação
                        </Link>
                      )}
                    </div>
                  ) : (
                    "—"
                  ),
                ],
              }))}
            />
          </article>
        );
      })}
    </div>
  );
}
export function PatientPackages({ personId }: { personId: string }) {
  const { can, unitId } = useCommerce();
  return can("sales.read") || can("applications.write") ? (
    <Statement key={`${personId}:${unitId}`} personId={personId} />
  ) : null;
}
function Statement({ personId }: { personId: string }) {
  const api = usePackages();
  const { unitId } = useCommerce();
  const state = useLoad(useCallback(() => api.statement(personId, unitId), [api, personId, unitId]));
  return (
    <section aria-label="Meus pacotes" className="min-w-0 space-y-4">
      <LoadState state={state} />
      {state.data && (
        <>
          <Link className="inline-block min-h-10 underline" href={`/pacotes/extrato/${personId}`}>
            Emitir extrato
          </Link>
          <PackageStatementContent items={state.data.items} personId={personId} />
        </>
      )}
    </section>
  );
}
