"use client";
import { useId, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { Input } from "@/components/ui/input";
import { brazilianMoneySchema, moneyInput } from "@/features/purchases/money";

/** O texto fica com a pessoa enquanto ela digita; quando o valor muda por fora (outra leitura), a tela acompanha. */
function useTyped<T>(value: T, textOf: (value: T) => string, read: (text: string) => T | undefined) {
  const [text, setText] = useState(() => textOf(value));
  const [seen, setSeen] = useState(value);
  if (seen !== value) {
    setSeen(value);
    if (read(text) !== value) setText(textOf(value));
  }
  return [text, setText] as const;
}

export function Labelled({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (a11y: {
    id: string;
    "aria-invalid": boolean | undefined;
    "aria-describedby": string | undefined;
  }) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="min-w-0 space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-describedby": [hint && `${id}-ajuda`, error && `${id}-erro`].filter(Boolean).join(" ") || undefined,
      })}
      {hint && (
        <p id={`${id}-ajuda`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-erro`} role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

const readMoney = (text: string): string | null | undefined => {
  if (!text.trim()) return null;
  const parsed = brazilianMoneySchema().safeParse(text);
  return parsed.success ? parsed.data : undefined;
};
/** Valor em reais; vazio ou zero valem "não informado" quando `empty` é nulo. */
export function MoneyField({
  label,
  value,
  onChange,
  hint,
  zero = false,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  hint?: ReactNode;
  /** O campo vale zero quando está vazio (juros, multa, desconto). */
  zero?: boolean;
}) {
  const normal = (v: string | null | undefined) =>
    v === undefined ? undefined : v === null || C.moneyToCents(v) === 0n ? (zero ? "0.00" : null) : v;
  const [text, setText] = useTyped(
    value,
    (v) => (v === null || (zero && C.moneyToCents(v) === 0n) ? "" : moneyInput(v)),
    (t) => normal(readMoney(t)),
  );
  const [left, setLeft] = useState(false);
  const wrong = left && normal(readMoney(text)) === undefined;
  return (
    <Labelled label={label} hint={hint} error={wrong ? "Use o formato 1.234,50" : undefined}>
      {(a11y) => (
        <Input
          {...a11y}
          className="h-11"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          value={text}
          onBlur={() => setLeft(true)}
          onChange={(e) => {
            setLeft(false);
            setText(e.target.value);
            const next = normal(readMoney(e.target.value));
            if (next !== undefined && next !== value) onChange(next);
          }}
        />
      )}
    </Labelled>
  );
}

const readDate = (text: string): string | null | undefined =>
  !text ? null : C.IsoDateSchema.safeParse(text).success && text >= "2000" ? text : undefined;
export function DateField({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  hint?: ReactNode;
}) {
  const [text, setText] = useTyped(value, (v) => v ?? "", readDate);
  return (
    <Labelled label={label} hint={hint}>
      {(a11y) => (
        <Input
          {...a11y}
          className="h-11"
          type="date"
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            const next = readDate(e.target.value);
            if (next !== undefined && next !== value) onChange(next);
          }}
        />
      )}
    </Labelled>
  );
}

export function TextField({
  label,
  value,
  onChange,
  hint,
  error,
  max,
  numeric = false,
  placeholder,
}: {
  label: string;
  value: string | null;
  onChange: (value: string | null) => void;
  hint?: ReactNode;
  error?: string;
  max: number;
  numeric?: boolean;
  placeholder?: string;
}) {
  const [text, setText] = useTyped(
    value,
    (v) => v ?? "",
    (t) => t.trim() || null,
  );
  return (
    <Labelled label={label} hint={hint} error={error}>
      {(a11y) => (
        <Input
          {...a11y}
          className="h-11"
          autoComplete="off"
          inputMode={numeric ? "numeric" : undefined}
          maxLength={max}
          placeholder={placeholder}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            onChange(e.target.value.trim() || null);
          }}
        />
      )}
    </Labelled>
  );
}
