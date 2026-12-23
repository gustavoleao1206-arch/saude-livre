"use client";
import { useEffect, useEffectEvent } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/features/purchases/shared";
import { dropStep, holdAddress } from "./url";

const NONE: readonly string[] = [];
/**
 * Enquanto há algo preenchido e não gravado: o "voltar" do navegador faz a mesma pergunta do "Fechar", em vez de levar
 * embora o que foi escrito; recarregar ou fechar a aba usa a pergunta do próprio navegador.
 *
 * O roteador do Next recebe o "voltar" antes desta tela e não dá para segurá-lo. Por isso a guarda deixa embaixo um passo
 * desta mesma página: o "voltar" cai nele, nada sai do lugar, e a pergunta aparece. `panels` são os parâmetros do endereço
 * que abrem o que está sendo guardado, para o passo de baixo não abrir de novo o que a pessoa decidiu largar.
 */
export function useLeaveGuard(active: boolean, ask: () => void, panels: readonly string[] = NONE) {
  const onBack = useEffectEvent(ask);
  useEffect(() => {
    if (!active) return;
    const here = window.location.href;
    const below = new URL(here);
    for (const panel of panels) below.searchParams.delete(panel);
    window.history.replaceState(null, "", below.href);
    window.history.pushState(null, "", here);
    holdAddress(new URL(here).search);
    const back = () => {
      // Um salto maior no histórico já saiu desta página: não há o que segurar.
      if (window.location.href !== below.href) return;
      window.history.pushState(null, "", here);
      onBack();
    };
    const unload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("popstate", back);
    window.addEventListener("beforeunload", unload);
    return () => {
      window.removeEventListener("popstate", back);
      window.removeEventListener("beforeunload", unload);
      holdAddress(null);
      // O passo da guarda sai do histórico, para o próximo "voltar" não parecer sem efeito.
      if (window.location.href === below.href) dropStep();
    };
  }, [active, panels]);
}

/** A pergunta antes de descartar. Depois de uma resposta perdida, não diz que nada foi gravado. */
export function LeaveQuestion({
  title,
  description,
  stay,
  leave,
  onStay,
  onLeave,
}: {
  title: string;
  description: string;
  stay: string;
  leave: string;
  onStay: () => void;
  onLeave: () => void;
}) {
  return (
    <Modal title={title} description={description} onClose={onStay}>
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" onClick={onStay}>
          {stay}
        </Button>
        <Button
          type="button"
          onClick={() => {
            onStay();
            // O que está embaixo fecha depois da pergunta: assim o foco volta ao lugar de antes, e não ao título da página.
            setTimeout(onLeave);
          }}
        >
          {leave}
        </Button>
      </div>
    </Modal>
  );
}
