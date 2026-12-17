"use client";
import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createSalesData } from "@/features/sales/data";
import { useFrontDesk } from "@/features/sales/rollout";
import { createPatientsData } from "@/features/patients/data";
import { AppointmentActions } from "./actions";
import { AppointmentSummary } from "./list";
import { AppointmentSeries } from "./series";
import {
  AppointmentPage,
  useAppointments,
  useLoad,
  useMutation,
  Loading,
  SupplyError,
  Modal,
  selectClass,
  Tag,
  date,
  dateTime,
  Back,
  linkClass,
  FieldError,
} from "./shared";
export function AppointmentWarnings({ appointment: a }: { appointment: C.AppointmentDetail }) {
  return (
    <div role="status" aria-live="polite" className="space-y-2">
      {a.warnings.map((w, i) => (
        <p key={i} className="rounded-lg bg-warning-soft p-3 text-warning">
          {w.kind === "overbooked"
            ? "Registro anterior com autorização de encaixe"
            : `A data fica antes do intervalo mínimo desta vacina (a partir de ${w.dueFrom ? date(w.dueFrom) : "data não informada"}). Quem decide é o profissional na triagem.`}
        </p>
      ))}
    </div>
  );
}
export function Message({ message: m }: { message: C.AppointmentMessage }) {
  return (
    <div className="space-y-2 text-sm">
      <p>
        {C.OUTBOUND_MESSAGE_TEMPLATE_LABELS[m.template]} · {C.OUTBOUND_MESSAGE_STATUS_LABELS[m.status]} · Tentativas:{" "}
        {m.attempts}
      </p>
      {m.simulated && <Tag>Simulação — nada foi enviado</Tag>}
      {m.reply && <p>Resposta: {C.MESSAGE_REPLY_LABELS[m.reply]}</p>}
      {m.errorCode && <p>Erro: {m.errorCode}</p>}
    </div>
  );
}
export function AppointmentDetailPage({ id }: { id: string }) {
  return (
    <AppointmentPage title="Detalhe do agendamento">
      <Detail key={id} id={id} />
    </AppointmentPage>
  );
}
function Detail({ id }: { id: string }) {
  const desk = useFrontDesk();
  const { api, unit, can } = useAppointments();
  const state = useLoad(useCallback(() => api.get(id), [api, id]));
  const [sell, setSell] = useState(false);
  const [showSeries, setShowSeries] = useState(false);
  const a = state.data;
  if (a && a.unitId !== unit.id)
    return (
      <>
        <Back />
        <p role="alert">
          Este agendamento pertence a outra unidade. Selecione a unidade correspondente para continuar.
        </p>
      </>
    );
  return (
    <>
      <Back />
      <Loading loading={state.loading} error={state.error} reload={state.reload} />
      {a && (
        <>
          <section className="surface space-y-4 p-4">
            <h2 className="font-semibold">
              {a.unitName} · {date(a.date)} às {a.time}
            </h2>
            <AppointmentSummary appointment={a} />
            <p>
              Tipo: {a.kind === "fit_in" && !a.slotted ? "Encaixe extraordinário" : C.APPOINTMENT_KIND_LABELS[a.kind]}
            </p>
            {a.authorizedBy && <p>Autorizado por: {a.authorizedBy.name}</p>}
            {a.serviceStarted && (
              <p>
                Início do atendimento: {dateTime(a.serviceStarted.at, unit.timezone)} · {a.serviceStarted.name}
              </p>
            )}
            {a.left && (
              <p>
                Saiu às: {dateTime(a.left.at, unit.timezone)} · {a.left.name}
              </p>
            )}
            <AppointmentWarnings appointment={a} />
            {a.rescheduledFromId && (
              <Link className={linkClass} href={`/agendamentos/${a.rescheduledFromId}`}>
                Remarcado de · ver horário anterior
              </Link>
            )}
            {a.rescheduledToId && (
              <Link className={linkClass} href={`/agendamentos/${a.rescheduledToId}`}>
                Remarcado para · ver novo horário
              </Link>
            )}
            {a.confirmation && <p>Confirmação: {dateTime(a.confirmation.at, unit.timezone)}</p>}
            {a.arrived && (
              <p>
                Chegada: {a.arrived.name} · {dateTime(a.arrived.at, unit.timezone)}
              </p>
            )}
            {a.noShow && (
              <p>
                Falta: {a.noShow.name} · {dateTime(a.noShow.at, unit.timezone)}
              </p>
            )}
            {a.cancelled && (
              <p>
                Cancelamento: {a.cancelled.name} · {dateTime(a.cancelled.at, unit.timezone)} ·{" "}
                {C.APPOINTMENT_CANCEL_REASON_LABELS[a.cancelled.reason]}
              </p>
            )}
            <AppointmentActions appointment={a} timezone={unit.timezone} reload={state.reload} variant="detail" />
            <Button variant="outline" onClick={state.reload}>
              Atualizar agendamento
            </Button>
            {a.items.some((i) => i.toSell && i.status === "open") &&
              can("sales.write") &&
              (desk && ["scheduled", "confirmed", "arrived", "in_service"].includes(a.status) ? (
                <Button asChild>
                  <Link href={`/vendas/nova?agendamento=${a.id}`}>Vender as doses</Link>
                </Button>
              ) : (
                a.status === "arrived" && <Button onClick={() => setSell(true)}>Vender as doses</Button>
              ))}
          </section>
          {can("appointments.manage") &&
            C.APPOINTMENT_ACTIVE_STATUSES.some((status) => status === a.status) &&
            (showSeries ? (
              <AppointmentSeries appointment={a} onCreated={state.reload} />
            ) : (
              <Button variant="outline" onClick={() => setShowSeries(true)}>
                Ver as próximas doses do esquema
              </Button>
            ))}
          <section className="surface space-y-4 p-4">
            <h2 className="font-semibold">Mensagens</h2>
            {!a.messages.length && <p>Nenhuma mensagem registrada.</p>}
            {a.messages.map((m) => (
              <Message key={m.id} message={m} />
            ))}
          </section>
          <section className="surface space-y-4 p-4">
            <h2 className="font-semibold">Contatos</h2>
            {!a.contacts.length && <p>Nenhum contato registrado.</p>}
            {a.contacts.map((c) => (
              <div key={c.id} className="text-sm">
                <p>
                  Quem atendeu: {c.contacted.name} ·{" "}
                  {c.contacted.relation === "guardian" ? "Responsável legal" : "Própria pessoa"}
                </p>
                <p>
                  {C.CONSENT_CHANNEL_LABELS[c.channel]} · {C.contactOutcomeLabel(c.outcome, a.status)}
                </p>
                <p>
                  Registrado por {c.created.name} · {dateTime(c.created.at, unit.timezone)}
                </p>
              </div>
            ))}
          </section>
          {sell && <SellDoses appointment={a} onClose={() => setSell(false)} />}
        </>
      )}
    </>
  );
}
function SellDoses({ appointment: a, onClose }: { appointment: C.Appointment; onClose: () => void }) {
  const { session } = useAppointments();
  const router = useRouter();
  const sales = useMemo(() => createSalesData(session), [session]);
  const patients = useMemo(() => createPatientsData(session), [session]);
  const guardians = useLoad(
    useCallback(
      async () =>
        a.patient.isMinor
          ? (await patients.get(a.patient.id)).guardians.filter(
              (g) => !g.endedAt && g.guardian.status === "active" && (g.legalEffective || g.isFinancial),
            )
          : [],
      [patients, a.patient.id, a.patient.isMinor],
    ),
  );
  const [saleId, setSaleId] = useState<string>();
  const [payer, setPayer] = useState(a.patient.isMinor ? "" : a.patient.id);
  const action = useMutation();
  return (
    <Modal
      title="Vender as doses"
      description="Ao confirmar a venda, a dose entra sozinha no agendamento. Confirme e receba na tela de venda."
      onClose={() => {
        if (!action.busy) onClose();
      }}
    >
      <form
        method="post"
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (saleId) return;
          void action.run(
            () =>
              sales.create({
                unitId: a.unitId,
                customerKind: "person",
                payerPersonId: payer,
                items: a.items
                  .filter((i) => i.toSell && i.status === "open")
                  .map((i) => ({
                    itemKind: "vaccine",
                    itemId: i.vaccine.id,
                    quantity: 1,
                    beneficiaryPersonId: a.patient.id,
                    intent: "immediate",
                  })),
              }),
            (sale) => {
              setSaleId(sale.id);
              router.push(`/vendas/${sale.id}`);
            },
          );
        }}
      >
        <Loading loading={guardians.loading} error={guardians.error} reload={guardians.reload} />
        <label className="block space-y-2">
          Pagador
          <select required className={selectClass} value={payer} onChange={(e) => setPayer(e.target.value)}>
            {a.patient.isMinor ? (
              <>
                <option value="">Selecione o responsável</option>
                {guardians.data?.map((g) => (
                  <option key={g.id} value={g.guardian.id}>
                    {g.guardian.displayName}
                  </option>
                ))}
              </>
            ) : (
              <option value={a.patient.id}>{a.patient.name}</option>
            )}
          </select>
          <FieldError message={action.fields.payerPersonId} />
        </label>
        {a.patient.isMinor && guardians.data?.length === 0 && (
          <p role="status">Cadastre um responsável ativo para continuar.</p>
        )}
        <SupplyError error={action.error} />
        {saleId && (
          <p role="status">
            Venda criada.{" "}
            <Link className={linkClass} href={`/vendas/${saleId}`}>
              Abrir venda
            </Link>
          </p>
        )}
        <Button type="submit" disabled={!payer || guardians.loading || !!saleId} loading={action.busy}>
          Criar venda
        </Button>
      </form>
    </Modal>
  );
}
