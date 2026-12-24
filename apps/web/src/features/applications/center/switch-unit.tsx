"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/features/purchases/shared";
import { useActiveUnit } from "@/lib/session/session-provider";
import { Note } from "./shared";
import { useCenterUrl } from "./url";

/** Registrar exige a unidade de execução: a troca é explícita, e só então a conferência abre. */
export function SwitchUnit({
  entitlementId,
  attendanceId,
  unit,
  onClose,
}: {
  entitlementId?: string;
  /** (ADR-0074) O atendimento que vai abrir na unidade dele. */
  attendanceId?: string;
  unit: { id: string; name: string };
  onClose: () => void;
}) {
  const { activeUnit, setActiveUnit } = useActiveUnit();
  const { update } = useCenterUrl();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <Modal
      title={`Trocar para ${unit.name}?`}
      description={`${attendanceId ? "Este atendimento é" : "Esta dose está na fila"} de ${unit.name}, e a sua unidade ativa é ${activeUnit.name}. O lote, o estoque e o registro são sempre da unidade em que a dose é aplicada.`}
      onClose={onClose}
    >
      {failed && (
        <div role="alert">
          <Note tone="warning">
            A unidade não foi trocada, e a dose não foi aberta. Tente de novo, ou troque a unidade no alto do menu.
          </Note>
        </div>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Continuar em {activeUnit.name}
        </Button>
        <Button
          type="button"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(false);
            // Sem a troca, a conferência abriria na unidade errada: a dose não abre.
            if (!(await setActiveUnit(unit.id))) {
              setBusy(false);
              setFailed(true);
              return;
            }
            // A troca limpa o que estava aberto; a conferência abre já na unidade certa.
            update({ entitlementId, ...(attendanceId ? { atendimento: attendanceId } : {}), escopo: null });
            onClose();
          }}
        >
          Trocar e conferir
        </Button>
      </div>
    </Modal>
  );
}
