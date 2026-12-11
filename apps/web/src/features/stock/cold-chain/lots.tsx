"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  useStock,
  useLoad,
  allPages,
  Section,
  Table,
  SupplyBadge,
  StockForm,
  Field,
  Modal,
  Result,
  doseLabel,
} from "../shared";
import { QualityLoadState } from "../quality/states";
export function EquipmentLots({ id, onDone, revision }: { id: string; onDone: () => void; revision: number }) {
  const { stock, cold, unitId, can } = useStock();
  const lots = useLoad(
    useCallback(() => {
      void revision;
      return cold.equipmentLots(id);
    }, [cold, id, revision]),
  );
  const [editing, setEditing] = useState(false),
    [result, setResult] = useState("");
  return (
    <Section title="Lotes no equipamento">
      <Result focusKey={result}>{result}</Result>
      <QualityLoadState state={lots} />
      {lots.data && (
        <Table
          caption="Lotes guardados no equipamento"
          labels={["Lote e vacina", "Físico", "Disponível", "Bloqueado", "Situação", "Origem do vínculo"]}
        >
          {lots.data.items.map((v) => (
            <tr key={v.lot.id}>
              <td>
                {v.lot.lotNumber} · {v.vaccineName}
              </td>
              <td>{doseLabel(v.onHand)}</td>
              <td>{doseLabel(v.available)}</td>
              <td>{doseLabel(v.blocked)}</td>
              <td>{v.expired ? <SupplyBadge warning>Vencido</SupplyBadge> : "Dentro da validade"}</td>
              <td>{v.source === "set" ? "Informado pela equipe" : "Recebimento"}</td>
            </tr>
          ))}
        </Table>
      )}
      {lots.data && !lots.data.items.length && <p>Nenhum lote guardado neste equipamento.</p>}
      {can("stock.temperature.record") && (
        <Button className="h-auto max-w-full whitespace-normal" onClick={() => setEditing(true)}>
          Guardar lote neste equipamento
        </Button>
      )}
      {editing && (
        <Modal title="Guardar lote neste equipamento" onClose={() => setEditing(false)}>
          <LocationForm
            id={id}
            onSave={async (lotId) => {
              await stock.setLotLocation({ unitId, lotId, equipmentId: id });
              setEditing(false);
              setResult("Localização do lote registrada");
              lots.reload();
              onDone();
            }}
          />
        </Modal>
      )}
    </Section>
  );
}
function LocationForm({ id, onSave }: { id: string; onSave: (lotId: string) => Promise<void> }) {
  const { stock, unitId } = useStock();
  const balances = useLoad(
    useCallback(() => allPages((cursor) => stock.balances({ unitId, cursor })), [stock, unitId]),
  );
  return (
    <>
      <QualityLoadState state={balances} />
      {balances.data && !balances.loading && !balances.error && (
        <StockForm
          schema={C.StockLotLocationRequestSchema}
          defaults={{ unitId, equipmentId: id, lotId: "" }}
          onSave={(v) => onSave(v.lotId)}
          label="Guardar lote"
        >
          <Field
            name="lotId"
            label="Lote com saldo na unidade"
            options={Object.fromEntries(
              balances.data
                .filter((v) => v.onHand > 0)
                .map((v) => [v.lot.id, `${v.lot.lotNumber} · ${v.lot.product.vaccineName} · ${doseLabel(v.onHand)}`]),
            )}
          />
          <p>O vínculo indica onde o lote está guardado nesta unidade.</p>
        </StockForm>
      )}
    </>
  );
}
