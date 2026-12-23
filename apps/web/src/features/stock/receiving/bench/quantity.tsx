"use client";
import { useState, type ReactNode } from "react";
import { useFieldArray, useFormContext } from "react-hook-form";
import { Plus, ScanBarcode, Trash2 } from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { day, focusClass, number } from "../../center/common";
import { CodeReader, type CodeRead } from "../../scan/code-reader";
import { dateLabel, SupplyBadge } from "../../shared";
import { useDesk } from "../desk";
import { CheckField, Choices, ExpiryField, fieldId, TextField } from "../fields";
import { automaticDoses, blankLot, dosesOf, type ReceiptValues } from "../form";
import { ReasonSelect, signature } from "../item-detail";
import { acceptedOf, allRefused, isShort, MAX_HOLD_REASON, MAX_REASON, noteNumber, refusedOf } from "../model";
import { OriginNote, Part, type ItemDesk } from "./parts";
import { conversionText, dosesText, notedItem, notedLot, packText, resolvedExpiry, unitText } from "./rules";

const UNITS = ["pack", "vial", "dose"] as const;

/** Quanto chegou, na palavra da nota e em doses. O fator é o do cadastro da apresentação, aplicado uma vez só. */
export function Quantity({ desk, register }: { desk: ItemDesk; register?: () => void }) {
  const { item, product, products, source, name, change, follow } = desk;
  const noted = notedItem(source, products);
  const conversion = conversionText(item, product);
  // O que este fornecedor usou da última vez, só quando a nota não diz: a pessoa confirma com um toque.
  const before = !item.commercialUnit && item._match?.commercialUnit ? item._match.commercialUnit : null;
  const taxable = source?.taxable;
  const shown = { commercialUnit: item.commercialUnit, quantity: item.quantity };
  return (
    <Part title="Quantidade e embalagem">
      {source && (
        <p className="text-sm">
          <span className="text-muted-foreground">Na nota: </span>
          <strong className="tabular-nums">
            {noteNumber(source.quantity) || "quantidade não lida"} {source.commercialUnitText || "(sem unidade)"}
          </strong>
          {item.commercialUnit && item.quantity !== null && item.commercialUnit !== "dose" && (
            <span className="tabular-nums"> → {unitText(item.quantity, item.commercialUnit)}</span>
          )}
          {taxable?.quantity && taxable.unitText !== source.commercialUnitText && (
            <span className="block text-xs text-muted-foreground">
              Para impostos, a nota conta {noteNumber(taxable.quantity)} {taxable.unitText}. Não entra na conta das
              doses.
            </span>
          )}
        </p>
      )}
      <div className="grid items-start gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div>
          <Choices
            name={`${name}.commercialUnit`}
            label={
              source?.commercialUnitText && !item.commercialUnit
                ? `O que é "${source.commercialUnitText}" nesta nota?`
                : "A quantidade está em"
            }
            options={UNITS.map((value) => ({
              value,
              label: C.COMMERCIAL_UNIT_LABELS[value],
              hint: product ? dosesText(C.dosesPerCommercialUnit(value, product)) : undefined,
            }))}
            onPick={() => follow({ commercialUnit: shown.commercialUnit })}
          />
          {before && (
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
              <p>
                Na última entrada deste código, era <strong>{C.COMMERCIAL_UNIT_LABELS[before].toLowerCase()}</strong>.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => change({ commercialUnit: before })}>
                Usar {C.COMMERCIAL_UNIT_LABELS[before].toLowerCase()}
              </Button>
            </div>
          )}
        </div>
        <div>
          <TextField
            name={`${name}.quantity`}
            label="Quantidade"
            type="number"
            inputMode="numeric"
            onEdit={() => follow({ quantity: shown.quantity })}
            required
          />
          <OriginNote
            what="Quantidade"
            noted={noted?.quantity == null ? null : number(noted.quantity)}
            current={item.quantity === null ? null : number(item.quantity)}
            restore={() => change({ quantity: noted!.quantity })}
          />
        </div>
      </div>
      <p
        aria-live="polite"
        className={`rounded-lg px-3 py-2 text-sm tabular-nums ${conversion.total === null ? "bg-muted text-muted-foreground" : "bg-primary/5 font-semibold text-primary"}`}
      >
        {conversion.text}
      </p>
      {product && (
        <details className="text-sm">
          <summary className={`cursor-pointer rounded text-link ${focusClass}`}>
            A caixa traz outra quantidade de doses?
          </summary>
          <div className="space-y-2 pt-2">
            <p>
              Pelo cadastro, {product.tradeName} tem {packText(product)}. Uma caixa com outra quantidade é outra
              apresentação: escolha a certa em “Alterar vínculo”
              {register ? " ou cadastre." : ", ou peça o cadastro a quem cuida do catálogo."}
            </p>
            {register && (
              <Button type="button" variant="outline" size="sm" onClick={register}>
                <Plus />
                Cadastrar outra embalagem
              </Button>
            )}
          </div>
        </details>
      )}
    </Part>
  );
}

/** Uma linha por lote, com o que a nota diz ao lado do que foi conferido, a retenção, a recusa e a conta fechando. */
export function LotsPart({ desk, read, message }: { desk: ItemDesk; read: (v: CodeRead) => void; message: string }) {
  const { item, product, source, name, change, follow } = desk;
  const { ctx } = useDesk();
  const { control, setValue } = useFormContext<ReceiptValues>();
  const lots = `${name}.lots` as const;
  const { fields, append, remove } = useFieldArray({ control, name: lots });
  const [reader, setReader] = useState(false);
  const total = dosesOf(item, product);
  const entering = acceptedOf(item, product, ctx);
  const refused = refusedOf(item, ctx) ?? 0;
  const back = allRefused(item, product, ctx);
  const sum = back ? 0 : item.lots.reduce((n, l) => n + (l.doses ?? 0), 0);
  const held = back ? 0 : item.lots.reduce((n, l) => n + (l.held ? (l.doses ?? 0) : 0), 0);
  const automatic = automaticDoses(item, source, product);
  const canApply =
    !item.refused &&
    total !== null &&
    sum !== total &&
    automatic.every((d) => d !== null) &&
    automatic.reduce<number>((n, d) => n + (d ?? 0), 0) === total;
  const shownRefused = item.refusedDoses;
  return (
    <Part
      title="Lotes e validade"
      aside={
        !back && (
          <Button type="button" variant="outline" size="sm" aria-expanded={reader} onClick={() => setReader((v) => !v)}>
            <ScanBarcode />
            Conferir com o leitor
          </Button>
        )
      }
    >
      {reader && !back && (
        <>
          <CodeReader onRead={read} />
          <p role="status" className="text-sm empty:hidden">
            {message}
          </p>
        </>
      )}
      {back ? (
        <p className="rounded-lg bg-muted px-3 py-2 text-sm">
          Tudo foi recusado: nenhuma dose entra no estoque, e não há lote a informar.
        </p>
      ) : (
        <>
          <ul className="divide-y">
            {fields.map((f, j) => {
              const lot = item.lots[j];
              if (!lot) return null;
              const at = `${lots}.${j}` as const;
              const noted = notedLot(item, source, j);
              const ends = resolvedExpiry(lot.expiresOn);
              return (
                <li key={f.id} className="py-3 first:pt-0">
                  <fieldset className="min-w-0 space-y-2">
                    <legend className="sr-only">Lote {j + 1}</legend>
                    <div className="grid grid-cols-2 items-start gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_7rem]">
                      <div>
                        <TextField
                          name={`${at}.lotNumber`}
                          label={fields.length > 1 ? `Lote ${String(j + 1)}` : "Lote"}
                          format={C.normalizeLotNumber}
                          required
                        />
                        <OriginNote
                          what="Lote"
                          noted={noted ? C.normalizeLotNumber(noted.lotNumber) : null}
                          current={lot.lotNumber || null}
                          restore={() =>
                            setValue(`${at}.lotNumber`, C.normalizeLotNumber(noted!.lotNumber), { shouldDirty: true })
                          }
                        />
                      </div>
                      <div>
                        <ExpiryField name={`${at}.expiresOn`} required />
                        {ends && <p className="mt-1 text-xs font-medium tabular-nums">Vale até {day(ends)}</p>}
                        <OriginNote
                          what="Validade"
                          noted={noted ? day(noted.expiresOn) : null}
                          current={
                            lot.expiresOn
                              ? /^\d{4}-\d{2}-\d{2}$/.test(lot.expiresOn)
                                ? day(lot.expiresOn)
                                : lot.expiresOn
                              : null
                          }
                          restore={() => setValue(`${at}.expiresOn`, noted!.expiresOn, { shouldDirty: true })}
                        />
                      </div>
                      <div className="max-sm:col-span-2">
                        <TextField name={`${at}.doses`} label="Doses" type="number" inputMode="numeric" required />
                      </div>
                    </div>
                    {lot.checkedSignature === signature(lot) && <SupplyBadge>Conferido pelo leitor</SupplyBadge>}
                    <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
                      <CheckField name={`${at}.held`} label="Reter este lote (as doses entram bloqueadas)" />
                      <details className="text-sm">
                        <summary className={`min-h-8 cursor-pointer rounded text-link ${focusClass}`}>
                          Fabricação{lot.manufacturedOn ? ` ${dateLabel(lot.manufacturedOn)}` : ""}
                        </summary>
                        <TextField name={`${at}.manufacturedOn`} label="Data de fabricação" type="date" />
                      </details>
                      {fields.length > 1 && (
                        <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => remove(j)}>
                          <Trash2 />
                          Tirar o lote {j + 1}
                        </Button>
                      )}
                    </div>
                    {lot.held && (
                      <TextField
                        name={`${at}.holdReason`}
                        label="Motivo da retenção"
                        type="textarea"
                        maxLength={MAX_HOLD_REASON}
                        required
                      />
                    )}
                  </fieldset>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              {...fieldId(lots)}
              onClick={() => append(structuredClone(blankLot))}
            >
              <Plus />
              Outro lote
            </Button>
            {canApply && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => automatic.forEach((d, j) => setValue(`${lots}.${j}.doses`, d, { shouldDirty: true }))}
              >
                Usar as quantidades da nota nos lotes
              </Button>
            )}
          </div>
          {(item.confirmShortExpiry || item.lots.some((lot) => isShort(lot, ctx.today))) && (
            <CheckField
              name={`${name}.confirmShortExpiry`}
              label={`Recebo o lote que vence em menos de ${String(C.STOCK_SHORT_EXPIRY_DAYS)} dias`}
            />
          )}
        </>
      )}
      <div className="space-y-3 rounded-lg border p-3">
        <CheckField
          name={`${name}.refused`}
          label="Alguma dose deste item foi recusada na porta"
          onPick={(on) => follow({ refused: !on })}
        />
        {item.refused && (
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <TextField
                name={`${name}.refusedDoses`}
                label="Doses recusadas"
                type="number"
                inputMode="numeric"
                onEdit={() => follow({ refusedDoses: shownRefused })}
                required
              />
              {total !== null && item.refusedDoses !== total && (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-h-6 px-0 text-xs"
                  onClick={() => change({ refusedDoses: total })}
                >
                  Recusar as {dosesText(total)}
                </Button>
              )}
            </div>
            <ReasonSelect name={`${name}.refusalReason`} />
            <div className="sm:col-span-2">
              <TextField
                name={`${name}.refusalNote`}
                label="Descrição (opcional)"
                type="textarea"
                maxLength={MAX_REASON}
              />
            </div>
          </div>
        )}
      </div>
      <Tally
        total={total}
        entering={entering}
        refused={refused}
        sum={sum}
        held={held}
        whole={!!product && !!item.commercialUnit}
      />
    </Part>
  );
}

/** Previsto, conferido e a diferença, sempre em doses, e o que cada parte vira no estoque. */
function Tally({
  total,
  entering,
  refused,
  sum,
  held,
  whole,
}: {
  total: number | null;
  entering: number | null;
  refused: number;
  sum: number;
  held: number;
  whole: boolean;
}) {
  const difference = total === null ? null : sum + refused - total;
  const cell = (label: string, value: ReactNode, tone = "") => (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={`text-base font-semibold tabular-nums ${tone}`}>{value}</dd>
    </div>
  );
  return (
    <div aria-live="polite" className="space-y-2 rounded-lg bg-muted/60 px-3 py-2">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-right sm:grid-cols-4">
        {cell("Previsto na nota", total === null ? "—" : number(total))}
        {cell("Nos lotes", number(sum))}
        {cell("Recusadas", number(refused))}
        {cell(
          "Diferença",
          difference === null ? "—" : difference > 0 ? `+${number(difference)}` : number(difference),
          difference === null ? "" : difference === 0 ? "text-success" : "text-danger",
        )}
      </dl>
      <p className="text-sm">
        {total === null
          ? whole
            ? "Confira a quantidade para comparar as doses."
            : "A comparação em doses aparece quando a vacina e a unidade estiverem definidas."
          : difference !== 0
            ? difference! < 0
              ? `Faltam ${dosesText(-difference!)} nos lotes ou na recusa.`
              : `Há ${dosesText(difference!)} a mais do que a nota.`
            : entering === 0
              ? "Nenhuma dose entra no estoque."
              : `Entram ${dosesText(entering ?? 0)}: ${number(sum - held)} disponíveis e ${number(held)} retidas.`}
      </p>
    </div>
  );
}
