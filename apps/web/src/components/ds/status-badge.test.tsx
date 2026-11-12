import { it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusBadge, type DomainStatus } from "./status-badge";
it.each<[DomainStatus, string]>([
  ["Disponível", "success"],
  ["Reservado", "warning"],
  ["Bloqueado", "danger"],
  ["Vencido", "danger"],
  ["Agendado", "info"],
  ["Aplicado", "success"],
  ["Cancelado", "neutral"],
  ["Pendente", "warning"],
  ["Ativo", "success"],
  ["Desativado", "neutral"],
  ["Sistema", "neutral"],
  ["Troca de senha pendente", "warning"],
  ["MFA ativo", "success"],
  ["MFA pendente", "warning"],
  ["MFA opcional", "neutral"],
  ["MFA obrigatório", "info"],
])("mapeia %s para %s com rótulo além da cor", (status, tone) => {
  render(<StatusBadge status={status} />);
  expect(screen.getByText(status)).toHaveAttribute("data-tone", tone);
});

it("permite sobrescrever o tom sem perder o rótulo", () => {
  render(<StatusBadge status="MFA obrigatório" tone="warning" />);
  expect(screen.getByText("MFA obrigatório")).toHaveAttribute("data-tone", "warning");
});
