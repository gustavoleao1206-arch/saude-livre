import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrandLogo } from "./brand-logo";

it("mostra a marca provisória em texto e mantém o destino e o nome acessível", async () => {
  const user = userEvent.setup();
  render(<BrandLogo />);
  const link = screen.getByRole("link", { name: "Saúde Livre CRM — início" });
  expect(link).toHaveAttribute("href", "/dashboard");
  expect(within(link).getByText("Saúde Livre")).toBeVisible();
  expect(within(link).getByText("CRM · Gestão integrada")).toBeVisible();
  expect(within(link).queryByText("SL")).not.toBeInTheDocument();
  expect(link.querySelector("img, svg")).toBeNull();
  await user.tab();
  expect(link).toHaveFocus();
});

it("mostra só as iniciais no modo compacto e restaura o nome ao expandir", () => {
  const { rerender } = render(<BrandLogo compact />);
  const link = screen.getByRole("link", { name: "Saúde Livre CRM — início" });
  expect(link).toHaveAttribute("href", "/dashboard");
  expect(link).toHaveTextContent(/^SL$/);
  expect(within(link).queryByText("Saúde Livre")).not.toBeInTheDocument();
  expect(within(link).queryByText("CRM · Gestão integrada")).not.toBeInTheDocument();
  expect(link.querySelector("img, svg")).toBeNull();
  rerender(<BrandLogo />);
  expect(within(link).getByText("Saúde Livre")).toBeVisible();
});
