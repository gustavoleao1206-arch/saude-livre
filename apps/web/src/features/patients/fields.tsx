"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PatientSearch } from "./search";
import { selectClass, unitToday } from "./shared";

export function TextField({
  name,
  label,
  type = "text",
  help,
  format,
  options,
  required = false,
}: {
  name: string;
  label: string;
  type?: string;
  help?: string;
  format?: (v: string) => string;
  options?: Record<string, string>;
  required?: boolean;
}) {
  const form = useFormContext();
  const errorType = form.getFieldState(name, form.formState).error?.type;
  const existingId = typeof errorType === "string" && errorType.startsWith("existing:") ? errorType.slice(9) : null;
  return (
    <div className="min-w-0 space-y-2">
      <FormField control={form.control} name={name} label={label + (required ? " *" : "")} help={help}>
        {(field, a11y) =>
          options ? (
            <select
              {...field}
              {...a11y}
              value={String(field.value ?? "")}
              className={selectClass}
              aria-required={required}
              onChange={(e) => field.onChange(e.target.value || null)}
            >
              <option value="">Selecione</option>
              {Object.entries(options).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          ) : (
            <Input
              {...field}
              {...a11y}
              type={type}
              aria-required={required}
              value={String(field.value ?? "")}
              onChange={(e) =>
                field.onChange(
                  type === "date" ? e.target.value || null : format ? format(e.target.value) : e.target.value,
                )
              }
            />
          )
        }
      </FormField>
      {existingId && (
        <Link className="inline-block py-2 text-sm text-link underline" href={`/pacientes/${existingId}`}>
          Abrir o cadastro existente
        </Link>
      )}
    </div>
  );
}
export function CheckField({
  name,
  label,
  disabled,
  help,
  onChange,
}: {
  name: string;
  label: string;
  disabled?: boolean;
  help?: string;
  onChange?: (value: boolean) => void;
}) {
  const form = useFormContext();
  return (
    <FormField control={form.control} name={name} label={label} help={help}>
      {(field, a11y) => (
        <div>
          <input
            ref={field.ref}
            name={field.name}
            onBlur={field.onBlur}
            {...a11y}
            type="checkbox"
            className="size-6 accent-primary"
            checked={!!field.value}
            disabled={disabled}
            onChange={(e) => {
              field.onChange(e.target.checked);
              onChange?.(e.target.checked);
            }}
          />
        </div>
      )}
    </FormField>
  );
}
export function PersonFields({
  prefix = "",
  editing,
  legal = false,
  cpfFirst = false,
}: {
  prefix?: string;
  editing?: C.Patient;
  legal?: boolean;
  cpfFirst?: boolean;
}) {
  const form = useFormContext(),
    session = useSession();
  const key = (field: string) => prefix + field;
  const birth = useWatch({ control: form.control, name: key("birthDate") }) as string | null;
  const isPatient = !!useWatch({ control: form.control, name: key("isPatient") });
  const pending = !!useWatch({ control: form.control, name: key("cpfPending") });
  const undeclared = !!useWatch({ control: form.control, name: key("motherUndeclared") });
  const phones = (useWatch({ control: form.control, name: key("phones") }) ?? []) as C.PhoneInput[];
  const foreign = !!useWatch({ control: form.control, name: key("foreignDocument") });
  const isMinor = !!birth && /^\d{4}-\d{2}-\d{2}$/.test(birth) && C.isMinorOn(birth, unitToday(session));
  const phoneMask = (v: string) =>
    v.startsWith("+")
      ? v
      : C.onlyDigits(v)
          .slice(0, 11)
          .replace(/^(\d{2})(\d{4,5})(\d{4})$/, "($1) $2-$3");
  return (
    <div className="space-y-5">
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        <TextField name={key("fullName")} label="Nome civil" required />
        <TextField
          name={key("socialName")}
          label="Nome social"
          help="Quando informado, será o nome exibido no atendimento."
        />
        {!cpfFirst && (
          <TextField name={key("birthDate")} label="Data de nascimento" type="date" required={isPatient || legal} />
        )}
        <TextField name={key("sex")} label="Sexo" options={C.PATIENT_SEX_LABELS} required={isPatient} />
        {!undeclared && <TextField name={key("motherName")} label="Nome da mãe" />}
        <CheckField
          name={key("motherUndeclared")}
          label="Mãe não declarada"
          onChange={(checked) => {
            if (checked) form.setValue(key("motherName"), null, { shouldDirty: true });
          }}
        />
      </div>
      <div className="space-y-4 rounded-lg border p-4">
        <h3 className="font-semibold">Identificadores</h3>
        {editing && (
          <p className="text-sm text-muted-foreground">
            CPF atual: {editing.cpfHint ?? "Não informado"} · CNS: {editing.cnsHint ?? "Não informado"}
            {editing.foreignDocument && ` · Documento: ${editing.foreignDocument.hint}`}. Para substituir, digite o
            número novo completo. Campos vazios mantêm os identificadores atuais.
          </p>
        )}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={foreign}
            onChange={(e) => {
              form.setValue(
                key("foreignDocument"),
                e.target.checked ? { type: "passport", country: "", number: "" } : undefined,
                { shouldDirty: true },
              );
              if (e.target.checked) {
                form.setValue(key("cpf"), null, { shouldDirty: true });
                form.setValue(key("cpfPending"), false, { shouldDirty: true });
              }
            }}
          />
          Estrangeiro sem CPF
        </label>
        {!cpfFirst && isMinor && !foreign && (
          <CheckField
            name={key("cpfPending")}
            label="Ainda sem CPF"
            onChange={(checked) => {
              if (checked) form.setValue(key("cpf"), null, { shouldDirty: true });
            }}
          />
        )}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          {foreign ? (
            <>
              <TextField
                name={key("foreignDocument.type")}
                label="Tipo de documento"
                required
                options={C.FOREIGN_DOCUMENT_TYPE_LABELS}
              />
              <TextField
                name={key("foreignDocument.country")}
                label="País emissor (duas letras)"
                required
                format={(v) => v.toUpperCase().slice(0, 2)}
              />
              <TextField name={key("foreignDocument.number")} label="Número do documento" required />
            </>
          ) : (
            !cpfFirst &&
            !(pending && isMinor) && (
              <TextField
                name={key("cpf")}
                label={editing ? "Novo CPF" : "CPF"}
                required={!editing}
                format={(v) => {
                  if (v) form.setValue(key("cpfPending"), false, { shouldDirty: true });
                  return C.formatCpf(C.onlyDigits(v).slice(0, 11));
                }}
              />
            )
          )}
          <TextField
            name={key("cns")}
            label={editing ? "Novo CNS" : "CNS (opcional)"}
            format={(v) => C.formatCns(C.onlyDigits(v).slice(0, 15))}
          />
        </div>
      </div>
      <fieldset className="space-y-3">
        <legend className="mb-3 font-semibold">
          Contatos
          {!isMinor ? " · ao menos um telefone obrigatório" : " · o menor utiliza os telefones dos responsáveis"}
        </legend>
        {phones.map((_, i) => (
          <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto_auto]" key={i}>
            <TextField
              name={key(`phones.${i}.number`)}
              label={`Telefone ${i + 1}`}
              format={phoneMask}
              help="Com DDD, ou internacional com +"
              required={!isMinor && i === 0}
            />
            <CheckField name={key(`phones.${i}.whatsapp`)} label={`Telefone ${i + 1} tem WhatsApp`} />
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                form.setValue(
                  key("phones"),
                  phones.filter((_, n) => n !== i),
                  { shouldDirty: true },
                )
              }
            >
              Remover telefone {i + 1}
            </Button>
          </div>
        ))}
        {phones.length < 2 && (
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              form.setValue(key("phones"), [...phones, { number: "", whatsapp: false }], { shouldDirty: true })
            }
          >
            Adicionar telefone
          </Button>
        )}
        <TextField name={key("email")} label="E-mail (opcional)" type="email" />
      </fieldset>
    </div>
  );
}
export function GuardianFields({
  prefix,
  dependentIsMinor,
  excludeId,
  onSelect,
  selectedName,
}: {
  prefix: string;
  dependentIsMinor: boolean;
  excludeId?: string;
  onSelect?: (patient: C.PatientListItem) => void;
  selectedName?: string;
}) {
  const form = useFormContext(),
    session = useSession();
  const guardianId = useWatch({ control: form.control, name: prefix + "guardianId" }) as string | undefined;
  const [chosenMode, setMode] = useState<"existing" | "new">("new");
  const mode = guardianId ? "existing" : chosenMode;
  const [selected, setSelected] = useState<C.PatientListItem>();
  const birthDate = useWatch({ control: form.control, name: prefix + "newGuardian.birthDate" }) as string | null;
  const isLegal = !!useWatch({ control: form.control, name: prefix + "isLegal" });
  const minor = mode === "new" ? !!birthDate && C.isMinorOn(birthDate, unitToday(session)) : selected?.isMinor;
  function switchMode(next: "new" | "existing") {
    setMode(next);
    setSelected(undefined);
    form.setValue(prefix + "guardianId", undefined);
    form.setValue(
      prefix + "newGuardian",
      next === "new" ? { fullName: "", isPatient: false, phones: [{ number: "", whatsapp: true }] } : undefined,
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={mode === "new" ? "secondary" : "outline"}
          aria-pressed={mode === "new"}
          onClick={() => switchMode("new")}
        >
          Cadastrar responsável aqui
        </Button>
        <Button
          type="button"
          variant={mode === "existing" ? "secondary" : "outline"}
          aria-pressed={mode === "existing"}
          onClick={() => switchMode("existing")}
        >
          Escolher pessoa cadastrada
        </Button>
      </div>
      {mode === "new" ? (
        <>
          <CheckField name={prefix + "newGuardian.isPatient"} label="Também é paciente" />
          <PersonFields prefix={prefix + "newGuardian."} legal={isLegal} />
        </>
      ) : (
        <>
          <PatientSearch
            recent={false}
            excludeId={excludeId}
            onSelect={(p) => {
              setSelected(p);
              onSelect?.(p);
              form.setValue(prefix + "guardianId", p.id, { shouldValidate: true });
            }}
          />
          <FormField control={form.control} name={prefix + "guardianId"} label="Responsável selecionado">
            {(_, a11y) => (
              <Input
                {...a11y}
                readOnly
                value={
                  selected?.displayName ??
                  (guardianId ? (selectedName ?? "Cadastro existente selecionado") : "Selecione uma pessoa na busca")
                }
              />
            )}
          </FormField>
        </>
      )}
      <p role="status" className={selected ? "rounded-lg bg-info-soft p-3 text-info" : undefined}>
        {selected ? `Selecionado: ${selected.displayName}` : ""}
      </p>
      <RelationshipFields prefix={prefix} dependentIsMinor={dependentIsMinor} />
      <p role="status" className={minor ? "rounded-lg bg-warning-soft p-3 text-sm text-warning" : undefined}>
        {minor ? "Este responsável é menor de 18 anos. Confira os dados; o vínculo pode ser cadastrado." : ""}
      </p>
    </div>
  );
}

export function RelationshipFields({ prefix = "", dependentIsMinor }: { prefix?: string; dependentIsMinor: boolean }) {
  const form = useFormContext();
  const relationship = useWatch({ control: form.control, name: prefix + "relationship" }) as C.GuardianRelationship;
  const validLegal = C.isLegalRelationshipValidFor(relationship, dependentIsMinor);
  useEffect(() => {
    if (!validLegal && form.getValues(prefix + "isLegal"))
      form.setValue(prefix + "isLegal", false, { shouldDirty: true, shouldValidate: true });
  }, [validLegal, form, prefix]);
  return (
    <>
      <FormField control={form.control} name={prefix + "relationship"} label="Parentesco">
        {(field, a11y) => (
          <select
            {...field}
            {...a11y}
            className={selectClass}
            onChange={(e) => {
              field.onChange(e.target.value);
              if (!C.isLegalRelationshipValidFor(e.target.value as C.GuardianRelationship, dependentIsMinor)) {
                form.setValue(prefix + "isLegal", false);
                form.setValue(prefix + "isFinancial", true);
              }
            }}
          >
            {C.GUARDIAN_RELATIONSHIPS.map((r) => (
              <option key={r.code} value={r.code}>
                {r.label}
              </option>
            ))}
          </select>
        )}
      </FormField>
      {relationship === "curator" && (
        <p className="text-sm text-warning">Curador é responsável legal: só para adulto sob curatela</p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <CheckField
          name={prefix + "isLegal"}
          label="Responsável legal"
          disabled={!validLegal}
          help={
            !validLegal
              ? "Este parentesco não pode ser legal para a idade desta pessoa; pode ser financeiro."
              : undefined
          }
        />
        <CheckField name={prefix + "isFinancial"} label="Responsável financeiro" />
      </div>
    </>
  );
}
