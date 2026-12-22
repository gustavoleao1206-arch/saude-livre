import type { SessionContext } from "@sl/contracts";

const listed = (value: string | undefined) => (value ?? "").split(",").map((v) => v.trim());

/**
 * (ADR-0063) As unidades da pessoa com Vendas e Caixa (PDV) ligado (`SALES_PDV_UNITS`: ids separados por vírgula, ou
 * `*`). Só vale onde o balcão (`SALES_DESK_UNITS`) também está ligado, porque a fila é a mesma. Vazia ou sem
 * configuração, vale a tela anterior, com os mesmos dados. Só no servidor: ao navegador vão apenas ids de unidades da
 * própria sessão.
 */
export function pdvUnits(session: SessionContext): string[] {
  const pdv = listed(process.env.SALES_PDV_UNITS);
  const desk = listed(process.env.SALES_DESK_UNITS);
  const on = (list: string[], id: string) => list.includes("*") || list.includes(id);
  return session.units.filter((u) => on(pdv, u.id) && on(desk, u.id)).map((u) => u.id);
}
