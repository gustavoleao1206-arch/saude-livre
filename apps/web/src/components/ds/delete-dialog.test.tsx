import { useState } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserMocks } from "../../../tests/browser-mocks";
import { ProblemError, problemFromCode } from "@/lib/api/problem";
import { DeleteDialog } from "./delete-dialog";
import { RecordActions } from "./record-actions";
beforeAll(installBrowserMocks);
it.each([
  ["deactivate", "Você pode reativá-lo depois."],
  ["reverse", "outra pessoa precisa aprovar."],
  ["cancel", "O registro será cancelado"],
  ["delete", "Esta ação não pode ser desfeita."],
] as const)("explica o efeito %s", (effect, text) => {
  render(<DeleteDialog effect={effect} recordName="este registro" onConfirm={vi.fn()} onClose={vi.fn()} />);
  expect(screen.getByRole("dialog")).toHaveAccessibleName("Excluir este registro?");
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(expect.stringContaining(text));
});
it("valida motivo, conta caracteres e bloqueia submissões duplicadas", async () => {
  const user = userEvent.setup();
  let finish!: () => void;
  const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    ),
    close = vi.fn();
  render(
    <DeleteDialog
      effect="reverse"
      recordName="esta transferência"
      reason={{ kind: "text" }}
      onConfirm={save}
      onClose={close}
    />,
  );
  const field = screen.getByRole("textbox", { name: "Motivo" });
  const confirm = screen.getByRole("button", { name: "Confirmar exclusão" });
  expect(confirm).toBeDisabled();
  await user.type(field, "  ");
  expect(confirm).toBeDisabled();
  await user.clear(field);
  await user.type(field, "Erro de conta");
  expect(field).toHaveAccessibleDescription("13/300 caracteres. Mínimo de 3 caracteres.");
  expect(field).toHaveAttribute("maxLength", "300");
  await user.dblClick(confirm);
  fireEvent.submit(confirm.closest("form")!);
  expect(save).toHaveBeenCalledExactlyOnceWith("Erro de conta");
  expect(screen.getByRole("button", { name: "Excluindo…" })).toBeDisabled();
  await user.keyboard("{Escape}");
  expect(close).not.toHaveBeenCalled();
  await act(async () => finish());
  expect(close).toHaveBeenCalledOnce();
});
it("lista fechada exige opção e erro fica dentro do diálogo sem fechar", async () => {
  const save = vi.fn().mockRejectedValue(new ProblemError(problemFromCode("crm.void_not_allowed"))),
    close = vi.fn();
  render(
    <DeleteDialog
      effect="cancel"
      recordName="este contato"
      reason={{
        kind: "options",
        options: [
          { value: "wrong_person", label: "Pessoa errada" },
          { value: "duplicate", label: "Duplicado" },
        ],
      }}
      onConfirm={save}
      onClose={close}
    />,
  );
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  expect(screen.getByRole("radiogroup", { name: "Motivo da anulação" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Confirmar exclusão" })).toBeDisabled();
  await userEvent.click(screen.getByRole("radio", { name: "Duplicado" }));
  await userEvent.click(screen.getByRole("button", { name: "Confirmar exclusão" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByRole("dialog")).toContainElement(screen.getByRole("alert"));
  expect(save).toHaveBeenCalledExactlyOnceWith("duplicate");
  expect(close).not.toHaveBeenCalled();
});
it("prende o foco e o devolve ao botão de ações ao fechar", async () => {
  function Example() {
    const [open, setOpen] = useState(false);
    return (
      <>
        <RecordActions label="Rascunho" items={[{ key: "delete", label: "Excluir", onSelect: () => setOpen(true) }]} />
        {open && (
          <DeleteDialog effect="delete" recordName="este rascunho" onConfirm={vi.fn()} onClose={() => setOpen(false)} />
        )}
      </>
    );
  }
  const user = userEvent.setup();
  render(<Example />);
  const trigger = screen.getByRole("button", { name: "Ações: Rascunho" });
  trigger.focus();
  await user.keyboard("{Enter}{Enter}");
  const dialog = await screen.findByRole("dialog");
  await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
  for (let i = 0; i < 6; i++) {
    await user.tab();
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
  }
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
});
