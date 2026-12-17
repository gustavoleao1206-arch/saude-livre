"use client";
import { useCallback, useState } from "react";
import Link from "next/link";
import { CircleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { SupplyForm } from "@/features/sales/form-errors";
import {
  useCommerce,
  useLoad,
  allPages,
  LoadState,
  Section,
  Modal,
  Field,
  Notice,
  formatMoney,
} from "@/features/sales/shared";
import { usePackages } from "./shared";
export function overdueDose(dose: C.DoseEntitlement, now = Date.now()) {
  return (
    dose.status === "pending" &&
    !!dose.package &&
    !dose.package.expired &&
    now - Date.parse(dose.package.dueAt) > C.PACKAGE_DOSE_OVERDUE_DAYS * 86400000
  );
}
export function PackageDoses({
  doses,
  sale,
  onChange,
}: {
  doses: C.DoseEntitlement[];
  sale?: C.Sale;
  onChange?: () => void;
}) {
  const { timezone, can } = useCommerce();
  const [swap, setSwap] = useState<C.DoseEntitlement | null>(null);
  const groups = [...new Set(doses.filter((d) => d.package).map((d) => d.vaccineId))];
  return (
    <div className="space-y-4">
      {sale && !["paid", "partially_refunded"].includes(sale.paymentStatus) && (
        <div aria-live="polite">
          <Notice>A primeira dose só é aplicada com o pacote pago</Notice>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        A previsão orienta o acompanhamento. Confira o cartão de vacinas e o prazo de uso do pacote.
      </p>
      {groups.map((id) => (
        <section className="space-y-3" key={id}>
          <h4 className="font-semibold">{doses.find((d) => d.vaccineId === id)?.vaccineName}</h4>
          {doses
            .filter((d) => d.vaccineId === id && d.package)
            .map((d) => (
              <article key={d.id} className="min-w-0 space-y-2 rounded-lg border p-3">
                <p>
                  dose {d.doseIndex} de {d.package!.vaccineDoses} ·{" "}
                  {d.package!.expired ? "Vencida" : C.DOSE_ENTITLEMENT_STATUS_LABELS[d.status]}
                </p>
                <p>
                  Previsão:{" "}
                  {new Intl.DateTimeFormat("pt-BR", { timeZone: timezone }).format(new Date(d.package!.dueAt))}{" "}
                  {overdueDose(d) && (
                    <strong className="rounded bg-warning-soft px-2 py-1 text-warning">Atrasada</strong>
                  )}
                </p>
                {d.package!.expired && (
                  <p className="flex gap-2 text-warning">
                    <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                    Prazo vencido. Agendamento e aplicação bloqueados. Confira o cancelamento da dose e os valores a
                    devolver.
                  </p>
                )}
                <details>
                  <summary className="cursor-pointer rounded py-2 focus-visible:outline-2 focus-visible:outline-ring">
                    Detalhes de valores
                  </summary>
                  <p>Preço avulso na venda: {formatMoney(d.package!.listPrice)}</p>
                  <p>Parte do pacote: {formatMoney(d.package!.allocatedAmount)}</p>
                </details>
                {sale && can("sales.write") && d.status === "pending" && (
                  <Button
                    variant="outline"
                    disabled={sale.requests.some((r) => r.status === "pending")}
                    onClick={() => setSwap(d)}
                  >
                    Trocar vacina, dose {d.doseIndex} de {d.vaccineName}
                  </Button>
                )}
              </article>
            ))}
        </section>
      ))}
      {swap && sale && (
        <Modal title="Trocar vacina do pacote" onClose={() => setSwap(null)}>
          <SwapForm
            dose={swap}
            sale={sale}
            onDone={() => {
              setSwap(null);
              onChange?.();
            }}
          />
        </Modal>
      )}
    </div>
  );
}
export function SwapForm({ dose, sale, onDone }: { dose: C.DoseEntitlement; sale: C.Sale; onDone: () => void }) {
  const api = usePackages();
  const state = useLoad(useCallback(() => api.swapOptions(dose.id), [api, dose.id]));
  return (
    <>
      <Notice>
        Sem diferença de preço. Outra pessoa aprova. Para outra vacina, cancele a dose e venda a outra à parte.
      </Notice>
      <p>
        {dose.vaccineName} · dose {dose.doseIndex} de {dose.package?.vaccineDoses}
      </p>
      <LoadState state={state} />
      {state.data?.cardGroup && <p>Linha do cartão: {C.VACCINE_CARD_GROUP_LABELS[state.data.cardGroup]}</p>}
      {state.data && !state.data.items.length && (
        <Notice>
          Não há outra vacina ativa da mesma linha do cartão. Para outra vacina, cancele a dose e venda a outra à parte.
        </Notice>
      )}
      {state.data && state.data.items.length > 0 && (
        <SupplyForm
          schema={C.SalePackageSwapRequestSchema}
          defaults={{ version: sale.version, entitlementId: dose.id, vaccineId: "", reason: "" }}
          label="Pedir troca"
          onSave={async (v) => {
            await api.requestSwap(sale.id, v);
            onDone();
          }}
        >
          <Field
            name="vaccineId"
            label="Nova vacina da mesma linha"
            options={Object.fromEntries(state.data.items.map((v) => [v.vaccineId, v.vaccineName]))}
          />
          <Field name="reason" label="Motivo da troca" type="textarea" />
        </SupplyForm>
      )}
    </>
  );
}
export function PatientPackages({ personId }: { personId: string }) {
  const { can } = useCommerce();
  return can("sales.read") ? <PatientPackageList personId={personId} /> : null;
}
function PatientPackageList({ personId }: { personId: string }) {
  const { sales, unitId } = useCommerce();
  const state = useLoad(
    useCallback(
      () => allPages((cursor) => sales.entitlements({ unitId, personId, cursor, limit: 100 })),
      [sales, unitId, personId],
    ),
  );
  const doses = state.data?.filter((d) => d.package) ?? [];
  return (
    <Section title="Pacotes">
      <LoadState state={state} />
      {state.data && !doses.length && <p>Nenhum pacote nesta unidade.</p>}
      {[...new Set(doses.map((d) => d.saleItemId))].map((id) => {
        const group = doses.filter((d) => d.saleItemId === id);
        return (
          <article key={id} className="space-y-3">
            <h3 className="font-semibold">{group[0]!.package!.packageName}</h3>
            <Link className="underline" href={`/vendas/${group[0]!.saleId}`}>
              Abrir venda {group[0]!.saleNumber}
            </Link>
            <PackageDoses doses={group} />
          </article>
        );
      })}
    </Section>
  );
}

export function SwapRequestSummary({ request }: { request: C.SaleRequest }) {
  const { sales } = useCommerce();
  const state = useLoad(
    useCallback(
      () =>
        allPages((cursor) =>
          sales.entitlements({ unitId: request.unitId, saleId: request.saleId, cursor, limit: 100 }),
        ),
      [sales, request.unitId, request.saleId],
    ),
  );
  const dose = state.data?.find((d) => d.id === request.swap?.entitlementId);
  return (
    <div className="space-y-2 rounded-lg border p-3">
      <LoadState state={state} />
      <p>Troca da dose do pacote{dose && ` · dose ${dose.doseIndex} de ${dose.package?.vaccineDoses}`}</p>
      {dose?.beneficiary && <p>Beneficiário: {dose.beneficiary.name}</p>}
      <p>
        {request.swap?.fromVaccineName} → {request.swap?.toVaccineName}
      </p>
      <p>Sem diferença de preço. Outra pessoa aprova.</p>
    </div>
  );
}
