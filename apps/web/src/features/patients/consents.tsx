"use client";
import { useCallback, useState } from "react";
import { useForm, useWatch, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, CircleX } from "lucide-react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { problemFieldErrors } from "@/lib/api/problem";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { useLoad, LoadState } from "@/features/admin/components/shared";
import { PatientDialog, PatientError, selectClass, usePatients } from "./shared";
import { ChannelChoices, consentDateTime, publishedTerms, TermSelect } from "./consent-fields";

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
                Quem autorizou:{" "}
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
export function RecordConsent({
  patient,
  purpose,
  current,
  terms,
  onDone,
}: {
  patient: C.Patient;
  purpose: C.ConsentPurpose;
  current: C.ConsentStatus[];
  terms: C.ConsentTerm[];
  onDone: () => void;
}) {
  const api = usePatients();
  const available = publishedTerms(terms, purpose);
  const legal = patient.guardians.filter((g) => g.legalEffective);
  const previous = current.filter((s) => s.purpose === purpose && s.authorized).map((s) => s.channel);
  const form = useForm<C.ConsentRecordRequest>({
    resolver: zodResolver(C.ConsentRecordRequestSchema),
    defaultValues: {
      purpose,
      channels: previous,
      termId: available[0]?.id,
      givenBy: patient.isMinor && legal.length ? "guardian" : "self",
      givenByGuardianId: patient.isMinor ? legal[0]?.guardian.id : undefined,
      method: "verbal_in_person",
    },
  });
  const channels = useWatch({ control: form.control, name: "channels" });
  const givenBy = useWatch({ control: form.control, name: "givenBy" });
  const revocation = channels.every((c) => previous.includes(c));
  const noLegal = patient.isMinor && !legal.length;
  const [error, setError] = useState<unknown>();
  return (
    <form
      method="post"
      noValidate
      className="space-y-4"
      onSubmit={form.handleSubmit(async (values) => {
        setError(undefined);
        if (
          !revocation &&
          patient.isMinor &&
          (values.givenBy !== "guardian" || !legal.some((g) => g.guardian.id === values.givenByGuardianId))
        ) {
          form.setError("givenByGuardianId", { message: "Escolha um responsável legal efetivo" });
          return;
        }
        try {
          await api.recordConsent(patient.id, { ...values, ...(!values.channels.length ? { termId: null } : {}) });
          onDone();
        } catch (e) {
          setError(e);
          problemFieldErrors(e).forEach((f) =>
            form.setError(f.path as FieldPath<C.ConsentRecordRequest>, { message: f.message }),
          );
        }
      })}
    >
      <p className="font-medium">{C.CONSENT_PURPOSE_LABELS[purpose]}</p>
      <p className="text-sm">Marque todos os canais que continuam autorizados. Desmarcar tudo = revogar tudo.</p>
      <ChannelChoices
        channels={channels}
        onChange={(v) => form.setValue("channels", v)}
        disabled={(c) => (noLegal || patient.status === "inactive") && !previous.includes(c)}
      />
      {noLegal && (
        <p className="text-sm text-warning">
          Sem responsável legal efetivo, não é possível autorizar. A revogação continua permitida.
        </p>
      )}
      {patient.status === "inactive" && (
        <p className="text-sm">Cadastro inativo: somente a retirada de canais é permitida.</p>
      )}
      {channels.length > 0 && (
        <FormField control={form.control} name="termId" label="Versão do termo *">
          {(f, a) => (
            <TermSelect {...a} terms={available} value={f.value as string | undefined} onChange={f.onChange} />
          )}
        </FormField>
      )}
      <FormField control={form.control} name="givenBy" label="Quem autorizou">
        {(f, a) => (
          <select
            {...a}
            className={selectClass}
            value={String(f.value)}
            disabled={patient.isMinor}
            onChange={(e) => {
              f.onChange(e.target.value);
              form.setValue("givenByGuardianId", undefined);
            }}
          >
            {(!patient.isMinor || noLegal) && (
              <option value="self">{noLegal ? "Solicitante da revogação" : "O próprio titular"}</option>
            )}
            {(!noLegal || !patient.isMinor) && <option value="guardian">Responsável legal</option>}
          </select>
        )}
      </FormField>
      {(givenBy === "guardian" || noLegal) && (
        <FormField control={form.control} name="givenByGuardianId" label="Responsável legal">
          {(f, a) => (
            <select
              {...a}
              className={selectClass}
              disabled={noLegal}
              value={String(f.value ?? "")}
              onChange={(e) => f.onChange(e.target.value || undefined)}
            >
              <option value="">Selecione o responsável</option>
              {legal.map((g) => (
                <option key={g.id} value={g.guardian.id}>
                  {g.guardian.displayName}
                </option>
              ))}
            </select>
          )}
        </FormField>
      )}
      <FormField control={form.control} name="method" label="Forma">
        {(f, a) => (
          <select {...f} {...a} value={String(f.value)} className={selectClass}>
            {C.CONSENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {C.CONSENT_METHOD_LABELS[m]}
              </option>
            ))}
          </select>
        )}
      </FormField>
      <PatientError error={error} />
      <Button type="submit" loading={form.formState.isSubmitting}>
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
  const [purpose, setPurpose] = useState<C.ConsentPurpose>();
  const [saved, setSaved] = useState(false);
  return (
    <section className="surface min-w-0 space-y-5 p-4 sm:p-6" aria-label="Consentimentos de comunicação">
      <h2 className="text-lg font-semibold">Consentimentos de comunicação</h2>
      <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
        <p>Sem registro = não autorizado</p>
        {patient.isMinor && <p>Quem autoriza é o responsável legal</p>}
        {patient.status === "inactive" && <p>Nenhum inativo recebe comunicação</p>}
      </div>
      {saved && (
        <p role="status" className="text-sm">
          Consentimento registrado.
        </p>
      )}
      <LoadState loading={result.loading} error={result.error} retry={result.refresh} />
      {!result.loading && !result.error && result.data && (
        <>
          <ConsentBoard current={result.data.current} />
          {session.permissions.includes("patients.write") && (
            <>
              <LoadState loading={terms.loading} error={terms.error} retry={terms.refresh} />
              <div className="flex flex-wrap gap-3">
                {C.CONSENT_PURPOSES.map((p) => (
                  <Button
                    key={p}
                    variant="outline"
                    className="h-auto min-h-11 whitespace-normal"
                    disabled={terms.loading || !!terms.error}
                    onClick={() => {
                      setSaved(false);
                      setPurpose(p);
                    }}
                  >
                    Alterar {C.CONSENT_PURPOSE_LABELS[p].toLowerCase()}
                  </Button>
                ))}
              </div>
            </>
          )}
          <ConsentHistory history={result.data.history} />
          {purpose && terms.data && (
            <PatientDialog
              title="Registrar consentimento"
              description="Um novo registro substitui o conjunto de canais desta finalidade e preserva o histórico."
              onClose={() => setPurpose(undefined)}
            >
              <RecordConsent
                patient={patient}
                purpose={purpose}
                current={result.data.current}
                terms={terms.data.items}
                onDone={() => {
                  setPurpose(undefined);
                  setSaved(true);
                  result.refresh();
                }}
              />
            </PatientDialog>
          )}
        </>
      )}
    </section>
  );
}
