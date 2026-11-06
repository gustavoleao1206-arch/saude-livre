'use client';
import { useState } from 'react';
import { Check, ChevronsUpDown } from 'lucide-react';
import { Button } from './button';
import { Popover, PopoverTrigger, PopoverContent } from './popover';
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from './command';
export function Combobox({ label, options, value, onChange, disabled }: { label: string; options: { value: string; label: string; }[]; value: string; onChange: (value: string) => void; disabled?: boolean; }) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button disabled={disabled} variant="outline" role="combobox" aria-label={label} aria-expanded={open} className="w-full justify-between">
        {options.find((item) => item.value === value)?.label ?? label}
        <ChevronsUpDown />
      </Button>
    </PopoverTrigger>
    <PopoverContent className="w-[min(300px,calc(100vw-24px))] p-0">
      <Command label={`Buscar ${label.toLowerCase()}`}>
        <CommandInput aria-label={`Buscar ${label.toLowerCase()}`} placeholder="Buscar opção…" />
        <CommandList>
          <CommandEmpty>Nenhuma opção encontrada.</CommandEmpty>
          {options.map((item) => <CommandItem key={item.value} value={item.label} onSelect={() => { onChange(item.value); setOpen(false); }}>{item.label}{value === item.value && <Check className="ml-auto" />}</CommandItem>)}
        </CommandList>
      </Command>
    </PopoverContent>
  </Popover>;
}
