"use client";
import { useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, SupplyError, useCommerce } from "@/features/sales/shared";

/** Desativar tira a empresa das vendas novas; reativar devolve. Os contratos não mudam em nenhum dos dois. */
export function CompanyStatusDialog({
  company: c,
  onClose,
  onDone,
  onConflict,
}: {
  company: Pick<C.ClientCompany, "id" | "corporateName" | "status" | "version">;
  onClose: () => void;
  onDone: (message: string) => void;
  onConflict?: () => void;
}) {
  const { companies } = useCommerce();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const active = c.status === "active";
  return (
    <Modal title={active ? "Desativar empresa" : "Reativar empresa"} description={c.corporateName} onClose={onClose}>
      <SupplyError error={error} reload={onConflict} />
      <p className="text-sm">
        {active
          ? "A empresa sai das vendas novas e o histórico continua. Os contratos não são encerrados: encerre cada um, se for o caso. Dá para reativar depois."
          : "A empresa volta a aparecer nas vendas novas. Os contratos continuam na situação em que estão."}
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="outline" onClick={onClose}>
          Voltar
        </Button>
        <Button
          variant={active ? "destructive" : "default"}
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setError(undefined);
            try {
              await companies[active ? "deactivateCompany" : "reactivateCompany"](c.id, { version: c.version });
              onDone(active ? "Empresa desativada." : "Empresa reativada.");
            } catch (failure) {
              setError(failure);
              setBusy(false);
            }
          }}
        >
          {active ? "Desativar" : "Reativar"}
        </Button>
      </div>
    </Modal>
  );
}
