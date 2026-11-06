"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import { useSession } from "@/lib/session/session-provider";
import { quickActions, visibleNavigation } from "@/config/navigation";
import { appointments } from "@/mocks/dashboard";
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
  const params = useSearchParams();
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
    const profile = process.env.NODE_ENV !== "production" ? params.get("profile") : null;
    router.push(profile ? `${href}?profile=${encodeURIComponent(profile)}` : href);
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
        <Command label="Pesquisar páginas, ações ou pacientes">
          <CommandInput
            autoFocus
            placeholder="Busque páginas, ações ou pacientes…"
            aria-label="Pesquisar páginas, ações ou pacientes"
          />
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
            {permissions.includes("patients.read") && (
              <CommandGroup heading="Pacientes">
                {appointments.slice(0, 5).map((patient) => (
                  <CommandItem key={patient.id} onSelect={() => navigate("/pacientes")}>
                    <span>
                      {patient.patient}
                      <span className="block text-xs text-muted-foreground">{patient.cpfMasked}</span>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
