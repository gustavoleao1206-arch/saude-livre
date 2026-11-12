"use client";
// Colunas da tabela de agendamentos FICTÍCIOS da vitrine (/dev/design-system). A área logada não
// usa mocks: o painel real ganha a tabela quando o módulo de Agendamentos (M07) for implantado.
import type { ColumnDef } from "@tanstack/react-table";
import type { Appointment } from "@/mocks/dashboard";
import { StatusBadge } from "@/components/ds/status-badge";
export const appointmentColumns: ColumnDef<Appointment>[] = [
  {
    accessorKey: "time",
    header: "Horário",
    cell: ({ row }) => <span className="font-medium tabular-nums">{row.original.time}</span>,
  },
  {
    accessorKey: "patient",
    header: "Paciente",
    cell: ({ row }) => (
      <div>
        <span className="font-medium">{row.original.patient}</span>
        <span className="mt-1 block text-xs text-muted-foreground">{row.original.cpfMasked}</span>
      </div>
    ),
  },
  { accessorKey: "vaccine", header: "Vacina" },
  {
    accessorKey: "status",
    header: "Situação",
    filterFn: "equalsString",
    cell: ({ row }) => <StatusBadge status={row.original.status} />,
  },
];
