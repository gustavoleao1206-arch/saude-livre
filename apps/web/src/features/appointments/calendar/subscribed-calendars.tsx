"use client";
import { AppointmentPage } from "../shared";
import { FeedManager } from "@/features/profile/calendars/feed-manager";

export function SubscribedCalendarsPage() {
  return (
    <AppointmentPage title="Calendários assinados" permission="admin.users.manage">
      <FeedManager network />
    </AppointmentPage>
  );
}
