"use client";

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { Controller, useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { displayPhones, serializePhones, type ContactFieldsHandle } from "./contact-fields";
import { CheckField, TextField } from "./fields";
import { PatientDialog, unitToday, usePatients } from "./shared";

const lookupFields = ["fullName", "socialName", "birthDate", "sex", "motherName"] as const;
const addressFields = ["postalCode", "street", "number", "complement", "district", "city", "uf"] as const;
const phoneFields = ["telephone", "whatsapp"] as const;
type Conflict = {
  name: (typeof lookupFields)[number] | (typeof phoneFields)[number] | "email" | "address";
  entered: string;
  found: string;
};
const fieldLabels = {
  fullName: ["Nome civil digitado", "Nome civil da consulta"],
  birthDate: ["Data de nascimento digitada", "Data de nascimento da consulta"],
  socialName: ["Nome social digitado", "Nome social da consulta"],
  sex: ["Sexo digitado", "Sexo da consulta"],
  motherName: ["Nome da mãe digitado", "Nome da mãe da consulta"],
  telephone: ["Telefone digitado", "Telefone da consulta"],
  whatsapp: ["WhatsApp digitado", "WhatsApp da consulta"],
  email: ["E-mail digitado", "E-mail da consulta"],
  address: ["Endereço digitado", "Endereço da consulta"],
};
const writeOptions = { shouldDirty: true, shouldValidate: true };
const normalizeText = (value: string) =>
  value.trim().replace(/\s+/g, " ").normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("pt-BR");
const phoneDigits = (value: string) => C.onlyDigits(C.formatPhone(value));
const normalizeEmail = (value: string) => value.trim().toLowerCase();
const minorContactMessage = "Os telefones e o e-mail do menor ficam com os responsáveis.";
const hasContacts = (answer: C.PatientCpfLookupResult) => answer.phones.length > 0 || !!answer.email;
function formatAddress(address: C.PatientCreateRequest["address"]) {
  if (!address) return "";
  const street = [address.street, address.number, address.complement].filter((value) => value?.trim()).join(", ");
  const locality = [address.district, [address.city, address.uf].filter(Boolean).join("/")].filter(Boolean).join(", ");
  return [
    [street, locality].filter(Boolean).join(" – "),
    address.postalCode ? `CEP ${C.formatCep(address.postalCode)}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}
function successMessage(answer: C.PatientCpfLookupResult, isMinor: boolean) {
  const telephone = !isMinor && answer.phones.some((phone) => !phone.whatsapp);
  const whatsapp = !isMinor && answer.phones.some((phone) => phone.whatsapp);
  const email = !isMinor && answer.email;
  const fields = [
    answer.fullName?.trim() && "nome",
    answer.birthDate && "data de nascimento",
    answer.sex && "sexo",
    answer.motherName?.trim() && "nome da mãe",
    telephone && "telefone",
    whatsapp && "WhatsApp",
    email && "e-mail",
    answer.address && "endereço",
  ].filter((value): value is string => !!value);
  const list = new Intl.ListFormat("pt-BR", { type: "conjunction" }).format(fields);
  return [
    list ? `Preenchidos pela consulta: ${list}.` : "A consulta não trouxe dados para preencher.",
    telephone || whatsapp || email || answer.address
      ? "Confira com a pessoa, principalmente o telefone, o e-mail e o endereço, que podem estar desatualizados."
      : "Confira com o documento da pessoa.",
    answer.birthDate === null && "A data de nascimento não veio: preencha à mão.",
    isMinor && hasContacts(answer) && minorContactMessage,
  ]
    .filter(Boolean)
    .join(" ");
}

export function CpfLookupSection({
  minor,
  birthRequired,
  headingLevel = 2,
  contactRef,
  line = false,
  currentCpf,
  children,
}: {
  minor: boolean;
  birthRequired: boolean;
  /** (T-0080) 3 dentro do cadastro embutido no agendamento, que fica sob o `h2` "1. Pessoa". */
  headingLevel?: 2 | 3;
  contactRef?: RefObject<ContactFieldsHandle | null>;
  /** (ADR-0065) CPF, nascimento e busca na mesma linha, dentro da identificação. */
  line?: boolean;
  /** (ADR-0065) Na edição, o CPF gravado, mascarado: o campo vazio mantém esse número. */
  currentCpf?: string | null;
  /** (ADR-0065) As opções que ficam junto do CPF. */
  children?: ReactNode;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const form = useFormContext<C.PatientCreateRequest>();
  const api = usePatients();
  const session = useSession();
  const [cpf, cpfPending, foreignDocument] = useWatch({
    control: form.control,
    name: ["cpf", "cpfPending", "foreignDocument"],
  });
  const [result, setResult] = useState<C.PatientCpfLookupResult>();
  const [replacement, setReplacement] = useState<{ conflicts: Conflict[]; contactsDeferred: boolean }>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const missingId = useId();
  const lookupButton = useRef<HTMLButtonElement>(null);
  const request = useRef({ id: 0, busy: false });
  const { watch } = form;

  useEffect(() => {
    const current = request.current;
    // Invalida também consultas em andamento, inclusive se a pessoa mudar e depois restaurar o CPF.
    const subscription = watch((_, { name }) => {
      if (!name || ["cpf", "cpfPending", "foreignDocument"].includes(name)) {
        current.id++;
        current.busy = false;
        setBusy(false);
        setResult(undefined);
        setMessage(undefined);
        setReplacement(undefined);
        setError(undefined);
      }
    });
    return () => {
      subscription.unsubscribe();
      current.id++;
      current.busy = false;
    };
  }, [watch]);

  useEffect(() => {
    if (!replacement) return;
    const button = lookupButton.current;
    return () => {
      // Depois da restauração do PatientDialog, volta à busca mesmo se o foco mudou durante a consulta.
      window.setTimeout(() => button?.focus(), 0);
    };
  }, [replacement]);

  const available = !cpfPending && !foreignDocument;
  const valid = C.PatientCpfLookupRequestSchema.safeParse({ cpf }).success;
  function isMinor(birthDate = form.getValues("birthDate")) {
    return !!birthDate && /^\d{4}-\d{2}-\d{2}$/.test(birthDate) && C.isMinorOn(birthDate, unitToday(session));
  }
  function applyAddress(address: C.Address, replace: boolean) {
    for (const name of addressFields) {
      if (replace || !form.getValues(`address.${name}`)?.trim()) {
        if (name === "uf") form.setValue("address.uf", address.uf, writeOptions);
        else
          form.setValue(
            `address.${name}`,
            name === "postalCode" ? C.formatCep(address[name] ?? "") : (address[name] ?? ""),
            writeOptions,
          );
      }
    }
  }
  function mergeContacts(answer: C.PatientCpfLookupResult, replace: boolean, apply: boolean) {
    const values = contactRef?.current?.getValues() ?? displayPhones(form.getValues("phones") ?? []);
    const conflicts: Conflict[] = [];
    let changed = false;
    for (const name of phoneFields) {
      const number = answer.phones.find((phone) => phone.whatsapp === (name === "whatsapp"))?.number;
      if (!number) continue;
      const found = C.formatPhone(number);
      const entered = values[name];
      if (phoneDigits(entered) === phoneDigits(found)) continue;
      if (entered.trim()) conflicts.push({ name, entered: C.formatPhone(entered), found });
      if (!entered.trim() || replace) {
        values[name] = found;
        changed = true;
      }
    }
    if (apply && changed) form.setValue("phones", serializePhones(values).phones, writeOptions);
    if (answer.email) {
      const entered = form.getValues("email") ?? "";
      if (normalizeEmail(entered) !== normalizeEmail(answer.email)) {
        if (entered.trim()) conflicts.push({ name: "email", entered, found: answer.email });
        if (apply && (!entered.trim() || replace)) form.setValue("email", answer.email, writeOptions);
      }
    }
    return conflicts;
  }
  function keepEntered() {
    if (result && replacement?.contactsDeferred && !isMinor()) mergeContacts(result, false, true);
    setReplacement(undefined);
    setMessage(
      [
        "Você manteve o que digitou. Confira com o documento da pessoa.",
        result && isMinor() && hasContacts(result) && minorContactMessage,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  function chooseFound() {
    if (!replacement || !result) return;
    for (const { name, found } of replacement.conflicts) {
      if (name === "address") {
        if (result.address) applyAddress(result.address, true);
      } else if (name === "sex") {
        if (result.sex) form.setValue("sex", result.sex, writeOptions);
      } else if (name !== "telephone" && name !== "whatsapp" && name !== "email") {
        if (name === "motherName") form.setValue("motherUndeclared", false, writeOptions);
        form.setValue(name, found, writeOptions);
      }
    }
    if (!isMinor()) mergeContacts(result, true, true);
    setReplacement(undefined);
    setMessage(successMessage(result, isMinor()));
  }
  async function lookup() {
    const current = request.current;
    const input = C.PatientCpfLookupRequestSchema.safeParse({ cpf: form.getValues("cpf") });
    if (!available || !input.success || current.busy) return;
    const id = ++current.id;
    current.busy = true;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    setMessage(undefined);
    setReplacement(undefined);
    try {
      const answer = await api.cpfLookup(input.data);
      if (id !== current.id) return;
      setResult(answer);
      if (answer.matched) {
        const conflicts: Conflict[] = [];
        for (const name of lookupFields) {
          if (name === "sex") {
            const found = answer.sex;
            if (!found) continue;
            const entered = form.getValues("sex");
            if (!entered) form.setValue("sex", found, writeOptions);
            else if (entered !== found)
              conflicts.push({ name, entered: C.PATIENT_SEX_LABELS[entered], found: C.PATIENT_SEX_LABELS[found] });
            continue;
          }
          const found = answer[name];
          if (!found?.trim()) continue;
          const entered = form.getValues(name) ?? "";
          const undeclared = name === "motherName" && form.getValues("motherUndeclared");
          const equal = name === "birthDate" ? entered === found : normalizeText(entered) === normalizeText(found);
          if (undeclared || (entered.trim() && !equal)) {
            conflicts.push({ name, entered: undeclared ? "não declarada" : entered, found });
          } else if (!entered.trim()) form.setValue(name, found, writeOptions);
        }
        const birthConflict = conflicts.find(({ name }) => name === "birthDate");
        const foundMinor = isMinor(birthConflict?.found ?? form.getValues("birthDate"));
        // Só aplica contatos antes da escolha se nenhuma das datas possíveis for de menor.
        const contactsDeferred = !!birthConflict && (isMinor() || foundMinor);
        if (!foundMinor) conflicts.push(...mergeContacts(answer, false, !contactsDeferred));
        if (answer.address) {
          const entered = form.getValues("address");
          const differs = addressFields.some((name) => {
            const value = entered?.[name] ?? "";
            const found = answer.address?.[name] ?? "";
            return (
              !!value.trim() &&
              (name === "postalCode"
                ? C.onlyDigits(value) !== C.onlyDigits(found)
                : normalizeText(value) !== normalizeText(found))
            );
          });
          if (differs)
            conflicts.push({ name: "address", entered: formatAddress(entered), found: formatAddress(answer.address) });
          else applyAddress(answer.address, false);
        }
        if (conflicts.length) setReplacement({ conflicts, contactsDeferred });
        else setMessage(successMessage(answer, isMinor()));
      }
    } catch (e) {
      if (id === current.id) setError(problemMessage(e));
    } finally {
      if (id === current.id) {
        current.busy = false;
        setBusy(false);
      }
    }
  }
  const failure = error && (
    <div role="alert" className="rounded-lg bg-warning-soft p-4 text-sm text-warning">
      <p>{error}</p>
      <p>Você pode continuar preenchendo o cadastro à mão.</p>
    </div>
  );
  const outcome = (
    <div role="status" className="space-y-2 text-sm">
      {busy && <p className="sr-only">Buscando dados do CPF…</p>}
      {message && <p>{message}</p>}
      {result && (
        <>
          {!result.matched ? (
            <p>CPF não encontrado na consulta. Confira o número ou preencha à mão.</p>
          ) : (
            result.situation && (
              <p className={result.situation !== "regular" ? "rounded-lg bg-warning-soft p-4 text-warning" : ""}>
                Situação do CPF na Receita: {C.CPF_SITUATION_LABELS[result.situation]}.
                {result.situation !== "regular" && " Confira os documentos da pessoa."}
              </p>
            )
          )}
          {result.source === "simulated" && (
            <p className="text-xs text-muted-foreground">Consulta simulada (ambiente de testes, dados fictícios).</p>
          )}
        </>
      )}
    </div>
  );
  const choice = replacement && (
    <PatientDialog
      title="Usar os dados da consulta?"
      description="O que você digitou é diferente do que a consulta encontrou. Escolha o que fica no cadastro."
      onClose={keepEntered}
    >
      <div className="min-w-0 space-y-2 text-sm [overflow-wrap:anywhere]">
        {replacement.conflicts.map(({ name, entered, found }) => (
          <div key={name}>
            <p>
              {fieldLabels[name][0]}: {name === "birthDate" ? formatDate(entered) : entered}
            </p>
            <p>
              {fieldLabels[name][1]}: {name === "birthDate" ? formatDate(found) : found}
            </p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          variant="outline"
          className="h-auto min-h-11 max-w-full whitespace-normal"
          onClick={keepEntered}
        >
          Manter o que digitei
        </Button>
        <Button type="button" className="h-auto min-h-11 max-w-full whitespace-normal" onClick={chooseFound}>
          Usar os dados da consulta
        </Button>
      </div>
    </PatientDialog>
  );
  const pendingField = minor && !foreignDocument && (
    <CheckField
      name="cpfPending"
      label="Ainda sem CPF"
      onChange={(checked) => {
        if (checked) form.setValue("cpf", null, { shouldDirty: true });
      }}
    />
  );
  const button = available && (
    <Button
      ref={lookupButton}
      type="button"
      variant={line ? "outline" : "default"}
      className="min-h-11 max-w-full whitespace-normal [&_svg]:motion-reduce:animate-none"
      disabled={!valid || form.formState.isSubmitting}
      aria-describedby={line && !valid ? missingId : undefined}
      loading={busy}
      onClick={lookup}
    >
      {busy ? "Buscando dados do CPF…" : "Buscar dados do CPF"}
    </Button>
  );
  if (line) {
    const digits = C.onlyDigits(cpf ?? "").length;
    return (
      <div className="space-y-3">
        {failure}
        <div className="flex min-w-0 flex-wrap items-start gap-3 sm:gap-4">
          {available && (
            <div className="w-[calc(50%-0.375rem)] min-w-0 sm:w-40">
              <TextField
                name="cpf"
                label="CPF"
                required={!currentCpf}
                format={(value) => {
                  if (value) form.setValue("cpfPending", false, { shouldDirty: true });
                  return C.formatCpf(C.onlyDigits(value).slice(0, 11));
                }}
              />
            </div>
          )}
          <div className={`${available ? "w-[calc(50%-0.375rem)]" : "w-full"} min-w-0 sm:w-40`}>
            <TextField name="birthDate" label="Data de nascimento" type="date" required={birthRequired} />
          </div>
          <div className="sm:pt-7">{button}</div>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-1">
          {children}
          {minor && !foreignDocument && (
            <Controller
              control={form.control}
              name="cpfPending"
              render={({ field }) => (
                <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9">
                  <input
                    ref={field.ref}
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    checked={!!field.value}
                    onBlur={field.onBlur}
                    onChange={(e) => {
                      field.onChange(e.target.checked);
                      if (e.target.checked) form.setValue("cpf", null, { shouldDirty: true });
                    }}
                  />
                  Ainda sem CPF
                </label>
              )}
            />
          )}
          {available && !valid && (
            <p id={missingId} className="min-w-0 text-sm text-muted-foreground">
              {currentCpf && !digits
                ? `CPF gravado: ${currentCpf}. Digite só para trocar.`
                : digits === 11
                  ? "Este CPF não é válido. Confira os números para buscar."
                  : digits
                    ? `Para buscar, faltam ${11 - digits} ${11 - digits === 1 ? "número" : "números"} do CPF.`
                    : "Para buscar, digite os 11 números do CPF."}
            </p>
          )}
        </div>
        {outcome}
        {choice}
      </div>
    );
  }
  return (
    <section aria-labelledby="cpf-lookup-title" className="surface space-y-5 p-4 sm:p-6">
      <Heading id="cpf-lookup-title" className="text-lg font-semibold">
        Comece pelo CPF
      </Heading>
      <p className="text-sm text-muted-foreground">
        Digite o CPF e clique em Buscar dados do CPF. O nome, a data de nascimento, o sexo, o nome da mãe, os telefones,
        o e-mail e o endereço vêm preenchidos, e você confere.
      </p>
      {failure}
      <div className="grid min-w-0 gap-4 sm:grid-cols-2">
        {available && (
          <TextField
            name="cpf"
            label="CPF"
            required
            format={(value) => C.formatCpf(C.onlyDigits(value).slice(0, 11))}
          />
        )}
        <TextField name="birthDate" label="Data de nascimento" type="date" required={birthRequired} />
      </div>
      {pendingField}
      {button}
      {outcome}
      {choice}
    </section>
  );
}
