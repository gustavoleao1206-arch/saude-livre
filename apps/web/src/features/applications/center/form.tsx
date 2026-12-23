"use client";
import { useRef, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Field, Modal, selectClass } from "../shared";
import { problemFieldErrors, problemMessage } from "@/lib/api/problem";
import { LeaveQuestion, useLeaveGuard } from "./guard";
import { isUncertain, useAttempt } from "./shared";

/**
 * Uma gravação da Central: um envio por vez, a mesma chave enquanto o conteúdo não muda, e a dúvida dita com todas as
 * letras quando a resposta se perde.
 */
export function useSaving() {
  const keyFor = useAttempt();
  const latch = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [fields, setFields] = useState<Record<string, string>>({});
  return {
    busy,
    error,
    fields,
    /** A resposta se perdeu: pode ter sido gravado. */
    uncertain: error !== undefined && isUncertain(error),
    fail: (message: string, where: Record<string, string> = {}) => {
      setFields(where);
      setError(new Rejected(message));
    },
    clear: () => {
      setError(undefined);
      setFields({});
    },
    run: async <T,>(input: unknown, send: (key: string) => Promise<T>, done: (value: T) => void) => {
      if (latch.current) return;
      latch.current = true;
      setBusy(true);
      setError(undefined);
      setFields({});
      try {
        done(await send(keyFor(input)));
      } catch (e) {
        setFields(Object.fromEntries(problemFieldErrors(e).map((f) => [f.path.split(".")[0] ?? "", f.message])));
        setError(e);
      } finally {
        latch.current = false;
        setBusy(false);
      }
    },
  };
}
/** Um engano da própria tela: nada foi enviado. */
class Rejected extends Error {}
export type Saving = ReturnType<typeof useSaving>;

export function SavingError({ saving }: { saving: Saving }) {
  if (saving.error === undefined) return null;
  const local = saving.error instanceof Rejected;
  return (
    <div
      role="alert"
      tabIndex={-1}
      ref={(node) => node?.scrollIntoView?.({ block: "nearest" })}
      className="flex gap-3 rounded-lg border border-danger/50 bg-danger-soft p-3 text-sm text-danger"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div>
        <p className="font-medium">{local ? (saving.error as Error).message : problemMessage(saving.error)}</p>
        {!local && saving.uncertain && (
          <p className="mt-1 text-foreground">
            A resposta não chegou, e pode ter sido gravado. Envie de novo sem mudar nada: o sistema reconhece o mesmo
            pedido e não grava duas vezes.
          </p>
        )}
      </div>
    </div>
  );
}

const described = (id: string, error?: string) => ({
  id,
  "aria-invalid": error ? true : undefined,
  "aria-describedby": error ? `${id}-error` : undefined,
});
export function SelectField({
  id,
  label,
  value,
  options,
  empty,
  error,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  options: readonly (readonly [string, string])[];
  empty?: string;
  error?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <select
        {...described(id, error)}
        className={selectClass}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {empty !== undefined && <option value="">{empty}</option>}
        {options.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </Field>
  );
}
export function TextField({
  id,
  label,
  value,
  max,
  error,
  hint,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  max: number;
  error?: string;
  hint?: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <Textarea {...described(id, error)} maxLength={max} value={value} onChange={(e) => onChange(e.target.value)} />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Field>
  );
}
export function InputField({
  id,
  label,
  type = "text",
  value,
  error,
  hint,
  onChange,
  ...rest
}: {
  id: string;
  label: string;
  type?: "text" | "date" | "datetime-local";
  value: string;
  error?: string;
  hint?: string;
  min?: string;
  max?: string;
  maxLength?: number;
  onChange: (value: string) => void;
}) {
  return (
    <Field id={id} label={label} error={error}>
      <input
        {...rest}
        {...described(id, error)}
        type={type}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={selectClass}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </Field>
  );
}
/** Escolha entre poucas opções, com a explicação de cada uma à vista. */
export function RadioCards<T extends string>({
  name,
  legend,
  value,
  options,
  error,
  onChange,
}: {
  name: string;
  legend: string;
  value: T | "";
  options: readonly { id: T; label: string; hint?: ReactNode; disabled?: boolean }[];
  error?: string;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="min-w-0 space-y-2" aria-describedby={error ? `${name}-error` : undefined}>
      <legend className="text-sm font-medium">{legend}</legend>
      {options.map((o) => (
        <label
          key={o.id}
          className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border bg-card px-3 py-2.5 text-sm focus-within:ring-2 focus-within:ring-ring has-checked:border-primary has-checked:bg-secondary/60 has-disabled:cursor-not-allowed has-disabled:opacity-70"
        >
          <input
            type="radio"
            name={name}
            checked={value === o.id}
            disabled={o.disabled}
            onChange={() => onChange(o.id)}
            className="mt-0.5 size-4 shrink-0 accent-primary"
          />
          <span className="min-w-0">
            <span className="block font-medium">{o.label}</span>
            {o.hint && <span className="block text-xs text-muted-foreground">{o.hint}</span>}
          </span>
        </label>
      ))}
      {error && (
        <p id={`${name}-error`} role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/**
 * Um formulário numa janela: título, erro no alto, ações no pé. Não fecha enquanto grava, e pergunta antes de descartar o
 * que foi preenchido. `touched`: já havia algo preenchido, para quem sai do formulário e volta a ele.
 */
export function FormDialog({
  title,
  description,
  submit,
  tone,
  saving,
  wide,
  disabled,
  touched: before = false,
  onTouch,
  onSubmit,
  onClose,
  children,
}: {
  title: string;
  description: string;
  submit: string;
  tone?: "danger";
  saving: Saving;
  wide?: boolean;
  disabled?: boolean;
  touched?: boolean;
  onTouch?: () => void;
  onSubmit: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const [touched, setTouched] = useState(before);
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    if (saving.busy) return;
    if (touched) setLeaving(true);
    else onClose();
  };
  useLeaveGuard(touched, close);
  return (
    <Modal title={title} description={description} wide={wide} onClose={close}>
      <form
        method="post"
        autoComplete="off"
        className="min-w-0 space-y-4"
        onChange={() => {
          setTouched(true);
          onTouch?.();
        }}
        onSubmit={(e) => {
          e.preventDefault();
          // Um formulário aberto por cima de outro não envia o de baixo.
          e.stopPropagation();
          onSubmit();
        }}
      >
        <SavingError saving={saving} />
        <fieldset disabled={saving.busy} className="min-w-0 space-y-4">
          {children}
        </fieldset>
        <div className="flex flex-wrap gap-3">
          <Button type="button" variant="outline" disabled={saving.busy} onClick={close}>
            Cancelar
          </Button>
          <Button
            type="submit"
            variant={tone === "danger" ? "destructive" : "default"}
            loading={saving.busy}
            disabled={disabled}
          >
            {submit}
          </Button>
        </div>
      </form>
      {leaving && (
        <LeaveQuestion
          title={saving.uncertain ? "Fechar sem saber se gravou?" : "Fechar sem gravar?"}
          description={
            saving.uncertain
              ? "A resposta do envio não chegou, e pode ter sido gravado. Confira na lista antes de registrar de novo."
              : "O que foi preenchido não fica guardado."
          }
          stay="Continuar preenchendo"
          leave={saving.uncertain ? "Fechar e conferir" : "Fechar sem gravar"}
          onStay={() => setLeaving(false)}
          onLeave={onClose}
        />
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- hora local da unidade

/** O valor de um campo de data e hora, no fuso da unidade. */
export const toLocalInput = (iso: string | Date, zone: string) => {
  const { date, time } = C.localDateTimeOf(new Date(iso), zone);
  return `${date}T${time}`;
};
/** O instante do que foi digitado. Nulo quando incompleto. */
export function fromLocalInput(value: string, zone: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  return m ? C.instantOf(m[1]!, m[2]!, zone).toISOString() : null;
}
