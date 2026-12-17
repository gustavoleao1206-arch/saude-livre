"use client";
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  CalendarClock,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  ClipboardCheck,
  Search,
  RefreshCw,
  X,
  type LucideIcon,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { date, dateTime } from "@/features/applications/shared";
import { LoadState, useCommerce, useDebounced, useLoad } from "@/features/sales/shared";
import { PackagesPage } from "./shared";
import { packageJourneys } from "./journey-data";
import { progressText } from "./journey-model";
import { JourneyDetail } from "./journey-detail";

type Filter = NonNullable<C.PackageJourneyRequest["filter"]>;
const tabs: { key: Filter; label: string; icon?: LucideIcon }[] = [
  { key: "all", label: "Todos" },
  { key: "today", label: "Hoje", icon: CalendarClock },
  { key: "unscheduled", label: "Sem agendamento", icon: ClipboardCheck },
  { key: "due", label: "Prazo próximo", icon: CalendarClock },
  { key: "expired", label: "Vencidos", icon: CircleAlert },
  { key: "completed", label: "Concluídos" },
];
const help: Record<Filter, string> = {
  all: "Vendas da unidade ativa. A contagem de doses aplicadas considera apenas aplicações confirmadas.",
  today: "Com pelo menos uma dose agendada para hoje, no fuso da unidade.",
  unscheduled: "Com pelo menos uma dose válida que ainda precisa de agendamento.",
  due: "Com saldo a utilizar e prazo de uso até " + C.PACKAGE_JOURNEY_NEAR_DAYS + " dias a partir de hoje.",
  expired: "Com doses vencidas que precisam de conferência. O vencimento não gera devolução automática.",
  completed: "Todas as doses contratadas têm aplicação confirmada.",
};

export function PackageJourneyPage() {
  return (
    <PackagesPage title="Pacotes vendidos" sold>
      <Queue />
    </PackagesPage>
  );
}

function Queue() {
  const { session, can } = useCommerce();
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [offset, setOffset] = useState(0);
  const [open, setOpen] = useState(false);
  const search = useDebounced(text.trim());
  const state = useLoad(
    useCallback(
      () => packageJourneys(session, { text: search || undefined, filter, offset }),
      [session, search, filter, offset],
    ),
  );
  const busy = state.loading || search !== text.trim();
  const data = state.error || search !== text.trim() ? undefined : state.data;
  const { reload } = state;
  useEffect(() => {
    if (open) return;
    const refresh = () => {
      if (!document.hidden) reload();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [open, reload]);
  function apply(value: Filter) {
    setFilter(value);
    setOffset(0);
  }
  function clear() {
    setText("");
    apply("all");
  }
  const filtered = !!text || filter !== "all" || offset > 0;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[min(18rem,100%)] flex-1">
          <Search aria-hidden className="absolute start-3 top-3 size-4 text-muted-foreground" />
          <Input
            id="package-patient-search"
            type="search"
            autoComplete="off"
            maxLength={90}
            className="h-10 ps-9 text-sm"
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setOffset(0);
            }}
            aria-label="Buscar por paciente, responsável ou número da venda"
            placeholder="Paciente, responsável ou nº da venda"
          />
        </div>
        {can("crm.read") && (
          <Button asChild variant="outline">
            <Link prefetch={false} href="/crm?origem=pacotes">
              Retornos no CRM
            </Link>
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          aria-label="Atualizar pacotes vendidos"
          disabled={busy}
          onClick={reload}
        >
          <RefreshCw aria-hidden />
        </Button>
        {filtered && (
          <Button type="button" variant="ghost" onClick={clear}>
            <X aria-hidden />
            Limpar filtros
          </Button>
        )}
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Situação do pacote">
        {tabs.map(({ key, label, icon: Icon }) => {
          const qty = key === "all" || key === "completed" ? undefined : data?.[key];
          return (
            <Button
              key={key}
              variant={filter === key ? "default" : "outline"}
              aria-pressed={filter === key}
              onClick={() => apply(key === filter ? "all" : key)}
              className="h-10 gap-1.5 rounded-full px-3 text-xs @[900px]:text-sm"
            >
              {Icon && <Icon className="size-3.5" aria-hidden />}
              {label}
              {qty !== undefined && <span className="tabular-nums font-semibold">{qty}</span>}
            </Button>
          );
        })}
      </div>
      <p className="text-xs text-muted-foreground">{help[filter]}</p>
      <LoadState state={state} />
      {data && (
        <section
          aria-label="Lista de pacotes vendidos"
          aria-busy={busy}
          className="min-w-0 overflow-hidden rounded-xl border bg-card"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 text-sm">
            <strong aria-live="polite">{data.total === 1 ? "1 pacote" : data.total + " pacotes"}</strong>
            <span className="text-xs text-muted-foreground">
              Posição de{" "}
              {dateTime(
                data.asOf,
                session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
              )}
            </span>
          </div>
          {data.rows.length ? (
            <ul className="divide-y">
              {data.rows.map((row) => (
                <li key={row.saleItemId}>
                  <Entry row={row} select={setOpen} />
                </li>
              ))}
            </ul>
          ) : (
            <div className="space-y-3 px-5 py-9 text-center">
              <h2 className="font-semibold">
                {filtered ? "Nenhum pacote corresponde à consulta" : "Ainda não há pacotes vendidos nesta unidade"}
              </h2>
              <p className="text-sm text-muted-foreground">
                {filtered
                  ? "Confira o nome ou o número da venda e tente novamente."
                  : "As vendas confirmadas aparecerão aqui com o saldo e a próxima ação."}
              </p>
              {filtered ? (
                <Button variant="outline" onClick={clear}>
                  Ver todos
                </Button>
              ) : (
                can("packages.read") && (
                  <Button asChild variant="outline">
                    <Link href="/pacotes">Abrir catálogo</Link>
                  </Button>
                )
              )}
            </div>
          )}
          {(offset > 0 || data.total > C.PACKAGE_JOURNEY_PAGE_SIZE) && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t p-3">
              <Button
                variant="outline"
                disabled={busy || !offset}
                onClick={() => setOffset(Math.max(0, offset - C.PACKAGE_JOURNEY_PAGE_SIZE))}
              >
                <ChevronLeft aria-hidden />
                Anterior
              </Button>
              <span className="text-sm">Página {1 + Math.floor(offset / C.PACKAGE_JOURNEY_PAGE_SIZE)}</span>
              <Button
                variant="outline"
                disabled={busy || offset + C.PACKAGE_JOURNEY_PAGE_SIZE >= data.total}
                onClick={() => setOffset(offset + C.PACKAGE_JOURNEY_PAGE_SIZE)}
              >
                Próxima
                <ChevronRight aria-hidden />
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function Entry({ row, select }: { row: C.PackageJourneyRow; select: (open: boolean) => void }) {
  const { timezone } = useCommerce();
  const remaining = row.unscheduled + row.scheduled;
  return (
    <div className="grid min-w-0 items-center gap-3 p-4 text-sm @[820px]:grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)_minmax(0,0.8fr)_auto]">
      <div>
        <h2 className="font-semibold">{row.person}</h2>
        <p className="text-muted-foreground">
          {row.packageName} · Venda {row.saleNumber}
        </p>
      </div>
      <div className="space-y-1.5">
        {row.incomplete ? (
          <p className="flex items-center gap-1 font-medium">
            <CircleAlert aria-hidden className="size-4" />
            Vínculos a conferir
          </p>
        ) : (
          <>
            <p className="text-[13px]">{progressText(row)}</p>
            <progress
              aria-label={"Aplicações confirmadas de " + row.person}
              className="block h-1.5 w-full overflow-hidden rounded-full accent-primary"
              max={Math.max(1, row.contracted)}
              value={row.applied}
            />
          </>
        )}
        <p className="text-xs text-muted-foreground">
          Pagamento da venda · {C.SALE_PAYMENT_STATUS_LABELS[row.payment]}
        </p>
      </div>
      <div className="text-[13px]">
        {row.expired > 0 ? (
          <p className="inline-flex items-center gap-1 rounded bg-warning-soft px-2 py-1 font-medium text-warning">
            <CircleAlert aria-hidden className="size-3.5" />
            Prazo vencido
          </p>
        ) : row.incomplete || row.review > 0 ? (
          <p>Revisar histórico</p>
        ) : row.nextAt ? (
          <p className="font-medium">
            {row.today ? "Hoje" : "Retorno"} · {dateTime(row.nextAt, timezone)}
          </p>
        ) : remaining > 0 ? (
          <p>{remaining} a utilizar</p>
        ) : (
          <p>{row.cancelled > 0 ? "Sem saldo" : "Concluído"}</p>
        )}
        {remaining > 0 && (
          <p className="text-muted-foreground">{row.usableUntil ? "Até " + date(row.usableUntil) : "Sem prazo"}</p>
        )}
      </div>
      <Sheet onOpenChange={select}>
        <SheetTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            aria-label={"Abrir ficha de " + row.person + " · venda " + row.saleNumber}
          >
            Abrir ficha
            <ChevronRight aria-hidden />
          </Button>
        </SheetTrigger>
        <SheetContent className="gap-0 overflow-y-auto [overflow-wrap:anywhere] data-[side=right]:w-full data-[side=right]:sm:max-w-2xl motion-reduce:transition-none">
          <SheetHeader className="border-b bg-card p-5 pe-14">
            <SheetTitle className="text-xl">{row.person}</SheetTitle>
            <SheetDescription>
              {row.packageName} · Venda {row.saleNumber}
            </SheetDescription>
          </SheetHeader>
          <JourneyDetail saleItemId={row.saleItemId} />
        </SheetContent>
      </Sheet>
    </div>
  );
}
