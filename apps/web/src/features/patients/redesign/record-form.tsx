"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FormProvider, useForm, useWatch, type FieldPath, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Breadcrumbs } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useCepLookup } from "@/features/addresses/cep-lookup";
import { useDraftGuard } from "@/features/sales/use-sale-draft";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { ContactFields, type ContactFieldsHandle } from "../contact-fields";
import { usePatientsHref } from "../directory/rollout";
import {
  ageLabel,
  DuplicateDialog,
  duplicateCheckInput,
  LoadingPatient,
  NoAccess,
  PatientError,
  patientFieldErrors,
  unitToday,
  usePatient,
  usePatients,
  type DuplicateChoice,
} from "../shared";
import { useKeyboardInset } from "./keyboard-inset";
import { GuardianPanel, type PanelTarget } from "./guardian-panel";
import { draftNotes, GuardiansSection } from "./guardians-section";
import { contactHint, contactText, legalNow, type DraftLink } from "./link-rules";
import {
  addressComplete,
  AddressFields,
  addressLine,
  ageOf,
  Disclosure,
  FIELD_AREA,
  IdentityFields,
} from "./person-fields";
import { arrivalHref, focusField, returnTarget, type FocusField, type RecordParams, type ReturnTarget } from "./return";
import { RecordSummary, type Pendency, type SummaryPerson } from "./summary";

type Values = C.PatientCreateRequest;
type Kind = "patient" | "guardian" | "payer";
const KINDS: Record<Kind, string> = { patient: "Paciente", guardian: "Responsável", payer: "Só pagador" };

/** Os campos vazios na tela: sem isto, uma ficha sem endereço parecia ter o endereço alterado. */
const NO_ADDRESS = {
  postalCode: null,
  street: null,
  number: null,
  complement: null,
  district: null,
  city: null,
  uf: null,
};
function defaults(p?: C.Patient): Values {
  return p
    ? {
        fullName: p.fullName,
        socialName: p.socialName,
        birthDate: p.birthDate,
        sex: p.sex,
        motherName: p.motherName,
        motherUndeclared: p.motherUndeclared,
        isPatient: p.isPatient,
        cpfPending: p.cpfPending,
        phones: p.phones,
        email: p.email,
        address: p.address ?? NO_ADDRESS,
        notes: p.notes,
      }
    : { fullName: "", isPatient: true, motherUndeclared: false, cpfPending: false, phones: [] };
}
/** Só conta o que alguém mudou: um campo que apenas apareceu na tela não é alteração. */
const changed = (fields: unknown): boolean =>
  fields === true || (!!fields && typeof fields === "object" && Object.values(fields).some(changed));
const unique = (ids: string[]) => [...new Set(ids)];
const nameList = (names: string[]) => new Intl.ListFormat("pt-BR").format(names);
const ageText = (birthDate: string | null | undefined, today: string) =>
  birthDate && ageOf(birthDate, today) !== "unknown"
    ? ageLabel({ birthDate, age: C.ageOn(birthDate, today) }, today)
    : null;

export function PatientRecordPage({ id, params = {} }: { id?: string; params?: RecordParams }) {
  const session = useSession();
  if (!session.permissions.includes("patients.write")) return <NoAccess />;
  const target = returnTarget(params);
  const focus = focusField(params);
  const key = `${session.user.id}:${session.activeUnitId}:${session.permissions.join()}`;
  return id ? (
    <EditRecord key={key} id={id} target={target} focus={focus} />
  ) : (
    <RecordForm key={key} target={target} focus={focus} />
  );
}
function EditRecord({ id, target, focus }: { id: string; target?: ReturnTarget; focus?: FocusField }) {
  const result = usePatient(id);
  if (!result.data) return <LoadingPatient error={result.error} reload={result.reload} />;
  if (result.data.status === "inactive")
    return (
      <div role="alert" className="surface space-y-3 p-6">
        <p>Este cadastro está inativo. Reative-o antes de editar.</p>
        <Link className="text-link underline" href={target?.href ?? `/pacientes/${id}`}>
          {target?.back ?? "Abrir o cadastro"}
        </Link>
      </div>
    );
  return (
    <RecordForm
      key={`${id}:${result.data.version}`}
      patient={result.data}
      onReload={result.reload}
      target={target}
      focus={focus}
    />
  );
}

/** (ADR-0065) A ficha: identificação, responsáveis, contato e endereço numa página só, com o resumo ao lado. */
export function RecordForm({
  patient,
  onReload,
  target,
  focus,
}: {
  patient?: C.Patient;
  onReload?: () => void;
  target?: ReturnTarget;
  focus?: FocusField;
}) {
  const api = usePatients();
  const session = useSession();
  const router = useRouter();
  const today = unitToday(session);
  const unit = session.units.find((u) => u.id === session.activeUnitId);
  const keyboard = useKeyboardInset();
  const contract = zodResolver(
    patient ? C.PatientUpdateRequestSchema : C.PatientCreateRequestSchema,
  ) as unknown as Resolver<Values>;
  const form = useForm<Values>({
    // Na edição, o contrato pede a versão lida; ela não é um campo da tela.
    resolver: (input, context, options) =>
      contract(patient ? ({ ...input, version: patient.version } as Values) : input, context, options),
    defaultValues: defaults(patient),
  });
  const lookup = useCepLookup(form, "address.");
  const contactRef = useRef<ContactFieldsHandle>(null);
  const linkButton = useRef<HTMLButtonElement>(null);
  const [kind, setKind] = useState<Kind>(!patient || patient.isPatient ? "patient" : "guardian");
  const [kindChosen, setKindChosen] = useState(!patient);
  const [links, setLinks] = useState<C.GuardianLink[]>(patient?.guardians ?? []);
  const [drafts, setDrafts] = useState<DraftLink[]>([]);
  const [draftProblems, setDraftProblems] = useState<Record<string, string[]>>({});
  const [guardianError, setGuardianError] = useState<string>();
  const [panel, setPanel] = useState<PanelTarget | undefined>(focus === "responsavel" ? { kind: "new" } : undefined);
  const [ownContact, setOwnContact] = useState(focus === "contato" || !!patient?.phones.length || !!patient?.email);
  const [addressOpen, setAddressOpen] = useState(!addressComplete(patient?.address));
  const [notesOpen, setNotesOpen] = useState(!!patient?.notes);
  const [error, setError] = useState<unknown>();
  const [duplicate, setDuplicate] = useState<{ candidates: DuplicateChoice[]; exact: boolean }>();
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [status, setStatus] = useState<"idle" | "saving" | "saved">("idle");
  const [announcement, setAnnouncement] = useState("");
  /** O painel tem algo digitado e ainda não guardado: também conta antes de sair da ficha. */
  const [panelPending, setPanelPending] = useState(false);
  const opener = useRef<Element>(null);
  const sending = useRef(false);
  /** A mesma ficha reenviada (clique duplo, resposta perdida) leva a mesma chave: não nasce outro cadastro. */
  const attempt = useRef<{ body: string; key: string }>(undefined);

  const values = useWatch({ control: form.control }) as Values;
  const { errors, dirtyFields } = form.formState;
  const age = ageOf(values.birthDate, today);
  const minor = age === "minor";
  const dirty = (changed(dirtyFields) || drafts.length > 0) && status !== "saved";
  useDraftGuard(
    dirty || panelPending,
    status === "saving",
    "Há alterações não salvas nesta ficha. Sair e perder essas alterações?",
  );

  useEffect(() => {
    // "Ainda sem CPF" só vale para menor; ao deixar de valer, a marca sai e o CPF volta a ser pedido.
    if (age === "adult" && values.cpfPending && !patient?.cpfPending)
      form.setValue("cpfPending", false, { shouldDirty: true });
  }, [age, values.cpfPending, form, patient?.cpfPending]);

  const legal = [
    ...links
      .filter((l) => l.guardian.status === "active" && legalNow(l, age))
      .map((l) => ({
        key: l.id,
        name: l.guardian.displayName,
        relationship: l.relationship,
        hint: contactHint({ phones: l.guardian.phones, email: null }),
        contact: contactHint({ phones: l.guardian.phones, email: null }) ?? "Sem telefone no cadastro",
        noPhone: !l.guardian.phones.length,
      })),
    ...drafts
      .filter((d) => legalNow(d.input, age))
      .map((d) => ({
        key: d.key,
        name: d.person.name,
        relationship: d.input.relationship,
        hint: contactHint(d.person),
        contact: contactText(d.person),
        noPhone: d.person.contactRead && !contactHint(d.person),
      })),
  ];
  const financial: SummaryPerson[] = [
    ...links
      .filter((l) => l.isFinancial && l.guardian.status === "active")
      .map((l) => ({
        key: l.id,
        name: l.guardian.displayName,
        note: contactHint({ phones: l.guardian.phones, email: null }) ?? undefined,
      })),
    ...drafts
      .filter((d) => d.input.isFinancial)
      .map((d) => ({ key: d.key, name: d.person.name, note: contactHint(d.person) ?? undefined })),
  ];
  const name = values.socialName?.trim() || values.fullName?.trim() || "";
  const needsGuardian = minor && legal.length === 0;
  /** A criação de um menor, ou a mudança de nascimento que o torna menor, só salva com representante (regra da API). */
  const guardianRequired = needsGuardian && (!patient || values.birthDate !== patient.birthDate);
  const hasOwnContact = !!values.phones?.some((p) => p.number.trim()) || !!values.email?.trim();
  const showOwnContact = age !== "minor" || ownContact || hasOwnContact;

  function goTo(path: FieldPath<Values>) {
    if (path.startsWith("address")) setAddressOpen(true);
    if (path === "notes") setNotesOpen(true);
    if (path.startsWith("phones") || path === "email") setOwnContact(true);
    setTimeout(() => form.setFocus(path.startsWith("phones") ? "phones" : path), 0);
  }
  const show = (next: PanelTarget) => {
    opener.current = document.activeElement;
    setPanel(next);
  };
  const openPanel = () => {
    setGuardianError(undefined);
    show({ kind: "new" });
  };
  useEffect(() => {
    // Quem veio de uma pendência do termo cai direto no campo que falta.
    const field =
      focus &&
      ({ cpf: "cpf", nascimento: "birthDate", contato: "phones", responsavel: null, vinculos: null } as const)[focus];
    if (field) form.setFocus(field);
    if (focus === "vinculos") linkButton.current?.focus();
  }, [focus, form]);

  const hasCpf = !!values.cpf || (!!patient?.cpfHint && values.cpf !== null) || !!values.foreignDocument;
  const noPhone = !values.phones?.some((p) => p.number.trim());
  const pendencies: Pendency[] = [];
  const pend = (when: boolean, pendency: Pendency) => {
    if (when) pendencies.push(pendency);
  };
  pend(!values.fullName?.trim(), { field: "fullName", label: "Nome civil", required: true });
  pend(!hasCpf && !patient?.foreignDocument, {
    field: values.cpfPending ? "cpfPending" : "cpf",
    label: values.cpfPending ? "CPF do paciente (menor, pode salvar sem)" : "CPF",
    required: !values.cpfPending && !patient,
  });
  pend(!values.birthDate, { field: "birthDate", label: "Data de nascimento", required: kind !== "payer" && !patient });
  pend(kind === "patient" && !values.sex, { field: "sex", label: "Sexo", required: !patient });
  pend(needsGuardian, { field: "vincular", label: "Vincular responsável legal", required: guardianRequired });
  pend(age !== "minor" && noPhone, { field: "phones", label: "Telefone ou WhatsApp", required: !patient });
  pend(minor && legal.length > 0 && legal.every((l) => l.noPhone), {
    field: "vinculos",
    label: "Telefone de quem representa",
    required: false,
  });
  pend(
    drafts.some((d) => draftNotes(d, age).length > 0),
    { field: "vinculos", label: "Conferir um vínculo pendente", required: true },
  );
  function goToPendency(field: Pendency["field"]) {
    if (field === "vincular") return openPanel();
    if (field === "vinculos") {
      document.getElementById("responsaveis")?.scrollIntoView({ block: "center" });
      return linkButton.current?.focus({ preventScroll: true });
    }
    goTo(field);
  }

  function changeKind(next: Kind) {
    setKind(next);
    setKindChosen(true);
    form.setValue("isPatient", next === "patient", { shouldDirty: true });
  }
  /** Leva ao primeiro erro e abre a seção onde ele está. */
  function reveal(paths: string[]) {
    if (paths.some((p) => p.startsWith("address"))) setAddressOpen(true);
    if (paths.some((p) => p.startsWith("notes"))) setNotesOpen(true);
    if (paths.some((p) => p.startsWith("phones") || p === "email")) setOwnContact(true);
    const first = paths.find((p) => p !== "root" && !p.startsWith("guardians"));
    if (first) goTo(first as FieldPath<Values>);
  }
  function refuseGuardian(message: string) {
    setGuardianError(message);
    setTimeout(() => linkButton.current?.focus(), 0);
  }
  function showError(e: unknown) {
    setError(e);
    const issues = patientFieldErrors(e);
    const problems: Record<string, string[]> = {};
    for (const issue of issues) {
      const link = /^guardians\.(\d+)(?:\.|$)/.exec(issue.path);
      const draft = link ? drafts[Number(link[1])] : undefined;
      if (draft) (problems[draft.key] ??= []).push(issue.message);
      else
        form.setError(issue.path as FieldPath<Values>, {
          message: issue.message,
          type: e instanceof ProblemError && e.problem.existingId ? `existing:${e.problem.existingId}` : "server",
        });
    }
    setDraftProblems(problems);
    if (e instanceof ProblemError) {
      if (e.code === "patient.guardian_required") refuseGuardian(e.message || "Vincule um responsável legal.");
      if (e.code === "patient.possible_duplicate")
        setDuplicate({ candidates: e.problem.duplicates ?? [], exact: false });
    }
    reveal(issues.map((i) => i.path));
  }
  async function send(input: Values, seen: string[]): Promise<C.Patient> {
    const guardians = drafts.map((d) => d.input);
    const accepted = unique([...seen, ...drafts.flatMap((d) => d.acknowledged)]);
    if (!patient) {
      const body: C.PatientCreateRequest = { ...input, guardians, acknowledgedDuplicateIds: accepted };
      const text = JSON.stringify(body);
      if (attempt.current?.body !== text) attempt.current = { body: text, key: idempotencyKey() };
      return api.create(body, attempt.current.key);
    }
    const changes: Record<string, unknown> = { version: patient.version, acknowledgedDuplicateIds: accepted };
    for (const [key, fields] of Object.entries(dirtyFields)) {
      if (!changed(fields)) continue;
      if (key === "cns" && !input.cns) continue;
      if (key === "cpf" && !input.cpf && !(input.cpf === null && (input.foreignDocument || input.cpfPending))) continue;
      const value = input[key as keyof Values];
      if (value !== undefined) changes[key] = value;
    }
    if (typeof changes.cpf === "string") changes.cpfPending = false;
    if (guardians.length) changes.guardians = guardians;
    const validated = C.PatientUpdateRequestSchema.safeParse(changes);
    if (!validated.success)
      throw new ProblemError(
        problemFromCode("validation_failed", {
          errors: validated.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
        }),
      );
    return api.update(patient.id, validated.data);
  }
  async function save(input: Values, seen: string[] = acknowledged) {
    if (sending.current) return;
    setError(undefined);
    setGuardianError(undefined);
    setDraftProblems({});
    if (kindChosen && kind === "guardian" && !input.birthDate) {
      form.setError("birthDate", { message: "Informe a data de nascimento do responsável" });
      return goTo("birthDate");
    }
    // Mesma regra da API: um cadastro antigo sem a data continua podendo ser alterado em outros campos (ADR-0046).
    const birthTouched = !patient || "birthDate" in dirtyFields || "isPatient" in dirtyFields;
    if (input.isPatient && !input.birthDate && birthTouched) {
      form.setError("birthDate", { message: "Informe a data de nascimento do paciente" });
      return goTo("birthDate");
    }
    if (guardianRequired)
      return refuseGuardian("Menor de idade precisa de um responsável legal. Vincule antes de salvar.");
    const conflict = drafts.find((d) => draftNotes(d, age).length > 0);
    if (conflict) return refuseGuardian(`Confira o vínculo de ${conflict.person.name} antes de salvar.`);
    if (patient && !dirty) {
      // O vínculo e o contato do responsável já foram gravados no painel: só falta voltar.
      if (target) return router.push(target.href);
      setAnnouncement("Nenhuma alteração para salvar.");
      return;
    }
    sending.current = true;
    setStatus("saving");
    let done = false;
    try {
      const identified = ["fullName", "birthDate", "motherName", "cpf", "cns", "foreignDocument"];
      if (!patient || identified.some((key) => key in dirtyFields)) {
        const result = await api.duplicateCheck(duplicateCheckInput({ ...input, excludeId: patient?.id }));
        if (result.exact) {
          const field = result.exact.reason === "foreign_document" ? "foreignDocument.number" : result.exact.reason;
          form.setError(field as FieldPath<Values>, {
            message: "Este identificador já está cadastrado na rede.",
            type: `existing:${result.exact.id}`,
          });
          setDuplicate({ candidates: [result.exact], exact: true });
          return;
        }
        const possible = result.possible.filter((c) => !seen.includes(c.id));
        if (possible.length) {
          setDuplicate({ candidates: possible, exact: false });
          return;
        }
      }
      const saved = await send(input, seen);
      done = true;
      setStatus("saved");
      setAnnouncement("Cadastro salvo.");
      router.push(target ? arrivalHref(target, patient ? undefined : saved) : `/pacientes/${saved.id}`);
    } catch (e) {
      showError(e);
    } finally {
      sending.current = false;
      if (!done) setStatus("idle");
    }
  }
  const list = usePatientsHref();
  const cancelHref = target?.href ?? (patient ? `/pacientes/${patient.id}` : list);
  const title = patient ? "Editar paciente" : "Novo cadastro";
  const personSummary: SummaryPerson = {
    key: "patient",
    name: name || "Ainda sem nome",
    note:
      [
        ageText(values.birthDate, today) ?? "Sem nascimento",
        !values.cpf
          ? (patient?.cpfHint ?? "Sem CPF")
          : C.onlyDigits(values.cpf).length === 11
            ? C.maskCpf(C.onlyDigits(values.cpf))
            : "CPF incompleto",
      ].join(" · ") || undefined,
  };
  // O contato é um só: quem depende desta pessoa passa a usar o novo.
  const dependents = patient?.dependents.filter((d) => d.dependent.status === "active") ?? [];
  const contactChanged = changed(dirtyFields.phones) || changed(dirtyFields.email);
  const conflict = error instanceof ProblemError && error.code === "resource.version_conflict";
  const canSeeContracts = !!patient && session.permissions.includes("sales.read");
  return (
    <div className="min-w-0 space-y-4">
      <header className="space-y-2">
        <Breadcrumbs items={[{ label: "Pacientes", href: list }, { label: title }]} />
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            <p className="break-words text-sm text-muted-foreground">
              {patient
                ? [
                    patient.displayName,
                    ageLabel(patient, today),
                    patient.cpfHint ? `CPF ${patient.cpfHint}` : "Sem CPF",
                    unit?.name,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : `Unidade ${unit?.name ?? ""}`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <p role="status" className={`w-full sm:w-auto ${dirty ? "text-warning" : "text-muted-foreground"}`}>
              {status === "saving"
                ? "Salvando…"
                : dirty
                  ? "Alterações ainda não salvas"
                  : announcement || (patient ? "Tudo salvo" : "Nada preenchido ainda")}
            </p>
            {/* No celular, a seção fica abaixo da primeira tela: o atalho abre o mesmo painel. */}
            <Button
              type="button"
              variant="outline"
              className="min-h-11 sm:hidden"
              aria-label="Abrir Vincular responsável"
              onClick={openPanel}
            >
              Vincular responsável
            </Button>
            {canSeeContracts && (
              <Button asChild variant="outline" className="min-h-11">
                <Link href={`/pacientes/${patient.id}/pacotes`}>Ver pacotes e termos</Link>
              </Button>
            )}
          </div>
        </div>
      </header>
      <FormProvider {...form}>
        <form
          method="post"
          noValidate
          autoComplete="off"
          onSubmit={(event) =>
            void form.handleSubmit(
              (input) => save(input),
              (invalid) => reveal(Object.keys(invalid)),
            )(event)
          }
          className={`grid min-w-0 gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] ${FIELD_AREA}`}
        >
          <div className="min-w-0 space-y-4">
            <section aria-labelledby="identificacao-titulo" className="surface min-w-0 space-y-3 p-4 sm:px-5">
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
                <h2 id="identificacao-titulo" className="text-base font-semibold">
                  Identificação
                </h2>
                <fieldset className="min-w-0">
                  <legend className="sr-only">Esta pessoa é</legend>
                  <div className="flex flex-wrap gap-x-4">
                    {(Object.keys(KINDS) as Kind[]).map((value) => (
                      <label key={value} className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                        <input
                          type="radio"
                          name="papel"
                          className="size-4 accent-primary"
                          checked={kind === value}
                          onChange={() => changeKind(value)}
                        />
                        {KINDS[value]}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </div>
              <IdentityFields editing={patient} contactRef={contactRef} birthRequired={kind !== "payer"} />
            </section>
            <GuardiansSection
              patient={patient}
              links={links}
              drafts={drafts}
              problems={draftProblems}
              age={age}
              error={guardianError}
              buttonRef={linkButton}
              onLink={openPanel}
              onEdit={(link) => show({ kind: "link", link })}
              onEditDraft={(draft) => show({ kind: "draft", draft })}
              onRemoveDraft={(draft) => {
                setDrafts((current) => current.filter((d) => d.key !== draft.key));
                setAnnouncement(`Vínculo com ${draft.person.name} retirado.`);
                linkButton.current?.focus();
              }}
              onEnded={(link) => {
                setLinks((current) => current.filter((l) => l.id !== link.id));
                setAnnouncement(`${link.guardian.displayName} foi desvinculado deste paciente.`);
              }}
            />
            <section aria-label="Contato" className="surface min-w-0 space-y-4 p-4 sm:p-5">
              {minor && (
                <div className="space-y-1 text-sm">
                  <h2 className="text-base font-semibold">Contato</h2>
                  {legal.length ? (
                    <>
                      <p>
                        Para falar sobre {name || "o paciente"}, usamos o contato de quem representa. Nada é copiado: se
                        a pessoa trocar o número no cadastro dela, vale aqui também.
                      </p>
                      <ul>
                        {legal.map((l) => (
                          <li key={l.key} className="break-words">
                            <span className="font-medium">{l.name}</span> (
                            {C.GUARDIAN_RELATIONSHIP_LABELS[l.relationship].toLocaleLowerCase("pt-BR")}): {l.contact}
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>O contato vem do responsável legal. Vincule a pessoa para usar o telefone dela.</p>
                  )}
                  {!showOwnContact && (
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto min-h-11 whitespace-normal px-0 text-left"
                      onClick={() => {
                        setOwnContact(true);
                        goTo("phones");
                      }}
                    >
                      Informar um contato do próprio paciente
                    </Button>
                  )}
                </div>
              )}
              <div hidden={!showOwnContact}>
                <ContactFields
                  ref={contactRef}
                  isMinor={minor}
                  legend={minor ? "Contato do próprio paciente (opcional)" : "Contato do paciente"}
                  help={
                    minor
                      ? "Informe só se o número for mesmo do paciente. Ele nunca é usado para enviar o termo."
                      : "Informe ao menos o telefone ou o WhatsApp."
                  }
                  copy
                />
                {contactChanged && dependents.length > 0 && (
                  <p role="status" className="mt-2 rounded-lg bg-warning-soft p-3 text-sm text-warning">
                    A mudança também vale para {nameList(dependents.map((d) => d.dependent.displayName))}. Termos já
                    enviados ou assinados continuam com o contato da época.
                  </p>
                )}
                {typeof errors.phones?.message === "string" && (
                  <p role="alert" className="mt-2 text-sm text-danger">
                    {errors.phones.message}
                  </p>
                )}
              </div>
            </section>
            <section aria-label="Endereço e informações adicionais" className="surface min-w-0 space-y-2 p-4 sm:p-5">
              <Disclosure
                title="Endereço"
                summary={addressLine(values.address) || "Ainda não informado"}
                open={addressOpen}
                onOpenChange={setAddressOpen}
              >
                <AddressFields form={form} lookup={lookup} />
              </Disclosure>
              <Disclosure
                title="Observações administrativas"
                summary={values.notes?.trim() ? "Com observação gravada" : "Nenhuma"}
                open={notesOpen}
                onOpenChange={setNotesOpen}
              >
                <FormField
                  control={form.control}
                  name="notes"
                  label="Observações"
                  help="Não registre informações de saúde aqui."
                >
                  {(field, a11y) => (
                    <Textarea {...field} {...a11y} value={String(field.value ?? "")} maxLength={500} rows={3} />
                  )}
                </FormField>
                <p className="text-right text-xs text-muted-foreground">
                  {String(values.notes ?? "").length}/500 caracteres
                </p>
              </Disclosure>
            </section>
            {Object.keys(errors).length > 0 && (
              <div role="alert" className="text-sm text-danger">
                <p>Confira os campos destacados.</p>
                {errors.root?.message && <p>{errors.root.message}</p>}
              </div>
            )}
            <PatientError
              error={error}
              reload={
                conflict && onReload
                  ? () => {
                      if (window.confirm("Recarregar traz a versão salva e apaga o que você mudou aqui. Recarregar?"))
                        onReload();
                    }
                  : undefined
              }
            />
          </div>
          <div className="h-full min-w-0">
            <RecordSummary
              person={personSummary}
              representatives={legal.map((l) => ({
                key: l.key,
                name: l.name,
                note: [C.GUARDIAN_RELATIONSHIP_LABELS[l.relationship], l.hint].filter(Boolean).join(" · "),
              }))}
              representation={
                age === "unknown"
                  ? "Informe o nascimento para saber se é preciso um representante."
                  : minor
                    ? "Falta vincular um responsável legal."
                    : "O próprio paciente."
              }
              financial={financial}
              pendencies={pendencies}
              onPendency={goToPendency}
              target={target}
            />
          </div>
          <div
            style={{ bottom: keyboard }}
            className="sticky z-10 -mx-4 flex flex-wrap items-center gap-3 border-t bg-background px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:-mx-1 sm:px-1 lg:col-span-2"
          >
            <Button type="submit" className="min-h-11" loading={status === "saving"} disabled={status === "saved"}>
              {target?.save ?? (patient ? "Salvar alterações" : "Salvar cadastro")}
            </Button>
            <Button asChild variant="outline" className="min-h-11">
              <Link href={cancelHref}>Cancelar</Link>
            </Button>
          </div>
        </form>
      </FormProvider>
      {panel && (
        <GuardianPanel
          target={panel}
          dependent={{
            id: patient?.id,
            name,
            age,
            mother: needsGuardian ? values.motherName?.trim() || undefined : undefined,
          }}
          taken={[
            ...links.map((l) => l.guardian.id),
            ...drafts.flatMap((d) =>
              d.input.guardianId && !(panel.kind === "draft" && panel.draft.key === d.key) ? [d.input.guardianId] : [],
            ),
          ]}
          onPending={setPanelPending}
          onClose={() => {
            setPanel(undefined);
            // O foco volta para o botão que abriu o painel; se ele saiu da tela, para "Vincular responsável".
            const from = opener.current;
            setTimeout(() => {
              const back = from instanceof HTMLElement && from.isConnected && from !== document.body;
              (back ? from : linkButton.current)?.focus();
            }, 0);
          }}
          onDraft={(draft) => {
            setGuardianError(undefined);
            setDraftProblems((current) => ({ ...current, [draft.key]: [] }));
            setDrafts((current) =>
              current.some((d) => d.key === draft.key)
                ? current.map((d) => (d.key === draft.key ? draft : d))
                : [...current, draft],
            );
            setAnnouncement(`${draft.person.name} vai ser vinculado quando você salvar.`);
          }}
          onLink={(link) => {
            setLinks((current) => current.map((l) => (l.id === link.id ? link : l)));
            setAnnouncement(`Vínculo de ${link.guardian.displayName} atualizado.`);
          }}
        />
      )}
      {duplicate && (
        <DuplicateDialog
          candidates={duplicate.candidates}
          exact={duplicate.exact}
          busy={status === "saving"}
          onClose={() => setDuplicate(undefined)}
          onConfirm={() => {
            const seen = unique([...acknowledged, ...duplicate.candidates.map((c) => c.id)]);
            setAcknowledged(seen);
            setDuplicate(undefined);
            // Pelo formulário, para seguir com os valores já conferidos e normalizados.
            void form.handleSubmit(
              (input) => save(input, seen),
              (invalid) => reveal(Object.keys(invalid)),
            )();
          }}
        />
      )}
    </div>
  );
}
