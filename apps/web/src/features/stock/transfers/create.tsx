"use client";
import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFieldArray, useFormContext, useWatch } from "react-hook-form";
import * as C from "@sl/contracts";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  StockPage,
  useStock,
  useSupplies,
  useLoad,
  LoadState,
  allPages,
  Field,
  Section,
  Notice,
  Modal,
  dateLabel,
  temperatureLabel,
} from "../shared";
import { ProblemError } from "@/lib/api/problem";
import { readNfeFile } from "@/lib/nfe/read-nfe-xml";
import { NfeXmlButton } from "../nfe-xml-button";
import { CodeReader, readLotNumber } from "../scan/code-reader";
import { AutomationState, number } from "../automation/common";
import type { StockItem } from "../consumables/forms";
import { transferPrefill } from "../replenishment/prefill";
import { TransferForm, useTransfers, withTemperature } from "./shared";
/** Matriz e Filial: CNPJs diferentes da mesma empresa. A mercadoria só sai com o XML da nota (ADR-0054). */
const isBranchTransfer = (from?: C.StockTransferUnitOption, to?: C.StockTransferUnitOption) =>
  !!from && !!to && from.legalEntityId !== to.legalEntityId && from.companyRoot === to.companyRoot;
/** Empresas diferentes: o repasse é por dose, e insumo não vai (ADR-0054 §12). */
const isOtherCompany = (from?: C.StockTransferUnitOption, to?: C.StockTransferUnitOption) =>
  !!from && !!to && from.companyRoot !== to.companyRoot;

interface LotInput {
  lotId: string;
  doses: number | null;
}
interface ConsumableInput {
  consumableId: string;
  quantity: number | null;
  noteItemNumber: string | number | null;
}
interface DispatchInput {
  toUnitId?: string;
  nfeKey?: string | null;
  lines?: LotInput[];
  consumables?: ConsumableInput[];
}
/** O que vai no envio: o insumo fora da empresa não vai, e o lote deixado em branco sai quando há insumo. */
function cargoOf(values: DispatchInput, otherCompany: boolean) {
  const consumables = otherCompany ? [] : (values.consumables ?? []);
  const filled = (values.lines ?? []).some((l) => l.lotId || l.doses !== null);
  return { lines: consumables.length && !filled ? [] : (values.lines ?? []), consumables };
}
export function TransferCreatePage({
  request = false,
  initialSearch = "",
}: {
  request?: boolean;
  initialSearch?: string;
}) {
  return (
    <StockPage
      title={request ? "Pedir vacinas" : "Enviar vacinas e insumos"}
      permission={request ? "stock.transfer.request" : "stock.transfer"}
    >
      <TransferCreate request={request} initialSearch={initialSearch} />
    </StockPage>
  );
}
export function TransferCreate({
  request = false,
  transfer,
  onSaved,
  onReload,
  initialSearch = "",
}: {
  request?: boolean;
  initialSearch?: string;
  transfer?: C.StockTransfer;
  onSaved?: (t: C.StockTransfer) => void;
  onReload?: () => void;
}) {
  const data = useTransfers();
  const { stock, unitId } = useStock();
  const { catalog } = useSupplies();
  const router = useRouter();
  const state = useLoad(
    useCallback(
      async () => ({
        units: (await data.units()).items,
        products: await allPages((cursor) => catalog.listProducts({ status: "active", cursor })),
        balances: request
          ? []
          : (await allPages((cursor) => stock.balances({ unitId, cursor })))
              .filter((b) => b.available > 0 && !b.expired && !b.recallActive)
              .sort((a, b) => a.lot.expiresOn.localeCompare(b.lot.expiresOn)),
        consumables: request ? [] : (await stock.consumableStock({ unitId })).items.filter((i) => i.onHand > 0),
      }),
      [data, catalog, stock, unitId, request],
    ),
  );
  const [draft, setDraft] = useState<C.StockTransferDispatchCreate>();
  const [noteProblems, setNoteProblems] = useState<string[]>([]);
  const done = (t: C.StockTransfer) => {
    if (onSaved) onSaved(t);
    else router.push(`/estoque/transferencias/${t.id}`);
  };
  const units = state.data?.units ?? [];
  const [initialQuery] = useState(initialSearch);
  const prefill = state.data && !transfer ? transferPrefill(initialQuery, request, unitId, state.data) : null;
  const consumableOf = (id: string) => state.data?.consumables.find((i) => i.consumable.id === id);
  const dispatchSchema = z.preprocess(
    (value) => {
      if (!value || typeof value !== "object") return value;
      const v = value as DispatchInput;
      const from = units.find((u) => u.id === unitId),
        to = units.find((u) => u.id === v.toUnitId);
      const { lines, consumables } = cargoOf(v, isOtherCompany(from, to));
      return {
        ...v,
        nfeKey: from && to && from.legalEntityId === to.legalEntityId ? null : v.nfeKey || null,
        lines,
        consumables: consumables.map((c) => ({
          ...c,
          noteItemNumber: isBranchTransfer(from, to) && c.noteItemNumber ? Number(c.noteItemNumber) : null,
        })),
      };
    },
    withTemperature(C.StockTransferDispatchCreateSchema, (v) => (v as DispatchInput).lines!.length > 0),
  );
  const schema = dispatchSchema.superRefine((v, ctx) => {
    if (v.temperature !== null && !C.isTransferTemperatureInRange(v.temperature))
      ctx.addIssue({
        code: "custom",
        path: ["temperature"],
        message: `A caixa deve sair entre ${C.STOCK_TRANSFER_TEMPERATURE_RANGE.minC} °C e ${C.STOCK_TRANSFER_TEMPERATURE_RANGE.maxC} °C`,
      });
    const from = units.find((u) => u.id === unitId),
      to = units.find((u) => u.id === v.toUnitId);
    if (from && to && from.legalEntityId !== to.legalEntityId && !v.nfeKey)
      ctx.addIssue({
        code: "custom",
        path: ["nfeKey"],
        message: isBranchTransfer(from, to)
          ? "Envie o XML da NF-e de transferência"
          : "Informe a chave da NF-e de transferência",
      });
    v.lines.forEach((line, i) => {
      const b = state.data?.balances.find((b) => b.lot.id === line.lotId);
      if (b && line.doses > b.available)
        ctx.addIssue({ code: "custom", path: ["lines", i, "doses"], message: "Quantidade maior que o disponível" });
      if (b && b.daysToExpiry < C.STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY)
        ctx.addIssue({
          code: "custom",
          path: ["lines", i, "lotId"],
          message: `O lote precisa de pelo menos ${C.STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY} dias de validade`,
        });
    });
    v.consumables.forEach((line, i) => {
      const item = consumableOf(line.consumableId);
      if (item && line.quantity > item.onHand)
        ctx.addIssue({
          code: "custom",
          path: ["consumables", i, "quantity"],
          message: `Passa do saldo: ${C.consumableQuantityText(item.onHand, item.consumable.unit)}`,
        });
      if (isBranchTransfer(from, to) && line.noteItemNumber === null)
        ctx.addIssue({
          code: "custom",
          path: ["consumables", i, "noteItemNumber"],
          message: "Escolha o item da nota que traz este insumo",
        });
    });
  });
  return (
    <>
      <LoadState state={state} />
      {prefill?.ignored && (
        <Notice>
          Alguns valores da sugestão foram ignorados: unidade, apresentação ou lote não disponível, repetido ou
          quantidade inválida. Confira o formulário.
        </Notice>
      )}
      {state.data &&
        (request ? (
          <TransferForm
            schema={C.StockTransferRequestCreateSchema}
            defaults={{
              fromUnitId: prefill?.unit ?? "",
              toUnitId: unitId,
              items: prefill?.lines.length
                ? prefill.lines.map((l) => ({ productId: l.id, doses: l.doses }))
                : [{ productId: "", doses: null }],
              note: "",
            }}
            label="Confirmar pedido"
            onSave={async (v) => done(await data.request(v))}
          >
            <p>Destino: {units.find((u) => u.id === unitId)?.name}</p>
            <Field
              name="fromUnitId"
              label="Origem"
              required
              options={Object.fromEntries(units.filter((u) => u.id !== unitId).map((u) => [u.id, u.name]))}
            />
            <RequestLines products={state.data.products} />
            <Field name="note" label="Observação" type="textarea" />
          </TransferForm>
        ) : (
          <TransferForm
            schema={schema}
            defaults={{
              fromUnitId: unitId,
              toUnitId: transfer?.toUnit.id ?? prefill?.unit ?? "",
              lines:
                !transfer && prefill?.lines.length
                  ? prefill.lines.map((l) => ({ lotId: l.id, doses: l.doses }))
                  : initialLines(transfer, state.data.balances),
              consumables: [],
              temperature: "",
              nfeKey: null,
              note: "",
            }}
            label="Revisar envio"
            savedMessage=""
            onSave={async (v) => {
              setNoteProblems([]);
              setDraft(v);
            }}
          >
            <p>Origem: {units.find((u) => u.id === unitId)?.name}</p>
            {transfer && (
              <Notice>
                Pedido para {transfer.toUnit.name}. Ajuste os lotes e as doses conforme o disponível.{" "}
                {transfer.items.map((i) => `${i.tradeName}: ${i.doses} doses`).join(" · ")}
              </Notice>
            )}
            <DispatchFields
              units={units}
              balances={state.data.balances}
              consumables={state.data.consumables}
              products={state.data.products}
              unitId={unitId}
              fixedDestination={transfer?.toUnit.id}
            />
          </TransferForm>
        ))}
      {draft && (
        <Modal title="Confirmar envio" onClose={() => setDraft(undefined)}>
          <p>
            Destino: <strong>{units.find((u) => u.id === draft.toUnitId)?.name}</strong>
          </p>
          <ul className="space-y-2">
            {draft.lines?.map((l) => {
              const b = state.data?.balances.find((b) => b.lot.id === l.lotId);
              return (
                <li key={l.lotId}>
                  {b?.lot.product.tradeName} · Lote {b?.lot.lotNumber} · {l.doses} {l.doses === 1 ? "dose" : "doses"}
                </li>
              );
            })}
            {draft.consumables?.map((c) => {
              const item = consumableOf(c.consumableId)?.consumable;
              return (
                <li key={c.consumableId}>
                  {item?.name} · {item && C.consumableQuantityText(c.quantity, item.unit)}
                  {c.noteItemNumber && ` · item ${c.noteItemNumber} da nota`}
                </li>
              );
            })}
          </ul>
          {draft.temperature != null && <p>Temperatura: {temperatureLabel(draft.temperature)} °C</p>}
          <TransferForm
            schema={z.object({})}
            defaults={{}}
            label="Confirmar envio"
            onReload={onReload}
            onSave={async () => {
              setNoteProblems([]);
              try {
                done(
                  transfer
                    ? await data.dispatch(transfer.id, { ...draft, version: transfer.version })
                    : await data.dispatchDirect(draft),
                );
              } catch (error) {
                // A nota que não confere traz uma divergência por linha: lista própria, e não o erro de um campo só.
                if (!(error instanceof ProblemError) || error.code !== "stock.transfer_nfe_mismatch") throw error;
                const { errors, ...problem } = error.problem;
                setNoteProblems((errors ?? []).map((e) => e.message));
                throw new ProblemError(problem);
              }
            }}
          >
            {noteProblems.length ? (
              <div className="text-sm">
                <p className="font-medium">O que não confere:</p>
                <ul aria-label="O que não confere na nota" className="list-disc space-y-1 pl-5">
                  {noteProblems.map((message) => (
                    <li key={message}>{message}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p>Confira os itens e as quantidades acima. Ao confirmar, tudo sai do saldo desta unidade.</p>
            )}
          </TransferForm>
        </Modal>
      )}
    </>
  );
}
function initialLines(t: C.StockTransfer | undefined, balances: C.StockBalance[]) {
  const lines: LotInput[] = [];
  for (const item of t?.items ?? []) {
    let left = item.doses;
    for (const b of balances.filter(
      (b) => b.lot.product.id === item.productId && b.daysToExpiry >= C.STOCK_TRANSFER_MIN_DAYS_TO_EXPIRY,
    )) {
      if (left <= 0 || lines.length >= C.STOCK_TRANSFER_MAX_LINES) break;
      const doses = Math.min(left, b.available);
      lines.push({ lotId: b.lot.id, doses });
      left -= doses;
    }
  }
  return lines.length ? lines : [{ lotId: "", doses: null }];
}
function RequestLines({ products }: { products: C.VaccineProduct[] }) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "items" });
  return (
    <Section title="Vacinas">
      {fields.map((f, i) => (
        <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-3">
          <legend>Vacina {i + 1}</legend>
          <Field
            name={`items.${i}.productId`}
            label={`Apresentação ${i + 1}`}
            options={Object.fromEntries(products.map((p) => [p.id, p.tradeName]))}
          />
          <Field name={`items.${i}.doses`} label={`Doses ${i + 1}`} type="number" />
          <Button type="button" variant="ghost" disabled={fields.length === 1} onClick={() => remove(i)}>
            Remover vacina {i + 1}
          </Button>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={fields.length >= C.STOCK_TRANSFER_MAX_LINES}
        onClick={() => append({ productId: "", doses: null })}
      >
        Adicionar vacina
      </Button>
    </Section>
  );
}
function DispatchFields({
  products,
  units,
  balances,
  consumables,
  unitId,
  fixedDestination,
}: {
  products: C.VaccineProduct[];
  units: C.StockTransferUnitOption[];
  balances: C.StockBalance[];
  consumables: StockItem[];
  unitId: string;
  fixedDestination?: string;
}) {
  const { control, setValue, getValues } = useFormContext();
  const { stock } = useStock();
  const [scanWarnings, setScanWarnings] = useState<string[]>([]);
  const [scanError, setScanError] = useState<unknown>();
  const [scanning, setScanning] = useState(false);
  const lastCode = useRef("");
  const generation = useRef(0);
  async function diagnose(raw: string) {
    lastCode.current = raw;
    const current = ++generation.current;
    setScanning(true);
    setScanError(undefined);
    setScanWarnings([]);
    try {
      const result = await stock.scan({ unitId, code: raw });
      if (generation.current === current)
        setScanWarnings(
          result.warnings.length
            ? result.warnings.map((w) => w.message)
            : ["O lote não está entre os lotes disponíveis para transferência nesta unidade."],
        );
    } catch (e) {
      if (generation.current === current) setScanError(e);
    } finally {
      if (generation.current === current) setScanning(false);
    }
  }
  const values = useWatch({ control });
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const from = units.find((u) => u.id === unitId),
    to = units.find((u) => u.id === values.toUnitId);
  const temperature = temperatureInputValue(values.temperature);
  const branch = isBranchTransfer(from, to);
  const cargo = cargoOf(values, isOtherCompany(from, to));
  const [note, setNote] = useState<TransferNoteFile>();
  return (
    <>
      <Field
        name="toUnitId"
        label="Destino"
        options={Object.fromEntries(
          units
            .filter((u) => u.id !== unitId && (!fixedDestination || u.id === fixedDestination))
            .map((u) => [u.id, u.name]),
        )}
      />
      {branch && (
        <TransferNote
          destination={to!.name}
          note={note}
          onNote={(next) => {
            setNote(next);
            // O número do item é o da nota anterior.
            (getValues("consumables") as ConsumableInput[]).forEach((_, i) =>
              setValue(`consumables.${i}.noteItemNumber`, null),
            );
          }}
        />
      )}
      {isOtherCompany(from, to) && (
        <Field
          name="nfeKey"
          label="Chave da NF-e de transferência"
          required
          format={(s) => s.replace(/\s/g, "")}
          help="A NF-e de transferência é emitida fora do sistema, pelo ERP ou pelo contador."
        />
      )}
      <Section title="Lotes em ordem de validade (FEFO)">
        <CodeReader
          onRead={(value) => {
            generation.current++;
            setScanning(false);
            setScanError(undefined);
            setScanWarnings([]);
            const number = readLotNumber(value);
            const matches = balances.filter(
              (b) =>
                C.normalizeLotNumber(b.lot.lotNumber) === C.normalizeLotNumber(number) &&
                (!value.reading.gtin ||
                  products.some((p) => p.id === b.lot.product.id && C.gtin14(p.gtin) === value.reading.gtin)),
            );
            if (matches.length > 1) {
              setScanWarnings([
                "Mais de uma apresentação tem esse lote. Leia o GTIN ou escolha a apresentação na lista.",
              ]);
              return;
            }
            const match = matches[0];
            if (!match) {
              void diagnose(value.raw);
              return;
            }
            if (values.lines?.some((l: { lotId: string }) => l.lotId === match.lot.id)) {
              setScanWarnings(["Este lote já está no envio. Confira as doses na linha."]);
              return;
            }
            const empty = values.lines?.findIndex((l: { lotId: string }) => !l.lotId) ?? -1;
            if (empty >= 0) setValue(`lines.${empty}.lotId`, match.lot.id, { shouldDirty: true });
            else if (fields.length < C.STOCK_TRANSFER_MAX_LINES) append({ lotId: match.lot.id, doses: null });
            else setScanWarnings(["Limite de lotes atingido neste envio."]);
          }}
        />
        <AutomationState
          state={{ loading: scanning, error: scanError, reload: () => void diagnose(lastCode.current) }}
        />
        <div aria-live="polite">
          {scanWarnings.map((w) => (
            <Notice key={w}>{w}</Notice>
          ))}
        </div>
        {!balances.length && <Notice>Nenhum lote disponível na origem.</Notice>}
        {fields.map((f, i) => {
          const b = balances.find((b) => b.lot.id === values.lines?.[i]?.lotId);
          return (
            <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-3">
              <legend>Lote {i + 1}</legend>
              <Field
                name={`lines.${i}.lotId`}
                label={`Lote ${i + 1}`}
                options={Object.fromEntries(
                  balances.map((b) => [
                    b.lot.id,
                    `${b.lot.product.tradeName} · ${b.lot.lotNumber} · ${dateLabel(b.lot.expiresOn)} · ${b.available} disponíveis`,
                  ]),
                )}
              />
              {b && (
                <p>
                  {b.lot.product.vaccineName} · {b.available} doses disponíveis
                </p>
              )}
              {b && b.daysToExpiry < C.STOCK_SHORT_EXPIRY_DAYS && (
                <Notice>
                  Validade curta: lote {b.lot.lotNumber} vence em {b.daysToExpiry} dias.
                </Notice>
              )}
              <Field name={`lines.${i}.doses`} label={`Doses do lote ${i + 1}`} type="number" />
              <Button
                type="button"
                variant="ghost"
                disabled={fields.length === 1 && !cargo.consumables.length}
                onClick={() => remove(i)}
              >
                Remover lote {i + 1}
              </Button>
            </fieldset>
          );
        })}
        <Button
          type="button"
          variant="outline"
          disabled={fields.length >= C.STOCK_TRANSFER_MAX_LINES}
          onClick={() => append({ lotId: "", doses: null })}
        >
          Adicionar lote
        </Button>
      </Section>
      <DispatchConsumables
        items={consumables}
        refusedBy={isOtherCompany(from, to) ? to!.name : undefined}
        note={branch ? { items: note && note.stored.accessKey === values.nfeKey ? note.items : undefined } : undefined}
      />
      {cargo.lines.length > 0 ? (
        <Field
          name="temperature"
          label="Temperatura da caixa na saída (°C)"
          help="Informe com até 1 casa decimal, por exemplo 4,5."
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          Sem lote de vacina, o envio leva só os insumos e não pede temperatura.
        </p>
      )}
      {cargo.lines.length > 0 && temperature !== null && !C.isTransferTemperatureInRange(temperature) && (
        <Notice>A temperatura está fora da faixa de 2 °C a 8 °C. Ajuste antes de enviar.</Notice>
      )}
      <Field name="note" label="Observação" type="textarea" />
    </>
  );
}
/** (ADR-0054 §12) Os insumos que vão junto. Entre Matriz e Filial, cada um aponta o item da nota que o traz. */
function DispatchConsumables({
  items,
  refusedBy,
  note,
}: {
  items: StockItem[];
  /** O destino de outra empresa, que não recebe insumo. */
  refusedBy?: string;
  /** Só entre Matriz e Filial. Sem `items`, a nota ainda não foi enviada. */
  note?: { items?: C.NfeDraft["items"] };
}) {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "consumables" });
  const values = useWatch({ control, name: "consumables" }) as ConsumableInput[] | undefined;
  if (refusedBy)
    return (
      <Section title="Insumos">
        <p className="text-sm text-muted-foreground">
          Insumo só é transferido entre unidades da mesma empresa. Para {refusedBy}, vão só as vacinas.
        </p>
      </Section>
    );
  return (
    <Section title="Insumos">
      <p className="text-sm text-muted-foreground">
        {items.length
          ? "Opcional: seringas, agulhas, luvas e o que mais vai para a outra unidade."
          : "Nenhum insumo com saldo nesta unidade."}
      </p>
      {fields.map((f, i) => {
        const item = items.find((c) => c.consumable.id === values?.[i]?.consumableId);
        return (
          <fieldset key={f.id} className="min-w-0 space-y-3 rounded-lg border p-3">
            <legend>Insumo {i + 1}</legend>
            <Field
              name={`consumables.${i}.consumableId`}
              label={`Insumo ${i + 1}`}
              options={Object.fromEntries(items.map((c) => [c.consumable.id, c.consumable.name]))}
              required
            />
            <Field
              name={`consumables.${i}.quantity`}
              label={`Quantidade do insumo ${i + 1}`}
              type="number"
              help={item && `Saldo: ${C.consumableQuantityText(item.onHand, item.consumable.unit)}.`}
              required
            />
            {note &&
              (note.items?.length === 0 ? (
                <Field
                  name={`consumables.${i}.noteItemNumber`}
                  label={`Número do item na nota do insumo ${i + 1}`}
                  type="number"
                  required
                />
              ) : (
                <Field
                  name={`consumables.${i}.noteItemNumber`}
                  label={`Item da nota do insumo ${i + 1}`}
                  options={Object.fromEntries(
                    (note.items ?? []).map((n) => [
                      String(n.itemNumber),
                      `${n.itemNumber} · ${n.description} · ${number(Number(n.quantity))} ${n.commercialUnitText}`,
                    ]),
                  )}
                  help={note.items ? undefined : "Envie o XML da nota para escolher o item."}
                  disabled={!note.items}
                  required
                />
              ))}
            <Button type="button" variant="ghost" onClick={() => remove(i)}>
              Remover insumo {i + 1}
            </Button>
          </fieldset>
        );
      })}
      {items.length > 0 && (
        <Button
          type="button"
          variant="outline"
          disabled={fields.length >= C.STOCK_TRANSFER_MAX_LINES}
          onClick={() => append({ consumableId: "", quantity: null, noteItemNumber: null })}
        >
          Adicionar insumo
        </Button>
      )}
    </Section>
  );
}
interface TransferNoteFile {
  stored: C.NfeDocumentStored;
  /** Os itens lidos do arquivo, para apontar o de cada insumo. Vazio quando a leitura falhou. */
  items: C.NfeDraft["items"];
}
/** O XML da NF-e da Matriz para a Filial. Lotes, doses e insumos são conferidos na API, ao enviar. */
function TransferNote({
  destination,
  note,
  onNote,
}: {
  destination: string;
  note?: TransferNoteFile;
  onNote: (note: TransferNoteFile) => void;
}) {
  const { control, setValue, clearErrors, getFieldState, formState } = useFormContext();
  const nfeKey = useWatch({ control, name: "nfeKey" }) as string | null;
  const error = getFieldState("nfeKey", formState).error;
  return (
    <Section title="NF-e de transferência">
      <p className="text-sm text-muted-foreground">
        Emita a nota de transferência para {destination} no seu emissor e envie o XML autorizado. Entre Matriz e Filial
        não há cobrança.
      </p>
      {note && note.stored.accessKey === nfeKey && (
        <p role="status" className="text-sm font-medium">
          Nota {note.stored.number} de {note.stored.issuerName}, emitida em {dateLabel(note.stored.issuedOn)}.
        </p>
      )}
      <NfeXmlButton
        label={nfeKey ? "Trocar o XML da nota" : "Enviar o XML da nota"}
        onStored={async (stored, file) => {
          if (stored.kind !== "transfer") return `Esta não é uma nota de transferência para ${destination}.`;
          const items = await readNfeFile(file).then(
            (draft) => draft.items,
            () => [],
          );
          onNote({ stored, items });
          clearErrors("nfeKey");
          setValue("nfeKey", stored.accessKey, { shouldDirty: true });
        }}
      />
      {error && (
        <p role="alert" className="text-sm text-danger">
          {String(error.message)}
        </p>
      )}
    </Section>
  );
}
export function temperatureInputValue(value: unknown) {
  return typeof value === "string" && value.trim() && Number.isFinite(Number(value.replace(",", ".")))
    ? Number(value.replace(",", "."))
    : null;
}
