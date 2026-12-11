"use client";
import { useMemo, type ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { StockPage, Section, Table, useStock, useLoad, dateTime, Stamp, SupplyBadge } from "../shared";
import { SanitaryState, DataSection, number, day } from "./common";
import "./print.css";

function ReportFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="sanitary-report min-w-0">
      <StockPage title={title}>{children}</StockPage>
    </div>
  );
}
export function StockLotTracePage({ lotId }: { lotId: string }) {
  return (
    <ReportFrame title="Rastreio do lote">
      <LotTrace key={lotId} lotId={lotId} />
    </ReportFrame>
  );
}
export function StockRecallReportPage({ recallId }: { recallId: string }) {
  return (
    <ReportFrame title="Relatório do recolhimento">
      <RecallReport key={recallId} recallId={recallId} />
    </ReportFrame>
  );
}
/** Uma única consulta auditada por montagem, inclusive no StrictMode; permite repetir depois de erro. */
function audited<T>(request: () => Promise<T>) {
  let promise: Promise<T> | undefined;
  return () =>
    (promise ??= request().catch((error) => {
      promise = undefined;
      throw error;
    }));
}
function useReportDates() {
  const { session, timezone } = useStock();
  return (value: string | null, unitIdOrName?: string) =>
    value === null
      ? "—"
      : dateTime(
          value,
          session.units.find((u) => u.id === unitIdOrName || u.name === unitIdOrName)?.timezone ?? timezone,
        );
}
function ReportHeader({ title, generatedAt, children }: { title: string; generatedAt: string; children?: ReactNode }) {
  const date = useReportDates();
  return (
    <header className="space-y-3">
      <Button className="print:hidden" onClick={() => window.print()}>
        Imprimir
      </Button>
      <h2 className="text-xl font-semibold">{title}</h2>
      <p className="text-sm">Gerado em {date(generatedAt)}</p>
      {children}
      <p className="text-sm text-muted-foreground">Esta consulta fica registrada na auditoria.</p>
    </header>
  );
}
function People({
  people,
  restricted,
  truncated,
  phone = false,
}: {
  people: C.StockLotTrace["people"] | C.StockRecallReport["people"];
  restricted: boolean;
  truncated: boolean;
  phone?: boolean;
}) {
  const date = useReportDates();
  return (
    <Section title="Pessoas vacinadas">
      {restricted && <p>Há aplicações em unidades em que você não vê os pacientes</p>}
      {truncated && <p>Mostrando as primeiras {number(C.STOCK_TRACE_MAX_PEOPLE)}</p>}
      {people.length ? (
        <Table
          caption="Pessoas vacinadas"
          labels={["Nome", ...(phone ? ["Telefone"] : []), "Data", "Unidade", "Profissional"]}
        >
          {people.map((p, i) => (
            <tr key={"applicationId" in p ? p.applicationId : `${p.patientId}:${p.appliedAt}:${i}`}>
              <td>{p.patientName}</td>
              {phone && <td>{"phone" in p ? (p.phone ?? "—") : "—"}</td>}
              <td>{date(p.appliedAt, p.unitName)}</td>
              <td>{p.unitName}</td>
              <td>{p.professionalName ?? "—"}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <p className="text-sm text-muted-foreground">Nenhuma pessoa disponível nesta consulta.</p>
      )}
    </Section>
  );
}
function LotTrace({ lotId }: { lotId: string }) {
  const { stock } = useStock();
  const load = useMemo(
    () => audited(async () => ({ trace: await stock.lotTrace(lotId), generatedAt: new Date().toISOString() })),
    [stock, lotId],
  );
  const state = useLoad(load);
  const date = useReportDates();
  const d = state.data?.trace;
  return (
    <>
      <SanitaryState state={state} />
      {d && !state.error && (
        <article className="report-print min-w-0 space-y-6 break-words">
          <ReportHeader title={`Lote ${d.lot.lotNumber} · ${d.vaccineName}`} generatedAt={state.data!.generatedAt}>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {Object.entries({
                Apresentação: d.presentationName,
                Fabricante: d.manufacturer,
                Fabricação: day(d.lot.manufacturedOn),
                Validade: day(d.lot.expiresOn),
              }).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{value ?? "—"}</dd>
                </div>
              ))}
            </dl>
          </ReportHeader>
          <DataSection
            title="Recebimentos"
            labels={["Unidade", "Fornecedor", "Nota fiscal", "Chave da nota", "Data", "Doses", "Bonificação"]}
            rows={d.receipts.map((r, i) => ({
              key: `${r.receiptId}:${i}`,
              cells: [
                r.unitName,
                r.supplierName,
                r.invoiceNumber,
                r.invoiceKey,
                date(r.receivedAt, r.unitId),
                number(r.doses),
                r.bonus ? "Sim" : "Não",
              ],
            }))}
          />
          <Section title="Posição por unidade">
            {!d.units.length && <p>Nenhuma unidade neste recorte.</p>}
            <div className="grid min-w-0 gap-4 lg:grid-cols-2">
              {d.units.map((u) => (
                <section key={u.unitId} className="min-w-0 space-y-3 rounded-lg border p-4">
                  <h3 className="font-semibold">{u.unitName}</h3>
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    {(
                      [
                        ["Físico", u.onHand],
                        ["Disponível", u.available],
                        ["Reservado", u.reserved],
                        ["Bloqueado", u.blocked],
                        ["Vencido", u.expired],
                        ["Recebido", u.received],
                        ["Transferido para a unidade", u.transferredIn],
                        ["Transferido da unidade", u.transferredOut],
                        ["Aplicado", u.applied],
                        ["Perdido", u.lost],
                        ["Descartado", u.disposed],
                        ["Ajustado", u.adjusted],
                      ] as const
                    ).map(([label, value]) => (
                      <div key={label}>
                        <dt className="text-muted-foreground">{label}</dt>
                        <dd>{number(value)}</dd>
                      </div>
                    ))}
                    <div className="col-span-2">
                      <dt className="text-muted-foreground">Equipamento</dt>
                      <dd>{u.equipmentName ?? "—"}</dd>
                    </div>
                  </dl>
                  <h4 className="text-sm font-medium">Perdas por motivo</h4>
                  {u.lostByReason.length ? (
                    <ul className="space-y-1 text-sm">
                      {u.lostByReason.map((r) => (
                        <li key={r.reason}>
                          {C.STOCK_LOSS_REASON_LABELS[r.reason]}: {number(r.doses)} doses
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm">Sem perdas neste recorte</p>
                  )}
                </section>
              ))}
            </div>
          </Section>
          <DataSection
            title="Transferências"
            labels={["Origem", "Destino", "Doses", "Situação", "Enviada em", "Recebida em"]}
            rows={d.transfers.map((t) => {
              const status = C.StockTransferStatusSchema.safeParse(t.status);
              return {
                key: t.transferId,
                cells: [
                  t.fromUnitName,
                  t.toUnitName,
                  number(t.doses),
                  status.success ? C.STOCK_TRANSFER_STATUS_LABELS[status.data] : "Situação não informada",
                  date(t.sentAt, t.fromUnitName),
                  date(t.receivedAt, t.toUnitName),
                ],
              };
            })}
          />
          <Section title="Bloqueios e avaliações">
            {!d.blocks.length && <p>Nenhum bloqueio neste recorte.</p>}
            {d.blocks.map((b) => {
              const origin = C.StockBlockOriginSchema.safeParse(b.origin);
              return (
                <section key={b.id} className="min-w-0 space-y-3 rounded-lg border p-4">
                  <h3 className="font-semibold">
                    {b.unitName} · {origin.success ? C.STOCK_BLOCK_ORIGIN_LABELS[origin.data] : "Bloqueio"}
                  </h3>
                  <p className="text-sm">{b.reason}</p>
                  {b.quarantineReason && (
                    <p className="text-sm">{C.STOCK_QUARANTINE_REASON_LABELS[b.quarantineReason]}</p>
                  )}
                  <p className="text-sm">
                    {number(b.dosesInitial)} doses iniciais · {number(b.dosesRemaining)} restantes
                  </p>
                  <p className="text-sm">
                    Início: {date(b.createdAt, b.unitName)} · Fim: {date(b.endedAt, b.unitName)}
                  </p>
                  {b.evaluations.length ? (
                    <Table caption={`Avaliações do bloqueio em ${b.unitName}`} labels={["Decisão", "Doses", "Data"]}>
                      {b.evaluations.map((e, i) => (
                        <tr key={i}>
                          <td>{C.STOCK_EVALUATION_DECISION_LABELS[e.decision]}</td>
                          <td>{number(e.doses)}</td>
                          <td>{date(e.at, b.unitName)}</td>
                        </tr>
                      ))}
                    </Table>
                  ) : (
                    <p className="text-sm">Nenhuma avaliação registrada.</p>
                  )}
                </section>
              );
            })}
          </Section>
          <DataSection
            title="Recolhimentos"
            labels={["Motivo", "Situação", "Abertura", "Relatório"]}
            rows={d.recalls.map((r) => ({
              key: r.id,
              cells: [
                r.reason,
                r.active ? "Ativo" : "Encerrado",
                date(r.createdAt),
                <Link
                  key="report"
                  className="text-link underline print:hidden"
                  href={`/estoque/recolhimentos/${r.id}/relatorio`}
                >
                  Ver relatório
                </Link>,
              ],
            }))}
          />
          <DataSection
            title="Descartes"
            labels={["Unidade", "Destino", "Data", "Doses"]}
            rows={d.disposals.map((r, i) => ({
              key: `${r.disposalId}:${i}`,
              cells: [
                r.unitName,
                C.STOCK_DISPOSAL_DESTINATION_LABELS[r.destination],
                day(r.disposedOn),
                number(r.doses),
              ],
            }))}
          />
          <DataSection
            title="Aplicações por unidade"
            labels={["Unidade", "Doses"]}
            rows={d.applicationsByUnit.map((u) => ({ key: u.unitId, cells: [u.unitName, number(u.doses)] }))}
          />
          <People people={d.people} restricted={d.peopleRestricted} truncated={d.peopleTruncated} />
        </article>
      )}
    </>
  );
}
function RecallReport({ recallId }: { recallId: string }) {
  const { stock } = useStock();
  const load = useMemo(() => audited(() => stock.recallReport(recallId)), [stock, recallId]);
  const state = useLoad(load);
  const d = state.data;
  return (
    <>
      <SanitaryState state={state} />
      {d && !state.error && (
        <article className="report-print min-w-0 space-y-6 break-words">
          <ReportHeader title={`Recolhimento · lote ${d.recall.lotNumber}`} generatedAt={d.generatedAt}>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {Object.entries({
                Vacina: d.recall.vaccineName,
                Fabricante: d.recall.manufacturer,
                Motivo: d.recall.reason,
              }).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd>{value ?? "—"}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm">
              Aberto por <Stamp value={d.recall.created} />
            </p>
            <SupplyBadge warning={d.recall.active}>{d.recall.active ? "Ativo" : "Encerrado"}</SupplyBadge>
            {d.recall.ended && (
              <p className="text-sm">
                Encerrado por <Stamp value={d.recall.ended} /> · {d.recall.ended.reason}
              </p>
            )}
            <p className="rounded-lg border p-4 font-medium">
              O aviso aos pacientes é feito pela equipe. O sistema não envia mensagens.
            </p>
          </ReportHeader>
          <DataSection
            title="Impacto por unidade"
            labels={[
              "Unidade",
              "Lotes",
              "Físico",
              "Bloqueado",
              "Agendamentos afetados",
              "Agendamentos sem dose",
              "Aplicações anteriores",
            ]}
            rows={d.units.map((u) => ({
              key: u.unitId,
              cells: [
                u.unitName,
                <div key="lots">
                  <p>{number(u.lotIds.length)} lotes</p>
                  {u.lotIds.map((id, i) => (
                    <Link key={id} className="block text-link underline" href={`/estoque/lotes/${id}/rastreio`}>
                      Rastrear lote {number(i + 1)}
                    </Link>
                  ))}
                </div>,
                number(u.onHand),
                number(u.blocked),
                number(u.appointmentsAffected),
                number(u.appointmentsWithoutDose),
                number(u.appliedBefore),
              ],
            }))}
          />
          <People people={d.people} restricted={d.peopleRestricted} truncated={d.peopleTruncated} phone />
        </article>
      )}
    </>
  );
}
