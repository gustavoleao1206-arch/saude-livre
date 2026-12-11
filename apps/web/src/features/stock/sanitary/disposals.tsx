"use client";
import { useCallback, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  Section,
  Table,
  useStock,
  useLoad,
  useCursor,
  StockForm,
  Field,
  Modal,
  Stamp,
  SupplyBadge,
  Result,
} from "../shared";
import { StockAttachments } from "../attachments";
import { SanitaryState, number, day, todayIn } from "./common";

export function StockDisposalsPage() {
  return (
    <StockPage title="Descartes">
      <Disposals />
    </StockPage>
  );
}
function Disposals() {
  const { stock, unitId, can, timezone } = useStock();
  const pending = useLoad(useCallback(() => stock.pendingDisposals({ unitId }), [stock, unitId]));
  const list = useCursor(
    useCallback((cursor?: string) => stock.disposals({ unitId, cursor, limit: 20 }), [stock, unitId]),
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<C.StockDisposal>();
  const [cancelling, setCancelling] = useState(false);
  const [message, setMessage] = useState("");
  const chosen = (pending.data?.items ?? []).filter((p) => selected.includes(p.movementId));
  const refresh = () => {
    pending.reload();
    list.reload();
  };
  return (
    <>
      <Result focusKey={message}>{message}</Result>
      <Section title="Aguardando destinação">
        <p className="text-sm text-muted-foreground">
          Perdas físicas da unidade ativa nos últimos 180 dias. O descarte só é registrado ao selecionar as perdas e
          confirmar o destino.
        </p>
        <SanitaryState state={pending} />
        {pending.data && !pending.error && !pending.loading && (
          <>
            {pending.data.items.length ? (
              <Table
                caption="Perdas aguardando destinação"
                labels={[
                  ...(can("stock.loss") ? ["Selecionar"] : []),
                  "Lote",
                  "Vacina",
                  "Doses",
                  "Motivo",
                  "Registrado por e quando",
                ]}
              >
                {pending.data.items.map((p) => (
                  <tr key={p.movementId}>
                    {can("stock.loss") && (
                      <td>
                        <input
                          type="checkbox"
                          className="size-5 accent-primary"
                          aria-label={`Selecionar perda do lote ${p.lot.lotNumber}`}
                          checked={selected.includes(p.movementId)}
                          onChange={(e) =>
                            setSelected((ids) =>
                              e.target.checked ? [...ids, p.movementId] : ids.filter((id) => id !== p.movementId),
                            )
                          }
                        />
                      </td>
                    )}
                    <td>{p.lot.lotNumber}</td>
                    <td>{p.vaccineName}</td>
                    <td>{number(p.doses)}</td>
                    <td>{C.STOCK_LOSS_REASON_LABELS[p.reason]}</td>
                    <td>
                      <Stamp value={p.recorded} />
                    </td>
                  </tr>
                ))}
              </Table>
            ) : (
              <p>Nenhuma perda aguardando destinação.</p>
            )}
            {can("stock.loss") && (
              <div className="flex flex-wrap items-center gap-3">
                <p role="status">{lossesAndDoses(chosen, "selecionada", "selecionadas")}</p>
                <Button disabled={!chosen.length} onClick={() => setCreating(true)}>
                  Registrar descarte
                </Button>
              </div>
            )}
          </>
        )}
      </Section>
      <Section title="Descartes registrados">
        <SanitaryState state={{ loading: list.busy, error: list.error, reload: list.reload }} />
        {!!list.items.length && (
          <Table
            caption="Descartes registrados"
            labels={[
              "Destino",
              "Data",
              "Doses",
              "Empresa",
              "Manifesto ou certificado",
              "Registrado por",
              "Arquivos",
              "Situação",
              "Detalhe",
            ]}
          >
            {list.items.map((d) => (
              <tr key={d.id}>
                <td>{C.STOCK_DISPOSAL_DESTINATION_LABELS[d.destination]}</td>
                <td>{day(d.disposedOn)}</td>
                <td>{number(d.doses)}</td>
                <td>{d.companyName ?? "—"}</td>
                <td>{d.manifestNumber ?? "—"}</td>
                <td>
                  <Stamp value={d.created} />
                </td>
                <td>{number(d.attachments.length)}</td>
                <td>
                  <SupplyBadge warning={!!d.cancelled}>{d.cancelled ? "Cancelado" : "Registrado"}</SupplyBadge>
                  {d.cancelled && <p className="mt-2 break-words">{d.cancelled.reason}</p>}
                </td>
                <td>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDetail(d);
                      setCancelling(false);
                    }}
                  >
                    Ver detalhe<span className="sr-only"> de {day(d.disposedOn)}</span>
                  </Button>
                </td>
              </tr>
            ))}
          </Table>
        )}
        {!list.busy && !list.error && !list.items.length && <p>Nenhum descarte registrado.</p>}
        {list.next && (
          <Button variant="outline" disabled={list.busy} onClick={() => void list.more()}>
            Carregar mais
          </Button>
        )}
      </Section>
      {creating && (
        <Modal
          title="Registrar descarte"
          description="Confirme as perdas selecionadas e sua destinação formal."
          onClose={() => setCreating(false)}
        >
          <p>{lossesAndDoses(chosen)}</p>
          <StockForm
            schema={C.StockDisposalCreateRequestSchema.refine((v) => v.disposedOn <= todayIn(timezone), {
              path: ["disposedOn"],
              message: "A data do descarte não pode estar no futuro",
            })}
            defaults={{
              unitId,
              movementIds: chosen.map((p) => p.movementId),
              destination: "",
              companyName: "",
              companyDocument: "",
              manifestNumber: "",
              disposedOn: todayIn(timezone),
              note: "",
            }}
            label="Confirmar descarte"
            onSave={async (input) => {
              const saved = await stock.createDisposal(input);
              setCreating(false);
              setSelected([]);
              refresh();
              setDetail(saved);
              setMessage("Descarte registrado. Anexe o comprovante nos arquivos do detalhe.");
            }}
          >
            <DisposalSelection items={chosen} />
            <DisposalFields />
          </StockForm>
        </Modal>
      )}
      {detail && (
        <Modal
          title="Detalhe do descarte"
          description="Perdas destinadas, comprovantes e histórico do registro."
          onClose={() => {
            setDetail(undefined);
            setCancelling(false);
            list.reload();
          }}
        >
          <dl className="grid gap-3 text-sm sm:grid-cols-2">
            {Object.entries({
              Unidade: detail.unitName,
              Destino: C.STOCK_DISPOSAL_DESTINATION_LABELS[detail.destination],
              Data: day(detail.disposedOn),
              Doses: number(detail.doses),
              Empresa: detail.companyName,
              CNPJ: detail.companyDocument ? C.formatCnpj(detail.companyDocument) : null,
              "Manifesto ou certificado": detail.manifestNumber,
              Observação: detail.note,
            }).map(([label, value]) => (
              <div key={label} className="min-w-0 break-words">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value ?? "—"}</dd>
              </div>
            ))}
          </dl>
          <p className="text-sm">
            Registrado por <Stamp value={detail.created} />
          </p>
          {detail.cancelled && (
            <div className="space-y-2">
              <SupplyBadge warning>Cancelado</SupplyBadge>
              <p>{detail.cancelled.reason}</p>
              <Stamp value={detail.cancelled} />
            </div>
          )}
          <Table
            caption="Perdas deste descarte"
            labels={["Lote", "Vacina", "Doses", "Motivo", "Registrado por e quando"]}
          >
            {detail.items.map((p) => (
              <tr key={p.movementId}>
                <td>{p.lot.lotNumber}</td>
                <td>{p.vaccineName}</td>
                <td>{number(p.doses)}</td>
                <td>{C.STOCK_LOSS_REASON_LABELS[p.reason]}</td>
                <td>
                  <Stamp value={p.recorded} />
                </td>
              </tr>
            ))}
          </Table>
          {!detail.cancelled && can("stock.loss") && <p>Anexe o comprovante de destinação.</p>}
          <StockAttachments
            ownerType="disposal"
            ownerId={detail.id}
            canUpload={!detail.cancelled && can("stock.loss")}
          />
          {!detail.cancelled &&
            can("stock.adjust") &&
            (cancelling ? (
              <StockForm
                schema={C.StockDisposalCancelRequestSchema}
                defaults={{ reason: "" }}
                label="Confirmar cancelamento"
                onSave={async (input) => {
                  const cancelled = await stock.cancelDisposal(detail.id, input);
                  setDetail(cancelled);
                  setCancelling(false);
                  refresh();
                  setMessage("Descarte cancelado. As perdas voltam a aguardar destinação.");
                }}
              >
                <p>Ao cancelar, as perdas voltam a aguardar destinação.</p>
                <Field name="reason" label="Motivo do cancelamento" type="textarea" required />
              </StockForm>
            ) : (
              <Button variant="outline" onClick={() => setCancelling(true)}>
                Cancelar descarte
              </Button>
            ))}
        </Modal>
      )}
    </>
  );
}
function DisposalSelection({ items }: { items: C.StockPendingDisposal[] }) {
  const { formState } = useFormContext();
  const error = formState.errors.movementIds;
  return (
    <div className="space-y-3">
      <Table caption="Perdas selecionadas para descarte" labels={["Lote", "Vacina", "Doses", "Motivo"]}>
        {items.map((p) => (
          <tr key={p.movementId}>
            <td>{p.lot.lotNumber}</td>
            <td>{p.vaccineName}</td>
            <td>{number(p.doses)}</td>
            <td>{C.STOCK_LOSS_REASON_LABELS[p.reason]}</td>
          </tr>
        ))}
      </Table>
      {error && (
        <p role="alert" className="text-sm text-danger">
          {String(error.message)}
        </p>
      )}
    </div>
  );
}
/** "1 perda selecionada · 2 doses" (revisão do Claude: o singular e o plural). */
function lossesAndDoses(items: { doses: number }[], one = "", many = "") {
  const doses = items.reduce((n, p) => n + p.doses, 0);
  const losses =
    items.length === 1 ? `1 perda${one ? ` ${one}` : ""}` : `${number(items.length)} perdas${many ? ` ${many}` : ""}`;
  return `${losses} · ${doses === 1 ? "1 dose" : `${number(doses)} doses`}`;
}
function DisposalFields() {
  const destination = useWatch({ name: "destination" });
  return (
    <>
      <Field name="destination" label="Destino" options={C.STOCK_DISPOSAL_DESTINATION_LABELS} required />
      <Field
        name="companyName"
        label="Empresa"
        required={destination === "healthcare_waste_collection"}
        help={
          destination === "healthcare_waste_collection"
            ? "Obrigatória para coleta por empresa licenciada."
            : "Opcional."
        }
      />
      <Field name="companyDocument" label="CNPJ da empresa" format={C.formatCnpj} />
      <Field name="manifestNumber" label="Número do manifesto ou certificado" />
      <Field name="disposedOn" label="Data do descarte" type="date" required />
      <Field
        name="note"
        label={destination === "other" ? "Descrição do destino" : "Observação"}
        type="textarea"
        required={destination === "other"}
      />
    </>
  );
}
