"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useState } from "react";
import { LotPatients } from "@/features/applications/lot-patients";
import Link from "next/link";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Field, Modal, StockForm, useStock, doseLabel, Result, Notice } from "./shared";
export function LotActions({
  balance,
  block,
  onDone,
  onResult,
}: {
  balance: C.StockBalance;
  block?: C.StockBlock;
  onDone: () => void;
  onResult?: (value: { text: string; id?: string }) => void;
}) {
  const { stock, can, unitId } = useStock();
  const [action, setAction] = useState<"loss" | "block" | "expiry" | "release" | "patients" | null>(null);
  const [result, setResult] = useState<{ text: string; id?: string }>();
  function done(text: string, id?: string) {
    if (onResult) onResult({ text, id });
    else setResult({ text, id });
    setAction(null);
    onDone();
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {can("applications.read") && (
          <Button variant="outline" onClick={() => setAction("patients")}>
            Pessoas vacinadas com este lote
          </Button>
        )}
        <RecordControls
          label={`Lote ${balance.lot.lotNumber}`}
          edit={
            !block
              ? {
                  onSelect: () => setAction("expiry"),
                  disabledReason: !can("stock.receive") ? "Sem permissão para corrigir a validade." : null,
                }
              : undefined
          }
          remove={
            block
              ? {
                  onSelect: () => setAction("release"),
                  disabledReason: !block.canRelease
                    ? "A liberação depende da permissão da origem; perdas pendentes são decididas na fila de aprovações."
                    : balance.expired
                      ? "Lote vencido não pode ser liberado. Registre o descarte."
                      : balance.recallActive
                        ? "Lote em recolhimento: aguarde o encerramento."
                        : null,
                }
              : {
                  onSelect: () => setAction("loss"),
                  disabledReason: !can("stock.loss") ? "Sem permissão para registrar perdas." : null,
                }
          }
        />
        {block && can("stock.loss") && block.canRelease && (
          <Button
            aria-label={`Descartar doses bloqueadas — lote ${balance.lot.lotNumber}`}
            size="sm"
            variant="outline"
            onClick={() => setAction("loss")}
          >
            Descartar doses bloqueadas
          </Button>
        )}
        {!block && (can("stock.block") || can("stock.quality.release")) && (
          <Button size="sm" variant="outline" onClick={() => setAction("block")}>
            Bloquear
          </Button>
        )}
        {block && balance.recallActive && (
          <Notice>Lote em recolhimento: as doses ficam bloqueadas até o recolhimento terminar</Notice>
        )}
        {block && balance.expired && <p>Lote vencido não pode ser liberado. Registre o descarte.</p>}
        {!block && (
          <Link className="underline" href={`/estoque?lote=${balance.lot.id}#movimentos`}>
            Ver movimentos
          </Link>
        )}
      </div>
      {!onResult && (
        <Result>
          {result?.text}{" "}
          {result?.id && (
            <Link className="underline" href={`/estoque/aprovacoes#${result.id}`}>
              Ver aprovação
            </Link>
          )}
        </Result>
      )}
      {action && (
        <Modal
          title={
            action === "patients"
              ? "Pessoas vacinadas com este lote"
              : action === "loss"
                ? "Registrar perda"
                : action === "block"
                  ? "Bloquear doses"
                  : action === "release"
                    ? "Liberar doses"
                    : "Pedir correção de validade"
          }
          onClose={() => setAction(null)}
        >
          <p>
            Lote {balance.lot.lotNumber} · {doseLabel(block?.dosesRemaining ?? balance.onHand)}
          </p>
          {action === "patients" && <LotPatients lotId={balance.lot.id} />}
          {action === "loss" && (
            <LossForm
              lotId={balance.lot.id}
              blockId={block?.id}
              reason={balance.expired ? "expired" : "broken"}
              onDone={done}
            />
          )}
          {action === "block" && (
            <StockForm
              schema={C.StockBlockCreateRequestSchema}
              defaults={{
                unitId,
                lotId: balance.lot.id,
                doses: 1,
                origin: can("stock.block") ? "manual" : "temperature_excursion",
                reason: "",
              }}
              onSave={async (v) => {
                await stock.createBlock(v);
                done("Doses bloqueadas");
              }}
            >
              <Field name="doses" label="Quantidade de doses" type="number" />
              <Field
                name="origin"
                label="Origem"
                options={{
                  ...(can("stock.block") ? { manual: "Bloqueio manual" } : {}),
                  ...(can("stock.quality.release") ? { temperature_excursion: "Excursão de temperatura" } : {}),
                }}
              />
              <Field name="reason" label="Motivo" type="textarea" />
            </StockForm>
          )}
          {action === "release" && block && (
            <StockForm
              schema={C.StockBlockReleaseRequestSchema}
              defaults={{ doses: block.dosesRemaining, note: "" }}
              onSave={async (v) => {
                await stock.releaseBlock(block.id, v);
                done("Doses liberadas");
              }}
            >
              <Field name="doses" label="Quantidade de doses" type="number" />
              <Field name="note" label="Motivo da liberação" type="textarea" />
            </StockForm>
          )}
          {action === "expiry" && (
            <StockForm
              schema={C.StockLotExpiryCorrectionRequestSchema}
              defaults={{ expiresOn: balance.lot.expiresOn, reason: "" }}
              onSave={async (v) => {
                const r = await stock.requestExpiryCorrection(balance.lot.id, v);
                done("Correção enviada para aprovação", r.id);
              }}
            >
              <Notice>Outra pessoa com permissão de ajuste precisa aprovar a correção.</Notice>
              <Field name="expiresOn" label="Validade correta" type="date" />
              <Field name="reason" label="Motivo" type="textarea" />
            </StockForm>
          )}
        </Modal>
      )}
    </div>
  );
}

function LossForm({
  lotId,
  blockId,
  reason,
  doses = 1,
  openVialId,
  onDone,
}: {
  lotId: string;
  blockId?: string;
  reason: C.StockLossCreateRequest["reason"];
  doses?: number;
  openVialId?: string;
  onDone: (text: string, id?: string) => void;
}) {
  const { stock, unitId } = useStock();
  return (
    <StockForm
      schema={C.StockLossCreateRequestSchema}
      defaults={{ unitId, lotId, doses, reason, note: "", blockId: blockId ?? null, openVialId: openVialId ?? null }}
      onSave={async (v) => {
        const r = await stock.recordLoss(v);
        onDone(
          r.outcome === "posted"
            ? "Perda registrada"
            : "Acima do limite de 10 doses no dia: as doses ficaram bloqueadas até a aprovação",
          r.request?.id,
        );
      }}
    >
      <Field name="doses" label="Quantidade de doses" type="number" />
      <Field name="reason" label="Motivo da perda" options={C.STOCK_LOSS_REASON_LABELS} />
      <Field name="note" label="Descrição (obrigatória para outro motivo)" type="textarea" />
    </StockForm>
  );
}
export function OpenVialLossAction({
  vial,
  onDone,
}: {
  vial: C.StockOpenVial;
  onDone: (text: string, id?: string) => void;
}) {
  const { can } = useStock();
  const [open, setOpen] = useState(false);
  if (!can("stock.loss") || !vial.expired || vial.remainingDoses <= 0) return null;
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        Registrar perda
      </Button>
      {open && (
        <Modal title="Registrar perda" onClose={() => setOpen(false)}>
          <p>
            Lote {vial.lot.lotNumber} · {vial.lot.product.tradeName}
          </p>
          <LossForm
            lotId={vial.lot.id}
            doses={vial.remainingDoses}
            reason="opened_vial_expired"
            openVialId={vial.id}
            onDone={(text, id) => {
              setOpen(false);
              onDone(text, id);
            }}
          />
        </Modal>
      )}
    </>
  );
}
