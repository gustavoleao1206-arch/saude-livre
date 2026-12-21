"use client";
import { useEffect, useRef } from "react";
import Link from "next/link";
import { Activity, Boxes, ChartNoAxesCombined, ChevronDown, Settings2, ShieldCheck } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session/session-provider";
import { useStockLocation } from "../center/url";
import { stockLinks } from "./links";
import { useWorkspace } from "./rollout";

export function UnitGuard() {
  const dirty = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const mark = (e: Event) => {
      if (e.target instanceof HTMLElement) {
        const form = e.target.closest<HTMLElement>("form,[data-stock-draft]");
        // A conferência da nota se guarda sozinha e avisa por conta própria quando algo ficou por guardar (ADR-0061).
        if (form?.closest("[data-stock-page]") && !form.hasAttribute("data-stock-autosave")) dirty.current = form;
      }
    };
    const checking = () => !!dirty.current?.isConnected;
    const guard = (e: Event) => {
      if (checking() && !window.confirm("Há alterações não salvas no estoque. Trocar de unidade e descartar a edição?"))
        e.preventDefault();
    };
    const unload = (e: BeforeUnloadEvent) => {
      if (checking()) {
        e.preventDefault();
        e.returnValue = true;
      }
    };
    document.addEventListener("input", mark, true);
    document.addEventListener("change", mark, true);
    window.addEventListener("unit-will-change", guard);
    window.addEventListener("beforeunload", unload);
    return () => {
      document.removeEventListener("input", mark, true);
      document.removeEventListener("change", mark, true);
      window.removeEventListener("unit-will-change", guard);
      window.removeEventListener("beforeunload", unload);
    };
  }, []);
  return null;
}

const tabs = [
  ["Estoque", Boxes, ["", "/alertas", "/atual", "/lotes", "/insumos", "/cadastro-pendente"]],
  [
    "Movimentações",
    Activity,
    ["/recebimentos", "/saidas", "/transferencias", "/transferencias/sugestoes", "/reservas", "/historico"],
  ],
  [
    "Controle",
    ShieldCheck,
    ["/aprovacoes", "/bloqueios", "/recolhimentos", "/perdas", "/descartes", "/inventarios", "/cadeia-de-frio"],
  ],
  [
    "Inteligência",
    ChartNoAxesCombined,
    [
      "?painel=indicadores",
      "/graficos",
      "/assistente",
      "/custo-medio",
      "/rentabilidade",
      "/curva-abc",
      "/margens",
      "/relatorios-programados",
      "/compras/sugestao",
      "/compras/comparativo",
    ],
  ],
  ["Configurações", Settings2, ["/saldo-inicial", "/minimos", "/codigos-do-fornecedor", "/alertas/regras", "/rotinas"]],
] as const;
const names: Record<string, string> = {
  ...Object.fromEntries(stockLinks.flatMap((g) => g.links.map((pair) => [...pair]))),
  "?painel=indicadores": "Indicadores e resumo diário",
  "/transferencias/sugestoes": "Sugestões de transferência",
  "/compras/sugestao": "Sugestões de compras",
  "/compras/comparativo": "Comparativo de cotações",
};
export function StockTabs() {
  const { pathname, params } = useStockLocation(),
    session = useSession(),
    view = useWorkspace();
  const current =
    pathname === "/estoque" && params.get("painel") === "indicadores" ? "?painel=indicadores" : pathname.slice(8);
  const matching =
    Object.keys(names)
      .filter((p) => current === p || (p && current.startsWith(p + "/")))
      .sort((a, b) => b.length - a.length)[0] ?? "";
  const permitted = (path: string) => {
    if (path === "/codigos-do-fornecedor") return session.networkPermissions.includes("stock.catalog.manage");
    if (path === "/margens")
      return (
        session.networkPermissions.includes("sales.prices.manage") || session.permissions.includes("stock.costs.read")
      );
    return session.permissions.includes(
      path === "/compras/sugestao"
        ? "purchases.write"
        : path === "/compras/comparativo"
          ? "stock.costs.read"
          : path === "/rentabilidade" || path === "/custo-medio"
            ? "stock.costs.read"
            : path === "/saldo-inicial"
              ? "stock.receive"
              : "stock.read",
    );
  };
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = nav.current?.querySelector<HTMLElement>('[aria-current="location"]');
    if (nav.current && el) nav.current.scrollLeft = el.offsetLeft - nav.current.offsetLeft - 20;
  }, [matching]);
  return (
    <nav
      ref={nav}
      aria-label="Estoque"
      className="flex justify-between gap-2 overflow-x-auto sm:justify-start border-b print:hidden sm:gap-5"
    >
      {tabs.map(([name, Icon, paths]) => {
        const on = paths.some((p) => p === matching);
        const links = paths.filter(permitted);
        if (!links.length) return null;
        return (
          <DropdownMenu key={name}>
            <DropdownMenuTrigger
              title={name}
              aria-current={on ? "location" : undefined}
              className={
                "inline-flex shrink-0 items-center justify-center gap-2 border-b-2 px-3 sm:px-1 py-3 text-sm font-semibold focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring " +
                (on ? "border-primary text-primary" : "border-transparent text-muted-foreground hover:text-foreground")
              }
            >
              <Icon className="size-5 sm:size-4" />
              <span className="max-sm:sr-only">{name}</span>
              <ChevronDown className="hidden size-3.5 sm:inline" />
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-64">
              {links.map((p) => {
                const keep = p === "?painel=indicadores" || p === "";
                const filters = new URLSearchParams();
                for (const key of ["unidade", "periodo"]) {
                  const value = params.get(key);
                  if (value) filters.set(key, value);
                }
                const url = p.startsWith("/compras/")
                  ? p
                  : "/estoque" + p + (keep && filters.size ? (p ? "&" : "?") + filters : "");
                return (
                  <DropdownMenuItem key={p} asChild>
                    <Link aria-current={p === matching ? "page" : undefined} href={url}>
                      {names[p]}
                    </Link>
                  </DropdownMenuItem>
                );
              })}
              {name === "Configurações" && pathname === "/estoque" && (
                <DropdownMenuItem onSelect={view.toggle}>Usar visão clássica</DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      })}
    </nav>
  );
}
