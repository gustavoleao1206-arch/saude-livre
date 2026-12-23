"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Field, selectClass } from "./shared";

/**
 * O que a RNDS pede e só quem aplicou sabe. `value` fica pronto quando tudo o que se aplica foi respondido; o contato com
 * hanseníase só existe na BCG, e a condição maternal já vem respondida quando não se aplica à pessoa (ADR-0066).
 */
export function useRiaContext(asksLeprosy = false, maternalNotApplicable = false) {
  const [group, setGroup] = useState("");
  const [maternal, setMaternal] = useState(maternalNotApplicable ? "1" : "");
  const [leprosy, setLeprosy] = useState("");
  const parsed = C.RiaClinicalContextSchema.safeParse({
    group,
    maternal,
    ...(asksLeprosy && leprosy ? { leprosyContact: leprosy === "sim" } : {}),
  });
  return {
    reset: () => {
      setGroup("");
      setMaternal(maternalNotApplicable ? "1" : "");
      setLeprosy("");
    },
    parsed,
    value: parsed.success && (!asksLeprosy || leprosy) ? parsed.data : undefined,
    fields: { group, maternal, setGroup, setMaternal, ...(asksLeprosy ? { leprosy, setLeprosy } : {}) },
  };
}

export function RiaContextFields({
  group,
  maternal,
  setGroup,
  setMaternal,
  leprosy,
  setLeprosy,
}: {
  group: string;
  maternal: string;
  setGroup: (group: string) => void;
  setMaternal: (maternal: string) => void;
  /** Só na BCG: "sim", "nao" ou vazio. */
  leprosy?: string;
  setLeprosy?: (value: string) => void;
}) {
  const valid = C.RiaClinicalContextSchema.safeParse({ group, maternal }).success && (!setLeprosy || !!leprosy);
  return (
    <fieldset className="space-y-3 rounded-lg border p-3">
      <legend className="px-1 text-sm font-medium">Registro de rotina na RNDS</legend>
      <Field id="maternal" label="Condição maternal na aplicação">
        <select id="maternal" className={selectClass} value={maternal} onChange={(e) => setMaternal(e.target.value)}>
          <option value="">A conferir</option>
          <option value="1">Não se aplica</option>
          <option value="2">Gestante</option>
          <option value="3">Puérpera</option>
        </select>
      </Field>
      <Field id="ria-group" label="Grupo de atendimento do PNI">
        <input
          id="ria-group"
          inputMode="numeric"
          maxLength={6}
          list="ria-groups"
          value={group}
          onChange={(e) => setGroup(e.target.value)}
          className={selectClass}
          placeholder="Código de seis dígitos"
          aria-describedby="ria-help"
        />
        <datalist id="ria-groups">
          <option value="000210">Faixa etária</option>
          <option value="001801">Gestante</option>
          <option value="001901">Puérpera</option>
        </datalist>
        <a
          href="https://fhir.saude.gov.br/ria/pt-BR/ValueSet-BRGrupoAtendimento-1.0.html"
          className="inline-flex min-h-8 items-center text-sm text-link underline"
          target="_blank"
          rel="noopener noreferrer"
        >
          Consultar grupos oficiais da RNDS
        </a>
      </Field>
      {setLeprosy && (
        <Field id="ria-leprosy" label="A pessoa tem contato com hanseníase?">
          <select id="ria-leprosy" className={selectClass} value={leprosy} onChange={(e) => setLeprosy(e.target.value)}>
            <option value="">A conferir</option>
            <option value="nao">Não</option>
            <option value="sim">Sim</option>
          </select>
        </Field>
      )}
      <p id="ria-help" role="status" className="text-sm text-muted-foreground">
        {valid
          ? "Tudo informado. Confira antes de salvar."
          : group && !C.RNDS_GROUP_CODES.includes(group)
            ? "Código ausente ou inativo. Confira a tabela do PNI."
            : `Sem ${setLeprosy ? "as três respostas" : "os dois campos válidos"}, a aplicação será preservada e o contexto da RNDS ficará pendente.`}
      </p>
    </fieldset>
  );
}
