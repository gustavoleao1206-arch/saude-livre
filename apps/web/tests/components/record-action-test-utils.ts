import { expect } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

/** Percorre o menu acessível, inclusive detalhes carregados ao abrir. */
export async function selectRecordAction(item: "Alterar" | "Excluir", target?: HTMLElement | string | RegExp) {
  const scope = target instanceof HTMLElement ? within(target) : screen;
  const triggers = await scope.findAllByRole("button", {
    name: typeof target === "string" || target instanceof RegExp ? target : /^Ações:/,
  });
  await userEvent.click(triggers[0]!);
  const action = await screen.findByRole("menuitem", { name: item });
  await waitFor(() => expect(action).toHaveAttribute("aria-disabled", "false"));
  await userEvent.click(action);
}
