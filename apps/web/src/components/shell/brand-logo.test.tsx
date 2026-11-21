import { expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrandLogo } from "./brand-logo";

it("mostra a marca oficial decorativa e mantém o destino, o nome acessível e o foco", async () => {
  const user = userEvent.setup();
  render(<BrandLogo />);
  const link = screen.getByRole("link", { name: "Saúde Livre CRM — início" });
  expect(link).toHaveAttribute("href", "/dashboard");
  const image = within(link).getByAltText("");
  expect(image).toBeVisible();
  expect(decodeURIComponent(image.getAttribute("src")!)).toContain("/brand/saude-livre-marca-branca.png");
  expect(image).toHaveAttribute("width", "1200");
  expect(image).toHaveAttribute("height", "441");
  expect(within(link).queryByRole("img")).not.toBeInTheDocument();
  await user.tab();
  expect(link).toHaveFocus();
});

it("mostra o símbolo decorativo no modo compacto e restaura a marca completa ao expandir", () => {
  const { rerender } = render(<BrandLogo compact />);
  const link = screen.getByRole("link", { name: "Saúde Livre CRM — início" });
  expect(link).toHaveAttribute("href", "/dashboard");
  const image = within(link).getByAltText("");
  expect(image).toBeVisible();
  expect(decodeURIComponent(image.getAttribute("src")!)).toContain("/brand/saude-livre-simbolo-branco.png");
  expect(image).toHaveAttribute("width", "512");
  expect(image).toHaveAttribute("height", "486");
  expect(within(link).queryByRole("img")).not.toBeInTheDocument();
  rerender(<BrandLogo />);
  expect(decodeURIComponent(within(link).getByAltText("").getAttribute("src")!)).toContain(
    "/brand/saude-livre-marca-branca.png",
  );
});
