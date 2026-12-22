"use client";
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { CalendarCheck, CheckCircle2, CircleAlert, CircleDashed, Clock3, XCircle } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { date, dateTime, useApplications } from "@/features/applications/shared";
import { OfficialRecord } from "@/features/applications/official-record";
import { formatMoney, LoadState, useCommerce, useLoad } from "@/features/sales/shared";
import { InvoiceTable } from "@/features/sales/invoice";
import { useDeskView } from "@/features/sales/rollout";
import { integrationText, searchDesk } from "@/features/sales/desk-model";
import { ScheduleDose } from "@/features/sales/quick-sale-shortcut";
import { packageJourneys } from "./journey-data";
import { doseState, journeyOf, progressText } from "./journey-model";
import { usePatientRedesign } from "@/features/patients/redesign/rollout";
import { termHref } from "./contract/contracts";

type Detail = NonNullable<C.PackageJourneyPage["detail"]>;

export function JourneyDetail({ saleItemId }: { saleItemId: string }) {
  const { session } = useCommerce();
  const state = useLoad(useCallback(() => packageJourneys(session, { saleItemId }), [session, saleItemId]));
  const row = state.data?.rows[0],
    detail = state.data?.detail;
  return (
    <div className="min-w-0 space-y-5 px-5 pb-8 [&_a]:inline-flex [&_a]:min-h-10 [&_a]:items-center [&_a]:rounded [&_a]:focus-visible:outline-2 [&_a]:focus-visible:outline-ring">
      <LoadState state={state} />
      {!state.error && detail && row && row.saleItemId === saleItemId && detail.statement.saleItemId === saleItemId && (
        <Statement detail={detail} row={row} />
      )}
      {!state.error && !state.loading && !detail && (
        <p role="alert">
          Há vínculos a conferir neste contrato. Confira o histórico com a gestão antes de agendar ou cobrar.
        </p>
      )}
    </div>
  );
}

function Statement({ detail, row }: { detail: Detail; row: C.PackageJourneyRow }) {
  const { session, can, unitId, timezone } = useCommerce();
  const { available: desk } = useDeskView();
  const { statement: p, personId, reserved, termVersion } = detail;
  const contracting = usePatientRedesign();
  const progress = journeyOf(p.doses);
  const pending = progress.unscheduled;
  const doses = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [showRecords, setShowRecords] = useState(false);
  const [revision, setRevision] = useState(0);
  const appliedHere = progress.applied
    .filter((d) => d.application)
    .filter((dose) => dose.application?.unit.id === unitId || session.networkPermissions.includes("applications.read"));
  const next = progress.next?.scheduled;
  const paid = row.payment === "paid" || row.payment === "partially_refunded";
  const sale = "/vendas/" + p.saleId;
  const allowedAppointments = can("appointments.read");
  const zone = (id: string) => session.units.find((u) => u.id === id)?.timezone ?? timezone;
  return (
    <>
      <section aria-label="Progresso das doses" className="space-y-2">
        <p className="font-semibold">{progressText(row)}</p>
        <progress
          aria-label="Doses aplicadas"
          max={Math.max(1, p.contracted)}
          value={row.applied}
          className="block h-2 w-full overflow-hidden rounded-full accent-primary"
        />
        <p className="flex flex-wrap justify-between gap-2 text-muted-foreground">
          <span>
            {progress.available} a utilizar{progress.scheduled.length > 0 && " · inclui agendadas"}
          </span>
          <span>{p.usableUntil ? "Vigência até " + date(p.usableUntil) : "Sem prazo de uso"}</span>
        </p>
      </section>
      <section aria-label="Próxima ação" className="space-y-2 rounded-xl border bg-muted/40 p-4">
        {row.review > 0 ? (
          <p role="alert">Há uma divergência entre dose e evento registrado. Confira os vínculos na unidade.</p>
        ) : next ? (
          <>
            <p className="font-semibold">Próximo agendamento</p>
            {allowedAppointments && (
              <p>
                {dateTime(next.startsAt, zone(next.unit.id))} · {next.unit.name}
              </p>
            )}
            {allowedAppointments && next.unit.id === unitId ? (
              <Button asChild>
                <Link prefetch={false} href={"/agendamentos/" + next.appointmentId}>
                  Ver agendamento
                </Link>
              </Button>
            ) : (
              <p>Consulte a equipe da unidade agendada para conferir o horário.</p>
            )}
          </>
        ) : progress.scheduled.length ? (
          <p>Já existe agendamento. A equipe autorizada pode conferir o horário.</p>
        ) : pending.length ? (
          <>
            <h3 className="font-semibold">Escolha a próxima dose com a equipe clínica</h3>
            <p>O pacote garante o direito à dose. A indicação e o intervalo dependem da avaliação profissional.</p>
            {can("appointments.manage") ? (
              pending.length === 1 ? (
                <ScheduleDose
                  personId={personId}
                  entitlementId={pending[0]!.entitlementId}
                  label="Agendar próxima dose"
                />
              ) : (
                <Button
                  type="button"
                  onClick={() => {
                    const section = doses.current;
                    if (!section) return;
                    section.focus({ preventScroll: true });
                    section.scrollIntoView({ block: "start" });
                  }}
                >
                  Agendar próxima dose
                </Button>
              )
            ) : (
              <p>A recepção pode agendar o retorno.</p>
            )}
          </>
        ) : (
          !row.expired && (
            <p className="font-semibold">
              {row.applied === p.contracted ? "Todas as doses foram aplicadas." : "Não há doses a utilizar."}
            </p>
          )
        )}
        {row.expired > 0 && (
          <>
            <p className="font-semibold">Prazo de uso vencido</p>
            <p>
              As doses vencidas ficam bloqueadas. Confira itens, valores e motivo antes de solicitar o cancelamento.
              Outra pessoa precisa aprovar a devolução.
            </p>
            <Link className="font-semibold text-link underline" prefetch={false} href={sale}>
              {can("sales.write") ? "Revisar cancelamento e devolução" : "Ver venda"}
            </Link>
          </>
        )}
      </section>
      <section aria-label="Pagamento" className="space-y-2">
        <h3 className="font-semibold">Pagamento da venda · {C.SALE_PAYMENT_STATUS_LABELS[row.payment]}</h3>
        <dl className="flex flex-wrap gap-x-5 gap-y-2">
          {[
            ["Total do pacote", p.total],
            ["Pago líquido", p.paid],
            ["A receber", p.toReceive],
          ].map(([name, value]) => (
            <div key={name}>
              <dt className="text-xs text-muted-foreground">{name}</dt>
              <dd className="font-medium tabular-nums">{value == null ? "Restrito" : formatMoney(value)}</dd>
            </div>
          ))}
        </dl>
        {!paid && progress.available > 0 && (
          <p className="text-warning">Confira o pagamento do pacote na venda antes da aplicação.</p>
        )}
        <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary className="cursor-pointer py-2 font-medium">Condições contratadas</summary>
          <p>
            Vendido em {dateTime(p.sold.at, zone(p.soldUnit.id))} · {p.soldUnit.name}
          </p>
          <p>Pagador · {p.payer?.name ?? "Cadastro a conferir"}</p>
          <p>
            Composição {p.versionNumber} · Termo {termVersion ?? "a conferir"}
          </p>
          {expanded && p.soldUnit.id === unitId && can("sales.read") && <SaleAmounts statement={p} />}
        </details>
        <div className="flex flex-wrap gap-x-4">
          <Link className="font-medium text-link underline" href={sale} prefetch={false}>
            Ver venda e comprovantes
          </Link>
          <Link className="font-medium text-link underline" href={"/pacotes/extrato/" + personId} prefetch={false}>
            Emitir extrato
          </Link>
          {contracting && p.soldUnit.id === unitId && can("sales.read") && (
            <Link className="font-medium text-link underline" href={termHref(p.saleId, p.saleItemId)} prefetch={false}>
              Contratação e termo
            </Link>
          )}
          {can("crm.read") && pending.length > 0 && (
            <Link className="font-medium text-link underline" href="/crm?origem=pacotes" prefetch={false}>
              Retornos no CRM
            </Link>
          )}
        </div>
      </section>
      {desk && (can("fiscal.read") || can("applications.read")) && <Integrations key={revision} saleId={p.saleId} />}
      <section
        ref={doses}
        tabIndex={-1}
        className="scroll-mt-3 space-y-3 focus-visible:outline-ring"
        aria-label="Linha do tempo por dose"
      >
        <h3 className="font-semibold">Doses contratadas</h3>
        <p className="text-xs text-muted-foreground">
          A ordem da lista segue o contrato. A equipe clínica define quando aplicar cada dose.
        </p>
        <ol className="divide-y">
          {p.doses.map((dose) => (
            <DoseLine
              key={dose.entitlementId}
              dose={dose}
              personId={personId}
              reserved={reserved.includes(dose.entitlementId)}
              paid={paid}
              zone={zone}
            />
          ))}
        </ol>
        {can("applications.read") && appliedHere.length > 0 && (
          <div className="space-y-3">
            <Button
              type="button"
              variant="outline"
              aria-expanded={showRecords}
              onClick={() => setShowRecords(!showRecords)}
            >
              {showRecords ? "Ocultar envios por dose" : "Ver envios por dose"}
            </Button>
            {showRecords && (
              <OfficialDoses personId={personId} doses={appliedHere} onChange={() => setRevision((r) => r + 1)} />
            )}
          </div>
        )}
        {can("sales.write") && (
          <Link prefetch={false} className="font-medium text-link underline" href={sale}>
            Conferir troca ou cancelamento na venda
          </Link>
        )}
      </section>
    </>
  );
}

const states = {
  scheduled: { label: "Agendada", Icon: CalendarCheck },
  unscheduled: { label: "A agendar", Icon: CircleDashed },
  expired: { label: "Vencida", Icon: Clock3 },
  cancelled: { label: "Cancelada", Icon: XCircle },
  applied: { label: "Aplicada", Icon: CheckCircle2 },
  review: { label: "A conferir", Icon: CircleAlert },
};

function DoseLine({
  dose,
  personId,
  reserved,
  paid,
  zone,
}: {
  dose: C.PatientPackageDose;
  personId: string;
  reserved: boolean;
  paid: boolean;
  zone: (id: string) => string;
}) {
  const { can, unitId, timezone } = useCommerce();
  const state = doseState(dose);
  const { label, Icon } = states[state];
  const { scheduled: slot, application: app } = dose;
  const current = slot?.unit.id === unitId;
  return (
    <li className="flex min-w-0 items-start gap-3 py-4">
      <Icon
        aria-hidden
        className={
          "mt-0.5 size-5 shrink-0 " +
          (state === "expired" || state === "review"
            ? "text-warning"
            : state === "applied"
              ? "text-success"
              : "text-muted-foreground")
        }
      />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-medium">
          {dose.vaccineName} · {dose.doseIndex}ª de {dose.vaccineDoses}
        </p>
        <p className="font-semibold">{label}</p>
        {state === "applied" && app && (
          <p>
            {dateTime(app.appliedAt, zone(app.unit.id))} · {app.unit.name} · Lote {app.lot.number}
          </p>
        )}
        {state === "cancelled" && dose.cancelledAt && <p>{dateTime(dose.cancelledAt, timezone)}</p>}
        {state === "unscheduled" && <p className="text-muted-foreground">A definir pela equipe clínica</p>}
        {slot && can("appointments.read") && (
          <p>
            {dateTime(slot.startsAt, zone(slot.unit.id))} · {slot.unit.name}
          </p>
        )}
        {dose.scheduledRestricted && <p className="text-muted-foreground">Horário de acesso restrito</p>}
        {dose.applicationRestricted && <p className="text-muted-foreground">Detalhes da aplicação restritos</p>}
        {reserved && <p className="text-muted-foreground">Reserva vinculada ao agendamento</p>}
        <div className="flex flex-wrap gap-x-4">
          {state === "unscheduled" && <ScheduleDose personId={personId} entitlementId={dose.entitlementId} />}
          {current && slot && can("appointments.read") && (
            <Link
              prefetch={false}
              className="font-medium text-link underline"
              href={"/agendamentos/" + slot.appointmentId}
            >
              {state === "scheduled" && can("appointments.manage") ? "Ver ou reagendar" : "Conferir agendamento"}
            </Link>
          )}
          {(state === "unscheduled" || (current && state === "scheduled")) && paid && can("applications.write") && (
            <Link
              className="font-medium text-link underline"
              prefetch={false}
              href={"/aplicacoes?entitlementId=" + dose.entitlementId}
            >
              Usar dose do pacote
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}

/** Valores da venda inteira ficam separados do rateio do pacote. Não é feita nova cobrança. */
function SaleAmounts({ statement: p }: { statement: C.PatientPackage }) {
  const { sales, unitId } = useCommerce();
  const state = useLoad(useCallback(() => sales.get(p.saleId), [sales, p.saleId]));
  const sale = state.data;
  const item = sale?.items.find((i) => i.id === p.saleItemId && i.itemKind === "package");
  return (
    <section className="my-3 space-y-3 rounded-lg border p-3 text-sm" aria-label="Valores da venda de origem">
      <LoadState state={state} />
      {!state.error && sale && sale.id === p.saleId && sale.unitId === unitId && item && (
        <>
          <p>
            Preço contratado do pacote ·{" "}
            {formatMoney(C.centsToMoney(C.moneyToCents(item.listPrice) - C.moneyToCents(item.discountAmount)))}
          </p>
          <h4 className="font-medium">Venda {sale.number} · todos os itens</h4>
          <dl className="grid grid-cols-2 gap-3">
            {(
              [
                ["Total vigente", sale.total],
                ["Recebido", sale.paidTotal],
                ["Devolvido", sale.refundedTotal],
                ["Devolução pendente", sale.refundPendingTotal],
                ["Em aberto", sale.openBalance],
              ] as const
            ).map(([key, value]) => (
              <div key={key}>
                <dt className="text-xs text-muted-foreground">{key}</dt>
                <dd className="font-medium tabular-nums">{formatMoney(value)}</dd>
              </div>
            ))}
          </dl>
          {sale.billing === "invoice" && (
            <>
              <p>Faturamento da empresa pelo Financeiro</p>
              <InvoiceTable sale={sale} />
            </>
          )}
        </>
      )}
      {!state.error && !state.loading && (!item || sale?.unitId !== unitId || sale.id !== p.saleId) && (
        <p>Confira o item na venda de origem.</p>
      )}
    </section>
  );
}

/** Abre o registro oficial da aplicação selecionada na origem. A leitura auditada é sob demanda. */
function OfficialDoses({
  personId,
  doses,
  onChange,
}: {
  personId: string;
  doses: C.PatientPackageDose[];
  onChange: () => void;
}) {
  const { api } = useApplications();
  const records = useLoad(useCallback(() => api.history(personId), [api, personId]));
  return (
    <section aria-label="Envios das doses aplicadas" className="space-y-3">
      <LoadState state={records} />
      {!records.error &&
        !records.loading &&
        records.data &&
        doses.map((dose) => {
          const original = records.data?.items.find(
            (a) => a.id === dose.application?.applicationId && a.entitlementId === dose.entitlementId && !a.reversed,
          );
          return (
            <article key={dose.entitlementId} className="rounded-xl border p-3 text-sm">
              <h4 className="font-medium">
                {dose.vaccineName} · {dose.doseIndex}ª dose
              </h4>
              {original ? (
                <OfficialRecord
                  application={original}
                  onReload={() => {
                    records.reload();
                    onChange();
                  }}
                />
              ) : (
                <p>Confira a aplicação na unidade de origem antes de reprocessar.</p>
              )}
            </article>
          );
        })}
    </section>
  );
}

/** A situação é a da venda inteira. A fila original continua responsável pelo reenvio autorizado. */
function Integrations({ saleId }: { saleId: string }) {
  const { session, can } = useCommerce();
  const state = useLoad(useCallback(() => searchDesk(session, { saleId }), [session, saleId]));
  const row = state.data?.rows.find((r) => r.id === saleId);
  return (
    <section aria-label="Integrações da venda" className="rounded-lg border p-3">
      <h3 className="font-medium">Integrações da venda</h3>
      <LoadState state={state} />
      {state.error !== undefined && (
        <p>Não foi possível conferir as integrações. Consulte a venda antes de repetir qualquer operação.</p>
      )}
      {row && !state.error && (
        <>
          {can("fiscal.read") && (
            <Link
              prefetch={false}
              href={
                row.fiscal?.id
                  ? "/fiscal/" + row.fiscal.id
                  : row.fiscal?.state === "disabled" && can("fiscal.settings.manage")
                    ? "/fiscal/configuracao"
                    : "/fiscal"
              }
              className="me-4 text-link underline"
            >
              NFS-e · {integrationText(row, "fiscal", session)}
            </Link>
          )}
          {can("applications.read") && (
            <Link prefetch={false} href="/aplicacoes/envios" className="text-link underline">
              RNDS · {integrationText(row, "rnds", session)}
            </Link>
          )}
          {row.fiscal?.state === "disabled" && (
            <p>O setor fiscal precisa revisar a habilitação deste estabelecimento.</p>
          )}
        </>
      )}
      {!row && !state.loading && !state.error && <p>Consulte a venda para conferir os registros de origem.</p>}
    </section>
  );
}
