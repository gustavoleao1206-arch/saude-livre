"use client";
import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { toast } from "sonner";
import type * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import { problemMessage } from "@/lib/api/problem";
import { useSession } from "@/lib/session/session-provider";
import type { OfficialRecordsData } from "./data";
import { rememberSends } from "./return";
import { ACTION_LABELS, fixHref, fixLabel, SETTINGS_PATH } from "./view";

type Item = C.OfficialRecordApplicationItem;
const DIRECT = { retry: "A dose voltou para a fila.", check: "Consulta à RNDS pedida." } as const;
const isDirect = (action: C.OfficialRecordAction): action is keyof typeof DIRECT => Object.hasOwn(DIRECT, action);

/** As ações da lista e do painel: as simples vão direto, uma vez só; as que pedem motivo abrem no painel. */
export function useAct({
  data,
  onChange,
  onOpen,
}: {
  data: OfficialRecordsData;
  onChange: () => void;
  onOpen: (applicationId: string) => void;
}) {
  /** As doses com um pedido em andamento: cada uma tem a própria trava, e a espera de uma não segura as outras. */
  const latch = useRef(new Set<string>());
  const [running, setRunning] = useState<readonly string[]>([]);
  /** As linhas como estavam quando a ação deu certo: o botão só volta com a leitura nova, e o segundo clique não repete. */
  const [settled, setSettled] = useState<readonly Item[]>([]);
  const [wanted, setWanted] = useState<{ id: string; action: C.OfficialRecordAction } | null>(null);
  return {
    busy: (item: Item) => running.includes(item.applicationId) || settled.includes(item),
    /** O que a lista pediu para o painel abrir. */
    wanted,
    reset: useCallback(() => setWanted(null), []),
    start: async (item: Item, action: C.OfficialRecordAction): Promise<boolean> => {
      const id = item.applicationId;
      if (!isDirect(action)) {
        setWanted({ id, action });
        onOpen(id);
        return false;
      }
      if (latch.current.has(id)) return false;
      latch.current.add(id);
      setRunning((all) => [...all, id]);
      try {
        await data.resume(id, action);
        setSettled((all) => [...all, item]);
        toast.success(DIRECT[action]);
        return true;
      } catch (error) {
        toast.error(problemMessage(error));
        return false;
      } finally {
        latch.current.delete(id);
        setRunning((all) => all.filter((other) => other !== id));
        onChange();
      }
    },
  };
}
export type Act = ReturnType<typeof useAct>;

/** A única ação da linha. Quando quem resolve é outra pessoa, a linha não promete um botão. */
export function ItemAction({ item, act }: { item: Item; act: Act }) {
  const session = useSession();
  const { action } = item;
  if (!action) return null;
  const who = `: ${item.patient.name}, ${item.vaccine.name}`;
  if (action === "fix" || action === "open_settings") {
    const href = action === "fix" ? fixHref(session, item, item.issue) : SETTINGS_PATH;
    const label = action === "fix" ? fixLabel(item.issue?.target) : ACTION_LABELS.open_settings;
    if (!href) return null;
    return (
      <Button size="sm" variant="outline" asChild>
        <Link href={href} onClick={rememberSends} aria-label={`${label}${who}`}>
          {label}
        </Link>
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      loading={act.busy(item)}
      aria-label={`${ACTION_LABELS[action]}${who}`}
      onClick={() => void act.start(item, action)}
    >
      {ACTION_LABELS[action]}
    </Button>
  );
}
