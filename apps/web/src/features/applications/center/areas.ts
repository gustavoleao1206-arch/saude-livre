import { AlarmClock, ClipboardList, HeartPulse, History, IdCard, LayoutDashboard, Syringe } from "lucide-react";
import type { PermissionCode } from "@sl/contracts";
import type { CenterView } from "./url";

export interface ViewInfo {
  id: CenterView;
  label: string;
  icon: typeof Syringe;
  /** Dados clínicos: quem só vende e agenda vê a fila e os retornos. */
  needs?: readonly PermissionCode[];
}
const CLINICAL = ["applications.read", "applications.write"] as const;
const VIEWS: readonly ViewInfo[] = [
  { id: "visao", label: "Visão geral", icon: LayoutDashboard },
  { id: "sala", label: "Sala de vacinação", icon: Syringe },
  { id: "retornos", label: "Aprazamentos", icon: AlarmClock },
  { id: "carteira", label: "Carteira digital", icon: IdCard, needs: ["applications.read"] },
  { id: "pendentes", label: "Doses pendentes", icon: ClipboardList },
  { id: "reacoes", label: "Reações e intercorrências", icon: HeartPulse, needs: ["applications.read"] },
  { id: "historico", label: "Histórico", icon: History, needs: ["applications.read"] },
];
const holds = (permissions: readonly PermissionCode[], codes: readonly PermissionCode[]) =>
  codes.some((c) => permissions.includes(c));
/** Quem aplica ou lê aplicações, e a recepção, que vende e agenda. A API confere de novo. */
export const seesCenter = (permissions: readonly PermissionCode[]) =>
  holds(permissions, CLINICAL) || (permissions.includes("sales.read") && permissions.includes("appointments.manage"));
export const allowedViews = (permissions: readonly PermissionCode[]) =>
  VIEWS.filter((v) => !v.needs || holds(permissions, v.needs));
