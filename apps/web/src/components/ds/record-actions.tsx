"use client";
import { useId, useRef } from "react";
import { EllipsisVertical } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type RecordAction = {
  key: string;
  label: string;
  onSelect: () => void;
  disabledReason?: string | null;
  tone?: "danger";
};

export function RecordActions({
  label,
  items,
  variant = "list",
  onOpenChange,
  text = "Ações",
  compact = false,
}: {
  label: string;
  items: RecordAction[];
  variant?: "list" | "detail";
  onOpenChange?: (open: boolean) => void;
  /** O que o botão do menu diz. */
  text?: string;
  /** Só o ícone, com o texto no nome acessível: para listas em que o botão se repete a cada linha. */
  compact?: boolean;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const pending = useRef<(() => void) | null>(null);
  const actions = items.map((item, index) => {
    const description = item.disabledReason ? `${id}-${index}` : undefined;
    return (
      <div key={item.key}>
        {variant === "detail" ? (
          <Button
            variant={item.tone === "danger" ? "destructive" : "outline"}
            aria-disabled={!!item.disabledReason}
            aria-describedby={description}
            onClick={() => {
              if (!item.disabledReason) item.onSelect();
            }}
          >
            {item.label}
          </Button>
        ) : (
          <DropdownMenuItem
            aria-disabled={!!item.disabledReason}
            aria-describedby={description}
            variant={item.tone === "danger" ? "destructive" : "default"}
            className="min-h-11 focus-visible:ring-2 focus-visible:ring-ring"
            onSelect={(event) => {
              if (item.disabledReason) event.preventDefault();
              else pending.current = item.onSelect;
            }}
          >
            {item.label}
          </DropdownMenuItem>
        )}
        {item.disabledReason && (
          <p id={description} className="max-w-80 px-2 py-1 text-sm text-foreground">
            {item.disabledReason}
          </p>
        )}
      </div>
    );
  });
  if (!items.length) return null;
  if (variant === "detail")
    return (
      <div aria-label={`Ações: ${label}`} className="flex flex-wrap gap-3">
        {actions}
      </div>
    );
  return (
    <DropdownMenu modal={false} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant={compact ? "ghost" : "outline"}
          size={compact ? "icon-lg" : "default"}
          title={compact ? text : undefined}
          aria-label={`${text}: ${label}`}
        >
          {compact ? <EllipsisVertical aria-hidden="true" /> : text}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-80 max-w-[calc(100vw-2rem)] motion-reduce:animate-none"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          trigger.current?.focus();
          const action = pending.current;
          pending.current = null;
          action?.();
        }}
      >
        {actions}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
