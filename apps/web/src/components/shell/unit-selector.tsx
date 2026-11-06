"use client";
import { useState } from "react";
import { Building2, ChevronsUpDown, Check } from "lucide-react";
import { useSession, useActiveUnit } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { Command, CommandInput, CommandList, CommandGroup, CommandItem, CommandEmpty } from "@/components/ui/command";
export function UnitSelector() {
  const { units } = useSession();
  const { activeUnit, setActiveUnit } = useActiveUnit();
  const [open, setOpen] = useState(false);
  const groups = [...new Set(units.map((unit) => unit.legalEntityName))];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          role="combobox"
          aria-label={`Unidade ativa: ${activeUnit.name}`}
          aria-expanded={open}
          className="min-w-0 flex-1 justify-start px-2 sm:flex-none"
        >
          <Building2 className="hidden text-muted-foreground sm:block" />
          <span className="min-w-0 text-left">
            <span className="block truncate text-sm font-semibold">{activeUnit.name}</span>
            <span className="hidden text-xs font-normal text-muted-foreground sm:block">
              {activeUnit.city}/{activeUnit.uf}
            </span>
          </span>
          <ChevronsUpDown className="ml-1 shrink-0 text-muted-foreground" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(360px,calc(100vw-24px))] p-0">
        <Command label="Buscar unidade">
          <CommandInput placeholder="Buscar unidade ou cidade…" aria-label="Buscar unidade" />
          <CommandList>
            <CommandEmpty>Nenhuma unidade encontrada.</CommandEmpty>
            {groups.map((group) => (
              <CommandGroup key={group} heading={group}>
                {units
                  .filter((unit) => unit.legalEntityName === group)
                  .map((unit) => (
                    <CommandItem
                      key={unit.id}
                      value={`${unit.name} ${unit.city} ${unit.uf}`}
                      onSelect={() => {
                        setActiveUnit(unit.id);
                        setOpen(false);
                      }}
                    >
                      <span>
                        <span className="block font-medium">{unit.name}</span>
                        <span className="text-xs text-muted-foreground">
                          {unit.city}/{unit.uf}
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
