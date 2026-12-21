import { beforeEach, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type * as C from "@sl/contracts";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import type { StockData } from "@/features/stock/data";
import { useAutosave } from "@/features/stock/receiving/autosave";
import { blankReceipt, draftForm } from "@/features/stock/receiving/form";
import { NOTE_UNIT } from "../support/receipt-note";
import { unitId } from "./fixtures";

const problem = (code: C.ProblemCode) => new ProblemError(problemFromCode(code));
const form = (reason: string) => draftForm({ ...blankReceipt(unitId, NOTE_UNIT), withoutOrderReason: reason });
const draft = (id: string, version: number) =>
  ({ id, version, updated: { at: "2026-12-21T15:00:00Z", userId: id, name: "Pessoa" } }) as C.StockReceiptDraft;
const deferred = <T,>() => {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};
const id = "10000000-0000-4000-8000-000000000001";

function setup(options: { id?: string | null; update?: StockData["updateReceiptDraft"] } = {}) {
  const update = vi.fn<StockData["updateReceiptDraft"]>(
    options.update ?? (async (d, input) => draft(d, input.version + 1)),
  );
  const create = vi.fn(async () => draft(id, 1));
  const onCreated = vi.fn(),
    onLeave = vi.fn();
  const known = options.id === undefined ? id : options.id;
  const view = renderHook(
    ({ value }) =>
      useAutosave({
        stock: { updateReceiptDraft: update } as unknown as StockData,
        id: known,
        version: known ? 1 : null,
        initial: form(""),
        saved: true,
        form: value,
        pendingCount: 2,
        create,
        onCreated,
        onLeave,
      }),
    { initialProps: { value: form("") } },
  );
  return { ...view, update, create, onCreated, onLeave };
}
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
beforeEach(() => {
  vi.useFakeTimers();
  return () => vi.useRealTimers();
});

it("junta o que foi digitado em um envio só, e nota em branco não é guardada", async () => {
  const { rerender, update, result } = setup();
  expect(result.current.state.status).toBe("saved");
  rerender({ value: form("a") });
  await pass(300);
  rerender({ value: form("ab") });
  await pass(300);
  rerender({ value: form("abc") });
  await pass(800);
  expect(update).toHaveBeenCalledOnce();
  expect(update.mock.calls[0]).toEqual([id, { version: 1, form: form("abc"), pendingCount: 2 }]);
  expect(result.current.state).toEqual({ status: "saved", at: "2026-12-21T15:00:00Z" });
  const blank = setup({ id: null });
  await pass(5000);
  expect(blank.result.current.state.status).toBe("blank");
  expect(blank.create).not.toHaveBeenCalled();
});
it("um envio por vez: o que mudou no meio vai no seguinte, com a versão nova", async () => {
  const first = deferred<C.StockReceiptDraft>();
  let calls = 0;
  const { rerender, update, result } = setup({
    update: (d, input) => (calls++ ? Promise.resolve(draft(d, input.version + 1)) : first.promise),
  });
  rerender({ value: form("a") });
  await pass(800);
  rerender({ value: form("ab") });
  await pass(800);
  expect(update).toHaveBeenCalledOnce();
  expect(result.current.state.status).toBe("saving");
  first.resolve(draft(id, 2));
  await pass(0);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1]![1]).toMatchObject({ version: 2, form: { withoutOrderReason: "ab" } });
  expect(result.current.state.status).toBe("saved");
});
it("a primeira gravação cria a conferência uma vez e avisa a página", async () => {
  const { rerender, create, onCreated, update } = setup({ id: null });
  rerender({ value: form("a") });
  await pass(800);
  expect(create).toHaveBeenCalledOnce();
  expect(onCreated).toHaveBeenCalledOnce();
  rerender({ value: form("ab") });
  await pass(800);
  expect(create).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledOnce();
});
it.each([
  ["resource.version_conflict", "conflict"],
  ["resource.not_found", "gone"],
  ["stock.receipt_draft_exists", "taken"],
] as const)("%s para de guardar e não sobrescreve", async (code, status) => {
  const { rerender, update, result } = setup({ update: () => Promise.reject(problem(code)) });
  rerender({ value: form("a") });
  await pass(800);
  expect(result.current.state.status).toBe(status);
  rerender({ value: form("ab") });
  await pass(5000);
  expect(update).toHaveBeenCalledOnce();
});
it("sem conexão, guarda na tentativa seguinte", async () => {
  let offline = true;
  const { rerender, result } = setup({
    update: async (d, input) => {
      if (offline) throw new TypeError("Failed to fetch");
      return draft(d, input.version + 1);
    },
  });
  rerender({ value: form("a") });
  await pass(800);
  expect(result.current.state.status).toBe("error");
  offline = false;
  await act(() => result.current.save());
  expect(result.current.state.status).toBe("saved");
});
it("sair da tela envia o que faltava; sem mudança, não envia", async () => {
  const { rerender, unmount, update, onLeave } = setup();
  rerender({ value: form("a") });
  unmount();
  await pass(0);
  expect(update).toHaveBeenCalledOnce();
  expect(onLeave).toHaveBeenCalledOnce();
  const same = setup();
  same.unmount();
  await pass(0);
  expect(same.update).not.toHaveBeenCalled();
  expect(same.onLeave).not.toHaveBeenCalled();
});
it("trocar de unidade com algo que não foi guardado pergunta antes", async () => {
  const { rerender } = setup({ update: () => Promise.reject(new TypeError("Failed to fetch")) });
  const leave = () => window.dispatchEvent(new Event("unit-will-change", { cancelable: true }));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  expect(leave()).toBe(true);
  rerender({ value: form("a") });
  await pass(800);
  expect(leave()).toBe(false);
  confirm.mockReturnValue(true);
  expect(leave()).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(2);
});
it("confirmar espera o envio em andamento e, se a entrada falhar, volta a guardar", async () => {
  const first = deferred<C.StockReceiptDraft>();
  const { rerender, result, create, onCreated, update } = setup({ id: null });
  create.mockImplementationOnce(() => first.promise);
  rerender({ value: form("a") });
  await pass(800);
  let settled: string | null | undefined;
  act(() => void result.current.settle().then((v) => (settled = v)));
  rerender({ value: form("ab") });
  await pass(5000);
  expect(settled).toBeUndefined();
  first.resolve(draft(id, 1));
  await pass(0);
  // A página só troca de endereço quando a entrada falha: aqui ela ainda está sendo confirmada.
  expect(settled).toBe(id);
  expect(onCreated).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  act(() => result.current.resume());
  await pass(0);
  expect(onCreated).toHaveBeenCalledOnce();
  expect(update).toHaveBeenCalledOnce();
});
