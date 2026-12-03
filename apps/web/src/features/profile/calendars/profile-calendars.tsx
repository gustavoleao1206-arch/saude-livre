"use client";
import { useSession } from "@/lib/session/session-provider";
import { FeedManager } from "./feed-manager";

export function ProfileCalendars() {
  const session = useSession();
  if (!session.permissions.includes("appointments.read") && !session.networkPermissions.includes("appointments.read"))
    return null;
  return (
    <FeedManager
      key={`${session.tenant.id}:${session.user.id}:${session.activeUnitId}:${session.permissions.join()}:${session.networkPermissions.join()}`}
    />
  );
}
