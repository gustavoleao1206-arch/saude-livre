"use client";
import Link from "next/link";
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { CalendarDays, ChevronDown, History, Info, MapPin } from "lucide-react";
import * as C from "@sl/contracts";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session/session-provider";
import { allowedViews, type ViewInfo } from "../center/areas";
import type { CenterFrameProps } from "../center/frame";
import { useCenterView } from "../center/rollout";
import { longDay } from "../center/shared";
import { type CenterView, useCenterScope, useCenterUrl, validId, viewHref } from "../center/url";
import { PendingWrites } from "./recovery";
import { useRoomView } from "./rollout";
import styles from "./room.module.css";

/** A moldura da Central nova: um cabeçalho curto, as sete áreas e o que a pessoa está vendo agora. */
export function RoomFrame({ view, action, agenda = true, children }: CenterFrameProps) {
  const s = useSession();
  const scope = useCenterScope();
  const center = useCenterView();
  const room = useRoomView();
  const { params, update } = useCenterUrl();
  const area = allowedViews(s.permissions).find((v) => v.id === view)!;
  const today = C.localDateTimeOf(new Date(), scope.timezone).date;
  const leave = (toggle: () => void) => () => {
    // A consulta de outra unidade e o atendimento aberto só existem aqui.
    update({ escopo: scope.other ? null : params.get("escopo"), atendimento: null, etapa: null });
    toggle();
  };
  return (
    <div className={cn(styles.room, "min-w-0 space-y-3")}>
      <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="text-xl leading-7 font-bold tracking-tight sm:text-2xl sm:leading-8">Central de Vacinação</h1>
          <p className="text-sm text-muted-foreground">
            <span className="font-semibold text-foreground">{area.label}</span> · {longDay(today)}
            {!scope.many && ` · ${scope.activeName}`}
          </p>
        </div>
        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 max-sm:w-full print:hidden">
          {scope.many && <ScopeChoice />}
          {agenda && s.permissions.includes("appointments.read") && (
            <Button asChild variant="outline" className="bg-card">
              <Link href="/agendamentos">
                <CalendarDays aria-hidden="true" />
                Ver agenda
              </Link>
            </Button>
          )}
          {action}
        </div>
      </header>
      <Areas view={view} views={allowedViews(s.permissions)} />
      {scope.all && view !== "visao" && (
        <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg bg-info-soft px-3 py-2 text-sm text-info">
          <span className="flex min-w-0 gap-2">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              Consulta de {scope.network ? "todas as unidades" : scope.label}. Para iniciar ou registrar, o sistema pede
              a unidade em que a dose vai ser aplicada.
            </span>
          </span>
          <button
            type="button"
            onClick={() => scope.setScope(null)}
            className="min-h-6 font-semibold underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Voltar a {scope.activeName}
          </button>
        </p>
      )}
      <PendingWrites skip={validId(params.get("entitlementId"))} />
      {children}
      <p className="flex flex-wrap items-center gap-x-4 border-t pt-2 text-xs text-muted-foreground print:hidden">
        <span className="inline-flex min-h-6 items-center gap-1.5">
          <History className="size-3.5" aria-hidden="true" />
          Prefere as telas de antes? Os dados são os mesmos.
        </span>
        {[
          ["Usar a Central anterior", room.toggle] as const,
          ["Usar a tela anterior de Aplicações", center.toggle] as const,
        ].map(([label, toggle]) => (
          <button
            key={label}
            type="button"
            onClick={leave(toggle)}
            className="min-h-6 rounded-sm font-medium underline decoration-border underline-offset-4 outline-none hover:text-foreground hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring"
          >
            {label}
          </button>
        ))}
      </p>
    </div>
  );
}

const GAP = 8;
/**
 * As áreas, com ícone e nome. O que não cabe na largura útil vai para "Mais", e a área de agora fica sempre à vista; no
 * celular, uma lista de escolha que diz onde a pessoa está.
 */
function Areas({ view, views }: { view: CenterView; views: readonly ViewInfo[] }) {
  const { go } = useCenterUrl();
  const nav = useRef<HTMLElement>(null);
  const ruler = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState<number>();
  useLayoutEffect(() => {
    const measure = () => {
      const width = nav.current?.clientWidth ?? 0;
      const sizes = [...(ruler.current?.children ?? [])].map((c) => (c as HTMLElement).offsetWidth);
      // Sem medida (testes de componente), todas ficam à vista.
      if (!width || !sizes.some(Boolean)) return setFit(undefined);
      const more = sizes.pop()!;
      const total = sizes.reduce((sum, w) => sum + w + GAP, 0);
      if (total <= width) return setFit(undefined);
      const current = views.findIndex((v) => v.id === view);
      let room = width - more - GAP - (sizes[current]! + GAP);
      let n = 1;
      for (const [i, w] of sizes.entries()) {
        if (i === current) continue;
        if (room < w + GAP) break;
        room -= w + GAP;
        n += 1;
      }
      setFit(n);
    };
    measure();
    if (typeof ResizeObserver === "undefined" || !nav.current) return;
    const watch = new ResizeObserver(measure);
    watch.observe(nav.current);
    return () => watch.disconnect();
  }, [view, views]);
  const others = views.filter((v) => v.id !== view);
  const shown = fit === undefined ? views : views.filter((v) => v.id === view || others.indexOf(v) < fit - 1);
  const hidden = views.filter((v) => !shown.includes(v));
  const compact = fit !== undefined && fit < 3;
  const open = (id: CenterView) => (event: MouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    if (id !== view) go(id);
  };
  const tab = "-mb-px inline-flex h-11 items-center gap-1.5 border-b-2 px-2 text-sm font-medium whitespace-nowrap";
  return (
    <nav ref={nav} aria-label="Áreas da Central de Vacinação" className="relative min-w-0 print:hidden">
      {/* A régua: as mesmas abas, fora da vista e da leitura, para medir o que cabe. */}
      <ul ref={ruler} aria-hidden="true" className={styles.ruler}>
        {views.map((v) => (
          <li key={v.id} className={tab}>
            <v.icon className="size-4 shrink-0" />
            {v.label}
          </li>
        ))}
        <li className={tab}>
          Mais <ChevronDown className="size-4" />
        </li>
      </ul>
      {compact ? (
        <label className="flex h-11 items-center gap-2 rounded-lg border border-input bg-card px-3 text-sm focus-within:ring-2 focus-within:ring-ring">
          <span className="shrink-0 text-muted-foreground">Área</span>
          <select
            value={view}
            onChange={(e) => go(e.target.value as CenterView)}
            className="h-full w-full min-w-0 bg-transparent font-semibold outline-none [&>option]:bg-card"
          >
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <ul className="flex gap-x-2 border-b">
          {shown.map((v) => (
            <li key={v.id}>
              <Link
                href={viewHref(v.id)}
                prefetch={false}
                aria-current={v.id === view ? "page" : undefined}
                onClick={open(v.id)}
                className={cn(
                  tab,
                  "outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  v.id === view
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                <v.icon className="size-4 shrink-0" aria-hidden="true" />
                {v.label}
              </Link>
            </li>
          ))}
          {hidden.length > 0 && (
            <li>
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={cn(
                    tab,
                    "border-transparent text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  Mais <span className="sr-only">áreas da Central</span>
                  <ChevronDown className="size-4" aria-hidden="true" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-64">
                  {hidden.map((v) => (
                    <DropdownMenuItem key={v.id} className="min-h-11 gap-2 px-2" onSelect={() => go(v.id)}>
                      <v.icon aria-hidden="true" />
                      {v.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          )}
        </ul>
      )}
    </nav>
  );
}

/** A unidade de execução ou uma consulta mais ampla. Trocar a unidade de execução continua no alto do menu. */
export function ScopeChoice() {
  const s = useSession();
  const scope = useCenterScope();
  return (
    <label className="flex h-10 max-w-full min-w-0 items-center gap-2 rounded-lg max-sm:flex-1 max-sm:basis-44 border border-input bg-card pl-3 text-sm focus-within:ring-2 focus-within:ring-ring">
      <MapPin className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="sr-only">Unidade da consulta</span>
      <select
        value={scope.network ? "rede" : (scope.other?.id ?? "")}
        onChange={(e) => scope.setScope(e.target.value || null)}
        className="h-full w-full min-w-0 bg-transparent pr-2 sm:w-60 font-medium text-ellipsis outline-none [&>option]:bg-card"
      >
        <option value="">{scope.activeName}</option>
        {s.units
          .filter((u) => u.id !== s.activeUnitId)
          .map((u) => (
            <option key={u.id} value={u.id}>
              {u.name} (só consulta)
            </option>
          ))}
        <option value="rede">Todas as unidades (só consulta)</option>
      </select>
    </label>
  );
}
