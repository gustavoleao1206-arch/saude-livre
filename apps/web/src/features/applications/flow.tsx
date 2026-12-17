"use client";
import Link from "next/link";
import { CodeReader, readLotNumber } from "@/features/stock/scan/code-reader";
import { useCallback, useEffect, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ProblemError, problemFromCode, problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { RiaContextFields } from "./ria-context";
import { ApplicationRecord } from "./record";
import { date, dateTime, ErrorNotice, Field, LoadState, Modal, selectClass, useApplications, useLoad } from "./shared";
const unavailableLabels: Record<NonNullable<C.ApplicationOptions["lotUnavailability"]>[number], string> = {
  empty: "Não há saldo desta vacina na unidade.",
  expired: "Há lotes vencidos.",
  expired_vial: "Há sobras de frascos abertos com validade encerrada.",
  pending: "Há doses com cadastro incompleto.",
  blocked: "Há doses bloqueadas ou em quarentena.",
  recalled: "Há lote em recolhimento.",
  reserved: "Há doses reservadas para outros atendimentos.",
};
const steps = ["Pessoa e vacina", "Triagem", "Lote", "Dose, via e local", "Confirmar"];
export function suggestedDose(previous: C.ApplicationOptions["previousDoses"]): C.ApplicationDose {
  const doses = previous.map((p) => (/^D[1-5]$/.test(p.dose) ? Number(p.dose.slice(1)) : 0));
  const last = Math.max(0, ...doses);
  return last >= 5 ? "REF" : (`D${last + 1}` as C.ApplicationDose);
}
export function ApplicationFlow({ entitlement, onClose }: { entitlement: C.DoseEntitlement; onClose: () => void }) {
  const { api, session } = useApplications();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const result = useLoad(
    useCallback(async () => {
      if (entitlement.package?.expired) throw new ProblemError(problemFromCode("package.expired"));
      const options = await api.options({ unitId: session.activeUnitId!, entitlementId: entitlement.id });
      // Os responsáveis ativos do menor vêm nas opções (0.37.0): quem aplica não lê a ficha (`patients.read`).
      const guardians = options.patient.isMinor ? (options.patient.guardians ?? []) : [];
      const soldUnitName = session.units.find((u) => u.id === entitlement.soldUnitId)?.name;
      return { options, guardians, soldUnitName };
    }, [api, session, entitlement]),
  );
  return (
    <Modal
      title="Registrar aplicação"
      description="Confira a pessoa, responda à triagem e revise o registro."
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      {entitlement.package && (
        <p className="rounded border p-3 font-medium">Coberto pelo pacote · {entitlement.package.packageName}</p>
      )}
      {entitlement.package && entitlement.soldUnitId !== session.activeUnitId && !result.error && result.data && (
        <p role="status">
          Dose vendida em {result.data.soldUnitName ?? "outra unidade"}: o lote baixado é o desta unidade.
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
          {notice}
        </p>
      )}
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && result.data && (
        <FlowForm
          options={result.data.options}
          guardians={result.data.guardians}
          saleNumber={entitlement.saleNumber}
          setBusy={setBusy}
          onClose={onClose}
          onOutdated={() => {
            setNotice("A triagem mudou. As opções foram recarregadas; confira os dados e responda novamente.");
            result.refresh();
          }}
        />
      )}
    </Modal>
  );
}
function FlowForm({
  options: o,
  guardians,
  saleNumber,
  setBusy,
  onClose,
  onOutdated,
}: {
  options: C.ApplicationOptions;
  guardians: C.ApplicationGuardianOption[];
  saleNumber: number;
  setBusy: (value: boolean) => void;
  onClose: () => void;
  onOutdated: () => void;
}) {
  const { api, session, timezone } = useApplications();
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<Record<string, C.ScreeningAnswer>>({});
  const [guardianId, setGuardian] = useState("");
  const [group, setGroup] = useState("");
  const [maternal, setMaternal] = useState("");
  const ria = C.RiaClinicalContextSchema.safeParse({ group, maternal });
  const [lotId, setLot] = useState(o.lots[0]?.lotId ?? "");
  const [scanMessage, setScanMessage] = useState("");
  const [verified, setVerified] = useState(false);
  const [mismatch, setMismatch] = useState(false);
  function selectLot(id: string) {
    setLot(id);
    setVerified(false);
    setMismatch(false);
    setScanMessage("");
    setLotReason("");
    setErrors({});
  }
  const [lotReason, setLotReason] = useState("");
  const [riskConfirmation, setRisk] = useState("");
  const [dose, setDose] = useState<C.ApplicationDose>(suggestedDose(o.previousDoses));
  const [route, setRoute] = useState<C.VaccineRoute>(o.vaccine.route);
  const [site, setSite] = useState<C.ApplicationSite | "">("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>();
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<C.VaccineApplication>();
  const latch = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [step, receipt]);
  const blocked = o.screening.questions.some((q) => q.blocking && answers[q.id] === q.riskAnswer);
  const risk = o.screening.questions.some((q) => !q.blocking && answers[q.id] === q.riskAnswer);
  const outsideFefo = !!lotId && lotId !== o.lots[0]?.lotId;
  const lot = o.lots.find((l) => l.lotId === lotId);
  const a11y = (id: string) => ({
    id,
    "aria-invalid": !!errors[id],
    "aria-describedby": errors[id] ? `${id}-error` : undefined,
  });
  function validate(current: number) {
    const next: Record<string, string> = {};
    if (current === 0 && o.patient.isMinor && !guardianId) next.guardianId = "Selecione o responsável presente.";
    if (current === 1) {
      if (o.screening.questions.some((q) => !answers[q.id]))
        next.screening = "Responda a todas as perguntas da triagem.";
      if (blocked) next.screening = "A triagem impede a aplicação. Procure o responsável técnico.";
      if (risk && riskConfirmation.trim().length < 3)
        next.riskConfirmation = "Informe o motivo da confirmação do risco (mínimo de 3 caracteres).";
    }
    if (current === 2) {
      if (!lot) next.lotId = "Selecione um lote disponível.";
      else if (mismatch) next.lotId = "A validade lida diverge do cadastro. Confira o frasco e leia o código correto.";
      else if (!verified) next.verifiedLot = "Confirme o lote e a validade no frasco antes de continuar.";
      if (outsideFefo && lotReason.trim().length < 3)
        next.lotReason = "Informe o motivo para usar outro lote (mínimo de 3 caracteres).";
    }
    if (current === 3 && !site) next.site = "Selecione o local da aplicação.";
    setErrors(next);
    if (Object.keys(next).length) {
      setError("Revise os campos indicados antes de continuar.");
      return false;
    }
    setError(undefined);
    return true;
  }
  async function submit() {
    if (latch.current || blocked) return;
    for (let s = 0; s < 4; s++)
      if (!validate(s)) {
        setStep(s);
        return;
      }
    const parsed = C.ApplicationCreateRequestSchema.safeParse({
      unitId: session.activeUnitId,
      entitlementId: o.entitlementId,
      lotId,
      dose,
      route,
      site,
      guardianId: guardianId || null,
      ...(ria.success ? { ria: ria.data } : {}),
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({ questionId: q.id, answer: answers[q.id] })),
      riskConfirmation: risk ? riskConfirmation : null,
      lotReason: outsideFefo ? lotReason : null,
      verifiedLot: lot && verified ? { lotNumber: lot.lotNumber, expiresOn: lot.expiresOn } : undefined,
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message);
      return;
    }
    latch.current = true;
    setSaving(true);
    setBusy(true);
    setError(undefined);
    try {
      setReceipt(await api.apply(parsed.data));
    } catch (e) {
      if (e instanceof ProblemError && e.code === "application.screening_outdated") {
        onOutdated();
        return;
      }
      if (e instanceof ProblemError && e.code === "application.lot_unavailable") setVerified(false);
      const fields = problemFieldErrors(e);
      setErrors(Object.fromEntries(fields.map((f) => [f.path.split(".")[0], f.message])));
      const target = fields[0]?.path.split(".")[0];
      const targetStep: Record<string, number> = {
        entitlementId: 0,
        guardianId: 0,
        screening: 1,
        riskConfirmation: 1,
        lotId: 2,
        verifiedLot: 2,
        lotReason: 2,
        dose: 3,
        route: 3,
        site: 3,
      };
      if (target && targetStep[target] !== undefined) setStep(targetStep[target]);
      setError(problemMessage(e));
    } finally {
      latch.current = false;
      setSaving(false);
      setBusy(false);
    }
  }
  if (receipt)
    return (
      <div className="space-y-4">
        <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold text-success">
          Aplicação registrada
        </h2>
        <h3 className="font-semibold">Comprovante de aplicação</h3>
        <ApplicationRecord application={receipt} timezone={timezone} />
        <Button onClick={onClose}>Concluir</Button>
      </div>
    );
  return (
    <form
      method="post"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        if (step < 4) {
          if (validate(step)) setStep(step + 1);
        } else void submit();
      }}
      className="min-w-0 space-y-5"
    >
      <ol aria-label="Etapas da aplicação" className="grid grid-cols-5 gap-1 text-center text-xs">
        {steps.map((label, i) => (
          <li
            key={label}
            aria-current={step === i ? "step" : undefined}
            className={`rounded-lg p-2 ${step === i ? "bg-primary text-primary-foreground" : "bg-muted"}`}
          >
            <span className="block font-semibold">{i + 1}</span>
            <span className="hidden sm:block">{label}</span>
          </li>
        ))}
      </ol>
      <h2 ref={heading} tabIndex={-1} className="text-lg font-semibold">
        {step + 1}. {steps[step]}
      </h2>
      <ErrorNotice error={error} />
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        {step === 0 && (
          <>
            <div className="rounded-lg bg-muted p-4">
              <p className="font-semibold">{o.patient.name}</p>
              <p>
                {o.vaccine.name} · Venda nº {saleNumber}
              </p>
              <ErrorNotice error={errors.entitlementId} />
            </div>
            {!!o.rndsMissing?.length && (
              <p className="rounded-lg border border-warning p-3 text-sm" role="status">
                Pendências para o envio à RNDS · {o.rndsMissing.join(", ")}. Confira os cadastros antes da aplicação.
              </p>
            )}
            <h3 className="font-medium">Doses anteriores desta vacina</h3>
            {o.previousDoses.length ? (
              <ul className="space-y-2 text-sm">
                {o.previousDoses.map((p, i) => (
                  <li key={i}>
                    {C.APPLICATION_DOSE_LABELS[p.dose]} · {dateTime(p.appliedAt, timezone)}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm">Nenhuma dose anterior registrada.</p>
            )}
            {o.patient.isMinor && (
              <Field id="guardianId" label="Responsável presente (obrigatório para menor)" error={errors.guardianId}>
                <select
                  {...a11y("guardianId")}
                  className={selectClass}
                  value={guardianId}
                  onChange={(e) => setGuardian(e.target.value)}
                >
                  <option value="">Selecione o responsável</option>
                  {guardians.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.displayName}
                    </option>
                  ))}
                </select>
                {!guardians.length && (
                  <div className="space-y-2 text-sm">
                    <p>Nenhum responsável com vínculo ativo. Atualize o cadastro da pessoa antes de aplicar.</p>
                    <Link className="text-link underline" href={`/pacientes/${o.patient.personId}`}>
                      Abrir o cadastro para vincular o responsável
                    </Link>
                  </div>
                )}
              </Field>
            )}
          </>
        )}
        {step === 1 && (
          <>
            <p className="rounded-lg bg-info-soft p-3 text-sm text-info">
              Lista inicial de perguntas: a validar pelo responsável técnico. Versão {o.screening.version}.
            </p>
            <RiaContextFields group={group} maternal={maternal} setGroup={setGroup} setMaternal={setMaternal} />
            <div
              id="screening"
              aria-describedby={errors.screening ? "screening-error" : undefined}
              className="space-y-4"
            >
              {o.screening.questions.map((q) => (
                <fieldset key={q.id} className="rounded-lg border p-3">
                  <legend className="px-1 text-sm font-medium">{q.text}</legend>
                  <div className="flex flex-wrap gap-3">
                    {(["yes", "no"] as const).map((answer) => (
                      <label
                        key={answer}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-4 text-sm"
                      >
                        <input
                          type="radio"
                          name={`question-${q.id}`}
                          checked={answers[q.id] === answer}
                          onChange={() => setAnswers((current) => ({ ...current, [q.id]: answer }))}
                          className="size-4 accent-primary"
                        />
                        {answer === "yes" ? "Sim" : "Não"}
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
            </div>
            {errors.screening && (
              <p id="screening-error" role="alert" className="text-sm text-danger">
                {errors.screening}
              </p>
            )}
            {blocked && (
              <p role="alert" className="rounded-lg border border-danger p-3 text-danger">
                A resposta de risco impede a aplicação agora. Procure o responsável técnico.
              </p>
            )}
            {risk && (
              <Field
                id="riskConfirmation"
                label="Motivo para confirmar a aplicação com risco"
                error={errors.riskConfirmation}
              >
                <Textarea
                  {...a11y("riskConfirmation")}
                  maxLength={300}
                  value={riskConfirmation}
                  onChange={(e) => setRisk(e.target.value)}
                />
                <p className="text-sm">
                  Ao registrar, você confirma que avaliou as respostas de risco e justifica a aplicação.
                </p>
              </Field>
            )}
          </>
        )}
        {step === 2 && (
          <>
            <CodeReader
              onRead={(value) => {
                const number = readLotNumber(value);
                const matches = o.lots.filter(
                  (l) => C.normalizeLotNumber(l.lotNumber) === C.normalizeLotNumber(number),
                );
                const selected = matches.length === 1 ? matches[0] : undefined;
                if (!selected) {
                  selectLot("");
                  setScanMessage(
                    number
                      ? `O lote ${number} não está entre os lotes que podem ser aplicados desta vacina nesta unidade (pode estar vencido, bloqueado, reservado para outra pessoa ou ser de outra vacina).`
                      : "Leia um código com lote ou digite o número do lote.",
                  );
                  return;
                }
                selectLot(selected.lotId);
                setMismatch(!!value.reading.expiresOn && value.reading.expiresOn !== selected.expiresOn);
                setScanMessage(
                  value.reading.expiresOn && value.reading.expiresOn !== selected.expiresOn
                    ? `A validade do código (${date(value.reading.expiresOn)}) é diferente da do lote (${date(selected.expiresOn)}). Confira o frasco.`
                    : `Lote ${selected.lotNumber} selecionado.`,
                );
              }}
            />
            <p role="status" className="text-sm">
              {scanMessage}
            </p>
            {o.lots.length > 0 && (
              <p className="text-sm">
                {o.lots[0]?.openVial
                  ? "O lote com frasco aberto aparece primeiro."
                  : o.lots[0]?.reserved
                    ? "O lote reservado para esta dose aparece primeiro."
                    : "O primeiro lote é sugerido por vencer antes (FEFO)."}
              </p>
            )}
            <Field id="lotId" label="Lote" error={errors.lotId}>
              <select
                {...a11y("lotId")}
                className={selectClass}
                value={lotId}
                onChange={(e) => selectLot(e.target.value)}
              >
                <option value="">Selecione o lote</option>
                {o.lots.map((l, i) => (
                  <option key={l.lotId} value={l.lotId}>
                    {l.lotNumber} · {date(l.expiresOn)}
                    {l.reserved ? " · Reservado para esta dose" : i === 0 ? " · Sugerido" : ""}
                    {l.reserved && l.openVial && i === 0 ? " · Sugerido" : ""}
                    {l.openVial ? ` · ${openVialLabel(l.openVial, timezone)}` : ""}
                  </option>
                ))}
              </select>
            </Field>
            {lot?.openVial && (
              <span className="inline-flex max-w-full rounded-md bg-secondary px-2 py-1 text-sm font-medium text-secondary-foreground">
                {openVialLabel(lot.openVial, timezone)}
              </span>
            )}
            {lot?.reserved && (
              <span className="inline-flex rounded-md bg-secondary px-2 py-1 text-sm font-medium text-secondary-foreground">
                Reservado para esta dose
              </span>
            )}
            {lot ? (
              <dl className="space-y-2 rounded-lg bg-muted p-4 text-sm">
                <div>
                  <dt>Apresentação</dt>
                  <dd className="font-medium">
                    {lot.tradeName} · {lot.manufacturer}
                  </dd>
                </div>
                <div>
                  <dt>Validade</dt>
                  <dd>{date(lot.expiresOn)}</dd>
                </div>
                <div>
                  <dt>Doses disponíveis</dt>
                  <dd>{new Intl.NumberFormat("pt-BR").format(lot.availableDoses)}</dd>
                </div>
              </dl>
            ) : (
              <div role="status" className="space-y-2 rounded-lg bg-muted p-4 text-sm">
                <p>Nenhum lote selecionado. Se não houver lotes disponíveis, procure o responsável pelo estoque.</p>
                {!o.lots.length && o.lotUnavailability?.map((cause) => <p key={cause}>{unavailableLabels[cause]}</p>)}
                {!o.lots.length && session.permissions.includes("stock.read") && (
                  <Link
                    className="inline-flex min-h-11 items-center underline"
                    target="_blank"
                    rel="noopener noreferrer"
                    href={
                      o.lotUnavailability?.includes("pending")
                        ? `/estoque/cadastro-pendente?vacina=${o.vaccine.id}&unidade=${session.activeUnitId}`
                        : `/estoque/lotes?vacina=${o.vaccine.id}&unidade=${session.activeUnitId}`
                    }
                  >
                    {o.lotUnavailability?.includes("pending")
                      ? "Conferir cadastro pendente"
                      : "Conferir lotes e bloqueios"}{" "}
                    em outra aba
                  </Link>
                )}
              </div>
            )}
            {lot && (
              <div className="rounded-lg border p-3 text-sm">
                <label className="flex min-h-10 items-center gap-3 font-medium">
                  <input
                    {...a11y("verifiedLot")}
                    type="checkbox"
                    className="size-4 shrink-0 accent-primary"
                    aria-required="true"
                    checked={verified}
                    disabled={mismatch}
                    onChange={(e) => setVerified(e.target.checked)}
                  />
                  Conferi o lote {lot.lotNumber} e a validade {date(lot.expiresOn)} no frasco
                </label>
                {mismatch && <p className="text-danger">Leia novamente o código ou escolha o lote correto.</p>}
                {errors.verifiedLot && !verified && (
                  <p id="verifiedLot-error" role="alert" className="text-danger">
                    {errors.verifiedLot}
                  </p>
                )}
              </div>
            )}
            {outsideFefo && (
              <Field id="lotReason" label="Motivo para escolher outro lote" error={errors.lotReason}>
                <Textarea
                  {...a11y("lotReason")}
                  maxLength={300}
                  value={lotReason}
                  onChange={(e) => setLotReason(e.target.value)}
                />
              </Field>
            )}
          </>
        )}
        {step === 3 && (
          <>
            <p className="text-sm">Dose sugerida pelas doses anteriores. Confira o esquema antes de registrar.</p>
            <Field id="dose" label="Dose" error={errors.dose}>
              <select
                {...a11y("dose")}
                className={selectClass}
                value={dose}
                onChange={(e) => setDose(e.target.value as C.ApplicationDose)}
              >
                {Object.entries(C.APPLICATION_DOSE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="route" label="Via de administração" error={errors.route}>
              <select
                {...a11y("route")}
                className={selectClass}
                value={route}
                onChange={(e) => setRoute(e.target.value as C.VaccineRoute)}
              >
                {Object.entries(C.VACCINE_ROUTE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field id="site" label="Local da aplicação" error={errors.site}>
              <select
                {...a11y("site")}
                className={selectClass}
                value={site}
                onChange={(e) => setSite(e.target.value as C.ApplicationSite)}
              >
                <option value="">Selecione o local</option>
                {Object.entries(C.APPLICATION_SITE_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
          </>
        )}
        {step === 4 && (
          <div className="space-y-3 rounded-lg border p-4 text-sm">
            <p className="text-base font-semibold">{o.patient.name}</p>
            <p>
              {o.vaccine.name} · {C.APPLICATION_DOSE_LABELS[dose]}
            </p>
            <p>
              Lote {lot?.lotNumber} · Validade {lot && date(lot.expiresOn)}
            </p>
            <p>
              {lot?.tradeName} · {lot?.manufacturer}
            </p>
            <p>
              {C.VACCINE_ROUTE_LABELS[route]} · {site && C.APPLICATION_SITE_LABELS[site]}
            </p>
            {guardianId && <p>Responsável: {guardians.find((g) => g.id === guardianId)?.displayName}</p>}
            <p>Unidade: {session.units.find((u) => u.id === session.activeUnitId)?.name}</p>
            <p>Vacinador: {session.user.name}</p>
            <p>Triagem respondida · Versão {o.screening.version}</p>
            {risk && <p className="whitespace-pre-wrap break-words">Confirmação de risco: {riskConfirmation}</p>}
            {outsideFefo && <p className="whitespace-pre-wrap break-words">Motivo do lote: {lotReason}</p>}
            <p>Confira os dados. O registro consome o direito de dose da venda e uma dose do lote.</p>
          </div>
        )}
      </fieldset>
      <div className="flex flex-wrap justify-between gap-3">
        <Button
          type="button"
          variant="outline"
          disabled={saving}
          onClick={() => {
            if (step === 0) onClose();
            else {
              setStep(step - 1);
              setError(undefined);
            }
          }}
        >
          {step === 0 ? "Cancelar" : "Voltar"}
        </Button>
        <Button
          type="submit"
          loading={saving}
          disabled={((step === 1 || step === 4) && blocked) || (step === 2 && (!o.lots.length || mismatch))}
        >
          {step === 4 ? "Registrar aplicação" : "Continuar"}
        </Button>
      </div>
    </form>
  );
}

function openVialLabel(vial: NonNullable<C.ApplicationLotOption["openVial"]>, timeZone: string) {
  const time = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone }).format(
    new Date(vial.expiresAt),
  );
  return `Frasco aberto · restam ${new Intl.NumberFormat("pt-BR").format(vial.remainingDoses)} doses até ${time}`;
}
