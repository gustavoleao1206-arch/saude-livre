/** O agendamento já com a pessoa, a dose e o dia do retorno. Só identificadores e data no endereço, nunca o nome. */
export const scheduleHref = (personId: string, entitlementId: string | null, day: string | null = null) =>
  `/agendamentos/novo?patientId=${personId}${entitlementId ? `&entitlementId=${entitlementId}` : ""}${day ? `&dia=${day}` : ""}`;
