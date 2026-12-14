"use client";

import { useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { problemMessage } from "@/lib/api/problem";
import { CheckField, TextField } from "./fields";
import { PatientDialog, usePatients } from "./shared";

const lookupFields = ["fullName", "birthDate", "socialName"] as const;
type Conflict = { name: (typeof lookupFields)[number]; entered: string; found: string };
const fieldLabels = {
  fullName: ["Nome civil digitado", "Nome civil da consulta"],
  birthDate: ["Data de nascimento digitada", "Data de nascimento da consulta"],
  socialName: ["Nome social digitado", "Nome social da consulta"],
};
function successMessage(answer: C.PatientCpfLookupResult) {
  return answer.birthDate === null
    ? "Nome preenchido pela consulta. A data de nascimento não veio: preencha à mão."
    : "Nome e data de nascimento preenchidos pela consulta. Confira com o documento da pessoa.";
}

export function CpfLookupSection({
  minor,
  birthRequired,
  headingLevel = 2,
}: {
  minor: boolean;
  birthRequired: boolean;
  /** (T-0080) 3 dentro do cadastro embutido no agendamento, que fica sob o `h2` "1. Pessoa". */
  headingLevel?: 2 | 3;
}) {
  const Heading = headingLevel === 3 ? "h3" : "h2";
  const form = useFormContext<C.PatientCreateRequest>();
  const api = usePatients();
  const [cpf, cpfPending, foreignDocument] = useWatch({
    control: form.control,
    name: ["cpf", "cpfPending", "foreignDocument"],
  });
  const [result, setResult] = useState<C.PatientCpfLookupResult>();
  const [replacement, setReplacement] = useState<Conflict[]>();
  const [message, setMessage] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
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
  function keepEntered() {
    setReplacement(undefined);
    setMessage("Você manteve o que digitou. Confira com o documento da pessoa.");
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
          const found = answer[name]?.trim();
          if (found === undefined) continue;
          const entered = form.getValues(name)?.trim() ?? "";
          if (entered && entered !== found) conflicts.push({ name, entered, found });
          else form.setValue(name, found, { shouldDirty: true, shouldValidate: true });
        }
        if (conflicts.length) setReplacement(conflicts);
        else setMessage(successMessage(answer));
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
  return (
    <section aria-labelledby="cpf-lookup-title" className="surface space-y-5 p-4 sm:p-6">
      <Heading id="cpf-lookup-title" className="text-lg font-semibold">
        Comece pelo CPF
      </Heading>
      <p className="text-sm text-muted-foreground">
        Digite o CPF e clique em Buscar dados do CPF. O nome e a data de nascimento vêm preenchidos, e você confere.
      </p>
      {error && (
        <div role="alert" className="rounded-lg bg-warning-soft p-4 text-sm text-warning">
          <p>{error}</p>
          <p>Você pode continuar preenchendo o cadastro à mão.</p>
        </div>
      )}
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
      {minor && !foreignDocument && (
        <CheckField
          name="cpfPending"
          label="Ainda sem CPF"
          onChange={(checked) => {
            if (checked) form.setValue("cpf", null, { shouldDirty: true });
          }}
        />
      )}
      {available && (
        <Button
          ref={lookupButton}
          type="button"
          className="min-h-11 max-w-full whitespace-normal [&_svg]:motion-reduce:animate-none"
          disabled={!valid || form.formState.isSubmitting}
          loading={busy}
          onClick={lookup}
        >
          {busy ? "Buscando dados do CPF…" : "Buscar dados do CPF"}
        </Button>
      )}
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
      {replacement && (
        <PatientDialog
          title="Usar os dados da consulta?"
          description="O que você digitou é diferente do que a consulta encontrou. Escolha o que fica no cadastro."
          onClose={keepEntered}
        >
          <div className="space-y-2 break-words text-sm">
            {replacement.map(({ name, entered, found }) => (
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
            <Button
              type="button"
              className="h-auto min-h-11 max-w-full whitespace-normal"
              onClick={() => {
                for (const { name, found } of replacement) {
                  form.setValue(name, found, { shouldDirty: true, shouldValidate: true });
                }
                setReplacement(undefined);
                if (result) setMessage(successMessage(result));
              }}
            >
              Usar os dados da consulta
            </Button>
          </div>
        </PatientDialog>
      )}
    </section>
  );
}
