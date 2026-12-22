"use client";
import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import Link from "next/link";
import { FormProvider, useForm, useWatch, type FieldPath } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { useCepLookup } from "@/features/addresses/cep-lookup";
import { idempotencyKey } from "@/lib/api/idempotency";
import { ProblemError } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { ContactFields, type ContactFieldsHandle } from "../contact-fields";
import { PatientSearch } from "../search";
import {
  dateLabel,
  DuplicateDialog,
  duplicateCheckInput,
  PatientError,
  patientFieldErrors,
  selectClass,
  unitToday,
  usePatients,
  type DuplicateChoice,
} from "../shared";
import { useKeyboardInset } from "./keyboard-inset";
import {
  contactText,
  fromSearch,
  legalCheck,
  linkedPerson,
  linkIssues,
  type DependentAge,
  type DraftLink,
  type LinkPerson,
} from "./link-rules";
import { AddressFields, ageOf, FIELD_AREA, IdentityFields, InlineCheck } from "./person-fields";

type Role = { relationship: C.GuardianRelationship | ""; isLegal: boolean; isFinancial: boolean };
const NO_ROLE: Role = { relationship: "", isLegal: false, isFinancial: false };
/**
 * Uma pessoa já cadastrada: o que a busca, o vínculo ou o rascunho já traziam (`known`) e, depois da leitura, o cadastro
 * com o contato e os outros dependentes.
 */
type Chosen = { id: string; known?: LinkPerson; record?: C.Patient };
const unique = (ids: string[]) => [...new Set(ids)];
const personOf = ({ known, record }: Chosen): LinkPerson | undefined =>
  record
    ? {
        name: record.displayName,
        birthDate: record.birthDate,
        cpfHint: record.cpfHint,
        isMinor: record.isMinor,
        phones: record.phones,
        email: record.email,
        contactRead: true,
      }
    : known;
const EMPTY = { fullName: "", isPatient: false, motherUndeclared: false, cpfPending: false, phones: [] };

export type PanelTarget =
  { kind: "new" } | { kind: "draft"; draft: DraftLink } | { kind: "link"; link: C.GuardianLink };

/**
 * (ADR-0065) O vínculo com um responsável, sem sair da ficha. A busca vem primeiro; "Cadastrar aqui" só quando a pessoa
 * não existe. Um vínculo novo volta para a ficha e é gravado junto com ela; um vínculo já gravado muda na hora.
 */
export function GuardianPanel({
  target,
  dependent,
  taken,
  onDraft,
  onLink,
  onPending,
  onClose,
}: {
  target: PanelTarget;
  /** `mother` é o nome da mãe na ficha, enquanto falta quem represente a criança. */
  dependent: { id?: string; name: string; age: DependentAge; mother?: string };
  /** Quem já tem vínculo com este paciente: não entra duas vezes. */
  taken: readonly string[];
  onDraft: (draft: DraftLink) => void;
  onLink: (link: C.GuardianLink) => void;
  /** Há algo digitado aqui que ainda não foi guardado: a ficha avisa antes de sair. */
  onPending: (pending: boolean) => void;
  onClose: () => void;
}) {
  const api = usePatients();
  const session = useSession();
  const keyboard = useKeyboardInset();
  const today = unitToday(session);
  const saved = target.kind === "link" ? target.link : undefined;
  const draft = target.kind === "draft" ? target.draft : undefined;
  const [chosen, setChosen] = useState<Chosen | undefined>(() =>
    saved
      ? { id: saved.guardian.id, known: linkedPerson(saved.guardian) }
      : draft?.input.guardianId
        ? { id: draft.input.guardianId, known: draft.person }
        : undefined,
  );
  const [creating, setCreating] = useState(!!draft?.input.newGuardian);
  const [role, setRole] = useState<Role>({
    relationship: saved?.relationship ?? draft?.input.relationship ?? "",
    isLegal: saved?.isLegal ?? draft?.input.isLegal ?? false,
    isFinancial: saved?.isFinancial ?? draft?.input.isFinancial ?? false,
  });
  const [typed, setTyped] = useState({ query: "", birthDate: "", searched: false });
  const [motherSearch, setMotherSearch] = useState("");
  const [details, setDetails] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [duplicate, setDuplicate] = useState<{ candidates: DuplicateChoice[]; exact: boolean }>();
  const [acknowledged, setAcknowledged] = useState<string[]>(draft?.acknowledged ?? []);
  const [touched, setTouched] = useState(false);
  const [correcting, setCorrecting] = useState(false);
  const [contactTouched, setContactTouched] = useState(false);
  const [reads, setReads] = useState(0);
  const [readError, setReadError] = useState<unknown>();
  const contact = useRef<SharedContactHandle>(null);
  /** O cadastro novo já foi começado: voltar à busca e retornar não apaga o que está digitado. */
  const started = useRef(!!draft?.input.newGuardian);
  const sending = useRef(false);
  const contactRef = useRef<ContactFieldsHandle>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const roleTitle = useRef<HTMLHeadingElement>(null);
  const form = useForm<C.PatientCreateRequest>({
    defaultValues: { ...EMPTY, ...draft?.input.newGuardian },
  });
  const lookup = useCepLookup(form, "address.");
  useEffect(() => {
    // O erro de um campo some quando a pessoa o corrige; a conferência completa roda ao vincular.
    const subscription = form.watch((_, { name }) => {
      if (!name) return;
      setTouched(true);
      form.clearErrors(name.split(".")[0] as FieldPath<C.PatientCreateRequest>);
    });
    return () => subscription.unsubscribe();
  }, [form]);

  const pending = touched || contactTouched;
  useEffect(() => {
    onPending(pending);
    return () => onPending(false);
  }, [pending, onPending]);

  const chosenId = chosen?.id;
  useEffect(() => {
    // Uma leitura do cadastro escolhido: o contato (mascarado na tela) e os outros dependentes. Sem ela, o vínculo segue.
    if (!chosenId) return;
    let live = true;
    api.get(chosenId).then(
      (record) => {
        if (!live) return;
        setReadError(undefined);
        setChosen((current) => (current?.id === chosenId ? { ...current, record } : current));
      },
      (e: unknown) => {
        if (live) setReadError(e);
      },
    );
    return () => {
      live = false;
    };
  }, [api, chosenId, reads]);
  // O cadastro da pessoa pode ter sido completado na outra aba, aberta daqui: lê de novo na volta.
  const left = useRef(false);
  useEffect(() => {
    const back = () => {
      if (!left.current) return;
      left.current = false;
      setReads((n) => n + 1);
    };
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, []);

  const [newBirth, isPatient] = useWatch({ control: form.control, name: ["birthDate", "isPatient"] });
  const newIsPatient = !!isPatient;
  const newAge = ageOf(newBirth, today);
  const person = chosen ? personOf(chosen) : undefined;
  const hasPerson = !!chosen || creating;
  const legal = legalCheck(role.relationship, dependent.age);
  const changeRole = (next: Partial<Role>) => {
    setTouched(true);
    setIssues([]);
    setRole((current) => ({ ...current, ...next }));
  };

  function close() {
    if (busy) return;
    if (pending && !window.confirm("Fechar sem guardar o que você preencheu neste vínculo?")) return;
    onClose();
  }
  function choose(p: C.PatientListItem) {
    setReadError(undefined);
    setChosen({
      id: p.id,
      known: {
        name: p.displayName,
        birthDate: p.birthDate,
        cpfHint: p.cpfHint,
        isMinor: p.isMinor,
        phones: [],
        email: null,
        contactRead: false,
      },
    });
    setCreating(false);
    setTouched(true);
    setIssues([]);
    setTimeout(() => roleTitle.current?.focus(), 0);
  }
  function startNew() {
    const seed = fromSearch(typed.query, typed.birthDate);
    const before = form.getValues();
    // Outro nome ou documento na busca é outra pessoa: os dados de duas não se misturam.
    const other = (["fullName", "cpf", "cns"] as const).some((k) => seed[k] && before[k] && seed[k] !== before[k]);
    if (
      !started.current ||
      (other &&
        window.confirm(
          `Já há um cadastro começado aqui${before.fullName ? `, de ${before.fullName}` : ""}. Apagar e começar outro?`,
        ))
    )
      form.reset({ ...EMPTY, ...seed });
    else if (!other)
      for (const [key, value] of Object.entries(seed) as [keyof typeof seed, never][])
        if (!before[key]?.toString()) form.setValue(key, value, { shouldDirty: true });
    started.current = true;
    setCreating(true);
    setTimeout(() => form.setFocus(form.getValues("cpf") || !form.getValues("fullName") ? "cpf" : "fullName"), 0);
  }
  function showIssues(list: string[]) {
    setIssues(list);
    setTimeout(() => alertRef.current?.focus(), 0);
  }
  /** Os erros do cadastro novo ficam junto do campo; o painel abre os detalhes quando o erro está lá. */
  function fieldIssues(values: C.NewPersonInput): boolean {
    const found: { path: string; message: string }[] = [];
    const parsed = C.GuardianInputSchema.safeParse({
      newGuardian: values,
      relationship: role.relationship || "other",
      isLegal: false,
      isFinancial: true,
    });
    if (!parsed.success)
      for (const issue of parsed.error.issues)
        found.push({ path: issue.path.slice(1).join(".") || "root", message: issue.message });
    const has = (path: string) => found.some((f) => f.path === path || f.path.startsWith(`${path}.`));
    if ((role.isLegal || values.isPatient) && !values.birthDate && !has("birthDate"))
      found.push({
        path: "birthDate",
        message: role.isLegal
          ? "Informe a data de nascimento do responsável legal"
          : "Informe a data de nascimento do paciente",
      });
    if (values.isPatient && !values.sex) found.push({ path: "sex", message: "Selecione o sexo do paciente" });
    if (ageOf(values.birthDate, today) !== "minor" && !values.phones?.length && !has("phones"))
      found.push({ path: "phones", message: "Informe o telefone ou o WhatsApp (obrigatório para maior de idade)" });
    found.forEach((f) => form.setError(f.path as FieldPath<C.PatientCreateRequest>, { message: f.message }));
    if (found.some((f) => /^(socialName|motherName|motherUndeclared|cns|address)/.test(f.path))) setDetails(true);
    if (found[0]) {
      const first = found[0].path;
      setTimeout(() => form.setFocus(first as FieldPath<C.PatientCreateRequest>), 0);
    }
    return found.length > 0;
  }
  async function confirm(seen: string[] = acknowledged) {
    if (sending.current) return;
    setError(undefined);
    setIssues([]);
    form.clearErrors();
    if (!hasPerson) return showIssues(["Escolha uma pessoa na busca ou cadastre aqui."]);
    const values = creating ? cleaned(form.getValues()) : undefined;
    const missing = linkIssues(role, dependent.age, creating || !!person?.birthDate);
    const invalid = values ? fieldIssues(values) : false;
    if (missing.length) return showIssues(missing);
    if (invalid || !role.relationship) return;
    sending.current = true;
    setBusy(true);
    try {
      if (saved) {
        // O contato aberto para correção vai junto: o que foi digitado não se perde ao salvar o vínculo.
        if (contactTouched && !(await contact.current?.save())) return;
        const changes: C.GuardianLinkUpdateRequest = {
          ...(role.relationship !== saved.relationship ? { relationship: role.relationship } : {}),
          ...(role.isLegal !== saved.isLegal ? { isLegal: role.isLegal } : {}),
          ...(role.isFinancial !== saved.isFinancial ? { isFinancial: role.isFinancial } : {}),
        };
        if (Object.keys(changes).length) onLink(await api.updateGuardian(dependent.id!, saved.id, changes));
        onClose();
        return;
      }
      const link = { relationship: role.relationship, isLegal: role.isLegal, isFinancial: role.isFinancial };
      if (values) {
        const result = await api.duplicateCheck(duplicateCheckInput(values));
        if (result.exact) {
          setDuplicate({ candidates: [result.exact], exact: true });
          return;
        }
        const possible = result.possible.filter((c) => !seen.includes(c.id));
        if (possible.length) {
          setDuplicate({ candidates: possible, exact: false });
          return;
        }
      }
      onDraft({
        key: draft?.key ?? idempotencyKey(),
        input: values ? { newGuardian: values, ...link } : { guardianId: chosen!.id, ...link },
        acknowledged: values ? seen : [],
        person: values
          ? {
              name: values.socialName?.trim() || values.fullName,
              birthDate: values.birthDate ?? null,
              cpfHint: values.cpf ? C.maskCpf(C.onlyDigits(values.cpf)) : null,
              isMinor: newAge === "minor",
              phones: values.phones ?? [],
              email: values.email ?? null,
              contactRead: true,
            }
          : person!,
      });
      onClose();
    } catch (e) {
      setError(e);
      if (values)
        patientFieldErrors(e).forEach((f) =>
          form.setError(f.path as FieldPath<C.PatientCreateRequest>, { message: f.message }),
        );
      setTimeout(() => alertRef.current?.focus(), 0);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }
  const title = saved ? "Editar vínculo" : "Vincular responsável";
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent
        style={{ paddingBottom: keyboard }}
        className="gap-0 motion-reduce:animate-none data-[side=right]:w-full data-[side=right]:sm:max-w-xl"
        onOpenAutoFocus={(event) => {
          // Na busca, o foco vai para o campo; ao editar, para o título do que muda.
          if (!hasPerson) return;
          event.preventDefault();
          roleTitle.current?.focus();
        }}
      >
        <div className="space-y-1 border-b p-4 pr-12 sm:px-6">
          <SheetTitle className="text-lg font-semibold">{title}</SheetTitle>
          <SheetDescription>
            {saved
              ? `O que ${saved.guardian.displayName} é para ${dependent.name || "este paciente"}.`
              : `De ${dependent.name || "quem você está cadastrando"}. Os dados do paciente continuam na ficha.`}
          </SheetDescription>
        </div>
        <div className={`min-h-0 flex-1 space-y-6 overflow-y-auto p-4 sm:px-6 ${FIELD_AREA}`}>
          {!hasPerson && (
            <section aria-label="Busca" className="space-y-4">
              {dependent.mother && !motherSearch && !typed.searched && (
                <Button
                  type="button"
                  variant="secondary"
                  className="h-auto min-h-11 whitespace-normal text-left"
                  onClick={() => setMotherSearch(dependent.mother!)}
                >
                  Procurar a mãe da ficha: {dependent.mother}
                </Button>
              )}
              <PatientSearch
                key={motherSearch}
                initialQuery={motherSearch}
                compact
                recent={false}
                excludeId={dependent.id}
                onTyped={setTyped}
                onSelect={choose}
                unavailable={(p) =>
                  p.status !== "active"
                    ? "Cadastro inativo: reative antes de vincular."
                    : taken.includes(p.id)
                      ? "Já tem vínculo com este paciente."
                      : null
                }
              />
              <div className="space-y-2 border-t pt-4">
                <p className="text-sm text-muted-foreground">
                  {typed.searched
                    ? "Não está na lista? Cadastre sem sair daqui. O que você digitou na busca é aproveitado."
                    : "Procure primeiro: a pessoa pode já ser paciente ou responsável de alguém."}
                </p>
                <Button type="button" variant="outline" className="min-h-11" onClick={startNew}>
                  Cadastrar aqui
                </Button>
              </div>
            </section>
          )}
          {chosen && person && (
            <section aria-label="Pessoa escolhida" className="space-y-2">
              <p className="break-words text-base font-semibold">{person.name}</p>
              <p className="text-sm text-muted-foreground">
                {person.birthDate ? `Nascimento ${dateLabel(person.birthDate)}` : "Sem data de nascimento"} ·{" "}
                {person.cpfHint ?? "Sem CPF"}
              </p>
              <p className="text-sm text-muted-foreground">
                {chosen.record || person.contactRead || readError ? contactText(person) : "Lendo o contato…"}
              </p>
              {!!readError && !chosen.record && (
                <div role="alert" className="flex flex-wrap items-center gap-x-3 text-sm">
                  <p>Não foi possível ler o cadastro agora. O vínculo pode ser gravado assim mesmo.</p>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-h-11 px-0"
                    onClick={() => setReads((n) => n + 1)}
                  >
                    Tentar de novo
                  </Button>
                </div>
              )}
              {!saved && (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-h-11 px-0"
                  onClick={() => {
                    // O parentesco e os papéis eram da outra pessoa.
                    setChosen(undefined);
                    setRole(NO_ROLE);
                    setMotherSearch("");
                    setIssues([]);
                  }}
                >
                  Trocar pessoa
                </Button>
              )}
            </section>
          )}
          {creating && (
            <FormProvider {...form}>
              {/* O envio para na fronteira do painel: ele está dentro da ficha na árvore do React. */}
              <form
                method="post"
                noValidate
                autoComplete="off"
                className="space-y-5"
                onSubmit={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  void confirm();
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">Cadastro novo</h3>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto min-h-11 px-0"
                    onClick={() => {
                      setCreating(false);
                      setIssues([]);
                    }}
                  >
                    Voltar à busca
                  </Button>
                </div>
                <InlineCheck
                  label="Também é paciente"
                  checked={newIsPatient}
                  onChange={(checked) => form.setValue("isPatient", checked, { shouldDirty: true })}
                />
                <IdentityFields
                  contactRef={contactRef}
                  birthRequired={role.isLegal || newIsPatient}
                  optional={details}
                  onOptional={setDetails}
                />
                <ContactFields
                  ref={contactRef}
                  isMinor={newAge === "minor"}
                  legend="Contato desta pessoa"
                  help="Vale para tudo o que ela representar ou pagar."
                  copy
                />
                {details && (
                  <fieldset className="space-y-3">
                    <legend className="font-semibold">Endereço (opcional)</legend>
                    <AddressFields form={form} lookup={lookup} />
                  </fieldset>
                )}
                {form.formState.errors.root && (
                  <p role="alert" className="text-sm text-danger">
                    {form.formState.errors.root.message}
                  </p>
                )}
                {typeof form.formState.errors.phones?.message === "string" && (
                  <p role="alert" className="text-sm text-danger">
                    {form.formState.errors.phones.message}
                  </p>
                )}
                <button type="submit" hidden tabIndex={-1} aria-hidden="true" />
              </form>
            </FormProvider>
          )}
          {hasPerson && (
            <section className="space-y-4 border-t pt-5">
              <h3 ref={roleTitle} tabIndex={-1} className="font-semibold outline-none">
                O que esta pessoa é para {dependent.name || "o paciente"}
              </h3>
              <RoleFields role={role} onChange={changeRole} age={dependent.age} legal={legal} saved={saved} />
              {(person ? person.isMinor : newAge === "minor") && (
                <p role="status" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
                  Esta pessoa é menor de 18 anos. O vínculo pode ser gravado, mas ela não contrata nem assume a dívida
                  de um pacote.
                </p>
              )}
              {chosen?.record && role.isLegal && !person?.birthDate && (
                <p className="text-sm">
                  <Link
                    className="text-link underline"
                    href={`/pacientes/${chosen.id}/editar?abrir=nascimento`}
                    target="_blank"
                    onClick={() => {
                      left.current = true;
                    }}
                  >
                    Completar a data de nascimento de {person?.name} (abre em outra aba)
                  </Link>
                </p>
              )}
            </section>
          )}
          {saved && chosen?.record && (
            <section className="space-y-3 border-t pt-5">
              <h3 className="font-semibold">Dados pessoais de {chosen.record.displayName}</h3>
              {correcting ? (
                <SharedContact
                  ref={contact}
                  onTouched={() => setContactTouched(true)}
                  record={chosen.record}
                  dependentId={dependent.id}
                  onSaved={(record) => {
                    setChosen((current) => current && { ...current, record });
                    onLink({
                      ...saved,
                      guardian: { ...saved.guardian, phones: record.phones, displayName: record.displayName },
                    });
                    setCorrecting(false);
                    setContactTouched(false);
                  }}
                  onCancel={() => {
                    setCorrecting(false);
                    setContactTouched(false);
                  }}
                />
              ) : (
                <>
                  <p className="text-sm text-muted-foreground">
                    Estes dados são do cadastro da pessoa, não deste vínculo.
                  </p>
                  <Button type="button" variant="outline" className="min-h-11" onClick={() => setCorrecting(true)}>
                    Corrigir contato
                  </Button>
                </>
              )}
            </section>
          )}
        </div>
        <div className="space-y-3 border-t bg-popover p-4 sm:px-6">
          <div ref={alertRef} tabIndex={-1} className="space-y-2 outline-none empty:hidden">
            {issues.length > 0 && (
              <ul role="alert" className="space-y-1 rounded-lg bg-danger-soft p-3 text-sm text-danger">
                {issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
            {!!error && <PatientError error={error} />}
            {error instanceof ProblemError && error.code === "patient.last_legal_guardian" && (
              <p className="text-sm">Vincule antes outra pessoa como responsável legal.</p>
            )}
          </div>
          {hasPerson && (
            <div className="flex flex-wrap gap-3">
              <Button type="button" className="min-h-11" loading={busy} onClick={() => void confirm()}>
                {!saved ? "Vincular e voltar" : contactTouched ? "Salvar contato e vínculo" : "Salvar vínculo"}
              </Button>
              <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={close}>
                Cancelar
              </Button>
            </div>
          )}
          {!hasPerson && (
            <Button type="button" variant="outline" className="min-h-11" onClick={close}>
              Cancelar
            </Button>
          )}
        </div>
        {duplicate && (
          <DuplicateDialog
            candidates={duplicate.candidates}
            exact={duplicate.exact}
            busy={busy}
            onClose={() => setDuplicate(undefined)}
            onUse={(candidate) => {
              setDuplicate(undefined);
              if (taken.includes(candidate.id)) return showIssues(["Esta pessoa já tem vínculo com este paciente."]);
              setReadError(undefined);
              setChosen({
                id: candidate.id,
                known: {
                  name: candidate.displayName,
                  birthDate: candidate.birthDate ?? null,
                  cpfHint: candidate.cpfHint ?? null,
                  isMinor: false,
                  phones: [],
                  email: null,
                  contactRead: false,
                },
              });
              setCreating(false);
            }}
            onConfirm={() => {
              const seen = unique([...acknowledged, ...duplicate.candidates.map((c) => c.id)]);
              setAcknowledged(seen);
              setDuplicate(undefined);
              void confirm(seen);
            }}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

/** Sem campos vazios nem o endereço em branco: o que vai no envio é só o que foi preenchido. */
function cleaned(values: C.PatientCreateRequest): C.NewPersonInput {
  const person: C.PatientCreateRequest = { ...values };
  delete person.guardians;
  delete person.initialConsents;
  delete person.acknowledgedDuplicateIds;
  if (!Object.values(person.address ?? {}).some((v) => v?.trim())) delete person.address;
  return { ...person, phones: (person.phones ?? []).filter((p) => p.number.trim()) };
}

function RoleFields({
  role,
  onChange,
  age,
  legal,
  saved,
}: {
  role: Role;
  onChange: (role: Partial<Role>) => void;
  age: DependentAge;
  legal: ReturnType<typeof legalCheck>;
  saved?: C.GuardianLink;
}) {
  const id = useId();
  const both = role.isLegal && role.isFinancial;
  const expired = saved && saved.isLegal && !saved.legalEffective && role.isLegal;
  return (
    <div className="space-y-4">
      <div className="max-w-xs space-y-2">
        <label htmlFor={`${id}-relationship`} className="text-sm font-medium">
          Parentesco *
        </label>
        <select
          id={`${id}-relationship`}
          className={selectClass}
          value={role.relationship}
          aria-required
          onChange={(e) => onChange({ relationship: e.target.value as Role["relationship"] })}
        >
          <option value="">Selecione</option>
          {C.GUARDIAN_RELATIONSHIPS.map((r) => (
            <option key={r.code} value={r.code}>
              {r.label}
            </option>
          ))}
        </select>
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Papéis *</legend>
        <InlineCheck
          label="Responsável legal: representa o paciente"
          checked={role.isLegal}
          describedBy={`${id}-legal`}
          onChange={(isLegal) => onChange({ isLegal })}
        />
        <p
          id={`${id}-legal`}
          role="status"
          className={
            role.isLegal && legal.state === "conflict"
              ? "rounded-lg bg-warning-soft p-3 text-sm text-warning"
              : "text-sm text-muted-foreground"
          }
        >
          {expired
            ? "Este vínculo legal não vale hoje pela idade ou pela situação do cadastro. Ele continua gravado até você mudar."
            : legal.state === "ok"
              ? age === "minor"
                ? "Este parentesco pode representar o paciente, que é menor de idade."
                : "Este parentesco pode representar o paciente adulto sob curatela."
              : legal.message}
        </p>
        <InlineCheck
          label="Responsável financeiro: contato para pagamentos"
          checked={role.isFinancial}
          describedBy={`${id}-financial`}
          onChange={(isFinancial) => onChange({ isFinancial })}
        />
        <p id={`${id}-financial`} className="text-sm text-muted-foreground">
          É só uma sugestão para a venda. Assumir a dívida de um pacote é escolhido em cada contratação.
        </p>
        {!both && (
          <Button
            type="button"
            variant="link"
            className="h-auto min-h-11 whitespace-normal px-0 text-left"
            onClick={() => onChange({ isLegal: true, isFinancial: true })}
          >
            A mesma pessoa exerce os dois papéis
          </Button>
        )}
      </fieldset>
    </div>
  );
}

type SharedContactHandle = { save: () => Promise<boolean> };
/** O contato é da pessoa: mudar aqui muda para todos os que dependem dela, e a tela diz quem são. */
function SharedContact({
  ref,
  record,
  dependentId,
  onTouched,
  onSaved,
  onCancel,
}: {
  ref: Ref<SharedContactHandle>;
  record: C.Patient;
  dependentId?: string;
  onTouched: () => void;
  onSaved: (record: C.Patient) => void;
  onCancel: () => void;
}) {
  const api = usePatients();
  const form = useForm<C.PatientUpdateRequest>({
    defaultValues: { version: record.version, phones: record.phones, email: record.email },
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const others = record.dependents.filter((d) => d.dependent.id !== dependentId);
  const alertRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const subscription = form.watch((_, { name }) => {
      if (name) onTouched();
    });
    return () => subscription.unsubscribe();
  }, [form, onTouched]);
  useImperativeHandle(ref, () => ({ save }));
  async function save(): Promise<boolean> {
    if (busy) return false;
    setBusy(true);
    setError(undefined);
    try {
      const { phones, email } = form.getValues();
      onSaved(await api.update(record.id, { version: record.version, phones, email: email?.trim() || null }));
      return true;
    } catch (e) {
      setError(e);
      patientFieldErrors(e).forEach((f) =>
        form.setError(f.path as FieldPath<C.PatientUpdateRequest>, { message: f.message }),
      );
      setTimeout(() => alertRef.current?.focus(), 0);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormProvider {...form}>
      <div className="space-y-4">
        {others.length > 0 && (
          <p role="status" className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
            A mudança também vale para {new Intl.ListFormat("pt-BR").format(others.map((d) => d.dependent.displayName))}
            .
          </p>
        )}
        <ContactFields
          isMinor={record.isMinor}
          legend={`Contato de ${record.displayName}`}
          help="Termos já enviados ou assinados continuam com o contato da época."
          copy
        />
        <div ref={alertRef} tabIndex={-1} className="outline-none">
          <PatientError error={error} />
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" className="min-h-11" loading={busy} onClick={() => void save()}>
            Salvar contato
          </Button>
          <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={onCancel}>
            Manter como está
          </Button>
        </div>
      </div>
    </FormProvider>
  );
}
