"use client";
import type { ReactNode } from "react";
import * as C from "@sl/contracts";
import {
  BadgeCheck,
  CircleAlert,
  CircleDashed,
  CircleOff,
  Link2Off,
  PackageCheck,
  PackageX,
  ShieldPlus,
  Syringe,
  TriangleAlert,
  type LucideIcon,
} from "lucide-react";
import { formatMoney } from "@/features/purchases/money";

export const focusClass = "rounded-sm outline-none focus-visible:outline-2 focus-visible:outline-ring";
const number = new Intl.NumberFormat("pt-BR");
export const doses = (n: number) => `${number.format(n)} ${n === 1 ? "dose" : "doses"}`;
export const plural = (n: number, one: string, many: string) => `${number.format(n)} ${n === 1 ? one : many}`;
export const money = (value: string) => formatMoney(value);
export const day = (value: string, timeZone = "America/Maceio") =>
  new Intl.DateTimeFormat("pt-BR", { timeZone: value.length === 10 ? "UTC" : timeZone }).format(
    new Date(value.length === 10 ? `${value}T12:00:00Z` : value),
  );
/** O dia de hoje na unidade, no formato do campo de data. */
export const todayIn = (timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
export const moment = (value: string, timeZone: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone }).format(new Date(value));

export type Tone = "success" | "warning" | "danger" | "info" | "neutral" | "violet";
const TONES: Record<Tone, string> = {
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  info: "bg-info-soft text-info",
  neutral: "bg-muted text-muted-foreground",
  violet: "bg-violet-100 text-violet-900 dark:bg-violet-950 dark:text-violet-200",
};
/** Etiqueta com texto, ícone e cor: nenhuma informação depende só da cor. */
export function Tag({ tone, icon: Icon, children }: { tone: Tone; icon?: LucideIcon; children: ReactNode }) {
  return (
    <span
      data-tone={tone}
      className={`inline-flex max-w-full items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}
    >
      {Icon && <Icon aria-hidden="true" className="size-3 shrink-0" />}
      <span className="min-w-0 break-words">{children}</span>
    </span>
  );
}

const IMMUNIZER_ICONS: Record<C.ImmunizerType, LucideIcon> = {
  vaccine: Syringe,
  monoclonal_antibody: ShieldPlus,
  immunoglobulin: ShieldPlus,
  serum: Syringe,
};
/** O roxo é só do anticorpo monoclonal confirmado no cadastro. Sem confirmação, a tela não deduz pelo nome. */
export function ImmunizerTag({ type, showVaccine = false }: { type: C.ImmunizerType | null; showVaccine?: boolean }) {
  if (!type || (type === "vaccine" && !showVaccine)) return null;
  return (
    <Tag tone={type === "monoclonal_antibody" ? "violet" : "info"} icon={IMMUNIZER_ICONS[type]}>
      {C.IMMUNIZER_TYPE_LABELS[type]}
    </Tag>
  );
}
export const InactiveTag = ({ children = "Desativada" }: { children?: ReactNode }) => (
  <Tag tone="neutral" icon={CircleOff}>
    {children}
  </Tag>
);

/** A foto autorizada da apresentação ou um ícone neutro. Nunca a foto de outra apresentação. */
export function ProductPicture({ url, className = "size-9" }: { url: string | null; className?: string }) {
  return (
    <span
      className={`flex shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted text-muted-foreground ${className}`}
    >
      {url ? (
        // A foto vem da própria API (CSP `img-src 'self'`), já no tamanho de uso: dispensa o otimizador do Next.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" loading="lazy" className="size-full object-contain" />
      ) : (
        <Syringe aria-hidden="true" className="size-1/2" />
      )}
    </span>
  );
}

const UNKNOWN = {
  unavailable: ["Dados indisponíveis", CircleAlert, "text-warning"],
  restricted: ["Acesso restrito", CircleDashed, "text-muted-foreground"],
} as const;
function Unknown({ state }: { state: keyof typeof UNKNOWN }) {
  const [label, Icon, color] = UNKNOWN[state];
  return (
    <span className={`inline-flex items-center gap-1 text-xs ${color}`}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" />
      {label}
    </span>
  );
}
/** Doses livres na unidade. Zero conferido, fonte fora do ar e falta de acesso são três textos diferentes. */
export function AvailabilityText({ value }: { value: C.CatalogAvailability }) {
  if (value.state === "unavailable" || value.state === "restricted") return <Unknown state={value.state} />;
  const none = value.state === "none";
  return (
    <span
      className={`inline-flex items-center gap-1 text-sm font-medium tabular-nums ${none ? "text-muted-foreground" : "text-success"}`}
    >
      {none ? (
        <PackageX aria-hidden="true" className="size-4 shrink-0" />
      ) : (
        <PackageCheck aria-hidden="true" className="size-4 shrink-0" />
      )}
      {none ? "Sem doses livres" : doses(value.doses ?? 0)}
    </span>
  );
}
export function AvailabilityHints({
  availability,
  elsewhere,
}: {
  availability: C.CatalogAvailability;
  elsewhere: C.CatalogUnitDoses[];
}) {
  const pending = availability.pendingDoses ?? 0;
  return (
    <>
      {pending > 0 && <span className="block">{doses(pending)} com cadastro pendente</span>}
      {elsewhere.length > 0 && (
        <span className="block">
          {availability.state === "none" ? "Só em " : "Também em "}
          {elsewhere.map((u) => `${u.unitName} (${number.format(u.doses)})`).join(", ")}
        </span>
      )}
    </>
  );
}
export function PriceText({
  value,
  className = "",
  contract = false,
}: {
  value: C.CatalogPrice;
  className?: string;
  /** O preço é o do contrato escolhido: sem ele, a vacina só está fora do contrato. */
  contract?: boolean;
}) {
  if (value.state === "unavailable" || value.state === "restricted") return <Unknown state={value.state} />;
  if (value.state === "missing" && contract)
    return <span className="text-xs text-muted-foreground">Fora do contrato</span>;
  if (value.state === "missing")
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-warning">
        <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
        Sem preço definido
      </span>
    );
  return <span className={`font-semibold tabular-nums ${className}`}>{money(value.amount!)}</span>;
}
export const priceNote = "Preço da vacina, vale para todas as apresentações.";

/** As situações do cadastro e da integração, cada uma com o seu texto. Nenhuma é bloqueio. */
export function issueSummary(
  issues: readonly {
    code: C.CatalogRegistrationIssueCode | C.CatalogIntegrationIssueCode;
    productName: string | null;
  }[],
): { label: string; products: string[] }[] {
  const codes = [...new Set(issues.map((i) => i.code))];
  return codes.map((code) => ({
    label: C.CATALOG_ISSUE_LABELS[code],
    products: issues.flatMap((i) => (i.code === code && i.productName ? [i.productName] : [])),
  }));
}
export function SipniTag({ value }: { value: NonNullable<C.CatalogVaccineRow["management"]>["sipni"] }) {
  if (value === "missing")
    return (
      <Tag tone="warning" icon={Link2Off}>
        Sem SI-PNI
      </Tag>
    );
  if (value === "partial")
    return (
      <Tag tone="warning" icon={TriangleAlert}>
        SI-PNI em parte
      </Tag>
    );
  return (
    <Tag tone="success" icon={BadgeCheck}>
      SI-PNI informado
    </Tag>
  );
}
export function RegistrationTag({ issues }: { issues: C.CatalogRegistrationIssue[] }) {
  const [first] = issueSummary(issues);
  return first ? (
    <Tag tone="warning" icon={TriangleAlert}>
      {first.label}
    </Tag>
  ) : (
    <Tag tone="success" icon={BadgeCheck}>
      Cadastro completo
    </Tag>
  );
}

/** Por que o item apareceu na busca, quando não foi pelo nome que está à vista. */
export function MatchHint({ match }: { match: C.CatalogVaccineRow["match"] }) {
  if (!match || match.field === "name" || match.field === "abbreviation") return null;
  return (
    <span className="text-xs text-muted-foreground">
      {C.CATALOG_MATCH_FIELD_LABELS[match.field]}: {match.text}
    </span>
  );
}
/**
 * As siglas que só mudam na maiúscula (dTpa e DTPa) são vacinas diferentes: a lista avisa quando mostra as duas.
 */
export function ambiguousAbbreviations(rows: readonly { abbreviation: string | null }[]): Set<string> {
  const forms = new Map<string, Set<string>>();
  for (const { abbreviation } of rows) {
    if (!abbreviation) continue;
    const key = abbreviation.toLocaleLowerCase("pt-BR");
    forms.set(key, (forms.get(key) ?? new Set()).add(abbreviation));
  }
  return new Set([...forms.values()].filter((f) => f.size > 1).flatMap((f) => [...f]));
}

export function SourceNotice({ sources, onRetry }: { sources: C.CatalogSources; onRetry: () => void }) {
  const failed = C.CATALOG_SOURCES.filter((s) => sources[s] === "unavailable");
  if (!failed.length) return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-warning/40 bg-warning-soft px-4 py-2 text-sm text-warning"
    >
      <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">
        Dados indisponíveis agora: {failed.map((s) => C.CATALOG_SOURCE_LABELS[s]).join(", ")}. O resto do catálogo está
        atualizado.
      </span>
      <button type="button" className={`min-h-8 font-semibold underline ${focusClass}`} onClick={onRetry}>
        Tentar de novo
      </button>
    </div>
  );
}
export function Definition({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-words text-sm font-medium">{children}</dd>
    </div>
  );
}
export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed p-5 text-center text-sm">
      <p className="font-medium">{title}</p>
      {children && <div className="mt-1 text-muted-foreground">{children}</div>}
    </div>
  );
}
