"use client";
import { useEffect } from "react";
import { useSession } from "@/lib/session/session-provider";
import { ApplicationsPage } from "../queue";
import { CardView } from "./card-view";
import { allowedViews } from "./areas";
import { CenterGate } from "./frame";
import { HistoryView } from "./history-view";
import { OverviewView } from "./overview-view";
import { ReactionsView } from "./reactions-view";
import { ReturnsView } from "./returns-view";
import { useCenterView } from "./rollout";
import { RoomView } from "./room";
import { useRoomView } from "../room/rollout";
import { ManagementView } from "../room/overview-view";
import { PendingView } from "../room/pending-view";
import { AttendanceRoom } from "../room/room-view";
import { CENTER_VIEWS, type CenterView, oneOf, useCenterUrl, validId } from "./url";

/**
 * O endereço `/aplicacoes`: a Central nas unidades ligadas e a tela anterior nas outras, com os mesmos dados, permissões e
 * atalhos (`?entitlementId=`).
 */
export function VaccinationCenterEntry({ entitlementId }: { entitlementId?: string }) {
  const center = useCenterView();
  const { params } = useCenterUrl();
  // Quem volta da Central à tela anterior abre a dose que está no endereço agora, e não a do carregamento da página.
  const linked = center.available ? (validId(params.get("entitlementId")) ?? undefined) : entitlementId;
  if (!center.enabled)
    return (
      <>
        <ApplicationsPage entitlementId={linked} />
        {center.available && (
          <p className="mt-6 text-xs text-muted-foreground">
            <button type="button" onClick={center.toggle} className="min-h-6 underline underline-offset-2">
              Usar a Central de Vacinação
            </button>
          </p>
        )}
      </>
    );
  return (
    <CenterGate>
      <Views />
    </CenterGate>
  );
}
const PREVIOUS: Record<CenterView, () => React.JSX.Element> = {
  visao: OverviewView,
  sala: () => <RoomView key="sala" />,
  pendentes: () => <RoomView key="pendentes" pending />,
  retornos: ReturnsView,
  carteira: CardView,
  reacoes: ReactionsView,
  historico: HistoryView,
};
/** (ADR-0074) A sala por atendimento, a Visão geral da gestão e as Doses pendentes; as outras áreas são as mesmas, na moldura nova. */
const NEW: Record<CenterView, () => React.JSX.Element> = {
  ...PREVIOUS,
  visao: ManagementView,
  sala: () => <AttendanceRoom key="sala" />,
  pendentes: PendingView,
};
function Views() {
  const room = useRoomView();
  const s = useSession();
  const { params, update } = useCenterUrl();
  const allowed = allowedViews(s.permissions).map((v) => v.id);
  const asked = oneOf(CENTER_VIEWS, params.get("aba"));
  // Quem aplica e quem vende abrem na sala; quem só acompanha, na visão geral. Um atalho de dose abre sempre na sala.
  const home: CenterView =
    s.permissions.includes("applications.write") ||
    s.permissions.includes("sales.read") ||
    !!validId(params.get("entitlementId"))
      ? "sala"
      : "visao";
  const view = asked && allowed.includes(asked) ? asked : home;
  // A aba pedida não é deste papel: o endereço acompanha a que abriu.
  const denied = !!asked && asked !== view;
  useEffect(() => {
    if (denied) update({ aba: view });
  }, [denied, update, view]);
  const View = (room.enabled ? NEW : PREVIOUS)[view];
  return <View key={`${view}:${room.enabled}`} />;
}
