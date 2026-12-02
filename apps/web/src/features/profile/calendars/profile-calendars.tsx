"use client";
import { useSession } from "@/lib/session/session-provider";
import { calendarUnits, FeedManager } from "./feed-manager";

export function ProfileCalendars() {
  const session = useSession();
  if (!calendarUnits(session).length) return null;
  return (
    <FeedManager
      key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
    />
  );
}
