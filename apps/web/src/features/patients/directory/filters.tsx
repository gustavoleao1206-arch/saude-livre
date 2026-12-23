"use client";
import { useId, useState, type ReactNode, type Ref } from "react";
import { ChevronDown, Search, SlidersHorizontal, X } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { useSession } from "@/lib/session/session-provider";
import type { Criteria } from "./criteria";

const box =
  "flex h-11 min-w-0 items-center rounded-lg border border-input bg-card text-sm transition-colors motion-reduce:transition-none hover:border-primary focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/40";
const clearButton =
  "flex size-9 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export const STATUS_LABELS = { active: "Ativos", inactive: "Inativos", all: "Todos" } as const;
export const ALL_UNITS = "Todas as unidades";

export function SearchField({
  ref,
  value,
  invalid,
  hintId,
  onChange,
  onSubmit,
  onClear,
}: {
  ref?: Ref<HTMLInputElement>;
  value: string;
  invalid: boolean;
  hintId?: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
}) {
  return (
    <div className={cn(box, "flex-1 pl-3", invalid && "border-danger")}>
      <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
      <input
        ref={ref}
        type="text"
        inputMode="search"
        enterKeyHint="search"
        aria-label="Buscar paciente"
        placeholder="Nome, CPF, telefone ou responsável"
        value={value}
        maxLength={100}
        autoComplete="off"
        spellCheck={false}
        aria-invalid={invalid}
        aria-describedby={hintId}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          } else if (e.key === "Escape" && value) {
            e.preventDefault();
            onClear();
          }
        }}
        className="h-full w-full min-w-0 bg-transparent px-2.5 text-base outline-none placeholder:text-sm placeholder:text-ellipsis placeholder:text-muted-foreground @min-[40rem]:text-[15px] @min-[40rem]:placeholder:text-[15px]"
      />
      {value && (
        <button type="button" aria-label="Limpar busca" className={cn(clearButton, "mr-1")} onClick={onClear}>
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  );
}

/** Uma escolha com o nome à vista. */
export function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
  stacked = false,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  className?: string;
  /** No painel do celular: o nome acima do campo. */
  stacked?: boolean;
}) {
  const id = useId();
  const select = (
    <select
      id={id}
      value={value}
      onChange={(e) => onChange(e.target.value as T)}
      className={cn(
        "h-full w-full min-w-0 cursor-pointer appearance-none truncate bg-transparent pr-8 outline-none [&>option]:bg-card",
        stacked ? "pl-3 text-base" : "pl-2 font-medium",
      )}
    >
      {options.map(([key, text]) => (
        <option key={key} value={key}>
          {text}
        </option>
      ))}
    </select>
  );
  const arrow = (
    <ChevronDown
      aria-hidden="true"
      className="pointer-events-none -ml-7 mr-2.5 size-4 shrink-0 text-muted-foreground"
    />
  );
  if (stacked)
    return (
      <div className="space-y-1.5">
        <label htmlFor={id} className="block text-sm font-medium">
          {label}
        </label>
        <div className={cn(box, className)}>
          {select}
          {arrow}
        </div>
      </div>
    );
  return (
    <div className={cn(box, "pl-3", className)}>
      <label htmlFor={id} className="shrink-0 text-[13px] text-muted-foreground">
        {label}
      </label>
      {select}
      {arrow}
    </div>
  );
}

const LETTERS = C.PATIENT_LIST_INITIALS;
type Initial = Criteria["initial"];

function Letters({
  value,
  onChoose,
  className,
}: {
  value: Initial;
  onChoose: (v: Initial) => void;
  className: string;
}) {
  return (
    <div role="group" aria-label="Inicial do nome" className={cn("grid gap-1", className)}>
      {[undefined, ...LETTERS].map((letter) => (
        <button
          key={letter ?? "todas"}
          type="button"
          aria-pressed={value === letter}
          onClick={() => onChoose(letter)}
          className={cn(
            "h-10 rounded-md text-sm font-medium outline-none hover:bg-secondary focus-visible:ring-2 focus-visible:ring-ring",
            !letter && "col-span-2",
            value === letter && "bg-primary text-primary-foreground hover:bg-primary",
          )}
        >
          {letter ?? "Todas"}
        </button>
      ))}
    </div>
  );
}

/** "Inicial · Todas": abre as letras num toque; a escolhida sai pelo "×", sem abrir de novo. */
export function InitialPicker({ value, onChange }: { value: Initial; onChange: (value: Initial) => void }) {
  const [open, setOpen] = useState(false);
  function choose(letter: Initial) {
    setOpen(false);
    if (letter !== value) onChange(letter);
  }
  return (
    <div className={cn(box, "shrink-0", value && "border-primary")}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger className="flex h-full items-center gap-1.5 rounded-lg pr-2.5 pl-3 outline-none">
          <span className="whitespace-nowrap">
            <span className="text-[13px] text-muted-foreground">Inicial ·</span>{" "}
            <span className="font-medium">{value ?? "Todas"}</span>
          </span>
          <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-label="Filtrar pela inicial do nome"
          className="w-80 max-w-[calc(100vw-2rem)] motion-reduce:animate-none"
          onKeyDown={(e) => {
            // Com as letras abertas, a própria tecla escolhe.
            const letter = LETTERS.find((l) => l === e.key.toUpperCase());
            if (letter && !e.ctrlKey && !e.metaKey && !e.altKey) choose(letter);
          }}
        >
          <Letters value={value} onChoose={choose} className="grid-cols-7" />
        </PopoverContent>
      </Popover>
      {value && (
        <button
          type="button"
          aria-label={`Remover a inicial ${value}`}
          className={cn(clearButton, "mr-1")}
          onClick={() => onChange(undefined)}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      )}
    </div>
  );
}

type FilterProps = { criteria: Criteria; onChange: (patch: Partial<Criteria>) => void; stacked?: boolean };

export function UnitChoice({ criteria, onChange, stacked }: FilterProps) {
  const { units } = useSession();
  return (
    <Choice
      label="Unidade do cadastro"
      value={criteria.registeredUnitId ?? ""}
      options={[["", ALL_UNITS], ...units.map((u) => [u.id, u.name] as const)]}
      onChange={(id) => onChange({ registeredUnitId: id || undefined })}
      stacked={stacked}
      className={stacked ? undefined : "max-w-80"}
    />
  );
}
export function StatusChoice({ criteria, onChange, stacked }: FilterProps) {
  return (
    <Choice
      label="Situação"
      value={criteria.status}
      options={Object.entries(STATUS_LABELS) as [Criteria["status"], string][]}
      onChange={(status) => onChange({ status })}
      stacked={stacked}
      className="shrink-0"
    />
  );
}

/** No celular, os filtros ficam num painel; o botão diz quantos estão ativos. */
export function FilterSheet({
  criteria,
  active,
  result,
  onChange,
  onClear,
  extra,
}: Omit<FilterProps, "stacked"> & {
  active: number;
  /** O que o botão de fechar diz: a quantidade encontrada, quando já se sabe. */
  result: string;
  onClear: () => void;
  extra: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 gap-2 bg-card px-3"
        aria-haspopup="dialog"
        aria-label={active ? `Filtros, ${active} ${active === 1 ? "ativo" : "ativos"}` : "Filtros"}
        onClick={() => setOpen(true)}
      >
        <SlidersHorizontal aria-hidden="true" />
        Filtros
        {active > 0 && (
          <span className="flex size-5 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground">
            {active}
          </span>
        )}
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[90dvh] gap-0 overflow-y-auto rounded-t-2xl motion-reduce:animate-none motion-reduce:transition-none"
        >
          <SheetHeader className="pr-14">
            <SheetTitle>Filtros</SheetTitle>
            <SheetDescription>A lista muda assim que você escolhe.</SheetDescription>
          </SheetHeader>
          <div className="space-y-4 px-4">
            <UnitChoice criteria={criteria} onChange={onChange} stacked />
            <StatusChoice criteria={criteria} onChange={onChange} stacked />
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Inicial</p>
              <Letters value={criteria.initial} onChoose={(initial) => onChange({ initial })} className="grid-cols-7" />
            </div>
            {extra}
          </div>
          <SheetFooter className="flex-row">
            <Button type="button" variant="outline" className="h-11 flex-1" disabled={!active} onClick={onClear}>
              Limpar filtros
            </Button>
            <Button type="button" className="h-11 flex-1" onClick={() => setOpen(false)}>
              {result}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
