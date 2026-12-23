// O que a tela nova envia ao confirmar a entrada (ADR-0070): a recusa e a escolha de guardar o vínculo vão no item.
import type { ConsumableLine } from "../receipt-consumables";
import type { ReceiptValues } from "./form";
import { allRefused, sourceOf, type Context } from "./model";

/** O formulário da entrada, com cada item na linha inteira da nota e o recusado à parte. */
export function entryOf(values: ReceiptValues, ctx: Context) {
  return {
    ...values,
    items: values.items.map((item) => {
      const product = ctx.products.find((p) => p.id === item.productId);
      const source = sourceOf(ctx.source, item._sourceNumber);
      const back = allRefused(item, product, ctx);
      return {
        ...item,
        // O que voltou inteiro não tem lote, pedido nem vínculo a guardar.
        lots: back ? [] : item.lots,
        orderItemId: back ? null : item.orderItemId,
        refusal: item.refused
          ? { doses: item.refusedDoses, reason: item.refusalReason, note: item.refusalNote ?? null }
          : null,
        rememberSupplierCode: item.rememberSupplierCode ?? true,
        invoiceDescription: source?.description.slice(0, 500) || null,
        invoiceUnit: source?.commercialUnitText.slice(0, 20) || null,
      };
    }),
    consumables: values.consumables as ConsumableLine[],
  };
}
/** O campo da tela que corresponde ao da API: a recusa é um grupo no envio e três campos no item. */
export const formPath = (path: string) =>
  path.replace(/^(items\.\d+)\.refusal(?:\.(\w+))?$/, (_, item: string, part?: string) =>
    [item, { reason: "refusalReason", note: "refusalNote" }[part ?? ""] ?? "refusedDoses"].join("."),
  );
