import type * as C from "@sl/contracts";
import { createOfficialRecordsData, type OfficialRecordsData } from "../data";

/**
 * A fachada de sempre, com um cuidado: a configuração que esta tela abre é a da matriz. Numa dose de outra unidade, o atalho
 * "Abrir configuração" levaria à credencial errada, então ele não aparece. Nenhuma permissão entra ou sai aqui, e as demais
 * ações continuam as que o servidor autorizou para a pessoa naquela unidade.
 */
export function matrixData(session: C.SessionContext): OfficialRecordsData {
  const data = createOfficialRecordsData(session);
  const own = (detail: C.OfficialRecordDetail): C.OfficialRecordDetail => {
    if (detail.item.unit.id === session.activeUnitId) return detail;
    const issue = (i: C.OfficialRecordIssue) => (i.target === "settings" ? { ...i, target: null, targetId: null } : i);
    return {
      ...detail,
      issues: detail.issues.map(issue),
      actions: detail.actions.filter((a) => a !== "open_settings"),
    };
  };
  return { ...data, detail: async (id) => own(await data.detail(id)) };
}
