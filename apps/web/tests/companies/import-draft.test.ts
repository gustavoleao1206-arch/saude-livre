// ADR-0067 (T-0104): a fila de gravação da conferência. O que a pessoa digitou não se perde quando a rede cai, quando
// outra pessoa muda a mesma importação ou quando o servidor recusa um campo, e um pedido recusado não segura os outros.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as C from "@sl/contracts";
import { ImportDraft } from "@/features/companies/redesign/import-draft";
import { ProblemError, problemFromCode } from "@/lib/api/problem";

const id = "0190a000-0000-7000-8000-000000000001";
const importOf = (version: number, extra: Partial<C.ContractImport> = {}) =>
  ({ id, version, status: "review", fields: [], prices: [], ...extra }) as unknown as C.ContractImport;
const problem = (code: C.ProblemCode, extra = {}) => new ProblemError(problemFromCode(code, extra));

function setup(first = importOf(1)) {
  let version = first.version;
  const api = {
    contractImport: vi.fn(async () => importOf(version)),
    updateImport: vi.fn<(id: string, input: C.ContractImportUpdateRequest) => Promise<C.ContractImport>>(async () =>
      importOf(++version),
    ),
    rereadImport: vi.fn(async () => importOf(++version, { status: "reading" })),
    removeImportDocument: vi.fn(async () => importOf(++version)),
  };
  return { api, draft: new ImportDraft(api, first), bump: () => ++version };
}
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("gravação da conferência", () => {
  it("espera a pessoa parar de digitar e manda tudo de uma vez, com a versão certa", async () => {
    const { api, draft } = setup();
    draft.change("corporateName", "Empresa");
    draft.change("corporateName", "Empresa Exemplo");
    draft.change("city", "Maceió");
    expect(draft.dirty).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(api.updateImport).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(api.updateImport.mock.calls).toEqual([
      [id, { version: 1, fields: { corporateName: "Empresa Exemplo", city: "Maceió" } }],
    ]);
    expect(draft.snapshot()).toMatchObject({ state: "saved", fields: {}, data: { version: 2 } });
    expect(draft.dirty).toBe(false);
  });

  it("o que muda durante o envio vai no pedido seguinte, nunca em paralelo", async () => {
    const { api, draft } = setup();
    let release!: () => void;
    api.updateImport.mockImplementationOnce(async () => {
      await new Promise<void>((done) => (release = done));
      return importOf(2);
    });
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    draft.change("city", "Recife", true);
    draft.change("uf", "PE", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 2, fields: { city: "Recife", uf: "PE" } });
    expect(draft.snapshot()).toMatchObject({ state: "saved", fields: {} });
  });

  it("outra pessoa mudou no meio: relê, avisa e grava a correção sobre a versão nova", async () => {
    const { api, draft, bump } = setup();
    api.updateImport.mockImplementationOnce(async () => {
      bump();
      throw problem("resource.version_conflict");
    });
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 2, fields: { city: "Maceió" } });
    expect(draft.snapshot()).toMatchObject({ state: "saved", changedElsewhere: true });
    draft.acknowledge();
    expect(draft.snapshot().changedElsewhere).toBe(false);
  });

  it("a leitura que termina no meio também muda a versão, sem culpar outra pessoa", async () => {
    const { api, draft, bump } = setup(importOf(1, { status: "reading" }));
    api.updateImport.mockImplementationOnce(async () => {
      bump();
      throw problem("resource.version_conflict");
    });
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.snapshot()).toMatchObject({ state: "saved", changedElsewhere: false });
  });

  it("um campo recusado mostra o motivo e não segura os outros", async () => {
    const { api, draft } = setup();
    api.updateImport.mockRejectedValueOnce(
      problem("validation_failed", { errors: [{ path: "fields.installments", message: "De 1 a 12 parcelas" }] }),
    );
    draft.change("installments", "24");
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 1, fields: { city: "Maceió" } });
    expect(draft.snapshot()).toMatchObject({
      state: "failed",
      fields: { installments: "24" },
      refused: { installments: "De 1 a 12 parcelas" },
    });
    draft.change("installments", "12", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.snapshot()).toMatchObject({ state: "saved", fields: {}, refused: {} });
  });

  it("a rede caiu: nada se perde e “tentar de novo” envia o mesmo", async () => {
    const { api, draft } = setup();
    api.updateImport.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    draft.change("city", "Maceió");
    expect(await draft.flush()).toBe(false);
    expect(draft.snapshot()).toMatchObject({ state: "failed", fields: { city: "Maceió" } });
    expect(await draft.flush()).toBe(true);
    expect(api.updateImport.mock.calls[1]).toEqual(api.updateImport.mock.calls[0]);
  });

  it("uma escolha recusada sai da fila: a próxima mudança é gravada", async () => {
    const { api, draft } = setup();
    api.updateImport.mockRejectedValueOnce(problem("resource.not_found"));
    draft.apply({ contractId: "0190a000-0000-7000-8000-0000000000ff" });
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.snapshot().state).toBe("failed");
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 1, fields: { city: "Maceió" } });
    expect(draft.snapshot().state).toBe("saved");
  });

  it("já confirmada por outra pessoa: mostra o resultado em vez de tentar gravar para sempre", async () => {
    const { api, draft } = setup();
    api.updateImport.mockRejectedValueOnce(problem("contract_import.closed"));
    api.contractImport.mockResolvedValueOnce(importOf(5, { status: "confirmed" }));
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.snapshot()).toMatchObject({ state: "saved", data: { status: "confirmed" }, fields: {} });
    expect(draft.dirty).toBe(false);
  });

  it("voltar ao que foi lido desfaz também o que ainda não foi gravado", async () => {
    const { api, draft } = setup();
    draft.change("city", "Recife");
    draft.change("uf", "PE");
    draft.apply({ reset: ["city"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport.mock.calls).toEqual([[id, { version: 1, reset: ["city"], fields: { uf: "PE" } }]]);
  });

  it("ler de novo grava antes o que está digitado; fechar a tela também", async () => {
    const { api, draft } = setup();
    draft.change("city", "Maceió");
    await draft.run((a, now) => a.rereadImport(now.id, { version: now.version }));
    expect(api.updateImport).toHaveBeenCalledTimes(1);
    expect(api.rereadImport).toHaveBeenCalledWith(id, { version: 2 });
    draft.change("uf", "AL");
    void draft.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 3, fields: { uf: "AL" } });
  });

  it("uma linha de preço recusada mostra o motivo e não segura as outras", async () => {
    const { api, draft } = setup();
    const row = (key: string) => ({ id: key, price: "10.00" }) as unknown as C.ImportPriceRowInput;
    api.updateImport.mockRejectedValueOnce(
      problem("validation_failed", { errors: [{ path: "prices.1.unitId", message: "Selecione a unidade" }] }),
    );
    draft.changePrice(row("a"));
    draft.changePrice(row("b"), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport).toHaveBeenLastCalledWith(id, { version: 1, prices: [row("a")] });
    expect(draft.snapshot()).toMatchObject({
      state: "failed",
      prices: { b: row("b") },
      refusedPrices: { b: "Selecione a unidade" },
    });
    draft.changePrice(row("b"), true);
    await vi.advanceTimersByTimeAsync(0);
    expect(draft.snapshot()).toMatchObject({ state: "saved", prices: {}, refusedPrices: {} });
  });

  it("anexar segura a gravação até a versão nova chegar, sem culpar outra pessoa", async () => {
    const { api, draft, bump } = setup();
    let release!: () => void;
    const sent = draft.attach(async () => {
      await new Promise<void>((done) => (release = done));
      bump();
      return "ok";
    });
    await vi.advanceTimersByTimeAsync(0);
    draft.change("city", "Maceió", true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(api.updateImport).not.toHaveBeenCalled();
    release();
    expect(await sent).toBe("ok");
    await vi.advanceTimersByTimeAsync(0);
    expect(api.updateImport.mock.calls).toEqual([[id, { version: 2, fields: { city: "Maceió" } }]]);
    expect(draft.snapshot()).toMatchObject({ state: "saved", changedElsewhere: false });
  });

  it("o envio que falha solta a gravação; ao fechar sem rede, a tela sabe que não gravou", async () => {
    const { api, draft } = setup();
    await expect(draft.attach(() => Promise.reject(new TypeError("Failed to fetch")))).rejects.toThrow();
    draft.change("city", "Maceió");
    api.updateImport.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await draft.close()).toBe(false);
    expect(await draft.close()).toBe(true);
  });

  it("o andamento da leitura não atropela uma versão mais nova", async () => {
    const { api, draft } = setup(importOf(4));
    api.contractImport.mockResolvedValueOnce(importOf(3));
    await draft.refresh();
    expect(draft.snapshot().data.version).toBe(4);
  });
});
