"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useState } from "react";
import { useForm, useWatch, type FieldPath, type UseFormReturn } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { CheckCircle2, CircleX } from "lucide-react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { problemFieldErrors } from "@/lib/api/problem";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { useLoad, LoadState } from "@/features/admin/components/shared";
import { PatientDialog, PatientError, selectClass, unitToday, usePatients } from "./shared";
import { ChannelChoices, consentDateTime, publishedTerms, termNamesUnit, TermSelect } from "./consent-fields";

export function ConsentBoard({ current }: { current: C.ConsentStatus[] }) {
  return (
    <div className="space-y-4">
      <div className="hidden gap-3 lg:grid lg:grid-cols-5" aria-hidden="true">
        <span>Finalidade</span>
        {C.CONSENT_CHANNELS.map((c) => (
          <span className="font-medium" key={c}>
            {C.CONSENT_CHANNEL_LABELS[c]}
          </span>
        ))}
      </div>
      {C.CONSENT_PURPOSES.map((purpose) => (
        <section
          key={purpose}
          aria-label={C.CONSENT_PURPOSE_LABELS[purpose]}
          className="grid min-w-0 gap-3 rounded-xl border p-3 lg:grid-cols-5"
        >
          <h3 className="font-semibold">{C.CONSENT_PURPOSE_LABELS[purpose]}</h3>
          {C.CONSENT_CHANNELS.map((channel) => {
            const s = current.find((v) => v.purpose === purpose && v.channel === channel);
            if (!s) return <p key={channel}>{C.CONSENT_CHANNEL_LABELS[channel]}: estado indisponível</p>;
            const Icon = s.authorized ? CheckCircle2 : CircleX;
            return (
              <div
                key={channel}
                className="min-w-0 space-y-2 rounded-lg bg-muted/40 p-3 text-sm"
                role="group"
                aria-label={C.CONSENT_CHANNEL_LABELS[channel]}
              >
                <p className="font-medium lg:sr-only">{C.CONSENT_CHANNEL_LABELS[channel]}</p>
                <p className="flex items-start gap-2">
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {s.authorized ? "Autorizado" : "Não autorizado"}
                </p>
                <p className="font-medium">Pode contatar? {s.canContact ? "Sim" : "Não"}</p>
                {s.blockedBy && <p className="text-muted-foreground">{C.CONTACT_BLOCK_REASON_LABELS[s.blockedBy]}</p>}
                <p className="text-xs text-muted-foreground">
                  {s.since ? `Desde ${consentDateTime(s.since)}` : "Sem registro"}
                </p>
              </div>
            );
          })}
        </section>
      ))}
    </div>
  );
}
export function ConsentHistory({ history }: { history: C.ConsentEvent[] }) {
  return (
    <section className="space-y-3" aria-label="Histórico de consentimentos">
      <h3 className="font-semibold">Histórico de consentimentos</h3>
      <p className="text-sm text-muted-foreground">Registros imutáveis, do mais recente para o mais antigo.</p>
      {!history.length && <p className="text-sm">Nenhum consentimento registrado.</p>}
      <ol className="space-y-3">
        {[...history]
          .sort((a, b) => b.recordedAt.localeCompare(a.recordedAt))
          .map((e) => (
            <li key={e.id} className="space-y-2 rounded-lg border p-4 text-sm">
              <p className="font-semibold">
                {C.CONSENT_PURPOSE_LABELS[e.purpose]} ·{" "}
                <time dateTime={e.recordedAt}>{consentDateTime(e.recordedAt)}</time>
              </p>
              <p>
                Canais:{" "}
                {e.channels.length
                  ? e.channels.map((c) => C.CONSENT_CHANNEL_LABELS[c]).join(", ")
                  : "Nenhum — revogação total"}
              </p>
              <p>
                {e.channels.length ? "Quem autorizou" : "Quem solicitou"}:{" "}
                {e.givenByGuardian
                  ? `Responsável legal: ${e.givenByGuardian.displayName}`
                  : C.CONSENT_GIVEN_BY_LABELS[e.givenBy]}
              </p>
              <p>
                Forma: {C.CONSENT_METHOD_LABELS[e.method]} · Termo:{" "}
                {e.term ? `Versão ${e.term.version}` : "Não se aplica"}
              </p>
              <p>
                Unidade: {e.unitName ?? "Não informada"} · Registrado por: {e.recordedBy?.name ?? "Não informado"}
              </p>
              <p
                className={
                  e.origin === "duplicate_merge"
                    ? "rounded-lg border border-warning/40 bg-warning-soft p-3 font-semibold text-warning"
                    : "text-muted-foreground"
                }
              >
                {C.CONSENT_ORIGIN_LABELS[e.origin]}
              </p>
            </li>
          ))}
      </ol>
    </section>
  );
}
function MethodField({ form }: { form: UseFormReturn<C.ConsentRecordRequest> }) {
  return (
    <FormField control={form.control} name="method" label="Forma *">
      {(f, a) => (
        <select {...f} {...a} value={String(f.value ?? "")} className={selectClass}>
          <option value="">Selecione a forma</option>
          {C.CONSENT_METHODS.map((m) => (
            <option key={m} value={m}>
              {C.CONSENT_METHOD_LABELS[m]}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
function GiverField({
  form,
  options,
  label,
  onGiverChange,
}: {
  form: UseFormReturn<C.ConsentRecordRequest>;
  options: { id: string; name: string }[];
  label: string;
  onGiverChange?: (id: string) => void;
}) {
  const givenBy = useWatch({ control: form.control, name: "givenBy" });
  if (!options.length) return null;
  return (
    <FormField control={form.control} name="givenByGuardianId" label={label}>
      {(f, a) => (
        <select
          {...a}
          ref={f.ref}
          onBlur={f.onBlur}
          className={selectClass}
          value={givenBy === "self" ? "self" : String(f.value ?? "")}
          onChange={(e) => {
            onGiverChange?.(e.target.value);
            form.setValue("givenBy", e.target.value === "self" ? "self" : "guardian");
            f.onChange(e.target.value === "self" ? undefined : e.target.value || undefined);
          }}
        >
          <option value="">Selecione quem autorizou ou solicitou</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
const selfOption = { id: "self", name: "O próprio titular" };
const giverName = (event: C.ConsentEvent) =>
  event.givenBy === "self" ? "o próprio titular" : (event.givenByGuardian?.displayName ?? "responsável legal");
function useConsentSubmit(patient: C.Patient, form: UseFormReturn<C.ConsentRecordRequest>, onDone: () => void) {
  const api = usePatients();
  const [error, setError] = useState<unknown>();
  const submit = async (values: C.ConsentRecordRequest) => {
    setError(undefined);
    try {
      await api.recordConsent(patient.id, values);
      onDone();
    } catch (e) {
      setError(e);
      problemFieldErrors(e).forEach((f) =>
        form.setError(
          (f.path === "givenBy" ? "givenByGuardianId" : f.path || "root") as FieldPath<C.ConsentRecordRequest>,
          { message: f.message },
        ),
      );
    }
  };
  return { error, submit };
}
export function AuthorizeConsent({
  patient,
  purpose,
  terms,
  previous,
  current = [],
  onDone,
}: {
  patient: C.Patient;
  purpose: C.ConsentPurpose;
  terms: C.ConsentTerm[];
  previous?: C.ConsentEvent;
  current?: C.ConsentStatus[];
  onDone: () => void;
}) {
  const session = useSession();
  const unitCnpj = session.units.find((unit) => unit.id === session.activeUnitId)?.legalEntityCnpj;
  const available = publishedTerms(terms, purpose, unitCnpj);
  const options = [
    ...(!patient.isMinor ? [selfOption] : []),
    ...patient.guardians
      .filter((g) => g.legalEffective)
      .map((g) => ({ id: g.guardian.id, name: g.guardian.displayName })),
  ];
  const previousId = previous?.givenBy === "self" ? "self" : previous?.givenByGuardian?.id;
  const only = options.find((o) => o.id === previousId) ?? (options.length === 1 ? options[0] : undefined);
  const previousValid =
    previous?.purpose === purpose &&
    !!options.find((o) => o.id === previousId) &&
    !current.some((s) => s.purpose === purpose && s.blockedBy === "giver_no_longer_valid");
  const [giverChanged, setGiverChanged] = useState(false);
  const form = useForm<C.ConsentRecordRequest>({
    resolver: zodResolver(C.ConsentRecordRequestSchema),
    defaultValues: {
      purpose,
      channels:
        previousValid && only?.id === previousId
          ? current
              .filter((s) => s.purpose === purpose && s.authorized && s.blockedBy !== "giver_no_longer_valid")
              .map((s) => s.channel)
          : [],
      termId: available.find((term) => termNamesUnit(term, unitCnpj))?.id,
      givenBy: only?.id === "self" ? "self" : "guardian",
      givenByGuardianId: only?.id !== "self" ? only?.id : undefined,
    },
  });
  const channels = useWatch({ control: form.control, name: "channels" });
  const givenBy = useWatch({ control: form.control, name: "givenBy" });
  const birthMissing = givenBy === "self" && !patient.birthDate;
  const { error, submit } = useConsentSubmit(patient, form, onDone);
  return (
    <form
      method="post"
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit(async (v) => {
        if (!v.channels.length) {
          form.setError("channels", { message: "Marque ao menos um canal para autorizar" });
          return;
        }
        if (patient.status !== "active" || !options.length || birthMissing) return;
        await submit(v);
      })}
    >
      <p className="font-medium">{C.CONSENT_PURPOSE_LABELS[purpose]}</p>
      <p className="text-sm">
        Marque todos os canais que a pessoa autoriza agora. Este registro substitui a autorização anterior desta
        finalidade.
      </p>
      {giverChanged && (
        <p role="status" className="text-sm">
          Outra pessoa autorizando: marque os canais que ela autoriza agora
        </p>
      )}
      {birthMissing && (
        <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
          Informe a data de nascimento no cadastro antes de registrar a autorização do próprio titular.{" "}
          <Link className="underline" href={`/pacientes/${patient.id}/editar`}>
            Editar cadastro
          </Link>
        </p>
      )}
      <ChannelChoices
        channels={channels}
        onChange={(v) => {
          form.setValue("channels", v);
          form.clearErrors("channels");
        }}
      />
      {form.formState.errors.channels && (
        <p role="alert" className="text-sm text-destructive">
          {form.formState.errors.channels.message}
        </p>
      )}
      <FormField control={form.control} name="termId" label="Versão do termo *">
        {(f, a) => (
          <TermSelect
            {...a}
            unitCnpj={unitCnpj}
            terms={available}
            value={f.value as string | undefined}
            onChange={f.onChange}
          />
        )}
      </FormField>
      <GiverField
        form={form}
        options={options}
        label="Quem autorizou *"
        onGiverChange={(id) => {
          const selected = form.getValues("givenBy") === "self" ? "self" : form.getValues("givenByGuardianId");
          if (id !== selected) {
            form.setValue("channels", []);
            setGiverChanged(true);
          }
        }}
      />
      {form.formState.errors.givenBy && (
        <p role="alert" className="text-sm text-danger">
          {form.formState.errors.givenBy.message}
        </p>
      )}
      <MethodField form={form} />
      <PatientError error={error} />
      <Button
        type="submit"
        disabled={patient.status !== "active" || !options.length || birthMissing}
        loading={form.formState.isSubmitting}
      >
        Salvar registro
      </Button>
    </form>
  );
}
export function WithdrawConsent({
  patient,
  previous,
  onDone,
}: {
  patient: C.Patient;
  previous: C.ConsentEvent;
  onDone: () => void;
}) {
  const original = {
    givenBy: previous.givenBy,
    givenByGuardianId: previous.givenByGuardian?.id,
    termId: previous.term?.id,
  };
  const form = useForm<C.ConsentRecordRequest>({
    resolver: zodResolver(C.ConsentRecordRequestSchema),
    defaultValues: { purpose: previous.purpose, channels: previous.channels, ...original },
  });
  const channels = useWatch({ control: form.control, name: "channels" });
  const options = [
    selfOption,
    ...Array.from(
      new Map(
        [
          ...patient.guardians.map((g) => g.guardian),
          ...patient.endedGuardians.map((g) => g.guardian),
          ...(previous.givenByGuardian ? [previous.givenByGuardian] : []),
        ].map((g) => [g.id, { id: g.id, name: g.displayName }]),
      ).values(),
    ),
  ];
  const { error, submit } = useConsentSubmit(patient, form, onDone);
  function changeChannels(next: C.ConsentChannel[]) {
    form.setValue("channels", next);
    form.clearErrors();
    if (next.length) {
      form.setValue("givenBy", original.givenBy);
      form.setValue("givenByGuardianId", original.givenByGuardianId);
      form.setValue("termId", original.termId);
    } else {
      form.setValue("termId", null);
      form.setValue("givenBy", patient.isMinor && previous.givenByGuardian ? "guardian" : "self");
      form.setValue("givenByGuardianId", patient.isMinor ? previous.givenByGuardian?.id : undefined);
    }
  }
  return (
    <form
      method="post"
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit((v) =>
        submit({
          ...v,
          ...(v.channels.length ? original : { termId: null }),
        }),
      )}
    >
      <p className="font-medium">{C.CONSENT_PURPOSE_LABELS[previous.purpose]}</p>
      <p className="text-sm">
        Os canais desmarcados deixam de ser usados. Os que continuam marcados mantêm a autorização original.
      </p>
      <p className="text-sm">
        Autorização registrada por {giverName(previous)} em {consentDateTime(previous.recordedAt)}, termo versão{" "}
        {previous.term?.version ?? "não informada"}
      </p>
      <ChannelChoices options={previous.channels} channels={channels} onChange={changeChannels} />
      <Button type="button" variant="outline" onClick={() => changeChannels([])}>
        Retirar todos
      </Button>
      {!channels.length && <GiverField form={form} options={options} label="Quem solicitou *" />}
      <MethodField form={form} />
      <PatientError error={error} />
      <Button
        type="submit"
        disabled={channels.length === previous.channels.length}
        loading={form.formState.isSubmitting}
      >
        Salvar registro
      </Button>
    </form>
  );
}
export function PatientConsents({ patient }: { patient: C.Patient }) {
  const api = usePatients(),
    session = useSession();
  const result = useLoad(useCallback(() => api.consents(patient.id), [api, patient.id]));
  const terms = useLoad(useCallback(() => api.consentTerms(), [api]));
  const [action, setAction] = useState<{ purpose: C.ConsentPurpose; kind: "authorize" | "withdraw" }>();
  const [saved, setSaved] = useState(false);
  const minorToday = !!patient.birthDate && C.isMinorOn(patient.birthDate, unitToday(session));
  const canAuthorize = patient.status === "active" && (!minorToday || patient.guardians.some((g) => g.legalEffective));
  const previous = action && result.data?.history.find((e) => e.purpose === action.purpose);
  const onDone = () => {
    setAction(undefined);
    setSaved(true);
    result.refresh();
  };
  return (
    <section className="surface min-w-0 space-y-5 p-4 sm:p-6" aria-label="Consentimentos de comunicação">
      <h2 className="text-lg font-semibold">Consentimentos de comunicação</h2>
      <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
        <p>Sem registro = não autorizado</p>
        {minorToday && <p>Quem autoriza é o responsável legal</p>}
        {patient.status === "inactive" && <p>Nenhum inativo recebe comunicação</p>}
        {minorToday && !patient.guardians.some((g) => g.legalEffective) && (
          <p>Sem responsável legal efetivo, não é possível autorizar. A retirada de canais continua permitida.</p>
        )}
      </div>
      <p role="status" className="text-sm">
        {saved ? "Consentimento registrado." : ""}
      </p>
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && result.data && (
        <>
          <ConsentBoard current={result.data.current} />
          {session.permissions.includes("patients.write") && (
            <LoadState loading={terms.loading} error={terms.error} retry={terms.refresh} />
          )}
          {C.CONSENT_PURPOSES.map((purpose) => {
            const last = result.data!.history.find((e) => e.purpose === purpose);
            const giverValid =
              !last ||
              (last.givenBy === "self"
                ? !minorToday
                : patient.guardians.some(
                    (g) =>
                      g.guardian.id === last.givenByGuardian?.id &&
                      !g.endedAt &&
                      g.isLegal &&
                      g.guardian.status === "active" &&
                      C.isLegalRelationshipValidFor(g.relationship, minorToday),
                  ));
            const lost =
              !!last?.channels.length &&
              (!giverValid ||
                result.data!.current.some(
                  (s) => s.purpose === purpose && s.authorized && s.blockedBy === "giver_no_longer_valid",
                ));
            return (
              <div
                key={purpose}
                className="space-y-3"
                role="group"
                aria-label={`Ações: ${C.CONSENT_PURPOSE_LABELS[purpose]}`}
              >
                {lost && (
                  <p className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
                    A autorização dada por {giverName(last!)} perdeu efeito. Para voltar a contatar, registre uma nova
                    autorização
                  </p>
                )}
                <RecordControls
                  label={C.CONSENT_PURPOSE_LABELS[purpose]}
                  edit={{
                    onSelect: () => {
                      setSaved(false);
                      setAction({ purpose, kind: "authorize" });
                    },
                    disabledReason: !session.permissions.includes("patients.write")
                      ? "Sem permissão para registrar consentimentos."
                      : !canAuthorize
                        ? "A autorização exige cadastro ativo e responsável legal efetivo para menores."
                        : terms.loading
                          ? "Carregando os termos."
                          : terms.error
                            ? "Não foi possível carregar os termos. Tente novamente."
                            : null,
                  }}
                  remove={{
                    onSelect: () => {
                      setSaved(false);
                      setAction({ purpose, kind: "withdraw" });
                    },
                    disabledReason: !session.permissions.includes("patients.write")
                      ? "Sem permissão para retirar consentimentos."
                      : !last?.channels.length
                        ? "Não há canais autorizados para retirar."
                        : null,
                  }}
                />
              </div>
            );
          })}
          <ConsentHistory history={result.data.history} />
          {action && (
            <PatientDialog
              title={action.kind === "withdraw" ? "Retirar canais" : "Autorizar"}
              description={
                action.kind === "withdraw"
                  ? "Retire canais preservando a autorização original dos demais. A retirada fica no histórico."
                  : "Registre uma nova autorização expressa para esta finalidade."
              }
              onClose={() => setAction(undefined)}
            >
              {action.kind === "withdraw" && previous ? (
                <WithdrawConsent patient={{ ...patient, isMinor: minorToday }} previous={previous} onDone={onDone} />
              ) : (
                <AuthorizeConsent
                  patient={{ ...patient, isMinor: minorToday }}
                  purpose={action.purpose}
                  previous={previous}
                  current={result.data.current}
                  terms={terms.data?.items ?? []}
                  onDone={onDone}
                />
              )}
            </PatientDialog>
          )}
        </>
      )}
    </section>
  );
}
