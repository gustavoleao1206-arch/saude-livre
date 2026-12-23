"use client";
import { useState } from "react";
import { Check, FileSearch, Plus, RotateCcw, Trash2 } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { Chip, Money, plural, type Tone } from "@/features/finance/workspace/ui";
import { selectClass } from "@/features/sales/shared";
import { cn } from "cn";
import { rowInput } from "./import-draft";
import { fieldId, OriginText, ReviewTag, type ReviewTools } from "./import-field";
import { ItemPicker, MoneyBox, type ContractItem } from "./items";

const changeTones: Record<C.ContractPriceChangeKind, Tone> = {
  added: "info",
  changed: "warning",
  removed: "danger",
  same: "neutral",
};
const changeLabels: Record<C.ContractPriceChangeKind, string> = {
  added: "Incluído",
  changed: "Alterado",
  removed: "Excluído",
  same: "Igual",
};
type Section = "unknown" | "single" | "package";
const SECTIONS: readonly (readonly [Section, string])[] = [
  ["unknown", "Escolher o item do cadastro"],
  ["single", "Dose avulsa e serviços"],
  ["package", "Pacotes, preço do pacote inteiro"],
];

export function PriceReview({
  rows,
  local,
  refused,
  amendment,
  units,
  items,
  pendingOnly,
  onChange,
  onReset,
  show,
}: {
  rows: readonly C.ImportPriceRow[];
  local: Readonly<Record<string, C.ImportPriceRowInput>>;
  /** As linhas que o servidor recusou, com o motivo. */
  refused: Readonly<Record<string, string>>;
  amendment: boolean;
  /** As unidades que o contrato atende. */
  units: readonly { id: string; name: string }[];
  items: readonly ContractItem[];
  pendingOnly: boolean;
  onChange: (row: C.ImportPriceRowInput, now?: boolean) => void;
  onReset: (id: string) => void;
  show: ReviewTools["show"];
}) {
  const [all, setAll] = useState(false);
  // A linha incluída agora mora só aqui até a primeira gravação.
  const added = Object.values(local)
    .filter((l) => l.id.startsWith("new:") && !l.removed && !rows.some((r) => r.id === l.id))
    .map(blankRow);
  const list = [...rows, ...added].map((row) => ({ row, edit: local[row.id] }));
  const kindOf = ({ row, edit }: (typeof list)[number]): Section => {
    const kind = edit ? edit.itemKind : row.itemKind;
    if (kind === "package") return "package";
    return (edit ? edit.itemId : row.itemId) ? "single" : "unknown";
  };
  const same = ({ row, edit }: (typeof list)[number]) => amendment && !edit && row.change === "same" && !row.review;
  const visible = list.filter((l) =>
    pendingOnly ? (l.row.review && !l.edit) || !!refused[l.row.id] : all || !same(l),
  );
  const kept = list.filter(same).length;
  return (
    <div className="space-y-4">
      {SECTIONS.map(([key, title]) => {
        const group = visible.filter((l) => kindOf(l) === key);
        return group.length ? (
          <section key={key} aria-label={title} className="space-y-2">
            <h3 className="text-sm font-semibold">{title}</h3>
            <ul className="space-y-2">
              {group.map(({ row, edit }) => (
                <PriceRow
                  key={row.id}
                  row={row}
                  edit={edit}
                  refused={refused[row.id]}
                  amendment={amendment}
                  units={units}
                  items={items}
                  onChange={onChange}
                  onReset={onReset}
                  show={show}
                />
              ))}
            </ul>
          </section>
        ) : null;
      })}
      {list.length === 0 && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          Nenhum preço encontrado no PDF. Anexe a tabela ou inclua os preços à mão. Dá para confirmar sem preços: o
          contrato fica como rascunho até ter ao menos um.
        </p>
      )}
      {!pendingOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              onChange({
                id: `new:${crypto.randomUUID()}`,
                itemKind: null,
                itemId: null,
                description: null,
                unitId: null,
                quantity: 1,
                price: null,
                listPrice: null,
                discountPercent: null,
                paymentMethod: null,
                removed: false,
              })
            }
          >
            <Plus aria-hidden="true" />
            Adicionar preço
          </Button>
          {kept > 0 && (
            <Button type="button" variant="ghost" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all
                ? "Esconder os que não mudam"
                : `Ver ${plural(kept, "preço que continua igual", "preços que continuam iguais")}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
const blankRow = (l: C.ImportPriceRowInput): C.ImportPriceRow => ({
  ...l,
  itemName: null,
  candidates: [],
  currentPrice: null,
  difference: null,
  change: "added",
  origin: "edited",
  review: false,
  issue: null,
  blocking: false,
  source: null,
});

function PriceRow({
  row,
  edit,
  refused,
  amendment,
  units,
  items,
  onChange,
  onReset,
  show,
}: {
  row: C.ImportPriceRow;
  edit?: C.ImportPriceRowInput;
  refused?: string;
  amendment: boolean;
  units: readonly { id: string; name: string }[];
  items: readonly ContractItem[];
  onChange: (row: C.ImportPriceRowInput, now?: boolean) => void;
  onReset: (id: string) => void;
  show: ReviewTools["show"];
}) {
  const now = edit ?? rowInput(row);
  const item = items.find((i) => i.itemKind === now.itemKind && i.itemId === now.itemId);
  const name = item?.name ?? (now.itemId === row.itemId ? row.itemName : null);
  const label = name ?? row.description ?? "novo item";
  const review = row.review && !edit;
  const set = (change: Partial<C.ImportPriceRowInput>, at?: boolean) => onChange({ ...now, ...change }, at);
  // No aditivo, a linha do contrato é do contrato: muda-se o preço dela ou se tira, não o item.
  const fixed = row.id.startsWith("current:");
  const source = row.source;
  // O preço lido vale para as doses escritas no PDF. Outra quantidade só entra com a pessoa dizendo de quantas é o preço.
  const doses = item?.doses ?? now.quantity;
  const otherDoses = !!item && now.price !== null && now.quantity !== doses;
  const elsewhere = !!now.unitId && !units.some((u) => u.id === now.unitId);
  if (now.removed)
    return (
      <li
        id={fieldId(row.id)}
        tabIndex={-1}
        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground"
      >
        <span className="min-w-0 break-words">
          <span className="line-through">{label}</span>
          {amendment && row.currentPrice ? " sai da tabela" : " fica de fora"}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-9 px-2"
          onClick={() => set({ removed: false }, true)}
        >
          <RotateCcw aria-hidden="true" />
          Manter<span className="sr-only"> {label}</span>
        </Button>
      </li>
    );
  return (
    <li
      id={fieldId(row.id)}
      tabIndex={-1}
      data-review={review || undefined}
      onFocus={() => source && show(source, false)}
      className={cn(
        "space-y-2 rounded-lg border p-3 outline-none focus-visible:ring-2 focus-visible:ring-ring",
        review && "border-warning/50 bg-warning-soft/40",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-0 text-xs break-words text-muted-foreground">
          {row.description && !fixed
            ? `No PDF: “${row.description}”`
            : fixed
              ? "Preço atual do contrato"
              : "Incluído à mão"}
        </p>
        <span className="flex items-center gap-2">
          {amendment && !edit && <Chip tone={changeTones[row.change]}>{changeLabels[row.change]}</Chip>}
          {review && <ReviewTag />}
        </span>
      </div>
      <div className="grid items-start gap-2 @md:grid-cols-[minmax(0,1fr)_8.5rem_auto]">
        <div className="min-w-0 space-y-1.5">
          {fixed ? (
            <p className="flex min-h-10 items-center font-medium break-words">{label}</p>
          ) : (
            <ItemPicker
              label={`Item de ${row.description ?? "novo preço"}`}
              items={items}
              value={now.itemId && now.itemKind && name ? { itemKind: now.itemKind, itemId: now.itemId, name } : null}
              suggestions={row.candidates}
              invalid={review && !now.itemId}
              onChange={(o) =>
                set(
                  {
                    itemKind: o.itemKind,
                    itemId: o.itemId,
                    quantity: now.price === null || now.quantity === 1 ? o.doses : now.quantity,
                  },
                  true,
                )
              }
            />
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {now.itemKind === "package" && <span>{plural(now.quantity, "dose", "doses")} no pacote</span>}
            {now.itemKind === "vaccine" && now.quantity === 1 && <span>Preço por dose</span>}
            {now.itemKind === "service" && <span>Preço por serviço</span>}
            {now.itemKind !== "package" && now.quantity > 1 && <span>{now.quantity} doses juntas</span>}
            {now.listPrice && (
              <span>
                Tabela <Money value={now.listPrice} />
              </span>
            )}
            {now.discountPercent && <span>{now.discountPercent.replace(".", ",")}% de desconto</span>}
            {now.paymentMethod && <span>{now.paymentMethod}</span>}
            {(units.length > 1 || elsewhere) && !fixed && (
              <select
                aria-label={`Unidade de ${label}`}
                className={cn(selectClass, "h-8 w-auto bg-card py-0 text-xs", elsewhere && "border-warning")}
                value={now.unitId ?? ""}
                onChange={(e) => set({ unitId: e.target.value || null }, true)}
              >
                <option value="">Todas as unidades</option>
                {elsewhere && <option value={now.unitId!}>Unidade que o contrato não atende</option>}
                {units.map((u) => (
                  <option key={u.id} value={u.id}>
                    Só {u.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
        <MoneyBox
          label={`Preço de ${label}`}
          value={now.price}
          invalid={now.price === null && (review || !!refused)}
          onChange={(price) => set({ price, ...(price !== null && { quantity: doses }) })}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-10"
          aria-label={fixed ? `Tirar ${label} do contrato` : `Deixar ${label} de fora`}
          onClick={() => set({ removed: true }, true)}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      {amendment && row.currentPrice && (
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-sm">
          <Pair label="Atual">
            <Money value={row.currentPrice} />
          </Pair>
          <Pair label="Proposto">{now.price ? <Money value={now.price} /> : "—"}</Pair>
          <Pair label="Diferença">
            {!edit && row.difference ? <Money value={row.difference} signed /> : edit ? "…" : "—"}
          </Pair>
        </dl>
      )}
      {review && row.issue && <p className="text-xs break-words text-warning">{row.issue}</p>}
      {refused && (
        <p role="alert" className="text-xs break-words text-danger">
          {refused}
        </p>
      )}
      {otherDoses && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-9 bg-card px-3"
          onClick={() => set({ quantity: doses }, true)}
        >
          {now.itemKind === "package"
            ? `É o preço do pacote de ${plural(doses, "dose", "doses")}`
            : now.itemKind === "service"
              ? "É o preço de um serviço"
              : "É o preço de uma dose"}
        </Button>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs font-medium text-link">
        <OriginText origin={edit ? "edited" : row.origin} />
        {source && (
          <button
            type="button"
            className="inline-flex min-h-6 items-center gap-1 hover:underline"
            aria-label={`Ver ${label} no PDF, página ${source.page}`}
            onClick={() => show(source, true)}
          >
            <FileSearch className="size-3.5" aria-hidden="true" />
            Página {source.page}
          </button>
        )}
        {review && !row.blocking && (
          <button
            type="button"
            className="inline-flex min-h-6 items-center gap-1 hover:underline"
            aria-label={`${label}: está certo`}
            onClick={() => onChange(now, true)}
          >
            <Check className="size-3.5" aria-hidden="true" />
            Está certo
          </button>
        )}
        {(refused || (!edit && row.origin === "edited")) && !row.id.startsWith("new:") && (
          <button
            type="button"
            className="inline-flex min-h-6 items-center gap-1 hover:underline"
            aria-label={`Desfazer a correção de ${label}`}
            onClick={() => onReset(row.id)}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            Desfazer
          </button>
        )}
      </div>
    </li>
  );
}
function Pair({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-1.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold tabular-nums">{children}</dd>
    </div>
  );
}
