"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowLeftRight,
  BadgeCheck,
  Building2,
  ChartNoAxesColumn,
  CircleDot,
  LayoutList,
  Plus,
  Tags,
  UserRound,
  Wallet,
} from "lucide-react";
import type { SessionContext } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { useDeskView } from "../rollout";
import { canReceive, Till, tillLabel, useTillState } from "../till";
import { OpenCashPanel } from "./open-cash";
import { TillActions, TillNotice } from "./till-actions";

const tabs = [
  ["/vendas", "Balcão", LayoutList],
  ["/caixa", "Meu caixa", Wallet],
  ["/vendas/aprovacoes", "Aprovações", BadgeCheck],
  ["/vendas/relatorios", "Relatórios", ChartNoAxesColumn],
  ["/vendas/precos", "Preços e serviços", Tags],
] as const;
function visible(href: (typeof tabs)[number][0], { permissions }: SessionContext) {
  if (href === "/caixa") return permissions.includes("sales.cash.operate");
  if (href === "/vendas/aprovacoes")
    return permissions.some((p) => p === "sales.approve" || p === "finance.read" || p === "finance.write");
  return permissions.includes("sales.read");
}

/**
 * (ADR-0063) O contexto único da venda e do caixa: a unidade, a sessão oficial, quem opera e um aviso por impedimento.
 * A situação do caixa vem da mesma consulta em todas as abas, e "Abrir caixa" não tira ninguém do atendimento.
 */
export function PdvShell({
  children,
  title,
  consult = false,
}: {
  children: ReactNode;
  title: string;
  /** (ADR-0062) Consulta de preços: só avisa do caixa quando falta cadastrar. */
  consult?: boolean;
}) {
  const s = useSession();
  const path = usePathname();
  const { toggle } = useDeskView();
  const { till, canOperate, consult: again } = useTillState(s);
  const [opening, setOpening] = useState(false);
  const actions = useMemo(() => ({ consult: again, open: () => setOpening(true) }), [again]);
  const onDesk = path === "/vendas";
  const exact = tabs.some(([href]) => href === path);
  const editing = path === "/vendas/nova" || path.endsWith("/editar");
  // Na tela da venda, o aviso fica junto do recebimento. Nas outras abas, o caixa não impede nada.
  const missing = typeof till === "object" && !till.mine && !till.registers;
  const notice = consult ? missing : onDesk || editing || path === "/vendas/outra-unidade";
  return (
    <Till.Provider value={till}>
      <TillActions.Provider value={actions}>
        <div className="min-w-0 space-y-3 [overflow-wrap:anywhere] [&_button]:max-w-full [&_button]:whitespace-normal">
          <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2">
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
              <h1 className="text-xl font-semibold tracking-tight">{onDesk ? "Vendas e Caixa" : title}</h1>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="inline-flex items-center gap-1.5 font-semibold text-foreground">
                  <Building2 className="size-3.5" aria-hidden />
                  <span className="sr-only">Unidade ativa: </span>
                  {s.units.find((u) => u.id === s.activeUnitId)?.name}
                </span>
                <span
                  role="status"
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium ${canReceive(till) ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted text-foreground"}`}
                >
                  <CircleDot aria-hidden className="size-3" />
                  {tillLabel(till)}
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <UserRound className="size-3.5" aria-hidden />
                  {s.user.name}
                </span>
              </div>
            </div>
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              {canOperate && path !== "/vendas/outra-unidade" && !consult && (
                <Button asChild variant="ghost" className="min-h-10 px-3 text-xs">
                  <Link href="/vendas/outra-unidade" prefetch={false}>
                    <ArrowLeftRight aria-hidden />
                    Receber de outra unidade
                  </Link>
                </Button>
              )}
              {s.permissions.includes("sales.write") && !editing && (
                <Button
                  asChild
                  className="min-h-10 bg-[#122e52] px-4 text-white hover:bg-[#224a77] max-sm:-order-1 dark:bg-primary dark:text-primary-foreground"
                >
                  <Link prefetch={false} href="/vendas/nova">
                    <Plus aria-hidden />
                    Nova venda
                  </Link>
                </Button>
              )}
            </div>
          </header>
          <nav aria-label="Vendas e Caixa" className="flex flex-wrap gap-x-1 border-b text-[13px]">
            {tabs
              .filter(([href]) => visible(href, s))
              .map(([href, label, Icon]) => {
                // Editor, atendimento e outra unidade são partes do balcão.
                const current = path === href ? "page" : href === "/vendas" && !exact ? "true" : undefined;
                return (
                  <Link
                    key={href}
                    href={href}
                    prefetch={false}
                    aria-current={current}
                    className={`inline-flex min-h-10 items-center gap-1.5 rounded-t-md border-b-2 px-2 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring sm:px-3 ${current ? "border-primary font-semibold text-foreground" : "border-transparent text-muted-foreground"}`}
                  >
                    <Icon aria-hidden className="size-4" />
                    {label}
                  </Link>
                );
              })}
            {onDesk && (
              <button
                type="button"
                onClick={toggle}
                className="ms-auto min-h-9 px-2 text-xs text-muted-foreground hover:underline"
              >
                Visão clássica
              </button>
            )}
          </nav>
          {notice && <TillNotice />}
          {children}
        </div>
        {opening && <OpenCashPanel onClose={() => setOpening(false)} />}
      </TillActions.Provider>
    </Till.Provider>
  );
}
