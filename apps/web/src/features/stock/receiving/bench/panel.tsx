"use client";
import { useEffect, useRef, useState } from "react";
import { useFormContext } from "react-hook-form";
import { ArrowLeft, ChevronRight, Trash2, TriangleAlert } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { focusClass } from "../../center/common";
import { readLotNumber, type CodeRead } from "../../scan/code-reader";
import { useStock } from "../../shared";
import { useDesk } from "../desk";
import { focusField } from "../fields";
import type { BoxReading, ReceiptValues } from "../form";
import { signature, SupplyFields } from "../item-detail";
import type { Line } from "../model";
import { CostPart } from "./cost";
import { ConferredBadge, Identify, type IdentifyMode } from "./identify";
import { ProductSummary, useItem, type ItemDesk } from "./parts";
import { LotsPart, Quantity } from "./quantity";
import { boxDifferences, boxDiffers, lotsFromBox } from "./rules";

export interface PanelActions {
  /** Marca o item como conferido e abre o próximo pendente ou a revisão. */
  confer: () => void;
  /** O próximo item por conferir, se há outro. */
  skip: (() => void) | null;
  /** Guarda e volta para as notas. */
  leave: () => void;
  /** Volta à lista, no celular. */
  close: () => void;
  /** É o último que falta: ao concluir, a revisão abre. */
  last: boolean;
}

/** O item aberto, ao lado da lista ou, na tela estreita, no lugar dela. Nunca por cima: nada fica escondido atrás. */
export function ItemPanel({
  line,
  start,
  announce,
  ...actions
}: PanelActions & {
  line: Line;
  /** Abrir já na busca ou no cadastro. */
  start?: IdentifyMode;
  /** O item foi aberto por uma ação da pessoa: o foco vai para o título. */
  announce: boolean;
}) {
  const { lines } = useDesk();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (announce && !start) title.current?.focus();
  }, [announce, start]);
  const position = lines.findIndex((l) => l.key === line.key) + 1;
  const [stopped, setStopped] = useState(false);
  const first = line.pendencies[0];
  return (
    <section aria-label={`Item ${String(position)}`} className="min-w-0 rounded-xl border bg-card">
      <header className="flex items-start gap-3 px-4 py-3 sm:px-5">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Voltar à lista de itens"
          className="mt-0.5 lg:hidden"
          onClick={actions.close}
        >
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted-foreground">
            Item {position} de {lines.length}
            {line.kind === "consumables" && " · insumo"}
          </p>
          <h2
            ref={title}
            tabIndex={-1}
            data-panel-title
            className="scroll-mt-24 text-lg font-bold text-primary outline-none [overflow-wrap:anywhere]"
          >
            {line.presentation ?? line.title}
          </h2>
        </div>
        {line.conferred && <ConferredBadge />}
      </header>
      {line.pendencies.length > 0 && (
        <ul
          aria-label="O que falta neste item"
          className="mx-4 mb-4 divide-y divide-warning/25 rounded-lg bg-warning-soft text-warning sm:mx-5"
        >
          {line.pendencies.map((p) => (
            <li key={p.field + p.code}>
              <button
                type="button"
                onClick={() => focusField(p.field)}
                className={`flex min-h-9 w-full cursor-pointer items-start gap-2 rounded-lg px-3 py-2 text-left text-sm font-medium hover:underline ${focusClass}`}
              >
                <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                {p.message}
              </button>
            </li>
          ))}
        </ul>
      )}
      {line.kind === "items" ? (
        <Vaccine index={line.index} start={start} inconsistent={line.pendencies.some((p) => p.code === "cost")} />
      ) : (
        <div className="space-y-5 border-t px-4 py-4 sm:px-5">
          <SupplyFields index={line.index} inline />
        </div>
      )}
      <footer className="sticky bottom-0 z-10 rounded-b-xl border-t bg-card px-4 py-3 sm:px-5">
        {stopped && first && (
          <p role="alert" className="mb-2 text-sm font-medium text-danger">
            Antes de avançar: {first.message}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="max-sm:flex-1" onClick={actions.leave}>
            Salvar e sair
          </Button>
          {actions.skip && !line.conferred && (
            <Button type="button" variant="ghost" className="max-sm:order-last max-sm:w-full" onClick={actions.skip}>
              Deixar para depois
            </Button>
          )}
          <Button
            type="button"
            className="ml-auto max-sm:flex-1"
            onClick={() => {
              setStopped(!!first);
              if (first) focusField(first.field);
              else actions.confer();
            }}
          >
            {line.conferred
              ? actions.last
                ? "Revisar entrada"
                : "Próxima pendência"
              : actions.last
                ? "Conferir e revisar"
                : "Conferir e avançar"}
            <ChevronRight />
          </Button>
        </div>
      </footer>
    </section>
  );
}

function Vaccine({ index, start, inconsistent }: { index: number; start?: IdentifyMode; inconsistent: boolean }) {
  const desk = useItem(index);
  const { toConsumable, removeLine, lines } = useDesk();
  const { session } = useStock();
  const [mode, setMode] = useState<IdentifyMode | null>(start ?? null);
  const box = useBox(desk, setMode);
  if (!desk) return null;
  const { source } = desk;
  const register = session.networkPermissions.includes("stock.catalog.manage") ? () => setMode("register") : undefined;
  return (
    <>
      {source && <NoteData desk={desk} />}
      <Identify
        desk={desk}
        mode={mode}
        setMode={setMode}
        read={(v) => box.read(v, "identify")}
        message={box.said?.at === "identify" ? box.said.text : ""}
        boxGtin={box.gtin}
      />
      {box.candidate && (
        <div className="mx-4 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/50 p-3 sm:mx-5">
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <ProductSummary product={box.candidate.product} />
            {box.candidate.cautions.map((c) => (
              <p key={c} className="text-sm font-medium text-warning">
                {c}
              </p>
            ))}
          </div>
          <Button type="button" variant="outline" size="sm" onClick={box.accept}>
            É esta mesma
          </Button>
        </div>
      )}
      <Quantity desk={desk} register={register} />
      <LotsPart desk={desk} read={(v) => box.read(v, "lots")} message={box.said?.at === "lots" ? box.said.text : ""} />
      <CostPart desk={desk} inconsistent={inconsistent} />
      {(source || lines.length > 1) && (
        <div className="flex flex-wrap gap-2 border-t px-4 py-3 sm:px-5">
          {source && (
            <Button type="button" variant="ghost" size="sm" onClick={() => toConsumable(index)}>
              É insumo, não vacina
            </Button>
          )}
          {lines.length > 1 && (
            <Button type="button" variant="ghost" size="sm" onClick={() => removeLine({ kind: "items", index })}>
              <Trash2 />
              Tirar o item da entrada
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** A linha como o fornecedor escreveu, para consulta: a marca da nota não vira marca do estoque sozinha. */
function NoteData({ desk: { source } }: { desk: ItemDesk }) {
  if (!source) return null;
  const facts: [string, string][] = [
    ["Código do fornecedor", source.supplierCode ?? "Não informado"],
    ["Código de barras", source.gtin ?? (source.invalidGtin ? `${source.invalidGtin} (inválido)` : "Não informado")],
    ...(source.taxable?.gtin && source.taxable.gtin !== source.gtin
      ? [["Código da unidade de imposto", source.taxable.gtin] as [string, string]]
      : []),
    ["Registro na Anvisa", source.anvisaCode ?? "Não informado"],
    ["NCM", source.ncm ? C.formatNcm(source.ncm) : "Não informado"],
    ["CFOP", source.cfop ?? "Não informado"],
  ];
  return (
    <details className="border-t px-4 py-2 text-sm sm:px-5">
      <summary className={`min-h-8 cursor-pointer rounded py-1.5 font-medium text-link ${focusClass}`}>
        Ver dados da nota
      </summary>
      <p className="pb-2 font-medium [overflow-wrap:anywhere]">{source.description}</p>
      <dl className="grid gap-x-6 gap-y-1 pb-2 sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label} className="flex flex-wrap gap-x-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium tabular-nums [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

type At = "identify" | "lots";
/**
 * A caixa lida: confere com a nota, identifica quando é certo e marca o lote. O que difere não muda nada: fica pendente até
 * a pessoa dizer qual dos dois vale.
 */
function useBox(desk: ItemDesk | null, setMode: (mode: IdentifyMode | null) => void) {
  const { getValues, setValue } = useFormContext<ReceiptValues>();
  const [said, setSaid] = useState<{ at: At; text: string } | null>(null);
  const [gtin, setGtin] = useState<string | null>(null);
  const [candidate, setCandidate] = useState<{ product: C.VaccineProduct; cautions: string[] } | null>(null);
  function read({ raw, reading }: CodeRead, at: At) {
    if (!desk) return;
    const { name, products, source, change } = desk;
    const item = getValues(name);
    const say = (text: string) => setSaid({ at, text });
    const lotNumber = readLotNumber({ raw, reading }).trim();
    const box: BoxReading = {
      gtin: reading.gtin,
      lotNumber: lotNumber ? C.normalizeLotNumber(lotNumber).slice(0, 40) : null,
      expiresOn: reading.expiresOn,
      decision: "pending",
    };
    setCandidate(null);
    if (!box.gtin && !box.lotNumber) return say("Leia um código com o GTIN ou o lote, ou digite o número do lote.");
    if (box.gtin) setGtin(box.gtin);
    if (boxDiffers(boxDifferences(box, item, source, products))) {
      change({ boxReading: box });
      setMode(null);
      say("");
      return focusField(`${name}.boxReading`);
    }
    if (item.boxReading) change({ boxReading: null });
    const parts: string[] = [];
    if (box.gtin && !item.productId) {
      const found = products.filter((p) => C.gtin14(p.gtin) === box.gtin);
      const [only] = found;
      if (found.length === 1 && only) {
        // O código é da caixa; a descrição da nota ainda pode falar de outro volume ou público.
        const { review } = C.matchReceiptItem(
          {
            gtin: box.gtin,
            anvisaCode: null,
            description: source?.description ?? "",
            unitText: null,
            taxableGtin: null,
          },
          found.map((p) => ({ ...p, volumeMl: p.volumeMl ?? null, vaccineAliases: [], active: true })),
          null,
        );
        if (review.length) {
          setCandidate({ product: only, cautions: review.map((r) => r.message) });
          parts.push("Achamos a vacina da caixa, mas algo não combina com a nota. Confirme abaixo.");
        } else {
          change({ productId: only.id, identifiedBy: "box" });
          setMode(null);
          parts.push(`${only.tradeName} identificada pela caixa.`);
        }
      } else if (found.length > 1) {
        setMode("search");
        parts.push("Há mais de uma apresentação com este código. Escolha a certa.");
      } else {
        setMode("search");
        parts.push("Este código não está em nenhuma apresentação ativa do catálogo.");
      }
    }
    if (box.lotNumber) {
      const lots = getValues(`${name}.lots`);
      const j = lots.findIndex((l) => C.normalizeLotNumber(l.lotNumber) === box.lotNumber);
      if (j >= 0) {
        const lot = lots[j]!;
        const checked = lot.expiresOn || !box.expiresOn ? lot : { ...lot, expiresOn: box.expiresOn };
        setValue(`${name}.lots.${j}`, { ...checked, checkedSignature: signature(checked) }, { shouldDirty: true });
        parts.push(`Lote ${box.lotNumber} conferido pelo leitor.`);
      } else {
        change({ lots: lotsFromBox(lots, box) });
        parts.push("Lote lido. Confira a validade e as doses.");
      }
    } else if (!parts.length) parts.push("O código da caixa confere com a vacina deste item.");
    say(parts.join(" "));
  }
  return {
    read,
    said,
    gtin,
    candidate,
    accept() {
      if (!desk || !candidate) return;
      desk.change({ productId: candidate.product.id, identifiedBy: "box" });
      setCandidate(null);
      setMode(null);
    },
  };
}
