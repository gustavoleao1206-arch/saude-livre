import { z } from "zod";
export function isValidCPF(value: string) {
  const digits = value.replace(/\D/g, "");
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;
  return [9, 10].every((length) => {
    const sum = digits
      .slice(0, length)
      .split("")
      .reduce((total, digit, index) => total + Number(digit) * (length + 1 - index), 0);
    const remainder = (sum * 10) % 11;
    return (remainder === 10 ? 0 : remainder) === Number(digits[length]);
  });
}
export function ageAt(birthDate: string, today = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return NaN;
  const [year, month, day] = birthDate.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.toISOString().slice(0, 10) !== birthDate) return NaN;
  return (
    today.getFullYear() -
    year -
    (today.getMonth() + 1 < month || (today.getMonth() + 1 === month && today.getDate() < day) ? 1 : 0)
  );
}
export const patientSchema = z
  .object({
    name: z.string().trim().min(3, "Informe o nome completo."),
    birthDate: z.string().refine((date) => {
      const age = ageAt(date);
      return Number.isFinite(age) && age >= 0 && age <= 120 && date <= new Date().toLocaleDateString("sv-SE");
    }, "Informe uma data de nascimento válida."),
    cpf: z.string().refine(isValidCPF, "CPF inválido. Confira os dígitos verificadores."),
    phone: z.string().refine((value) => /^\d{10,11}$/.test(value.replace(/\D/g, "")), "Informe o telefone com DDD."),
    email: z.email("Informe um e-mail válido."),
    guardian: z.string().trim(),
  })
  .superRefine((value, context) => {
    if (ageAt(value.birthDate) < 18 && value.guardian.length < 3)
      context.addIssue({
        code: "custom",
        path: ["guardian"],
        message: "Informe o responsável legal para menores de 18 anos.",
      });
  });
export type PatientFormValues = z.infer<typeof patientSchema>;
