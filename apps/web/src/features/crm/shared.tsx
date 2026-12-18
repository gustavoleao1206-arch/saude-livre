"use client";
import Link from "next/link";
import { GROUPS } from "@/config/navigation";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { PageHeader } from "@/components/ds/page-header";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/session/session-provider";
import { createPatientsData } from "@/features/patients/data";
import { SupplyError } from "@/features/purchases/shared";
import { createCrmData } from "./data";

export function useCrm() {
  const session = useSession();
  return useMemo(
    () => ({
      session,
      api: createCrmData(session),
      patients: createPatientsData(session),
      unitId: session.activeUnitId!,
      timezone: session.units.find((u) => u.id === session.activeUnitId)?.timezone ?? "America/Maceio",
    }),
    [session],
  );
}
export function CrmPage({ title, children }: { title: string; children: ReactNode }) {
  const session = useSession();
  const pathname = usePathname();
  const unit = session.units.find((u) => u.id === session.activeUnitId);
  return (
    <div className="min-w-0 space-y-6 break-words [&_button]:min-h-11 [&_button]:whitespace-normal">
      <PageHeader
        title={title}
        description={`Unidade ${unit?.name ?? "ativa"} · O sistema não envia mensagens nem faz ligações.`}
        breadcrumb={[{ label: GROUPS.commercial }, { label: "CRM" }]}
      />
      {session.permissions.includes("crm.read") && unit ? (
        <div
          key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
          className="min-w-0 space-y-6"
        >
          <nav aria-label="CRM" className="flex flex-wrap gap-2">
            {[
              ["/crm", "Lista de contatos"],
              ["/crm/historico", "Histórico"],
            ].map(([href, label]) => (
              <Link
                key={href}
                href={href!}
                prefetch={false}
                aria-current={pathname === href ? "page" : undefined}
                className="rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-muted"
              >
                {label}
              </Link>
            ))}
          </nav>
          {children}
        </div>
      ) : (
        <p role="status">Você não tem acesso ao CRM nesta unidade.</p>
      )}
    </div>
  );
}

/** Keeps page metadata and discards responses belonging to an older filter or unit. */
export function useCrmPages<T, P extends { items: T[]; nextCursor: string | null }>(
  loader: (cursor?: string) => Promise<P>,
  keyOf: (item: T) => string,
) {
  const [revision, setRevision] = useState(0);
  const identity = useMemo(() => ({ loader, revision }), [loader, revision]);
  const live = useRef<typeof identity | null>(null);
  const inFlight = useRef(false);
  const [state, setState] = useState<{ identity?: typeof identity; page?: P; error?: unknown; busy: boolean }>({
    busy: true,
  });
  useEffect(() => {
    let active = true;
    live.current = identity;
    loader().then(
      (page) => {
        if (active && live.current === identity) setState({ identity, page, busy: false });
      },
      (error: unknown) => {
        if (active && live.current === identity) setState({ identity, error, busy: false });
      },
    );
    return () => {
      active = false;
      live.current = null;
    };
  }, [identity, loader]);
  const current = state.identity === identity;
  async function more() {
    if (!current || !state.page?.nextCursor || state.busy || inFlight.current) return;
    inFlight.current = true;
    setState((s) => ({ ...s, busy: true, error: undefined }));
    try {
      const page = await loader(state.page.nextCursor);
      if (live.current === identity)
        setState((s) => ({
          identity,
          busy: false,
          page: {
            ...page,
            items: [
              ...(s.page?.items ?? []),
              ...page.items.filter((item) => !s.page?.items.some((old) => keyOf(old) === keyOf(item))),
            ],
          },
        }));
    } catch (error) {
      if (live.current === identity) setState((s) => ({ ...s, error, busy: false }));
    } finally {
      inFlight.current = false;
    }
  }
  return {
    // Mantém os gatilhos durante a recarga; uma troca de consulta/unidade descarta a página.
    page: state.identity?.loader === loader ? state.page : undefined,
    error: current ? state.error : undefined,
    busy: !current || state.busy,
    more,
    reload: useCallback(() => setRevision((v) => v + 1), []),
  };
}
export function PageState({
  state,
  empty,
}: {
  state: {
    page?: { items: unknown[]; nextCursor: string | null };
    error?: unknown;
    busy: boolean;
    more: () => void;
    reload: () => void;
  };
  empty: string;
}) {
  const status = useRef<HTMLParagraphElement>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const focusAfterMore = useRef(false);
  useEffect(() => {
    if (!state.busy && focusAfterMore.current) {
      focusAfterMore.current = false;
      (moreButton.current ?? status.current)?.focus();
    }
  }, [state.busy]);
  return (
    <>
      <SupplyError error={state.error} reload={state.reload} />
      <p
        ref={status}
        tabIndex={-1}
        role="status"
        aria-live="polite"
        className="text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        {state.busy
          ? "Carregando registros…"
          : state.page?.items.length
            ? `${state.page.items.length} registros carregados.`
            : !state.error
              ? empty
              : "Não foi possível carregar os registros."}
      </p>
      {state.page?.nextCursor && (
        <Button
          ref={moreButton}
          variant="outline"
          disabled={state.busy}
          onClick={() => {
            focusAfterMore.current = true;
            void state.more();
          }}
        >
          Carregar mais
        </Button>
      )}
    </>
  );
}
