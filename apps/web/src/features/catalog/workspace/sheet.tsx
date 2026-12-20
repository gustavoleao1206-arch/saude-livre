"use client";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import * as C from "@sl/contracts";
import {
  BadgeCheck,
  BookOpenText,
  CircleAlert,
  ExternalLink,
  ImagePlus,
  MapPin,
  Pencil,
  Plus,
  RotateCcw,
  Tags,
  TriangleAlert,
} from "lucide-react";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { RecordControls } from "@/components/ds/record-controls";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { describeChanges } from "@/features/admin/audit-changes";
import { formatAnvisa } from "@/features/catalog/catalog";
import { taxDetails } from "@/features/catalog/tax-fields";
import {
  Field,
  Modal,
  selectClass,
  SupplyError,
  SupplyForm,
  useCursor,
  useSupplies,
} from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { FROM_CATALOG } from "./arrival";
import { mainShortcut, ShortcutButton, ShortcutMenu, type Shortcut } from "./actions";
import {
  AvailabilityHints,
  AvailabilityText,
  day,
  Definition,
  doses,
  Empty,
  focusClass,
  ImmunizerTag,
  InactiveTag,
  money,
  moment,
  plural,
  priceNote,
  PriceText,
  ProductPicture,
  SourceNotice,
  Tag,
} from "./common";
import type { FormGroupKey } from "./forms";
import { useCatalogWorkspace, useReturnFocus, useSection } from "./hooks";
import { CATALOG_SECTIONS, type CatalogSection } from "./query";
import { packLabel } from "./results";

/** O que a ficha pede à página: abrir um formulário ou avisar que gravou. */
export type CatalogRequest =
  | { kind: "vaccine"; id?: string; focus?: FormGroupKey }
  | { kind: "product"; id?: string; vaccineId?: string; focus?: FormGroupKey | "fiscal" }
  | { kind: "aliases"; detail: C.CatalogVaccineDetail }
  | { kind: "image" | "leaflet"; product: C.CatalogProductCard }
  | {
      kind: "clinical";
      detail: C.CatalogVaccineDetail;
      sheet?: C.CatalogClinicalSheet;
      base?: C.CatalogClinicalSheet;
      productId?: string;
    };
interface SectionProps {
  detail: C.CatalogVaccineDetail;
  productId: string | undefined;
  unitId: string;
  mode: C.CatalogMode;
  revision: number;
  onRequest: (request: CatalogRequest) => void;
  onSaved: (message: string) => void;
  onSection: (section: CatalogSection) => void;
  onProduct: (productId: string | undefined) => void;
}

export function catalogSections(
  mode: C.CatalogMode,
  networkPermissions: readonly C.PermissionCode[],
): CatalogSection[] {
  const history =
    networkPermissions.includes("stock.catalog.manage") || networkPermissions.includes("admin.audit.read");
  return (Object.keys(CATALOG_SECTIONS) as CatalogSection[]).filter((section) =>
    mode === "management" ? section !== "historico" || history : !["integracoes", "historico"].includes(section),
  );
}

export function CatalogSheet({
  vaccineId,
  productId,
  section,
  unitId,
  mode,
  revision,
  notice,
  shortcuts,
  onClose,
  ...on
}: Omit<SectionProps, "detail"> & {
  /** O resultado da última gravação feita a partir da ficha. */
  notice: string;
  vaccineId: string;
  section: CatalogSection;
  shortcuts: (detail: C.CatalogVaccineDetail, productId: string | undefined) => Shortcut[];
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const sections = catalogSections(mode, session.networkPermissions);
  const tab = sections.includes(section) ? section : "geral";
  // A ficha pode abrir já com o aviso (cadastro novo): ele entra depois da região, para o leitor de tela anunciar.
  const [said, setSaid] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSaid(notice), 100);
    return () => clearTimeout(timer);
  }, [notice]);
  const detail = useSection(
    useCallback(() => api.detail(vaccineId, { unitId, mode }), [api, vaccineId, unitId, mode]),
    revision,
  );
  const data = detail.data;
  // Um link antigo pode apontar para apresentação que não é desta vacina ou que não aparece neste modo.
  const product = data?.products.find((p) => p.id === productId);
  const props = data && { detail: data, productId: product?.id, unitId, mode, revision, ...on };
  const list = data ? shortcuts(data, product?.id) : [];
  const main = data && mainShortcut(list, mode, data.row.activeProducts);
  const focus = useReturnFocus(`[data-catalog-open="${vaccineId}"], [data-catalog-open="${productId}"]`);
  const second = list.find((s) => s.key !== main?.key && !s.disabledReason);
  return (
    <Sheet open onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        {...focus}
        className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-none data-[side=right]:lg:w-[44rem]"
      >
        <SheetHeader className="gap-2 border-b pr-14">
          <div className="flex items-start gap-3">
            <ProductPicture url={product?.image?.url ?? null} className="size-12" />
            <div className="min-w-0 flex-1">
              <SheetTitle className="text-lg leading-snug font-semibold break-words">
                {data?.row.name ?? "Ficha da vacina"}
              </SheetTitle>
              <SheetDescription asChild>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  {data?.row.abbreviation && <span>{data.row.abbreviation}</span>}
                  <span className="inline-flex items-center gap-1">
                    <MapPin aria-hidden="true" className="size-3.5" />
                    {data?.unitName ?? session.units.find((u) => u.id === unitId)?.name}
                  </span>
                  {data && <ImmunizerTag type={data.row.immunizerType} />}
                  {data?.row.status === "inactive" && <InactiveTag />}
                </div>
              </SheetDescription>
            </div>
          </div>
          {data && data.products.length > 0 && (
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-medium">
              Apresentação
              <select
                className={`${selectClass} min-w-0 flex-1 basis-56`}
                value={product?.id ?? ""}
                onChange={(event) => on.onProduct(event.target.value || undefined)}
              >
                <option value="">Todas ({data.products.length})</option>
                {data.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.tradeName} · {p.manufacturer}
                    {p.status === "inactive" ? " (desativada)" : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
          {data && (
            <div className="flex flex-wrap items-center gap-2">
              {main && <ShortcutButton shortcut={main} name={data.row.name} />}
              {second && (
                <ShortcutButton shortcut={second} name={data.row.name} variant="outline" className="max-sm:hidden" />
              )}
              <ShortcutMenu name={data.row.name} list={list.filter((s) => s.key !== main?.key)} beside={second?.key} />
            </div>
          )}
        </SheetHeader>
        <Tabs
          value={tab}
          onValueChange={(next) => on.onSection(next as CatalogSection)}
          className="min-h-0 flex-1 gap-0"
        >
          <div className="overflow-x-auto border-b px-4">
            <TabsList variant="line" aria-label="Partes da ficha" className="h-11! w-max justify-start">
              {sections.map((key) => (
                <TabsTrigger key={key} value={key} className="px-3">
                  {CATALOG_SECTIONS[key]}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          <p
            role="status"
            data-supply-result
            className={said ? "bg-success-soft px-4 py-2 text-sm font-medium text-success" : "sr-only"}
          >
            {said}
          </p>
          <div className="min-h-0 flex-1 overflow-y-auto p-4" data-catalog-sheet-body>
            <div className="space-y-4">
              <SupplyError error={detail.error} reload={detail.reload} />
              {!data && !detail.error && <SectionLoading />}
              {data && <SourceNotice sources={data.sources} onRetry={detail.reload} />}
            </div>
            {props && (
              <>
                <TabsContent value="geral" className="mt-0">
                  <General {...props} />
                </TabsContent>
                <TabsContent value="clinica">
                  <Clinical {...props} />
                </TabsContent>
                <TabsContent value="estoque">
                  <Stock {...props} />
                </TabsContent>
                <TabsContent value="comercial">
                  <Commercial {...props} />
                </TabsContent>
                {sections.includes("integracoes") && (
                  <TabsContent value="integracoes">
                    <Integrations {...props} />
                  </TabsContent>
                )}
                {sections.includes("historico") && (
                  <TabsContent value="historico">
                    <History key={revision} {...props} />
                  </TabsContent>
                )}
              </>
            )}
          </div>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

const SectionLoading = () => (
  <div role="status" aria-label="Carregando" className="space-y-3">
    {[16, 24, 20].map((h) => (
      <div key={h} className="animate-pulse rounded-lg bg-muted" style={{ height: `${h * 4}px` }} />
    ))}
  </div>
);
function Block({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-3">
      <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
        <h3 className="text-base font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
const useManage = (mode: C.CatalogMode) => {
  const { networkPermissions } = useSession();
  return mode === "management" && networkPermissions.includes("stock.catalog.manage");
};

// ---------------------------------------------------------------- Geral

function General({ detail, productId, mode, onRequest, onSaved, onProduct }: SectionProps) {
  const manage = useManage(mode);
  const { catalog } = useSupplies();
  const { row } = detail;
  const products = detail.products.filter((p) => !productId || p.id === productId);
  const [reviving, setReviving] = useState<C.Vaccine | C.VaccineProduct | null>(null);
  return (
    <div className="space-y-6">
      <Block
        title="Vacina"
        action={
          manage &&
          detail.record && (
            <div className="flex flex-wrap gap-2">
              <RecordControls
                label={row.name}
                edit={{ onSelect: () => onRequest({ kind: "vaccine", id: row.id }) }}
                remove={{
                  effect: "deactivate",
                  recordName: "esta vacina",
                  disabledReason: row.status === "active" ? null : "Este cadastro já está desativado.",
                  onConfirm: async () => {
                    await catalog.deactivateVaccine(row.id, { version: detail.record!.version });
                    onSaved("Vacina desativada.");
                  },
                }}
              />
              {row.status === "inactive" && (
                <Button variant="outline" onClick={() => setReviving(detail.record)}>
                  <RotateCcw aria-hidden="true" />
                  Reativar
                </Button>
              )}
            </div>
          )
        }
      >
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Definition label="Tipo de imunizante">
            {row.immunizerType ? C.IMMUNIZER_TYPE_LABELS[row.immunizerType] : "Não informado"}
          </Definition>
          <Definition label="Via">{C.VACCINE_ROUTE_LABELS[row.route]}</Definition>
          <Definition label="Linha no cartão">
            {detail.cardGroup ? C.VACCINE_CARD_GROUP_LABELS[detail.cardGroup] : "Outras vacinas"}
          </Definition>
          {row.alsoCovers.length > 0 && (
            <Definition label="Também conta para">
              {row.alsoCovers.map((g) => C.VACCINE_CARD_GROUP_LABELS[g]).join(", ")}
            </Definition>
          )}
          <Definition label="Preço na unidade">
            <PriceText value={row.price} />
          </Definition>
          <Definition label="Disponível na unidade">
            <AvailabilityText value={row.availability} />
            <span className="text-xs font-normal text-muted-foreground">
              <AvailabilityHints availability={row.availability} elsewhere={row.elsewhere} />
            </span>
          </Definition>
        </dl>
        {(detail.aliases.length > 0 || manage) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted-foreground">Nomes alternativos:</span>
            {detail.aliases.length
              ? detail.aliases.map((a) => (
                  <span key={a.alias} title={C.CATALOG_ALIAS_KIND_LABELS[a.kind]}>
                    <Tag tone="neutral">{a.alias}</Tag>
                  </span>
                ))
              : "nenhum"}
            {manage && (
              <Button variant="ghost" size="sm" onClick={() => onRequest({ kind: "aliases", detail })}>
                <Pencil aria-hidden="true" />
                Editar nomes
              </Button>
            )}
          </div>
        )}
      </Block>
      <Block
        title={productId ? "Apresentação" : "Apresentações"}
        action={
          <>
            {productId && detail.products.length > 1 && (
              <button
                type="button"
                className={`min-h-8 text-sm text-link underline ${focusClass}`}
                onClick={() => onProduct(undefined)}
              >
                Ver todas as apresentações
              </button>
            )}
            {manage && !productId && row.status === "active" && (
              <Button variant="outline" size="sm" onClick={() => onRequest({ kind: "product", vaccineId: row.id })}>
                <Plus aria-hidden="true" />
                Nova apresentação
              </Button>
            )}
          </>
        }
      >
        {!products.length && (
          <Empty title="Nenhuma apresentação cadastrada">
            {manage
              ? "Cadastre a marca, o fabricante e a embalagem para receber, vender e aplicar esta vacina."
              : "A gestão da rede ainda não cadastrou a marca e a embalagem desta vacina."}
          </Empty>
        )}
        <ul className="space-y-3">
          {products.map((p) => (
            <li key={p.id} className="space-y-3 rounded-xl border p-4">
              <div className="flex flex-wrap items-start gap-3">
                <ProductPicture url={p.image?.url ?? null} className="size-16" />
                <div className="min-w-0 flex-1">
                  <h4 className="font-semibold break-words">{p.tradeName}</h4>
                  <p className="text-sm text-muted-foreground">{p.manufacturer}</p>
                  {p.status === "inactive" && <InactiveTag />}
                </div>
                {manage && p.record && (
                  <RecordControls
                    label={p.tradeName}
                    edit={{ onSelect: () => onRequest({ kind: "product", id: p.id }) }}
                    remove={{
                      effect: "deactivate",
                      recordName: "esta apresentação",
                      disabledReason: p.status === "active" ? null : "Este cadastro já está desativado.",
                      onConfirm: async () => {
                        await catalog.deactivateProduct(p.id, { version: p.record!.version });
                        onSaved("Apresentação desativada.");
                      },
                    }}
                  />
                )}
              </div>
              <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <Definition label="Embalagem">{packLabel(p)}</Definition>
                <Definition label="Conservação">
                  {p.storageMinC.toLocaleString("pt-BR")} a {p.storageMaxC.toLocaleString("pt-BR")} °C
                </Definition>
                <Definition label="Depois de aberto">
                  {p.openVialHours ? plural(p.openVialHours, "hora", "horas") : "Não informado"}
                </Definition>
                <Definition label="Registro ANVISA">{formatAnvisa(p.anvisaRegistration)}</Definition>
                <Definition label="GTIN">{p.gtin ?? "Não informado"}</Definition>
                <Definition label="Disponível na unidade">
                  <AvailabilityText value={p.availability} />
                  <span className="text-xs font-normal text-muted-foreground">
                    <AvailabilityHints availability={p.availability} elsewhere={p.elsewhere} />
                  </span>
                </Definition>
                {p.record &&
                  Object.entries(taxDetails(p.record)).map(([label, value]) => (
                    <Definition key={label} label={label}>
                      {value}
                    </Definition>
                  ))}
              </dl>
              {manage && p.record && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="sm" onClick={() => onRequest({ kind: "image", product: p })}>
                    <ImagePlus aria-hidden="true" />
                    {p.image ? "Trocar foto" : "Incluir foto"}
                  </Button>
                  {p.image && <RemovePicture product={p} onSaved={onSaved} />}
                  {p.status === "inactive" && (
                    <Button variant="outline" size="sm" onClick={() => setReviving(p.record)}>
                      <RotateCcw aria-hidden="true" />
                      Reativar
                    </Button>
                  )}
                  {p.image && (
                    <span className="text-xs text-muted-foreground">
                      Foto: {C.CATALOG_IMAGE_RIGHTS_LABELS[p.image.rights]}
                    </span>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Block>
      {reviving && (
        <Modal
          title={"tradeName" in reviving ? "Reativar apresentação" : "Reativar vacina"}
          description={"tradeName" in reviving ? reviving.tradeName : reviving.name}
          onClose={() => setReviving(null)}
        >
          <SupplyForm
            schema={C.VersionedRequestSchema}
            defaults={{ version: reviving.version }}
            label="Reativar"
            onSave={async (input) => {
              await ("tradeName" in reviving ? catalog.reactivateProduct : catalog.reactivateVaccine)(
                reviving.id,
                input,
              );
              setReviving(null);
              onSaved("Cadastro reativado.");
            }}
          >
            <p className="text-sm">O cadastro volta a aparecer para pedidos, vendas e agendamentos.</p>
          </SupplyForm>
        </Modal>
      )}
    </div>
  );
}
function RemovePicture({ product, onSaved }: { product: C.CatalogProductCard; onSaved: (message: string) => void }) {
  const api = useCatalogWorkspace();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
        Tirar foto
      </Button>
      {asking && (
        <DeleteDialog
          effect="delete"
          recordName="esta foto"
          description="A apresentação volta a mostrar o ícone neutro."
          onConfirm={async () => {
            await api.removeImage(product.id, { seen: product.image!.updated.at });
            onSaved("Foto removida.");
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Clínica

const registryLabel = (r: C.ProfessionalRegistry) => `${r.council} ${r.number}/${r.uf}`;
function ClinicalContent({ sheet, timeZone }: { sheet: C.CatalogClinicalSheet; timeZone: string }) {
  return (
    <div className="space-y-4">
      <dl className="space-y-3">
        {C.CATALOG_CLINICAL_FIELDS.map((f) => (
          <div key={f}>
            <dt className="text-sm font-medium">{C.CATALOG_CLINICAL_FIELD_LABELS[f]}</dt>
            <dd className={`text-sm whitespace-pre-line ${sheet.content[f] ? "" : "text-muted-foreground"}`}>
              {sheet.content[f] ?? "Não informado nesta ficha"}
            </dd>
          </div>
        ))}
      </dl>
      <div className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
        <p>
          <span className="font-medium text-foreground">Fonte:</span> {sheet.source.title ?? "não informada"}
          {sheet.source.edition && `, ${sheet.source.edition}`}
          {sheet.source.date && `, de ${day(sheet.source.date)}`}
          {sheet.source.url && (
            <>
              {" · "}
              <a
                href={sheet.source.url}
                target="_blank"
                rel="noopener noreferrer"
                className={`text-link underline ${focusClass}`}
              >
                abrir a fonte
              </a>
            </>
          )}
        </p>
        <p>
          Revisão {sheet.revision}
          {sheet.published
            ? `, publicada em ${day(sheet.published.at, timeZone)} por ${sheet.published.name} (${registryLabel(sheet.published.registry)})`
            : ""}
          {`. Escrita por ${sheet.created.name}.`}
        </p>
      </div>
    </div>
  );
}
type SheetStep = "submit" | "return" | "publish" | "discard";
const STEPS: Record<SheetStep, { title: string; text: string; label: string; done: string }> = {
  submit: {
    title: "Enviar para revisão",
    text: "O responsável técnico confere o conteúdo e a fonte antes de publicar.",
    label: "Enviar para revisão",
    done: "Ficha enviada para revisão.",
  },
  return: {
    title: "Devolver para ajuste",
    text: "A ficha volta a ser rascunho, com o motivo.",
    label: "Devolver",
    done: "Ficha devolvida para ajuste.",
  },
  publish: {
    title: "Publicar a ficha clínica",
    text: "O conteúdo aparece no Atendimento com o seu nome e registro profissional. A ficha publicada antes fica guardada.",
    label: "Publicar",
    done: "Ficha clínica publicada.",
  },
  discard: {
    title: "Descartar o rascunho",
    text: "O rascunho sai da ficha e não pode ser publicado.",
    label: "Descartar rascunho",
    done: "Rascunho descartado.",
  },
};
function Clinical({ detail, productId, unitId, mode, revision, onRequest, onSaved }: SectionProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const manage = useManage(mode);
  const publisher = mode === "management" && session.networkPermissions.includes("stock.clinical.publish");
  const timeZone = session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio";
  const [step, setStep] = useState<{ kind: SheetStep; sheet: C.CatalogClinicalSheet } | null>(null);
  const loaded = useSection(
    useCallback(() => api.clinical(detail.row.id, { unitId, mode }), [api, detail.row.id, unitId, mode]),
    revision,
  );
  const forProduct = (s: C.CatalogClinicalSheet) => !productId || !s.productId || s.productId === productId;
  const data = loaded.data;
  // A apresentação com ficha própria usa a dela; as outras usam a da vacina.
  const own = productId ? data?.published.filter((s) => s.productId === productId) : undefined;
  const published = own?.length ? own : (data?.published.filter(forProduct) ?? []);
  const open = data?.open?.filter(forProduct) ?? [];
  const previous = data?.previous?.filter(forProduct) ?? [];
  const scope = (s: C.CatalogClinicalSheet) => (s.productId ? `Só ${s.productName}` : "Todas as apresentações");
  const products = detail.products.filter((p) => !productId || p.id === productId);
  return (
    <div className="space-y-6">
      <Block title="Bula">
        {!products.length && <Empty title="Sem apresentação, ainda não há bula para vincular" />}
        <ul className="divide-y rounded-xl border empty:hidden">
          {products.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
              <div className="min-w-0">
                <p className="font-medium">{p.tradeName}</p>
                <p className="text-xs text-muted-foreground">
                  {p.leaflet
                    ? [
                        p.leaflet.edition,
                        p.leaflet.documentDate && `documento de ${day(p.leaflet.documentDate)}`,
                        `conferida em ${day(p.leaflet.verified.at, timeZone)} por ${p.leaflet.verified.name}`,
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : manage
                      ? "Bula ainda não vinculada."
                      : "Bula ainda não vinculada. Peça à gestão do catálogo."}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {p.leaflet && (
                  <Button asChild variant="outline" size="sm">
                    <a href={p.leaflet.url} target="_blank" rel="noopener noreferrer">
                      <BookOpenText aria-hidden="true" />
                      Abrir a bula
                      <ExternalLink aria-hidden="true" />
                    </a>
                  </Button>
                )}
                {manage && (
                  <Button variant="ghost" size="sm" onClick={() => onRequest({ kind: "leaflet", product: p })}>
                    {p.leaflet ? "Trocar" : "Vincular a bula"}
                  </Button>
                )}
                {manage && p.leaflet && <RemoveLeaflet product={p} onSaved={onSaved} />}
              </div>
            </li>
          ))}
        </ul>
      </Block>
      <SupplyError error={loaded.error} reload={loaded.reload} />
      {!data && !loaded.error && <SectionLoading />}
      {data && (
        <>
          <Block
            title="Informação clínica"
            action={
              manage && (
                <Button variant="outline" size="sm" onClick={() => onRequest({ kind: "clinical", detail, productId })}>
                  <Plus aria-hidden="true" />
                  Escrever ficha
                </Button>
              )
            }
          >
            {!published.length && (
              <Empty title="Informação clínica ainda não publicada">
                {manage
                  ? "Escreva a ficha com a fonte técnica e envie ao responsável técnico. O CRM não sugere conteúdo clínico."
                  : "Consulte a bula ou o responsável técnico."}
              </Empty>
            )}
            {published.map((s) => (
              <article key={s.id} className="space-y-3 rounded-xl border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Tag tone="success" icon={BadgeCheck}>
                    Publicada · {scope(s)}
                  </Tag>
                  {manage && (
                    <Button variant="ghost" size="sm" onClick={() => onRequest({ kind: "clinical", detail, base: s })}>
                      <Pencil aria-hidden="true" />
                      Nova revisão
                    </Button>
                  )}
                </div>
                <ClinicalContent sheet={s} timeZone={timeZone} />
              </article>
            ))}
            <p className="text-xs text-muted-foreground">
              A informação ajuda na conversa e não substitui a avaliação do profissional de saúde.
            </p>
          </Block>
          {open.length > 0 && (
            <Block title="Aguardando revisão">
              {open.map((s) => (
                <article key={s.id} className="space-y-3 rounded-xl border border-dashed p-4">
                  <Tag tone="warning" icon={TriangleAlert}>
                    {C.CATALOG_CLINICAL_STATUS_LABELS[s.status]} · {scope(s)}
                  </Tag>
                  {s.returned && (
                    <p className="rounded-lg bg-warning-soft p-3 text-sm text-warning">
                      Devolvida por {s.returned.name}: {s.returned.reason}
                    </p>
                  )}
                  <ClinicalContent sheet={s} timeZone={timeZone} />
                  <div className="flex flex-wrap gap-2">
                    {s.status === "draft" && manage && (
                      <>
                        <Button size="sm" onClick={() => setStep({ kind: "submit", sheet: s })}>
                          Enviar para revisão
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onRequest({ kind: "clinical", detail, sheet: s })}
                        >
                          Editar rascunho
                        </Button>
                        <Button variant="ghost" size="sm" onClick={() => setStep({ kind: "discard", sheet: s })}>
                          Descartar
                        </Button>
                      </>
                    )}
                    {s.status === "in_review" && publisher && (
                      <>
                        <Button size="sm" onClick={() => setStep({ kind: "publish", sheet: s })}>
                          Publicar
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => setStep({ kind: "return", sheet: s })}>
                          Devolver para ajuste
                        </Button>
                      </>
                    )}
                  </div>
                </article>
              ))}
            </Block>
          )}
          {previous.length > 0 && (
            <Block title="Revisões anteriores">
              {previous.map((s) => (
                <details key={s.id} className="rounded-xl border p-3">
                  <summary className={`cursor-pointer text-sm font-medium ${focusClass}`}>
                    Revisão {s.revision} · {scope(s)}
                    {s.published && ` · publicada em ${day(s.published.at, timeZone)}`}
                  </summary>
                  <div className="mt-3">
                    <ClinicalContent sheet={s} timeZone={timeZone} />
                  </div>
                </details>
              ))}
            </Block>
          )}
        </>
      )}
      {step && (
        <Modal title={STEPS[step.kind].title} description={STEPS[step.kind].text} onClose={() => setStep(null)}>
          <SheetStepForm
            step={step.kind}
            sheet={step.sheet}
            onReload={() => {
              setStep(null);
              loaded.reload();
            }}
            onDone={() => {
              setStep(null);
              onSaved(STEPS[step.kind].done);
            }}
          />
        </Modal>
      )}
    </div>
  );
}
function SheetStepForm({
  step,
  sheet,
  onDone,
  onReload,
}: {
  step: SheetStep;
  sheet: C.CatalogClinicalSheet;
  onDone: () => void;
  onReload: () => void;
}) {
  const api = useCatalogWorkspace();
  if (step === "return")
    return (
      <SupplyForm
        schema={C.CatalogClinicalReturnRequestSchema}
        defaults={{ version: sheet.version, reason: "" }}
        label={STEPS.return.label}
        onReload={onReload}
        onSave={async (input) => {
          await api.returnSheet(sheet.id, input);
          onDone();
        }}
      >
        <ReasonField />
      </SupplyForm>
    );
  const run = { submit: api.submitSheet, publish: api.publishSheet, discard: api.discardSheet }[step];
  return (
    <SupplyForm
      schema={C.VersionedRequestSchema}
      defaults={{ version: sheet.version }}
      label={STEPS[step].label}
      onReload={onReload}
      onSave={async (input) => {
        await run(sheet.id, input);
        onDone();
      }}
    >
      <p className="text-sm">
        {sheet.productId ? `Vale só para ${sheet.productName}.` : "Vale para a vacina, em todas as apresentações."}{" "}
        Fonte: {sheet.source.title ?? "não informada"}
        {sheet.source.date && `, de ${day(sheet.source.date)}`}.
      </p>
    </SupplyForm>
  );
}
const ReasonField = () => <Field name="reason" label="O que ajustar" type="textarea" required />;
function RemoveLeaflet({ product, onSaved }: { product: C.CatalogProductCard; onSaved: (message: string) => void }) {
  const api = useCatalogWorkspace();
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
        Tirar
      </Button>
      {asking && (
        <DeleteDialog
          effect="delete"
          recordName="este link da bula"
          description="A apresentação fica sem bula até alguém vincular outra."
          onConfirm={async () => {
            await api.removeLeaflet(product.id, { seen: product.leaflet!.verified.at });
            onSaved("Bula removida.");
          }}
          onClose={() => setAsking(false)}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Estoque

const DOSE_COLUMNS = [
  ["available", "Disponível"],
  ["physical", "Física"],
  ["reserved", "Reservada"],
  ["blocked", "Bloqueada"],
  ["expired", "Vencida"],
] as const;
type DoseCounts = Record<(typeof DOSE_COLUMNS)[number][0], number>;
const count = new Intl.NumberFormat("pt-BR");
function Counts({ value }: { value: DoseCounts }) {
  return (
    <dl className="grid grid-cols-3 gap-2 sm:grid-cols-5">
      {DOSE_COLUMNS.map(([key, label]) => (
        <div
          key={key}
          className={`rounded-lg px-2 py-1.5 ${key === "available" ? "bg-success-soft text-success" : "bg-muted"}`}
        >
          <dt className="text-[0.6875rem]">{label}</dt>
          <dd className="font-semibold tabular-nums">{count.format(value[key])}</dd>
        </div>
      ))}
    </dl>
  );
}
const ALERT_BANDS: readonly C.StockExpiryBand[] = ["expired", "d0_7", "d8_15", "d16_30"];
function Stock({ detail, productId, unitId, mode, revision }: SectionProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const loaded = useSection(
    useCallback(() => api.stock(detail.row.id, { unitId, mode }), [api, detail.row.id, unitId, mode]),
    revision,
  );
  const timeZone = session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio";
  if (loaded.error && !loaded.data) return <SupplyError error={loaded.error} reload={loaded.reload} />;
  if (!loaded.data) return <SectionLoading />;
  const units = [...loaded.data.units].sort((a, b) => Number(b.unitId === unitId) - Number(a.unitId === unitId));
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Tudo em doses, e não em frascos ou caixas. Conferido em {moment(loaded.data.checkedAt, timeZone)}.
      </p>
      <SupplyError error={loaded.error} reload={loaded.reload} />
      {!units.length && <Empty title="Nenhuma unidade com saldo desta vacina" />}
      {units.map((unit) => {
        const products = unit.products.filter((p) => !productId || p.productId === productId);
        return (
          <section key={unit.unitId} aria-label={unit.unitName} className="space-y-3 rounded-xl border p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 font-semibold">
                <MapPin aria-hidden="true" className="size-4 text-link" />
                {unit.unitName}
                {unit.unitId === unitId && <Tag tone="info">Unidade da consulta</Tag>}
              </h3>
              {session.permissions.includes("stock.read") && (
                <Link
                  className={`inline-flex min-h-8 items-center text-sm text-link underline ${focusClass}`}
                  href={`/estoque/lotes?${new URLSearchParams({ vacina: detail.row.id, unidade: unit.unitId, ...(productId ? { apresentacao: productId } : {}), ...FROM_CATALOG })}`}
                >
                  Abrir no estoque
                </Link>
              )}
            </div>
            {!productId && <Counts value={unit} />}
            {!productId && unit.pendingDoses > 0 && (
              <p className="flex items-start gap-2 rounded-lg bg-warning-soft p-3 text-sm text-warning">
                <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                {doses(unit.pendingDoses)} do saldo inicial ainda sem apresentação. Estão na unidade, mas só podem ser
                usadas depois do cadastro.
              </p>
            )}
            {!products.length && (
              <p className="text-sm text-muted-foreground">
                Sem saldo {productId ? "desta apresentação" : "com apresentação"}.
              </p>
            )}
            <ul className="space-y-3">
              {products.map((p) => (
                <li key={p.productId} className="space-y-2 border-t pt-3">
                  <p className="text-sm font-medium">
                    {p.tradeName} <span className="font-normal text-muted-foreground">· {p.manufacturer}</span>{" "}
                    {p.status === "inactive" && <InactiveTag />}
                  </p>
                  <Counts value={p} />
                  {p.lots && p.lots.length > 0 && (
                    <ul aria-label={`Lotes de ${p.tradeName}`} className="divide-y rounded-lg border text-sm">
                      {p.lots.map((lot) => (
                        <li
                          key={lot.lotId}
                          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2"
                        >
                          <Link
                            className={`font-medium text-link underline ${focusClass}`}
                            href={`/estoque/lotes?${new URLSearchParams({ vacina: detail.row.id, unidade: unit.unitId, ...FROM_CATALOG })}#${lot.lotId}`}
                          >
                            Lote {lot.lotNumber}
                          </Link>
                          <span className="flex items-center gap-1">
                            Vence em {day(lot.expiresOn)}
                            {ALERT_BANDS.includes(lot.band) && (
                              <Tag tone={lot.band === "expired" ? "danger" : "warning"} icon={TriangleAlert}>
                                {C.STOCK_EXPIRY_BAND_LABELS[lot.band]}
                              </Tag>
                            )}
                            {lot.recalled && <Tag tone="danger">Recolhido</Tag>}
                          </span>
                          <span className="tabular-nums">
                            {count.format(lot.available)} de {doses(lot.physical)} disponíveis
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- Comercial

function Commercial({ detail, unitId, mode, revision }: SectionProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const loaded = useSection(
    useCallback(() => api.commercial(detail.row.id, { unitId, mode }), [api, detail.row.id, unitId, mode]),
    revision,
  );
  if (loaded.error && !loaded.data) return <SupplyError error={loaded.error} reload={loaded.reload} />;
  if (!loaded.data) return <SectionLoading />;
  const { prices, packages, contracts, sources } = loaded.data;
  const ordered = [...prices].sort((a, b) => Number(b.unitId === unitId) - Number(a.unitId === unitId));
  const zone = (id: string) => session.units.find((u) => u.id === id)?.timezone ?? "America/Maceio";
  const update = mode === "management" && session.networkPermissions.includes("sales.prices.manage");
  return (
    <div className="space-y-6">
      <SupplyError error={loaded.error} reload={loaded.reload} />
      <Block title="Preço de venda">
        <p className="text-sm text-muted-foreground">{priceNote}</p>
        <ul className="space-y-3">
          {ordered.map((p) => (
            <li key={p.unitId} className="space-y-2 rounded-xl border p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">{p.unitName}</p>
                  <PriceText value={p.price} className="text-xl" />
                  {p.price.state === "set" && (
                    <p className="text-xs text-muted-foreground">
                      {C.CATALOG_PRICE_SOURCE_LABELS[p.price.source!]}
                      {p.price.validFrom && `, desde ${day(p.price.validFrom, zone(p.unitId))}`}
                    </p>
                  )}
                </div>
                {update && (
                  <Button asChild variant="outline" size="sm">
                    <Link
                      href={`/vendas/precos?${new URLSearchParams({ vacina: detail.row.id, unidade: p.unitId, ...FROM_CATALOG })}`}
                      aria-label={`Atualizar o preço em ${p.unitName}`}
                    >
                      <Tags aria-hidden="true" />
                      Atualizar preço
                    </Link>
                  </Button>
                )}
              </div>
              {p.olderThanNetwork && (
                <p className="text-sm text-warning">
                  O preço desta unidade é mais antigo que o último da rede. Confira se ainda vale.
                </p>
              )}
              {p.scheduled.map((s) => (
                <p key={`${s.source}:${s.validFrom}`} className="text-sm">
                  A partir de {day(s.validFrom, zone(p.unitId))}: <strong>{money(s.amount)}</strong> (
                  {C.CATALOG_PRICE_SOURCE_LABELS[s.source].toLowerCase()})
                </p>
              ))}
              {p.cost && (
                <dl className="grid grid-cols-2 gap-3 border-t pt-3 sm:grid-cols-3">
                  <Definition label="Custo médio por dose">
                    {p.cost.perDose
                      ? Number(p.cost.perDose).toLocaleString("pt-BR", {
                          style: "currency",
                          currency: "BRL",
                          maximumFractionDigits: 4,
                        })
                      : "Sem custo conhecido"}
                  </Definition>
                  <Definition label="Margem bruta">
                    {p.cost.grossMarginPercent === null
                      ? "Não calculada"
                      : `${p.cost.grossMarginPercent.toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`}
                  </Definition>
                  {p.cost.uncostedDoses > 0 && (
                    <Definition label="Fora da média">{doses(p.cost.uncostedDoses)} sem custo</Definition>
                  )}
                </dl>
              )}
            </li>
          ))}
        </ul>
        {sources.costs === "unavailable" && <PartNotice onRetry={loaded.reload}>O custo e a margem</PartNotice>}
        {ordered.some((p) => p.cost) && (
          <p className="text-xs text-muted-foreground">
            O custo é a média do CNPJ da unidade. A margem compara o preço com esse custo, sem impostos e outras
            despesas.
          </p>
        )}
      </Block>
      {sources.packages === "unavailable" && <PartNotice onRetry={loaded.reload}>Os pacotes</PartNotice>}
      {packages && (
        <Block title="Pacotes com esta vacina">
          {packages.length ? (
            <ul className="divide-y rounded-xl border">
              {packages.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-3 p-3 text-sm">
                  <Link href={`/pacotes/${p.id}`} className={`font-medium text-link underline ${focusClass}`}>
                    {p.name}
                  </Link>
                  <span className="tabular-nums">{doses(p.doses)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum pacote ativo usa esta vacina.</p>
          )}
        </Block>
      )}
      {sources.contracts === "unavailable" && <PartNotice onRetry={loaded.reload}>Os contratos</PartNotice>}
      {contracts && (
        <Block title="Contratos com empresas">
          {contracts.length ? (
            <ul className="divide-y rounded-xl border">
              {contracts.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm">
                  <span>
                    <span className="font-medium">{c.companyName}</span>
                    <span className="block text-xs text-muted-foreground">
                      Contrato {c.number} · {c.unitName} · {c.endsOn ? `até ${day(c.endsOn)}` : "sem data de fim"}
                    </span>
                  </span>
                  <strong className="tabular-nums">{money(c.amount)}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">Nenhum contrato em vigor tem preço para esta vacina.</p>
          )}
        </Block>
      )}
    </div>
  );
}

/** Uma parte da aba não respondeu: o resto continua na tela e nada vira "nenhum". */
function PartNotice({ children, onRetry }: { children: ReactNode; onRetry: () => void }) {
  return (
    <p
      role="status"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-warning-soft px-4 py-2 text-sm text-warning"
    >
      <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
      <span className="min-w-0 flex-1">{children} não responderam agora.</span>
      <button type="button" className={`min-h-8 font-semibold underline ${focusClass}`} onClick={onRetry}>
        Tentar de novo
      </button>
    </p>
  );
}

// ---------------------------------------------------------------- Integrações

function Integrations({ detail, productId, unitId, mode, revision, onRequest, onSection }: SectionProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const manage = useManage(mode);
  const loaded = useSection(
    useCallback(() => api.integrations(detail.row.id, { unitId, mode }), [api, detail.row.id, unitId, mode]),
    revision,
  );
  const timeZone = session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio";
  if (loaded.error && !loaded.data) return <SupplyError error={loaded.error} reload={loaded.reload} />;
  if (!loaded.data) return <SectionLoading />;
  const { sipni, cardGroup, alsoCovers, deliveries, sources } = loaded.data;
  const issues = [...(detail.row.management?.registrationIssues ?? []), ...loaded.data.issues];
  const fix = (i: (typeof issues)[number]): { label: string; run: () => void } => {
    if (i.code === "no_presentation")
      return { label: "Cadastrar", run: () => onRequest({ kind: "product", vaccineId: detail.row.id }) };
    if (i.code === "presentations_inactive") return { label: "Ver apresentações", run: () => onSection("geral") };
    if (i.code === "ncm_missing")
      return { label: "Corrigir", run: () => onRequest({ kind: "product", id: i.productId!, focus: "fiscal" }) };
    return {
      label: "Corrigir",
      run: () =>
        onRequest(
          i.productId
            ? { kind: "product", id: i.productId, focus: "datasus" }
            : { kind: "vaccine", id: detail.row.id, focus: "datasus" },
        ),
    };
  };
  const products = loaded.data.products.filter((p) => !productId || p.id === productId);
  const coded = (v: { code: string; name: string | null } | null) =>
    v ? `${v.code}${v.name ? ` · ${v.name}` : ""}` : "Não informado";
  return (
    <div className="space-y-6">
      <SupplyError error={loaded.error} reload={loaded.reload} />
      <Block title="O que falta no cadastro">
        {issues.length ? (
          <ul className="space-y-2">
            {issues.map((i) => (
              <li
                key={`${i.code}:${i.productId}`}
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-warning-soft p-3 text-sm text-warning"
              >
                <span className="flex items-center gap-2">
                  <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
                  {C.CATALOG_ISSUE_LABELS[i.code]}
                  {i.productName && ` em ${i.productName}`}
                  {i.count && ` (${i.count})`}
                </span>
                {i.code === "delivery_failed" ? (
                  <DeliveriesLink />
                ) : (
                  manage &&
                  (i.code !== "no_presentation" || detail.row.status === "active") && (
                    <Button variant="outline" size="sm" onClick={fix(i).run}>
                      {fix(i).label}
                    </Button>
                  )
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Tag tone="success" icon={BadgeCheck}>
            Nada falta no cadastro nem nos códigos do envio
          </Tag>
        )}
        <p className="text-xs text-muted-foreground">
          Código preenchido não prova envio aceito. O resultado dos envios aparece abaixo.
        </p>
      </Block>
      <Block title="Códigos do envio">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Definition label="SI-PNI da vacina">{coded(sipni)}</Definition>
          <Definition label="Linha principal no cartão">
            {cardGroup ? C.VACCINE_CARD_GROUP_LABELS[cardGroup] : "Outras vacinas"}
          </Definition>
          <Definition label="Também conta para">
            {alsoCovers.length
              ? alsoCovers.map((g) => C.VACCINE_CARD_GROUP_LABELS[g]).join(", ")
              : "Nenhuma outra linha"}
          </Definition>
        </dl>
        <ul className="divide-y rounded-xl border empty:hidden">
          {products.map((p) => (
            <li key={p.id} className="space-y-2 p-3">
              <p className="text-sm font-medium">
                {p.tradeName} {p.status === "inactive" && <InactiveTag />}
              </p>
              <dl className="grid gap-3 sm:grid-cols-2">
                <Definition label="SI-PNI que vale no envio">
                  {coded(p.sipni)}
                  {p.sipni?.inherited && <span className="font-normal text-muted-foreground"> (da vacina)</span>}
                </Definition>
                <Definition label="Fabricante na RNDS">{coded(p.manufacturer)}</Definition>
              </dl>
            </li>
          ))}
        </ul>
      </Block>
      <Block title="Envios das doses aplicadas" action={deliveries && <DeliveriesLink />}>
        {sources.deliveries === "unavailable" && <SourceNotice sources={sources} onRetry={loaded.reload} />}
        {sources.deliveries === "restricted" && (
          <p className="text-sm text-muted-foreground">Seu papel não permite ver os envios.</p>
        )}
        {deliveries && (
          <>
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {C.OFFICIAL_RECORD_STATUSES.map((status) => (
                <div key={status} className="rounded-lg bg-muted px-2 py-1.5">
                  <dt className="text-xs">{C.OFFICIAL_RECORD_STATUS_LABELS[status]}</dt>
                  <dd className="font-semibold tabular-nums">{count.format(deliveries.counts[status])}</dd>
                </div>
              ))}
            </dl>
            <p className="text-sm text-muted-foreground">
              {deliveries.lastConfirmedAt
                ? `Último envio aceito em ${moment(deliveries.lastConfirmedAt, timeZone)}.`
                : "Nenhum envio aceito até agora."}
              {deliveries.lastError &&
                ` Último erro em ${moment(deliveries.lastError.at, timeZone)}${deliveries.lastError.code ? ` (${deliveries.lastError.code})` : ""}.`}
            </p>
            <p className="text-xs text-muted-foreground">
              Números das unidades que você acessa, sem dados de pacientes. Abrir esta ficha não envia nada.
            </p>
          </>
        )}
      </Block>
    </div>
  );
}
function DeliveriesLink() {
  const { permissions } = useSession();
  if (!permissions.includes("applications.read")) return null;
  return (
    <Link
      href="/aplicacoes/envios"
      className={`inline-flex min-h-8 items-center text-sm text-link underline ${focusClass}`}
    >
      Abrir os envios
    </Link>
  );
}

// ---------------------------------------------------------------- Histórico

/** Identificadores internos não dizem nada a quem lê o histórico. */
const HIDDEN_FIELDS = new Set(["vaccineId", "productId", "sha256"]);
function History({ detail, unitId }: SectionProps) {
  const api = useCatalogWorkspace();
  const session = useSession();
  const timeZone = session.units.find((u) => u.id === unitId)?.timezone ?? "America/Maceio";
  const list = useCursor(
    useCallback((cursor?: string) => api.history(detail.row.id, { cursor, limit: 20 }), [api, detail.row.id]),
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Alterações registradas na auditoria, da mais nova para a mais antiga. Antes do primeiro registro não há
        histórico.
      </p>
      <SupplyError error={list.error} reload={list.reload} />
      {list.busy && !list.items.length && <SectionLoading />}
      {!list.busy && !list.error && !list.items.length && <Empty title="Nenhuma alteração registrada" />}
      <ol className="space-y-3">
        {list.items.map((entry) => {
          const fields = entry.changes.filter((c) => !HIDDEN_FIELDS.has(c.field));
          const values = (key: "before" | "after") => Object.fromEntries(fields.map((c) => [c.field, c[key]]));
          const rows = describeChanges(
            // Num cadastro novo não há valor anterior: mostra só o que entrou.
            fields.some((c) => c.before !== null)
              ? { before: values("before"), after: values("after") }
              : values("after"),
            { units: session.units, catalog: true },
          );
          return (
            <li key={entry.id} className="space-y-2 rounded-xl border p-3 text-sm">
              <p className="font-medium">
                {C.AUDIT_ACTION_LABELS[entry.action]}
                {entry.entityLabel && entry.entityLabel !== detail.row.name && ` · ${entry.entityLabel}`}
              </p>
              <p className="text-xs text-muted-foreground">
                <time dateTime={entry.occurredAt}>{moment(entry.occurredAt, timeZone)}</time> ·{" "}
                {entry.actorName ?? "Sistema"}
                {entry.unitName && ` · ${entry.unitName}`}
              </p>
              {rows.length > 0 && (
                <dl className="grid gap-2 sm:grid-cols-2">
                  {rows.map((r) => (
                    <div key={r.label} className="min-w-0">
                      <dt className="text-xs text-muted-foreground">{r.label}</dt>
                      <dd className="break-words">{r.value}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </li>
          );
        })}
      </ol>
      {list.next && (
        <Button variant="outline" loading={list.busy} onClick={list.more}>
          Ver mais alterações
        </Button>
      )}
    </div>
  );
}
