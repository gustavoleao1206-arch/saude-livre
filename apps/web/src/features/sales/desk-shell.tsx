"use client";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Building2,
  CircleDot,
  Plus,
  ArrowLeftRight,
  Wallet,
  LayoutList,
  BadgeCheck,
  ChartNoAxesColumn,
  Tags,
} from "lucide-react";
import { CASH_SESSION_STATUS_LABELS, type CashSessionMine } from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createCashData } from "@/features/cash/data";
import { Button } from "@/components/ui/button";
import { useDeskView } from "./rollout";

type State = { mine: CashSessionMine | null; registers: number; free: boolean } | "loading" | "restricted" | "error";
const Till = createContext<State>("restricted");
export function useTill() {
  return useContext(Till);
}
export function canReceive(till: State) {
  return typeof till === "object" && till.mine?.status === "open" && !till.mine.dayOver;
}
const tabs = [
  ["/vendas", "Balcão", LayoutList],
  ["/vendas/aprovacoes", "Aprovações", BadgeCheck],
  ["/vendas/relatorios", "Relatórios", ChartNoAxesColumn],
  ["/vendas/precos", "Preços e serviços", Tags],
] as const;

export function DeskShell({
  children,
  title,
  consult = false,
}: {
  children: ReactNode;
  title: string;
  /**
   * (ADR-0062) Consulta de preços: a unidade em destaque, a venda e o caixa com menos peso e um aviso só, quando falta
   * cadastrar o caixa. Os bloqueios do recebimento não mudam: esta tela não recebe.
   */
  consult?: boolean;
}) {
  const s = useSession(),
    unitId = s.activeUnitId,
    path = usePathname(),
    { toggle } = useDeskView();
  const cash = useMemo(() => createCashData(s), [s]);
  const canOperate = s.permissions.includes("sales.cash.operate");
  const [till, setTill] = useState<State>(canOperate ? "loading" : "restricted");
  useEffect(() => {
    if (!canOperate) return;
    let seq = 0;
    const refresh = async () => {
      if (document.hidden) return;
      const current = ++seq;
      try {
        const { session: mine } = await cash.current({ unitId });
        const registers = mine ? [] : (await cash.options({ unitId })).registers;
        if (current === seq) setTill({ mine, registers: registers.length, free: registers.some((r) => !r.busy) });
      } catch {
        if (current === seq) setTill("error");
      }
    };
    const refreshNow = () => {
      void refresh();
    };
    refreshNow();
    const timer = setInterval(refreshNow, 30000);
    window.addEventListener("focus", refreshNow);
    document.addEventListener("visibilitychange", refreshNow);
    window.addEventListener("cash-session-changed", refreshNow);
    return () => {
      seq++;
      clearInterval(timer);
      window.removeEventListener("focus", refreshNow);
      document.removeEventListener("visibilitychange", refreshNow);
      window.removeEventListener("cash-session-changed", refreshNow);
    };
  }, [canOperate, unitId, cash]);
  const opened = canReceive(till);
  const noRegister = typeof till === "object" && !till.mine && !till.registers;
  const state =
    typeof till === "string"
      ? { restricted: "Caixa restrito", loading: "Consultando caixa…", error: "Caixa sem conexão" }[till]
      : till.mine
        ? till.mine.register.name +
          " · " +
          (till.mine.dayOver ? "Dia encerrado" : opened ? "Aberto" : CASH_SESSION_STATUS_LABELS[till.mine.status])
        : noRegister
          ? "Sem caixa cadastrado"
          : till.free
            ? "Caixa fechado"
            : "Caixas ocupados";
  const maySetup = s.networkPermissions.includes("finance.settings.manage") && s.permissions.includes("finance.read");
  const sales = s.permissions.includes("sales.read");
  const onDesk = path === "/vendas";
  const onCash = path === "/caixa";
  return (
    <Till.Provider value={till}>
      <div className="min-w-0 space-y-4 [overflow-wrap:anywhere] [&_button]:max-w-full [&_button]:whitespace-normal">
        <header className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2.5">
          <div className={consult ? "flex flex-wrap items-center gap-x-3 gap-y-1.5" : undefined}>
            <h1 className="text-2xl font-semibold tracking-tight">{onDesk ? "Vendas" : title}</h1>
            <div
              className={`${consult ? "" : "mt-1.5 "}flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground`}
            >
              <span
                className={
                  consult
                    ? "inline-flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-sm font-semibold text-foreground"
                    : "inline-flex items-center gap-1.5 font-medium text-foreground"
                }
              >
                <Building2 className={consult ? "size-4" : "size-3.5"} aria-hidden />
                {consult && <span className="sr-only">Unidade ativa: </span>}
                <span>{s.units.find((u) => u.id === unitId)?.name}</span>
              </span>
              {!(consult && noRegister) && (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 font-medium ${opened ? "bg-emerald-500/10 text-emerald-800 dark:text-emerald-300" : "bg-muted text-foreground"}`}
                  role="status"
                >
                  <CircleDot aria-hidden className="size-3" />
                  {state}
                </span>
              )}
              {!consult && <span>{s.user.name}</span>}
            </div>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            {onCash && sales && (
              <Button asChild variant="outline" className="min-h-10 px-3 text-xs">
                <Link href="/vendas" prefetch={false}>
                  <LayoutList aria-hidden />
                  Balcão de vendas
                </Link>
              </Button>
            )}
            {canOperate && !onCash && (
              <Button asChild variant="outline" className="min-h-10 px-3 text-xs">
                <Link href="/caixa" prefetch={false}>
                  <Wallet aria-hidden />
                  Frente de caixa
                </Link>
              </Button>
            )}
            {canOperate && (onDesk || onCash) && (
              <Button asChild variant="outline" className="min-h-10 whitespace-normal px-2 text-xs sm:px-3">
                <Link href="/vendas/outra-unidade" aria-label="Receber venda de outra unidade" prefetch={false}>
                  <ArrowLeftRight aria-hidden />
                  <span className="sm:hidden">Outra unidade</span>
                  <span className="hidden sm:inline">Receber venda de outra unidade</span>
                </Link>
              </Button>
            )}
            {s.permissions.includes("sales.write") && path !== "/vendas/nova" && !path.endsWith("/editar") && (
              <Button
                asChild
                variant={consult ? "outline" : "default"}
                className={
                  consult
                    ? "min-h-10 px-3 text-xs"
                    : "max-sm:-order-1 min-h-10 bg-[#122e52] px-4 text-white hover:bg-[#224a77] dark:bg-primary dark:text-primary-foreground"
                }
              >
                <Link prefetch={false} href="/vendas/nova">
                  <Plus aria-hidden />
                  Nova venda
                </Link>
              </Button>
            )}
          </div>
        </header>
        {!onCash && (
          <nav aria-label="Vendas" className="flex flex-wrap gap-x-1 border-b text-[13px]">
            {tabs
              .filter(([href]) =>
                href === "/vendas/aprovacoes"
                  ? s.permissions.some((p) => p === "sales.approve" || p === "finance.read" || p === "finance.write")
                  : sales,
              )
              .map(([href, label, Icon]) => (
                <Link
                  key={href}
                  href={href}
                  prefetch={false}
                  aria-current={path === href ? "page" : undefined}
                  className="inline-flex min-h-10 items-center gap-1.5 rounded-t-md border-b-2 border-transparent px-2 text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:border-primary aria-[current=page]:font-semibold aria-[current=page]:text-foreground sm:px-3"
                >
                  <Icon aria-hidden className="size-4" />
                  {label}
                </Link>
              ))}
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
        )}
        {canOperate && !opened && till !== "loading" && !onCash && (!consult || noRegister) && (
          <aside
            className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/40 px-3 text-xs ${consult ? "py-1.5" : "py-2"}`}
          >
            <Wallet className="size-4" aria-hidden />
            <span>
              {noRegister
                ? "O Financeiro precisa cadastrar um caixa para a unidade."
                : till === "error"
                  ? "Não foi possível verificar a sessão."
                  : typeof till === "object" && till.mine
                    ? "Confira a sessão antes de receber."
                    : "Você pode preparar vendas. Para receber, abra um caixa."}
            </span>
            {noRegister ? (
              maySetup && (
                <Link href="/financeiro/contas" className="font-semibold underline">
                  Cadastrar caixa
                </Link>
              )
            ) : (
              <Link className="font-semibold underline" href="/caixa">
                {typeof till === "object" && !till.mine && till.free ? "Abrir caixa" : "Ver meu caixa"}
              </Link>
            )}
          </aside>
        )}
        {children}
      </div>
    </Till.Provider>
  );
}
