"use client";

import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { FieldValues, Path, PathValue, UseFormReturn } from "react-hook-form";
import * as C from "@sl/contracts";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import { createAddressesData } from "./data";

const help = "Digite o CEP para preencher o endereço.";
const incomplete = "Digite os 8 números do CEP para buscar o endereço.";
const addressFields = ["street", "district", "city", "uf"] as const;
type AddressField = (typeof addressFields)[number];
const fieldLabels: Record<AddressField, string> = {
  street: "Logradouro",
  district: "Bairro",
  city: "Cidade",
  uf: "UF",
};
const same = (a: unknown, b: string) =>
  String(a ?? "")
    .trim()
    .localeCompare(b, "pt-BR", { sensitivity: "base" }) === 0;
type Result = { address: C.CepAddress } | { error: unknown };
type Status = { message: string; warning?: boolean };

/** Só os eventos da pessoa iniciam consultas; defaults e setValue não iniciam. */
export function useCepLookup<T extends FieldValues, O extends FieldValues>(
  form: UseFormReturn<T, unknown, O>,
  prefix: "" | "address." = "",
) {
  const session = useSession();
  const api = useMemo(() => createAddressesData(session), [session]);
  const generation = useRef(0);
  const results = useRef(new Map<string, Result>());
  const filled = useRef<Partial<Record<AddressField, string>>>({});
  const pending = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  // A pessoa clicou em "Buscar endereço": a resposta diz o que ficou como ela digitou, e o foco segue do botão.
  const requested = useRef(false);
  const retryAllowed = useRef(false);
  const [state, setState] = useState<{ api: typeof api; status: Status }>();
  const status = state?.api === api ? state.status : { message: help };
  function setStatus(next: Status) {
    setState({ api, status: next });
  }
  const path = (field: string) => (prefix + field) as Path<T>;
  const postalCode = path("postalCode");

  useEffect(() => {
    results.current.clear();
    return () => {
      generation.current += 1;
      pending.current = null;
      retryAllowed.current = false;
      requested.current = false;
    };
  }, [api]);

  function apply(result: Result) {
    const clicked = requested.current;
    requested.current = false;
    if ("error" in result) {
      retryAllowed.current =
        result.error instanceof ProblemError && result.error.code === "address.cep_lookup_unavailable";
      setStatus({ message: problemMessage(result.error), warning: true });
      return;
    }
    retryAllowed.current = false;
    const address = result.address;
    const kept: string[] = [];
    for (const key of addressFields) {
      const name = path(key);
      const current = form.getValues(name);
      const wasFilled = filled.current[key] !== undefined && current === filled.current[key];
      const value = address[key];
      if (
        (value !== null && (!String(current ?? "").trim() || !form.getFieldState(name).isDirty || wasFilled)) ||
        (value === null && wasFilled)
      ) {
        const next = value ?? "";
        form.setValue(name, next as PathValue<T, Path<T>>, { shouldDirty: true, shouldValidate: true });
        filled.current[key] = next;
      } else {
        delete filled.current[key];
        if (value !== null && !same(current, value)) kept.push(fieldLabels[key]);
      }
    }
    const general = address.street === null && address.district === null;
    const city = [address.city, address.uf].filter(Boolean).join("/");
    setStatus({
      message:
        clicked && kept.length > 0
          ? `Endereço do CEP: ${[address.street, address.district, city].filter(Boolean).join(", ")}. Mantivemos o que já estava em ${kept.join(", ")}. Para trocar, apague o campo e busque de novo.`
          : general
            ? `CEP geral de ${city}. Informe o logradouro e o bairro.`
            : "Endereço do CEP preenchido. Confira e informe o número.",
    });
    // O Safari não foca o botão no clique: sem outro campo em uso, o foco também segue.
    const focused = document.activeElement;
    if (
      focused === inputRef.current ||
      (clicked && (!focused || focused === document.body || focused === buttonRef.current))
    )
      form.setFocus(path(general ? "street" : "number"));
  }

  async function lookup(cep: string, retry = false) {
    if (cep.length !== 8 || pending.current === cep) return;
    const cached = results.current.get(cep);
    if (cached && !retry) {
      apply(cached);
      return;
    }
    const request = ++generation.current;
    pending.current = cep;
    retryAllowed.current = false;
    setStatus({ message: "Buscando o endereço…" });
    let result: Result;
    try {
      result = { address: await api.lookupCep(cep) };
    } catch (error) {
      result = { error };
    }
    if (request !== generation.current) return;
    // Ajuste do Claude (revisão da T-0067): a busca termina mesmo se o CEP mudou por outro caminho (setValue, reset),
    // senão o mesmo CEP nunca mais seria consultado neste formulário.
    pending.current = null;
    if (C.onlyDigits(String(form.getValues(postalCode) ?? "")) !== cep) {
      requested.current = false;
      return;
    }
    // Só o endereço e o "não existe" ficam guardados; "fora do ar" e "limite" passam, e o mesmo CEP tenta de novo.
    if ("address" in result || (result.error instanceof ProblemError && result.error.code === "address.cep_not_found"))
      results.current.set(cep, result);
    apply(result);
  }

  return {
    status,
    inputRef,
    buttonRef,
    postalCode,
    /** O botão: serve também ao CEP que já veio preenchido e repete a busca que falhou. */
    search() {
      const cep = C.onlyDigits(String(form.getValues(postalCode) ?? ""));
      if (cep.length !== 8) {
        setStatus({ message: incomplete, warning: true });
        form.setFocus(postalCode);
        return;
      }
      requested.current = true;
      void lookup(cep);
    },
    change(value: string, previous: string) {
      const cep = C.onlyDigits(value);
      if (cep === C.onlyDigits(previous)) return;
      generation.current += 1;
      pending.current = null;
      retryAllowed.current = false;
      requested.current = false;
      setStatus({ message: help });
      void lookup(cep);
    },
    blur() {
      if (retryAllowed.current) void lookup(C.onlyDigits(String(form.getValues(postalCode) ?? "")), true);
    },
    // Copiar o CNPJ também invalida uma busca pendente para o MESMO CEP.
    cancel() {
      generation.current += 1;
      pending.current = null;
      filled.current = {};
      retryAllowed.current = false;
      requested.current = false;
      setStatus({ message: help });
    },
  };
}

export function CepLookupField<T extends FieldValues, O extends FieldValues>({
  form,
  lookup,
  label = "CEP",
}: {
  form: UseFormReturn<T, unknown, O>;
  lookup: ReturnType<typeof useCepLookup<T, O>>;
  label?: string;
}) {
  const statusId = useId();
  return (
    <div className="min-w-0 space-y-2">
      <FormField control={form.control} name={lookup.postalCode} label={label}>
        {(field, a11y) => (
          <div className="flex min-w-0 gap-2">
            <Input
              {...field}
              {...a11y}
              ref={(element) => {
                field.ref(element);
                lookup.inputRef.current = element;
              }}
              value={String(field.value ?? "")}
              inputMode="numeric"
              className="min-w-0 flex-1"
              aria-describedby={[a11y["aria-describedby"], statusId].filter(Boolean).join(" ")}
              onChange={(event) => {
                const value = C.formatCep(C.onlyDigits(event.target.value).slice(0, 8));
                const previous = String(field.value ?? "");
                field.onChange(value);
                lookup.change(value, previous);
              }}
              onBlur={() => {
                field.onBlur();
                lookup.blur();
              }}
            />
            <Button
              ref={lookup.buttonRef}
              type="button"
              variant="outline"
              className="shrink-0"
              onClick={() => lookup.search()}
            >
              <Search aria-hidden="true" />
              Buscar endereço
            </Button>
          </div>
        )}
      </FormField>
      <p
        id={statusId}
        role="status"
        aria-live="polite"
        className={
          lookup.status.warning
            ? "break-words rounded-lg bg-warning-soft p-3 text-sm text-warning"
            : "break-words text-sm text-muted-foreground"
        }
      >
        {lookup.status.message}
      </p>
    </div>
  );
}
