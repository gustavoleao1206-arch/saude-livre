import { beforeAll, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installBrowserMocks } from "../../../tests/browser-mocks";
import { RecordActions } from "./record-actions";
beforeAll(installBrowserMocks);
it("mantém os controles externos sem ancestral aria-hidden quando o menu está aberto", async () => {
  const user = userEvent.setup();
  render(
    <div className="group/sidebar-wrapper">
      <nav aria-label="Navegação principal">
        <a href="/financeiro/transferencias">Transferências</a>
        <button type="button">Recolher barra lateral</button>
      </nav>
      <RecordActions label="Registro exemplo" items={[{ key: "edit", label: "Alterar", onSelect: vi.fn() }]} />
    </div>,
  );
  await user.click(screen.getByRole("button", { name: "Ações: Registro exemplo" }));
  const menu = screen.getByRole("menu");
  expect(menu).toBeVisible();
  const externalControls = Array.from(
    document.querySelectorAll('a[href], button, input, select, textarea, [tabindex], [contenteditable="true"]'),
  ).filter((element) => !menu.contains(element));
  expect(externalControls.length).toBeGreaterThanOrEqual(3);
  for (const control of externalControls) expect(control.closest('[aria-hidden="true"]')).toBeNull();
});
it("abre com Enter, navega com setas, fecha com Esc e devolve o foco", async () => {
  const user = userEvent.setup(),
    select = vi.fn();
  render(
    <RecordActions
      label="Registro exemplo"
      items={[
        { key: "edit", label: "Alterar", onSelect: select },
        { key: "delete", label: "Excluir", onSelect: select },
      ]}
    />,
  );
  const trigger = screen.getByRole("button", { name: "Ações: Registro exemplo" });
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByRole("menuitem", { name: "Alterar" })).toHaveFocus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "Excluir" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(trigger).toHaveFocus());
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  await user.keyboard("{ArrowDown}{Enter}");
  await waitFor(() => expect(select).toHaveBeenCalledOnce());
  expect(trigger).toHaveFocus();
});
it.each(["list", "detail"] as const)("mostra motivo associado e impede seleção na variante %s", async (variant) => {
  const user = userEvent.setup(),
    select = vi.fn();
  render(
    <RecordActions
      label="Preço"
      variant={variant}
      items={[{ key: "delete", label: "Excluir", disabledReason: "Preço em vigor: cadastre outro.", onSelect: select }]}
    />,
  );
  if (variant === "list") await user.click(screen.getByRole("button", { name: "Ações: Preço" }));
  const action = screen.getByRole(variant === "list" ? "menuitem" : "button", { name: "Excluir" });
  expect(action).toHaveAttribute("aria-disabled", "true");
  expect(action).toHaveAccessibleDescription("Preço em vigor: cadastre outro.");
  expect(screen.getByText("Preço em vigor: cadastre outro.")).toBeVisible();
  await user.click(action);
  await user.keyboard("{Enter}");
  expect(select).not.toHaveBeenCalled();
});
