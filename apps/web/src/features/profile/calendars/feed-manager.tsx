"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { idempotencyKey } from "@/lib/api/idempotency";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { useLoad, useAppointmentClock } from "@/features/appointments/shared";
import { CalendarLoadStatus } from "@/features/appointments/calendar/load-status";
import {
  createCalendarFeedsData,
  feedState,
  CALENDAR_FEED_STATE_LABELS,
  CALENDAR_FEED_RENEW_WARNING_DAYS,
} from "../calendar-feeds-data";

export const CALENDAR_PRIVACY_NOTICE =
  "Os horários desta unidade vão para o Google Agenda ou o Calendário da Apple, sem o nome do paciente: só 'Agendamento · Unidade', o horário e o link do detalhe no sistema, que pede login. Quem tiver o endereço vê os horários: não o compartilhe.";

/** A sessão só informa permissões da unidade ativa e de rede. Não inferir permissões das demais. */
export function calendarUnits(session: C.SessionContext) {
  return session.units.filter(
    (unit) =>
      session.networkPermissions.includes("appointments.read") ||
      (unit.id === session.activeUnitId && session.permissions.includes("appointments.read")),
  );
}

type FeedItem = C.CalendarFeed & { user?: C.CalendarFeedAdminItem["user"] };
type Action = { kind: "create" | "renew" | "revoke"; target: string; unitName: string; key: string };

export function FeedManager({ network = false }: { network?: boolean }) {
  const session = useSession();
  const api = useMemo(() => createCalendarFeedsData(session), [session]);
  const units = calendarUnits(session);
  const now = useAppointmentClock();
  const [unitId, setUnitId] = useState(
    units.find((unit) => unit.id === session.activeUnitId)?.id ?? units[0]?.id ?? "",
  );
  const state = useLoad<{ items: FeedItem[] }>(
    useCallback(() => (network ? api.networkList() : api.list()), [api, network]),
  );
  const [action, setAction] = useState<Action | null>(null);
  // O segredo existe apenas neste estado enquanto o painel está aberto. A listagem guarda só metadados.
  const [address, setAddress] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(false);
  const origin = useRef<HTMLElement | null>(null);
  const fallback = useRef<HTMLHeadingElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const addressField = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    if (address) addressField.current?.focus();
  }, [address]);
  const live = (feed: C.CalendarFeed) => ["active", "expiring"].includes(feedState(feed, now));
  const existing = state.data?.items.find((feed) => feed.unitId === unitId && live(feed));
  const rows = state.data?.items ?? [];
  const date = (value: string, id: string) =>
    new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
      timeZone: session.units.find((u) => u.id === id)?.timezone ?? "America/Maceio",
    }).format(new Date(value));
  function ask(kind: Action["kind"], target: string, unitName: string) {
    origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setError("");
    setNotice("");
    setAction({ kind, target, unitName, key: idempotencyKey() });
  }
  function close() {
    if (lock.current) return;
    setAddress(null);
    setAction(null);
    setError("");
    setCopyStatus("");
  }
  async function confirm() {
    if (!action || lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      if (action.kind === "revoke") {
        await (network ? api.networkRevoke(action.target, action.key) : api.revoke(action.target, action.key));
        if (!alive.current) return;
        setNotice("Link revogado.");
      } else {
        const result =
          action.kind === "create"
            ? await api.create(action.target, action.key)
            : await api.renew(action.target, action.key);
        if (!alive.current) return;
        setAddress(result.url);
      }
      setAction(null);
      state.reload();
    } catch {
      // Não apresentar detalhes arbitrários de erros de uma operação que devolve um segredo.
      if (alive.current) setError("Não foi possível concluir o pedido. Tente de novo.");
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  async function copy() {
    if (!address) return;
    try {
      await navigator.clipboard.writeText(address);
      if (alive.current) setCopyStatus("Endereço copiado.");
    } catch {
      if (alive.current) setCopyStatus("Não foi possível copiar. Selecione e copie o endereço acima.");
    }
  }
  const title =
    action?.kind === "create"
      ? "Gerar link de assinatura"
      : action?.kind === "renew"
        ? "Renovar link de assinatura?"
        : "Revogar link de assinatura?";
  return (
    <section aria-label={network ? "Links da rede" : "Calendários"} className="surface min-w-0 space-y-5 p-5 sm:p-6">
      <h2
        ref={fallback}
        tabIndex={-1}
        className="text-lg font-semibold focus-visible:outline-2 focus-visible:outline-ring"
      >
        {network ? "Links da rede" : "Calendários"}
      </h2>
      {!network && (
        <>
          <p className="text-sm text-muted-foreground">
            Assine os horários da unidade no seu calendário. O link vale {C.CALENDAR_FEED_VALID_DAYS} dias. A renovação
            é indicada nos últimos {CALENDAR_FEED_RENEW_WARNING_DAYS} dias.
          </p>
          <p className="text-sm text-muted-foreground">
            O Google pode levar horas para atualizar; na Apple, o intervalo depende da configuração. A agenda oficial
            continua sendo a do sistema.
          </p>
          <div className="flex flex-wrap items-end gap-3">
            <label className="grid min-w-0 gap-2 text-sm font-medium">
              Unidade
              <select
                value={unitId}
                onChange={(event) => setUnitId(event.target.value)}
                className="min-h-10 max-w-full rounded-md border bg-background px-3 focus-visible:outline-2 focus-visible:outline-ring"
              >
                {units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name}
                  </option>
                ))}
              </select>
            </label>
            <Button
              disabled={!unitId || state.loading || !!state.error}
              onClick={() =>
                ask(
                  existing ? "renew" : "create",
                  existing?.id ?? unitId,
                  units.find((u) => u.id === unitId)?.name ?? "Unidade",
                )
              }
            >
              {existing ? "Renovar" : "Gerar link de assinatura"}
            </Button>
          </div>
          {existing && (
            <p className="text-sm">Esta unidade já tem um link em vigor. Renove para obter outro endereço.</p>
          )}
          {!session.networkPermissions.includes("appointments.read") && session.units.length > 1 && (
            <p className="text-sm text-muted-foreground">
              Para conferir o acesso em outra unidade, selecione-a no seletor de unidade do sistema.
            </p>
          )}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      <CalendarLoadStatus {...state} />
      {state.data &&
        !state.loading &&
        !state.error &&
        (rows.length === 0 ? (
          <p>{network ? "Nenhum link em vigor" : "Nenhum link de assinatura"}</p>
        ) : (
          <>
            {!rows.some(live) && <p>Nenhum link em vigor</p>}
            <table className="block w-full text-left text-sm lg:table lg:table-fixed">
              <caption className="sr-only">
                {network ? "Calendários assinados da rede" : "Seus links de assinatura"}
              </caption>
              <thead className="sr-only lg:not-sr-only lg:table-header-group">
                <tr>
                  {[
                    ...(network ? ["Pessoa"] : []),
                    "Unidade",
                    "Criação",
                    "Validade",
                    "Situação",
                    "Última busca do calendário",
                    "Contagem de buscas",
                    "Ações",
                  ].map((label) => (
                    <th scope="col" key={label} className="p-2 font-medium">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="block divide-y lg:table-row-group">
                {rows.map((feed) => {
                  const status = feedState(feed, now);
                  const values = [
                    ...(network ? [["Pessoa", feed.user?.name ?? "Pessoa não informada"]] : []),
                    ["Unidade", feed.unitName],
                    ["Criação", date(feed.createdAt, feed.unitId)],
                    ["Validade", date(feed.expiresAt, feed.unitId)],
                    ["Situação", CALENDAR_FEED_STATE_LABELS[status]],
                    [
                      "Última busca do calendário",
                      feed.lastFetchedAt ? date(feed.lastFetchedAt, feed.unitId) : "Ainda não buscado",
                    ],
                    ["Contagem de buscas", new Intl.NumberFormat("pt-BR").format(feed.fetchCount)],
                  ];
                  const canRenew = units.some((unit) => unit.id === feed.unitId) && !network;
                  return (
                    <tr key={feed.id} className="grid min-w-0 gap-2 py-4 sm:grid-cols-2 lg:table-row">
                      {values.map(([label, value]) => (
                        <td key={label} className="min-w-0 break-words p-2 align-top">
                          <span className="block text-xs text-muted-foreground lg:hidden">{label}</span>
                          {value}
                          {label === "Situação" && status === "expiring" && (
                            <span className="block">Renove para continuar recebendo os horários.</span>
                          )}
                        </td>
                      ))}
                      <td className="p-2 align-top">
                        <div
                          role="group"
                          aria-label={`Ações de ${feed.user?.name ? `${feed.user.name} · ` : ""}${feed.unitName}`}
                          className="flex flex-wrap gap-2"
                        >
                          {canRenew && status !== "revoked" && (
                            <Button variant="outline" onClick={() => ask("renew", feed.id, feed.unitName)}>
                              Renovar
                            </Button>
                          )}
                          {live(feed) && (
                            <Button variant="outline" onClick={() => ask("revoke", feed.id, feed.unitName)}>
                              Revogar
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </>
        ))}
      <Dialog
        open={!!action || !!address}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent
          className="max-h-[85dvh] overflow-y-auto sm:max-w-xl"
          showCloseButton={!busy}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancel.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (origin.current?.isConnected ? origin.current : fallback.current)?.focus();
          }}
        >
          {address ? (
            <>
              <DialogTitle>Seu link de assinatura</DialogTitle>
              <DialogDescription>Este endereço não aparece de novo. Se perder, gere outro.</DialogDescription>
              <label className="grid gap-2 font-medium">
                Endereço de assinatura
                <textarea
                  ref={addressField}
                  readOnly
                  value={address}
                  rows={3}
                  className="w-full resize-none break-all rounded-md border p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring"
                  onFocus={(event) => event.target.select()}
                />
              </label>
              <Button onClick={() => void copy()}>Copiar</Button>
              {copyStatus && <p role="status">{copyStatus}</p>}
              <p>
                <strong>Google Agenda:</strong> Outras agendas → + → Do URL, colar o endereço.
              </p>
              <p>
                <strong>Calendário da Apple:</strong> Arquivo → Nova Assinatura de Calendário no Mac, ou Ajustes →
                Calendário → Contas → Adicionar Conta → Outra → Adicionar Calendário Assinado no iPhone (nas versões
                novas do iOS, Ajustes → Apps → Calendário).
              </p>
              <p>
                Ao renovar, substitua o endereço no calendário assinado. Quem tiver o endereço vê os horários: não o
                compartilhe.
              </p>
              <DialogFooter>
                <Button onClick={close}>Fechar painel</Button>
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {action?.kind === "revoke"
                  ? network
                    ? "A pessoa deixa de receber os horários no calendário dela"
                    : "O calendário assinado para de receber os horários."
                  : CALENDAR_PRIVACY_NOTICE}
              </DialogDescription>
              <p className="font-medium">{action?.unitName}</p>
              {action?.kind === "renew" && (
                <p>
                  O link atual deixa de valer. O novo endereço aparece uma única vez; atualize a assinatura no Google
                  Agenda ou no Calendário da Apple.
                </p>
              )}
              {error && <p role="alert">{error}</p>}
              <DialogFooter>
                <Button ref={cancel} variant="outline" disabled={busy} onClick={close}>
                  Cancelar
                </Button>
                <Button
                  variant={action?.kind === "revoke" ? "destructive" : "default"}
                  loading={busy}
                  onClick={() => void confirm()}
                >
                  {error ? "Tentar de novo" : "Confirmar"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
