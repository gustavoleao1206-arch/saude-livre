"use client";
import { type ReactNode, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Details, Drawer, Facts, Loading, Problem, shortDate } from "@/features/finance/workspace/ui";
import { useKeyboardInset } from "@/features/patients/redesign/keyboard-inset";
import { useLoad } from "@/features/purchases/shared";
import { CodeReader, readLotNumber } from "@/features/stock/scan/code-reader";
import { ProblemError, problemFieldErrors } from "@/lib/api/problem";
import { suggestedDose } from "../flow";
import { PrintDocument } from "./documents";
import { ForecastDialog, type ForecastTarget } from "./forecast-dialog";
import {
  fromLocalInput,
  InputField,
  RadioCards,
  SavingError,
  SelectField,
  TextField,
  toLocalInput,
  useSaving,
} from "./form";
import { useOfficialLabel } from "../room/official-label";
import { LeaveQuestion, useLeaveGuard } from "./guard";
import { useRia } from "./ria";
import {
  ageText,
  Blocks,
  dayAndHour,
  doseNumber,
  hour,
  isUncertain,
  Note,
  originText,
  PaymentChip,
  useCenter,
} from "./shared";
import styles from "./center.module.css";
import { useCenterScope, useCenterUrl } from "./url";

const STEPS = ["Paciente", "Dose e lote", "Aplicação", "Confirmar"] as const;
/** As mesmas conferências, dentro das etapas do atendimento. */
const CHECKS = ["Paciente e triagem", "Vacina e lote", "Dados da aplicação", "Resumo e confirmação"] as const;
/** Em que etapa se resolve cada campo recusado pela API. */
const FIELD_STEP: Record<string, number> = {
  entitlementId: 0,
  guardianId: 0,
  screening: 0,
  screeningVersion: 0,
  riskConfirmation: 0,
  lotId: 1,
  verifiedLot: 1,
  lotReason: 1,
  dose: 2,
  route: 2,
  site: 2,
  appliedAt: 2,
  backdateReason: 2,
  notes: 2,
  guidance: 2,
  ria: 2,
};

/**
 * (ADR-0074) O que a sala por atendimento acrescenta à conferência: o atendimento em que a dose está e a pergunta ao sistema
 * depois de uma resposta perdida, antes de deixar gravar de novo. Sem isto, tudo funciona como na Central anterior.
 */
export interface DoseVisit {
  /** O atendimento em andamento: a API confere a pessoa, a unidade e quem está com ele. */
  appointmentId: string | null;
  /** As etapas do atendimento, com a de agora; no lugar das etapas da dose. */
  steps?: (stage: "check" | "record" | "done") => ReactNode;
  /** A pessoa já foi conferida nesta abertura do painel. */
  identified?: boolean;
  /** Os outros caminhos depois de gravar. */
  done?: (application: C.VaccineApplication) => ReactNode;
  back: string;
  recovery: {
    /** Só identificadores e a hora, para conferir depois de recarregar a página. */
    sending: (entitlementId: string) => void;
    answered: (entitlementId: string) => void;
    check: (entitlementId: string) => Promise<C.VaccinationDoseOutcome>;
    /** A hora do primeiro envio que ficou sem resposta, ou nulo. */
    since: (entitlementId: string) => string | null;
  };
  /** A dose está em um atendimento que já começou ou espera: a conferência continua lá. */
  onAttendance?: (appointmentId: string) => void;
  /** Outra pessoa assumiu, ou o atendimento terminou, enquanto a dose era conferida. */
  onConflict?: () => void;
}
/** O registro é de outra pessoa: quem estava registrando pode ter aplicado outra dose, e isso só gente resolve. */
export const NOT_YOURS =
  "O seu registro não foi gravado. Se você também aplicou esta dose, a pessoa pode ter recebido duas: avise a gerência agora.";
const PANELS = ["entitlementId", "atendimento"] as const;
interface DoseWorkProps {
  entitlementId: string;
  /** A dose foi registrada, ou pode ter sido. */
  onChanged: () => void;
  onClose: () => void;
  onNext: (entitlementId: string) => void;
  visit?: DoseVisit;
}
/**
 * A conferência e o registro de uma dose. Abrir, voltar e fechar não gravam nada: só a confirmação da última etapa registra
 * a aplicação, uma dose por vez.
 */
export function useDoseWork({ entitlementId, onChanged, onClose, onNext, visit }: DoseWorkProps) {
  const { api, session } = useCenter();
  const unitId = session.activeUnitId!;
  const [notice, setNotice] = useState<string>();
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  /** O que fazer se a pessoa confirmar a saída sem gravar. */
  const [leaving, setLeaving] = useState<{ go: () => void }>();
  /** A resposta da confirmação se perdeu: até prova em contrário, a dose pode ter sido registrada. */
  const [uncertain, setUncertain] = useState(false);
  const [applied, setApplied] = useState<C.VaccineApplication>();
  const state = useLoad(
    useCallback(async () => {
      const context = await api.dose(entitlementId, unitId);
      // Bloqueada: o painel explica o que falta, sem pedir os lotes.
      const options = context.blocks.some((b) => !b.startsWith("lot_"))
        ? null
        : await api.options(entitlementId, unitId);
      return { context, options };
    }, [api, entitlementId, unitId]),
  );
  const d = state.data;
  // Com a conferência já começada, a tela não troca de painel: o que foi respondido se perderia.
  const onAttendance = useEffectEvent((id: string) => {
    if (!dirty) visit?.onAttendance?.(id);
  });
  const booking = d?.context.dose.appointment;
  const visiting =
    booking && ["arrived", "in_service"].includes(booking.status) && d.context.dose.unit.id === unitId
      ? booking.id
      : null;
  useEffect(() => {
    if (visiting) onAttendance(visiting);
  }, [visiting]);
  const leave = (go: () => void) => {
    if (busy) return;
    if (dirty && !applied) setLeaving({ go });
    else go();
  };
  const close = () => leave(onClose);
  useLeaveGuard(dirty && !applied, close, PANELS);
  return {
    context: d?.context,
    applied,
    close,
    /** Sai por outro caminho, com a mesma pergunta quando há algo preenchido. */
    leave,
    body: (
      <>
        {state.loading && !d && <Loading />}
        {!state.loading && !!state.error && <Unavailable error={state.error} reload={state.reload} />}
        {notice && <Note tone="warning">{notice}</Note>}
        {d && applied && (
          <Done application={applied} context={d.context} visit={visit} onBack={onClose} onNext={onNext} />
        )}
        {d && !applied && (
          <Conference
            key={d.options?.screening.version ?? 0}
            context={d.context}
            options={d.options}
            visit={visit}
            onDirty={setDirty}
            onBusy={setBusy}
            uncertain={uncertain}
            onUncertain={() => {
              setUncertain(true);
              onChanged();
            }}
            onReload={(text) => {
              setNotice(text);
              state.reload();
            }}
            onDone={(a) => {
              setNotice(undefined);
              setApplied(a);
              onChanged();
            }}
            onClose={close}
          />
        )}
        {leaving && (
          <LeaveQuestion
            title={uncertain ? "Sair sem saber se registrou?" : "Sair sem registrar?"}
            description={
              uncertain
                ? "A resposta da confirmação não chegou, e a aplicação pode ter sido registrada. Procure a pessoa no Histórico antes de registrar de novo."
                : "O que foi preenchido nesta conferência não fica guardado. Nenhuma aplicação foi registrada."
            }
            stay="Continuar a conferência"
            leave={uncertain ? "Sair e conferir" : "Sair sem registrar"}
            onStay={() => setLeaving(undefined)}
            onLeave={leaving.go}
          />
        )}
      </>
    ),
  };
}
export function DosePanel(props: DoseWorkProps) {
  const { session } = useCenter();
  const { context: c, applied, close, body } = useDoseWork(props);
  const p = c?.patient;
  const today = C.localDateTimeOf(
    new Date(),
    session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
  ).date;
  return (
    <Drawer
      title={applied ? "Aplicação registrada" : (p?.name ?? "Conferir dose")}
      description={
        c && p ? (
          <span className="block">
            {applied && <span className="block font-semibold text-foreground">{p.name}</span>}
            <span className="block">
              {p.birthDate ? `Nascimento ${shortDate(p.birthDate)} · ` : ""}
              {ageText(p.birthDate, today)} · cód. {p.code}
            </span>
            <span className="block font-medium text-foreground">
              {c.dose.vaccine.name} · {doseNumber(c.dose.number, c.dose.count)}
            </span>
          </span>
        ) : (
          "Confira a pessoa, a dose e o lote antes de registrar."
        )
      }
      onClose={close}
    >
      {body}
    </Drawer>
  );
}
const tooOld = (iso: string) => Date.now() - Date.parse(iso) > C.APPLICATION_BACKDATE_MAX_DAYS * 86_400_000;
/** A dose já foi aplicada, cancelada ou não vale aqui: não é falha do sistema, e o painel diz isso. */
function Unavailable({ error, reload }: { error: unknown; reload: () => void }) {
  if (error instanceof ProblemError && error.status === 404)
    return (
      <Note tone="warning">
        Esta dose não está mais em aberto nesta unidade: já foi aplicada, foi cancelada ou é de outra unidade. Procure a
        pessoa no Histórico ou na Carteira digital.
      </Note>
    );
  return <Problem state={{ error, reload }} />;
}

function Conference({
  context: c,
  options: o,
  visit,
  uncertain,
  onDirty,
  onBusy,
  onUncertain,
  onReload,
  onDone,
  onClose,
}: {
  context: C.VaccinationDoseContext;
  options: C.ApplicationOptions | null;
  visit?: DoseVisit;
  uncertain: boolean;
  onDirty: (value: boolean) => void;
  onBusy: (value: boolean) => void;
  onUncertain: () => void;
  onReload: (notice: string) => void;
  onDone: (application: C.VaccineApplication) => void;
  onClose: () => void;
}) {
  const { api, session } = useCenter();
  const { timezone } = useCenterScope();
  const inset = useKeyboardInset();
  const saving = useSaving();
  const ria = useRia(o);
  const [step, setStepTo] = useState(0);
  const [errors, setErrors] = useState<Record<string, string>>({});

  /** Depois de uma resposta perdida: perguntando, sem resposta, não gravada ou não mais em aberto. */
  const [lost, setLost] = useState<LostState>();
  /** A dose já tem um registro, e ele é de outra pessoa. */
  const [taken, setTaken] = useState<NonNullable<C.VaccinationDoseOutcome["application"]>>();
  /** Depois de um envio sem resposta, "agora" é a hora dele: foi quando a dose foi administrada, e não a da repetição. */
  const [sentAt, setSentAt] = useState(() => visit?.recovery.since(c.dose.entitlementId) ?? null);
  const [identity, setIdentity] = useState(!!visit?.identified);
  const [guardianId, setGuardian] = useState("");
  const [answers, setAnswers] = useState<Record<string, C.ScreeningAnswer>>({});
  const [riskConfirmation, setRisk] = useState("");

  // O lote cujo frasco aberto já venceu só serve para a dose aplicada antes disso: nunca é o sugerido.
  const usable = o?.lots ?? [];
  const lots = [...usable, ...(o?.lateLots ?? [])];
  const [lotId, setLot] = useState(usable[0]?.lotId ?? "");
  const [scan, setScan] = useState("");
  const [verified, setVerified] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  const [lotReason, setLotReason] = useState("");

  const [dose, setDose] = useState<C.ApplicationDose>(suggestedDose(o?.previousDoses ?? []));
  const [route, setRoute] = useState<C.VaccineRoute>(o?.vaccine.route ?? "intramuscular");
  const [site, setSite] = useState<C.ApplicationSite | "">("");
  const [when, setWhen] = useState<"now" | "other">("now");
  const [at, setAt] = useState("");
  const [backdateReason, setBackdateReason] = useState("");
  const [notes, setNotes] = useState("");
  const [guidance, setGuidance] = useState("");
  const [sure, setSure] = useState(false);
  /** "Os dados acima estão certos" vale para o que estava na tela: ao sair da confirmação, a marca cai. */
  const setStep = (next: number) => {
    if (next !== 3) setSure(false);
    setStepTo(next);
  };

  const heading = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else {
      heading.current?.focus();
      heading.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [step]);

  const questions = o?.screening.questions ?? [];
  const stopped = questions.some((q) => q.blocking && answers[q.id] === q.riskAnswer);
  const risk = questions.some((q) => !q.blocking && answers[q.id] === q.riskAnswer);
  const lot = lots.find((l) => l.lotId === lotId);
  const closedAt = (id?: string) => o?.lateLots?.find((l) => l.lotId === id)?.openVial?.expiresAt;
  const vialClosedAt = closedAt(lot?.lotId);
  const outsideFefo = !!lot && !vialClosedAt && lot.lotId !== usable[0]?.lotId;
  const minor = !!c.patient?.isMinor;
  const guardians = c.patient?.guardians ?? [];
  const appliedAt = when === "other" ? fromLocalInput(at, timezone) : sentAt;
  const late = !!appliedAt && C.isBackdated(appliedAt, new Date());
  // O estoque pode ter mudado depois da conferência: sem lote, a etapa 2 explica.
  const blocks = c.blocks;
  const ready = !blocks.length && !!o;

  function pickLot(id: string, message = "") {
    setLot(id);
    // "Agora" não vale para o frasco vencido: a hora é a que a pessoa informar.
    if (closedAt(id)) {
      if (when === "now") setWhen("other");
    } else if (vialClosedAt && !at) setWhen("now");
    setVerified(false);
    setMismatch(false);
    setLotReason("");
    setScan(message);
    setErrors({});
    onDirty(true);
  }
  function check(current: number) {
    const e: Record<string, string> = {};
    if (current === 0) {
      if (!identity) e.identity = "Confirme a pessoa antes de continuar.";
      if (minor && !guardianId) e.guardianId = "Selecione o responsável presente.";
      if (questions.some((q) => !answers[q.id])) e.screening = "Responda a todas as perguntas da triagem.";
      if (stopped) e.screening = "Uma resposta da triagem impede a aplicação agora. Procure o responsável técnico.";
      if (risk && riskConfirmation.trim().length < 3)
        e.riskConfirmation = "Escreva por que a aplicação pode seguir (mínimo de 3 caracteres).";
    }
    if (current === 1) {
      if (!lot) e.lotId = "Selecione um lote disponível.";
      else if (mismatch)
        e.lotId = "A validade lida é diferente da do cadastro. Confira o frasco e leia o código certo.";
      else if (!verified) e.verifiedLot = "Confira o lote e a validade no frasco antes de continuar.";
      if (outsideFefo && lotReason.trim().length < 3)
        e.lotReason = "Escreva por que usar outro lote (mínimo de 3 caracteres).";
    }
    if (current === 2) {
      if (!site) e.site = "Selecione o local da aplicação.";
      if (vialClosedAt && when === "now")
        e.hora = `O frasco aberto deste lote venceu em ${dayAndHour(vialClosedAt, timezone)}. Escolha “Outra hora” e informe quando a dose foi aplicada.`;
      if (when === "now" && late) {
        if (!c.permissions.backdate)
          e.hora = `O primeiro envio foi há mais de ${C.APPLICATION_TIME_TOLERANCE_MINUTES} minutos: só quem pode corrigir aplicações registra. Peça à gerência.`;
        if (backdateReason.trim().length < 3)
          e.backdateReason = "Escreva por que o registro está sendo feito depois (mínimo de 3 caracteres).";
      }
      if (when === "other") {
        if (!appliedAt) e.appliedAt = "Informe o dia e a hora da aplicação.";
        else if (new Date(appliedAt) > new Date()) e.appliedAt = "A hora da aplicação não pode ser no futuro.";
        else if (late && !c.permissions.backdate)
          e.appliedAt = `Mais de ${C.APPLICATION_TIME_TOLERANCE_MINUTES} minutos atrás, só quem pode corrigir aplicações registra. Peça à gerência.`;
        else if (vialClosedAt && appliedAt >= vialClosedAt)
          e.appliedAt = `O frasco aberto deste lote venceu em ${dayAndHour(vialClosedAt, timezone)}. Informe uma hora anterior, ou volte e escolha outro lote.`;
        else if (tooOld(appliedAt))
          e.appliedAt = `O registro pode ser feito até ${C.APPLICATION_BACKDATE_MAX_DAYS} dias depois da aplicação.`;
        if (late && backdateReason.trim().length < 3)
          e.backdateReason = "Escreva por que o registro está sendo feito depois (mínimo de 3 caracteres).";
      }
      for (const [key, text] of [
        ["notes", notes],
        ["guidance", guidance],
      ] as const)
        if (text.trim() && text.trim().length < 3) e[key] = "Escreva ao menos 3 caracteres, ou deixe em branco.";
    }
    if (current === 3 && !sure) e.sure = "Marque que a dose foi administrada.";
    return e;
  }
  function advance() {
    const e = check(step);
    setErrors(e);
    if (Object.keys(e).length) {
      saving.fail("Falta conferir o que está indicado abaixo.");
      return;
    }
    saving.clear();
    if (step < 3) setStep(step + 1);
    else void submit();
  }
  async function submit() {
    if (!o || !lot || !site) return;
    for (const s of [0, 1, 2]) {
      const e = check(s);
      if (Object.keys(e).length) {
        setErrors(e);
        setStep(s);
        saving.fail("Falta conferir o que está indicado abaixo.");
        return;
      }
    }
    const input: C.ApplicationCreateRequest = {
      unitId: session.activeUnitId!,
      entitlementId: o.entitlementId,
      lotId: lot.lotId,
      dose,
      route,
      site,
      guardianId: guardianId || null,
      ...(ria.value ? { ria: ria.value } : {}),
      screeningVersion: o.screening.version,
      screening: questions.map((q) => ({ questionId: q.id, answer: answers[q.id]! })),
      riskConfirmation: risk ? riskConfirmation : null,
      lotReason: outsideFefo ? lotReason : null,
      verifiedLot: { lotNumber: lot.lotNumber, expiresOn: lot.expiresOn },
      ...(appliedAt ? { appliedAt } : {}),
      backdateReason: late ? backdateReason : null,
      notes: notes || null,
      guidance: guidance || null,
      ...(visit?.appointmentId ? { appointmentId: visit.appointmentId } : {}),
    };
    onBusy(true);
    const sending = new Date().toISOString();
    visit?.recovery.sending(o.entitlementId);
    await saving.run(
      input,
      async (key) => {
        try {
          return await api.apply(input, key);
        } catch (e) {
          if (isUncertain(e)) {
            onUncertain();
            if (visit) {
              setSentAt((before) => before ?? sending);
              void verify();
            }
          } else visit?.recovery.answered(o.entitlementId);
          if (e instanceof ProblemError) {
            if (e.code.startsWith("attendance.")) visit?.onConflict?.();
            // A dose deixou de estar em aberto: o primeiro envio pode ter entrado, ou outra pessoa registrou.
            if (visit && e.code === "application.entitlement_unavailable") void verify();
            if (e.code === "application.screening_outdated")
              onReload(
                "A triagem mudou enquanto você conferia. Os dados foram carregados de novo: responda outra vez.",
              );
            if (e.code === "application.lot_unavailable") {
              setVerified(false);
              setLot("");
              setStep(1);
              onReload(
                "O lote escolhido não tem mais dose livre. Os lotes foram carregados de novo: confira outra vez.",
              );
            }
            const target = problemFieldErrors(e)[0]?.path.split(".")[0];
            if (target && FIELD_STEP[target] !== undefined) setStep(FIELD_STEP[target]);
          }
          throw e;
        }
      },
      (a) => {
        visit?.recovery.answered(o.entitlementId);
        onDirty(false);
        onDone(a);
      },
    );
    onBusy(false);
  }
  /**
   * A resposta não chegou. Antes de gravar de novo, pergunta ao sistema o que houve com esta dose; enquanto não souber, o
   * que foi preenchido fica como está e nada é reenviado.
   */
  async function verify() {
    if (!o || !visit) return;
    setLost("checking");
    try {
      const { state, application } = await visit.recovery.check(o.entitlementId);
      if (state === "applied" && application && !application.mine) {
        visit.recovery.answered(o.entitlementId);
        saving.clear();
        onDirty(false);
        setTaken(application);
        setLost("taken");
        return;
      }
      if (state === "applied" && application) {
        const { application: saved } = await api.record(application.id);
        visit.recovery.answered(o.entitlementId);
        saving.clear();
        onDirty(false);
        onDone(saved);
        return;
      }
      if (state !== "open") visit.recovery.answered(o.entitlementId);
      setLost(state === "open" ? "open" : "closed");
    } catch {
      setLost("unknown");
    }
  }
  const err = (key: string) => errors[key] ?? saving.fields[key];
  /** Nada mais será gravado daqui. */
  const ended = lost === "closed" || lost === "taken";

  return (
    <form
      method="post"
      autoComplete="off"
      className="min-w-0 space-y-5"
      onChange={() => onDirty(true)}
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) advance();
      }}
    >
      {ready && visit?.steps?.(step < 2 ? "check" : "record")}
      {ready && !visit?.steps && (
        <ol aria-label="Etapas do atendimento" className={styles.steps}>
          {STEPS.map((label, i) => (
            <li
              key={label}
              aria-current={i === step ? "step" : undefined}
              className={cn(
                "rounded-lg px-2 py-1.5 text-center text-xs font-medium",
                i === step
                  ? "bg-primary text-primary-foreground"
                  : i < step
                    ? "bg-success-soft text-success"
                    : "bg-muted text-muted-foreground",
              )}
            >
              <span className="sr-only">{i < step ? "Conferida: " : ""}</span>
              {i + 1}. {label}
            </li>
          ))}
        </ol>
      )}
      <Blocks codes={blocks} />
      {!(visit && saving.uncertain) && <SavingError saving={saving} />}
      {visit && lost && <Lost state={lost} taken={taken} timezone={timezone} />}
      {!visit && uncertain && !saving.uncertain && (
        <Note tone="warning">
          Uma confirmação foi enviada, e a resposta não chegou: a aplicação pode ter sido registrada. Procure a pessoa
          no Histórico antes de confirmar com outros dados.
        </Note>
      )}
      {ready && (
        <h3 ref={heading} tabIndex={-1} className="text-base font-semibold outline-none">
          {visit?.steps ? CHECKS[step] : `${step + 1}. ${STEPS[step]}`}
        </h3>
      )}
      <fieldset disabled={saving.busy || (!!lost && lost !== "open")} className="min-w-0 space-y-5">
        {(step === 0 || !ready) && (
          <>
            {!!c.alerts.length && (
              <ul aria-label="Alertas registrados" className="space-y-2">
                {c.alerts.map((a, i) => (
                  <li key={i} className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
                    <span className="font-semibold">{C.VACCINATION_ALERT_LABELS[a.kind]}</span> · {a.vaccineName},{" "}
                    {shortDate(a.on)}
                  </li>
                ))}
              </ul>
            )}
            {!!o?.rndsMissing?.length && (
              <Note tone="warning">
                Para o envio ao DataSUS, falta: {o.rndsMissing.join(", ")}. A aplicação pode ser registrada; o envio
                fica pendente.
              </Note>
            )}
            <SaleFacts context={c} />
            {ready && (
              <>
                <label
                  className={cn(
                    "flex min-h-11 items-start gap-3 rounded-lg border p-3 text-sm font-medium",
                    err("identity") && "border-danger",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={identity}
                    onChange={(e) => setIdentity(e.target.checked)}
                    aria-describedby={err("identity") ? "identity-error" : undefined}
                    aria-invalid={err("identity") ? true : undefined}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                  />
                  <span>
                    Confirmei o nome e o nascimento com {minor ? "o responsável" : "a pessoa"}
                    {err("identity") && (
                      <span id="identity-error" role="alert" className="block font-normal text-danger">
                        {err("identity")}
                      </span>
                    )}
                  </span>
                </label>
                {minor && (
                  <SelectField
                    id="guardianId"
                    label="Responsável presente (obrigatório para menor de idade)"
                    empty="Selecione o responsável"
                    value={guardianId}
                    options={guardians.map((g) => [g.id, g.displayName])}
                    error={err("guardianId")}
                    onChange={setGuardian}
                  />
                )}
                <Screening
                  version={o.screening.version}
                  questions={questions}
                  answers={answers}
                  error={err("screening")}
                  stopped={stopped}
                  onAnswer={(id, answer) => setAnswers((a) => ({ ...a, [id]: answer }))}
                />
                {risk && !stopped && (
                  <TextField
                    id="riskConfirmation"
                    label="Por que a aplicação pode seguir"
                    max={300}
                    value={riskConfirmation}
                    error={err("riskConfirmation")}
                    hint="Uma resposta pede atenção. O texto fica no registro com o seu nome."
                    onChange={setRisk}
                  />
                )}
              </>
            )}
            <PatientHistory entries={c.history} />
          </>
        )}
        {ready && step === 1 && (
          <>
            <CodeReader
              onRead={(value) => {
                const number = readLotNumber(value);
                const found = lots.filter((l) => C.normalizeLotNumber(l.lotNumber) === C.normalizeLotNumber(number));
                const match = found.length === 1 ? found[0] : undefined;
                if (!match) {
                  pickLot(
                    "",
                    number
                      ? `O lote ${number} não pode ser aplicado aqui: pode estar vencido, bloqueado, reservado para outra pessoa ou ser de outra vacina.`
                      : "Leia um código que tenha o lote, ou digite o número.",
                  );
                  return;
                }
                const wrong = !!value.reading.expiresOn && value.reading.expiresOn !== match.expiresOn;
                pickLot(
                  match.lotId,
                  wrong
                    ? `A validade do código (${shortDate(value.reading.expiresOn!)}) é diferente da do cadastro (${shortDate(match.expiresOn)}). Confira o frasco.`
                    : `Lote ${match.lotNumber} encontrado.`,
                );
                setMismatch(wrong);
              }}
            />
            <p role="status" className="text-sm">
              {scan}
            </p>
            {!usable.length && (
              <Note tone="warning">
                Nenhum lote pode ser aplicado agora: o frasco aberto venceu. Continue só se a dose foi aplicada antes
                disso e falta registrar.
              </Note>
            )}
            <RadioCards
              name="lote"
              legend="Lote"
              value={lotId}
              error={err("lotId")}
              options={lots.map((l, i) => ({
                id: l.lotId,
                label: `${l.lotNumber} · validade ${shortDate(l.expiresOn)}`,
                hint: (
                  <>
                    {l.tradeName} · {l.manufacturer} · {l.availableDoses.toLocaleString("pt-BR")}{" "}
                    {closedAt(l.lotId)
                      ? `${l.availableDoses === 1 ? "dose" : "doses"} no frasco`
                      : l.availableDoses === 1
                        ? "dose disponível"
                        : "doses disponíveis"}
                    {l.reserved && " · Reservado para esta dose"}
                    {closedAt(l.lotId) && (
                      <span className="block font-medium text-warning">
                        O frasco aberto venceu em {dayAndHour(closedAt(l.lotId)!, timezone)}: só para a dose aplicada
                        antes disso
                      </span>
                    )}
                    {l.openVial &&
                      !closedAt(l.lotId) &&
                      ` · Frasco aberto: ${l.openVial.remainingDoses.toLocaleString("pt-BR")} ${l.openVial.remainingDoses === 1 ? "dose" : "doses"} até ${hour(l.openVial.expiresAt, timezone)}`}
                    {i === 0 && !!usable.length && (
                      <span className="block font-medium text-success">
                        {l.openVial
                          ? "Use primeiro: o frasco já está aberto"
                          : l.reserved
                            ? "Use primeiro: está separado para esta dose"
                            : "Use primeiro: vence antes dos outros"}
                      </span>
                    )}
                  </>
                ),
              }))}
              onChange={(id) => pickLot(id)}
            />
            {outsideFefo && (
              <TextField
                id="lotReason"
                label="Por que usar outro lote"
                max={300}
                value={lotReason}
                error={err("lotReason")}
                hint="A troca fica no registro. A reserva do outro lote, se houver, é liberada."
                onChange={setLotReason}
              />
            )}
            {lot && (
              <label
                className={cn(
                  "flex min-h-11 items-start gap-3 rounded-lg border p-3 text-sm font-medium",
                  err("verifiedLot") && !verified && "border-danger",
                )}
              >
                <input
                  type="checkbox"
                  checked={verified}
                  disabled={mismatch}
                  onChange={(e) => setVerified(e.target.checked)}
                  aria-invalid={err("verifiedLot") && !verified ? true : undefined}
                  aria-describedby={err("verifiedLot") && !verified ? "verifiedLot-error" : undefined}
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                />
                <span>
                  Conferi no frasco: lote {lot.lotNumber}, validade {shortDate(lot.expiresOn)}
                  {mismatch && (
                    <span className="block font-normal text-danger">
                      Leia o código de novo ou escolha o lote certo.
                    </span>
                  )}
                  {err("verifiedLot") && !verified && (
                    <span id="verifiedLot-error" role="alert" className="block font-normal text-danger">
                      {err("verifiedLot")}
                    </span>
                  )}
                </span>
              </label>
            )}
          </>
        )}
        {ready && step === 2 && (
          <>
            <div className="grid gap-4 @md:grid-cols-2">
              <SelectField
                id="dose"
                label="Dose do esquema"
                value={dose}
                options={Object.entries(C.APPLICATION_DOSE_LABELS)}
                error={err("dose")}
                onChange={(v) => setDose(v as C.ApplicationDose)}
              />
              <SelectField
                id="route"
                label="Via de administração"
                value={route}
                options={Object.entries(C.VACCINE_ROUTE_LABELS)}
                error={err("route")}
                onChange={(v) => setRoute(v as C.VaccineRoute)}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              A dose foi sugerida pelo que já está registrado aqui. Confira o cartão da pessoa.
            </p>
            <SelectField
              id="site"
              label="Local da aplicação"
              empty="Selecione o local"
              value={site}
              options={Object.entries(C.APPLICATION_SITE_LABELS)}
              error={err("site")}
              onChange={(v) => setSite(v as C.ApplicationSite)}
            />
            <RadioCards
              name="hora"
              legend="Hora da aplicação"
              value={when}
              error={err("hora")}
              options={[
                sentAt
                  ? {
                      id: "now",
                      label: `No primeiro envio, ${dayAndHour(sentAt, timezone)}`,
                      hint: "A resposta dele não chegou. A repetição guarda a hora em que a dose foi aplicada",
                    }
                  : { id: "now", label: "Agora", hint: "Vale a hora do sistema quando você confirmar" },
                { id: "other", label: "Outra hora", hint: "A dose foi aplicada antes deste registro" },
              ]}
              onChange={(v) => {
                setWhen(v);
                if (v === "other" && !at && !vialClosedAt) setAt(toLocalInput(new Date(), timezone));
              }}
            />
            {when === "other" && (
              <InputField
                id="appliedAt"
                label="Dia e hora em que a dose foi aplicada"
                type="datetime-local"
                value={at}
                max={toLocalInput(new Date(), timezone)}
                error={err("appliedAt")}
                hint={`Vendida em ${dayAndHour(c.sale.soldAt, timezone)}. A hora da gravação fica registrada à parte.`}
                onChange={setAt}
              />
            )}
            {late && (
              <TextField
                id="backdateReason"
                label="Por que o registro está sendo feito depois"
                max={300}
                value={backdateReason}
                error={err("backdateReason")}
                onChange={setBackdateReason}
              />
            )}
            <Facts
              items={[
                ["Profissional", session.user.name],
                ["Unidade", c.unit.name],
              ]}
            />
            <Details title="Observações e orientações" aside="Opcional">
              <div className="space-y-4">
                <TextField
                  id="notes"
                  label="Observações do atendimento"
                  max={2000}
                  value={notes}
                  error={err("notes")}
                  hint="Só quem aplica ou corrige nesta unidade pode ler."
                  onChange={setNotes}
                />
                <TextField
                  id="guidance"
                  label="Orientações dadas à pessoa"
                  max={2000}
                  value={guidance}
                  error={err("guidance")}
                  hint="Saem no comprovante."
                  onChange={setGuidance}
                />
              </div>
            </Details>
            {ria.fields}
          </>
        )}
        {ready && step === 3 && lot && site && (
          <>
            <div className="rounded-xl border-2 border-primary/30 p-4">
              <Facts
                items={[
                  ["Paciente", c.patient!.name],
                  ["Vacina", c.dose.vaccine.name],
                  ["Dose", C.APPLICATION_DOSE_LABELS[dose]],
                  ["Lote", lot.lotNumber],
                  ["Validade", shortDate(lot.expiresOn)],
                  ["Produto", `${lot.tradeName} · ${lot.manufacturer}`],
                  ["Via e local", `${C.VACCINE_ROUTE_LABELS[route]} · ${C.APPLICATION_SITE_LABELS[site]}`],
                  ["Hora da aplicação", appliedAt ? dayAndHour(appliedAt, timezone) : "Agora, ao confirmar"],
                  ["Unidade", c.unit.name],
                  ["Profissional", session.user.name],
                  !!guardianId && ["Responsável presente", guardians.find((g) => g.id === guardianId)?.displayName],
                  risk && ["Resposta que pede atenção", riskConfirmation],
                  outsideFefo && ["Motivo do lote", lotReason],
                  late && ["Motivo do registro posterior", backdateReason],
                ]}
              />
            </div>
            <label
              className={cn(
                "flex min-h-11 items-start gap-3 rounded-lg border p-3 text-sm font-medium",
                err("sure") && !sure && "border-danger",
              )}
            >
              <input
                type="checkbox"
                checked={sure}
                onChange={(e) => setSure(e.target.checked)}
                aria-invalid={err("sure") && !sure ? true : undefined}
                aria-describedby={err("sure") && !sure ? "sure-error" : undefined}
                className="mt-0.5 size-4 shrink-0 accent-primary"
              />
              <span>
                A dose já foi administrada, e os dados acima estão certos
                {err("sure") && !sure && (
                  <span id="sure-error" role="alert" className="block font-normal text-danger">
                    {err("sure")}
                  </span>
                )}
              </span>
            </label>
            <p className="text-xs text-muted-foreground">
              Ao confirmar, sai uma dose do lote {lot.lotNumber} e uma dose contratada desta pessoa. Registre só depois
              de aplicar.
            </p>
          </>
        )}
      </fieldset>
      <div
        style={{ bottom: inset }}
        className="sticky -mx-4 -mb-5 flex flex-wrap justify-between gap-3 border-t bg-card px-4 py-3 sm:-mx-6 sm:px-6"
      >
        <Button
          type="button"
          variant="outline"
          disabled={saving.busy}
          onClick={() => {
            if (!ready || step === 0 || ended) onClose();
            else {
              saving.clear();
              setErrors({});
              setStep(step - 1);
            }
          }}
        >
          {ready && step > 0 && !ended ? "Voltar" : (visit?.back ?? "Fechar")}
        </Button>
        {ready && (lost === "checking" || lost === "unknown") ? (
          <Button key="verify" type="button" loading={lost === "checking"} onClick={() => void verify()}>
            Conferir a gravação
          </Button>
        ) : (
          ready &&
          !ended && (
            <Button type="submit" loading={saving.busy} disabled={(step === 0 && stopped) || (step === 1 && mismatch)}>
              {step < 3 ? "Continuar" : lost === "open" ? "Gravar este registro de novo" : "Confirmar aplicação"}
            </Button>
          )
        )}
      </div>
    </form>
  );
}

/** O que o sistema respondeu sobre a gravação sem resposta. Nunca orienta aplicar outra dose. */
type LostState = "checking" | "unknown" | "open" | "closed" | "taken";
function Lost({
  state,
  taken: a,
  timezone,
}: {
  state: LostState;
  taken?: NonNullable<C.VaccinationDoseOutcome["application"]>;
  timezone: string;
}) {
  return (
    <div role="alert">
      <Note tone="warning">
        {state === "checking" && "A resposta não chegou. Conferindo no sistema se a aplicação foi registrada…"}
        {state === "unknown" &&
          "Ainda não dá para saber se a aplicação foi registrada: o sistema não respondeu. O que você preencheu continua aqui. Toque em “Conferir a gravação” quando a conexão voltar. Não aplique outra dose."}
        {state === "open" &&
          "O sistema confirmou que a aplicação ainda não foi registrada. Se a dose já foi administrada, grave este registro de novo, com os mesmos dados. Não aplique outra dose."}
        {state === "closed" &&
          "Esta dose não está mais em aberto aqui: foi cancelada ou aplicada em outra unidade. Nada será gravado daqui. Procure a pessoa no Histórico ou fale com a gerência."}
        {state === "taken" && (
          <>
            <strong className="block font-semibold">
              {a
                ? `${a.vaccinatorName} já registrou esta dose, em ${dayAndHour(a.appliedAt, timezone)}, com o lote ${a.lotNumber}.`
                : "Outra pessoa já registrou esta dose."}
            </strong>
            {NOT_YOURS}
          </>
        )}
      </Note>
    </div>
  );
}

function SaleFacts({ context: c }: { context: C.VaccinationDoseContext }) {
  const { timezone } = useCenterScope();
  const d = c.dose;
  return (
    <Details
      title="Compra, pacote e agenda"
      aside={d.origin.kind === "package" ? "Pacote" : "Avulsa"}
      open={c.blocks.length > 0 || undefined}
    >
      <div className="space-y-3">
        <Facts
          items={[
            ["Origem", originText(d.origin)],
            ["Venda", `nº ${c.sale.number} · ${dayAndHour(c.sale.soldAt, timezone)} · ${d.soldUnit.name}`],
            !!d.packageBalance && [
              "Saldo do pacote",
              `${d.packageBalance.applied} de ${d.packageBalance.total} aplicadas · ${d.packageBalance.open} em aberto`,
            ],
            !!d.usableUntil && ["Usar até", shortDate(d.usableUntil)],
            ["Agendamento", d.appointment ? dayAndHour(d.appointment.startsAt, timezone) : "Sem horário marcado"],
            !!d.reservedLot && ["Lote reservado", d.reservedLot],
            ["Termo do pacote", C.VACCINATION_TERM_STATUS_LABELS[c.term]],
            c.sale.showsPeople && ["Comprador", c.sale.buyer ?? "Não informado"],
            c.sale.showsPeople && ["Responsável financeiro", c.sale.financialResponsible ?? "O próprio comprador"],
            !!d.payment && ["Pagamento", <PaymentChip key="payment" status={d.payment} />],
          ]}
        />
        {d.soldUnit.id !== c.unit.id && (
          <Note>
            Vendida em {d.soldUnit.name} e aplicada em {c.unit.name}: a dose sai do estoque de {c.unit.name}, sem nova
            venda e sem nova cobrança. O acerto entre as unidades é automático.
          </Note>
        )}
      </div>
    </Details>
  );
}
function PatientHistory({ entries }: { entries: C.VaccinationDoseContext["history"] }) {
  const same = entries.filter((e) => e.sameSeries).length;
  return (
    <Details
      title="Doses já registradas"
      aside={`${entries.length} no total · ${same} desta vacina`}
      open={same > 0 || undefined}
    >
      {entries.length ? (
        <ul className="divide-y text-sm">
          {entries.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className={e.sameSeries ? "font-semibold" : ""}>
                {e.vaccineName} · {C.APPLICATION_DOSE_LABELS[e.dose]}
              </span>
              <span className="text-xs text-muted-foreground">
                {shortDate(e.on)} · {e.source === "external" ? `Outro local: ${e.place}` : e.place}
                {e.lotNumber ? ` · lote ${e.lotNumber}` : ""}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm">Nenhuma dose registrada para esta pessoa. Confira o cartão em papel.</p>
      )}
    </Details>
  );
}
function Screening({
  version,
  questions,
  answers,
  error,
  stopped,
  onAnswer,
}: {
  version: number;
  questions: C.ApplicationOptions["screening"]["questions"];
  answers: Record<string, C.ScreeningAnswer>;
  error?: string;
  stopped: boolean;
  onAnswer: (id: string, answer: C.ScreeningAnswer) => void;
}) {
  return (
    <section aria-labelledby="triagem" aria-describedby={error ? "screening-error" : undefined} className="space-y-3">
      <h4 id="triagem" className="text-sm font-semibold">
        Triagem{" "}
        <span className="font-normal text-muted-foreground">
          · versão {version}, a validar pelo responsável técnico
        </span>
      </h4>
      <ul className="divide-y rounded-lg border">
        {questions.map((q) => (
          <li key={q.id} className="p-3">
            <fieldset className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <legend className="float-left min-w-0 flex-1 basis-56 text-sm">{q.text}</legend>
              <span className="flex gap-2">
                {(["yes", "no"] as const).map((a) => (
                  <label
                    key={a}
                    className={cn(
                      "flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm focus-within:ring-2 focus-within:ring-ring",
                      answers[q.id] === a &&
                        (a === q.riskAnswer
                          ? "border-warning bg-warning-soft text-warning"
                          : "border-primary bg-secondary"),
                    )}
                  >
                    <input
                      type="radio"
                      name={`triagem-${q.id}`}
                      checked={answers[q.id] === a}
                      onChange={() => onAnswer(q.id, a)}
                      className="size-4 accent-primary"
                    />
                    {a === "yes" ? "Sim" : "Não"}
                  </label>
                ))}
              </span>
            </fieldset>
          </li>
        ))}
      </ul>
      {error && !stopped && (
        <p id="screening-error" role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {stopped && (
        <p
          role="alert"
          className="rounded-lg border border-danger/50 bg-danger-soft p-3 text-sm font-medium text-danger"
        >
          Uma resposta impede a aplicação agora. Procure o responsável técnico. Nada foi registrado.
        </p>
      )}
    </section>
  );
}

/** Depois de gravar: o que fazer a seguir, sem repetir a aplicação. */
function Done({
  application: a,
  context: c,
  visit,
  onBack,
  onNext,
}: {
  application: C.VaccineApplication;
  context: C.VaccinationDoseContext;
  visit?: DoseVisit;
  onBack: () => void;
  onNext: (entitlementId: string) => void;
}) {
  const { can } = useCenter();
  const { timezone } = useCenterScope();
  const { go } = useCenterUrl();
  const official = useOfficialLabel();
  const [printing, setPrinting] = useState<"receipt" | "label">();
  const [forecasting, setForecasting] = useState<ForecastTarget>();
  const ok = useRef<HTMLParagraphElement>(null);
  useEffect(() => ok.current?.focus(), []);
  const next = c.siblings.find((s) => s.sameItem && s.number === c.dose.number + 1);
  const person = c.patient!;
  return (
    <div className="space-y-5">
      {visit?.steps?.("done")}
      <p
        ref={ok}
        tabIndex={-1}
        role="status"
        className="flex gap-3 rounded-lg bg-success-soft p-3 text-sm font-medium text-success outline-none"
      >
        <CheckCircle2 className="mt-0.5 size-5 shrink-0" aria-hidden="true" />A aplicação foi registrada, e uma dose
        saiu do lote {a.lot.number}.
      </p>
      <Facts
        items={[
          ["Vacina", `${a.vaccine.name} · ${C.APPLICATION_DOSE_LABELS[a.dose]}`],
          ["Lote", `${a.lot.number} · validade ${shortDate(a.lot.expiresOn)}`],
          ["Aplicada em", `${dayAndHour(a.applied.at, timezone)} · ${a.unit.name}`],
          [
            "Profissional",
            `${a.applied.name} · ${a.vaccinatorRegistry.council} ${a.vaccinatorRegistry.number}/${a.vaccinatorRegistry.uf}`,
          ],
          !!a.officialRecord && ["Envio ao DataSUS", official(a.officialRecord)],
        ]}
      />
      {visit?.done?.(a)}
      <div className="grid gap-2 @md:grid-cols-2">
        {can("applications.read") && (
          <>
            <Button variant="outline" onClick={() => setPrinting("receipt")}>
              Emitir comprovante
            </Button>
            <Button variant="outline" onClick={() => setPrinting("label")}>
              Imprimir etiqueta
            </Button>
            <Button
              variant="outline"
              onClick={() => go("carteira", { pessoa: person.personId, entitlementId: null, atendimento: null })}
            >
              Ver carteira
            </Button>
          </>
        )}
        <Button
          variant="outline"
          onClick={() =>
            setForecasting({
              unitId: c.unit.id,
              person,
              vaccine: c.dose.vaccine,
              entitlementId: next?.entitlementId ?? null,
            })
          }
        >
          Programar retorno
        </Button>
        {!visit?.done && (
          <Button className="@md:col-span-2" onClick={onBack}>
            Voltar à fila
          </Button>
        )}
      </div>
      {!visit?.done && c.siblings.length > 0 && (
        <section aria-labelledby="proximas" className="space-y-2">
          <h3 id="proximas" className="text-sm font-semibold">
            Outras doses desta pessoa
          </h3>
          <p className="text-xs text-muted-foreground">Cada dose tem a sua conferência e o seu registro.</p>
          <ul className="divide-y rounded-lg border text-sm">
            {c.siblings.map((s) => (
              <li key={s.entitlementId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  <span className="font-medium">{s.vaccineName}</span> · {doseNumber(s.number, s.count)}
                  <span className="block text-xs text-muted-foreground">
                    {s.waiting ? "Aguardando agora" : s.day ? shortDate(s.day) : "Sem data"}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9"
                  aria-label={`Conferir ${s.vaccineName}, ${doseNumber(s.number, s.count)}`}
                  onClick={() => onNext(s.entitlementId)}
                >
                  Conferir
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      {printing && <PrintDocument applicationId={a.id} kind={printing} onClose={() => setPrinting(undefined)} />}
      {forecasting && (
        <ForecastDialog
          target={forecasting}
          onClose={() => setForecasting(undefined)}
          onDone={() => setForecasting(undefined)}
        />
      )}
    </div>
  );
}
