import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useCursor } from "@/features/admin/components/shared";

type Page = { items: { id: string }[]; nextCursor: string | null };
function deferred() {
  let resolve!: (value: Page) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Page>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
it("aguarda o novo lote, usa cursores opacos e permite repetir uma consulta que falhou", async () => {
  const first = deferred();
  const second = deferred();
  const retry = deferred();
  const loader = vi
    .fn<(cursor?: string) => Promise<Page>>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(retry.promise);
  const { result } = renderHook(() => useCursor(loader));
  expect(result.current.loading).toBe(true);
  await act(async () => first.resolve({ items: [{ id: "a" }], nextCursor: "cursor-opaco" }));
  act(() => result.current.next());
  expect(result.current.loading).toBe(true);
  expect(loader).toHaveBeenLastCalledWith("cursor-opaco");
  act(() => {
    result.current.next();
    result.current.previous();
  });
  expect(loader).toHaveBeenCalledTimes(2);
  await act(async () => second.reject(new Error("Falha temporária")));
  expect(result.current.loading).toBe(false);
  expect(result.current.error).toEqual(new Error("Falha temporária"));
  act(() => result.current.refresh());
  expect(result.current.loading).toBe(true);
  expect(result.current.error).toBeUndefined();
  expect(loader).toHaveBeenLastCalledWith("cursor-opaco");
  await act(async () => retry.resolve({ items: [{ id: "b" }], nextCursor: null }));
  await waitFor(() => expect(result.current.data?.items).toEqual([{ id: "b" }]));
  expect(result.current.page).toBe(2);
  expect(result.current.hasPrevious).toBe(true);
});
