"use client";
// Notificações do shell. Ainda não há API de notificações (chega com os módulos de estoque,
// agendamentos e financeiro), então o painel mostra só o estado vazio — nunca itens fictícios
// numa sessão real (revisão final do M01, F1).
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { EmptyState } from "@/components/ds/empty-state";
export function Notifications() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label="Notificações">
          <Bell />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(380px,calc(100vw-24px))] p-4">
        <h2 className="font-semibold">Notificações</h2>
        <EmptyState
          title="Nenhuma notificação"
          description="Os avisos de estoque, agenda e financeiro aparecerão aqui quando esses módulos forem implantados."
        />
      </PopoverContent>
    </Popover>
  );
}
