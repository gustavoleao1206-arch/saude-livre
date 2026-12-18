"use client";
import { useId, useState } from "react";
import { Building2, ChevronsUpDown, Check } from "lucide-react";
import { CNPJ_ESTABLISHMENT_LABELS, cnpjEstablishment, formatCnpj, type SessionUnit } from "@sl/contracts";
import { useSession, useActiveUnit } from "@/lib/session/session-provider";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandGroup, CommandItem, CommandEmpty } from "@/components/ui/command";
import { useSidebar } from "@/components/ui/sidebar";
const establishment = (unit: SessionUnit) => CNPJ_ESTABLISHMENT_LABELS[cnpjEstablishment(unit.legalEntityCnpj)];
/**
 * A unidade ativa, com o CNPJ dela: estoque, caixa e notas são só desse estabelecimento. Fica no menu lateral aberto; com
 * o menu recolhido ou no celular, no cabeçalho (`HeaderUnitSelector`), para nunca sumir da tela.
 */
export function UnitSelector({ placement }: { placement: "sidebar" | "header" }) {
  const { units } = useSession();
  const { activeUnit, setActiveUnit } = useActiveUnit();
  const { setOpenMobile } = useSidebar();
  const [open, setOpen] = useState(false);
  const details = useId();
  const groups = [...new Set(units.map((unit) => unit.legalEntityName))];
  const inSidebar = placement === "sidebar";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          role="combobox"
          aria-label={`Unidade ativa: ${activeUnit.name}`}
          aria-describedby={details}
          aria-expanded={open}
          className={cn(
            "min-w-0 justify-start",
            inSidebar
              ? "h-auto w-full rounded-lg border border-sidebar-border/40 bg-sidebar-accent px-3 py-2 text-sidebar-accent-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground aria-expanded:bg-sidebar-accent aria-expanded:text-sidebar-accent-foreground dark:hover:bg-sidebar-accent"
              : "flex-1 px-2 sm:flex-none",
          )}
        >
          {!inSidebar && <Building2 className="hidden text-muted-foreground sm:block" />}
          <span className="min-w-0 flex-1 text-left">
            {inSidebar ? (
              <>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="truncate text-sm font-semibold">{activeUnit.name}</span>
                  <Badge variant="outline" className="border-sidebar-primary text-sidebar-primary">
                    {establishment(activeUnit)}
                  </Badge>
                </span>
                <span className="mt-0.5 block text-xs font-normal tabular-nums">
                  CNPJ {formatCnpj(activeUnit.legalEntityCnpj)}
                </span>
              </>
            ) : (
              <>
                <span className="block truncate text-sm font-semibold">{activeUnit.name}</span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  {establishment(activeUnit)}
                  <span className="hidden sm:inline">
                    {" "}
                    · {activeUnit.city}/{activeUnit.uf}
                  </span>
                </span>
              </>
            )}
          </span>
          <ChevronsUpDown className={cn("ml-1 shrink-0", !inSidebar && "text-muted-foreground")} />
          <span id={details} hidden>
            {establishment(activeUnit)}, CNPJ {formatCnpj(activeUnit.legalEntityCnpj)}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(380px,calc(100vw-24px))] p-0">
        <Command label="Buscar unidade">
          <CommandInput placeholder="Buscar unidade, cidade ou CNPJ…" aria-label="Buscar unidade" />
          <CommandList>
            <CommandEmpty>Nenhuma unidade encontrada.</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group} heading={group}>
                {units
                  .filter((unit) => unit.legalEntityName === group)
                  .map((unit) => (
                    <CommandItem
                      key={unit.id}
                      value={`${unit.name} ${unit.city} ${unit.uf} ${establishment(unit)} ${formatCnpj(unit.legalEntityCnpj)} ${unit.legalEntityCnpj}`}
                      onSelect={() => {
                        void setActiveUnit(unit.id);
                        setOpen(false);
                        setOpenMobile(false);
                      }}
                    >
                      <span className="min-w-0">
                        <span className="block font-medium">{unit.name}</span>
                        <span className="block text-xs text-muted-foreground">
                          {unit.city}/{unit.uf}
                        </span>
                        <span className="block text-xs text-muted-foreground tabular-nums">
                          {establishment(unit)} · CNPJ {formatCnpj(unit.legalEntityCnpj)}
                        </span>
                      </span>
                      {activeUnit.id === unit.id && <Check className="ml-auto" aria-label="Selecionada" />}
                    </CommandItem>
                  ))}
              </CommandGroup>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
/** No cabeçalho só quando o menu lateral não mostra o seletor: recolhido ou no celular. */
export function HeaderUnitSelector() {
  const { state, isMobile } = useSidebar();
  if (state === "expanded" && !isMobile) return null;
  return (
    <>
      <div className="mr-1 hidden h-6 border-l sm:block" />
      <UnitSelector placement="header" />
    </>
  );
}
