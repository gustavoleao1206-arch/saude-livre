"use client";
import { useId, type ReactNode } from "react";
import { useController, useFormContext, type FieldPath } from "react-hook-form";
import { LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FormField } from "@/components/ds/form-field";
import { problemMessage } from "@/lib/api/problem";
import { focusClass } from "../center/common";
import { selectClass } from "../shared";
import { maskMoney, type ReceiptValues } from "./form";
import { deniedMessage, type Remote } from "./registry";

export type Name = FieldPath<ReceiptValues>;
/** Marca o controle do campo: os avisos e a revisão levam o foco até ele (`focusField`). */
export const fieldId = (name: string) => ({ "data-field": name });

/** Texto, número, data ou área de texto. A ajuda só aparece quando muda a decisão de quem preenche. */
export function TextField({
  name,
  label,
  type = "text",
  help,
  format,
  onEdit,
  required,
  inputMode,
  maxLength,
}: {
  name: Name;
  label: string;
  type?: "text" | "number" | "date" | "textarea";
  help?: string;
  format?: (text: string) => string;
  /** Depois da digitação, com o valor novo já no formulário. */
  onEdit?: () => void;
  required?: boolean;
  inputMode?: "numeric";
  maxLength?: number;
}) {
  const { control } = useFormContext<ReceiptValues>();
  return (
    <FormField control={control} name={name} label={label} help={help}>
      {(field, a11y) => {
        const shared = {
          ...a11y,
          ...fieldId(name),
          name: field.name,
          ref: field.ref,
          onBlur: field.onBlur,
          value: field.value === null || field.value === undefined ? "" : String(field.value),
          "aria-required": required,
        };
        return type === "textarea" ? (
          <Textarea
            {...shared}
            rows={2}
            maxLength={maxLength}
            onChange={(e) => {
              field.onChange(e.target.value);
              onEdit?.();
            }}
          />
        ) : (
          <Input
            {...shared}
            type={type}
            inputMode={inputMode}
            step={type === "number" ? "any" : undefined}
            onChange={(e) => {
              const { value } = e.target;
              field.onChange(
                type === "number" ? (value === "" ? null : Number(value)) : format ? format(value) : value,
              );
              onEdit?.();
            }}
          />
        );
      }}
    </FormField>
  );
}

/** A validade como está na caixa: "31/12/2027" ou só "12/2027". No formulário, a data completa fica no formato do sistema. */
export function ExpiryField({ name, required }: { name: Name; required?: boolean }) {
  const { control } = useFormContext<ReceiptValues>();
  const id = useId();
  return (
    <FormField control={control} name={name} label="Validade">
      {(field, a11y) => (
        // `relative` prende a ajuda invisível ao campo: solta, ela alargava a página em telas estreitas.
        <span className="relative block">
          <Input
            {...a11y}
            {...fieldId(name)}
            aria-describedby={`${id} ${a11y["aria-describedby"] ?? ""}`.trim()}
            aria-required={required}
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            value={brazilianDate(String(field.value ?? ""))}
            placeholder="dd/mm/aaaa"
            autoComplete="off"
            onChange={(e) => field.onChange(systemDate(e.target.value))}
          />
          <span id={id} className="sr-only">
            Dia, mês e ano, ou só mês e ano, como 12/2027.
          </span>
        </span>
      )}
    </FormField>
  );
}
const brazilianDate = (text: string) => text.replace(/^(\d{4})-(\d{2})-(\d{2})$/, "$3/$2/$1");
const systemDate = (text: string) => text.trim().replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$2-$1");

/** Um dado que veio do documento fiscal: lê-se, não se edita. Recebe o foco da pendência como qualquer campo. */
export function Fact({ name, label, children }: { name: Name; label: string; children: ReactNode }) {
  const { control } = useFormContext<ReceiptValues>();
  const { error } = useController({ control, name }).fieldState;
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        {...fieldId(name)}
        tabIndex={-1}
        className={`rounded font-medium tabular-nums [overflow-wrap:anywhere] ${focusClass}`}
      >
        {children}
        {error?.message && (
          <span role="alert" className="block text-sm font-normal text-danger">
            {error.message}
          </span>
        )}
      </dd>
    </div>
  );
}

/** Valor em reais com máscara: a pessoa digita só os números e a vírgula se coloca sozinha. */
export function MoneyField({ name, label }: { name: Name; label: string }) {
  const { control } = useFormContext<ReceiptValues>();
  return (
    <FormField control={control} name={name} label={label}>
      {(field, a11y) => (
        <span className="relative block">
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground"
          >
            R$
          </span>
          <Input
            {...a11y}
            {...fieldId(name)}
            name={field.name}
            ref={field.ref}
            onBlur={field.onBlur}
            value={typeof field.value === "string" ? field.value : ""}
            inputMode="numeric"
            autoComplete="off"
            className="pl-10 text-right tabular-nums"
            onFocus={(e) => e.target.select()}
            onChange={(e) => field.onChange(maskMoney(e.target.value))}
          />
        </span>
      )}
    </FormField>
  );
}

/**
 * Uma escolha num cadastro. Lista vazia nunca aparece como um "Selecione" sem explicação: a tela diz se ainda está
 * carregando, se a consulta falhou, se falta acesso ou se não há cadastro, e oferece o que resolve cada caso.
 */
export function RemoteSelect<T>({
  name,
  label,
  remote,
  what,
  children,
  empty,
  action,
  placeholder = "Selecione",
  onPick,
  required,
}: {
  name: Name;
  label: string;
  remote: Remote<T[]>;
  /** O que se consulta, para as mensagens: "as apresentações". */
  what: string;
  children: (rows: T[]) => ReactNode;
  /** O que dizer quando não há nenhum cadastro. */
  empty: string;
  /** Cadastrar sem sair daqui, para quem pode. */
  action?: ReactNode;
  placeholder?: string;
  onPick?: (value: string) => void;
  required?: boolean;
}) {
  const { control } = useFormContext<ReceiptValues>();
  const id = useId();
  const {
    field: { ref, ...field },
    fieldState,
  } = useController({ control, name });
  const rows = remote.status === "ready" ? remote.data : [];
  const none = remote.status === "ready" && rows.length === 0;
  const shown = fieldState.error?.message;
  const note =
    remote.status === "loading"
      ? `Carregando ${what}…`
      : remote.status === "error"
        ? remote.denied
          ? deniedMessage(what)
          : `Não foi possível carregar ${what}. ${problemMessage(remote.error)}`
        : none
          ? empty
          : null;
  return (
    <div
      className="min-w-0 space-y-2"
      data-remote={none ? "empty" : remote.status === "error" && remote.denied ? "denied" : remote.status}
    >
      <label htmlFor={id} className="flex text-sm leading-snug font-medium">
        {label}
      </label>
      <select
        id={id}
        {...fieldId(name)}
        name={field.name}
        ref={ref}
        onBlur={field.onBlur}
        value={rows.length ? String(field.value ?? "") : ""}
        aria-required={required}
        aria-invalid={!!shown}
        aria-describedby={note || shown ? `${id}-note` : undefined}
        aria-disabled={!rows.length}
        className={cn(selectClass, "h-10", !rows.length && "text-muted-foreground")}
        onChange={(e) => {
          field.onChange(e.target.value);
          onPick?.(e.target.value);
        }}
      >
        <option value="">
          {remote.status === "loading"
            ? "Carregando…"
            : remote.status === "error"
              ? "Lista indisponível"
              : none
                ? "Nenhum cadastro"
                : placeholder}
        </option>
        {rows.length > 0 && children(rows)}
      </select>
      {(note || shown) && (
        <p
          id={`${id}-note`}
          role={remote.status === "error" || shown ? "alert" : "status"}
          className={`flex items-start gap-2 text-sm ${remote.status === "error" || shown ? "text-danger" : none ? "text-warning" : "text-muted-foreground"}`}
        >
          {remote.status === "loading" ? (
            <LoaderCircle
              className="mt-0.5 size-4 shrink-0 animate-spin motion-reduce:animate-none"
              aria-hidden="true"
            />
          ) : (
            <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          )}
          {note ?? shown}
        </p>
      )}
      {remote.status === "error" && !remote.denied && (
        <Button type="button" variant="outline" size="sm" onClick={remote.reload}>
          <RotateCw />
          Tentar de novo
        </Button>
      )}
      {remote.status === "ready" && action}
    </div>
  );
}

/** Poucas opções lado a lado: escolher com um toque, ou com as setas do teclado. */
export function Choices<V extends string>({
  name,
  label,
  options,
  onPick,
}: {
  name: Name;
  label: string;
  options: { value: V; label: string; hint?: string }[];
  onPick?: () => void;
}) {
  const { control } = useFormContext<ReceiptValues>();
  const {
    field: { ref, ...field },
    fieldState,
  } = useController({ control, name });
  const id = useId();
  return (
    <fieldset className="min-w-0 space-y-2" aria-describedby={fieldState.error ? `${id}-error` : undefined}>
      <legend className="text-sm font-medium">{label}</legend>
      <div className="grid grid-cols-3 gap-2">
        {options.map((option, i) => {
          const on = field.value === option.value;
          return (
            <label
              key={option.value}
              className={`relative flex min-h-11 cursor-pointer flex-col items-center justify-center rounded-lg border px-2 py-1.5 text-center text-sm focus-within:ring-2 focus-within:ring-ring ${on ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted"}`}
            >
              <input
                type="radio"
                // Invisível, mas do tamanho do botão: o toque e o leitor de tela acham a opção no lugar certo.
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                name={`${id}-${name}`}
                value={option.value}
                checked={on}
                ref={i === 0 ? ref : undefined}
                {...((on || (!field.value && i === 0)) && fieldId(name))}
                onBlur={field.onBlur}
                onChange={() => {
                  field.onChange(option.value);
                  onPick?.();
                }}
              />
              <span className="font-medium">{option.label}</span>
              {option.hint && (
                <span className={`text-xs ${on ? "text-primary-foreground/80" : "text-muted-foreground"}`}>
                  {option.hint}
                </span>
              )}
            </label>
          );
        })}
      </div>
      {fieldState.error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </fieldset>
  );
}

export function CheckField({ name, label, onPick }: { name: Name; label: ReactNode; onPick?: (on: boolean) => void }) {
  const { control } = useFormContext<ReceiptValues>();
  const {
    field: { ref, ...field },
    fieldState,
  } = useController({ control, name });
  const id = useId();
  return (
    <div>
      <label className="flex min-h-8 cursor-pointer items-start gap-3 text-sm">
        <input
          type="checkbox"
          {...fieldId(name)}
          className="mt-0.5 size-4 shrink-0 accent-primary"
          name={field.name}
          ref={ref}
          onBlur={field.onBlur}
          checked={!!field.value}
          aria-invalid={!!fieldState.error}
          aria-describedby={fieldState.error ? `${id}-error` : undefined}
          onChange={(e) => {
            field.onChange(e.target.checked);
            onPick?.(e.target.checked);
          }}
        />
        <span>{label}</span>
      </label>
      {fieldState.error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </div>
  );
}

/**
 * Leva o foco ao campo de uma pendência. O item pode estar abrindo agora, então espera alguns quadros por ele; abre a
 * parte recolhida onde ele estiver.
 */
export function focusField(name: string, tries = 40) {
  const find = () =>
    document.querySelector<HTMLElement>(`[data-field="${CSS.escape(name)}"]`) ??
    document.querySelector<HTMLElement>(`[data-field^="${CSS.escape(name)}."]`);
  const attempt = (left: number) => {
    const el = find();
    if (!el) {
      if (left > 0) window.requestAnimationFrame(() => attempt(left - 1));
      return;
    }
    for (let box = el.closest("details"); box; box = box.parentElement?.closest("details") ?? null) box.open = true;
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
  };
  attempt(tries);
}
