import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PatientForm } from "./patient-form";
import { ageAt, isValidCPF, patientSchema } from "./patient-schema";
describe("Formulário demonstrativo", () => {
  it("exibe erro pelo FormField e associa a mensagem ao campo", async () => {
    const user = userEvent.setup();
    render(<PatientForm />);
    await user.click(screen.getByRole("button", { name: "Validar cadastro demo" }));
    const field = screen.getByLabelText("Nome completo");
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveAccessibleDescription("Informe o nome completo.");
  });
  it("exibe responsável para menor e CPF como texto com máscara durante a digitação", async () => {
    const user = userEvent.setup();
    render(<PatientForm />);
    await user.type(screen.getByLabelText("Data de nascimento"), "2015-03-12");
    expect(await screen.findByLabelText("Responsável legal")).toBeVisible();
    const cpf = screen.getByLabelText("CPF");
    await user.type(cpf, "12345678909");
    expect(cpf).toHaveAttribute("type", "text");
    expect(cpf).toHaveAttribute("inputmode", "numeric");
    expect(cpf).toHaveAttribute("autocomplete", "off");
    expect(cpf).toHaveAttribute("spellcheck", "false");
    expect(cpf).toHaveValue("123.456.789-09");
  });
  it("formata CPF colado e permite corrigir dígitos inválidos", async () => {
    const user = userEvent.setup();
    render(<PatientForm />);
    const cpf = screen.getByRole("textbox", { name: "CPF" });
    await user.click(cpf);
    await user.paste("12345678900");
    expect(cpf).toHaveValue("123.456.789-00");
    await user.tab();
    expect(await screen.findByText("CPF inválido. Confira os dígitos verificadores.")).toBeVisible();
    await user.click(cpf);
    await user.keyboard("{End}{Backspace}9");
    expect(cpf).toHaveValue("123.456.789-09");
    await user.tab();
    expect(cpf).toHaveAttribute("aria-invalid", "false");
    await user.click(screen.getByRole("button", { name: "Limpar formulário" }));
    expect(cpf).toHaveValue("");
  });
  it("valida dígitos, datas impossíveis e limite de 18 anos", () => {
    expect(isValidCPF("12345678909")).toBe(true);
    expect(isValidCPF("12345678900")).toBe(false);
    expect(isValidCPF("11111111111")).toBe(false);
    expect(ageAt("2008-11-06", new Date(2026, 10, 6))).toBe(18);
    expect(ageAt("2008-11-07", new Date(2026, 10, 6))).toBe(17);
    expect(ageAt("2025-02-30")).toBeNaN();
  });
  it("exige responsável legal no esquema, mesmo fora da UI", () => {
    const result = patientSchema.safeParse({
      name: "Nome Demo",
      birthDate: "2015-03-12",
      cpf: "12345678909",
      phone: "(82) 91234-5678",
      email: "demo@example.test",
      guardian: "",
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some((issue) => issue.path.includes("guardian"))).toBe(true);
  });
});
