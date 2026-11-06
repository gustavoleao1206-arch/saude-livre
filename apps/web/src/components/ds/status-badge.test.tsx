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
])("mapeia %s para %s com rótulo além da cor", (status, tone) => {
  render(<StatusBadge status={status} />);
  expect(screen.getByText(status)).toHaveAttribute("data-tone", tone);
});
