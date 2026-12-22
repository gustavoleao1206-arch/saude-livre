"use client";
import { useCallback, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CalendarClock, CircleCheck, Syringe, UserRound } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { createAppointmentsData } from "@/features/appointments/data";
import { problemMessage } from "@/lib/api/problem";
import { saleContext } from "../quick-sale-data";
import { ScheduleDose } from "../quick-sale-shortcut";
import { dateTime, LoadState, useCommerce, useLoad } from "../shared";
import { isOpen } from "./doses";

type Visit = C.SaleContext["appointments"][number];
export type Dose = {
  right: C.DoseEntitlement;
  /** Escolhida de um pacote ou de uma compra anterior: não entrou nesta cobrança. */
  used: boolean;
  /** Pacote com saldo em aberto (a sala recusa até a quitação) ou dose anterior sem pagamento confirmado. */
  unpaid: boolean;
  /** Só na dose anterior: o que a API diz do pagamento. `null` é venda de outra unidade. */
  paid?: boolean | null;
};
export type Beneficiary = { id: string; name: string; doses: Dose[]; visit?: Visit; later?: Visit };
type Result = { ok: boolean; text: string };

const waiting = (v?: { status: C.AppointmentStatus }) => v?.status === "arrived" || v?.status === "in_service";

/** Junta as doses por pessoa, na ordem em que aparecem. */
export function groupDoses(doses: Dose[], visits: ReadonlyMap<string, Visit[]>, today: string, timezone: string) {
  const people = new Map<string, Beneficiary>();
  for (const dose of doses) {
    const person = dose.right.beneficiary;
    if (!person) continue;
    let row = people.get(person.personId);
    if (!row) {
      const all = visits.get(person.personId) ?? [];
      const day = (v: Visit) => C.localDateTimeOf(new Date(v.startsAt), timezone).date;
      const now = all.filter((v) => day(v) === today);
      row = {
        id: person.personId,
        name: person.name,
        doses: [],
        visit: now.find(waiting) ?? now[0],
        later: all.find((v) => day(v) > today),
      };
      people.set(person.personId, row);
    }
    row.doses.push(dose);
  }
  return [...people.values()];
}
/** As doses que entram na demanda espontânea: as escolhidas de compra anterior e as vendidas para aplicar agora. */
export const forToday = (dose: Dose, chosen: ReadonlyMap<string, boolean>) =>
  dose.right.status === "pending" &&
  !dose.right.package?.expired &&
  !dose.unpaid &&
  (chosen.get(dose.right.id) ?? (dose.used || dose.right.intent === "immediate"));
/** Com horário hoje, basta uma dose em aberto: a chegada vale para o horário. Sem horário, só as doses de hoje. */
export const canForward = (p: Beneficiary, chosen: ReadonlyMap<string, boolean>) =>
  !waiting(p.visit) && p.doses.some((d) => (p.visit ? isOpen(d.right) && !d.unpaid : forToday(d, chosen)));

/**
 * (ADR-0063, 2.6) Leva cada pessoa à sala pelas rotas da agenda: a chegada, com horário hoje, ou a demanda espontânea.
 * Não aplica, não baixa estoque e não envia nada à RNDS.
 */
export function useForwarding(doses: Dose[]) {
  const { session, unitId, can, timezone } = useCommerce();
  const agenda = useMemo(() => createAppointmentsData(session), [session]);
  const allowed = can("appointments.manage") && can("patients.read");
  const readable = can("sales.write") && can("patients.read") && can("sales.read");
  const ids = [...new Set(doses.map((d) => d.right.beneficiary?.personId).filter((v): v is string => !!v))]
    .sort()
    .join(",");
  const visits = useLoad(
    useCallback(async () => {
      const appointments = new Map<string, Visit[]>();
      const paid = new Map<string, boolean | null>();
      if (!readable || !ids) return { appointments, paid };
      await Promise.all(
        ids.split(",").map(async (id) => {
          const context = await saleContext(session, id);
          appointments.set(id, context.appointments);
          for (const right of context.entitlements) paid.set(right.id, right.paid);
        }),
      );
      return { appointments, paid };
    }, [ids, readable, session]),
  );
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [results, setResults] = useState<ReadonlyMap<string, Result>>(new Map());
  const [busy, setBusy] = useState<string>();
  const running = useRef(false);
  const today = C.localDateTimeOf(new Date(), timezone).date;
  // A dose de compra anterior só segue como paga com a confirmação da API: o endereço pode ser antigo.
  const checked = doses.map((d) => {
    const paid = visits.data && d.used ? (visits.data.paid.get(d.right.id) ?? null) : undefined;
    return paid === undefined ? d : { ...d, paid, unpaid: d.unpaid || paid !== true };
  });
  const people = groupDoses(checked, visits.data?.appointments ?? new Map(), today, timezone);
  const ready = visits.data && allowed ? people.filter((p) => !results.get(p.id)?.ok && canForward(p, chosen)) : [];
  const { reload } = visits;
  async function forward(list: Beneficiary[]) {
    if (running.current) return;
    running.current = true;
    try {
      // Uma pessoa por vez: a recusa de uma não impede nem desfaz a chegada da outra.
      for (const person of list) {
        setBusy(person.id);
        let result: Result;
        try {
          if (person.visit) {
            const current = await agenda.get(person.visit.id);
            const due = ["scheduled", "confirmed"].includes(current.status);
            if (due) await agenda.checkIn(current.id, { version: current.version });
            // Cancelado, remarcado ou concluído em outra tela: nenhuma chegada foi registrada.
            result =
              due || waiting(current)
                ? { ok: true, text: "Chegada registrada. A sala já vê esta pessoa." }
                : {
                    ok: false,
                    text: `O horário mudou para "${C.APPOINTMENT_STATUS_LABELS[current.status]}". A chegada não foi registrada. Confira e encaminhe de novo.`,
                  };
          } else {
            await agenda.fitIn({
              unitId,
              patientId: person.id,
              mode: "walk_in",
              items: person.doses.filter((d) => forToday(d, chosen)).map((d) => ({ entitlementId: d.right.id })),
            });
            result = { ok: true, text: "Encaminhada à sala. A sala já vê esta pessoa." };
          }
        } catch (error) {
          result = { ok: false, text: problemMessage(error) };
        }
        setResults((prev) => new Map(prev).set(person.id, result));
      }
    } finally {
      running.current = false;
      setBusy(undefined);
      reload();
    }
  }
  return {
    people,
    ready,
    visits,
    allowed,
    chosen,
    results,
    busy,
    forward: (list: Beneficiary[]) => void forward(list),
    choose: (id: string, on: boolean) => setChosen((prev) => new Map(prev).set(id, on)),
  };
}
export type Forwarding = ReturnType<typeof useForwarding>;

export function forwardLabel(count: number) {
  return count > 1 ? `Encaminhar ${count} pessoas à sala` : "Encaminhar à sala";
}

/** Os próximos passos por beneficiário. O lote real é conferido e registrado só na sala. */
export function NextSteps({ forwarding: f }: { forwarding: Forwarding }) {
  const { can, timezone } = useCommerce();
  if (!f.people.length) return null;
  return (
    <section aria-label="Próximos passos" className="surface min-w-0 space-y-3 p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Syringe aria-hidden className="size-4 text-primary" />
        Próximos passos
      </h2>
      {(f.visits.error || (f.visits.loading && !f.visits.data)) && <LoadState state={f.visits} />}
      <ul className="space-y-3">
        {f.people.map((p) => {
          const result = f.results.get(p.id);
          const there = waiting(p.visit) || result?.ok;
          const canGo = f.ready.some((r) => r.id === p.id);
          return (
            <li key={p.id} className="space-y-3 rounded-xl border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex min-w-0 items-center gap-2 font-semibold">
                  <UserRound aria-hidden className="size-4 shrink-0 text-primary" />
                  {p.name}
                </h3>
                {there ? (
                  <span className="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-medium text-emerald-800 dark:text-emerald-300">
                    <CircleCheck aria-hidden className="size-4" />
                    {p.visit?.status === "in_service" ? "Em atendimento" : "Na sala"}
                  </span>
                ) : (
                  canGo && (
                    <Button
                      type="button"
                      variant="outline"
                      loading={f.busy === p.id}
                      disabled={!!f.busy}
                      aria-label={`Encaminhar ${p.name} à sala`}
                      onClick={() => f.forward([p])}
                    >
                      Encaminhar
                    </Button>
                  )
                )}
              </div>
              <ul className="divide-y text-sm">
                {p.doses.map((d) => (
                  <DoseLine key={d.right.id} dose={d} forwarding={f} person={p} there={!!there} />
                ))}
              </ul>
              {p.visit && !there && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <CalendarClock aria-hidden className="size-4" />
                  Horário de hoje · {dateTime(p.visit.startsAt, timezone)}. Encaminhar registra a chegada.
                </p>
              )}
              {p.later && can("appointments.read") && (
                <p className="text-xs text-muted-foreground">
                  Próximo horário ·{" "}
                  <Link className="underline" href={`/agendamentos/${p.later.id}`} prefetch={false}>
                    {dateTime(p.later.startsAt, timezone)}
                  </Link>
                </p>
              )}
              {result && (
                <p role={result.ok ? "status" : "alert"} className={"text-sm " + (result.ok ? "" : "text-danger")}>
                  {result.text}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      {!f.allowed && (
        <p className="text-xs text-muted-foreground">
          A chegada é registrada pela recepção. As doses para hoje já aparecem na lista da sala.
        </p>
      )}
    </section>
  );
}

function DoseLine({
  dose: { right, used, unpaid, paid },
  forwarding: f,
  person,
  there,
}: {
  dose: Dose;
  forwarding: Forwarding;
  person: Beneficiary;
  there: boolean;
}) {
  const { can } = useCommerce();
  const pending = right.status === "pending";
  const elsewhere = used && !pending && isOpen(right) && !person.visit && !there;
  const outside = pending && !unpaid && !!person.visit;
  const today = forToday({ right, used, unpaid }, f.chosen);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
      <div className="min-w-0">
        <p className="font-medium">
          {right.vaccineName}
          {right.package && <span className="font-normal text-muted-foreground"> · {right.package.packageName}</span>}
        </p>
        <p className="text-xs text-muted-foreground">
          {used && paid === true && "Já paga · sem nova cobrança · "}
          {used && paid === false && "Venda com saldo em aberto · "}
          {used && paid === null && "Pagamento a conferir na unidade da venda · "}
          {C.DOSE_ENTITLEMENT_STATUS_LABELS[right.status]}
          {!used && unpaid && " · Receba o pacote antes de aplicar"}
          {right.package?.expired && " · Prazo do pacote vencido"}
        </p>
        {elsewhere && (
          <p className="text-xs">Já tem horário em outro dia. Para aplicar hoje, antecipe o horário na agenda.</p>
        )}
        {outside && (
          <p className="text-xs">Esta dose não está no horário de hoje. Avise a sala para aplicar esta também.</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-xs">
        {f.allowed && !there && pending && !unpaid && !right.package?.expired && !person.visit && (
          <label className="inline-flex min-h-8 items-center gap-2">
            <input
              type="checkbox"
              className="size-5"
              checked={today}
              disabled={!!f.busy}
              onChange={(e) => f.choose(right.id, e.target.checked)}
            />
            Aplicar hoje
          </label>
        )}
        {pending && !today && <ScheduleDose personId={person.id} entitlementId={right.id} />}
        {used && paid === false && can("sales.read") && (
          <Link
            className="font-medium text-link underline"
            href={`/vendas/${right.saleId}?acao=receber`}
            prefetch={false}
          >
            Abrir a venda {right.saleNumber}
          </Link>
        )}
        {isOpen(right) && !unpaid && can("applications.write") && (
          <Link
            className="font-medium text-link underline"
            href={`/aplicacoes?entitlementId=${right.id}`}
            prefetch={false}
          >
            Abrir na sala
          </Link>
        )}
      </div>
    </li>
  );
}
