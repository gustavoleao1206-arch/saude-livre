"use client";
import { useCallback, useState } from "react";
import { ArrowRight, PackageCheck, X } from "lucide-react";
import type { Sale } from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { LoadState, Notice, SupplyError, useCommerce } from "../shared";
import { countLabel } from "../quick-sale-model";
import { MAX_USED, readUsed, USED, withUsed } from "./doses";
import { forwardLabel, NextSteps, useForwarding } from "./forwarding";
import { useNextAttendance, useUsedDoses } from "./sale";

/** As doses já pagas deste atendimento, guardadas no endereço (só identificadores). */
export function useEditorDoses(enabled: boolean) {
  const [ids, setIds] = useState<readonly string[]>(() =>
    enabled && typeof window !== "undefined" ? readUsed(new URLSearchParams(window.location.search).get(USED)) : [],
  );
  const state = useUsedDoses(ids);
  const write = useCallback((next: readonly string[]) => {
    setIds(next);
    try {
      const { pathname, search } = window.location;
      window.history.replaceState(window.history.state, "", withUsed(pathname + search, next));
    } catch {
      // Sem histórico no navegador, a escolha vale nesta tela e pode ser refeita pela lista de doses.
    }
  }, []);
  const items = state.data ?? [];
  return {
    ids,
    items,
    state,
    people: [...new Set(items.map((d) => d.beneficiary?.personId).filter((v): v is string => !!v))],
    /** Falso quando já não cabe mais uma: quem chama não pode tirar a cobrança. */
    add: (id: string) => {
      if (ids.includes(id)) return true;
      if (ids.length >= MAX_USED) return false;
      write([...ids, id]);
      return true;
    },
    remove: (id: string) => write(ids.filter((v) => v !== id)),
  };
}
export type EditorDoses = ReturnType<typeof useEditorDoses>;

export function UsedDoses({ doses }: { doses: EditorDoses }) {
  if (!doses.ids.length) return null;
  return (
    <section aria-label="Doses já pagas neste atendimento" className="surface min-w-0 space-y-2 p-4">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <PackageCheck aria-hidden className="size-4 text-primary" />
        Doses já pagas neste atendimento
      </h2>
      {(doses.state.error || !doses.state.data) && <LoadState state={doses.state} />}
      <ul className="divide-y">
        {doses.items.map((d) => (
          <li key={d.id} className="flex items-center justify-between gap-3 py-2">
            <div className="min-w-0">
              <p className="font-medium">
                {d.vaccineName} · {d.beneficiary?.name}
              </p>
              <p className="text-xs text-muted-foreground">
                {d.package?.packageName ?? "Compra anterior"} · Sem nova cobrança
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Retirar ${d.vaccineName} de ${d.beneficiary?.name ?? "beneficiário"} deste atendimento`}
              onClick={() => doses.remove(d.id)}
            >
              <X aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      {doses.state.data && doses.items.length < doses.ids.length && (
        <p role="status" className="text-xs text-muted-foreground">
          {countLabel(
            doses.ids.length - doses.items.length,
            "dose escolhida não está mais em aberto nesta unidade.",
            "doses escolhidas não estão mais em aberto nesta unidade.",
          )}
        </p>
      )}
    </section>
  );
}

/** Só doses já pagas: não há o que cobrar nem venda a criar. O próximo passo é a sala. */
export function DosesOnly({
  doses,
  draft,
  saving,
  discarded,
}: {
  doses: EditorDoses;
  /** O salvamento automático já criou o rascunho com a cobrança que saiu: ele não pode sobrar na fila. */
  draft?: Pick<Sale, "id" | "version">;
  saving: boolean;
  discarded: () => void;
}) {
  const { sales } = useCommerce();
  const next = useNextAttendance();
  const forwarding = useForwarding(doses.items.map((right) => ({ right, used: true, unpaid: false })));
  const { ready, busy, forward, people, visits } = forwarding;
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<unknown>();
  const owing = !!visits.data && people.some((p) => p.doses.some((d) => d.unpaid));
  async function discard() {
    if (!draft || removing) return;
    setRemoving(true);
    setError(undefined);
    try {
      await sales.discard(draft.id, { version: draft.version });
      discarded();
    } catch (e) {
      setError(e);
    } finally {
      setRemoving(false);
    }
  }
  if (draft || saving)
    return (
      <aside aria-label="Resumo do atendimento" className="surface min-w-0 space-y-3 p-4 lg:sticky lg:top-24">
        <h2 className="text-base font-semibold">Nenhum item a cobrar</h2>
        <Notice>
          O rascunho desta venda ainda guarda a cobrança que saiu. Exclua o rascunho para seguir só com as doses
          escolhidas, ou busque outro item para vender.
        </Notice>
        <SupplyError error={error} />
        <Button type="button" className="w-full" loading={removing || saving} onClick={() => void discard()}>
          Excluir o rascunho e continuar
        </Button>
      </aside>
    );
  return (
    <aside aria-label="Resumo do atendimento" className="min-w-0 space-y-4 lg:sticky lg:top-24">
      <div className="surface space-y-3 p-4">
        <h2 className="text-base font-semibold">{owing ? "Confira o pagamento" : "Nada a cobrar"}</h2>
        <p>
          {owing
            ? "Há dose sem pagamento confirmado. Resolva a venda dela antes de encaminhar esta pessoa."
            : "As doses escolhidas já estão pagas. Para vender algo mais, busque o item ao lado."}
        </p>
        <SupplyError error={doses.state.error} reload={doses.state.reload} />
        {ready.length > 0 && (
          <Button type="button" className="w-full" loading={!!busy} onClick={() => forward(ready)}>
            {forwardLabel(ready.length)}
          </Button>
        )}
        <Button type="button" className="w-full" variant={ready.length ? "ghost" : "default"} onClick={next}>
          Próximo atendimento
          <ArrowRight aria-hidden />
        </Button>
      </div>
      <NextSteps forwarding={forwarding} />
    </aside>
  );
}
