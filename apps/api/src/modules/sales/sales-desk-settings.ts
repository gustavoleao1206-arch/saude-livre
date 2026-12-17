/** Mesma lista de unidades da interface. A habilitação nunca substitui o controle de acesso. */
export function salesDeskEnabled(raw: string, unitId: string): boolean {
  const flag = raw.trim().toLowerCase();
  return flag === '*' || flag.split(',').some((entry) => entry.trim() === unitId.toLowerCase());
}
