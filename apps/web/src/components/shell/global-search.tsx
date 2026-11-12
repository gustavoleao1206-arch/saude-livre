"use client";
// Pesquisa global: só páginas e ações do menu, filtradas pelas permissões da sessão. Pacientes
// entram quando existir a API do módulo de Pacientes (M02) — nunca com registros fictícios.
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import { useSession } from "@/lib/session/session-provider";
import { quickActions, visibleNavigation } from "@/config/navigation";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandGroup,
  CommandItem,
  CommandEmpty,
} from "@/components/ui/command";
export function GlobalSearch() {
  const [open, setOpen] = useState(false);
  const { permissions } = useSession();
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  function navigate(href: string) {
    setOpen(false);
    router.push(href);
  }
  return (
    <>
      <Button
        ref={trigger}
        variant="outline"
        aria-label="Pesquisa global"
        onClick={() => setOpen(true)}
        className="size-10 p-0 sm:ml-auto lg:w-64 lg:justify-start lg:px-3"
      >
        <Search />
        <span className="hidden font-normal text-muted-foreground lg:inline">Pesquisar…</span>
        <Kbd className="ml-auto hidden lg:inline-flex">Ctrl/⌘ K</Kbd>
      </Button>
      <CommandDialog
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (!value) trigger.current?.focus();
        }}
      >
        <Command label="Pesquisar páginas ou ações">
          <CommandInput autoFocus placeholder="Busque páginas ou ações…" aria-label="Pesquisar páginas ou ações" />
          <CommandList>
            <CommandEmpty>Nenhum resultado encontrado.</CommandEmpty>
            <CommandGroup heading="Navegação">
              {visibleNavigation(permissions)
                .flatMap((group) => group.items)
                .map((item) => (
                  <CommandItem key={item.id} disabled={item.status === "soon"} onSelect={() => navigate(item.href)}>
                    <item.icon />
                    {item.label}
                    {item.status === "soon" && <span className="ml-auto text-xs">Em breve</span>}
                  </CommandItem>
                ))}
            </CommandGroup>
            <CommandGroup heading="Ações rápidas">
              {quickActions
                .filter((item) => !item.permission || permissions.includes(item.permission))
                .map((item) => (
                  <CommandItem key={item.id} onSelect={() => navigate(item.href)}>
                    <item.icon />
                    {item.label}
                  </CommandItem>
                ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
