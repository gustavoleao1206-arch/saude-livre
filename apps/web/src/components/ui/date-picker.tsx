'use client';
import { useState } from 'react';
import { ptBR } from 'react-day-picker/locale';
import { CalendarDays } from 'lucide-react';
import { formatDate } from '@/lib/format';
import { Button } from './button';
import { Popover, PopoverTrigger, PopoverContent } from './popover';
import { Calendar } from './calendar';
export function DatePicker({ value, onChange, label = 'Escolher data', disabled = false }: { value?: Date; onChange: (value: Date | undefined) => void; label?: string; disabled?: boolean; }) {
  const [open, setOpen] = useState(false);
  return <Popover open={open} onOpenChange={setOpen}>
    <PopoverTrigger asChild>
      <Button variant="outline" disabled={disabled} aria-label={label} className="w-full justify-start">
        <CalendarDays />
        {value ? formatDate(new Date(Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()))) : label}
      </Button>
    </PopoverTrigger>
    <PopoverContent className="w-auto p-0" align="start">
      <Calendar mode="single" locale={ptBR} selected={value} onSelect={(date) => { onChange(date); setOpen(false); }} autoFocus />
    </PopoverContent>
  </Popover>;
}
