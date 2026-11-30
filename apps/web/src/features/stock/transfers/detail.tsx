"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { useCallback, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  useLoad,
  LoadState,
  Section,
  Stamp,
  Notice,
  Field,
  Modal,
  temperatureLabel,
  Result,
} from "../shared";
import { TransferForm, useTransfers, TransferBadge, LotLabel, blindTransfer, withTemperature } from "./shared";
import { TransferCreate, temperatureInputValue } from "./create";
export function TransferPage({ id }: { id: string }) {
  return (
    <StockPage title="Detalhe da transferência">
      <TransferDetail id={id} />
    </StockPage>
  );
}
function TransferDetail({ id }: { id: string }) {
  const data = useTransfers();
  const state = useLoad(useCallback(() => data.get(id), [data, id]));
  const [action, setAction] = useState<keyof C.StockTransfer["can"]>();
  const [message, setMessage] = useState("");
  const t = state.data;
  const reload = () => {
    setAction(undefined);
    state.reload();
  };
  const saved = () => {
    setMessage("Transferência atualizada.");
    reload();
  };
  const labels = {
    dispatch: "Enviar vacinas",
    receive: "Receber vacinas",
    resolve: "Resolver a diferença",
    reject: "Recusar pedido",
    cancel: t?.status === "requested" ? "Desistir do pedido" : "Cancelar envio",
  };
  const blind = t ? blindTransfer(t) : true;
  return (
    <>
      <Link className="underline" href="/estoque/transferencias">
        Voltar às transferências
      </Link>
      <Result focusKey={message}>{message}</Result>
      <LoadState state={state} />
      {t && !state.loading && !state.error && (
        <>
          <Section title={`Transferência ${t.number}`}>
            <TransferBadge transfer={t} />
            <p>
              {t.fromUnit.name} → {t.toUnit.name}
            </p>
            <p>
              {t.crossEntity
                ? "Origem e destino pertencem a CNPJs diferentes."
                : "Origem e destino pertencem ao mesmo CNPJ."}
            </p>
            {t.nfeKey && <p className="break-all">Chave da NF-e: {t.nfeKey}</p>}
            {t.dispatchTemperature !== null && (
              <p>Temperatura de saída: {temperatureLabel(t.dispatchTemperature)} °C</p>
            )}
            {t.arrivalTemperature !== null && (
              <p>Temperatura de chegada: {temperatureLabel(t.arrivalTemperature)} °C</p>
            )}
            {t.arrivalOutOfRange && (
              <Notice>Temperatura fora da faixa na chegada. As doses entraram bloqueadas até a decisão do RT.</Notice>
            )}
            {!blind && t.requestNote && <p>Observação do pedido: {t.requestNote}</p>}
            {!blind && t.dispatchNote && <p>Observação do envio: {t.dispatchNote}</p>}
            <RecordControls
              label={`Transferência ${t.number}`}
              variant="detail"
              remove={{
                effect: t.status === "in_transit" ? "reverse" : "cancel",
                recordName: "esta transferência",
                reason: { kind: "text" },
                description:
                  t.status === "in_transit"
                    ? "O envio será cancelado com o motivo e as doses voltam para a origem. O lançamento original fica no histórico."
                    : "O pedido será cancelado com o motivo e fica no histórico.",
                disabledReason: !t.can.cancel
                  ? "A situação ou sua permissão nesta unidade não permite cancelar esta transferência."
                  : null,
                onConfirm: async (reason) => {
                  await data.cancel(t.id, { version: t.version, reason });
                  saved();
                },
              }}
            />
            <div className="flex flex-wrap gap-3">
              {(Object.keys(labels) as (keyof typeof labels)[]).map(
                (key) =>
                  key !== "cancel" &&
                  t.can[key] && (
                    <Button key={key} variant={key === "reject" ? "outline" : "default"} onClick={() => setAction(key)}>
                      {labels[key]}
                    </Button>
                  ),
              )}
            </div>
          </Section>
          {!blind && t.items.length > 0 && (
            <Section title="Itens do pedido">
              <ul className="space-y-3">
                {t.items.map((item) => (
                  <li key={item.productId}>
                    {item.vaccineName} · {item.tradeName} · {item.doses} doses
                  </li>
                ))}
              </ul>
            </Section>
          )}
          <Section title="Lotes da transferência">
            {!t.lines.length && <p>Os lotes serão definidos no envio.</p>}
            {t.lines.map((l) => (
              <article key={l.id} className="space-y-2 rounded-lg border p-4 text-sm">
                <LotLabel lot={l.lot} />
                {!blind && l.dosesSent !== null && <p>Enviado: {l.dosesSent} doses</p>}
                {l.dosesCounted !== null && <p>Contado: {l.dosesCounted} doses</p>}
                {l.dosesReceived !== null && <p>Recebido: {l.dosesReceived} doses</p>}
                {l.expiredInTransit && <Notice>Venceu na viagem</Notice>}
                {l.shortExpiry && <Notice>Validade curta no envio.</Notice>}
                {l.resolution && <p>Destino da diferença: {C.STOCK_TRANSFER_RESOLUTION_LABELS[l.resolution]}</p>}
              </article>
            ))}
          </Section>
          <Section title="Histórico">
            {(
              [
                ["requested", "Pedido"],
                ["dispatched", "Envio"],
                ["received", "Recebimento"],
                ["resolved", "Resolução"],
                ["rejected", "Recusa"],
                ["cancelled", "Cancelamento"],
              ] as const
            ).map(([key, label]) => {
              const stamp = t[key];
              return (
                stamp && (
                  <div key={key}>
                    <p>
                      {label}: <Stamp value={stamp} />
                    </p>
                    {"reason" in stamp && <p>Motivo: {stamp.reason}</p>}
                  </div>
                )
              );
            })}
          </Section>
          {action && t.can[action] && (
            <Modal title={labels[action]} onClose={() => setAction(undefined)}>
              {action === "dispatch" ? (
                <TransferCreate transfer={t} onSaved={saved} onReload={reload} />
              ) : action === "receive" ? (
                <ReceiveForm transfer={t} onSaved={saved} onReload={reload} />
              ) : action === "resolve" ? (
                <ResolveForm transfer={t} onSaved={saved} onReload={reload} />
              ) : (
                <TransferForm
                  schema={C.StockTransferReasonRequestSchema}
                  defaults={{ version: t.version, reason: "" }}
                  label={labels[action]}
                  onReload={reload}
                  onSave={async (v) => {
                    await data[action](t.id, v);
                    saved();
                  }}
                >
                  <Notice>
                    {t.status === "in_transit"
                      ? "As doses voltam para a origem"
                      : action === "cancel"
                        ? "Desistir do pedido"
                        : "O pedido será recusado."}
                  </Notice>
                  <Field name="reason" label="Motivo" type="textarea" required />
                </TransferForm>
              )}
            </Modal>
          )}
        </>
      )}
    </>
  );
}
export function ReceiveForm({
  transfer: t,
  onSaved,
  onReload,
}: {
  transfer: C.StockTransfer;
  onSaved: () => void;
  onReload: () => void;
}) {
  const data = useTransfers();
  return (
    <TransferForm
      schema={withTemperature(C.StockTransferReceiveSchema)}
      defaults={{ version: t.version, temperature: "", counts: t.lines.map((l) => ({ lineId: l.id, doses: null })) }}
      label="Confirmar recebimento"
      onReload={onReload}
      onSave={async (v) => {
        await data.receive(t.id, v);
        onSaved();
      }}
    >
      <Notice>Conte sem olhar a nota. A diferença vai para outra pessoa resolver.</Notice>
      {t.lines.map((l, i) => (
        <div key={l.id} className="space-y-3 rounded-lg border p-3">
          <LotLabel lot={l.lot} />
          <Field
            name={`counts.${i}.doses`}
            label={`Contagem do lote ${l.lot.lotNumber}`}
            type="number"
            required
            help="Informe zero se o lote não chegou."
          />
        </div>
      ))}
      <Field
        name="temperature"
        label="Temperatura da caixa na chegada (°C)"
        help="Informe com até 1 casa decimal, por exemplo 4,5."
        required
      />
      <ArrivalNotice />
    </TransferForm>
  );
}
function ArrivalNotice() {
  const { control } = useFormContext();
  const value = temperatureInputValue(useWatch({ control, name: "temperature" }));
  return value !== null && !C.isTransferTemperatureInRange(value) ? (
    <Notice>Fora da faixa de 2 °C a 8 °C: as doses recebidas ficarão bloqueadas até a decisão do RT.</Notice>
  ) : null;
}
export function ResolveForm({
  transfer: t,
  onSaved,
  onReload,
}: {
  transfer: C.StockTransfer;
  onSaved: () => void;
  onReload: () => void;
}) {
  const data = useTransfers();
  const lines = t.lines.filter(
    (l) => l.dosesSent !== null && l.dosesReceived !== null && l.dosesReceived < l.dosesSent,
  );
  return (
    <TransferForm
      schema={C.StockTransferResolveSchema}
      defaults={{
        version: t.version,
        note: "",
        lines: lines.map((l) => ({ lineId: l.id, resolution: l.expiredInTransit ? "lost" : "" })),
      }}
      label="Confirmar resolução"
      onReload={onReload}
      onSave={async (v) => {
        await data.resolve(t.id, v);
        onSaved();
      }}
    >
      <Notice>A diferença deve ser resolvida por outra pessoa, que não enviou nem recebeu.</Notice>
      {lines.map((l, i) => (
        <div className="space-y-3 rounded-lg border p-3" key={l.id}>
          <LotLabel lot={l.lot} />
          <p>Diferença: {l.dosesSent! - l.dosesReceived!} doses</p>
          {l.expiredInTransit && <Notice>Venceu na viagem. Só é possível registrar perda em trânsito.</Notice>}
          <Field
            name={`lines.${i}.resolution`}
            label={`Destino da diferença do lote ${l.lot.lotNumber}`}
            required
            options={
              l.expiredInTransit
                ? { lost: C.STOCK_TRANSFER_RESOLUTION_LABELS.lost }
                : C.STOCK_TRANSFER_RESOLUTION_LABELS
            }
          />
        </div>
      ))}
      <Field name="note" label="Motivo" type="textarea" required />
    </TransferForm>
  );
}
