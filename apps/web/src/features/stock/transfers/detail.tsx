"use client";
import { RecordControls } from "@/components/ds/record-controls";
import Link from "next/link";
import { ArrowRight, Thermometer } from "lucide-react";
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
import {
  TransferForm,
  useTransfers,
  TransferBadge,
  LotLabel,
  blindTransfer,
  cargo,
  hasArrivals,
  plural,
  withTemperature,
} from "./shared";
import { TransferCreate, temperatureInputValue } from "./create";
import { FiscalIssues } from "./fiscal-issues";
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
  const [action, setAction] = useState<Exclude<keyof C.StockTransfer["can"], "adjustNote">>();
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
    approve: "Aprovar pedido",
    dispatch: "Enviar vacinas e insumos",
    receive: `Receber ${t ? cargo(t) : "vacinas"}`,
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
            <div className="grid min-w-0 grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-xl bg-muted/60 p-4">
              <div className="min-w-0 break-words">
                <p className="text-sm text-muted-foreground">Origem</p>
                <p className="font-semibold">{t.fromUnit.name}</p>
              </div>
              <ArrowRight aria-hidden="true" className="size-5 text-muted-foreground" />
              <div className="min-w-0 break-words">
                <p className="text-sm text-muted-foreground">Destino</p>
                <p className="font-semibold">{t.toUnit.name}</p>
              </div>
            </div>
            <p>
              {t.sameCompany
                ? "Origem e destino são Matriz e Filial da mesma empresa. Não há cobrança entre elas."
                : t.crossEntity
                  ? "Origem e destino pertencem a CNPJs diferentes."
                  : "Origem e destino pertencem ao mesmo CNPJ."}
            </p>
            {t.nfeKey && <p className="break-all">Chave da NF-e: {t.nfeKey}</p>}
            {t.nfeDocumentId && (
              <Link className="underline" href={`/fiscal/entradas/${t.nfeDocumentId}`}>
                Abrir a nota
              </Link>
            )}
            {t.dispatchTemperature !== null && (
              <p className="flex items-center gap-2 text-sm">
                <Thermometer className="size-4 text-muted-foreground" aria-hidden="true" />
                Temperatura de saída: {temperatureLabel(t.dispatchTemperature)} °C
              </p>
            )}
            {t.arrivalTemperature !== null && (
              <p className="flex items-center gap-2 text-sm">
                <Thermometer className="size-4 text-muted-foreground" aria-hidden="true" />
                {t.lines.some((l) => (l.receipts?.length ?? 0) > 1)
                  ? "Temperatura da última chegada"
                  : "Temperatura de chegada"}
                : {temperatureLabel(t.arrivalTemperature)} °C
              </p>
            )}
            {t.arrivalOutOfRange && (
              <Notice>
                Temperatura fora da faixa na última chegada. As doses dessa chegada entraram bloqueadas até a decisão do
                RT.
              </Notice>
            )}
            {t.status === "in_transit" && hasArrivals(t) && (
              <Notice>
                Parte do envio já entrou no destino. Confira apenas a próxima chegada. Para devolver a sobra, conclua a
                conferência e registre o retorno ao resolver a diferença.
              </Notice>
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
                    ? `O envio será cancelado com o motivo e tudo volta para o saldo da origem. O lançamento original fica no histórico.${t.nfeKey ? " A NF-e continua valendo: a pendência fiscal fica aberta até a nota ser ajustada." : ""}`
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
          <FiscalIssues transfer={t} onSaved={saved} onReload={reload} />
          {!blind && t.items.length > 0 && (
            <Section title="Itens do pedido">
              <ul className="space-y-3">
                {t.items.map((item) => (
                  <li key={item.productId}>
                    {item.vaccineName} · {item.tradeName} · {plural(item.doses, "dose", "doses")}
                  </li>
                ))}
              </ul>
            </Section>
          )}
          {(t.lines.length > 0 || !t.consumables.length) && (
            <Section title="Lotes da transferência">
              {!t.lines.length && <p>Os lotes serão definidos no envio.</p>}
              {t.lines.map((l) => (
                <article key={l.id} className="space-y-2 rounded-lg border p-4 text-sm">
                  <LotLabel lot={l.lot} />
                  {!blind && l.dosesSent !== null && <p>Enviado: {plural(l.dosesSent, "dose", "doses")}</p>}
                  {l.dosesCounted !== null && <p>Contado: {plural(l.dosesCounted, "dose", "doses")}</p>}
                  {l.dosesReceived !== null && <p>Recebido: {plural(l.dosesReceived, "dose", "doses")}</p>}
                  {!blind && t.status === "in_transit" && l.dosesSent !== null && (
                    <p className="font-semibold text-info">
                      Em trânsito: {plural(l.dosesSent - (l.dosesReceived ?? 0), "dose", "doses")}
                    </p>
                  )}
                  {t.status === "discrepancy" && l.dosesSent !== null && l.dosesSent > (l.dosesReceived ?? 0) && (
                    <p className="font-semibold text-warning">
                      Em apuração: {plural(l.dosesSent - (l.dosesReceived ?? 0), "dose", "doses")}
                    </p>
                  )}
                  {!!l.receipts?.length && (
                    <ol className="divide-y border-t" aria-label={`Chegadas do lote ${l.lot.lotNumber}`}>
                      {l.receipts.map((r) => (
                        <li
                          key={r.version}
                          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
                        >
                          <div>
                            <p className="font-medium">
                              Chegada de {plural(r.doses, "dose", "doses")} · {temperatureLabel(r.temperature)} °C
                            </p>
                            <span className="text-muted-foreground">
                              <Stamp value={r.received} />
                            </span>
                          </div>
                          {!C.isTransferTemperatureInRange(r.temperature) && (
                            <span className="rounded-md bg-warning-soft px-2 py-1 font-medium text-warning">
                              Bloqueio na chegada
                            </span>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                  {l.expiredInTransit && (
                    <Notice>{l.dosesReceived ? "O restante do lote venceu na viagem" : "Venceu na viagem"}</Notice>
                  )}
                  {l.shortExpiry && <Notice>Validade curta no envio.</Notice>}
                  {l.resolution && <p>Destino da diferença: {C.STOCK_TRANSFER_RESOLUTION_LABELS[l.resolution]}</p>}
                </article>
              ))}
            </Section>
          )}
          {t.consumables.length > 0 && (
            <Section title="Insumos da transferência">
              {t.consumables.map((c) => {
                const text = (quantity: number) => C.consumableQuantityText(quantity, c.consumable.unit);
                const missing = c.quantitySent === null ? 0 : c.quantitySent - (c.quantityReceived ?? 0);
                return (
                  <article key={c.id} className="space-y-2 rounded-lg border p-4 text-sm [overflow-wrap:anywhere]">
                    <strong>{c.consumable.name}</strong>
                    {!blind && c.quantitySent !== null && <p>Enviado: {text(c.quantitySent)}</p>}
                    {c.quantityReceived !== null && <p>Recebido: {text(c.quantityReceived)}</p>}
                    {!blind && t.status === "in_transit" && c.quantitySent !== null && (
                      <p className="font-semibold text-info">Em trânsito: {text(missing)}</p>
                    )}
                    {t.status === "discrepancy" && missing > 0 && (
                      <p className="font-semibold text-warning">Em apuração: {text(missing)}</p>
                    )}
                    {c.resolution && <p>Destino da diferença: {C.STOCK_TRANSFER_RESOLUTION_LABELS[c.resolution]}</p>}
                    {!blind && c.noteItemNumber !== null && (
                      <p className="text-muted-foreground">Item {c.noteItemNumber} da nota</p>
                    )}
                  </article>
                );
              })}
            </Section>
          )}
          <Section title="Histórico">
            {(
              [
                ["requested", "Pedido"],
                ["approved", "Aprovação"],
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
                  <div key={key} className="border-l-2 border-primary/40 pl-3 text-sm">
                    <p>
                      <strong>{label}</strong> · <Stamp value={stamp} />
                    </p>
                    {"reason" in stamp && <p>Motivo: {stamp.reason}</p>}
                  </div>
                )
              );
            })}
          </Section>
          {action && t.can[action] && (
            <Modal title={labels[action]} onClose={() => setAction(undefined)}>
              {action === "approve" ? (
                <TransferForm
                  schema={C.StockTransferApproveSchema}
                  defaults={{ version: t.version }}
                  label="Confirmar aprovação"
                  onReload={reload}
                  onSave={async (v) => {
                    await data.approve(t.id, v);
                    saved();
                  }}
                >
                  <p className="font-medium">
                    {t.fromUnit.name} → {t.toUnit.name}
                  </p>
                  <ul className="divide-y text-sm">
                    {t.items.map((item) => (
                      <li key={item.productId} className="py-2">
                        {item.vaccineName} · {item.tradeName} · {plural(item.doses, "dose", "doses")}
                      </li>
                    ))}
                  </ul>
                  <Notice>
                    A aprovação registra o aceite da origem. O saldo só muda quando as doses são enviadas.
                  </Notice>
                </TransferForm>
              ) : action === "dispatch" ? (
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
                      ? "Tudo volta para o saldo da origem"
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
  const [partial, setPartial] = useState(false);
  const previous = hasArrivals(t);
  return (
    <TransferForm
      schema={withTemperature(C.StockTransferReceiveSchema, () => t.lines.length > 0)}
      defaults={{
        version: t.version,
        temperature: "",
        counts: t.lines.map((l) => ({ lineId: l.id, doses: null })),
        consumables: t.consumables.map((c) => ({ lineId: c.id, quantity: null })),
      }}
      label={partial ? "Confirmar parcela" : previous ? "Concluir recebimento" : "Confirmar recebimento"}
      onReload={onReload}
      onSave={async (v) => {
        await data.receive(t.id, partial || previous ? { ...v, partial } : v);
        onSaved();
      }}
    >
      <p className="text-sm font-medium">
        {t.fromUnit.name} → {t.toUnit.name}
      </p>
      <Notice>Conte sem olhar a nota. A diferença vai para outra pessoa resolver.</Notice>
      {previous && <p className="font-medium">Conte somente o que veio nesta chegada.</p>}
      {t.lines.map((l, i) => (
        <div key={l.id} className="space-y-3 rounded-lg border p-3">
          <LotLabel lot={l.lot} />
          {previous && (
            <p className="text-sm text-muted-foreground">
              Já registradas em chegadas anteriores: {plural(l.dosesReceived ?? 0, "dose", "doses")}
            </p>
          )}
          <Field
            name={`counts.${i}.doses`}
            label={`Contagem do lote ${l.lot.lotNumber}`}
            type="number"
            required
            help="Informe zero se o lote não chegou."
          />
        </div>
      ))}
      {t.consumables.map((c, i) => (
        <div key={c.id} className="space-y-3 rounded-lg border p-3 [overflow-wrap:anywhere]">
          <strong>{c.consumable.name}</strong>
          {previous && (
            <p className="text-sm text-muted-foreground">
              Já registrado em chegadas anteriores:{" "}
              {C.consumableQuantityText(c.quantityReceived ?? 0, c.consumable.unit)}
            </p>
          )}
          <Field
            name={`consumables.${i}.quantity`}
            label={`Contagem de ${c.consumable.name}`}
            type="number"
            required
            help={`Conte em ${C.consumableQuantityText(2, c.consumable.unit).replace(/^2 /, "")}. Informe zero se não chegou.`}
          />
        </div>
      ))}
      {t.lines.length > 0 && (
        <>
          <Field
            name="temperature"
            label="Temperatura da caixa na chegada (°C)"
            help="Informe com até 1 casa decimal, por exemplo 4,5."
            required
          />
          <ArrivalNotice />
        </>
      )}
      <div className="rounded-lg border p-3 text-sm">
        <label className="flex min-h-9 cursor-pointer items-center gap-3 font-medium">
          <input
            type="checkbox"
            checked={partial}
            onChange={(event) => setPartial(event.target.checked)}
            className="size-4 shrink-0 accent-primary"
            aria-describedby="partial-help"
          />
          Recebimento parcial
        </label>
        <p id="partial-help" className="text-muted-foreground" aria-live="polite">
          {partial
            ? "Registre esta chegada. Se faltar algo, o restante continuará em trânsito."
            : "Ao concluir, qualquer diferença seguirá para apuração. Se espera outra chegada, marque recebimento parcial."}
        </p>
      </div>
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
  const consumables = t.consumables.filter(
    (c) => c.quantitySent !== null && c.quantityReceived !== null && c.quantityReceived < c.quantitySent,
  );
  return (
    <TransferForm
      schema={C.StockTransferResolveSchema}
      defaults={{
        version: t.version,
        note: "",
        lines: lines.map((l) => ({ lineId: l.id, resolution: l.expiredInTransit ? "lost" : "" })),
        consumables: consumables.map((c) => ({ lineId: c.id, resolution: "" })),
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
          <p>Diferença: {plural(l.dosesSent! - l.dosesReceived!, "dose", "doses")}</p>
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
      {consumables.map((c, i) => (
        <div className="space-y-3 rounded-lg border p-3 [overflow-wrap:anywhere]" key={c.id}>
          <strong>{c.consumable.name}</strong>
          <p>Diferença: {C.consumableQuantityText(c.quantitySent! - c.quantityReceived!, c.consumable.unit)}</p>
          <Field
            name={`consumables.${i}.resolution`}
            label={`Destino da diferença de ${c.consumable.name}`}
            required
            options={C.STOCK_TRANSFER_RESOLUTION_LABELS}
          />
        </div>
      ))}
      <Field name="note" label="Motivo" type="textarea" required />
    </TransferForm>
  );
}
