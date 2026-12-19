"use client";
import { useState } from "react";
import { z } from "zod";
import * as C from "@sl/contracts";
import { ProblemError } from "@/lib/api/problem";
import { brazilianMoneySchema, Field, Filter, Modal, SupplyForm, useStock } from "../shared";

export type StockItem = C.ConsumableStock["items"][number];
export type Operation = "consumption" | "loss" | "count" | "opening";

const MAX_LINES = 100;
const quantity = (min: number) =>
  z
    .number({ error: "Informe um número" })
    .int("Use um número inteiro")
    .min(min, min ? `Informe ao menos ${min}` : "Informe zero ou mais")
    .max(10_000_000, "A quantidade passa do limite")
    .nullable();

const TEXTS: Record<
  Operation,
  { title: string; description: string; quantity: string; save: string; empty: string; reason: string }
> = {
  consumption: {
    title: "Registrar uso",
    description: "Preencha só o que saiu do estoque. O custo médio do momento fica gravado em cada saída.",
    quantity: "Quantidade usada",
    save: "Confirmar uso",
    empty: "Nenhum insumo com saldo nesta unidade.",
    reason: "Observação (opcional)",
  },
  loss: {
    title: "Registrar perda",
    description: "Para o que quebrou, venceu ou se perdeu. Preencha só o que saiu.",
    quantity: "Quantidade perdida",
    save: "Confirmar perda",
    empty: "Nenhum insumo com saldo nesta unidade.",
    reason: "O que aconteceu",
  },
  count: {
    title: "Contar insumos",
    description:
      "Preencha só o que foi contado. A falta sai como uso do período, e a sobra entra pelo custo médio. O que ficar em branco não muda.",
    quantity: "Quantidade contada",
    save: "Confirmar contagem",
    empty: "Nenhum insumo cadastrado.",
    reason: "Observação (opcional)",
  },
  opening: {
    title: "Saldo inicial",
    description:
      "Para o que já estava na unidade antes do controle. Cada insumo aceita o saldo inicial uma vez, antes do primeiro movimento.",
    quantity: "Quantidade em estoque",
    save: "Confirmar saldo inicial",
    empty: "Todos os insumos desta unidade já têm movimento.",
    reason: "De onde vem este saldo",
  },
};

/** Os insumos que cada operação aceita. */
const eligible: Record<Operation, (i: StockItem) => boolean> = {
  consumption: (i) => i.onHand > 0,
  loss: (i) => i.onHand > 0,
  count: () => true,
  opening: (i) => i.canOpen && i.consumable.status === "active",
};

const schemaFor = (operation: Operation) =>
  z
    .object({
      reason: z.string(),
      lines: z.array(z.object({ quantity: quantity(operation === "count" ? 0 : 1), unitCost: z.string() })),
    })
    .transform((value, ctx) => {
      const filled = value.lines.flatMap((line, index) => (line.quantity === null ? [] : [{ ...line, index }]));
      if (!filled.length) ctx.addIssue({ code: "custom", message: "Preencha ao menos um insumo" });
      if (filled.length > MAX_LINES)
        ctx.addIssue({ code: "custom", message: `Envie até ${MAX_LINES} insumos por vez` });
      const reason = value.reason.trim();
      const required = operation === "loss" || operation === "opening";
      if (reason.length < 3 && (required || reason.length > 0))
        ctx.addIssue({ code: "custom", path: ["reason"], message: "Escreva ao menos 3 caracteres" });
      const lines = filled.map((line) => {
        if (operation !== "opening") return { index: line.index, quantity: line.quantity!, unitCost: "" };
        const cost = brazilianMoneySchema(4).safeParse(line.unitCost);
        if (!cost.success)
          ctx.addIssue({
            code: "custom",
            path: ["lines", line.index, "unitCost"],
            message: line.unitCost.trim() ? cost.error.issues[0]!.message : "Informe o custo",
          });
        return { index: line.index, quantity: line.quantity!, unitCost: cost.data ?? "" };
      });
      return { reason: reason || null, lines };
    });

/** A posição na nota enviada vira a posição na tela: o erro aparece no insumo certo. */
function onScreen(error: unknown, lines: readonly { index: number }[]) {
  if (!(error instanceof ProblemError) || !error.problem.errors?.length) return error;
  return new ProblemError(
    {
      ...error.problem,
      errors: error.problem.errors.map((e) => ({
        ...e,
        path: e.path
          .replace(/^lines\.(\d+)/, (path, n: string) => (lines[Number(n)] ? `lines.${lines[Number(n)]!.index}` : path))
          .replace(/\.(counted|expected|consumableId)$/, ".quantity"),
      })),
    },
    error.receivedAt,
  );
}

export function OperationForm({
  operation,
  unitId,
  items,
  onClose,
  onSaved,
  onStale,
}: {
  operation: Operation;
  unitId: string;
  /** O saldo atual: a contagem usa o mais recente, mesmo depois de abrir a janela. */
  items: readonly StockItem[];
  onClose: () => void;
  onSaved: (notice: string) => void;
  onStale: () => void;
}) {
  const { stock } = useStock();
  const text = TEXTS[operation];
  const [rows] = useState(() => items.filter(eligible[operation]));
  const [search, setSearch] = useState("");
  const current = (id: string) => items.find((i) => i.consumable.id === id)?.onHand ?? 0;
  const wanted = C.normalizeCatalogName(search);
  async function send(reason: string | null, lines: { index: number; quantity: number; unitCost: string }[]) {
    const id = (index: number) => rows[index]!.consumable.id;
    if (operation === "count") {
      const { items: moved } = await stock.countConsumables({
        unitId,
        reason,
        lines: lines.map((l) => ({
          consumableId: id(l.index),
          counted: l.quantity,
          expected: current(id(l.index)),
        })),
      });
      return moved.length
        ? `Contagem registrada. ${moved.length === 1 ? "1 insumo teve diferença." : `${moved.length} insumos tiveram diferença.`}`
        : "Contagem registrada. Tudo bateu com o saldo.";
    }
    if (operation === "opening") {
      await stock.openConsumables({
        unitId,
        reason: reason!,
        lines: lines.map((l) => ({ consumableId: id(l.index), quantity: l.quantity, unitCost: l.unitCost })),
      });
      return "Saldo inicial registrado.";
    }
    await stock.recordConsumableOutput({
      unitId,
      kind: operation,
      reason,
      lines: lines.map((l) => ({ consumableId: id(l.index), quantity: l.quantity })),
    });
    return operation === "loss" ? "Perda registrada." : "Uso registrado.";
  }
  return (
    <Modal title={text.title} description={text.description} onClose={onClose}>
      {rows.length === 0 ? (
        <p>{text.empty}</p>
      ) : (
        <>
          {rows.length > 8 && <Filter label="Filtrar a lista" value={search} onChange={setSearch} />}
          <SupplyForm
            schema={schemaFor(operation)}
            defaults={{ reason: "", lines: rows.map(() => ({ quantity: null, unitCost: "" })) }}
            label={text.save}
            savedMessage=""
            onSave={async ({ reason, lines }) => {
              try {
                onSaved(await send(reason, lines));
              } catch (error) {
                // O saldo mudou: a tela busca o atual, e a pessoa confere e confirma de novo.
                if (error instanceof ProblemError && error.code.startsWith("consumable.")) onStale();
                throw onScreen(error, lines);
              }
            }}
          >
            <ul className="divide-y rounded-lg border">
              {rows.map(({ consumable }, index) => (
                <li
                  key={consumable.id}
                  // Escondido pelo filtro, o campo continua no formulário com o que já foi digitado.
                  hidden={!!wanted && !C.normalizeCatalogName(consumable.name).includes(wanted)}
                  className="p-4"
                >
                  <fieldset className="grid min-w-0 gap-4 sm:grid-cols-2">
                    <legend className="float-left w-full pb-2 text-sm font-medium [overflow-wrap:anywhere] sm:col-span-2">
                      {consumable.name}
                      {operation !== "opening" && (
                        <span className="block font-normal text-muted-foreground">
                          Saldo no sistema: {C.consumableQuantityText(current(consumable.id), consumable.unit)}
                        </span>
                      )}
                    </legend>
                    <Field
                      name={`lines.${index}.quantity`}
                      label={text.quantity}
                      type="number"
                      help={`Em ${unitWord(consumable.unit)}.`}
                    />
                    {operation === "opening" && (
                      <Field
                        name={`lines.${index}.unitCost`}
                        label={`Custo de cada ${C.CONSUMABLE_UNIT_LABELS[consumable.unit].toLocaleLowerCase("pt-BR")} (R$)`}
                        type="money"
                        help="Com até 4 casas decimais, como 0,4525."
                      />
                    )}
                  </fieldset>
                </li>
              ))}
            </ul>
            <Field
              name="reason"
              label={text.reason}
              type="textarea"
              required={operation !== "consumption" && operation !== "count"}
            />
          </SupplyForm>
        </>
      )}
    </Modal>
  );
}

const unitWord = (unit: C.ConsumableUnit) => C.consumableQuantityText(2, unit).replace(/^2 /, "");

export function ReverseForm({
  movement,
  onClose,
  onSaved,
}: {
  movement: C.ConsumableMovement;
  onClose: () => void;
  onSaved: (notice: string) => void;
}) {
  const { stock } = useStock();
  return (
    <Modal
      title={`Estornar · ${movement.consumable.name}`}
      description={`${C.CONSUMABLE_MOVEMENT_KIND_LABELS[movement.kind]} de ${C.consumableQuantityText(Math.abs(movement.quantity), movement.consumable.unit)}. O lançamento continua no histórico, com o estorno ao lado.`}
      onClose={onClose}
    >
      <SupplyForm
        schema={C.ConsumableReverseRequestSchema}
        defaults={{ reason: "" }}
        label="Confirmar estorno"
        savedMessage=""
        onSave={async (input) => {
          await stock.reverseConsumableMovement(movement.id, input);
          onSaved("Lançamento estornado.");
        }}
      >
        <Field name="reason" label="Motivo do estorno" type="textarea" required />
      </SupplyForm>
    </Modal>
  );
}
