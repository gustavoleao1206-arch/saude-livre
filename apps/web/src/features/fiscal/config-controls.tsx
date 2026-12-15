"use client";
import { useFormContext } from "react-hook-form";
import { FormField } from "@/components/ds/form-field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from "@/components/ui/tooltip";
import type { PersonStamp } from "@sl/contracts";
import { dateTime, useFiscal } from "./shared";

export function Help({ text }: { text: string }) {
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" variant="ghost" size="sm" aria-label={`Ajuda: ${text}`}>
            ?
          </Button>
        </TooltipTrigger>
        <TooltipContent className="max-w-72">{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
export function ToggleField({ name, label, help }: { name: string; label: string; help?: string }) {
  const { control } = useFormContext();
  return (
    <FormField control={control} name={name} label={label} help={help}>
      {(field, a11y) => (
        <Switch
          {...a11y}
          ref={field.ref}
          checked={Boolean(field.value)}
          onCheckedChange={field.onChange}
          onBlur={field.onBlur}
        />
      )}
    </FormField>
  );
}
export function Digits({
  name,
  label,
  length,
  cnae = false,
  help,
  required,
}: {
  name: string;
  label: string;
  length: number;
  cnae?: boolean;
  required?: boolean;
  help?: string;
}) {
  const { control } = useFormContext();
  return (
    <FormField control={control} name={name} label={label} help={help}>
      {(field, a11y) => {
        const value = String(field.value ?? "");
        const shown = cnae ? value.replace(/^(\d{4})(\d)/, "$1-$2").replace(/^(\d{4}-\d)(\d)/, "$1/$2") : value;
        return (
          <Input
            {...field}
            {...a11y}
            value={shown}
            aria-required={required}
            inputMode="numeric"
            maxLength={length + (cnae ? 2 : 0)}
            onChange={(e) => field.onChange(e.target.value.replace(/\D/g, "").slice(0, length))}
          />
        );
      }}
    </FormField>
  );
}
export function Stamp({ updated }: { updated: PersonStamp | null }) {
  const { timezone } = useFiscal();
  return updated ? (
    <p className="text-sm text-muted-foreground">
      Alterada por {updated.name} em {dateTime(updated.at, timezone)}
    </p>
  ) : null;
}
export const decimal = (value: unknown) => String(value ?? "").replace(",", ".");
export const validPercent = (value: unknown, max = 100) =>
  /^\d{1,3}([.,]\d{1,2})?$/.test(String(value)) && Number(decimal(value)) <= max;
