"use client";
import { createContext, useContext, useSyncExternalStore, type ReactNode } from "react";
import { useSession } from "@/lib/session/session-provider";

const Units = createContext<readonly string[]>([]);
const changed = "official-records-matrix-changed";

/** (ADR-0075) As unidades em que o Envio ao DATASUS aparece como operação da matriz. */
export function MatrixProvider({ units, children }: { units: readonly string[]; children: ReactNode }) {
  return <Units.Provider value={units}>{children}</Units.Provider>;
}
function listen(onChange: () => void) {
  window.addEventListener(changed, onChange);
  return () => window.removeEventListener(changed, onChange);
}
/**
 * A tela da matriz na unidade ativa. Sem unidade ativa, ou com uma que o servidor não reconheceu como matriz, vale a tela
 * de sempre. A volta à tela anterior vale só nesta aba, para esta pessoa e esta unidade.
 */
export function useMatrixView() {
  const units = useContext(Units);
  const s = useSession();
  const available = !!s.activeUnitId && units.includes(s.activeUnitId);
  const key = ["official-records-matrix", s.tenant.id, s.user.id, s.activeUnitId].join(".");
  const previous = useSyncExternalStore(
    listen,
    () => {
      try {
        return sessionStorage.getItem(key) === "previous";
      } catch {
        return false;
      }
    },
    () => false,
  );
  return {
    available,
    enabled: available && !previous,
    toggle: () => {
      try {
        if (previous) sessionStorage.removeItem(key);
        else sessionStorage.setItem(key, "previous");
        window.dispatchEvent(new Event(changed));
      } catch {
        window.alert("Não foi possível salvar a preferência neste navegador.");
      }
    },
  };
}

/** Na tela anterior, o caminho de volta para a da matriz. Fora dela, nada. */
export function BackToMatrix() {
  const matrix = useMatrixView();
  if (!matrix.available || matrix.enabled) return null;
  return (
    <p className="text-sm">
      <button type="button" onClick={matrix.toggle} className="min-h-6 font-medium text-link underline">
        Voltar para a tela da matriz
      </button>
    </p>
  );
}
