"use client";
// Termos ficam apenas no estado; navegação de pessoas usa somente o UUID.
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { classifyPatientQuery, PATIENT_QUERY_HINT, type PatientSearchResult } from "@sl/contracts";
import { createPatientsData } from "@/features/patients/data";
import { ageLabel, errorLabel, unitToday } from "@/features/patients/shared";
import { Search } from "lucide-react";
import { useSession } from "@/lib/session/session-provider";
import { quickActions, visibleNavigation } from "@/config/navigation";
import { useCatalogView } from "@/features/catalog/workspace/rollout";
import { useFinanceWorkspace } from "@/features/finance/workspace/rollout";
import { useCenterView } from "@/features/applications/center/rollout";
import { usePdvMenu } from "@/features/sales/rollout";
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
  const session = useSession();
  const { permissions, networkPermissions } = session;
  const catalog = useCatalogView().available;
  const pdv = usePdvMenu();
  const finance = useFinanceWorkspace();
  const center = useCenterView().enabled;
  const api = useMemo(() => createPatientsData(session), [session]);
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    query: string;
    api: typeof api;
    data?: PatientSearchResult;
    error?: unknown;
  }>();
  const kind = classifyPatientQuery(query).kind;
  const canSearch = open && permissions.includes("patients.read") && kind !== "invalid";
  const [requested, setRequested] = useState<{ query: string; api: typeof api }>();
  const shouldSearch = canSearch && requested?.query === query && requested.api === api;
  const current = result?.query === query && result.api === api ? result : undefined;
  useEffect(() => {
    if (!shouldSearch) return;
    let live = true;
    const timer = setTimeout(() => {
      api.search({ query }).then(
        (data) => {
          if (live) setResult({ query, api, data });
        },
        (error) => {
          if (live) setResult({ query, api, error });
        },
      );
    }, 0);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, query, shouldSearch, kind, requested]);
  const router = useRouter();
  const trigger = useRef<HTMLButtonElement>(null);
  const command = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuery("");
        setResult(undefined);
        setRequested(undefined);
        setOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
  function navigate(href: string) {
    setOpen(false);
    setQuery("");
    setResult(undefined);
    setRequested(undefined);
    router.push(href);
  }
  return (
    <>
      <Button
        ref={trigger}
        variant="outline"
        aria-label="Pesquisa global"
        onClick={() => {
          setQuery("");
          setResult(undefined);
          setRequested(undefined);
          setOpen(true);
        }}
        className="size-10 p-0 sm:ml-auto lg:w-64 lg:justify-start lg:px-3"
      >
        <Search />
        <span className="hidden font-normal text-muted-foreground lg:inline">Pesquisar…</span>
        <Kbd className="ml-auto hidden lg:inline-flex">Ctrl/⌘ K</Kbd>
      </Button>
      <CommandDialog
        description="Encontre páginas, ações e pessoas da rede."
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (!value) {
            setQuery("");
            setResult(undefined);
            setRequested(undefined);
          }
          if (!value) trigger.current?.focus();
        }}
      >
        <Command ref={command} label="Pesquisar páginas, ações ou pessoas" shouldFilter={false}>
          <CommandInput
            autoFocus
            value={query}
            onValueChange={(value) => {
              setQuery(value);
              setRequested(undefined);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                canSearch &&
                !current?.data &&
                !command.current?.querySelector('[aria-selected="true"][data-navigation="true"]')
              ) {
                event.preventDefault();
                event.stopPropagation();
                setRequested({ query, api });
              }
            }}
            placeholder="Busque páginas, ações ou pessoas…"
            aria-label="Pesquisar páginas, ações ou pessoas"
          />
          <CommandList>
            {query && permissions.includes("patients.read") && kind === "invalid" && (
              <p role="status" className="px-3 py-2 text-sm">
                {PATIENT_QUERY_HINT}
              </p>
            )}
            {!canSearch && <CommandEmpty>Nenhum resultado encontrado.</CommandEmpty>}
            <CommandGroup heading="Navegação">
              {visibleNavigation(permissions, networkPermissions, { catalog, pdv, finance, center })
                .flatMap((group) => group.items)
                .filter((item) =>
                  `${item.label} ${item.keywords ?? ""}`
                    .toLocaleLowerCase("pt-BR")
                    .includes(query.toLocaleLowerCase("pt-BR")),
                )
                .map((item) => (
                  <CommandItem
                    data-navigation="true"
                    key={item.id}
                    disabled={item.status === "soon"}
                    onSelect={() => navigate(item.href)}
                  >
                    <item.icon />
                    {item.label}
                    {item.status === "soon" && <span className="ml-auto text-xs">Em breve</span>}
                  </CommandItem>
                ))}
            </CommandGroup>
            <CommandGroup heading="Ações rápidas">
              {quickActions
                .filter(
                  (item) =>
                    (!item.permission || permissions.includes(item.permission)) &&
                    item.label.toLocaleLowerCase("pt-BR").includes(query.toLocaleLowerCase("pt-BR")),
                )
                .map((item) => (
                  <CommandItem data-navigation="true" key={item.id} onSelect={() => navigate(item.href)}>
                    <item.icon />
                    {item.label}
                  </CommandItem>
                ))}
            </CommandGroup>
            {canSearch && (
              <CommandGroup heading="Pessoas">
                {!shouldSearch && (
                  <CommandItem value="search-people" onSelect={() => setRequested({ query, api })}>
                    Buscar pessoas por “{query}”
                  </CommandItem>
                )}
                {!current && (
                  <p role="status" className="px-3 py-2 text-sm">
                    {shouldSearch ? "Buscando pessoas…" : "Pressione Enter para buscar pessoas."}
                  </p>
                )}
                {current?.error != null && (
                  <p role="alert" className="px-3 py-2 text-sm text-danger">
                    {errorLabel(current.error)}
                  </p>
                )}
                {current?.data?.items.map((p) => (
                  <CommandItem key={p.id} value={p.id} onSelect={() => navigate(`/pacientes/${p.id}`)}>
                    <div className="min-w-0">
                      <p className="break-words">{p.displayName}</p>
                      <p className="text-xs text-muted-foreground">
                        {ageLabel(p, unitToday(session))}
                        {p.isMinor && " · Menor"} · {p.cpfHint ?? "Sem CPF"}
                      </p>
                    </div>
                  </CommandItem>
                ))}
                {current?.data && (
                  <p role="status" className="px-3 py-2 text-sm">
                    {current.data.items.length
                      ? `${current.data.items.length} cadastros encontrados`
                      : "Nenhum cadastro encontrado"}
                  </p>
                )}
                {current?.data?.truncated && (
                  <p className="px-3 py-2 text-sm">Mostrando os 50 mais parecidos; refine a busca</p>
                )}
              </CommandGroup>
            )}
          </CommandList>
        </Command>
      </CommandDialog>
    </>
  );
}
