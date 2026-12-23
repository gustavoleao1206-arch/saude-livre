"use client";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Check, FileSearch, Undo2 } from "lucide-react";
import * as C from "@sl/contracts";
import { selectClass } from "@/features/sales/shared";
import { cn } from "cn";

/** O que os campos da conferência precisam da tela. */
export interface ReviewTools {
  /** Nomes das unidades e das pessoas pelo id. */
  names: Readonly<Record<string, string>>;
  units: readonly { id: string; name: string }[];
  people: readonly { userId: string; name: string }[];
  change: (key: C.ImportFieldKey, value: string | null, now?: boolean) => void;
  reset: (key: C.ImportFieldKey) => void;
  /** Mostra o trecho no PDF. `open` troca para o PDF no celular; sem ele, só marca. */
  show: (source: C.ImportSource, open: boolean) => void;
}
export const fieldId = (key: string) => `campo-${key}`;

const originTones: Record<C.ImportOrigin, string> = {
  document: "text-info",
  registered: "text-success",
  system: "text-muted-foreground",
  edited: "text-foreground",
  missing: "text-muted-foreground",
};
/** Pede uma decisão. */
export const ReviewTag = () => (
  <span className="shrink-0 rounded bg-warning-soft px-1.5 py-0.5 text-xs font-semibold text-warning">
    {C.IMPORT_REVIEW_LABEL}
  </span>
);
/** De onde veio o valor. */
export const OriginText = ({ origin }: { origin: C.ImportOrigin }) => (
  <span className={cn("inline-flex min-h-6 items-center font-medium", originTones[origin])}>
    {C.IMPORT_ORIGIN_LABELS[origin]}
  </span>
);

/** O valor como a pessoa o digita: "2,00", "(82) 99999-0000". */
function display(key: C.ImportFieldKey, value: string | null): string {
  if (value === null) return "";
  switch (C.importFieldInfo(key).type) {
    case "percent":
      return value.replace(".", ",");
    case "cnpj":
      return C.formatCnpj(value);
    case "cep":
      return C.formatCep(value);
    case "phone":
      return value.startsWith("+") ? C.formatPhone(value) : value;
    default:
      return value;
  }
}
const typed = (key: C.ImportFieldKey, text: string): string | null => {
  const value = C.importFieldInfo(key).type === "percent" ? text.replace(",", ".") : text;
  return value.trim() === "" ? null : value;
};

/** Um campo da conferência: o valor, a origem, o motivo da dúvida e o trecho do PDF. */
export function ReviewField({
  field: f,
  local,
  refused,
  conflict,
  tools,
}: {
  field: C.ImportField;
  /** A correção que ainda não voltou do servidor. */
  local?: string | null;
  refused?: string;
  conflict?: C.ContractImport["conflicts"][number];
  tools: ReviewTools;
}) {
  const info = C.importFieldInfo(f.key);
  const id = fieldId(f.key);
  const help = useId();
  const editing = local !== undefined;
  const value = editing ? local : f.value;
  const review = f.review && !editing;
  const text = (v: string | null) => C.importFieldText(f.key, v, tools.names);
  const issue = refused ?? (editing ? null : f.issue);
  const both = f.registered !== null && f.extracted !== null && f.registered !== f.extracted;
  const { source } = f;
  const { show } = tools;
  const focus = () => source && show(source, false);
  // A leitura pode terminar com a pessoa já no campo: o trecho aparece assim que chega.
  const box = useRef<HTMLDivElement>(null);
  const had = useRef(source !== null);
  useEffect(() => {
    if (source && !had.current && box.current?.contains(document.activeElement)) show(source, false);
    had.current = source !== null;
  }, [source, show]);
  return (
    <div
      ref={box}
      className={cn(
        "min-w-0 space-y-1.5 rounded-lg p-2.5 -m-2.5 focus-within:bg-muted/60",
        (info.wide || info.type === "units") && "@md:col-span-2",
        (review || refused) && "bg-warning-soft/40",
      )}
      data-field={f.key}
      data-review={review || undefined}
    >
      <div className="flex min-h-5 items-center justify-between gap-2">
        <label htmlFor={id} className="min-w-0 text-sm font-medium break-words">
          {info.label}
        </label>
        {(review || !!refused) && <ReviewTag />}
      </div>
      <Control
        id={id}
        name={f.key}
        value={value}
        invalid={!!refused || (review && f.blocking)}
        describedBy={help}
        tools={tools}
        onFocus={focus}
      />
      <div id={help} className="space-y-1 text-xs empty:hidden">
        {issue && (
          <p
            role={refused ? "alert" : undefined}
            className={cn("break-words", refused ? "text-danger" : "text-warning")}
          >
            {issue}
          </p>
        )}
        {f.printed && <p className="break-words text-muted-foreground">No PDF: “{f.printed}”</p>}
      </div>
      {conflict && review && (
        <ul aria-label={`Valores do PDF para ${info.label}`} className="space-y-1.5">
          {conflict.excerpts.map((e, i) => (
            <li key={i}>
              <Option
                title={text(e.value) ?? e.value}
                detail={`Página ${e.source.page}: “${e.source.quote}”`}
                onClick={() => tools.change(f.key, e.value, true)}
                onPeek={() => show(e.source, false)}
              />
            </li>
          ))}
        </ul>
      )}
      {both && !conflict && (
        <div role="group" aria-label={`Escolher ${info.label}`} className="grid gap-1.5 @md:grid-cols-2">
          <Option
            title={text(f.registered) ?? "Em branco"}
            detail="No cadastro"
            chosen={value === f.registered && !review}
            onClick={() => tools.change(f.key, f.registered, true)}
          />
          <Option
            title={text(f.extracted) ?? "Em branco"}
            detail="No PDF"
            chosen={value === f.extracted && !review}
            onClick={() => tools.change(f.key, f.extracted, true)}
          />
        </div>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        <OriginText origin={editing ? (value === null ? "missing" : "edited") : f.origin} />
        {source && (
          <Action onClick={() => show(source, true)} label={`Ver ${info.label} no PDF, página ${source.page}`}>
            <FileSearch className="size-3.5" aria-hidden="true" />
            Página {source.page}
          </Action>
        )}
        {review && !conflict && !both && value !== null && !refused && (
          <Action onClick={() => tools.change(f.key, value, true)} label={`${info.label}: está certo`}>
            <Check className="size-3.5" aria-hidden="true" />
            Está certo
          </Action>
        )}
        {review && !f.blocking && value === null && (
          <Action onClick={() => tools.change(f.key, null, true)} label={`${info.label}: não consta no contrato`}>
            Não consta no contrato
          </Action>
        )}
        {(refused || (!editing && f.origin === "edited")) && (
          <Action onClick={() => tools.reset(f.key)} label={`Desfazer a correção de ${info.label}`}>
            <Undo2 className="size-3.5" aria-hidden="true" />
            Desfazer
          </Action>
        )}
      </div>
    </div>
  );
}
function Action({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="inline-flex min-h-6 items-center gap-1 rounded font-medium text-link outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
    </button>
  );
}
function Option({
  title,
  detail,
  chosen = false,
  onClick,
  onPeek,
}: {
  title: string;
  detail: string;
  chosen?: boolean;
  onClick: () => void;
  onPeek?: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={chosen}
      onClick={onClick}
      onFocus={onPeek}
      className={cn(
        "flex w-full min-w-0 flex-col rounded-lg border bg-card px-3 py-2 text-left text-sm outline-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring",
        chosen && "border-primary ring-1 ring-primary",
      )}
    >
      <span className="font-semibold break-words">{title}</span>
      <span className="text-xs break-words text-muted-foreground">{detail}</span>
    </button>
  );
}

const box =
  "w-full min-w-0 rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-warning";
function Control({
  id,
  name,
  value,
  invalid,
  describedBy,
  tools,
  onFocus,
}: {
  id: string;
  name: C.ImportFieldKey;
  value: string | null;
  invalid: boolean;
  describedBy: string;
  tools: ReviewTools;
  onFocus: () => void;
}) {
  const info = C.importFieldInfo(name);
  // Enquanto a pessoa digita, vale o texto dela; fora do campo, o valor formatado.
  const [draft, setDraft] = useState<string | null>(null);
  const common = { id, onFocus, "aria-invalid": invalid, "aria-describedby": describedBy };
  const select = (options: readonly (readonly [string, string])[], empty: string) => (
    <select
      {...common}
      className={cn(selectClass, "h-10 bg-card aria-invalid:border-warning")}
      value={value ?? ""}
      onChange={(e) => tools.change(name, e.target.value || null, true)}
    >
      <option value="">{empty}</option>
      {options.map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </select>
  );
  switch (info.type) {
    case "choice":
      return select(Object.entries(info.options ?? {}), "Não informado");
    case "boolean":
      return select(
        [
          ["true", "Sim"],
          ["false", "Não"],
        ],
        "Não informado",
      );
    case "uf":
      return select(
        C.UF_CODES.map((uf) => [uf, uf] as const),
        "Não informada",
      );
    case "unit":
      return select(
        tools.units.map((u) => [u.id, u.name] as const),
        name === "receivingUnitId" ? "Cada unidade recebe as suas" : "Escolha",
      );
    case "user":
      return select(
        tools.people.map((p) => [p.userId, p.name] as const),
        "Quem cuida das empresas",
      );
    case "units": {
      const chosen = value?.split(",").filter(Boolean) ?? [];
      return (
        <div
          id={id}
          role="group"
          tabIndex={-1}
          aria-label={info.label}
          aria-describedby={describedBy}
          className="flex flex-wrap gap-x-5 gap-y-1.5"
        >
          {tools.units.map((u) => (
            <label key={u.id} className="flex min-h-6 items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={chosen.includes(u.id)}
                onFocus={onFocus}
                onChange={(e) => {
                  const next = e.target.checked ? [...chosen, u.id] : chosen.filter((c) => c !== u.id);
                  tools.change(name, next.join(",") || null, true);
                }}
              />
              {u.name}
            </label>
          ))}
        </div>
      );
    }
    case "date":
      return (
        <input
          {...common}
          type="date"
          className={cn(box, "h-10")}
          value={value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ""}
          onChange={(e) => tools.change(name, e.target.value || null)}
        />
      );
    case "multiline":
      return (
        <textarea
          {...common}
          rows={2}
          maxLength={2000}
          className={cn(box, "field-sizing-content max-h-52 min-h-16 py-2")}
          // O servidor tira os espaços das pontas: sem o rascunho, eles sumiriam no meio da digitação.
          value={draft ?? value ?? ""}
          onChange={(e) => {
            setDraft(e.target.value);
            tools.change(name, e.target.value.trim() === "" ? null : e.target.value);
          }}
          onBlur={() => setDraft(null)}
        />
      );
    default: {
      const input = (
        <input
          {...common}
          className={cn(box, "h-10", info.suffix && "max-w-28")}
          autoComplete="off"
          maxLength={300}
          inputMode={
            info.type === "integer"
              ? "numeric"
              : info.type === "percent"
                ? "decimal"
                : info.type === "email"
                  ? "email"
                  : info.type === "phone"
                    ? "tel"
                    : undefined
          }
          value={draft ?? display(name, value)}
          onChange={(e) => {
            setDraft(e.target.value);
            tools.change(name, typed(name, e.target.value));
          }}
          onBlur={() => setDraft(null)}
        />
      );
      return info.suffix ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          {input}
          <span aria-hidden="true">{info.suffix}</span>
        </div>
      ) : (
        input
      );
    }
  }
}
