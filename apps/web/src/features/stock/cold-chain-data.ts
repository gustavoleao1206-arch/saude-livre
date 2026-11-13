// ARQUIVO SOB RESPONSABILIDADE DO CLAUDE (M03/M04 3.5). O Codex pode IMPORTAR, não editar.
//
// Fachada de dados da CADEIA DE FRIO (M04 2.4.13, decisão 3): equipamentos de refrigeração da
// unidade e leituras de temperatura. Ler: `stock.read`; equipamentos: `stock.settings.manage`;
// leituras e correções: `stock.temperature.record`. Até a integração (C-11), delega à API fictícia
// `@/mocks/supplies/cold-chain` (T-0009).
//
// - A faixa do equipamento trava na primeira leitura (`stock.equipment_locked`).
// - A leitura copia a faixa do equipamento e calcula `outOfRange` (na API, o banco calcula).
// - Correção = leitura nova que aponta a errada, com motivo; a errada continua no histórico.
// - `measuredAt` nas últimas 24 h e nunca no futuro (`stock.reading_out_of_window`).
import type * as C from "@sl/contracts";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";

export interface ColdChainData {
  /** `GET /cold-equipments?unitId=`. */
  equipments(query: C.ColdEquipmentListQuery): Promise<C.ColdEquipmentList>;
  /** `POST /cold-equipments` → 201. */
  createEquipment(input: C.ColdEquipmentCreateRequest): Promise<C.ColdEquipment>;
  /** `PATCH /cold-equipments/:id` com `version`. */
  updateEquipment(id: string, input: C.ColdEquipmentUpdateRequest): Promise<C.ColdEquipment>;
  /** `POST /cold-equipments/:id/deactivate` com `version`. */
  deactivateEquipment(id: string, input: C.VersionedRequest): Promise<C.ColdEquipment>;
  /** `POST /cold-equipments/:id/reactivate` com `version`. */
  reactivateEquipment(id: string, input: C.VersionedRequest): Promise<C.ColdEquipment>;
  /** `GET /cold-equipments/:id/readings` (cursor; período, fora da faixa). */
  readings(equipmentId: string, query: C.TemperatureReadingListQuery): Promise<C.TemperatureReadingPage>;
  /** `POST /cold-equipments/:id/readings` → 201. */
  recordReading(equipmentId: string, input: C.TemperatureReadingCreateRequest): Promise<C.TemperatureReading>;
  /** `POST /cold-equipments/:id/readings/:readingId/correction` → 201. */
  correctReading(
    equipmentId: string,
    readingId: string,
    input: C.TemperatureReadingCorrectionRequest,
  ): Promise<C.TemperatureReading>;
}

/** Fachada para a sessão da tela (`SessionProvider`); ao trocar de unidade, recrie. */
export function createColdChainData(session: C.SessionContext): ColdChainData {
  return createColdChainMock(session);
}
