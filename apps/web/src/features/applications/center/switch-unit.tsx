"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/features/purchases/shared";
import { useActiveUnit } from "@/lib/session/session-provider";
import { useCenterUrl } from "./url";

/** Registrar exige a unidade de execução: a troca é explícita, e só então a conferência abre. */
export function SwitchUnit({
  entitlementId,
  unit,
  onClose,
}: {
  entitlementId: string;
  unit: { id: string; name: string };
  onClose: () => void;
}) {
  const { activeUnit, setActiveUnit } = useActiveUnit();
  const { update } = useCenterUrl();
  const [busy, setBusy] = useState(false);
  return (
    <Modal
      title={`Trocar para ${unit.name}?`}
      description={`Esta dose está na fila de ${unit.name}, e a sua unidade ativa é ${activeUnit.name}. O lote, o estoque e o registro são sempre da unidade em que a dose é aplicada.`}
      onClose={onClose}
    >
      <div className="flex flex-wrap gap-3">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
          Continuar em {activeUnit.name}
        </Button>
        <Button
          type="button"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            await setActiveUnit(unit.id);
            // A troca limpa o que estava aberto; a conferência abre já na unidade certa.
            update({ entitlementId, escopo: null });
            onClose();
          }}
        >
          Trocar e conferir
        </Button>
      </div>
    </Modal>
  );
}
