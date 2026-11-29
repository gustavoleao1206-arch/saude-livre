import { beforeAll, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RecordControls, DeferredRecordControls } from "@/components/ds/record-controls";
import { installBrowserMocks } from "../browser-mocks";
import { selectRecordAction } from "./record-action-test-utils";
beforeAll(installBrowserMocks);
it("somente Excluir, efeito de cancelamento e erro sem fechar", async () => {
  const onConfirm = vi.fn().mockRejectedValue(new Error("Falha sintética"));
  render(
    <RecordControls label="Registro sintético" remove={{ effect: "cancel", recordName: "este registro", onConfirm }} />,
  );
  await selectRecordAction("Excluir");
  expect(screen.getByRole("dialog")).toHaveTextContent("continua no histórico");
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(onConfirm).toHaveBeenCalledExactlyOnceWith("");
  expect(screen.getByRole("dialog")).toBeVisible();
});
it("carrega sob demanda, explica erro e permite reabrir", async () => {
  const load = vi
    .fn<() => Promise<{ id: string }>>()
    .mockRejectedValueOnce(new Error("Falha sintética"))
    .mockResolvedValue({ id: "sintético" });
  const selected = vi.fn();
  render(
    <DeferredRecordControls label="Registro" load={load} actions={["edit"]}>
      {(r) => ({ edit: { onSelect: () => selected(r.id) } })}
    </DeferredRecordControls>,
  );
  expect(load).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: "Ações: Registro" }));
  await waitFor(() =>
    expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveAccessibleDescription(/Feche e abra o menu/),
  );
  expect(screen.queryByRole("menuitem", { name: "Excluir" })).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await selectRecordAction("Alterar");
  expect(load).toHaveBeenCalledTimes(2);
  expect(selected).toHaveBeenCalledWith("sintético");
});
