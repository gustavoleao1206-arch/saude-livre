"use client";
import Link from "next/link";
import {
  type Ref,
  useCallback,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, CheckCircle2, ShieldCheck, UserRoundCheck } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Chip, Details, Drawer, Facts, Loading, plural, Problem, shortDate } from "@/features/finance/workspace/ui";
import { Modal, useLoad } from "@/features/purchases/shared";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { type DoseVisit, useDoseWork } from "../center/dose-panel";
import { ForecastDialog, type ForecastTarget } from "../center/forecast-dialog";
import { SavingError, SelectField, useSaving } from "../center/form";
import { scheduleHref } from "../center/links";
import { ageText, dayAndHour, dayOf, hour, Note, PaymentChip, useCenter } from "../center/shared";
import { SwitchUnit } from "../center/switch-unit";
import { useCenterUrl, validId, zoneOf } from "../center/url";
import { DOSE_STATUS, doseText, minutesText, OriginChip, Steps } from "./parts";
import { useRecovery } from "./recovery";

type Detail = C.VaccinationAttendanceDetail;
type Dose = C.VaccinationAttendanceDose;
/** Uma dose que ainda pode ser conferida neste atendimento. */
const pendingDose = (d: Dose): d is Dose & { entitlementId: string } => d.status === "open" && !!d.entitlementId;
/** Marcada na agenda e ainda sem venda: segura o atendimento, e não dá para registrar. */
const unsold = (doses: readonly Dose[]) => doses.filter((d) => d.status === "open" && !d.entitlementId).length;

/**
 * Um atendimento do começo ao fim, sem sair da sala: conferir quem é e iniciar, conferir cada dose, registrar e concluir. A
 * identificação fica sempre à vista. Cada dose tem a sua confirmação; nada aqui registra duas de uma vez.
 */
export function AttendancePanel({
  id,
  row,
  revision,
  onChanged,
}: {
  id: string;
  row: C.VaccinationAttendance | undefined;
  /** Um registro deste atendimento foi corrigido ou estornado. */
  revision: number;
  onChanged: () => void;
}) {
  const { api, session, can } = useCenter();
  const { params, update } = useCenterUrl();
  const recovery = useRecovery();
  const state = useLoad(useCallback(() => api.attendance(id), [api, id]));
  const { reload } = state;
  const d = state.data;
  const a = d?.attendance;
  const work = useRef<Work>(null);
  /** Conferida ao iniciar: vale para as doses desta abertura do painel, e a pessoa continua no alto da tela. */
  const [identified, setIdentified] = useState(false);
  const [ending, setEnding] = useState<"complete" | "leave">();
  const [switching, setSwitching] = useState(false);

  // A lista se atualiza sozinha. O detalhe é leitura auditada: só busca de novo quando a linha mudou de versão ou saiu da lista.
  const seen = useRef(!!row);
  const check = useEffectEvent((version: number | null | undefined, present: boolean) => {
    const left = seen.current && !present;
    seen.current = present;
    if (left || (present && !!a && (version ?? 0) > (a.version ?? 0))) reload();
  });
  useEffect(() => check(row?.version, !!row), [row]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else reload();
  }, [revision, reload]);

  const changed = () => {
    reload();
    onChanged();
  };
  const shut = () => update({ atendimento: null, entitlementId: null });
  const close = () => (work.current ? work.current.leave(shut) : shut());

  // A dose em conferência. Depois de aberta, fica: se outra pessoa assumir, o que foi preenchido não some da tela.
  const asked = validId(params.get("entitlementId"));
  const dose = a?.doses.find((v) => v.entitlementId === asked);
  /** Comprada hoje e fora deste atendimento: a conferência é aqui, e o registro não entra nele. */
  const loose = d?.purchases.find((v) => v.entitlementId === asked);
  const checking = dose ?? loose;
  const [opened, setOpened] = useState<string | null>(null);
  if (checking && pendingDose(checking) && d!.permissions.apply && opened !== asked) setOpened(asked);
  const conferring = !!asked && opened === asked;
  // Fixado ao abrir: depois de gravada, a compra sai da lista, e o que está na tela não muda de lugar.
  const [apart, setApart] = useState<string | null>(null);
  if (loose && conferring && apart !== asked) setApart(asked);

  const zone = zoneOf(session, a?.unit.id ?? session.activeUnitId!);
  const today = dayOf(d?.asOf ?? new Date().toISOString(), zone);
  const here = a?.unit.id === session.activeUnitId;
  const p = d?.patient;

  return (
    <Drawer
      title={p?.name ?? "Atendimento"}
      description={
        d && a && p ? <Identification detail={d} zone={zone} today={today} /> : "Carregando os dados da pessoa…"
      }
      onClose={close}
    >
      {!d && (state.loading ? <Loading /> : <Problem state={state} />)}
      {d && a && !!state.error && (
        <Note tone="warning">
          A situação deste atendimento não foi atualizada. {problemMessage(state.error)}{" "}
          <button type="button" className="font-semibold underline underline-offset-2" onClick={reload}>
            Tentar agora
          </button>
        </Note>
      )}
      {d && a && !here && (
        <Note>
          <span className="block">
            Este atendimento é de {a.unit.name}, e a sua unidade ativa é outra. Aqui ele está só para consulta.
          </span>
          {session.units.some((u) => u.id === a.unit.id) && (
            <Button size="sm" className="mt-2 h-9" onClick={() => setSwitching(true)}>
              Trocar para {a.unit.name}
            </Button>
          )}
        </Note>
      )}
      {d && a && here && a.stage === "in_service" && !a.mine && (
        <Takeover detail={d} zone={zone} onDone={changed} busy={conferring} />
      )}
      {d && a && conferring && (
        <DoseWork
          key={asked}
          ref={work}
          entitlementId={asked}
          onChanged={changed}
          onClose={() => update({ entitlementId: null })}
          onNext={(next) => update({ entitlementId: next })}
          visit={{
            appointmentId: loose || apart === asked ? null : id,
            identified,
            back: "Voltar ao atendimento",
            recovery,
            onConflict: changed,
            steps: (stage) => <Steps at={stage === "check" ? 1 : stage === "record" ? 2 : 3} />,
            done: (application) => (
              <NextDose
                doses={[...a.doses, ...d.purchases].filter((v) => v.entitlementId !== application.entitlementId)}
                apart={d.purchases.length > 0}
                ended={a.stage === "done"}
                // Com o atendimento já concluído, a compra que ficou fora dele se confere sozinha.
                onNext={(next) =>
                  update(a.stage === "done" ? { atendimento: null, entitlementId: next } : { entitlementId: next })
                }
                onSee={() => update({ entitlementId: null })}
                onQueue={shut}
              />
            ),
          }}
        />
      )}
      {d && a && !conferring && a.stage !== "done" && (
        <>
          {here && a.stage !== "expected" && <Steps at={a.stage === "waiting" ? 0 : 1} />}
          {a.stage === "in_service" && (
            <Doses detail={d} zone={zone} onDose={(next) => update({ entitlementId: next })} />
          )}
          <Purchases detail={d} onDose={d.permissions.apply ? (next) => update({ entitlementId: next }) : undefined} />
          {a.stage !== "in_service" && (
            <Identity
              detail={d}
              here={here}
              zone={zone}
              onStarted={(fresh) => {
                setIdentified(true);
                changed();
                const open = (fresh ?? d).attendance.doses.filter(pendingDose);
                // Com uma dose só, a conferência dela abre em seguida; com mais de uma, a pessoa escolhe qual.
                if (open.length === 1 && can("applications.write")) update({ entitlementId: open[0]!.entitlementId });
              }}
              onArrived={changed}
            />
          )}
          <Sales detail={d} zone={zone} open={a.stage !== "in_service"} />
          {here && (d.permissions.complete || d.permissions.leave) && (
            <div className="border-t pt-4">
              {d.permissions.leave ? (
                <Button variant="outline" onClick={() => setEnding("leave")}>
                  Saiu sem ser atendido
                </Button>
              ) : (
                <Button variant="outline" onClick={() => setEnding("complete")}>
                  Encerrar atendimento
                </Button>
              )}
            </div>
          )}
        </>
      )}
      {d && a && !conferring && a.stage === "done" && (
        <>
          <Ended detail={d} zone={zone} onQueue={shut} />
          <Purchases
            detail={d}
            onDose={
              here && can("applications.write")
                ? (next) => update({ atendimento: null, entitlementId: next })
                : undefined
            }
          />
        </>
      )}
      {ending && d && (
        <EndDialog
          kind={ending}
          detail={d}
          onClose={() => setEnding(undefined)}
          onRefused={changed}
          onDone={() => {
            setEnding(undefined);
            update({ entitlementId: null });
            changed();
          }}
        />
      )}
      {switching && a && <SwitchUnit attendanceId={id} unit={a.unit} onClose={() => setSwitching(false)} />}
    </Drawer>
  );
}

interface Work {
  /** Sai por outro caminho, com a pergunta quando há algo preenchido. */
  leave: (go: () => void) => void;
}
function DoseWork({
  ref,
  ...props
}: {
  ref: Ref<Work>;
  entitlementId: string;
  onChanged: () => void;
  onClose: () => void;
  onNext: (entitlementId: string) => void;
  visit: DoseVisit;
}) {
  const { context: c, applied, leave, body } = useDoseWork(props);
  useImperativeHandle(ref, () => ({ leave }));
  return (
    <div className="space-y-5">
      {c && !applied && (
        <p className="rounded-lg bg-secondary px-3 py-2 text-sm font-semibold text-secondary-foreground">
          {[
            c.dose.vaccine.name,
            c.dose.count > 1 ? `Dose ${c.dose.number} de ${c.dose.count}` : "Dose única da compra",
          ].join(" · ")}
        </p>
      )}
      {body}
    </div>
  );
}

/** Quem é a pessoa, em qualquer etapa. Homônimos se separam pelo nascimento, pelo código e pelo responsável. */
function Identification({
  detail: { attendance: a, patient: p },
  zone,
  today,
}: {
  detail: Detail;
  zone: string;
  today: string;
}) {
  return (
    <>
      <span className="block text-foreground">
        {p.birthDate ? `Nascimento ${shortDate(p.birthDate)} · ` : ""}
        <span className="font-semibold">{ageText(p.birthDate, today)}</span> · cód. {p.code}
      </span>
      {p.guardians.length > 0 && (
        <span className="block">
          {p.guardians.length === 1 ? "Responsável legal" : "Responsáveis legais"}:{" "}
          {p.guardians.map((g) => g.displayName).join(", ")}
        </span>
      )}
      <span className="block">
        {[
          a.code && `Atendimento ${a.code}`,
          a.arrivedAt && `chegou às ${hour(a.arrivedAt, zone)}`,
          a.startedAt && `início às ${hour(a.startedAt, zone)}`,
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </>
  );
}

/** Etapa 1: conferir quem é. Iniciar é uma operação só do servidor: em duas telas, apenas uma pessoa assume. */
function Identity({
  detail: d,
  here,
  zone,
  onStarted,
  onArrived,
}: {
  detail: Detail;
  here: boolean;
  zone: string;
  onStarted: (fresh: Detail | null) => void;
  onArrived: () => void;
}) {
  const { api } = useCenter();
  const { attendance: a, patient: p } = d;
  const [sure, setSure] = useState(false);
  const [missing, setMissing] = useState(false);
  const { busy, error, act } = useMove(a.appointmentId!);
  const start = here && d.permissions.start;
  return (
    <section aria-labelledby="identidade" className="space-y-4">
      <h3 id="identidade" className="text-base font-semibold">
        {a.stage === "expected" ? "Ainda não chegou" : "Confira quem é a pessoa"}
      </h3>
      <MoveError error={error} />
      <Alerts alerts={d.alerts} />
      <Facts
        items={[
          ["Nome completo", p.name],
          ["Nascimento", p.birthDate ? shortDate(p.birthDate) : "Não informado"],
          p.isMinor && [
            "Responsável legal",
            p.guardians.length
              ? p.guardians.map((g) => g.displayName).join(", ")
              : d.alerts === null
                ? "Só quem aplica vê"
                : "Nenhum no cadastro: cadastre antes de aplicar",
          ],
          a.stage === "waiting"
            ? ["Espera", a.waitMinutes === null ? "Sem a hora da chegada" : minutesText(a.waitMinutes)]
            : ["Horário marcado", a.startsAt ? hour(a.startsAt, zone) : "Sem horário"],
        ]}
      />
      <ul aria-label="Doses deste atendimento" className="divide-y rounded-lg border">
        {a.doses.map((v, i) => (
          <DoseLine key={v.entitlementId ?? i} dose={v} />
        ))}
        {!a.doses.length && <li className="p-3 text-sm">Nenhuma dose foi ligada a este atendimento.</li>}
      </ul>
      {start && (
        <>
          <label
            className={cn(
              "flex min-h-11 items-start gap-3 rounded-lg border p-3 text-sm font-medium",
              missing && !sure && "border-danger",
            )}
          >
            <input
              type="checkbox"
              checked={sure}
              onChange={(e) => setSure(e.target.checked)}
              aria-invalid={(missing && !sure) || undefined}
              aria-describedby={missing && !sure ? "identidade-erro" : undefined}
              className="mt-0.5 size-4 shrink-0 accent-primary"
            />
            <span>
              Confirmei o nome e o nascimento com {p.isMinor ? "o responsável" : "a pessoa"}
              {missing && !sure && (
                <span id="identidade-erro" role="alert" className="block font-normal text-danger">
                  Confirme a pessoa antes de iniciar.
                </span>
              )}
            </span>
          </label>
          <Button
            className="w-full"
            loading={busy}
            onClick={() => {
              setMissing(!sure);
              if (!sure) return;
              void act(
                () => api.start(a.appointmentId!, a.version!),
                (now) => now.attendance.stage === "in_service" && now.attendance.mine,
              ).then((result) => {
                if (result) onStarted(result.now);
                else onArrived();
              });
            }}
          >
            <UserRoundCheck aria-hidden="true" />
            Iniciar atendimento
          </Button>
          <p className="text-xs text-muted-foreground">
            Iniciar marca quem está atendendo e a hora. Nenhuma dose é registrada nem sai do estoque agora.
          </p>
        </>
      )}
      {a.stage === "waiting" && here && !start && (
        <Note>Seu papel permite acompanhar a fila. Quem aplica é que inicia o atendimento.</Note>
      )}
      {a.stage === "expected" && here && d.permissions.checkIn && (
        <Button
          className="w-full"
          loading={busy}
          onClick={() =>
            void act(
              () => api.checkIn(a.appointmentId!, a.version!),
              (now) => ["arrived", "in_service", "completed"].includes(now.attendance.status ?? ""),
            ).then((result) => {
              if (result) toast.success(`Chegada de ${p.name} registrada.`);
              onArrived();
            })
          }
        >
          Registrar chegada
        </Button>
      )}
      {a.stage === "expected" && here && !d.permissions.checkIn && (
        <Note>A recepção registra a chegada. Depois disso, a pessoa aparece na fila e o atendimento pode começar.</Note>
      )}
    </section>
  );
}

/**
 * Uma mudança do atendimento. Se a resposta se perde ou é recusada, a tela pergunta como ele está antes de dizer que falhou: o
 * que já valeu não é repetido.
 */
function useMove(id: string) {
  const { api } = useCenter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ cause: unknown; known: boolean }>();
  const latch = useRef(false);
  const act = async (send: () => Promise<void>, happened: (now: Detail) => boolean) => {
    if (latch.current) return null;
    latch.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await send();
      return { now: null };
    } catch (e) {
      const now = await api.attendance(id).catch(() => null);
      if (now && happened(now)) return { now };
      setError({ cause: e, known: !!now });
      return null;
    } finally {
      latch.current = false;
      setBusy(false);
    }
  };
  return { busy, error, act };
}
function MoveError({ error }: { error: { cause: unknown; known: boolean } | undefined }) {
  if (!error) return null;
  return (
    <div role="alert" className="flex gap-3 rounded-lg border border-danger/50 bg-danger-soft p-3 text-sm text-danger">
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <p>
        <span className="font-medium">{problemMessage(error.cause)}</span>
        <span className="block text-foreground">
          {!error.known
            ? "Ainda não dá para saber se valeu. Tente de novo quando a conexão voltar: o que já valeu não é repetido."
            : error.cause instanceof ProblemError
              ? "Veja aqui como o atendimento está agora."
              : "A situação do atendimento não mudou. Tente de novo."}
        </span>
      </p>
    </div>
  );
}

function Alerts({ alerts }: { alerts: Detail["alerts"] }) {
  if (!alerts?.length) return null;
  return (
    <ul aria-label="Alertas registrados" className="space-y-2">
      {alerts.map((v, i) => (
        <li key={i} className="flex gap-2 rounded-lg bg-warning-soft p-3 text-sm text-warning">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            <span className="font-semibold">{C.VACCINATION_ALERT_LABELS[v.kind]}</span> · {v.vaccineName},{" "}
            {shortDate(v.on)}
          </span>
        </li>
      ))}
    </ul>
  );
}
function DoseLine({ dose: v, children }: { dose: Dose; children?: ReactNode }) {
  const [text, tone] = DOSE_STATUS[v.status];
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3 text-sm">
      <div className="min-w-0 flex-1 basis-52">
        <p className="font-semibold">{doseText(v)}</p>
        <p className="text-xs text-muted-foreground">
          {[
            v.packageName,
            v.saleNumber !== null ? `Venda nº ${v.saleNumber}` : "Ainda não foi vendida",
            v.reservedLot && v.status === "open" && `Lote ${v.reservedLot} reservado`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-1 flex flex-wrap items-center gap-1.5">
          <Chip tone={tone}>{text}</Chip>
          <OriginChip origin={v.origin} />
          {v.payment && <PaymentChip status={v.payment} />}
        </p>
        {v.block && (
          <p className="mt-1 text-xs">
            <span className="font-semibold text-danger">{C.VACCINATION_BLOCKS[v.block].title}.</span>{" "}
            {C.VACCINATION_BLOCKS[v.block].how}
          </p>
        )}
      </div>
      {children}
    </li>
  );
}

/** Etapa 2: cada dose com a sua situação e a sua conferência. */
function Doses({ detail: d, zone, onDose }: { detail: Detail; zone: string; onDose: (entitlementId: string) => void }) {
  const { can } = useCenter();
  const { update } = useCenterUrl();
  const { attendance: a } = d;
  const open = a.doses.filter(pendingDose);
  const missing = unsold(a.doses);
  return (
    <section aria-labelledby="doses" className="space-y-3">
      <h3 id="doses" className="text-base font-semibold">
        {open.length
          ? `Falta conferir ${plural(open.length, "dose", "doses")}`
          : missing
            ? `Falta vender ${plural(missing, "dose", "doses")}`
            : "Nenhuma dose em aberto"}
      </h3>
      <Alerts alerts={d.alerts} />
      <ul aria-label="Doses deste atendimento" className="divide-y rounded-lg border">
        {a.doses.map((v, i) => (
          <DoseLine key={v.entitlementId ?? i} dose={v}>
            {pendingDose(v) && d.permissions.apply && (
              <Button
                size="sm"
                className="h-9"
                variant={v === open[0] ? "default" : "outline"}
                aria-label={`Conferir ${doseText(v)}`}
                onClick={() => onDose(v.entitlementId)}
              >
                Conferir dose
              </Button>
            )}
            {v.applicationId && can("applications.read") && (
              <Button
                size="sm"
                variant="outline"
                className="h-9"
                aria-label={`Ver registro de ${doseText(v)}`}
                onClick={() => update({ registro: v.applicationId })}
              >
                Ver registro
              </Button>
            )}
          </DoseLine>
        ))}
      </ul>
      {!!open.length && d.permissions.apply && (
        <p className="text-xs text-muted-foreground">Cada dose tem a sua conferência e a sua confirmação.</p>
      )}
      {d.transfers.length > 0 && <Transfers items={d.transfers} zone={zone} />}
    </section>
  );
}
/** A compra feita depois que a pessoa já tinha atendimento: não entra nele sozinha, e a tela não deixa esquecer. */
function Purchases({ detail: d, onDose }: { detail: Detail; onDose?: (entitlementId: string) => void }) {
  const doses = d.purchases.filter(pendingDose);
  if (!doses.length) return null;
  return (
    <section aria-labelledby="compras" className="space-y-2">
      <h3 id="compras" className="text-base font-semibold">
        Comprou hoje, fora deste atendimento
      </h3>
      <ul aria-label="Doses compradas hoje" className="divide-y rounded-lg border">
        {doses.map((v) => (
          <DoseLine key={v.entitlementId} dose={v}>
            {onDose && (
              <Button
                size="sm"
                variant="outline"
                className="h-9"
                aria-label={`Conferir ${doseText(v)}`}
                onClick={() => onDose(v.entitlementId)}
              >
                Conferir dose
              </Button>
            )}
          </DoseLine>
        ))}
      </ul>
      {!onDose && d.attendance.stage !== "done" && (
        <p className="text-xs text-muted-foreground">Quem iniciar o atendimento confere também esta compra.</p>
      )}
    </section>
  );
}
function Transfers({ items, zone }: { items: Detail["transfers"]; zone: string }) {
  return (
    <Details title="Quem já atendeu" aside={plural(items.length, "troca", "trocas")}>
      <ul className="space-y-2 text-sm">
        {items.map((t) => (
          <li key={t.at}>
            {dayAndHour(t.at, zone)}: de {t.from.name} para <span className="font-medium">{t.to.name}</span>
            <span className="block text-xs text-muted-foreground">{C.ATTENDANCE_TRANSFER_REASON_LABELS[t.reason]}</span>
          </li>
        ))}
      </ul>
    </Details>
  );
}

/** Outra pessoa está com o atendimento: diz quem é, e assumir pede o motivo, que fica no histórico. */
function Takeover({
  detail: d,
  zone,
  busy,
  onDone,
}: {
  detail: Detail;
  zone: string;
  /** Há uma conferência preenchida embaixo. */
  busy: boolean;
  onDone: () => void;
}) {
  const { api } = useCenter();
  const { attendance: a } = d;
  const saving = useSaving();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState<C.AttendanceTransferReason | "">("");
  const last = d.transfers.at(-1);
  const since = last?.at ?? a.startedAt;
  return (
    <div
      role="alert"
      className="space-y-3 rounded-lg border border-warning/50 bg-warning-soft p-3 text-sm text-warning"
    >
      <p>
        <strong className="block font-semibold">
          {a.professional
            ? `${a.professional.name} está com este atendimento`
            : "Outra pessoa está com este atendimento"}
          {since ? `, desde as ${hour(since, zone)}` : ""}.
        </strong>
        {busy
          ? "O que você preencheu continua abaixo, mas só quem está com o atendimento registra a dose."
          : "Para registrar, assuma o atendimento. A troca fica no histórico."}
      </p>
      {d.permissions.transfer && !asking && (
        <Button size="sm" variant="outline" className="h-9 bg-card text-foreground" onClick={() => setAsking(true)}>
          Assumir atendimento
        </Button>
      )}
      {asking && (
        <form
          method="post"
          className="space-y-3 rounded-lg bg-card p-3 text-foreground"
          onSubmit={(e) => {
            e.preventDefault();
            if (!reason) return saving.fail("Escolha o motivo da troca.", { reason: "Escolha o motivo." });
            const input = { version: a.version!, reason };
            void saving.run(
              input,
              (key) =>
                api.transfer(a.appointmentId!, input, key).catch((error: unknown) => {
                  // Recusada ou sem resposta: a tela mostra com quem ele está agora antes de outra tentativa.
                  onDone();
                  throw error;
                }),
              () => {
                toast.success("O atendimento está com você.");
                setAsking(false);
                onDone();
              },
            );
          }}
        >
          <SavingError saving={saving} />
          <SelectField
            id="motivo-da-troca"
            label="Motivo da troca"
            empty="Escolha"
            value={reason}
            error={saving.fields.reason}
            options={C.ATTENDANCE_TRANSFER_REASONS.map((r) => [r, C.ATTENDANCE_TRANSFER_REASON_LABELS[r]] as const)}
            onChange={(v) => setReason(v as C.AttendanceTransferReason)}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" className="h-9" onClick={() => setAsking(false)}>
              Cancelar
            </Button>
            <Button type="submit" size="sm" className="h-9" loading={saving.busy}>
              Confirmar a troca
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Paciente, comprador e responsável financeiro são pessoas diferentes, cada uma com o seu nome escrito. */
function Sales({ detail: d, zone, open }: { detail: Detail; zone: string; open: boolean }) {
  if (!d.sales.length) return null;
  return (
    <Details title="Compra, pacote e termo" aside={plural(d.sales.length, "venda", "vendas")} open={open || undefined}>
      <ul className="space-y-4">
        {d.sales.map((s) => (
          <li key={`${s.number}:${s.packageName ?? ""}`}>
            <Facts
              items={[
                ["Venda", `nº ${s.number} · ${dayAndHour(s.soldAt, zone)} · ${s.unit.name}`],
                ["Origem", s.packageName ?? "Sem pacote"],
                ["Termo do pacote", C.VACCINATION_TERM_STATUS_LABELS[s.term]],
                s.showsPeople && ["Comprador", s.buyer ?? "Não informado"],
                s.showsPeople && ["Responsável financeiro", s.financialResponsible ?? "O próprio comprador"],
              ]}
            />
          </li>
        ))}
      </ul>
    </Details>
  );
}

/** Depois de cada registro: a próxima dose da pessoa, ou a volta à fila. */
function NextDose({
  doses,
  apart,
  ended,
  onNext,
  onSee,
  onQueue,
}: {
  doses: readonly Dose[];
  /** Entre elas há compra de hoje fora do atendimento. */
  apart: boolean;
  ended: boolean;
  onNext: (entitlementId: string) => void;
  onSee: () => void;
  onQueue: () => void;
}) {
  const open = doses.filter(pendingDose);
  const next = open[0];
  const missing = unsold(doses);
  return (
    <section aria-label="Próximo passo" className="space-y-3 rounded-lg border p-3">
      <p className="text-sm">
        {next ? (
          <>
            <span className="font-semibold">
              {open.length === 1 ? "Falta 1 dose" : `Faltam ${open.length} doses`}{" "}
              {apart ? "desta pessoa." : "deste atendimento."}
            </span>{" "}
            Ela{open.length === 1 ? " continua não aplicada" : "s continuam não aplicadas"} até a sua própria
            confirmação.
          </>
        ) : missing && !ended ? (
          <>
            <span className="font-semibold">
              {missing === 1
                ? "Uma dose marcada ainda não foi vendida."
                : `${missing} doses marcadas ainda não foram vendidas.`}
            </span>{" "}
            O atendimento continua aberto: se {missing === 1 ? "ela não vai" : "elas não vão"} ser aplicada
            {missing === 1 ? "" : "s"} hoje, encerre-o.
          </>
        ) : (
          <span className="font-semibold">Todas as doses deste atendimento foram resolvidas. Ele está concluído.</span>
        )}
      </p>
      <div className="grid gap-2">
        {next && (
          <Button className="h-auto min-h-10 py-2 whitespace-normal" onClick={() => onNext(next.entitlementId)}>
            Conferir próxima dose: {doseText(next)}
          </Button>
        )}
        {(next || (missing > 0 && !ended)) && (
          <Button variant="outline" onClick={onSee}>
            Ver o atendimento
          </Button>
        )}
        <Button variant={next ? "outline" : "default"} onClick={onQueue}>
          Voltar à fila
        </Button>
      </div>
    </section>
  );
}

/** Encerrar com doses em aberto: elas não são consumidas, e a tela diz para onde vão. */
function EndDialog({
  kind,
  detail: d,
  onClose,
  onRefused,
  onDone,
}: {
  kind: "complete" | "leave";
  detail: Detail;
  onClose: () => void;
  /** Não valeu: o painel busca como o atendimento está agora. */
  onRefused: () => void;
  onDone: () => void;
}) {
  const { api } = useCenter();
  const { attendance: a, patient: p } = d;
  const { busy, error, act } = useMove(a.appointmentId!);
  const open = a.doses.filter((v) => v.status === "open");
  const leaving = kind === "leave";
  /** Outra pessoa mudou o atendimento enquanto a pergunta estava aberta. */
  const allowed = leaving ? d.permissions.leave : d.permissions.complete;
  return (
    <Modal
      title={leaving ? "A pessoa saiu sem ser atendida?" : "Encerrar o atendimento?"}
      description={p.name}
      onClose={onClose}
    >
      <div className="space-y-4 text-sm">
        <MoveError error={error} />
        {open.length > 0 && (
          <>
            <p>
              {open.length === 1 ? "Esta dose não vai ser aplicada" : "Estas doses não vão ser aplicadas"} nesta visita:
            </p>
            <ul className="list-disc space-y-1 pl-5 font-medium">
              {open.map((v, i) => (
                <li key={v.entitlementId ?? i}>{doseText(v)}</li>
              ))}
            </ul>
            <Note>
              {open.length === 1 ? "Ela continua contratada" : "Elas continuam contratadas"} e em aberto, sem consumir o
              pacote nem o estoque. O lote separado volta a ficar livre. Depois de encerrar, marque o retorno ou uma
              nova data.
            </Note>
          </>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {!allowed ? "Fechar" : leaving ? "Continuar na fila" : "Continuar o atendimento"}
          </Button>
          <Button
            type="button"
            loading={busy}
            disabled={!allowed}
            onClick={() =>
              void act(
                () => (leaving ? api.leave : api.complete)(a.appointmentId!, a.version!),
                (now) => now.attendance.status === (leaving ? "left" : "completed"),
              ).then((result) => {
                if (!result) return onRefused();
                toast.success(leaving ? `Saída de ${p.name} registrada.` : "Atendimento encerrado.");
                onDone();
              })
            }
          >
            {leaving ? "Registrar a saída" : "Encerrar atendimento"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Etapa 4: o que houve com cada dose e para onde vão as que não foram aplicadas. */
function Ended({ detail: d, zone, onQueue }: { detail: Detail; zone: string; onQueue: () => void }) {
  const { can } = useCenter();
  const { update, go } = useCenterUrl();
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const { attendance: a, patient: p } = d;
  const applied = a.doses.filter((v) => v.status === "applied").length;
  return (
    <section aria-labelledby="concluido" className="space-y-4">
      <Steps at={3} />
      <h3 id="concluido" className="flex items-center gap-2 text-base font-semibold">
        {a.status === "completed" ? (
          <CheckCircle2 className="size-5 text-success" aria-hidden="true" />
        ) : (
          <ShieldCheck className="size-5 text-muted-foreground" aria-hidden="true" />
        )}
        {a.status === "completed"
          ? `Atendimento encerrado: ${plural(applied, "dose aplicada", "doses aplicadas")}`
          : a.status === "left"
            ? "A pessoa saiu sem ser atendida"
            : "Este atendimento não está mais aberto"}
      </h3>
      <Facts
        items={[
          ["Chegada", a.arrivedAt ? dayAndHour(a.arrivedAt, zone) : "Sem registro"],
          ["Início", a.startedAt ? dayAndHour(a.startedAt, zone) : "Não começou"],
          !!a.finishedAt && ["Encerrado", dayAndHour(a.finishedAt, zone)],
          !!a.professional && ["Profissional", a.professional.name],
          ["Espera", a.waitMinutes === null ? "Sem registro" : minutesText(a.waitMinutes)],
          a.serviceMinutes !== null && ["Tempo em sala", minutesText(a.serviceMinutes)],
        ]}
      />
      <ul aria-label="Resultado de cada dose" className="divide-y rounded-lg border">
        {a.doses.map((v, i) => (
          <DoseLine key={v.entitlementId ?? i} dose={v}>
            <span className="flex flex-wrap gap-2">
              {v.applicationId && can("applications.read") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  aria-label={`Ver registro de ${doseText(v)}`}
                  onClick={() => update({ registro: v.applicationId })}
                >
                  Ver registro
                </Button>
              )}
              {v.status === "released" && v.entitlementId && can("applications.write") && (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  aria-label={`Programar retorno de ${doseText(v)}`}
                  onClick={() =>
                    setForecasting({ unitId: a.unit.id, person: p, vaccine: v.vaccine, entitlementId: v.entitlementId })
                  }
                >
                  Programar retorno
                </Button>
              )}
              {v.status === "released" && v.entitlementId && can("appointments.manage") && (
                <Button asChild size="sm" variant="outline" className="h-9">
                  <Link href={scheduleHref(p.personId, v.entitlementId)} aria-label={`Agendar ${doseText(v)}`}>
                    Agendar
                  </Link>
                </Button>
              )}
            </span>
          </DoseLine>
        ))}
      </ul>
      {d.transfers.length > 0 && <Transfers items={d.transfers} zone={zone} />}
      <div className="grid gap-2 @md:grid-cols-2">
        {can("applications.read") && (
          <Button variant="outline" onClick={() => go("carteira", { pessoa: p.personId })}>
            Ver carteira
          </Button>
        )}
        <Button onClick={onQueue}>Voltar à fila</Button>
      </div>
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => setForecasting(undefined)}
        />
      )}
    </section>
  );
}
