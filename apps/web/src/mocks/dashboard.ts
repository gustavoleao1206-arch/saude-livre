import { z } from "zod";
export const AppointmentSchema = z.object({
  id: z.uuid(),
  patient: z.string(),
  cpfMasked: z.string().regex(/^\*{3}\.\d{3}\.\d{3}-\*{2}$/),
  time: z.string(),
  vaccine: z.string(),
  status: z.enum(["Agendado", "Pendente", "Aplicado", "Cancelado"]),
});
export type Appointment = z.infer<typeof AppointmentSchema>;
const names = [
  "Ana Aurora (demo)",
  "Bruno Horizonte (demo)",
  "Clara Jardim (demo)",
  "Davi Solar (demo)",
  "Elisa Brisa (demo)",
  "Felipe Lago (demo)",
  "Gabriela Serra (demo)",
  "Hugo Vale (demo)",
  "Íris Flor (demo)",
  "João Mar (demo)",
  "Lia Campo (demo)",
  "Miguel Céu (demo)",
];
export const vaccines = [
  "Influenza",
  "HPV 9",
  "Pneumo 20",
  "Meningo ACWY",
  "Herpes-zóster",
  "Hepatite B",
  "Hexavalente",
  "Tríplice viral",
];
export const appointments: Appointment[] = names.map((patient, index) => ({
  id: `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  patient,
  cpfMasked: `***.${String(456 + index)}.789-**`,
  time: `${String(9 + Math.floor(index / 2)).padStart(2, "0")}:${index % 2 ? "30" : "00"}`,
  vaccine: vaccines[index % vaccines.length]!,
  status: index % 4 === 3 ? "Pendente" : "Agendado",
}));
export const StockAlertSchema = z.object({
  vaccine: z.string(),
  lot: z.string(),
  expires: z.iso.date(),
  available: z.number().int().nonnegative(),
  status: z.enum(["Disponível", "Reservado", "Bloqueado", "Vencido"]),
});
export type StockAlert = z.infer<typeof StockAlertSchema>;
export const stockAlerts: StockAlert[] = [
  { vaccine: "Influenza quadrivalente", lot: "DEMO-026A", expires: "2026-11-18", available: 12, status: "Disponível" },
  { vaccine: "Meningocócica ACWY", lot: "DEMO-026B", expires: "2026-11-25", available: 8, status: "Reservado" },
  { vaccine: "Hepatite B", lot: "DEMO-026C", expires: "2026-12-04", available: 5, status: "Bloqueado" },
];
export const SalesPointSchema = z.object({ date: z.iso.date(), value: z.number().nonnegative() });
export const sales: z.infer<typeof SalesPointSchema>[] = Array.from({ length: 30 }, (_, index) => ({
  date: new Date(Date.UTC(2026, 9, 8 + index)).toISOString().slice(0, 10),
  value: 2400 + ((index * 673) % 2600) + index * 75,
}));
export const applicationsByVaccine: { vaccine: string; count: number }[] = vaccines.map((vaccine, index) => ({
  vaccine,
  count: [128, 96, 84, 72, 61, 48, 36, 24][index]!,
}));

export const dashboardSummary: {
  date: string;
  sales: number;
  applications: number;
  appointments: number;
  expiringLots: number;
  changes: Record<"sales" | "applications" | "appointments" | "expiringLots", number>;
} = {
  date: "2026-11-06",
  sales: 8420,
  applications: 38,
  appointments: 24,
  expiringLots: 3,
  changes: { sales: 12.8, applications: 8.6, appointments: 4.3, expiringLots: -25 },
};
