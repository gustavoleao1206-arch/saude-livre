"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { FormProvider, useFieldArray, useForm, useWatch, type Resolver, type FieldPath } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ds/form-field";
import { Textarea } from "@/components/ui/textarea";
import { GuardianFields, PersonFields, TextField } from "./fields";
import { usePatientsHref } from "./directory/rollout";
import { CepLookupField, useCepLookup } from "@/features/addresses/cep-lookup";
import { CpfLookupSection } from "./cpf-lookup";
import type { ContactFieldsHandle } from "./contact-fields";
import {
  DuplicateDialog,
  type DuplicateChoice,
  duplicateCheckInput,
  patientFieldErrors,
  LoadingPatient,
  PatientError,
  PatientPage,
  PendingIssues,
  selectClass,
  unitToday,
  usePatient,
  usePatients,
} from "./shared";

type Values = Omit<C.PatientCreateRequest, "initialConsents"> & { version?: number };
const guardianDefault = (minor: boolean): C.GuardianInput => ({
  relationship: minor ? "mother" : "other",
  isLegal: minor,
  isFinancial: true,
  newGuardian: { fullName: "", isPatient: false, phones: [{ number: "", whatsapp: true }] },
});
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
        address: p.address,
        notes: p.notes,
        version: p.version,
        guardians: [],
      }
    : { fullName: "", isPatient: true, motherUndeclared: false, cpfPending: false, phones: [], guardians: [] };
}
type EmbeddedPatientForm = {
  initialName?: string;
  onCreated: (patient: C.Patient) => void;
  onCancel: () => void;
  onUseExisting: (id: string) => void;
};
export function PatientForm({
  patient,
  onReload,
  embedded: embeddedProp,
  after,
}: {
  patient?: C.Patient;
  onReload?: () => void;
  embedded?: EmbeddedPatientForm;
  /** Para onde ir depois de salvar, quando a pessoa veio corrigir o documento. */
  after?: string;
}) {
  const embedded = patient ? undefined : embeddedProp;
  const Heading = embedded ? "h3" : "h2";
  const api = usePatients(),
    session = useSession(),
    list = usePatientsHref(),
    router = useRouter();
  const schema = patient ? C.PatientUpdateRequestSchema : C.PatientCreateRequestSchema;
  // Mesmos campos visuais nos dois contratos; na edição a fachada recebe só os campos alterados.
  const contractResolver = zodResolver(schema) as Resolver<Values>;
  const form = useForm<Values>({
    resolver: (values, context, options) => {
      const input = { ...values };
      if (patient && !input.guardians?.length) delete input.guardians;
      return contractResolver(input, context, options);
    },
    defaultValues: { ...defaults(patient), ...(!patient && embedded ? { fullName: embedded.initialName ?? "" } : {}) },
  });
  const { setFocus } = form;
  useEffect(() => {
    if (after) setFocus("cpf");
  }, [after, setFocus]);
  const cepLookup = useCepLookup(form, "address.");
  const contactRef = useRef<ContactFieldsHandle>(null);
  const birthDate = useWatch({ control: form.control, name: "birthDate" });
  const notes = useWatch({ control: form.control, name: "notes" });
  const isPatient = useWatch({ control: form.control, name: "isPatient" });
  const { fields: guardians, append, remove } = useFieldArray({ control: form.control, name: "guardians" });
  const minor = !!birthDate && C.isMinorOn(birthDate, unitToday(session));
  const missingGuardian =
    minor &&
    !patient?.guardians.some(
      (g) => g.isLegal && g.guardian.status === "active" && C.isLegalRelationshipValidFor(g.relationship, minor),
    );
  const automaticGuardian = useRef(false);
  const needsGuardian = missingGuardian && (!patient || birthDate !== patient.birthDate);
  const [guardianNames, setGuardianNames] = useState<Record<string, string>>({});
  const [role, setRole] = useState("patient");
  const [error, setError] = useState<unknown>();
  const [pending, setPending] = useState<{
    values: Values;
    candidates: DuplicateChoice[];
    exact: boolean;
    guardianIndex?: number;
  }>();
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (needsGuardian && form.getValues("guardians")?.length === 0) {
      form.setValue("guardians", [guardianDefault(true)], { shouldDirty: true });
      automaticGuardian.current = true;
    } else if (patient && birthDate === patient.birthDate && automaticGuardian.current) {
      // Reverter a data também retira o vínculo exigido automaticamente pelo PATCH.
      form.setValue("guardians", [], { shouldDirty: true });
      automaticGuardian.current = false;
    }
  }, [needsGuardian, form, patient, birthDate]);
  useEffect(() => {
    if (!minor && form.getValues("cpfPending") && !patient?.cpfPending)
      form.setValue("cpfPending", false, { shouldDirty: true });
  }, [minor, form, patient?.cpfPending]);
  async function showError(e: unknown, values: Values) {
    setError(e);
    for (const issue of patientFieldErrors(e))
      form.setError(issue.path as FieldPath<Values>, {
        message: issue.message,
        type: e instanceof ProblemError && e.problem.existingId ? `existing:${e.problem.existingId}` : "server",
      });
    if (e instanceof ProblemError && e.problem.existingId) {
      const path = e.problem.errors?.find((i) => /^guardians\.\d+\.newGuardian\./.test(i.path))?.path;
      const index = path ? Number(path.split(".")[1]) : undefined;
      if (index !== undefined) {
        const g = values.guardians?.[index]?.newGuardian;
        if (g)
          setPending({
            values,
            exact: true,
            guardianIndex: index,
            candidates: [{ id: e.problem.existingId, displayName: "Cadastro existente" }],
          });
      }
    }
    if (e instanceof ProblemError && e.code === "patient.possible_duplicate") {
      // A recusa pode ter surgido depois da conferência inicial. Relaciona cada candidato
      // à pessoa nova antes de permitir substituir um responsável.
      for (const [index, g] of (values.guardians ?? []).entries()) {
        if (!g.newGuardian) continue;
        try {
          const result = await api.duplicateCheck(duplicateCheckInput(g.newGuardian));
          const candidates = result.possible.filter((c) => e.problem.duplicates?.some((d) => d.id === c.id));
          if (candidates.length) {
            setPending({ values, exact: false, candidates, guardianIndex: index });
            return;
          }
        } catch {
          /* Mantém a recusa original se a nova conferência falhar. */
        }
      }
      setPending({ values, exact: false, candidates: e.problem.duplicates ?? [] });
    }
  }
  async function save(values: Values, acknowledged: string[] = []) {
    setBusy(true);
    setError(undefined);
    acknowledged = [...new Set([...(values.acknowledgedDuplicateIds ?? []), ...acknowledged])];
    try {
      let saved: C.Patient;
      if (patient) {
        const changes: Record<string, unknown> = { version: patient.version, acknowledgedDuplicateIds: acknowledged };
        for (const key of Object.keys(form.formState.dirtyFields)) {
          if (key === "cns" && !values.cns) continue;
          if (key === "cpf" && !values.cpf && !(values.cpf === null && (values.foreignDocument || values.cpfPending)))
            continue;
          const value = values[key as keyof Values];
          if (key === "guardians" && !values.guardians?.length) continue;
          if (value !== undefined) changes[key] = value;
        }
        if (typeof changes.cpf === "string") changes.cpfPending = false;
        if (Object.keys(changes).length === 2) {
          form.setError("root", { message: "Nenhuma alteração para salvar." });
          return;
        }
        const validated = C.PatientUpdateRequestSchema.safeParse(changes);
        if (!validated.success)
          throw new ProblemError(
            problemFromCode("validation_failed", {
              errors: validated.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
            }),
          );
        saved = await api.update(patient.id, validated.data);
      } else {
        const input: C.PatientCreateRequest = C.PatientCreateRequestSchema.parse({
          ...values,
          acknowledgedDuplicateIds: acknowledged,
        });
        // O schema preenche [] por padrão; o cadastro não registra consentimentos iniciais.
        delete input.initialConsents;
        saved = await api.create(input);
      }
      setPending(undefined);
      form.reset();
      if (embedded) embedded.onCreated(saved);
      else router.push(after ?? `/pacientes/${saved.id}`);
    } catch (e) {
      await showError(e, { ...values, acknowledgedDuplicateIds: acknowledged });
    } finally {
      setBusy(false);
    }
  }
  async function check(values: Values) {
    setBusy(true);
    setError(undefined);
    try {
      if (role === "guardian" && !values.birthDate) {
        form.setError("birthDate", { message: "Informe a data de nascimento do responsável" });
        return;
      }
      // Mesma regra da API (patient-rules): paciente sem data não passa ao cadastrar nem quando a data ou o
      // papel mudam; um cadastro antigo sem a data continua podendo ser alterado em outros campos (ADR-0046).
      const birthTouched = !patient || ["birthDate", "isPatient"].some((key) => key in form.formState.dirtyFields);
      if (values.isPatient && !values.birthDate && birthTouched) {
        form.setError("birthDate", { message: "Informe a data de nascimento do paciente" });
        return;
      }
      const checkMain =
        !patient ||
        ["fullName", "birthDate", "motherName", "cpf", "cns", "foreignDocument"].some(
          (key) => key in form.formState.dirtyFields,
        );
      const checks = [
        ...(checkMain ? [{ input: { ...values, excludeId: patient?.id }, prefix: "" }] : []),
        ...(values.guardians ?? []).flatMap((g, i) =>
          g.newGuardian ? [{ input: g.newGuardian, prefix: `guardians.${i}.newGuardian.` }] : [],
        ),
      ];

      for (const { input, prefix } of checks) {
        const result = await api.duplicateCheck(duplicateCheckInput(input));
        if (result.exact) {
          const name =
            prefix + (result.exact.reason === "foreign_document" ? "foreignDocument.number" : result.exact.reason);
          form.setError(name as FieldPath<Values>, {
            message: "Este identificador já está cadastrado na rede.",
            type: `existing:${result.exact.id}`,
          });
          setPending({
            values,
            exact: true,
            candidates: [result.exact],
            guardianIndex: prefix ? Number(prefix.split(".")[1]) : undefined,
          });
          return;
        }
        const possible = result.possible.filter((c) => !values.acknowledgedDuplicateIds?.includes(c.id));
        if (possible.length) {
          setPending({
            values,
            candidates: possible,
            exact: false,
            guardianIndex: prefix ? Number(prefix.split(".")[1]) : undefined,
          });
          return;
        }
      }
      await save(values);
    } catch (e) {
      await showError(e, values);
    } finally {
      setBusy(false);
    }
  }
  return (
    <FormProvider {...form}>
      <form method="post" noValidate autoComplete="off" className="space-y-6" onSubmit={form.handleSubmit(check)}>
        {patient && <PendingIssues issues={patient.pendingIssues} />}
        <p className="text-sm text-muted-foreground">Campos com * são obrigatórios. Use apenas dados cadastrais.</p>
        {!patient && (
          <CpfLookupSection
            contactRef={contactRef}
            minor={minor}
            birthRequired={!!isPatient || role === "guardian"}
            headingLevel={embedded ? 3 : 2}
          />
        )}
        <section className="surface space-y-5 p-4 sm:p-6">
          <Heading className="text-lg font-semibold">Dados pessoais</Heading>
          {!embedded && (
            <label className="block space-y-2 text-sm">
              Papel da pessoa
              <select
                className={selectClass}
                value={isPatient ? "patient" : role === "payer" ? "payer" : "guardian"}
                onChange={(e) => {
                  setRole(e.target.value);
                  form.setValue("isPatient", e.target.value === "patient", { shouldDirty: true });
                }}
              >
                <option value="patient">Paciente</option>
                <option value="guardian">Responsável</option>
                <option value="payer">Só pagador</option>
              </select>
            </label>
          )}
          <PersonFields editing={patient} legal={role === "guardian"} cpfFirst={!patient} contactRef={contactRef} />
        </section>
        <section className="surface space-y-4 p-4 sm:p-6">
          <Heading className="text-lg font-semibold">Endereço</Heading>
          <div className="grid min-w-0 gap-4 sm:grid-cols-2">
            <CepLookupField form={form} lookup={cepLookup} />
            <TextField name="address.street" label="Logradouro" />
            <TextField name="address.number" label="Número" />
            <TextField name="address.complement" label="Complemento" />
            <TextField name="address.district" label="Bairro" />
            <TextField name="address.city" label="Cidade" />
            <TextField name="address.uf" label="UF" options={Object.fromEntries(C.UF_CODES.map((uf) => [uf, uf]))} />
          </div>
        </section>
        <p
          role="status"
          className={
            patient && missingGuardian && !needsGuardian
              ? "rounded-lg bg-warning-soft p-4 text-sm text-warning"
              : undefined
          }
        >
          {patient && missingGuardian && !needsGuardian
            ? `${C.PATIENT_PENDING_ISSUE_LABELS.legal_guardian_missing}. Você pode salvar as outras alterações do cadastro.`
            : ""}
        </p>
        {(needsGuardian || guardians.length > 0) && (
          <section className="surface space-y-5 p-4 sm:p-6">
            <Heading className="text-lg font-semibold">
              {needsGuardian ? "Responsável legal obrigatório" : "Novos responsáveis"}
            </Heading>
            <p className="text-sm text-muted-foreground">
              O vínculo e a pessoa nova serão salvos junto com este cadastro.
            </p>
            {guardians.map((g, i) => (
              <fieldset key={g.id} className="space-y-4 rounded-lg border p-4">
                <legend className="px-2 font-medium">Responsável {i + 1}</legend>
                <GuardianFields
                  prefix={`guardians.${i}.`}
                  selectedName={guardianNames[form.getValues(`guardians.${i}.guardianId`) ?? ""]}
                  dependentIsMinor={minor}
                  excludeId={patient?.id}
                  onSelect={(p) => setGuardianNames((names) => ({ ...names, [p.id]: p.displayName }))}
                />
                <Button type="button" variant="outline" onClick={() => remove(i)}>
                  Remover responsável {i + 1}
                </Button>
              </fieldset>
            ))}
          </section>
        )}
        {guardians.length + (patient?.guardians.length ?? 0) < 4 && (
          <Button type="button" variant="outline" onClick={() => append(guardianDefault(minor))}>
            Adicionar responsável
          </Button>
        )}
        <section className="surface space-y-4 p-4 sm:p-6">
          <FormField
            control={form.control}
            name="notes"
            label="Observações administrativas"
            help="Não registre informações de saúde aqui"
          >
            {(field, a11y) => (
              <Textarea {...field} {...a11y} value={String(field.value ?? "")} maxLength={500} rows={4} />
            )}
          </FormField>
          <p className="text-right text-xs text-muted-foreground">{String(notes ?? "").length}/500 caracteres</p>
        </section>
        {Object.keys(form.formState.errors).length > 0 && (
          <div role="alert" className="text-sm text-danger">
            <p>Confira os campos destacados.</p>
            {["guardians", "phones", "root"].map((key) => {
              const issue = form.formState.errors[key as keyof typeof form.formState.errors];
              return typeof issue?.message === "string" ? <p key={key}>{issue.message}</p> : null;
            })}
          </div>
        )}
        <PatientError
          error={error}
          reload={
            error instanceof ProblemError && error.code === "resource.version_conflict"
              ? (onReload ?? (() => router.refresh()))
              : undefined
          }
        />
        <div className="flex flex-wrap gap-3">
          <Button type="submit" loading={busy || form.formState.isSubmitting}>
            {patient ? "Salvar alterações" : "Cadastrar pessoa"}
          </Button>
          {embedded ? (
            <Button type="button" variant="outline" onClick={embedded.onCancel}>
              Cancelar
            </Button>
          ) : (
            <Button asChild variant="outline">
              <Link href={after ?? (patient ? `/pacientes/${patient.id}` : list)}>Cancelar</Link>
            </Button>
          )}
        </div>
      </form>
      {pending && (
        <DuplicateDialog
          candidates={pending.candidates}
          exact={pending.exact}
          busy={busy}
          onClose={() => {
            if (!busy) setPending(undefined);
          }}
          onUsePerson={
            embedded && pending.guardianIndex === undefined
              ? (candidate) => {
                  setPending(undefined);
                  embedded.onUseExisting(candidate.id);
                }
              : undefined
          }
          onUse={
            pending.guardianIndex === undefined
              ? undefined
              : (candidate) => {
                  const index = pending.guardianIndex!;
                  form.setValue(`guardians.${index}.newGuardian`, undefined, { shouldDirty: true });
                  form.setValue(`guardians.${index}.guardianId`, candidate.id, { shouldDirty: true });
                  form.clearErrors(`guardians.${index}`);
                  setGuardianNames((names) => ({ ...names, [candidate.id]: candidate.displayName }));
                  setError(undefined);
                  setPending(undefined);
                }
          }
          onConfirm={() =>
            void check({
              ...pending.values,
              acknowledgedDuplicateIds: [
                ...new Set([
                  ...(pending.values.acknowledgedDuplicateIds ?? []),
                  ...pending.candidates.map((c) => c.id),
                ]),
              ],
            })
          }
        />
      )}
    </FormProvider>
  );
}
function EditContent({ id, after }: { id: string; after?: string }) {
  const result = usePatient(id);
  if (!result.data) return <LoadingPatient error={result.error} reload={result.reload} />;
  if (result.data.status === "inactive")
    return <p role="alert">Este cadastro está inativo. Reative-o antes de editar.</p>;
  return (
    <PatientForm key={`${id}:${result.data.version}`} patient={result.data} onReload={result.reload} after={after} />
  );
}
export function PatientFormPage({ id, after }: { id?: string; after?: string }) {
  return (
    <PatientPage title={id ? "Editar cadastro" : "Novo cadastro"} permission="patients.write">
      {id ? <EditContent id={id} after={after} /> : <PatientForm />}
    </PatientPage>
  );
}
