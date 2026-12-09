"use client";

import { useEffect, useRef, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { CheckField, TextField } from "./fields";
import { PatientDialog, usePatients } from "./shared";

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
  const [cpf, birthDate, cpfPending, foreignDocument] = useWatch({
    control: form.control,
    name: ["cpf", "birthDate", "cpfPending", "foreignDocument"],
  });
  const [result, setResult] = useState<C.PatientCpfLookupResult>();
  const [replacement, setReplacement] = useState<C.PatientCpfLookupResult>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const request = useRef({ id: 0, busy: false });
  const { watch } = form;

  useEffect(() => {
    const current = request.current;
    // Invalida também consultas em andamento, inclusive se a pessoa mudar e depois restaurar o CPF.
    const subscription = watch((_, { name }) => {
      if (!name || ["cpf", "birthDate", "cpfPending", "foreignDocument"].includes(name)) {
        current.id++;
        current.busy = false;
        setBusy(false);
        setResult(undefined);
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

  const available = !cpfPending && !foreignDocument;
  const valid = C.PatientCpfLookupRequestSchema.safeParse({ cpf, birthDate }).success;
  function fillNames(answer: C.PatientCpfLookupResult) {
    for (const name of ["fullName", "socialName"] as const) {
      if (answer[name]) form.setValue(name, answer[name], { shouldDirty: true, shouldValidate: true });
    }
  }
  async function lookup() {
    const current = request.current;
    const input = C.PatientCpfLookupRequestSchema.safeParse(form.getValues());
    if (!available || !input.success || current.busy) return;
    const id = ++current.id;
    current.busy = true;
    setBusy(true);
    setError(undefined);
    setResult(undefined);
    setReplacement(undefined);
    try {
      const answer = await api.cpfLookup(input.data);
      if (id !== current.id) return;
      setResult(answer);
      if (answer.matched) {
        const conflict = (["fullName", "socialName"] as const).some((name) => {
          const current = form.getValues(name)?.trim();
          return current && answer[name] && current !== answer[name].trim();
        });
        if (conflict) setReplacement(answer);
        else fillNames(answer);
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
        {result && (
          <>
            {!result.matched ? (
              <p>O CPF e a data de nascimento não conferem. Confira os dois ou preencha à mão.</p>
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
          title="Substituir o nome digitado pelo nome da consulta?"
          description="Confira os nomes retornados antes de substituir o que você preencheu."
          onClose={() => setReplacement(undefined)}
        >
          <div className="space-y-2 break-words text-sm">
            {replacement.fullName && <p>Nome civil da consulta: {replacement.fullName}</p>}
            {replacement.socialName && <p>Nome social da consulta: {replacement.socialName}</p>}
          </div>
          <div className="flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={() => setReplacement(undefined)}>
              Manter o meu
            </Button>
            <Button
              type="button"
              onClick={() => {
                fillNames(replacement);
                setReplacement(undefined);
              }}
            >
              Substituir
            </Button>
          </div>
        </PatientDialog>
      )}
    </section>
  );
}
