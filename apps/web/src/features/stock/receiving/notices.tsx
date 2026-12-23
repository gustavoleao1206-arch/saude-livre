"use client";
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProblemError, problemMessage } from "@/lib/api/problem";
import { Modal } from "../shared";
import type { SaveState } from "./autosave";
import { deniedMessage, type Remote } from "./registry";

/** Sem o cadastro na tela, "sem apresentação" pode ser só a consulta que falhou: a lista diz qual é o caso. */
export function RegistryNotice({ remote, what }: { remote: Remote<unknown[]>; what: string }) {
  if (remote.status !== "error") return null;
  return (
    <Alert>
      <p>
        {remote.denied
          ? deniedMessage(what)
          : `Não foi possível carregar ${what}. O que já foi escolhido continua guardado.`}
      </p>
      {!remote.denied && (
        <Button type="button" variant="outline" size="sm" onClick={remote.reload}>
          Tentar de novo
        </Button>
      )}
    </Alert>
  );
}
export function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-warning/40 bg-warning-soft px-4 py-2.5 text-sm text-warning"
    >
      <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
      {children}
    </div>
  );
}
export function SaveNotice({ state, reload, back }: { state: SaveState; reload: () => void; back: () => void }) {
  // Recusada pela API, e não por falta de conexão: tentar de novo não resolve, e a pessoa precisa saber o motivo.
  if (state.status === "error" && state.error instanceof ProblemError && state.error.status < 500)
    return (
      <Alert>
        <p>
          A conferência não pôde ser guardada. {problemMessage(state.error)}
          {(state.error.problem.errors ?? []).slice(0, 3).map((e) => ` ${e.message.replace(/\.$/, "")}.`)}
        </p>
      </Alert>
    );
  if (state.status === "conflict")
    return (
      <Alert>
        <p>Esta conferência foi alterada em outra tela. Para não apagar aquela parte, nada mais é guardado daqui.</p>
        <Button type="button" variant="outline" size="sm" onClick={reload}>
          Abrir a versão mais nova
        </Button>
      </Alert>
    );
  if (state.status === "gone")
    return (
      <Alert>
        <p>Esta conferência já foi lançada ou descartada em outra tela.</p>
        <Button type="button" variant="outline" size="sm" onClick={back}>
          Ver as notas em conferência
        </Button>
      </Alert>
    );
  if (state.status === "taken")
    return (
      <Alert>
        <p>Esta nota já está em conferência em outra tela. O que for preenchido aqui não fica guardado.</p>
        <Button type="button" variant="outline" size="sm" onClick={back}>
          Ver as notas em conferência
        </Button>
      </Alert>
    );
  if (state.status === "received") {
    const receipt = state.error instanceof ProblemError ? state.error.problem.existingId : undefined;
    return (
      <Alert>
        <p>A nota com esta chave de acesso já deu entrada. Confira a chave ou descarte a conferência.</p>
        {receipt && (
          <Button asChild variant="outline" size="sm">
            <Link href={`/estoque/recebimentos/${receipt}`}>Ver o recebimento</Link>
          </Button>
        )}
      </Alert>
    );
  }
  return null;
}
/** A busca pelos códigos da nota falhou: a pessoa escolhe em cada item ou tenta de novo. */
export function MatchNotice({ retry }: { retry: () => void }) {
  return (
    <Alert>
      <p>Não foi possível procurar as apresentações pelos códigos da nota. Escolha em cada item ou tente de novo.</p>
      <Button type="button" variant="outline" size="sm" onClick={retry}>
        Tentar de novo
      </Button>
    </Alert>
  );
}

export function DiscardDialog({ close, discard }: { close: () => void; discard: () => Promise<void> }) {
  const [error, setError] = useState<unknown>();
  return (
    <Modal
      title="Descartar esta conferência?"
      description="O que foi preenchido se perde. O estoque não muda, e a nota pode ser enviada de novo."
      onClose={close}
    >
      {error !== undefined && (
        <p role="alert" className="text-sm text-danger">
          {problemMessage(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" onClick={close}>
          Continuar conferindo
        </Button>
        <Button
          type="button"
          variant="destructive"
          onClick={async () => {
            setError(undefined);
            try {
              await discard();
            } catch (problem) {
              setError(problem);
            }
          }}
        >
          Descartar
        </Button>
      </div>
    </Modal>
  );
}
