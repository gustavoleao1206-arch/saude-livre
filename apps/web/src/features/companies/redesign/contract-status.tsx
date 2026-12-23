"use client";
import * as C from "@sl/contracts";
import { withConflict } from "@/features/finance/shared";
import { SupplyForm } from "@/features/sales/form-errors";
import { Field, Modal, Notice, useCommerce } from "@/features/sales/shared";

type Contract = Pick<C.CompanyContractListItem, "id" | "number" | "salesCount" | "status" | "version" | "company">;

/** Sem venda, o contrato se cancela; com venda, se encerra. Os dois pedem o motivo e ficam no histórico. */
export function CloseContractDialog({
  contract: c,
  onClose,
  onDone,
  onConflict = () => {},
}: {
  contract: Contract;
  onClose: () => void;
  onDone: (message: string) => void;
  onConflict?: () => void;
}) {
  const { companies } = useCommerce();
  const ending = c.salesCount > 0;
  return (
    <Modal
      title={ending ? "Encerrar contrato" : "Cancelar contrato"}
      description={`Contrato nº ${c.number} · ${c.company.corporateName}`}
      onClose={onClose}
    >
      <SupplyForm
        schema={C.CompanyContractReasonRequestSchema}
        defaults={{ version: c.version, reason: "" }}
        label={ending ? "Encerrar contrato" : "Cancelar contrato"}
        savedMessage=""
        onSave={async (v) => {
          await withConflict(
            companies[ending ? "endContract" : "cancelContract"](c.id, C.CompanyContractReasonRequestSchema.parse(v)),
            onConflict,
          );
          onDone(ending ? "Contrato encerrado." : "Contrato cancelado.");
        }}
      >
        <Notice>
          {ending
            ? "As doses já vendidas continuam valendo. Os preços deixam de valer para vendas novas."
            : "O contrato sai de uso e continua no histórico, com o motivo."}
        </Notice>
        <Field name="reason" label="Motivo" type="textarea" />
      </SupplyForm>
    </Modal>
  );
}

/** Ativar libera os preços nas unidades atendidas, dentro da vigência. */
export function ActivateContractDialog({
  contract: c,
  onClose,
  onDone,
  onConflict,
}: {
  contract: C.CompanyContract;
  onClose: () => void;
  onDone: (message: string) => void;
  onConflict: () => void;
}) {
  const { companies } = useCommerce();
  const items = c.priceTables[0]?.items.length ?? 0;
  return (
    <Modal
      title="Ativar contrato"
      description={`Contrato nº ${c.number} · ${c.company.corporateName}`}
      onClose={onClose}
    >
      <SupplyForm
        schema={C.VersionedRequestSchema}
        defaults={{ version: c.version }}
        label="Ativar contrato"
        savedMessage=""
        disabled={items === 0}
        onSave={async (v) => {
          await withConflict(companies.activateContract(c.id, v), onConflict);
          onDone("Contrato ativado.");
        }}
      >
        <p className="text-sm">
          {items === 0
            ? "O contrato ainda não tem preços. Edite o rascunho e inclua ao menos um."
            : `${items === 1 ? "O preço vale" : `Os ${items} preços valem`} em ${c.units.map((u) => u.name).join(" e ")}, dentro da vigência. Depois de ativado, as condições e os preços só mudam por aditivo.`}
        </p>
      </SupplyForm>
    </Modal>
  );
}
