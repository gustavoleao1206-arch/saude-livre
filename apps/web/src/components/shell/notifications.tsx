"use client";
import { useState } from "react";
import Link from "next/link";
import { Bell, CheckCheck } from "lucide-react";
import { mockNotifications } from "@/mocks/session";
import { formatDate } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Popover, PopoverTrigger, PopoverContent } from "@/components/ui/popover";
import { EmptyState } from "@/components/ds/empty-state";
export function Notifications() {
  const [items, setItems] = useState(mockNotifications);
  const unread = items.filter((item) => !item.readAt);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={`Notificações: ${unread.length} não lidas`}
        >
          <Bell />
          {unread.length > 0 && (
            <span
              aria-hidden="true"
              className="absolute right-0 top-0 flex size-4 items-center justify-center rounded-full bg-primary text-[10px] text-white"
            >
              {unread.length}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(380px,calc(100vw-24px))] p-4">
        <h2 className="font-semibold">Notificações</h2>
        {unread.length ? (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() =>
                setItems((current) => current.map((item) => ({ ...item, readAt: new Date().toISOString() })))
              }
            >
              <CheckCheck />
              Marcar todas como lidas
            </Button>
            <ul className="divide-y">
              {unread.map((item) => (
                <li key={item.id} className="py-3">
                  <p className="font-medium">
                    {item.href ? (
                      <Link className="underline-offset-4 hover:underline" href={item.href}>
                        {item.title}
                      </Link>
                    ) : (
                      item.title
                    )}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">{item.description}</p>
                  <time className="text-xs text-muted-foreground" dateTime={item.createdAt}>
                    {formatDate(item.createdAt)}
                  </time>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <EmptyState title="Tudo em dia" description="Você não tem notificações não lidas." />
        )}
      </PopoverContent>
    </Popover>
  );
}
