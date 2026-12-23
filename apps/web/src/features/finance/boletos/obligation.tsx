"use client";
import { FileSearchIcon, Link2Icon, SplitIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Modal, Stamp, SupplyError, useCommerce, useLoad } from "@/features/sales/shared";
import { createBoletosData } from "../boletos-data";
import { createDocumentReadingData } from "../document-reading-data";
import { DocumentPreview } from "../documents/preview";
import { unitToday } from "../shared";
import type { FinanceOptions } from "../title-form";
import { situation } from "../workspace/title-view";
import { Chip, Details, Loading, Money, Problem, shortDate } from "../workspace/ui";
import { RemoveDialog, ReplaceDialog, UndoDialog } from "./corrections";
import { ObligationHeading } from "./groups";
import { BoletoLinkDialog } from "./link-dialog";
import { useBoletoLinking } from "./rollout";
import { ScheduleDialog } from "./schedule";
import { boletos, parcels } from "./text";

type Parcel = C.FinanceObligation["parcels"][number];
type Dialog =
  | { readonly kind: "link"; readonly draftId?: string }
  | { readonly kind: "schedule" }
  | { readonly kind: "replace" | "remove"; readonly parcel: Parcel }
  | { readonly kind: "undo"; readonly operation: C.FinanceTitleOperation };

/** O dinheiro que a compra deve ou recebe de adquirente, cliente ou paciente não tem boleto de fornecedor. */
const NO_BOLETO: readonly C.FinanceTitleOrigin[] = ["acquirer_debit", "sale_credit", "refund"];
/** Só com a chave da unidade ligada, e só na conta a pagar que pode ter boleto. */
export function useObligationSection(t: C.FinanceTitleListItem): boolean {
  return useBoletoLinking(t.unitId) && t.direction === "payable" && !NO_BOLETO.includes(t.origin);
}

/**
 * (ADR-0071) A compra inteira, por qualquer parcela dela: quantas parcelas há, qual já foi paga, qual tem boleto, o que
 * falta e o que mudou. Daqui saem "Vincular boletos" e "Parcelar saldo", sempre sobre a mesma conta.
 */
export function ObligationSection({
  title: t,
  options,
  onChange,
}: {
  title: C.FinanceTitle;
  options?: FinanceOptions;
  onChange: () => void;
}) {
  const { session, canAt } = useCommerce();
  const data = useMemo(() => createBoletosData(session), [session]);
  const files = useMemo(() => createDocumentReadingData(session), [session]);
  const { id, version } = t;
  const state = useLoad(useCallback(() => data.obligation(id), [data, id]));
  // A parcela mudou por outro caminho (baixa, aprovação, cancelamento): recarrega sem esvaziar o quadro, para a janela
  // aberta aqui e a mensagem do fim continuarem no lugar.
  const { reload } = state;
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    reload();
  }, [version, reload]);
  const [dialog, setDialog] = useState<Dialog>();
  const [message, setMessage] = useState("");
  const [error, setError] = useState<unknown>();
  const [viewing, setViewing] = useState<{ file: Blob; name: string; page: number | null }>();
  const o = state.data;
  const write = canAt(t.unitId, "finance.write");
  const today = unitToday(session.units.find((u) => u.id === t.unitId)?.timezone ?? "America/Maceio");
  const changed = (text = "") => {
    setDialog(undefined);
    setMessage(text);
    state.reload();
    onChange();
  };
  const view = async (boleto: C.FinanceBoleto) => {
    setError(undefined);
    try {
      const list = await files.attachments(id);
      const found = list.find((a) => a.id === boleto.attachmentId);
      const file = await files.attachmentFile(boleto.attachmentId!);
      setViewing({
        file: new Blob([file], { type: found?.contentType ?? "application/pdf" }),
        name: found?.fileName ?? "Boleto",
        page: boleto.page,
      });
    } catch (e) {
      setError(e);
    }
  };
  const undoable = o?.operations.find((op) => op.canUndo);
  /** A parcela da janela aberta, sempre na versão mais nova, enquanto o boleto dela for o mesmo. */
  const current = (p: Parcel) =>
    o?.parcels.find((n) => n.title.id === p.title.id && n.boleto && n.boleto.id === p.boleto?.id) ?? p;
  const common = {
    data,
    onConflict: reload,
    onClose: () => setDialog(undefined),
    onDone: (_: C.FinanceObligation, text: string) => changed(text),
  };
  return (
    <section aria-label="Parcelas e boletos" className="space-y-4 rounded-xl border bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">Parcelas e boletos</h3>
        {o && (
          <p className="text-sm text-muted-foreground">
            Uma compra, {parcels(o.parcels.length)} ·{" "}
            {o.summary.parcelsWithBoleto === 0
              ? "nenhuma com boleto"
              : `${String(o.summary.parcelsWithBoleto)} com boleto`}
          </p>
        )}
      </div>
      <Problem state={state} />
      {!o && !state.error && <Loading rows={2} />}
      <p role="status" className="text-sm text-success empty:hidden">
        {message}
      </p>
      <SupplyError error={error} />
      {o && (
        <>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm @lg:grid-cols-4">
            {(
              [
                ["Total da compra", o.summary.amount],
                ["Já pago", o.summary.settledAmount],
                ["Em aberto com boleto", o.withBoleto],
                ["Em aberto sem boleto", o.withoutBoleto],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd>
                  <Money value={value} className="font-semibold" />
                </dd>
              </div>
            ))}
          </dl>
          {(o.canLink || o.canSchedule) && (
            <div className="flex flex-wrap gap-2">
              {o.canLink && (
                <Button type="button" disabled={!options} onClick={() => setDialog({ kind: "link" })}>
                  <Link2Icon aria-hidden="true" />
                  Vincular boletos
                </Button>
              )}
              {o.canSchedule && (
                <Button type="button" variant="outline" onClick={() => setDialog({ kind: "schedule" })}>
                  <SplitIcon aria-hidden="true" />
                  Parcelar saldo
                </Button>
              )}
            </div>
          )}
          {o.drafts.map((d) => (
            <div
              key={d.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-info-soft px-3 py-2 text-sm"
            >
              <p>
                Conferência de boletos guardada: <Stamp value={d.updated} unitId={t.unitId} />
              </p>
              {write && (
                <Button
                  type="button"
                  size="sm"
                  className="h-9"
                  onClick={() => setDialog({ kind: "link", draftId: d.id })}
                >
                  Continuar
                </Button>
              )}
            </div>
          ))}
          <ol className="divide-y">
            {o.parcels.map((p) => (
              <ParcelItem
                key={p.title.id}
                parcel={p}
                total={o.parcels.length}
                current={p.title.id === id}
                canChange={write && p.state === "with_boleto" && p.title.settledAmount === "0.00"}
                onView={p.boleto?.attachmentId ? () => void view(p.boleto!) : undefined}
                onReplace={() => setDialog({ kind: "replace", parcel: p })}
                onRemove={() => setDialog({ kind: "remove", parcel: p })}
              />
            ))}
          </ol>
          {o.similar.length > 0 && (
            <section aria-label="Contas parecidas" className="space-y-3 rounded-lg bg-warning-soft p-3 text-sm">
              <p>
                <strong className="font-semibold">Confira se é a mesma compra.</strong> Há{" "}
                {o.similar.length === 1 ? "outra conta" : `outras ${String(o.similar.length)} contas`} deste fornecedor
                com o mesmo número. Nada foi juntado nem cancelado.
              </p>
              <ul className="space-y-3">
                {o.similar.map((s) => (
                  <li key={s.id} className="space-y-1">
                    <ObligationHeading target={s} level="h4" />
                    <Link
                      className="inline-flex min-h-8 items-center text-link underline"
                      href={`/financeiro/titulos/${s.id}`}
                    >
                      Abrir a outra conta
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {(o.operations.length > 0 || o.endedBoletos.length > 0) && (
            <Details title="Mudanças nas parcelas e nos boletos">
              <ol className="space-y-2 text-sm">
                {o.operations.map((op) => (
                  <li key={op.id} className="space-y-1">
                    <p>
                      <span className="font-medium">{C.TITLE_OPERATION_KIND_LABELS[op.kind]}</span>
                      {op.boletos > 0 && ` (${boletos(op.boletos)})`}: <Stamp value={op.recorded} unitId={t.unitId} />.{" "}
                      {op.parcelsBefore === op.parcelsAfter
                        ? `${parcels(op.parcelsAfter)}.`
                        : `De ${parcels(op.parcelsBefore)} para ${String(op.parcelsAfter)}.`}{" "}
                      Saldo mantido em <Money value={op.balance} />.{op.undoneAt && " Desfeita depois."}
                    </p>
                    {op.reason && <p className="text-muted-foreground">Motivo: {op.reason}</p>}
                    {op.id === undoable?.id && (
                      <button
                        type="button"
                        className="min-h-6 font-medium text-danger underline"
                        onClick={() => setDialog({ kind: "undo", operation: op })}
                      >
                        Desfazer esta mudança
                      </button>
                    )}
                  </li>
                ))}
              </ol>
              {o.endedBoletos.length > 0 && (
                <ul aria-label="Boletos que não valem mais" className="space-y-1 border-t pt-3 text-sm">
                  {o.endedBoletos.map((b) => (
                    <li key={b.id}>
                      {C.BOLETO_STATUS_LABELS[b.status]}: <Money value={b.amount} />, vencia em {shortDate(b.dueOn)}
                      {b.codeTail && `, código com final ${b.codeTail}`}.
                      {b.ended && (
                        <span className="text-muted-foreground">
                          {" "}
                          <Stamp value={b.ended} unitId={t.unitId} />: {b.ended.reason}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </Details>
          )}
        </>
      )}
      {dialog?.kind === "link" && o && (
        <BoletoLinkDialog
          unitId={o.summary.unitId}
          options={options}
          targetId={o.summary.id}
          draftId={dialog.draftId}
          onClose={() => {
            setDialog(undefined);
            state.reload();
          }}
          onChange={onChange}
        />
      )}
      {dialog?.kind === "schedule" && o && (
        <ScheduleDialog
          obligation={o}
          data={data}
          onConflict={reload}
          onClose={() => setDialog(undefined)}
          onDone={(next) => changed(`Saldo dividido em ${parcels(next.parcels.length)}. O total da compra não mudou.`)}
        />
      )}
      {dialog?.kind === "undo" && <UndoDialog {...common} operation={dialog.operation} />}
      {dialog?.kind === "remove" && <RemoveDialog {...common} parcel={current(dialog.parcel)} />}
      {dialog?.kind === "replace" && <ReplaceDialog {...common} parcel={current(dialog.parcel)} today={today} />}
      {viewing && (
        <Modal wide title="Boleto" description={viewing.name} onClose={() => setViewing(undefined)}>
          <DocumentPreview file={viewing.file} name={viewing.name} page={viewing.page} />
        </Modal>
      )}
    </section>
  );
}

function ParcelItem({
  parcel: { title: t, state, boleto },
  total,
  current,
  canChange,
  onView,
  onReplace,
  onRemove,
}: {
  parcel: Parcel;
  total: number;
  current: boolean;
  canChange: boolean;
  onView?: () => void;
  onReplace: () => void;
  onRemove: () => void;
}) {
  const paid = situation(t);
  const adjustments = boleto
    ? (
        [
          ["juros", boleto.interest],
          ["multa", boleto.fine],
          ["desconto", boleto.discount],
          ["retido", boleto.withheld],
        ] as const
      ).filter(([, v]) => v !== "0.00")
    : [];
  const name = `parcela ${String(t.installment)}`;
  return (
    <li aria-current={current || undefined} className="space-y-1.5 py-3 text-sm first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="font-medium">
          {total > 1 && `Parcela ${String(t.installment)} de ${String(total)} · `}
          {t.dueOn ? `vence em ${shortDate(t.dueOn)}` : "sem vencimento"}
          {current && total > 1 && <span className="font-normal text-muted-foreground"> · aberta aqui</span>}
        </p>
        <Money value={t.amount} className="font-semibold" />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Chip tone={paid.tone}>{paid.text}</Chip>
        <span className="text-muted-foreground">
          {boleto
            ? [
                "Com boleto",
                boleto.codeTail && `código com final ${boleto.codeTail}`,
                boleto.bankCode && `banco ${boleto.bankCode}`,
              ]
                .filter(Boolean)
                .join(" · ")
            : state === "paid"
              ? "Paga sem boleto vinculado"
              : state === "with_boleto"
                ? "Com o código do boleto na conta"
                : "Sem boleto"}
        </span>
      </div>
      {boleto && adjustments.length > 0 && (
        <p className="text-muted-foreground">
          Boleto de <Money value={boleto.amount} />, com{" "}
          {adjustments.map(([label, value], i) => (
            <span key={label}>
              {i > 0 && ", "}
              {label} de <Money value={value} />
            </span>
          ))}
          {boleto.differenceReason && `: ${boleto.differenceReason}`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {!current && (
          <Link className="inline-flex min-h-8 items-center text-link underline" href={`/financeiro/titulos/${t.id}`}>
            Abrir a {name}
          </Link>
        )}
        {onView && (
          <button type="button" className="inline-flex min-h-8 items-center gap-1 text-link underline" onClick={onView}>
            <FileSearchIcon aria-hidden="true" className="size-4" />
            Ver o boleto<span className="sr-only"> da {name}</span>
          </button>
        )}
        {canChange && boleto && (
          <>
            <button type="button" className="min-h-8 text-link underline" onClick={onReplace}>
              Trocar o boleto<span className="sr-only"> da {name}</span>
            </button>
            <button type="button" className="min-h-8 text-danger underline" onClick={onRemove}>
              Tirar o boleto<span className="sr-only"> da {name}</span>
            </button>
          </>
        )}
      </div>
    </li>
  );
}

/** As parcelas da compra dentro da lista: abre sob a linha, sem sair da página. */
export function ObligationParcels({ titleId }: { titleId: string }) {
  const { session } = useCommerce();
  const data = useMemo(() => createBoletosData(session), [session]);
  const state = useLoad(useCallback(() => data.obligation(titleId), [data, titleId]));
  const o = state.data;
  return (
    <div className="space-y-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">
      <Problem state={state} />
      {!o && !state.error && <p role="status">Abrindo as parcelas…</p>}
      {o && (
        <>
          <p>
            Uma compra de <Money value={o.summary.amount} className="font-semibold" /> em {parcels(o.parcels.length)}:
          </p>
          <ol className="divide-y">
            {o.parcels.map((p) => (
              <li key={p.title.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-1.5">
                <Link className="min-h-6 text-link underline" href={`/financeiro/pagar?conta=${p.title.id}`}>
                  {p.title.installment}ª · {p.title.dueOn ? shortDate(p.title.dueOn) : "sem vencimento"}
                </Link>
                <span className="text-muted-foreground">
                  {situation(p.title).text} · {C.BOLETO_PARCEL_STATE_LABELS[p.state]}
                </span>
                <Money value={p.title.amount} className="font-medium" />
              </li>
            ))}
          </ol>
        </>
      )}
    </div>
  );
}

/** As conferências começadas e não terminadas da unidade: a pessoa volta de onde parou. */
export function OpenBoletoDrafts({
  unitId,
  options,
  refreshKey,
  onChange,
}: {
  unitId: string;
  options?: FinanceOptions;
  /** Muda quando outra janela pode ter criado ou terminado uma conferência. */
  refreshKey: unknown;
  onChange: () => void;
}) {
  const { session } = useCommerce();
  const data = useMemo(() => createBoletosData(session), [session]);
  const state = useLoad(useCallback(() => data.drafts(unitId), [data, unitId]));
  const { reload } = state;
  const seen = useRef(refreshKey);
  useEffect(() => {
    if (seen.current === refreshKey) return;
    seen.current = refreshKey;
    reload();
  }, [refreshKey, reload]);
  const [open, setOpen] = useState<string>();
  const items = (state.data ?? []).filter((d) => d.boletos > 0 || d.files > 0);
  return (
    <>
      {items.length > 0 && (
        <Details
          title="Conferências de boletos para continuar"
          aside={items.length === 1 ? "1 guardada" : `${String(items.length)} guardadas`}
        >
          <ul className="divide-y">
            {items.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                <p className="min-w-0 break-words">
                  <span className="font-medium">
                    {boletos(d.boletos)}
                    {d.targetLabel && `: ${d.targetLabel}`}
                  </span>
                  <span className="block text-muted-foreground">
                    <Stamp value={d.updated} unitId={d.unitId} />
                  </span>
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-9"
                  disabled={!options}
                  onClick={() => setOpen(d.id)}
                >
                  Continuar<span className="sr-only"> a conferência de {boletos(d.boletos)}</span>
                </Button>
              </li>
            ))}
          </ul>
        </Details>
      )}
      {open && (
        <BoletoLinkDialog
          unitId={unitId}
          options={options}
          draftId={open}
          onClose={() => {
            setOpen(undefined);
            state.reload();
          }}
          onChange={onChange}
        />
      )}
    </>
  );
}
