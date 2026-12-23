"use client";
import { useCallback, useId, useMemo, useState } from "react";
import { Check, ChevronsUpDown } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { createPackagesData } from "@/features/packages/data";
import { allPages, useCommerce, useLoad } from "@/features/sales/shared";
import { cn } from "cn";

export interface ContractItem {
  itemKind: C.ContractPriceKind;
  itemId: string;
  name: string;
  /** Doses do pacote; 1 na dose avulsa e no serviço. */
  doses: number;
}
/** Vacinas, serviços e pacotes ativos, no que o papel da pessoa consulta. */
export function useContractItems() {
  const { catalog, sales, session, can, network } = useCommerce();
  const packages = useMemo(() => createPackagesData(session), [session]);
  return useLoad(
    useCallback(async (): Promise<ContractItem[]> => {
      const one = (itemKind: C.ContractPriceKind) => (r: { id: string; name: string }) => ({
        itemKind,
        itemId: r.id,
        name: r.name,
        doses: 1,
      });
      const [vaccines, services, packs] = await Promise.all([
        can("stock.read") ? allPages((cursor) => catalog.listVaccines({ cursor, status: "active", limit: 100 })) : [],
        can("sales.read") || network("companies.manage")
          ? allPages((cursor) => sales.services({ cursor, status: "active" }))
          : [],
        can("packages.read") ? allPages((cursor) => packages.list({ cursor, status: "active" })) : [],
      ]);
      return [
        ...vaccines.map(one("vaccine")),
        ...packs.map((p) => ({
          ...one("package")(p),
          doses: p.current.items.reduce((n, i) => n + i.doses, 0) || 1,
        })),
        ...services.map(one("service")),
      ];
    }, [catalog, sales, packages, can, network]),
  );
}

const GROUPS = [
  ["vaccine", "Vacinas, por dose"],
  ["package", "Pacotes, preço do pacote inteiro"],
  ["service", "Serviços"],
] as const;
/** Escolher o item do cadastro pela busca. As alternativas que a leitura achou vêm primeiro. */
export function ItemPicker({
  label,
  items,
  value,
  suggestions = [],
  invalid,
  describedBy,
  onChange,
}: {
  label: string;
  items: readonly ContractItem[];
  value: { itemKind: C.ContractPriceKind; itemId: string; name: string } | null;
  suggestions?: readonly C.ImportPriceCandidate[];
  invalid?: boolean;
  describedBy?: string;
  onChange: (item: ContractItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const pick = (item: ContractItem) => {
    onChange(item);
    setOpen(false);
  };
  const suggested = suggestions.flatMap(
    (s) => items.find((i) => i.itemKind === s.itemKind && i.itemId === s.itemId) ?? [],
  );
  const option = (item: ContractItem, prefix = "") => (
    <CommandItem
      key={`${prefix}${item.itemKind}:${item.itemId}`}
      value={`${prefix}${item.name} ${C.CONTRACT_PRICE_KIND_LABELS[item.itemKind]} ${item.itemId}`}
      onSelect={() => pick(item)}
    >
      <span className="min-w-0 break-words">{item.name}</span>
      {item.itemKind === "package" && (
        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{item.doses} doses</span>
      )}
      {value?.itemId === item.itemId && value.itemKind === item.itemKind && (
        <Check className="ml-auto size-4" aria-hidden="true" />
      )}
    </CommandItem>
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={value ? `${label}: ${value.name}` : label}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          className={cn(
            "h-auto min-h-10 w-full min-w-0 justify-between gap-2 rounded-lg bg-card px-3 py-2 text-left font-medium whitespace-normal",
            invalid && "border-warning",
          )}
        >
          <span className={cn("min-w-0 break-words", !value && "font-normal text-muted-foreground")}>
            {value?.name ?? "Escolher item do cadastro"}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(26rem,calc(100vw-24px))] p-0">
        <Command label="Buscar item">
          <CommandInput aria-label="Buscar item" placeholder="Nome da vacina, do pacote ou do serviço" />
          <CommandList>
            <CommandEmpty>Nenhum item com esse nome no cadastro.</CommandEmpty>
            {suggested.length > 0 && (
              <CommandGroup heading="Parecidos com o PDF">{suggested.map((i) => option(i, "Sugestão "))}</CommandGroup>
            )}
            {GROUPS.map(([kind, heading]) => {
              const group = items.filter((i) => i.itemKind === kind);
              return group.length ? (
                <CommandGroup key={kind} heading={heading}>
                  {group.map((i) => option(i))}
                </CommandGroup>
              ) : null;
            })}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

const digits = (value: string) => value.replace(/[^\d,.]/g, "");
/** "250", "1.250,5" e "250.50" viram "250.00", "1250.50" e "250.50"; nulo quando não é um valor. */
export function toMoney(text: string): string | null {
  // Ponto com um ou dois algarismos depois só pode ser dos centavos: milhar tem três.
  const raw = text.trim().replace(/^(\d+)\.(\d{1,2})$/, "$1,$2");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(raw)) return null;
  const [whole, cents = ""] = raw.replace(/\./g, "").split(",");
  const value = `${BigInt(whole!).toString()}.${cents.padEnd(2, "0")}`;
  return C.MoneyValueSchema.safeParse(value).success ? value : null;
}
export const fromMoney = (value: string | null) => (value ? value.replace(".", ",") : "");
/** Valor em reais. Errado ou pela metade, o campo avisa e fica sem valor: o começo do número nunca vira o preço. */
export function MoneyBox({
  label,
  value,
  invalid,
  onChange,
  className,
}: {
  label: string;
  value: string | null;
  invalid?: boolean;
  onChange: (value: string | null) => void;
  className?: string;
}) {
  const [draft, setDraft] = useState<{ from: string | null; text: string } | null>(null);
  const text = draft && draft.from === value ? draft.text : fromMoney(value);
  const bad = !!draft && draft.from === value && text.trim() !== "" && toMoney(text) === null;
  return (
    <div className={cn("min-w-0", className)}>
      <div
        className={cn(
          "flex h-10 items-center gap-1.5 rounded-lg border border-input bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring",
          (invalid || bad) && "border-warning",
        )}
      >
        <span aria-hidden="true" className="text-muted-foreground">
          R$
        </span>
        <input
          aria-label={label}
          aria-invalid={invalid || bad}
          inputMode="decimal"
          autoComplete="off"
          placeholder="0,00"
          value={text}
          onChange={(e) => {
            const next = digits(e.target.value);
            const parsed = toMoney(next);
            // Enquanto a pessoa digita, o texto fica como está; o valor segue só quando está completo.
            setDraft({ from: parsed, text: next });
            onChange(parsed);
          }}
          onBlur={() => setDraft((d) => (d && toMoney(d.text) !== null ? null : d))}
          className="h-full w-full min-w-0 bg-transparent text-right font-medium tabular-nums outline-none"
        />
      </div>
      {bad && <p className="mt-1 text-xs text-danger">Use reais e centavos, como 1.234,50.</p>}
    </div>
  );
}
