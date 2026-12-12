"use client";
import { useCallback, useEffect, useState } from "react";
import { useFormContext } from "react-hook-form";
import Link from "next/link";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  useStock,
  useLoad,
  Section,
  SupplyBadge,
  Table,
  dateTime,
  doseLabel,
  Modal,
  StockForm,
  Field,
  Check,
  Notice,
  Result,
} from "../shared";
import { StockAttachmentsToggle } from "../attachments";
import { QualityLoadState } from "./states";

export function BlockDetailPage({ id }: { id: string }) {
  return (
    <StockPage title="Detalhe do bloqueio">
      <BlockDetail id={id} />
    </StockPage>
  );
}
function BlockDetail({ id }: { id: string }) {
  const { stock, timezone, session, can } = useStock();
  const data = useLoad(useCallback(() => stock.blockDetail(id), [stock, id]));
  const [editing, setEditing] = useState(false),
    [result, setResult] = useState("");
  const detail = data.data,
    b = detail?.block;
  const zone = session.units.find((u) => u.id === b?.unitId)?.timezone ?? timezone;
  return (
    <div className="min-w-0 space-y-5 break-words">
      <Link href="/estoque/bloqueios" className="underline">
        Voltar aos bloqueios
      </Link>
      <Result focusKey={result}>
        {result}
        {result.includes("Aprovações") && (
          <>
            {" "}
            <Link href="/estoque/aprovacoes" className="underline">
              Ver Aprovações
            </Link>
          </>
        )}
      </Result>
      <QualityLoadState state={data} />
      {detail && b && (
        <>
          <Section title={`Lote ${b.lot.lotNumber} · ${b.lot.product.vaccineName}`}>
            <p>Unidade: {b.unitName}</p>
            <p>Origem: {C.STOCK_BLOCK_ORIGIN_LABELS[b.origin]}</p>
            {b.quarantineReason && <p>Motivo da quarentena: {C.STOCK_QUARANTINE_REASON_LABELS[b.quarantineReason]}</p>}
            <p>Motivo e observação: {b.reason}</p>
            {detail.equipmentName && <p>Equipamento: {detail.equipmentName}</p>}
            <p>
              {doseLabel(b.dosesInitial)} iniciais · {doseLabel(b.dosesRemaining)} restantes
            </p>
            <SupplyBadge warning={!b.ended}>
              {b.awaitingEvaluation ? "Aguardando avaliação técnica" : b.ended ? "Encerrado" : "Ativo"}
            </SupplyBadge>
            <p>
              Registrado por {b.created.name} · {dateTime(b.created.at, zone)}
            </p>
            {detail.canEvaluate && <Button onClick={() => setEditing(true)}>Avaliar</Button>}
          </Section>
          <Section title="Agendamentos afetados">
            {!detail.appointments.length ? (
              <p>Nenhum agendamento afetado.</p>
            ) : (
              <Table
                caption="Agendamentos afetados pelo bloqueio"
                labels={["Data e hora", "Situação", "Vacina", "Pessoa", "Reserva atual"]}
              >
                {detail.appointments.map((a) => (
                  <tr key={a.itemId}>
                    <td>{dateTime(a.startsAt, zone)}</td>
                    <td>
                      {C.APPOINTMENT_STATUS_LABELS[a.appointmentStatus as C.AppointmentStatus] ?? a.appointmentStatus}
                    </td>
                    <td>{a.vaccineName}</td>
                    <td>
                      {a.patientName ?? (
                        <span title="sem permissão para ver o nome">
                          <span aria-hidden="true">—</span>
                          <span className="sr-only">sem permissão para ver o nome</span>
                        </span>
                      )}
                    </td>
                    <td>
                      {a.nowReserved ? (
                        `Reservado no lote ${a.nowReserved.lotNumber}`
                      ) : (
                        <SupplyBadge warning>Sem dose reservada</SupplyBadge>
                      )}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Section>
          <Section title="Histórico das avaliações">
            {!detail.evaluations.length && <p>Nenhuma avaliação registrada.</p>}
            {detail.evaluations.map((v) => (
              <article key={v.id} className="space-y-2 rounded-lg border p-4">
                <h3 className="font-semibold">
                  {C.STOCK_EVALUATION_DECISION_LABELS[v.decision]} · {doseLabel(v.doses)}
                </h3>
                <p>Justificativa: {v.justification}</p>
                <p>Documento: {v.evidence}</p>
                {v.lossReason && <p>Motivo da perda: {C.STOCK_LOSS_REASON_LABELS[v.lossReason]}</p>}
                {v.lossRequestId && (
                  <Link href={`/estoque/aprovacoes#${v.lossRequestId}`} className="underline">
                    Ver pedido de perda em Aprovações
                  </Link>
                )}
                <p>
                  {v.evaluated.name} · {dateTime(v.evaluated.at, zone)}
                </p>
                <StockAttachmentsToggle
                  ownerType="block_evaluation"
                  ownerId={v.id}
                  canUpload={can("stock.quality.release")}
                  label={`avaliação de ${dateTime(v.evaluated.at, zone)}`}
                />
              </article>
            ))}
          </Section>
          {editing && detail.canEvaluate && (
            <Modal title="Avaliação técnica" onClose={() => setEditing(false)}>
              <EvaluationForm
                block={b}
                onDone={(r) => {
                  setEditing(false);
                  setResult(
                    r.loss?.outcome === "pending_approval"
                      ? "Avaliação registrada. A perda espera aprovação em Aprovações; as doses continuam bloqueadas."
                      : "Avaliação técnica registrada",
                  );
                  data.reload();
                }}
              />
            </Modal>
          )}
        </>
      )}
    </div>
  );
}
function EvaluationForm({ block, onDone }: { block: C.StockBlock; onDone: (r: C.StockBlockEvaluationResult) => void }) {
  const { stock } = useStock();
  const schema = z.unknown().transform((value, ctx): C.StockBlockEvaluationRequest => {
    const raw = value as Record<string, unknown>;
    const parsed = C.StockBlockEvaluationRequestSchema.safeParse({
      ...raw,
      lossReason: raw.decision === "discard" ? raw.lossReason || undefined : undefined,
    });
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
      return z.NEVER;
    }
    if (parsed.data.decision === "release" && raw.releaseConfirmed !== true)
      ctx.addIssue({
        code: "custom",
        path: ["releaseConfirmed"],
        message: "Confirme sua decisão técnica antes de liberar",
      });
    if (parsed.data.doses > block.dosesRemaining)
      ctx.addIssue({ code: "custom", path: ["doses"], message: `Informe até ${doseLabel(block.dosesRemaining)}` });
    return parsed.data;
  });
  return (
    <StockForm
      schema={schema}
      defaults={{ decision: "", doses: null, justification: "", evidence: "", lossReason: "", releaseConfirmed: false }}
      onSave={async (v) => onDone(await stock.evaluateBlock(block.id, v))}
      label="Registrar avaliação"
    >
      <Notice>
        O sistema não avalia a adequação das doses. Registre a decisão com base na avaliação técnica e no documento que
        a sustenta.
      </Notice>
      <Field name="decision" label="Decisão técnica" options={C.STOCK_EVALUATION_DECISION_LABELS} />
      <Field
        name="doses"
        label="Doses avaliadas"
        type="number"
        help={`Até ${doseLabel(block.dosesRemaining)} restantes. Doses em pedidos pendentes não podem ser avaliadas novamente.`}
      />
      <Field name="justification" label="Justificativa técnica" type="textarea" help="De 10 a 2.000 caracteres." />
      <Field
        name="evidence"
        label="Documento que sustenta a decisão"
        help="Laudo, parecer do fabricante ou estudo de estabilidade (3 a 300 caracteres)."
      />
      <DecisionFields />
    </StockForm>
  );
}
function DecisionFields() {
  const { watch, setValue } = useFormContext();
  const decision = watch("decision");
  useEffect(() => {
    setValue("releaseConfirmed", false);
  }, [decision, setValue]);
  return (
    <div>
      {decision === "discard" && (
        <Field name="lossReason" label="Motivo da perda" options={C.STOCK_LOSS_REASON_LABELS} />
      )}
      {decision === "release" && (
        <Check
          name="releaseConfirmed"
          label="A liberação é uma decisão técnica sua, registrada com a sua justificativa. O sistema não avalia a dose."
        />
      )}
    </div>
  );
}
