import {
  CalendarClock,
  CircleCheck,
  CircleSlash,
  ClipboardList,
  LockKeyhole,
  TrendingDown,
  TriangleAlert,
  Bookmark,
  type LucideIcon,
} from "lucide-react";
import type { Flag, FlagCode, Tone } from "./model";

const icons: Record<FlagCode, LucideIcon> = {
  expired: TriangleAlert,
  minimum: TrendingDown,
  blocked: LockKeyhole,
  soon: CalendarClock,
  pending: ClipboardList,
  reserved: Bookmark,
  empty: CircleSlash,
  regular: CircleCheck,
};
export const tones: Record<Tone, string> = {
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
  info: "bg-info-soft text-info",
  muted: "bg-muted text-muted-foreground",
  success: "bg-success-soft text-success",
};
/** A situação com ícone, cor e texto: nenhuma das três coisas aparece sozinha. */
export function FlagBadge({ flag }: { flag: Flag }) {
  const Icon = icons[flag.code];
  return (
    <span
      className={`inline-flex w-fit items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold ${tones[flag.tone]}`}
    >
      <Icon className="size-3.5 shrink-0" aria-hidden="true" />
      {flag.label}
    </span>
  );
}
