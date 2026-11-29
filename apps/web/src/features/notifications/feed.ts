"use client";
import { useEffect, useMemo, useState } from "react";
import type { NotificationList, SessionContext } from "@sl/contracts";
import { useSession } from "@/lib/session/session-provider";
import { createNotificationsData } from "./data";

// Remonta os consumidores quando a unidade, a pessoa ou suas permissões mudam.
export const notificationScope = (session: SessionContext) => JSON.stringify(session);
export function useNotificationsApi() {
  const session = useSession();
  return useMemo(() => createNotificationsData(session), [session]);
}

export function useNotificationFeed(panelOpen = false) {
  const api = useNotificationsApi();
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{
    data: NotificationList | null;
    loading: boolean;
    error: string | null;
    seenError: string | null;
  }>({ data: null, loading: true, error: null, seenError: null });

  useEffect(() => {
    let disposed = false;
    let running = false;
    async function read() {
      if (document.visibilityState !== "visible" || running) return;
      running = true;
      try {
        const data = await api.list();
        if (disposed) return;
        setState({ data, loading: false, error: null, seenError: null });
        const keys = panelOpen
          ? data.items
              .slice(0, 8)
              .filter((item) => !item.seen)
              .map((item) => item.key)
          : [];
        if (keys.length && document.visibilityState === "visible") {
          try {
            await api.markSeen(keys);
            if (disposed) return;
            setState({
              data: {
                items: data.items.map((item) => (keys.includes(item.key) ? { ...item, seen: true } : item)),
                unseen: Math.max(0, data.unseen - keys.length),
              },
              loading: false,
              error: null,
              seenError: null,
            });
          } catch {
            if (!disposed)
              setState({
                data,
                loading: false,
                error: null,
                seenError: "Não foi possível marcar os avisos como vistos.",
              });
          }
        }
      } catch {
        if (!disposed)
          setState({ data: null, loading: false, error: "Não foi possível carregar os avisos.", seenError: null });
      } finally {
        running = false;
      }
    }
    void read();
    const interval = window.setInterval(() => void read(), 5 * 60 * 1000);
    const onVisible = () => void read();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [api, revision, panelOpen]);

  return { ...state, retry: () => setRevision((value) => value + 1) };
}
