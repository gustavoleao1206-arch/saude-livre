// API fictícia da gestão sanitária do estoque (ADR-0045 etapa 4; 0.54.0): as mesmas regras da API real
// (apps/api/src/modules/stock/stock-sanitary.service.ts, stock-trace.service.ts e cold-chain.service.ts), sobre a
// massa sintética de src/mocks/supplies: no DEMO-6, a excursão de 20 doses, a quarentena de 10 esperando a avaliação e
// a quebra de 2 doses esperando o descarte; na Câmara sintética 1, a manutenção de 10 dias atrás.
import { beforeEach, describe, expect, it } from "vitest";
import * as C from "@sl/contracts";
import { getMockSession } from "@/mocks/session";
import { createColdChainMock } from "@/mocks/supplies/cold-chain";
import { createStockMock } from "@/mocks/supplies/stock";
import { balance, getStockState } from "@/mocks/supplies/stock-state";
import { resetSuppliesStore, suppliesMockControls } from "@/mocks/supplies/store";
import { admin, manager, receipt, unitId } from "./fixtures";

const aplicador = () => getMockSession("aplicador");
const problem = (code: C.ProblemCode, path?: string) => ({
  problem: path ? { code, errors: [expect.objectContaining({ path })] } : { code },
});
const lot = (n: string) => getStockState(admin()).lots.find((l) => l.lotNumber === n)!;
const blockOf = (n: string, origin: C.StockBlockOrigin) =>
  getStockState(admin()).blocks.find((b) => b.lot.lotNumber === n && b.origin === origin)!;
const decision = { justification: "Conferido pelo responsável técnico", evidence: "Laudo sintético 7" };
const pdf = (text = "%PDF-1.4 laudo sintético") => new File([text], "laudo térmico.pdf", { type: "application/pdf" });
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01];

beforeEach(() => {
  resetSuppliesStore();
  suppliesMockControls.latencyMs = 0;
  suppliesMockControls.now = "2026-11-13T15:00:00Z";
});

describe("sementes da etapa 4", () => {
  it("quarentena e excursão esperando a avaliação, quebra esperando o descarte e a manutenção em dia", async () => {
    const api = createStockMock(admin());
    const blocks = (await api.blocks({ unitId, active: "true" })).items;
    const quarantine = blocks.find((b) => b.origin === "quarantine")!;
    expect(quarantine).toMatchObject({
      lot: expect.objectContaining({ lotNumber: "DEMO-6" }),
      quarantineReason: "receipt_divergence",
      dosesRemaining: 10,
      awaitingEvaluation: true,
      affectedAppointments: 0,
    });
    expect(blocks.filter((b) => b.awaitingEvaluation).map((b) => b.origin)).toEqual(
      expect.arrayContaining(["quarantine", "temperature_excursion"]),
    );
    expect(blocks.find((b) => b.origin === "pending_loss")?.awaitingEvaluation).toBe(false);

    const alerts = (await api.alerts({ unitId })).items;
    const waiting = alerts.filter((a) => a.kind === "quarantine_awaiting_evaluation");
    expect(waiting).toHaveLength(2);
    expect(waiting[0]).toMatchObject({ severity: "critical", entityType: "stock_block", unitId });
    expect(waiting.map((a) => a.message)).toContain(
      "Lote DEMO-6: 10 doses em quarentena aguardando a avaliação técnica",
    );
    expect(alerts.some((a) => a.kind === "equipment_service_due")).toBe(false);

    const pending = await api.pendingDisposals({ unitId });
    expect(pending.items).toEqual([
      expect.objectContaining({ doses: 2, reason: "broken", lot: expect.objectContaining({ lotNumber: "DEMO-6" }) }),
    ]);
    const [camara] = (await createColdChainMock(admin()).equipments({ unitId })).items;
    expect(camara).toMatchObject({ nextMaintenanceOn: "2027-05-02", maintenanceDue: false, monitoring: "manual" });
  });
});

describe("avaliação técnica do bloqueio", () => {
  it("liberação simples e perda recusam; libera e descarta pela avaliação, com o documento no razão", async () => {
    const api = createStockMock(admin());
    const q = blockOf("DEMO-6", "quarantine");
    await expect(api.releaseBlock(q.id, { doses: 1, note: "Conferida" })).rejects.toMatchObject(
      problem("stock.evaluation_required"),
    );
    await expect(
      api.recordLoss({ unitId, lotId: q.lot.id, doses: 1, blockId: q.id, reason: "damage" }),
    ).rejects.toMatchObject(problem("stock.evaluation_required"));

    const before = balance(getStockState(admin()), admin(), unitId, q.lot);
    const released = await api.evaluateBlock(q.id, { ...decision, decision: "release", doses: 4 });
    expect(released).toMatchObject({
      evaluation: { decision: "release", doses: 4, lossReason: null, lossRequestId: null, attachments: [] },
      block: { dosesRemaining: 6, awaitingEvaluation: true },
      loss: null,
    });
    const unblock = getStockState(admin()).movements.at(-1)!;
    expect(unblock).toMatchObject({ kind: "unblock", blockedDelta: -4, blockId: q.id, note: "Laudo sintético 7" });
    expect(balance(getStockState(admin()), admin(), unitId, q.lot).available).toBe(before.available + 4);

    const discarded = await api.evaluateBlock(q.id, {
      ...decision,
      decision: "discard",
      doses: 6,
      lossReason: "damage",
    });
    expect(discarded.loss).toMatchObject({ outcome: "posted", request: null });
    expect(discarded.block).toMatchObject({ dosesRemaining: 0, awaitingEvaluation: false });
    expect(discarded.evaluation).toMatchObject({ decision: "discard", lossReason: "damage" });
    expect(getStockState(admin()).movements.find((m) => m.id === discarded.loss!.movementId)).toMatchObject({
      kind: "loss",
      onHandDelta: -6,
      blockedDelta: -6,
      reason: "damage",
      note: "Laudo sintético 7",
    });
    await expect(api.evaluateBlock(q.id, { ...decision, decision: "release", doses: 1 })).rejects.toMatchObject(
      problem("stock.insufficient_available"),
    );

    const detail = await api.blockDetail(q.id);
    expect(detail.evaluations.map((e) => e.decision)).toEqual(["release", "discard"]);
    expect(detail).toMatchObject({ canEvaluate: false, appointments: [], equipmentName: null });
    const alerts = (await api.alerts({ unitId })).items.filter((a) => a.kind === "quarantine_awaiting_evaluation");
    expect(alerts).toHaveLength(1);
  });

  it("descarte acima do limite do dia vira pedido de perda, guardado na avaliação", async () => {
    const api = createStockMock(admin());
    const excursion = blockOf("DEMO-6", "temperature_excursion");
    const r = await api.evaluateBlock(excursion.id, {
      ...decision,
      decision: "discard",
      doses: 11,
      lossReason: "temperature_excursion",
    });
    expect(r.loss).toMatchObject({ outcome: "pending_approval", movementId: null });
    expect(r.evaluation.lossRequestId).toBe(r.loss!.request!.id);
    expect(r.loss!.request!.lines[0]!.blockId).toBe(excursion.id);
    // As doses do pedido continuam bloqueadas até a decisão, e não se avaliam de novo (como a API): só as outras 9.
    expect(r.block.dosesRemaining).toBe(20);
    await expect(
      api.evaluateBlock(excursion.id, { ...decision, decision: "release", doses: 10 }),
    ).rejects.toMatchObject(problem("stock.insufficient_available", "doses"));
    const released = await api.evaluateBlock(excursion.id, { ...decision, decision: "release", doses: 9 });
    expect(released.block.dosesRemaining).toBe(11);
    await expect(
      api.evaluateBlock(excursion.id, { ...decision, decision: "discard", doses: 1, lossReason: "damage" }),
    ).rejects.toMatchObject(problem("stock.insufficient_available", "doses"));
  });

  it("permissões, origens e erros na ordem da API", async () => {
    const api = createStockMock(admin());
    const q = blockOf("DEMO-6", "quarantine");
    const nurse = createStockMock(aplicador());
    expect((await nurse.blockDetail(q.id)).canEvaluate).toBe(false);
    expect((await api.blockDetail(q.id)).canEvaluate).toBe(true);
    await expect(nurse.evaluateBlock(q.id, { ...decision, decision: "release", doses: 1 })).rejects.toMatchObject(
      problem("access.forbidden"),
    );
    const pendingLoss = blockOf("DEMO-7", "pending_loss");
    await expect(
      api.evaluateBlock(pendingLoss.id, { ...decision, decision: "release", doses: 1 }),
    ).rejects.toMatchObject(problem("stock.block_origin_forbidden"));
    await expect(api.evaluateBlock(q.id, { ...decision, decision: "release", doses: 11 })).rejects.toMatchObject(
      problem("stock.insufficient_available"),
    );
    await expect(
      api.evaluateBlock(crypto.randomUUID(), { ...decision, decision: "release", doses: 1 }),
    ).rejects.toMatchObject(problem("resource.not_found"));
    await expect(api.evaluateBlock(q.id, { ...decision, decision: "discard", doses: 1 })).rejects.toMatchObject(
      problem("validation_failed", "lossReason"),
    );
    // Lote vencido: a avaliação não devolve ao uso.
    const expired = lot("DEMO-4");
    const held = await api.createBlock({
      unitId,
      lotId: expired.id,
      doses: 2,
      origin: "quarantine",
      quarantineReason: "damage",
      reason: "Caixa amassada",
    });
    await expect(api.evaluateBlock(held.id, { ...decision, decision: "release", doses: 1 })).rejects.toMatchObject(
      problem("stock.lot_expired"),
    );
  });
});

describe("bloqueio e a agenda", () => {
  it("solta as reservas que não cabem (a mais distante primeiro), reserva outro lote pelo FEFO e mostra o impacto", async () => {
    const api = createStockMock(admin());
    const l = lot("DEMO-3");
    const before = balance(getStockState(admin()), admin(), unitId, l);
    expect(before).toMatchObject({ onHand: 100, reserved: 2 });
    const b = await api.createBlock({
      unitId,
      lotId: l.id,
      doses: 99,
      origin: "quarantine",
      quarantineReason: "suspected_compromise",
      reason: "Frasco com partículas",
    });
    expect(b).toMatchObject({
      affectedAppointments: 1,
      awaitingEvaluation: true,
      quarantineReason: "suspected_compromise",
    });
    expect(balance(getStockState(admin()), admin(), unitId, l)).toMatchObject({ reserved: 1, blocked: 99 });
    const detail = await api.blockDetail(b.id);
    expect(detail.appointments).toHaveLength(1);
    const [item] = detail.appointments;
    expect(item).toMatchObject({ patientName: "João Fictício Souza", appointmentStatus: "confirmed" });
    // A reserva foi para o próximo lote da mesma vacina que vence depois do horário (o DEMO-6, pelo FEFO).
    expect(item!.nowReserved).toEqual({ lotId: lot("DEMO-6").id, lotNumber: "DEMO-6" });
    expect(getStockState(admin()).reservations.find((r) => r.id === item!.itemId)?.lotId).toBe(lot("DEMO-6").id);
    // Sem `patients.read`, o nome da pessoa não aparece.
    expect((await createStockMock(aplicador()).blockDetail(b.id)).appointments[0]!.patientName).toBeNull();
  });

  it("Aplicador põe em quarentena; equipamento e leitura precisam ser da unidade", async () => {
    const nurse = createStockMock(aplicador());
    const db = getStockState(admin());
    const [camara1, camara2] = db.equipments;
    const reading = db.readings.find((r) => r.equipmentId === camara1!.id)!;
    const base = {
      unitId,
      lotId: lot("DEMO-1").id,
      doses: 1,
      origin: "temperature_excursion" as const,
      reason: "Excursão",
    };
    const b = await nurse.createBlock({ ...base, equipmentId: camara1!.id, readingId: reading.id });
    expect(b).toMatchObject({ equipmentId: camara1!.id, readingId: reading.id, awaitingEvaluation: true });
    expect((await nurse.blockDetail(b.id)).equipmentName).toBe(camara1!.name);
    await expect(nurse.createBlock({ ...base, equipmentId: crypto.randomUUID() })).rejects.toMatchObject(
      problem("validation_failed", "equipmentId"),
    );
    await expect(nurse.createBlock({ ...base, equipmentId: camara2!.id, readingId: reading.id })).rejects.toMatchObject(
      problem("validation_failed", "readingId"),
    );
    await expect(nurse.createBlock({ ...base, origin: "quarantine" })).rejects.toMatchObject(
      problem("validation_failed", "quarantineReason"),
    );
  });
});

describe("descarte formal das perdas físicas", () => {
  it("registra, recusa perda inválida ou datas fora, cancela (com stock.adjust) e a perda volta a aguardar", async () => {
    const api = createStockMock(admin());
    const [loss] = (await api.pendingDisposals({ unitId })).items;
    const input = {
      unitId,
      destination: "healthcare_waste_collection" as const,
      companyName: "Coleta Fictícia Ltda",
      disposedOn: "2026-11-13",
      movementIds: [loss!.movementId],
    };
    await expect(api.createDisposal({ ...input, disposedOn: "2026-11-14" })).rejects.toMatchObject(
      problem("validation_failed", "disposedOn"),
    );
    await expect(api.createDisposal({ ...input, disposedOn: "2026-11-10" })).rejects.toMatchObject(
      problem("validation_failed", "disposedOn"),
    );
    await expect(api.createDisposal({ ...input, movementIds: [crypto.randomUUID()] })).rejects.toMatchObject(
      problem("stock.disposal_invalid", "movementIds"),
    );
    // O extravio não tem o que destinar.
    const missing = await api.recordLoss({ unitId, lotId: lot("DEMO-1").id, doses: 1, reason: "missing" });
    expect((await api.pendingDisposals({ unitId })).items.map((i) => i.movementId)).not.toContain(missing.movementId);
    await expect(api.createDisposal({ ...input, movementIds: [missing.movementId!] })).rejects.toMatchObject(
      problem("stock.disposal_invalid"),
    );

    const d = await api.createDisposal(input);
    expect(d).toMatchObject({ doses: 2, cancelled: null, attachments: [], unitId });
    expect(d.items).toEqual([expect.objectContaining({ movementId: loss!.movementId, reason: "broken" })]);
    expect((await api.pendingDisposals({ unitId })).items).toEqual([]);
    await expect(api.createDisposal(input)).rejects.toMatchObject(problem("stock.disposal_invalid"));
    expect((await api.disposals({ unitId })).items.map((v) => v.id)).toEqual([d.id]);
    expect((await api.disposals({ unitId, from: "2026-11-14" })).items).toEqual([]);

    await expect(
      createStockMock(aplicador()).cancelDisposal(d.id, { reason: "Registro duplicado" }),
    ).rejects.toMatchObject(problem("access.forbidden"));
    const cancelled = await api.cancelDisposal(d.id, { reason: "Registro duplicado" });
    expect(cancelled.cancelled).toMatchObject({ reason: "Registro duplicado" });
    expect(cancelled.items).toHaveLength(1);
    await expect(api.cancelDisposal(d.id, { reason: "De novo" })).rejects.toMatchObject(
      problem("stock.disposal_cancelled"),
    );
    expect((await api.pendingDisposals({ unitId })).items.map((i) => i.movementId)).toEqual([loss!.movementId]);
  });
});

describe("arquivos", () => {
  it("guarda pelo conteúdo, lista, baixa, respeita o limite, a permissão e o descarte cancelado", async () => {
    const api = createStockMock(admin());
    const [loss] = (await api.pendingDisposals({ unitId })).items;
    const d = await api.createDisposal({
      unitId,
      destination: "health_authority",
      disposedOn: "2026-11-13",
      movementIds: [loss!.movementId],
    });
    const owner = { ownerType: "disposal" as const, ownerId: d.id };
    const a = await api.uploadAttachment(owner, pdf());
    expect(a).toMatchObject({
      fileName: "laudo térmico.pdf",
      contentType: "application/pdf",
      sizeBytes: new TextEncoder().encode("%PDF-1.4 laudo sintético").length,
    });
    expect((await api.attachments(owner)).items.map((v) => v.id)).toEqual([a.id]);
    expect((await api.disposals({ unitId })).items[0]!.attachments.map((v) => v.id)).toEqual([a.id]);
    const file = await api.downloadAttachment(a.id);
    expect(file.fileName).toBe("laudo térmico.pdf");
    expect(await file.blob.text()).toBe("%PDF-1.4 laudo sintético");
    // O tipo declarado precisa ser o do conteúdo.
    await expect(
      api.uploadAttachment(owner, new File([new Uint8Array(PNG)], "foto.pdf", { type: "application/pdf" })),
    ).rejects.toMatchObject(problem("stock.attachment_invalid"));
    await expect(
      api.uploadAttachment(owner, new File([new Uint8Array(PNG)], "foto.png", { type: "image/png" })),
    ).resolves.toMatchObject({ contentType: "image/png" });
    for (let i = 0; i < 3; i++) await api.uploadAttachment(owner, pdf());
    await expect(api.uploadAttachment(owner, pdf())).rejects.toMatchObject(problem("stock.attachment_limit"));

    // A avaliação técnica: o arquivo é de quem libera pela qualidade.
    const q = blockOf("DEMO-6", "quarantine");
    const { evaluation } = await api.evaluateBlock(q.id, { ...decision, decision: "release", doses: 1 });
    await expect(
      createStockMock(aplicador()).uploadAttachment({ ownerType: "block_evaluation", ownerId: evaluation.id }, pdf()),
    ).rejects.toMatchObject(problem("access.forbidden"));
    await api.uploadAttachment({ ownerType: "block_evaluation", ownerId: evaluation.id }, pdf());
    expect((await api.blockDetail(q.id)).evaluations[0]!.attachments).toHaveLength(1);
    await expect(
      api.uploadAttachment({ ownerType: "equipment_event", ownerId: crypto.randomUUID() }, pdf()),
    ).rejects.toMatchObject(problem("resource.not_found"));
    await expect(api.downloadAttachment(crypto.randomUUID())).rejects.toMatchObject(problem("resource.not_found"));

    const other = await createStockMock(manager()).createDisposal({
      unitId,
      destination: "health_authority",
      disposedOn: "2026-11-13",
      movementIds: [
        (await api.recordLoss({ unitId, lotId: lot("DEMO-1").id, doses: 1, reason: "broken" })).movementId!,
      ],
    });
    await api.cancelDisposal(other.id, { reason: "Registro duplicado" });
    await expect(api.uploadAttachment({ ownerType: "disposal", ownerId: other.id }, pdf())).rejects.toMatchObject(
      problem("stock.disposal_cancelled"),
    );
  });
});

describe("rede de frio: ocorrências e lotes guardados", () => {
  it("registra a ocorrência na janela; a calibração vencida vira alerta", async () => {
    const cold = createColdChainMock(admin());
    const [camara] = (await cold.equipments({ unitId })).items;
    const page = await cold.events(camara!.id, {});
    expect(page.items).toEqual([expect.objectContaining({ kind: "maintenance", reference: "OS-SINT-0001" })]);
    await expect(
      cold.recordEvent(camara!.id, {
        kind: "power_failure",
        startedAt: "2026-10-01T10:00:00.000Z",
        description: "Queda de energia sintética",
      }),
    ).rejects.toMatchObject(problem("stock.event_out_of_window"));
    await expect(
      cold.recordEvent(camara!.id, {
        kind: "power_failure",
        startedAt: "2026-11-13T10:00:00.000Z",
        endedAt: "2026-11-14T10:00:00.000Z",
        description: "Queda de energia sintética",
      }),
    ).rejects.toMatchObject(problem("validation_failed", "endedAt"));
    const calibration = await cold.recordEvent(camara!.id, {
      kind: "calibration",
      startedAt: "2026-11-13T09:00:00.000Z",
      description: "Calibração sintética do termômetro",
      nextDueOn: "2026-11-12",
      reference: "CERT-SINT-1",
    });
    expect(calibration).toMatchObject({ kind: "calibration", attachments: [], endedAt: null });
    expect((await cold.events(camara!.id, { kind: "calibration" })).items.map((e) => e.id)).toEqual([calibration.id]);
    const [after] = (await cold.equipments({ unitId })).items;
    expect(after).toMatchObject({ nextCalibrationOn: "2026-11-12", calibrationDue: true, maintenanceDue: false });
    const due = (await createStockMock(admin()).alerts({ unitId })).items.find(
      (a) => a.kind === "equipment_service_due",
    );
    expect(due).toMatchObject({
      severity: "warning",
      entityType: "cold_equipment",
      entityId: camara!.id,
      dueOn: "2026-11-12",
      message: `${camara!.name}: calibração prevista para 12/11/2026 sem registro`,
    });
    await expect(
      createColdChainMock(getMockSession("recepcao")).recordEvent(camara!.id, {
        kind: "occurrence",
        startedAt: "2026-11-13T09:00:00.000Z",
        description: "Sem permissão",
      }),
    ).rejects.toMatchObject(problem("access.forbidden"));
  });

  it("onde o lote fica: marcado, pelo recebimento, e recusas de equipamento inativo ou lote sem saldo", async () => {
    const api = createStockMock(admin());
    const cold = createColdChainMock(admin());
    const [camara1, camara2] = (await cold.equipments({ unitId })).items;
    const demo1 = lot("DEMO-1");
    const set = await api.setLotLocation({ unitId, lotId: demo1.id, equipmentId: camara1!.id });
    expect(set).toMatchObject({ lotId: demo1.id, equipmentName: camara1!.name });
    suppliesMockControls.now = "2026-11-13T16:00:00Z";
    expect((await api.setLotLocation({ unitId, lotId: demo1.id, equipmentId: camara1!.id })).updated).toEqual(
      set.updated,
    );
    const lots = await cold.equipmentLots(camara1!.id);
    expect(lots.items).toEqual([
      expect.objectContaining({ lot: expect.objectContaining({ id: demo1.id }), onHand: 100, source: "set" }),
    ]);
    expect((await cold.equipments({ unitId })).items[0]!.lotsStored).toBe(1);
    expect((await api.lotTrace(demo1.id)).units[0]!.equipmentName).toBe(camara1!.name);

    // Sem marcação, vale o equipamento do recebimento.
    const r = await api.createReceipt({ ...receipt(), storageEquipmentId: camara2!.id });
    const received = r.items[0]!.lots.map((v) => v.lot.lotNumber);
    const stored = (await cold.equipmentLots(camara2!.id)).items;
    expect(stored.map((v) => [v.lot.lotNumber, v.source])).toEqual(received.map((n) => [n, "receipt"]));

    await cold.deactivateEquipment(camara2!.id, { version: camara2!.version });
    await expect(api.setLotLocation({ unitId, lotId: demo1.id, equipmentId: camara2!.id })).rejects.toMatchObject(
      problem("validation_failed", "equipmentId"),
    );
    const other = admin().units.find((u) => u.id !== unitId)!;
    await expect(
      api.setLotLocation({ unitId: other.id, lotId: demo1.id, equipmentId: camara1!.id }),
    ).rejects.toMatchObject(problem("validation_failed", "equipmentId"));
    await expect(
      api.setLotLocation({ unitId, lotId: crypto.randomUUID(), equipmentId: camara1!.id }),
    ).rejects.toMatchObject(problem("validation_failed", "lotId"));
  });
});

describe("central de perdas, rastreabilidade e recolhimento", () => {
  it("central de perdas: por motivo, vacina e mês, taxa de perda, custo só com stock.costs.read", async () => {
    const api = createStockMock(admin());
    await api.recordLoss({ unitId, lotId: lot("NF-DEMO-1").id, doses: 1, reason: "expired" });
    const s = await api.lossSummary({ unitId, from: "2026-11-01", to: "2026-11-30" });
    expect(s.totals).toMatchObject({ doses: 3, awaitingDisposal: 3, noCostDoses: 2 });
    expect(s.financial).toBe(true);
    expect(s.byReason.map((r) => [r.key, r.label, r.doses, r.share])).toEqual([
      ["broken", "Quebra", 2, 66.7],
      ["expired", "Vencimento", 1, 33.3],
    ]);
    expect(s.byMonth).toEqual([expect.objectContaining({ key: "2026-11", label: "11/2026", doses: 3 })]);
    expect(s.byReason[1]!.cost).not.toBeNull();
    expect(s.byUnit).toHaveLength(1);
    const outside = await api.lossSummary({ unitId, from: "2026-10-01", to: "2026-10-31" });
    expect(outside.totals).toMatchObject({ doses: 0, lossRate: null, cost: expect.anything() });
    const nurse = await createStockMock(aplicador()).lossSummary({ unitId, from: "2026-11-01", to: "2026-11-30" });
    expect(nurse.financial).toBe(false);
    expect(nurse.totals.cost).toBeNull();
    expect(nurse.byReason.every((r) => r.cost === null)).toBe(true);
    await expect(api.lossSummary({ unitId, from: "2026-11-30", to: "2026-11-01" })).rejects.toMatchObject(
      problem("validation_failed", "to"),
    );
  });

  it("rastreabilidade do lote e relatório do recolhimento", async () => {
    const api = createStockMock(admin());
    const t = await api.lotTrace(lot("DEMO-6").id);
    expect(t.units).toEqual([
      expect.objectContaining({
        unitId,
        onHand: 98,
        blocked: 30,
        received: 100,
        lost: 2,
        lostByReason: [{ reason: "broken", doses: 2 }],
        disposed: 0,
      }),
    ]);
    expect(t.blocks.map((b) => b.origin)).toEqual(["temperature_excursion", "quarantine"]);
    expect(t).toMatchObject({ people: [], peopleRestricted: false, transfers: [] });
    await expect(api.lotTrace(crypto.randomUUID())).rejects.toMatchObject(problem("resource.not_found"));

    const recall = getStockState(admin()).recalls[0]!;
    const report = await api.recallReport(recall.id);
    expect(report.recall).toMatchObject({ id: recall.id, lotNumber: "DEMO-5", active: true });
    expect(report.units).toEqual([
      expect.objectContaining({ unitId, onHand: 100, blocked: 100, appliedBefore: 0, appointmentsAffected: 0 }),
    ]);
    await expect(api.recallReport(crypto.randomUUID())).rejects.toMatchObject(problem("resource.not_found"));
  });
});
