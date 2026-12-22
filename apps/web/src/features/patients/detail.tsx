"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { PatientPackages } from "@/features/packages/statement";
import { SaleShortcut } from "@/features/sales/quick-sale-shortcut";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { PatientApplications } from "@/features/applications/history";
import { FormProvider, useForm, useWatch, type DefaultValues, type FieldPath, type FieldValues } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError } from "@/lib/api/problem";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ds/status-badge";
import { GuardianFields, TextField, RelationshipFields } from "./fields";
import { MotherSuggestion, type MotherGuardianInitial } from "./mother-suggestion";
import { PatientSearch } from "./search";
import { recordHref } from "./redesign/return";
import { usePatientRedesign } from "./redesign/rollout";
import {
  PersonList,
  dateLabel,
  ageLabel,
  unitToday,
  DuplicateDialog,
  type DuplicateChoice,
  duplicateCheckInput,
  patientFieldErrors,
  LoadingPatient,
  PatientDialog,
  PatientError,
  PatientPage,
  usePatient,
  usePatients,
} from "./shared";

function ActionForm<I extends FieldValues, O extends FieldValues>({
  schema,
  defaults,
  submit,
  children,
  onDone,
  forbiddenMessage,
}: {
  schema: z.ZodType<O, I>;
  defaults: DefaultValues<I>;
  submit: (v: O) => Promise<unknown>;
  children: ReactNode;
  onDone: () => void;
  forbiddenMessage?: string;
}) {
  const form = useForm<I, unknown, O>({ resolver: zodResolver(schema), defaultValues: defaults });
  const [error, setError] = useState<unknown>();
  return (
    <FormProvider {...form}>
      <form
        method="post"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit(async (v) => {
          setError(undefined);
          try {
            await submit(v);
            onDone();
          } catch (e) {
            setError(e);
            patientFieldErrors(e).forEach((f) => form.setError(f.path as FieldPath<I>, { message: f.message }));
          }
        })}
      >
        {children}
        <PatientError
          error={error}
          forbiddenMessage={forbiddenMessage}
          reload={error instanceof ProblemError && error.code === "resource.version_conflict" ? onDone : undefined}
        />
        {Object.keys(form.formState.errors).length > 0 && (
          <p role="alert" className="text-danger">
            Confira os campos destacados.
          </p>
        )}
        <Button type="submit" loading={form.formState.isSubmitting}>
          Confirmar
        </Button>
      </form>
    </FormProvider>
  );
}
export function InactivateForm({ patient, onDone }: { patient: C.Patient; onDone: () => void }) {
  const api = usePatients();
  const form = useForm<C.PatientInactivateRequest>({
    resolver: zodResolver(C.PatientInactivateRequestSchema),
    defaultValues: { version: patient.version, reason: "titular_request" },
  });
  const reason = useWatch({ control: form.control, name: "reason" });
  const [target, setTarget] = useState<C.PatientListItem>();
  const [error, setError] = useState<unknown>();
  return (
    <FormProvider {...form}>
      <form
        method="post"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit(async (v) => {
          setError(undefined);
          try {
            await api.inactivate(patient.id, v);
            onDone();
          } catch (e) {
            setError(e);
            patientFieldErrors(e).forEach((f) =>
              form.setError(f.path as FieldPath<C.PatientInactivateRequest>, { message: f.message }),
            );
          }
        })}
      >
        <label className="block space-y-2 text-sm">
          Motivo
          <select
            className="h-11 w-full rounded-lg border bg-background px-3"
            {...form.register("reason")}
            onChange={(e) => {
              form.setValue("reason", e.target.value as C.InactivationReason);
              form.setValue("duplicateOfId", null);
              form.setValue("deceasedOn", null);
              setTarget(undefined);
            }}
          >
            {C.INACTIVATION_REASONS.map((r) => (
              <option key={r} value={r}>
                {r === "duplicate" ? "Marcar como duplicado" : C.INACTIVATION_REASON_LABELS[r]}
              </option>
            ))}
          </select>
        </label>
        {reason === "duplicate" && (
          <>
            <p className="text-sm">
              Escolha o cadastro correto. Os identificadores ausentes e os vínculos serão unificados.
            </p>
            <PatientSearch
              recent={false}
              excludeId={patient.id}
              onSelect={(p) => {
                setTarget(p);
                form.setValue("duplicateOfId", p.id);
              }}
            />
            <p role="status">Cadastro correto: {target?.displayName ?? "Nenhum selecionado"}</p>
            {form.formState.errors.duplicateOfId && (
              <p role="alert" className="text-danger">
                {form.formState.errors.duplicateOfId.message}
              </p>
            )}
          </>
        )}
        {reason === "deceased" && <TextField name="deceasedOn" label="Data do óbito" type="date" required />}
        <TextField name="note" label="Motivo detalhado" required={reason === "other"} />
        <PatientError
          error={error}
          reload={error instanceof ProblemError && error.code === "resource.version_conflict" ? onDone : undefined}
        />
        {Object.keys(form.formState.errors).length > 0 && (
          <p role="alert" className="text-danger">
            Confira os campos destacados.
          </p>
        )}
        <Button type="submit" loading={form.formState.isSubmitting}>
          Confirmar inativação
        </Button>
      </form>
    </FormProvider>
  );
}
function LinkGuardianForm({
  patient,
  onDone,
  initial,
}: {
  patient: C.Patient;
  onDone: () => void;
  initial?: MotherGuardianInitial;
}) {
  const api = usePatients();
  const form = useForm<C.GuardianLinkRequest, unknown, C.GuardianLinkRequestParsed>({
    resolver: zodResolver(C.GuardianLinkRequestSchema),
    defaultValues: {
      relationship: patient.isMinor ? "mother" : "other",
      isLegal: patient.isMinor,
      isFinancial: true,
      newGuardian: { fullName: "", isPatient: false, phones: [{ number: "", whatsapp: true }] },
      ...initial?.values,
    },
  });
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<{
    values: C.GuardianLinkRequest;
    candidates: DuplicateChoice[];
    exact: boolean;
  }>();
  const [busy, setBusy] = useState(false);
  const [selectedName, setSelectedName] = useState<string>();
  const [query, setQuery] = useState(initial?.search ?? "");
  const [searchResult, setSearchResult] = useState<C.PatientSearchResult>();
  const [searching, setSearching] = useState(false);
  async function searchMother() {
    setSearching(true);
    setError(undefined);
    setSearchResult(undefined);
    try {
      setSearchResult(await api.search({ query }));
    } catch (cause) {
      setError(cause);
    } finally {
      setSearching(false);
    }
  }
  async function save(values: C.GuardianLinkRequest) {
    setBusy(true);
    setError(undefined);
    try {
      await api.linkGuardian(patient.id, values);
      onDone();
    } catch (e) {
      setError(e);
      patientFieldErrors(e).forEach((f) =>
        form.setError(f.path as FieldPath<C.GuardianLinkRequest>, {
          message: f.message,
          type: e instanceof ProblemError && e.problem.existingId ? `existing:${e.problem.existingId}` : "server",
        }),
      );
      if (e instanceof ProblemError && e.problem.existingId && values.newGuardian)
        setPending({
          values,
          exact: true,
          candidates: [{ id: e.problem.existingId, displayName: "Cadastro existente" }],
        });
      if (e instanceof ProblemError && e.code === "patient.possible_duplicate")
        setPending({ values, candidates: e.problem.duplicates ?? [], exact: false });
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormProvider {...form}>
      <form
        method="post"
        autoComplete="off"
        noValidate
        className="space-y-4"
        onSubmit={form.handleSubmit(async (v) => {
          setError(undefined);
          try {
            if (v.newGuardian) {
              const d = await api.duplicateCheck(duplicateCheckInput(v.newGuardian));
              if (d.exact || d.possible.length) {
                setPending({ values: v, candidates: d.exact ? [d.exact] : d.possible, exact: !!d.exact });
                return;
              }
            }
            await save(v);
          } catch (e) {
            setError(e);
          }
        })}
      >
        {initial?.search !== undefined ? (
          <>
            <p className="font-medium">Escolher pessoa cadastrada</p>
            <label className="block space-y-2 text-sm">
              <span>Nome da mãe</span>
              <input
                className="h-11 w-full min-w-0 rounded-lg border bg-background px-3"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    if (!searching) void searchMother();
                  }
                }}
              />
            </label>
            <Button type="button" variant="outline" loading={searching} onClick={() => void searchMother()}>
              Buscar mãe
            </Button>
            {searching && <p role="status">Buscando cadastros…</p>}
            {searchResult && (
              <>
                <p role="status">
                  {searchResult.items.length ? "Confira os dados e escolha a mãe." : "Nenhum cadastro encontrado."}
                </p>
                {searchResult.truncated && <p>Há mais resultados. Refine o nome para encontrar a pessoa.</p>}
                <PersonList
                  items={searchResult.items.filter((person) => person.id !== patient.id)}
                  onSelect={(person) => {
                    setSelectedName(person.displayName);
                    form.setValue("guardianId", person.id, { shouldValidate: true });
                  }}
                />
              </>
            )}
            <p role="status">Responsável selecionado: {selectedName ?? "Nenhum selecionado"}</p>
            {form.formState.errors.guardianId && (
              <p role="alert" className="text-danger">
                {form.formState.errors.guardianId.message}
              </p>
            )}
            <RelationshipFields dependentIsMinor={patient.isMinor} />
          </>
        ) : (
          <GuardianFields
            selectedName={selectedName}
            prefix=""
            dependentIsMinor={patient.isMinor}
            excludeId={patient.id}
          />
        )}
        <PatientError error={error} />
        <Button type="submit" loading={busy || form.formState.isSubmitting}>
          Vincular responsável
        </Button>
      </form>
      {pending && (
        <DuplicateDialog
          candidates={pending.candidates}
          exact={pending.exact}
          busy={busy}
          onClose={() => setPending(undefined)}
          onUse={(candidate) => {
            setSelectedName(candidate.displayName);
            form.setValue("newGuardian", undefined);
            form.setValue("guardianId", candidate.id);
            form.clearErrors();
            setError(undefined);
            setPending(undefined);
          }}
          onConfirm={() =>
            void save({ ...pending.values, acknowledgedDuplicateIds: pending.candidates.map((p) => p.id) })
          }
        />
      )}
    </FormProvider>
  );
}
export function guardianEffectLabel(
  g: Pick<C.GuardianLink, "relationship" | "isLegal" | "isFinancial" | "legalEffective">,
  minor: boolean,
) {
  if (!minor && ["mother", "father", "tutor", "judicial_guardian"].includes(g.relationship))
    return g.isFinancial ? "Maior de idade: vínculo só financeiro" : "Maior de idade";
  return `${g.legalEffective ? "Legal efetivo" : g.isLegal ? "Legal sem efeito hoje" : "Sem vínculo legal"}${g.isFinancial ? " · Financeiro" : ""}`;
}
function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 break-words text-sm">{children || "Não informado"}</dd>
    </div>
  );
}
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="surface min-w-0 space-y-4 p-4 sm:p-6">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}
function DetailContent({ id }: { id: string }) {
  const result = usePatient(id);
  if (!result.data) return <LoadingPatient error={result.error} reload={result.reload} />;
  return (
    <PatientDetail key={`${result.data.id}:${result.data.version}`} patient={result.data} reload={result.reload} />
  );
}
export function PatientDetail(props: { patient: C.Patient; reload: () => void }) {
  const session = useSession();
  return (
    <PatientDetailContent
      key={`${props.patient.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
      {...props}
    />
  );
}
function PatientDetailContent({ patient: p, reload }: { patient: C.Patient; reload: () => void }) {
  const router = useRouter();
  const [tab, setTab] = useState("registration");
  const [cardOpened, setCardOpened] = useState(false);
  const api = usePatients(),
    session = useSession();
  const canReadPackages =
    session.permissions.includes("sales.read") || session.permissions.includes("applications.write");
  const canReadApplications =
    session.permissions.includes("applications.read") || session.networkPermissions.includes("applications.read");
  // (ADR-0065) Com a ficha nova, os vínculos mudam num lugar só.
  const redesign = usePatientRedesign();
  const write = session.permissions.includes("patients.write"),
    reveal = session.permissions.includes("patients.identifiers.reveal");
  const canReactivate = ["deceased", "duplicate"].includes(p.inactivation?.reason ?? "")
    ? session.networkPermissions.includes("patients.write")
    : write;
  const [identifiers, setIdentifiers] = useState<C.PatientIdentifiers>();
  const [revealing, setRevealing] = useState(false);
  const [error, setError] = useState<unknown>();
  const [action, setAction] = useState<"inactivate" | "reactivate" | "link" | undefined>();
  const [guardianInitial, setGuardianInitial] = useState<MotherGuardianInitial>();
  const [linkAction, setLinkAction] = useState<{ link: C.GuardianLink; end: boolean }>();
  function done() {
    setAction(undefined);
    setLinkAction(undefined);
    setIdentifiers(undefined);
    reload();
  }
  const contacts = p.isMinor
    ? p.guardians
        .filter((g) => g.guardian.status === "active")
        .flatMap((g) => g.guardian.phones.map((ph) => ({ ...ph, name: g.guardian.displayName })))
    : p.phones.map((ph) => ({ ...ph, name: p.displayName }));
  return (
    <div className="space-y-5">
      <div className="surface flex min-w-0 flex-wrap items-center justify-between gap-4 p-4 sm:p-6">
        <div className="min-w-0">
          <h2 className="break-words text-xl font-semibold">{p.displayName}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{ageLabel(p, unitToday(session))}</p>
          <div className="mt-3 flex gap-2">
            {p.isMinor && (
              <span className="inline-flex items-center rounded-full bg-info-soft px-2 py-1 text-xs font-medium text-info">
                Menor
              </span>
            )}
            <StatusBadge status={p.status === "active" ? "Ativo" : "Desativado"} />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {p.status === "active" && p.isPatient && <SaleShortcut personId={p.id} />}
          {redesign && session.permissions.includes("sales.read") && (
            <Button asChild variant="outline">
              <Link href={`/pacientes/${p.id}/pacotes`}>Ver pacotes e termos</Link>
            </Button>
          )}
          <RecordControls
            label={p.displayName}
            variant="detail"
            edit={{
              onSelect: () => router.push(`/pacientes/${p.id}/editar`),
              disabledReason: !write
                ? "Sem permissão para alterar cadastros."
                : p.status !== "active"
                  ? "Reative o cadastro antes de alterá-lo."
                  : null,
            }}
            remove={{
              onSelect: () => setAction("inactivate"),
              disabledReason: !write
                ? "Sem permissão para inativar cadastros."
                : p.status !== "active"
                  ? "Este cadastro já está inativo."
                  : null,
            }}
          />
          {write && p.status !== "active" && canReactivate && (
            <Button variant="outline" onClick={() => setAction("reactivate")}>
              Reativar
            </Button>
          )}
        </div>
      </div>
      <Tabs
        value={tab}
        onValueChange={(value) => {
          setTab(value);
          if (value === "card") setCardOpened(true);
        }}
      >
        <TabsList aria-label="Ficha do paciente" className="min-h-11 flex-wrap group-data-horizontal/tabs:h-auto">
          <TabsTrigger value="registration" className="min-h-11 px-4">
            Cadastro
          </TabsTrigger>
          {canReadApplications && (
            <TabsTrigger value="card" className="min-h-11 px-4">
              Cartão de vacinas
            </TabsTrigger>
          )}
          {canReadPackages && (
            <TabsTrigger value="packages" className="min-h-11 px-3">
              Meus pacotes
            </TabsTrigger>
          )}
        </TabsList>
        <TabsContent value="registration" className="space-y-5">
          {session.permissions.includes("admin.audit.read") && (
            <Link
              className="inline-block text-sm text-link underline"
              href={`/auditoria?entityType=patient&entityId=${p.id}`}
            >
              Quem abriu este cadastro
            </Link>
          )}
          {p.pendingIssues.length > 0 && (
            <section
              className="rounded-xl border border-warning/40 bg-warning-soft p-4 text-warning"
              aria-label="Pendências"
            >
              <h2 className="font-semibold">Pendências do cadastro</h2>
              <ul className="mt-2 list-inside list-disc text-sm">
                {p.pendingIssues.map((i) => (
                  <li key={i.code}>{i.label}</li>
                ))}
              </ul>
            </section>
          )}
          <div className="grid min-w-0 items-start gap-5 lg:grid-cols-2">
            <Section title="Dados pessoais">
              <dl className="grid min-w-0 gap-4 sm:grid-cols-2">
                <Info label="Nome civil">{p.fullName}</Info>
                <Info label="Nome social">{p.socialName}</Info>
                <Info label="Nascimento">{dateLabel(p.birthDate)}</Info>
                <Info label="Sexo">{p.sex ? C.PATIENT_SEX_LABELS[p.sex] : null}</Info>
                <Info label="Mãe">{p.motherUndeclared ? "Mãe não declarada" : p.motherName}</Info>
                <Info label="Papel">{p.isPatient ? "Paciente" : "Responsável / pagador"}</Info>
              </dl>
            </Section>
            <Section title="Identificadores">
              <dl className="space-y-3">
                <Info label="CPF">
                  {identifiers?.cpf
                    ? C.formatCpf(identifiers.cpf)
                    : (p.cpfHint ?? (p.cpfPending ? "Ainda sem CPF" : null))}
                </Info>
                <Info label="CNS">{identifiers?.cns ? C.formatCns(identifiers.cns) : p.cnsHint}</Info>
                <Info label="Documento estrangeiro">
                  {p.foreignDocument &&
                    `${C.FOREIGN_DOCUMENT_TYPE_LABELS[p.foreignDocument.type]} · ${p.foreignDocument.country} · ${identifiers?.foreignDocument?.number ?? p.foreignDocument.hint}`}
                </Info>
              </dl>
              {reveal && (
                <Button
                  variant="outline"
                  loading={revealing}
                  onClick={async () => {
                    if (identifiers) {
                      setIdentifiers(undefined);
                      return;
                    }
                    setRevealing(true);
                    setError(undefined);
                    try {
                      setIdentifiers(await api.revealIdentifiers(p.id));
                    } catch (e) {
                      setError(e);
                    } finally {
                      setRevealing(false);
                    }
                  }}
                >
                  {identifiers ? "Ocultar" : "Mostrar completo"}
                </Button>
              )}
              <PatientError error={error} />
            </Section>
            <Section title={p.isMinor ? "Contatos dos responsáveis" : "Contatos"}>
              {contacts.length ? (
                <ul className="space-y-2 text-sm">
                  {contacts.map((ph, i) => (
                    <li key={i}>
                      {C.formatPhone(ph.number)}
                      {ph.whatsapp && " · WhatsApp"}
                      {p.isMinor && <span className="block text-muted-foreground">{ph.name}</span>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-sm text-muted-foreground">Nenhum telefone informado.</p>
              )}
              {!p.isMinor && <p className="break-words text-sm">{p.email ?? "E-mail não informado"}</p>}
            </Section>
            <Section title="Endereço">
              <p className="break-words text-sm">
                {p.address
                  ? [
                      p.address.street,
                      p.address.number,
                      p.address.complement,
                      p.address.district,
                      p.address.city,
                      p.address.uf,
                      p.address.postalCode ? C.formatCep(p.address.postalCode) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "Não informado"
                  : "Não informado"}
              </p>
            </Section>
          </div>

          <Section title="Observações administrativas">
            <p className="whitespace-pre-wrap break-words text-sm">{p.notes ?? "Nenhuma observação registrada."}</p>
          </Section>
          <Section title="Responsáveis">
            {write && p.status === "active" && (
              <Button
                variant="outline"
                onClick={() => {
                  if (redesign) return router.push(recordHref(p.id, undefined, "responsavel"));
                  setGuardianInitial(undefined);
                  setAction("link");
                }}
                disabled={p.guardians.length >= 4}
              >
                Vincular responsável
              </Button>
            )}
            {write && p.motherSuggestion && (
              <MotherSuggestion
                patient={p}
                onDone={done}
                onLinkForm={(initial) => {
                  if (redesign) return router.push(recordHref(p.id, undefined, "responsavel"));
                  setGuardianInitial(initial);
                  setAction("link");
                }}
              />
            )}
            {!p.guardians.length && <p className="text-sm text-muted-foreground">Nenhum responsável vinculado.</p>}
            <ul className="space-y-3">
              {p.guardians.map((g) => (
                <li key={g.id} className="flex min-w-0 flex-wrap justify-between gap-3 rounded-lg border p-4">
                  <div className="min-w-0">
                    <Link className="break-words font-medium text-link underline" href={`/pacientes/${g.guardian.id}`}>
                      {g.guardian.displayName}
                    </Link>
                    <p className="mt-1 text-sm">
                      {C.GUARDIAN_RELATIONSHIP_LABELS[g.relationship]} · {guardianEffectLabel(g, p.isMinor)}
                    </p>
                    {g.guardian.isMinor && <p className="text-sm text-warning">Responsável menor de 18 anos</p>}
                  </div>
                  <RecordControls
                    label={`Vínculo de ${g.guardian.displayName}`}
                    edit={{
                      onSelect: () =>
                        redesign
                          ? router.push(recordHref(p.id, undefined, "vinculos"))
                          : setLinkAction({ link: g, end: false }),
                      disabledReason: !write
                        ? "Sem permissão para alterar vínculos."
                        : p.status !== "active"
                          ? "Reative o cadastro antes de alterar vínculos."
                          : null,
                    }}
                    remove={{
                      effect: "cancel",
                      recordName: "este vínculo",
                      reason: { kind: "text" },
                      description:
                        "O vínculo será encerrado com o motivo. O responsável e o vínculo original permanecem no histórico.",
                      disabledReason: !write
                        ? "Sem permissão para encerrar vínculos."
                        : p.status !== "active"
                          ? "Reative o cadastro antes de encerrar vínculos."
                          : null,
                      onConfirm: async (reason) => {
                        await api.endGuardian(p.id, g.id, { reason });
                        done();
                      },
                    }}
                  />
                </li>
              ))}
            </ul>
            {p.endedGuardians.length > 0 && (
              <details>
                <summary className="cursor-pointer py-3 text-sm font-medium">
                  Histórico de responsáveis ({p.endedGuardians.length})
                </summary>
                <ul className="space-y-2 text-sm">
                  {p.endedGuardians.map((g) => (
                    <li key={g.id}>
                      {g.guardian.displayName} · {C.GUARDIAN_RELATIONSHIP_LABELS[g.relationship]} · Encerrado em{" "}
                      {dateLabel(g.endedAt!.slice(0, 10))}: {g.endReason}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </Section>
          <Section title="Dependentes">
            {p.dependents.length ? (
              <ul className="space-y-3">
                {p.dependents.map((l) => (
                  <li key={l.id}>
                    <Link href={`/pacientes/${l.dependent.id}`} className="text-link underline">
                      {l.dependent.displayName}
                    </Link>
                    <p className="text-sm text-muted-foreground">
                      {C.GUARDIAN_RELATIONSHIP_LABELS[l.relationship]} · {guardianEffectLabel(l, l.dependent.isMinor)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">Nenhum dependente vinculado.</p>
            )}
          </Section>
          <Section title="Situação">
            <p className="text-sm">
              {p.inactivation ? C.INACTIVATION_REASON_LABELS[p.inactivation.reason] : "Cadastro ativo"}
            </p>
            {p.inactivation?.deceasedOn && <p className="text-sm">Óbito: {dateLabel(p.inactivation.deceasedOn)}</p>}
            {p.inactivation?.note && <p className="break-words text-sm">{p.inactivation.note}</p>}
            {p.inactivation?.duplicateOfId && (
              <Link href={`/pacientes/${p.inactivation.duplicateOfId}`} className="text-link underline">
                Abrir cadastro correto
              </Link>
            )}
          </Section>
        </TabsContent>
        {canReadPackages && (
          <TabsContent value="packages">
            <PatientPackages personId={p.id} />
          </TabsContent>
        )}
        {canReadApplications && (
          <TabsContent
            value="card"
            forceMount
            hidden={tab !== "card"}
            className={tab !== "card" ? "hidden" : "space-y-5"}
          >
            {cardOpened && <PatientApplications patient={p} />}
          </TabsContent>
        )}
      </Tabs>
      {action && (
        <PatientDialog
          title={
            action === "link"
              ? "Vincular responsável"
              : action === "inactivate"
                ? "Inativar cadastro"
                : "Reativar cadastro"
          }
          description={
            action === "inactivate"
              ? "O cadastro será inativado, sai das buscas ativas e permanece no histórico. Confira o motivo e os dados antes de confirmar."
              : "Confira os dados antes de confirmar a alteração."
          }
          onClose={() => setAction(undefined)}
        >
          {action === "link" ? (
            <LinkGuardianForm patient={p} onDone={done} initial={guardianInitial} />
          ) : action === "inactivate" ? (
            <InactivateForm patient={p} onDone={done} />
          ) : (
            <ActionForm
              schema={C.PatientReactivateRequestSchema}
              forbiddenMessage={
                p.inactivation?.reason === "duplicate"
                  ? "Só a administração da rede reativa um cadastro duplicado"
                  : p.inactivation?.reason === "deceased"
                    ? "Só a administração da rede reverte um óbito"
                    : undefined
              }
              defaults={{ version: p.version }}
              submit={(v) => api.reactivate(p.id, v)}
              onDone={done}
            >
              <p className="text-sm">O cadastro voltará a aparecer nas buscas.</p>
              {p.inactivation?.reason === "duplicate" && (
                <p className="text-sm">Este cadastro não vai receber mensagens; elas seguem pelo cadastro correto.</p>
              )}
            </ActionForm>
          )}
        </PatientDialog>
      )}
      {linkAction && (
        <PatientDialog
          title={linkAction.end ? "Encerrar vínculo" : "Alterar vínculo"}
          description={`Responsável: ${linkAction.link.guardian.displayName}`}
          onClose={() => setLinkAction(undefined)}
        >
          {linkAction.end ? (
            <ActionForm
              schema={C.GuardianLinkEndRequestSchema}
              defaults={{ reason: "" }}
              submit={(v) => api.endGuardian(p.id, linkAction.link.id, v)}
              onDone={done}
            >
              <TextField name="reason" label="Motivo do encerramento" required />
            </ActionForm>
          ) : (
            <ActionForm
              schema={C.GuardianLinkUpdateRequestSchema}
              defaults={{
                relationship: linkAction.link.relationship,
                isLegal: linkAction.link.isLegal,
                isFinancial: linkAction.link.isFinancial,
              }}
              submit={(v) => api.updateGuardian(p.id, linkAction.link.id, v)}
              onDone={done}
            >
              <RelationshipFields dependentIsMinor={p.isMinor} />
            </ActionForm>
          )}
        </PatientDialog>
      )}
    </div>
  );
}
export function PatientDetailPage({ id }: { id: string }) {
  return (
    <PatientPage title="Detalhes do cadastro">
      <DetailContent id={id} />
    </PatientPage>
  );
}
