"use client";
import Link from "next/link";
import {
  BookOpenText,
  Boxes,
  CalendarPlus,
  CirclePlus,
  Cloud,
  Ellipsis,
  PackagePlus,
  Pencil,
  ShoppingCart,
  Tags,
  type LucideIcon,
} from "lucide-react";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useSession } from "@/lib/session/session-provider";
import { FROM_CATALOG } from "./arrival";
import type { CatalogSection } from "./query";

/** O que os atalhos precisam saber da vacina. Serve à linha, ao cartão e à ficha. */
export interface ShortcutTarget {
  vaccine: Pick<C.CatalogVaccineRow, "id" | "name" | "status"> & { hasCardGroup?: boolean };
  /** A apresentação escolhida; sem ela, o atalho que depende de apresentação leva à escolha. */
  productId?: string;
  /** Entre várias apresentações, a pessoa escolheu esta: a tela de destino lembra que lá a escolha é da vacina. */
  chosen?: boolean;
  /** O preço na unidade. Ausente quando a lista mostra o de um contrato, que não impede a venda. */
  price?: C.CatalogPrice;
  /** A bula da apresentação escolhida: link conferido, `null` sem bula, ausente fora da ficha. */
  leafletUrl?: string | null;
}
export interface ShortcutHandlers {
  unitId: string;
  mode: C.CatalogMode;
  open: (section: CatalogSection) => void;
  addProduct: () => void;
  edit?: () => void;
}
export interface Shortcut {
  key: "stock" | "product" | "prices" | "package" | "sale" | "appointment" | "leaflet" | "integration" | "edit";
  label: string;
  icon: LucideIcon;
  href?: string;
  /** Documento de fora do CRM: abre em outra aba. */
  external?: boolean;
  onSelect?: () => void;
  disabledReason?: string | null;
}

const query = (values: Record<string, string | undefined>) =>
  `?${new URLSearchParams(Object.entries(values).filter((e): e is [string, string] => !!e[1]))}`;

/**
 * Os oito atalhos (ADR-0060 §2.14). Cada um só abre a tela oficial com os identificadores na URL: nenhum grava, vende,
 * reserva ou envia. O atalho sem permissão não aparece; o que tem impedimento diz qual é.
 */
export function useShortcuts() {
  const { permissions, networkPermissions } = useSession();
  return (
    { vaccine, productId, chosen = false, price, leafletUrl }: ShortcutTarget,
    on: ShortcutHandlers,
  ): Shortcut[] => {
    const can = (code: C.PermissionCode) => permissions.includes(code);
    const network = (code: C.PermissionCode) => networkPermissions.includes(code);
    const management = on.mode === "management";
    const place = { vacina: vaccine.id, unidade: on.unitId, ...FROM_CATALOG };
    const wanted = query({ ...place, apresentacao: chosen ? productId : undefined });
    const inactive =
      vaccine.status === "active" ? null : "Esta vacina está desativada. Reative o cadastro para usá-la.";
    const list: (Shortcut | false)[] = [
      management &&
        network("stock.catalog.manage") &&
        !!on.edit && { key: "edit", label: "Editar vacina", icon: Pencil, onSelect: on.edit },
      can("sales.write") && {
        key: "sale",
        label: "Realizar venda",
        icon: ShoppingCart,
        href: `/vendas/nova${wanted}`,
        disabledReason:
          inactive ??
          (price?.state === "missing"
            ? "Falta o preço desta vacina na unidade. Defina o preço antes de vender."
            : null),
      },
      can("appointments.manage") && {
        key: "appointment",
        label: "Agendar aplicação",
        icon: CalendarPlus,
        href: `/agendamentos/novo${wanted}`,
        disabledReason: inactive,
      },
      can("stock.read")
        ? {
            key: "stock",
            label: "Consultar estoque",
            icon: Boxes,
            href: `/estoque/lotes${query({ ...place, apresentacao: productId })}`,
          }
        : { key: "stock", label: "Consultar estoque", icon: Boxes, onSelect: () => on.open("estoque") },
      management &&
        network("stock.catalog.manage") && {
          key: "product",
          label: "Cadastrar apresentação",
          icon: CirclePlus,
          onSelect: on.addProduct,
          disabledReason: inactive,
        },
      management &&
        network("sales.prices.manage") && {
          key: "prices",
          label: "Atualizar preços",
          icon: Tags,
          href: `/vendas/precos${query(place)}`,
          disabledReason: inactive,
        },
      management &&
        network("packages.manage") && {
          key: "package",
          label: "Incluir em pacote",
          icon: PackagePlus,
          href: `/pacotes/novo${query({ vacina: vaccine.id, ...FROM_CATALOG })}`,
          disabledReason:
            inactive ??
            (vaccine.hasCardGroup === false
              ? "Pacote usa a linha do cartão de vacinas. Informe a linha no cadastro desta vacina."
              : null),
        },
      leafletUrl
        ? { key: "leaflet", label: "Consultar bula", icon: BookOpenText, href: leafletUrl, external: true }
        : { key: "leaflet", label: "Consultar bula", icon: BookOpenText, onSelect: () => on.open("clinica") },
      management && {
        key: "integration",
        label: "Verificar pendências do DataSUS",
        icon: Cloud,
        onSelect: () => on.open("integracoes"),
      },
    ];
    return list.filter((s): s is Shortcut => !!s);
  };
}
/** A ação em destaque: no Atendimento, vender ou agendar; na Gestão, completar o cadastro ou ver o estoque. */
export function mainShortcut(list: Shortcut[], mode: C.CatalogMode, activeProducts: number): Shortcut | undefined {
  const order: Shortcut["key"][] =
    mode === "attendance"
      ? ["sale", "appointment", "stock"]
      : activeProducts === 0
        ? ["product", "stock"]
        : ["stock", "product"];
  return order.map((key) => list.find((s) => s.key === key && !s.disabledReason)).find(Boolean) ?? list[0];
}

export function ShortcutButton({
  shortcut: s,
  name,
  ...props
}: { shortcut: Shortcut; name: string } & Pick<React.ComponentProps<typeof Button>, "variant" | "className" | "size">) {
  const content = (
    <>
      <s.icon aria-hidden="true" />
      {s.label}
    </>
  );
  const label = `${s.label}: ${name}`;
  if (s.disabledReason) return null;
  return s.href ? (
    <Button asChild {...props}>
      {s.external ? (
        <a href={s.href} target="_blank" rel="noopener noreferrer" aria-label={`${label} (abre em outra aba)`}>
          {content}
        </a>
      ) : (
        <Link href={s.href} aria-label={label}>
          {content}
        </Link>
      )}
    </Button>
  ) : (
    <Button type="button" onClick={s.onSelect} aria-label={label} {...props}>
      {content}
    </Button>
  );
}

export function ShortcutMenu({
  list,
  name,
  compact = false,
  beside,
}: {
  list: Shortcut[];
  name: string;
  compact?: boolean;
  /** O atalho que já tem botão ao lado: sai do menu nas telas em que o botão aparece. */
  beside?: Shortcut["key"];
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant={compact ? "ghost" : "outline"}
          size={compact ? "icon" : "default"}
          // O nome acessível contém o texto à vista (WCAG 2.5.3).
          aria-label={`${compact ? "Ações" : "Mais ações"}: ${name}`}
        >
          <Ellipsis aria-hidden="true" />
          {!compact && "Mais ações"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
        {list.map((s) => {
          const content = (
            <>
              <s.icon aria-hidden="true" />
              <span className="min-w-0">
                {s.label}
                {s.disabledReason && <span className="block text-xs text-muted-foreground">{s.disabledReason}</span>}
              </span>
            </>
          );
          return s.href && !s.disabledReason ? (
            <DropdownMenuItem key={s.key} asChild className={`min-h-10 ${s.key === beside ? "sm:hidden" : ""}`}>
              {s.external ? (
                <a href={s.href} target="_blank" rel="noopener noreferrer">
                  {content}
                </a>
              ) : (
                <Link href={s.href}>{content}</Link>
              )}
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem
              key={s.key}
              className={`min-h-10 aria-disabled:cursor-default ${s.key === beside ? "sm:hidden" : ""}`}
              aria-disabled={!!s.disabledReason}
              onSelect={(event) => {
                if (s.disabledReason) event.preventDefault();
                else s.onSelect?.();
              }}
            >
              {content}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
