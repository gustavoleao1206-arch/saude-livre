"use client";
import Link from "next/link";
import { useId, useState } from "react";
import { Bell, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSession } from "@/lib/session/session-provider";
import { notificationScope, useNotificationFeed } from "./feed";
import { NotificationError, NotificationItems } from "./items";

export function NotificationBell() {
  const session = useSession();
  return <BellContent key={notificationScope(session)} />;
}
function BellContent() {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const { data, loading, error, seenError, retry } = useNotificationFeed(open);
  const label = data ? `Avisos: ${data.unseen} ${data.unseen === 1 ? "não visto" : "não vistos"}` : "Avisos";
  return (
    <>
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {data ? label : ""}
      </span>
      <Popover modal open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="ghost" size="icon" className="relative" aria-label={label}>
            <Bell aria-hidden="true" />
            {!!data?.unseen && (
              <span
                aria-hidden="true"
                className="absolute right-0 top-0 min-w-4 rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground"
              >
                {data.unseen > 9 ? "9+" : data.unseen}
              </span>
            )}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          aria-labelledby={titleId}
          className="w-[min(420px,calc(100vw-24px))] max-h-[min(640px,calc(100dvh-112px))] overflow-y-auto p-4 motion-reduce:animate-none"
        >
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="font-semibold">
              Avisos
            </h2>
            <Button variant="ghost" size="icon" aria-label="Fechar avisos" onClick={() => setOpen(false)}>
              <X aria-hidden="true" />
            </Button>
          </div>
          {loading && <p role="status">Carregando avisos…</p>}
          {error && <NotificationError message={error} retry={retry} />}
          {seenError && <NotificationError message={seenError} retry={retry} />}
          {data && <NotificationItems items={data.items.slice(0, 8)} onNavigate={() => setOpen(false)} />}
          <Button asChild variant="outline">
            <Link href="/avisos" onClick={() => setOpen(false)}>
              Ver todos
            </Link>
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}
