"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import { useFieldArray, useFormContext } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { QuarantineForm } from "./quality/quarantine";
import { QualityLoadState, QualityListState } from "./quality/states";
import { MinimumSuggestions } from "./replenishment/minimums";
import { LotActions } from "./lot-actions";
import { PendingOpeningLines, PendingOpeningNotice, pendingOpeningInput } from "./pending/opening";
import { PendingLoadState } from "./pending/states";
import { LinesError, PendingIdentity, pendingHref } from "./pending/common";
import { unitsWithPermission } from "@/lib/session/unit-permissions";
import { useStockLocation, validId } from "./center/url";
import {
  StockPage,
  useStock,
  useCursor,
  ListState,
  Section,
  Field,
  Filter,
  Modal,
  StockForm,
  Notice,
  Result,
  Stamp,
  doseLabel,
  dateLabel,
  formatMoney,
  SupplyBadge,
  useLoad,
  LoadState,
  useSupplies,
  allPages,
  optionsFor,
  brazilianMoneySchema,
  Table,
} from "./shared";
export function ApprovalsPage() {
  return (
    <StockPage title="Aprovações do estoque">
      <Approvals />
    </StockPage>
  );
}
function Approvals() {
  const { stock, unitId: activeUnitId, session } = useStock();
  const requested = validId(useStockLocation().params.get("unidade"));
  const unit = unitsWithPermission(session, "stock.read").find((u) => u.id === requested);
  const unitId = unit?.id ?? activeUnitId;
  const [kind, setKind] = useState(""),
    [status, setStatus] = useState("pending"),
    [mine, setMine] = useState(() => session.permissions.includes("stock.adjust")),
    [targetId, setTargetId] = useState(""),
    [decision, setDecision] = useState<{ row: C.StockRequest; approve: boolean } | null>(null),
    [result, setResult] = useState("");
  const scrolledTarget = useRef("");
  useEffect(() => {
    const syncHash = () => {
      const id = window.location.hash.slice(1);
      scrolledTarget.current = "";
      setTargetId(id);
      if (id) {
        setMine(false);
        setStatus("");
      }
    };
    syncHash();
    window.addEventListener("hashchange", syncHash);
    return () => window.removeEventListener("hashchange", syncHash);
  }, []);
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.requests({
          unitId,
          kind: (kind || undefined) as C.StockRequestKind | undefined,
          status: (status || undefined) as C.StockRequestStatus | undefined,
          awaitingMyDecision: mine ? "true" : undefined,
          cursor,
        }),
      [stock, unitId, kind, status, mine],
    ),
  );
  useEffect(() => {
    if (!targetId || list.busy || scrolledTarget.current === targetId) return;
    const target = document.getElementById(targetId);
    if (target) {
      target.scrollIntoView({ block: "center" });
      scrolledTarget.current = targetId;
    } else if (list.next) void list.more();
  }, [targetId, list]);
  return (
    <>
      <Result>{result}</Result>
      <Notice>A decisão altera o estoque. Quem pediu não aprova.</Notice>
      {unit && unit.id !== activeUnitId && (
        <p className="rounded-xl bg-secondary p-3 text-sm text-secondary-foreground">
          Consulta de <strong>{unit.name}</strong>.{" "}
          <Link className="underline" href="/estoque/aprovacoes">
            Voltar à unidade ativa
          </Link>
        </p>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        <Filter
          label="Tipo de pedido"
          value={kind}
          onChange={setKind}
          options={{ "": "Todos", ...C.STOCK_REQUEST_KIND_LABELS }}
        />
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ "": "Todas", ...C.STOCK_REQUEST_STATUS_LABELS }}
        />
      </div>
      <label className="flex gap-2 font-medium">
        <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
        Aguardando minha decisão
      </label>
      <ListState list={list} />
      {list.items.map((r) => (
        <article id={r.id} key={r.id} className="surface space-y-3 p-5">
          <h2 className="text-lg font-semibold">{C.STOCK_REQUEST_KIND_LABELS[r.kind]}</h2>
          <p>
            {r.unitName} · {C.STOCK_REQUEST_STATUS_LABELS[r.status]}
          </p>
          <p>{r.reason}</p>
          <RequestDetails request={r} />
          <p>
            <Stamp value={r.requested} />
          </p>
          {["loss", "opening"].includes(r.kind) && (
            <RecordControls
              label={`${C.STOCK_REQUEST_KIND_LABELS[r.kind]} · ${r.unitName}`}
              remove={{
                effect: "cancel",
                recordName: "este pedido",
                reason: { kind: "text" },
                description:
                  "O pedido será rejeitado com o motivo, sem apagar o histórico nem lançar saldo. Na perda pendente, a rejeição libera o bloqueio do pedido.",
                disabledReason:
                  r.status !== "pending"
                    ? "Este pedido já foi decidido."
                    : !r.canDecide
                      ? r.requested.userId === session.user.id
                        ? "Quem pediu não pode decidir o próprio pedido."
                        : "Precisa da permissão de ajuste."
                      : null,
                onConfirm: async (reason) => {
                  await stock.rejectRequest(r.id, { reason });
                  setResult("Pedido rejeitado");
                  list.reload();
                },
              }}
            />
          )}
          {r.canDecide ? (
            <div className="flex gap-2">
              <Button
                aria-label={`Aprovar pedido ${r.id} — ${r.unitName}`}
                onClick={() => setDecision({ row: r, approve: true })}
              >
                Aprovar
              </Button>
              {!["loss", "opening"].includes(r.kind) && (
                <Button
                  aria-label={`Rejeitar pedido ${r.id} — ${r.unitName}`}
                  variant="outline"
                  onClick={() => setDecision({ row: r, approve: false })}
                >
                  Rejeitar
                </Button>
              )}
            </div>
          ) : (
            r.status === "pending" && (
              <Notice>
                {r.requested.userId === session.user.id ? "Quem pediu não aprova" : "Precisa da permissão de ajuste"}
              </Notice>
            )
          )}
        </article>
      ))}
      {decision && (
        <Modal
          title={decision.approve ? "Aprovar pedido do estoque" : "Rejeitar pedido do estoque"}
          onClose={() => setDecision(null)}
        >
          <p>
            {C.STOCK_REQUEST_KIND_LABELS[decision.row.kind]} · {decision.row.reason}
          </p>
          <StockForm
            schema={decision.approve ? C.StockRequestDecisionRequestSchema : C.StockRequestRejectRequestSchema}
            confirmationUnit={decision.row.unitId}
            defaults={{ reason: "" }}
            onSave={async (v) => {
              if (decision.approve) await stock.approveRequest(decision.row.id, v);
              else await stock.rejectRequest(decision.row.id, { reason: v.reason! });
              setDecision(null);
              setResult(decision.approve ? "Pedido aprovado e estoque atualizado" : "Pedido rejeitado");
              list.reload();
            }}
          >
            <Field
              name="reason"
              label={decision.approve ? "Motivo (opcional)" : "Motivo da rejeição"}
              type="textarea"
            />
          </StockForm>
        </Modal>
      )}
    </>
  );
}
function RequestDetails({ request: r }: { request: C.StockRequest }) {
  const { stock } = useStock();
  const { catalog } = useSupplies();
  const details = useLoad(
    useCallback(async () => {
      const [receipt, products] = await Promise.all([
        r.receiptId && (r.kind === "receipt_reversal" || r.kind === "supplier_return")
          ? stock.receipt(r.receiptId)
          : Promise.resolve(null),
        ["opening", "pending_completion"].includes(r.kind)
          ? Promise.all(
              [...new Set(r.lines.filter((l) => !l.lot).map((l) => l.productId))].map((id) => catalog.getProduct(id)),
            )
          : Promise.resolve([]),
      ]);
      return { receipt, products };
    }, [stock, catalog, r]),
  );
  return (
    <div className="space-y-3">
      <LoadState state={details} />
      {r.kind === "lot_expiry_correction" && (
        <>
          {r.lines.map((l, i) => (
            <p key={i}>
              Lote {l.lotNumber} · Validade atual {dateLabel(l.lot?.expiresOn ?? l.expiresOn)} → nova{" "}
              {dateLabel(r.newExpiresOn)}
            </p>
          ))}
          <Notice>Vale para o lote em toda a rede</Notice>
        </>
      )}
      {r.kind === "supplier_return" && (
        <>
          <p className="break-words">
            Chave da NF de devolução: {r.returnInvoiceKey?.match(/.{1,4}/g)?.join(" ") ?? "Não informada"}
          </p>
          <p>
            Fornecedor:{" "}
            {r.supplier?.name ??
              details.data?.receipt?.supplier.name ??
              (r.receiptId
                ? details.loading
                  ? "Carregando recebimento…"
                  : "Não foi possível consultar o recebimento"
                : "Não informado no pedido; sem recebimento vinculado")}
          </p>
        </>
      )}
      {r.kind === "loss" && r.lossReason && <p>Motivo da perda: {C.STOCK_LOSS_REASON_LABELS[r.lossReason]}</p>}
      {r.kind === "receipt_reversal" && r.receiptId && (
        <Link className="underline" href={`/estoque/recebimentos/${r.receiptId}`}>
          {details.data?.receipt ? `NF ${details.data.receipt.invoice.number} — ver recebimento` : "Ver recebimento"}
        </Link>
      )}
      {r.kind === "opening" && r.pendingLines.length > 0 && (
        <section className="space-y-3">
          <h3 className="font-semibold">Linhas com cadastro pendente</h3>
          {r.pendingLines.map((line, i) => (
            <div key={i} className="rounded-lg border p-3 space-y-2">
              <p className="font-medium">{line.vaccine.name}</p>
              <PendingIdentity item={line} />
              <p>{doseLabel(line.doses)}</p>
              {line.pendingItemId && (
                <Link className="underline" href={pendingHref(line.pendingItemId)}>
                  Ver cadastro pendente
                </Link>
              )}
            </div>
          ))}
        </section>
      )}
      {r.kind === "pending_completion" && (
        <>
          {r.pendingItem && (
            <div className="space-y-2">
              <p>
                {r.pendingItem.vaccineName} · {r.pendingItem.sourceDescription}
              </p>
              <p>Código antigo: {r.pendingItem.legacyCode ?? "Não informado"}</p>
              <p>Doses restantes: {new Intl.NumberFormat("pt-BR").format(r.pendingItem.dosesRemaining)}</p>
              <Link className="underline" href={pendingHref(r.pendingItem.id)}>
                Ver cadastro pendente
              </Link>
            </div>
          )}
          <Notice>
            Ao aprovar, as doses passam do cadastro pendente para o lote. Validade vencida entra bloqueada como vencida.
          </Notice>
        </>
      )}
      {r.kind !== "lot_expiry_correction" && (
        <ul className="space-y-2">
          {r.lines.map((l, i) => {
            const product = l.lot?.product ?? details.data?.products.find((p) => p.id === l.productId);
            return (
              <li key={i}>
                {["opening", "pending_completion"].includes(r.kind) && (
                  <span>
                    Apresentação:{" "}
                    {product
                      ? `${product.tradeName} · ${product.manufacturer} · ${doseLabel(product.dosesPerVial)} por frasco`
                      : details.loading
                        ? "Carregando apresentação…"
                        : "Não foi possível consultar a apresentação"}{" "}
                    ·{" "}
                  </span>
                )}
                Lote {l.lotNumber} · Validade {dateLabel(l.expiresOn)} · {doseLabel(l.doses)}
                {l.documentedCost && (
                  <p className="break-words text-sm">
                    Custo documentado de {formatMoney(l.documentedCost.unitCostPerDose, 4)} por dose ·{" "}
                    {l.documentedCost.reference}
                  </p>
                )}
              </li>
            );
          })}
          {r.consumables.map(({ consumable, quantity }) => (
            <li key={consumable.id}>
              {consumable.name} · {C.consumableQuantityText(quantity, consumable.unit)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
export function BlocksPage() {
  return (
    <StockPage title="Bloqueios de estoque">
      <Blocks />
    </StockPage>
  );
}
function Blocks() {
  const { stock, unitId, can } = useStock();
  const [quarantine, setQuarantine] = useState(false);
  const [origin, setOrigin] = useState("");
  const [result, setResult] = useState<{ text: string; id?: string }>();
  const list = useCursor(
    useCallback(
      (cursor?: string) =>
        stock.blocks({
          unitId,
          origin: (origin || undefined) as C.StockBlockOrigin | undefined,
          active: "true",
          cursor,
        }),
      [stock, unitId, origin],
    ),
  );
  const bs = useLoad(
    useCallback(
      () => allPages(async (cursor) => stock.balances({ unitId, includeEmpty: "true", cursor })),
      [stock, unitId],
    ),
  );
  return (
    <>
      <Result focusKey={result}>
        {result && (
          <>
            {result.text}{" "}
            {result.id && (
              <Link className="underline" href={`/estoque/aprovacoes#${result.id}`}>
                Ver aprovação
              </Link>
            )}
          </>
        )}
      </Result>
      {(can("stock.block") || can("stock.quality.release")) && (
        <Button onClick={() => setQuarantine(true)}>Pôr em quarentena</Button>
      )}
      {quarantine && (
        <Modal title="Pôr em quarentena" onClose={() => setQuarantine(false)}>
          <QualityLoadState state={bs} />
          {bs.data && !bs.loading && !bs.error && (
            <QuarantineForm
              balances={bs.data}
              onDone={() => {
                setQuarantine(false);
                setResult({ text: "Quarentena registrada. Aguardando avaliação técnica." });
                list.reload();
                bs.reload();
              }}
            />
          )}
        </Modal>
      )}
      <Filter
        label="Origem do bloqueio"
        value={origin}
        onChange={setOrigin}
        options={{ "": "Todas", ...C.STOCK_BLOCK_ORIGIN_LABELS }}
      />
      <QualityListState list={list} />
      <QualityLoadState state={bs} />
      {list.items.map((b) => (
        <article key={b.id} className="surface min-w-0 space-y-3 break-words p-5">
          <h2 className="font-semibold">
            <Link href={`/estoque/bloqueios/${b.id}`} className="underline">
              {b.lot.product.vaccineName} · {b.lot.lotNumber}
            </Link>
          </h2>
          <SupplyBadge warning>{C.STOCK_BLOCK_ORIGIN_LABELS[b.origin]}</SupplyBadge>
          <p>{doseLabel(b.dosesInitial)} iniciais</p>
          {b.quarantineReason && <p>{C.STOCK_QUARANTINE_REASON_LABELS[b.quarantineReason]}</p>}
          {b.awaitingEvaluation && <SupplyBadge warning>Aguardando avaliação técnica</SupplyBadge>}
          <p>
            {b.affectedAppointments === 1 ? "1 agendamento afetado" : `${b.affectedAppointments} agendamentos afetados`}
          </p>
          {C.isEvaluatedBlockOrigin(b.origin) && can("stock.quality.release") && (
            <Link href={`/estoque/bloqueios/${b.id}`} className="underline">
              Avaliar
            </Link>
          )}
          <p>
            {doseLabel(b.dosesRemaining)} restantes · {b.reason}
          </p>
          <p>
            <Stamp value={b.created} />
          </p>
          {!C.isEvaluatedBlockOrigin(b.origin) && bs.data?.find((v) => v.lot.id === b.lot.id) && (
            <LotActions
              balance={bs.data.find((v) => v.lot.id === b.lot.id)!}
              block={b}
              onResult={setResult}
              onDone={() => {
                list.reload();
                bs.reload();
              }}
            />
          )}
          {!C.isEvaluatedBlockOrigin(b.origin) && (b.origin === "expired" || !b.canRelease) && (
            <p className="text-sm text-muted-foreground">
              {b.origin === "expired" ? "Termina só pelo descarte" : "A liberação depende da permissão da origem"}
              {b.origin === "pending_loss" ? "; decida o pedido em Aprovações" : ""}.
            </p>
          )}
        </article>
      ))}
    </>
  );
}
export function RecallsPage() {
  return (
    <StockPage title="Recolhimentos">
      <Recalls />
    </StockPage>
  );
}
function Recalls() {
  const { stock, session, can: canUnit } = useStock(),
    { catalog } = useSupplies();
  const can = session.networkPermissions.includes("stock.recall.manage");
  const [edit, setEdit] = useState<C.StockRecall | "new" | null>(null),
    [result, setResult] = useState("");
  const list = useCursor(useCallback((cursor?: string) => stock.recalls({ cursor }), [stock]));
  const vaccines = useLoad(useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor })), [catalog]));
  return (
    <>
      <Result>{result}</Result>
      {can && <Button onClick={() => setEdit("new")}>Registrar recolhimento</Button>}
      <ListState list={list} />
      {list.items.map((r) => (
        <article id={r.id} key={r.id} className="surface space-y-3 p-5">
          <h2 className="font-semibold">
            {r.vaccineName ?? r.manufacturer} · {r.lotNumber}
          </h2>
          <p>{r.reason}</p>
          <SupplyBadge warning={r.active}>{r.active ? "Ativo" : "Encerrado"}</SupplyBadge>
          <p>{r.affectedBalances} saldos afetados</p>
          {canUnit("stock.read") && (
            <Link className="underline" href={`/estoque/recolhimentos/${r.id}/relatorio`}>
              Relatório
            </Link>
          )}
          <Stamp value={r.created} />
          <RecordControls
            label={`Recolhimento ${r.lotNumber}`}
            remove={{
              onSelect: () => setEdit(r),
              disabledReason: !can
                ? "Sem permissão para gerir recolhimentos."
                : !r.active
                  ? "Este recolhimento já foi encerrado."
                  : null,
            }}
          />
        </article>
      ))}
      {edit && (
        <Modal
          title={edit === "new" ? "Registrar recolhimento" : "Encerrar recolhimento"}
          onClose={() => setEdit(null)}
        >
          {edit === "new" ? (
            <StockForm
              schema={C.StockRecallCreateRequestSchema}
              defaults={{ vaccineId: null, manufacturer: "", lotNumber: "", reason: "" }}
              onSave={async (v) => {
                await stock.createRecall(v);
                setEdit(null);
                setResult("Recolhimento registrado e lotes bloqueados");
                list.reload();
              }}
            >
              <Notice>Bloqueia o lote em todas as unidades, inclusive entradas futuras.</Notice>
              <Field name="vaccineId" label="Vacina" options={optionsFor(vaccines.data ?? [])} />
              <Field name="manufacturer" label="Fabricante (alternativa à vacina)" />
              <Field name="lotNumber" label="Número do lote" format={C.normalizeLotNumber} />
              <Field name="reason" label="Motivo" type="textarea" />
            </StockForm>
          ) : (
            <StockForm
              schema={C.StockRecallEndRequestSchema}
              defaults={{ reason: "" }}
              onSave={async (v) => {
                await stock.endRecall(edit.id, v);
                setEdit(null);
                setResult(
                  "Recolhimento encerrado. Outros recolhimentos, bloqueios de qualidade e lotes vencidos continuam retendo doses.",
                );
                list.reload();
              }}
            >
              <Field name="reason" label="Motivo do encerramento" type="textarea" />
            </StockForm>
          )}
        </Modal>
      )}
    </>
  );
}
export function OpeningPage() {
  return (
    <StockPage title="Saldo inicial" permission="stock.receive">
      <Opening />
    </StockPage>
  );
}
function Opening() {
  const { stock, unitId } = useStock(),
    { catalog } = useSupplies();
  const [result, setResult] = useState<string>();
  const products = useLoad(
    useCallback(() => allPages((cursor) => catalog.listProducts({ cursor, status: "active" })), [catalog]),
  );
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor, status: "active" })), [catalog]),
  );
  const schema = z
    .object({
      unitId: z.string(),
      reason: z.string(),
      pendingLines: z.array(pendingOpeningInput),
      lines: z.array(
        z.object({
          productId: z.string(),
          lotNumber: z.string(),
          expiresOn: z.string().transform((v) => C.expiryFromMonthYear(v) ?? v),
          manufacturedOn: z.string(),
          doses: z.number(),
          unitCostPerDose: z.union([z.literal(""), brazilianMoneySchema(4)]),
        }),
      ),
    })
    .transform((v): C.StockOpeningRequest => v)
    .pipe(C.StockOpeningRequestSchema);
  return (
    <Section title="Entrada de implantação">
      <Notice>
        O saldo inicial só vale na implantação da unidade, antes do primeiro movimento. Depois, corrija as diferenças
        pelo inventário.
      </Notice>
      <Notice>O saldo só muda após aprovação de outra pessoa com permissão de ajuste.</Notice>
      <PendingOpeningNotice />
      <PendingLoadState state={products} />
      <PendingLoadState state={vaccines} />
      <Result>
        {result && (
          <>
            Saldo inicial enviado para aprovação.{" "}
            <Link className="underline" href={`/estoque/aprovacoes#${result}`}>
              Ver aprovação
            </Link>
          </>
        )}
      </Result>
      <StockForm
        schema={schema}
        key={unitId}
        disabled={products.loading || vaccines.loading || !!products.error || !!vaccines.error}
        defaults={{ unitId, reason: "", lines: [openingLine], pendingLines: [] }}
        onSave={async (v) => {
          const r = await stock.requestOpening(v);
          setResult(r.id);
        }}
      >
        <OpeningLines products={products.data ?? []} />
        <PendingOpeningLines vaccines={vaccines.data ?? []} />
        <Field name="reason" label="Motivo" type="textarea" />
      </StockForm>
    </Section>
  );
}
const openingLine = { productId: "", lotNumber: "", expiresOn: "", manufacturedOn: "", doses: 1, unitCostPerDose: "" };
function OpeningLines({ products }: { products: C.VaccineProduct[] }) {
  const { control } = useFormContext(),
    { fields, append, remove } = useFieldArray({ control, name: "lines" });
  return (
    <>
      <LinesError related="pendingLines" />
      {fields.map((f, i) => (
        <fieldset key={f.id} className="min-w-0 rounded-lg border p-4 space-y-3" aria-describedby="lines-error">
          <legend>Linha {i + 1}</legend>
          <Field name={`lines.${i}.productId`} label="Apresentação" options={optionsFor(products)} />
          <Field name={`lines.${i}.lotNumber`} label="Lote" format={C.normalizeLotNumber} />
          <Field name={`lines.${i}.expiresOn`} label="Validade (aaaa-mm-dd ou mês/ano)" />
          <Field name={`lines.${i}.manufacturedOn`} label="Fabricação" type="date" />
          <Field name={`lines.${i}.doses`} label="Quantidade de doses" type="number" />
          <Field name={`lines.${i}.unitCostPerDose`} label="Custo por dose (opcional)" type="money" />
          <Button type="button" variant="ghost" onClick={() => remove(i)}>
            Remover linha {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button type="button" variant="outline" onClick={() => append(openingLine)}>
        Adicionar linha
      </Button>
    </>
  );
}
export function MinimumsPage() {
  return (
    <StockPage title="Mínimo, ideal e máximo">
      <Minimums />
    </StockPage>
  );
}
function Minimums() {
  const { stock, unitId, can } = useStock(),
    [result, setResult] = useState("");
  const data = useLoad(useCallback(() => stock.minimums({ unitId }), [stock, unitId]));
  const schema = z
    .object({
      minimums: z.array(
        z.object({
          vaccineId: z.string(),
          minDoses: z.number().nullable(),
          idealDoses: z.number().nullable(),
          maxDoses: z.number().nullable(),
        }),
      ),
    })
    .transform((value, ctx): C.StockMinimumsUpdateRequest => {
      // Valida cada linha no índice original: linhas vazias não deslocam mensagens dos campos.
      value.minimums.forEach((item, index) => {
        if (item.minDoses === null) {
          if (item.idealDoses !== null || item.maxDoses !== null)
            ctx.addIssue({
              code: "custom",
              path: ["minimums", index, "minDoses"],
              message: "Informe o mínimo para definir ideal ou máximo",
            });
          return;
        }
        const parsed = C.StockMinimumsUpdateRequestSchema.safeParse({ unitId, minimums: [item] });
        if (!parsed.success)
          for (const issue of parsed.error.issues)
            ctx.addIssue({ code: "custom", path: ["minimums", index, ...issue.path.slice(2)], message: issue.message });
      });
      return {
        unitId,
        minimums: value.minimums
          .filter((item) => item.minDoses !== null)
          .map((item) => ({ ...item, minDoses: item.minDoses! })),
      };
    })
    .pipe(C.StockMinimumsUpdateRequestSchema);
  return (
    <Section title="Parâmetros por vacina da unidade">
      <p className="text-sm text-muted-foreground">
        Crítico abaixo de metade do mínimo ou com cobertura menor que {C.STOCK_CENTER_RULES.criticalCoverageDays} dias;
        baixo abaixo do mínimo; excesso acima do máximo. Sem mínimo, baixo com cobertura menor que{" "}
        {C.STOCK_CENTER_RULES.lowCoverageDays} dias; sem máximo, excesso acima de{" "}
        {C.STOCK_CENTER_RULES.excessCoverageDays} dias.
      </p>
      <LoadState state={data} />
      <Result>{result}</Result>
      {data.data &&
        (can("stock.settings.manage") ? (
          <StockForm
            key={JSON.stringify(data.data.items)}
            schema={schema}
            defaults={{ minimums: data.data.items }}
            label="Salvar"
            onSave={async (v) => {
              await stock.updateMinimums(v);
              setResult("Tabela de mínimos salva");
              data.reload();
            }}
          >
            <MinimumSuggestions editable />
            <p className="text-sm text-muted-foreground">
              Deixe vazio para não definir mínimo. A tabela inteira será salva.
            </p>
            {data.data.items.map((m, i) => (
              <div key={m.vaccineId} id={m.vaccineId}>
                <h3 className="mb-3 font-medium">{m.vaccineName}</h3>
                <div className="grid gap-3 sm:grid-cols-3">
                  <Field name={`minimums.${i}.minDoses`} label={`${m.vaccineName} — mínimo em doses`} type="number" />
                  <Field name={`minimums.${i}.idealDoses`} label={`${m.vaccineName} — ideal em doses`} type="number" />
                  <Field name={`minimums.${i}.maxDoses`} label={`${m.vaccineName} — máximo em doses`} type="number" />
                </div>
                <RecordControls
                  label={m.vaccineName}
                  edit={{ onSelect: () => document.getElementById(m.vaccineId)?.querySelector("input")?.focus() }}
                  remove={{
                    effect: "cancel",
                    recordName: "este mínimo",
                    description:
                      "O mínimo desta vacina será zerado e seu ideal e máximo removidos. As outras vacinas e o histórico permanecem preservados.",
                    disabledReason:
                      (m.minDoses === 0 || m.minDoses === null) && m.idealDoses === null && m.maxDoses === null
                        ? "Não há parâmetros para zerar."
                        : null,
                    onConfirm: async () => {
                      const current = await stock.minimums({ unitId });
                      await stock.updateMinimums({
                        unitId,
                        minimums: current.items
                          .filter((v) => v.minDoses !== null)
                          .map((v) => ({
                            vaccineId: v.vaccineId,
                            minDoses: v.vaccineId === m.vaccineId ? 0 : v.minDoses!,
                            idealDoses: v.vaccineId === m.vaccineId ? null : v.idealDoses,
                            maxDoses: v.vaccineId === m.vaccineId ? null : v.maxDoses,
                          })),
                      });
                      setResult("Tabela de mínimos salva");
                      data.reload();
                    },
                  }}
                />
              </div>
            ))}
          </StockForm>
        ) : (
          <>
            <MinimumSuggestions />
            <Table caption="Mínimos por vacina" labels={["Vacina", "Mínimo", "Ideal", "Máximo", "Ações"]}>
              {data.data.items.map((m) => (
                <tr key={m.vaccineId}>
                  <td>{m.vaccineName}</td>
                  <td>{m.minDoses === null ? "—" : doseLabel(m.minDoses)}</td>
                  <td>{m.idealDoses === null ? "—" : doseLabel(m.idealDoses)}</td>
                  <td>{m.maxDoses === null ? "—" : doseLabel(m.maxDoses)}</td>
                  <td>
                    <RecordControls
                      label={m.vaccineName}
                      edit={{ onSelect: () => {}, disabledReason: "Sem permissão para gerir mínimos." }}
                      remove={{ onSelect: () => {}, disabledReason: "Sem permissão para gerir mínimos." }}
                    />
                  </td>
                </tr>
              ))}
            </Table>
          </>
        ))}
    </Section>
  );
}
