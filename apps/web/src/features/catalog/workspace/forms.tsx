"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { useController, useFieldArray, useFormContext, useWatch } from "react-hook-form";
import type { z } from "zod";
import { ExternalLink, Plus, Trash2, TriangleAlert } from "lucide-react";
import { FormField } from "@/components/ds/form-field";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { AlsoCoversField, CardGroupField, formatAnvisa, volumeHelp, volumeLabel } from "@/features/catalog/catalog";
import { RndsCodeField } from "@/features/catalog/rnds-codes";
import { TaxFields, taxDefaults } from "@/features/catalog/tax-fields";
import {
  allPages,
  Field,
  lockedMessage,
  Modal,
  Notice,
  selectClass,
  SupplyError,
  SupplyForm,
  useDebounced,
  useLoad,
  useSupplies,
} from "@/features/purchases/shared";
import { focusClass, ProductPicture } from "./common";
import { useCatalogWorkspace } from "./hooks";

// ---------------------------------------------------------------- janela que não perde o que foi digitado

interface Guard {
  report: (dirty: boolean) => void;
  /** Segue para outro lugar ou recarrega: com alteração pendente, só depois que a pessoa confirma. */
  leave: (action: () => void) => void;
}
const GuardContext = createContext<Guard>({ report: () => {}, leave: (action) => action() });
/** Dentro de um formulário: avisa a janela que há alteração sem salvar. */
function TrackChanges({ also = false }: { also?: boolean }) {
  const { report } = useContext(GuardContext);
  const { isDirty } = useFormContext().formState;
  const dirty = isDirty || also;
  useEffect(() => report(dirty), [dirty, report]);
  return null;
}
/** O formulário da janela: avisa o que mudou, e "Recarregar" também pergunta antes de descartar. */
function GuardedForm<S extends z.ZodType>({
  onReload,
  pending,
  children,
  ...props
}: React.ComponentProps<typeof SupplyForm<S>> & {
  /** Alteração que fica fora dos campos, como o arquivo escolhido. */
  pending?: boolean;
}) {
  const { leave } = useContext(GuardContext);
  return (
    <SupplyForm {...props} onReload={onReload && (() => leave(onReload))}>
      <TrackChanges also={pending} />
      {children}
    </SupplyForm>
  );
}
/** Fechar, recarregar, abrir outro cadastro, trocar de unidade ou sair com alteração pendente pede a decisão da pessoa. */
export function GuardedModal({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const dirty = useRef(false);
  const [asking, setAsking] = useState<{ action: () => void } | null>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  const guard = useMemo<Guard>(
    () => ({
      report: (value) => {
        dirty.current = value;
      },
      leave: (action) => (dirty.current ? setAsking({ action }) : action()),
    }),
    [],
  );
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (dirty.current) event.preventDefault();
    };
    const unit = (event: Event) => {
      if (!dirty.current) return;
      event.preventDefault();
      setAsking({ action: () => close.current() });
    };
    window.addEventListener("beforeunload", unload);
    window.addEventListener("unit-will-change", unit);
    return () => {
      window.removeEventListener("beforeunload", unload);
      window.removeEventListener("unit-will-change", unit);
    };
  }, []);
  return (
    <GuardContext.Provider value={guard}>
      <Modal title={title} description={description} onClose={() => guard.leave(onClose)}>
        {children}
      </Modal>
      {asking && (
        <Dialog open onOpenChange={(open) => !open && setAsking(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogTitle>Descartar as alterações?</DialogTitle>
            <DialogDescription>Há alterações que ainda não foram salvas neste cadastro.</DialogDescription>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => {
                  setAsking(null);
                  asking.action();
                }}
              >
                Descartar alterações
              </Button>
              <Button autoFocus onClick={() => setAsking(null)}>
                Continuar editando
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </GuardContext.Provider>
  );
}

/** A parte do formulário que a pessoa pediu ("Corrigir"): a tela rola até ela e o primeiro campo recebe o foco. */
function useArrival<T extends HTMLElement>(wanted: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => {
    if (!wanted) return;
    // Depois do foco inicial da janela, que vai para o primeiro campo de todos.
    const frame = requestAnimationFrame(() => {
      ref.current?.scrollIntoView?.({ block: "start" });
      ref.current
        ?.querySelector<HTMLElement>(
          "input:not(:disabled), select:not(:disabled), textarea:not(:disabled), button[role=combobox]:not(:disabled)",
        )
        ?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [wanted]);
  return ref;
}
export type FormGroupKey = "identificacao" | "embalagem" | "datasus" | "cartao";
function Group({
  id,
  title,
  focus,
  children,
}: {
  id: FormGroupKey;
  title: string;
  focus?: FormGroupKey | "fiscal";
  children: ReactNode;
}) {
  const ref = useArrival<HTMLFieldSetElement>(focus === id);
  return (
    <fieldset ref={ref} className="min-w-0 space-y-4 rounded-lg border p-4">
      <legend className="px-2 font-medium">{title}</legend>
      {children}
    </fieldset>
  );
}
const required = <p className="text-xs text-muted-foreground">Os campos marcados com * são obrigatórios.</p>;

// ---------------------------------------------------------------- cadastros parecidos

/** Avisa antes de criar um cadastro repetido e abre o que já existe. Semelhança não é prova: a pessoa decide. */
function SimilarRecords({
  kind,
  vaccineId,
  excludeId,
  onOpen,
}: {
  kind: "vaccine" | "product";
  vaccineId?: string;
  excludeId?: string;
  onOpen: (item: C.CatalogSimilar["items"][number]) => void;
}) {
  const api = useCatalogWorkspace();
  const { leave } = useContext(GuardContext);
  const { control } = useFormContext();
  const values = useWatch({ control }) as Record<string, string | undefined>;
  const text = (key: string) => String(values[key] ?? "").trim();
  const query: C.CatalogSimilarQuery =
    kind === "vaccine"
      ? { name: text("name").length >= 3 ? text("name") : undefined, abbreviation: text("abbreviation") || undefined }
      : {
          tradeName: text("tradeName").length >= 3 ? text("tradeName") : undefined,
          manufacturer: text("manufacturer") || undefined,
          gtin: text("gtin").length >= 8 ? text("gtin") : undefined,
          anvisaRegistration:
            text("anvisaRegistration").replace(/\D/g, "").length === 13 ? text("anvisaRegistration") : undefined,
        };
  const ready = !!(query.name || query.abbreviation || query.tradeName || query.gtin || query.anvisaRegistration);
  const wanted = useDebounced(
    ready
      ? JSON.stringify({ ...query, vaccineId: kind === "product" ? vaccineId || undefined : undefined, excludeId })
      : "",
    400,
  );
  const { data } = useLoad(
    useCallback(
      async () => (wanted ? (await api.similar(JSON.parse(wanted) as C.CatalogSimilarQuery)).items : []),
      [api, wanted],
    ),
  );
  const items = (data ?? []).filter((i) => i.kind === kind);
  return (
    <div role="status">
      {items.length > 0 && (
        <div className="rounded-lg border border-warning/40 bg-warning-soft p-3 text-sm text-warning">
          <p className="flex items-center gap-2 font-medium">
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
            Já existe cadastro parecido. Confira antes de salvar.
          </p>
          <ul className="mt-2 space-y-1">
            {items.map((item) => (
              <li key={`${item.kind}:${item.id}`} className="flex flex-wrap items-center justify-between gap-2">
                <span>
                  {item.label}
                  {item.status === "inactive" ? " (desativada)" : ""} · {C.CATALOG_SIMILAR_REASON_LABELS[item.reason]}
                </span>
                <button
                  type="button"
                  className={`min-h-8 font-semibold underline ${focusClass}`}
                  onClick={() => leave(() => onOpen(item))}
                >
                  Abrir este cadastro
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ImmunizerField() {
  const { control } = useFormContext();
  return (
    <FormField
      control={control}
      name="immunizerType"
      label="Tipo de imunizante"
      help="Informe pela bula. Sem confirmação, deixe “Não informado”."
    >
      {(field, a11y) => (
        <select
          {...field}
          {...a11y}
          value={field.value ?? ""}
          className={selectClass}
          onChange={(event) => field.onChange(event.target.value || null)}
        >
          <option value="">Não informado</option>
          {Object.entries(C.IMMUNIZER_TYPE_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
/** Só os campos que mudaram vão na edição: o que a tela não mostra fica como está. */
function changed<T extends object>(next: T, old: object): Partial<T> {
  const same = (a: unknown, b: unknown) =>
    Array.isArray(a) && Array.isArray(b) ? [...a].sort().join() === [...b].sort().join() : a === b;
  return Object.fromEntries(
    Object.entries(next).filter(([key, value]) => !same(value ?? null, (old as Record<string, unknown>)[key] ?? null)),
  ) as Partial<T>;
}

// ---------------------------------------------------------------- vacina e apresentação

export type SavedRecord = { vaccineId: string; productId?: string };
interface RecordFormProps {
  onSaved: (record: SavedRecord, message: string) => void;
  onOpenExisting: (record: SavedRecord) => void;
  focus?: FormGroupKey | "fiscal";
}
const openItem = (open: RecordFormProps["onOpenExisting"]) => (item: C.CatalogSimilar["items"][number]) =>
  open({ vaccineId: item.vaccineId, productId: item.kind === "product" ? item.id : undefined });

/** Vacina nova ou existente. Na edição, o cadastro é lido ao abrir, com a versão que vale agora. */
export function VaccineDialog({ id, onClose, ...props }: RecordFormProps & { id?: string; onClose: () => void }) {
  const { catalog } = useSupplies();
  const record = useLoad(useCallback(async () => (id ? catalog.getVaccine(id) : null), [catalog, id]));
  return (
    <GuardedModal
      title={id ? "Editar vacina" : "Nova vacina"}
      description={
        id
          ? "As mudanças valem para toda a rede."
          : "O cadastro vale para toda a rede. Depois, inclua as apresentações."
      }
      onClose={onClose}
    >
      <SupplyError error={record.error} reload={record.reload} />
      {record.loading && <Loading />}
      {!record.loading && record.data !== undefined && (
        <VaccineFields
          key={record.data?.version ?? "new"}
          vaccine={record.data ?? undefined}
          onReload={id ? record.reload : undefined}
          {...props}
        />
      )}
    </GuardedModal>
  );
}
const Loading = () => (
  <p role="status" className="text-sm text-muted-foreground">
    Carregando o cadastro…
  </p>
);
function VaccineFields({
  vaccine,
  onSaved,
  onOpenExisting,
  onReload,
  focus,
}: RecordFormProps & { vaccine?: C.Vaccine; onReload?: () => void }) {
  const { catalog } = useSupplies();
  return (
    <GuardedForm
      preventUnchanged={!!vaccine}
      schema={C.VaccineCreateRequestSchema}
      defaults={
        vaccine ?? {
          name: "",
          abbreviation: "",
          route: "intramuscular",
          cardGroup: null,
          alsoCovers: [],
          sipniCode: null,
          immunizerType: null,
        }
      }
      label={vaccine ? "Salvar alterações" : "Cadastrar vacina"}
      onReload={onReload}
      onSave={async (data) => {
        const saved = vaccine
          ? await catalog.updateVaccine(vaccine.id, { ...changed(data, vaccine), version: vaccine.version })
          : await catalog.createVaccine(data);
        onSaved({ vaccineId: saved.id }, vaccine ? "Vacina atualizada." : "Vacina cadastrada.");
      }}
    >
      {required}
      <Group id="identificacao" title="Identificação" focus={focus}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field name="name" label="Nome da vacina *" required />
          </div>
          <Field name="abbreviation" label="Sigla" help="Como está na bula: dTpa e DTPa são vacinas diferentes." />
          <Field name="route" label="Via de administração *" options={C.VACCINE_ROUTE_LABELS} required />
          <ImmunizerField />
        </div>
        <SimilarRecords kind="vaccine" excludeId={vaccine?.id} onOpen={openItem(onOpenExisting)} />
      </Group>
      <Group id="cartao" title="Cartão de vacinas" focus={focus}>
        <CardGroupField />
        <AlsoCoversField />
      </Group>
      <Group id="datasus" title="DataSUS" focus={focus}>
        <RndsCodeField name="sipniCode" label="Código no SI-PNI (RNDS)" />
      </Group>
    </GuardedForm>
  );
}

export function ProductDialog({
  id,
  vaccineId,
  onClose,
  ...props
}: RecordFormProps & { id?: string; vaccineId?: string; onClose: () => void }) {
  const { catalog } = useSupplies();
  const loaded = useLoad(
    useCallback(async () => {
      const product = id ? await catalog.getProduct(id) : null;
      const vaccines = product
        ? [{ id: product.vaccineId, name: product.vaccineName }]
        : vaccineId
          ? [await catalog.getVaccine(vaccineId)]
          : await allPages((cursor) => catalog.listVaccines({ status: "active", cursor, limit: 100 }));
      return { product, vaccines };
    }, [catalog, id, vaccineId]),
  );
  return (
    <GuardedModal
      title={id ? "Editar apresentação" : "Nova apresentação"}
      description={
        id
          ? "As mudanças valem para toda a rede."
          : "Marca, fabricante e embalagem da vacina. O cadastro vale para toda a rede."
      }
      onClose={onClose}
    >
      <SupplyError error={loaded.error} reload={loaded.reload} />
      {loaded.loading && <Loading />}
      {!loaded.loading && loaded.data && (
        <ProductFields
          key={loaded.data.product?.version ?? "new"}
          product={loaded.data.product ?? undefined}
          vaccines={loaded.data.vaccines}
          vaccineId={vaccineId}
          onReload={id ? loaded.reload : undefined}
          {...props}
        />
      )}
    </GuardedModal>
  );
}
function ProductSimilar({ excludeId, onOpen }: { excludeId?: string; onOpen: RecordFormProps["onOpenExisting"] }) {
  const { control } = useFormContext();
  const vaccineId = useWatch({ control, name: "vaccineId" }) as string;
  return <SimilarRecords kind="product" vaccineId={vaccineId} excludeId={excludeId} onOpen={openItem(onOpen)} />;
}
function ProductFields({
  product,
  vaccines,
  vaccineId,
  onSaved,
  onOpenExisting,
  onReload,
  focus,
}: RecordFormProps & {
  product?: C.VaccineProduct;
  vaccines: readonly Pick<C.Vaccine, "id" | "name">[];
  vaccineId?: string;
  onReload?: () => void;
}) {
  const { catalog } = useSupplies();
  const id = product?.id;
  const loadHint = useCallback(() => catalog.productNoteHint(id!), [catalog, id]);
  const fiscal = useArrival<HTMLDivElement>(focus === "fiscal");
  return (
    <GuardedForm
      preventUnchanged={!!product}
      schema={C.VaccineProductCreateRequestSchema}
      defaults={
        (product && { ...product, ...taxDefaults(product) }) ?? {
          vaccineId: vaccineId ?? "",
          ...taxDefaults(),
          sipniCode: null,
          rndsManufacturerCode: null,
          manufacturer: "",
          tradeName: "",
          anvisaRegistration: "",
          gtin: "",
          dosesPerVial: 1,
          vialsPerPack: 1,
          openVialHours: null,
          volumeMl: null,
          storageMinC: 2,
          storageMaxC: 8,
        }
      }
      label={product ? "Salvar alterações" : "Cadastrar apresentação"}
      onReload={onReload}
      onSave={async ({ vaccineId: _vaccineId, ...data }) => {
        const saved = product
          ? await catalog.updateProduct(product.id, { ...changed(data, product), version: product.version })
          : await catalog.createProduct({ vaccineId: _vaccineId, ...data });
        onSaved(
          { vaccineId: saved.vaccineId, productId: saved.id },
          product ? "Apresentação atualizada." : "Apresentação cadastrada.",
        );
      }}
    >
      {required}
      {product?.locked && <Notice>{lockedMessage}</Notice>}
      <Group id="identificacao" title="Identificação" focus={focus}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field
              name="vaccineId"
              label="Vacina *"
              disabled={!!product || !!vaccineId}
              options={Object.fromEntries(vaccines.map((v) => [v.id, v.name]))}
              required
            />
          </div>
          <Field name="tradeName" label="Nome comercial *" required />
          <Field name="manufacturer" label="Fabricante *" required />
          <Field
            name="anvisaRegistration"
            label="Registro ANVISA *"
            format={formatAnvisa}
            help="13 dígitos: 1.2345.6789.012-3"
            required
          />
          <Field name="gtin" label="GTIN" help="8, 12, 13 ou 14 dígitos, com dígito verificador." />
        </div>
        <ProductSimilar excludeId={product?.id} onOpen={onOpenExisting} />
      </Group>
      <Group id="embalagem" title="Embalagem e conservação" focus={focus}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="dosesPerVial" label="Doses por frasco *" type="number" disabled={product?.locked} required />
          <Field
            name="vialsPerPack"
            label="Frascos por embalagem *"
            type="number"
            disabled={product?.locked}
            required
          />
          <Field
            name="openVialHours"
            label="Validade depois de aberto (horas)"
            type="number"
            disabled={product?.locked}
            help="Obrigatória quando houver mais de uma dose por frasco."
          />
          <Field name="volumeMl" label={volumeLabel} type="number" help={volumeHelp} />
          <Field
            name="storageMinC"
            label="Conservação mínima (°C) *"
            type="number"
            disabled={product?.locked}
            required
          />
          <Field
            name="storageMaxC"
            label="Conservação máxima (°C) *"
            type="number"
            disabled={product?.locked}
            required
          />
        </div>
      </Group>
      <Group id="datasus" title="DataSUS" focus={focus}>
        <RndsCodeField
          name="sipniCode"
          label="Código no SI-PNI desta apresentação"
          help="Use quando a apresentação tem código próprio, como hepatite A infantil ou adulto, VSR com ou sem adjuvante e nirsevimabe 0,5 ou 1,0 ml. Sem ele, vale o da vacina."
        />
        <RndsCodeField
          name="rndsManufacturerCode"
          label="Fabricante na RNDS"
          help="Escolha o detentor do registro no Brasil ou a fábrica da bula"
        />
      </Group>
      <div ref={fiscal}>
        <TaxFields loadHint={product && loadHint} />
      </div>
    </GuardedForm>
  );
}

// ---------------------------------------------------------------- nomes alternativos

export function AliasesDialog({
  detail,
  onSaved,
  onReload,
  onClose,
}: {
  detail: C.CatalogVaccineDetail;
  onSaved: (message: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  return (
    <GuardedModal
      title="Nomes alternativos"
      description={`Outros nomes que a busca aceita para ${detail.row.name}. O nome oficial não muda.`}
      onClose={onClose}
    >
      <GuardedForm
        preventUnchanged
        schema={C.CatalogAliasesUpdateRequestSchema}
        defaults={{ version: detail.row.version, aliases: detail.aliases.map(({ alias, kind }) => ({ alias, kind })) }}
        onReload={onReload}
        onSave={async (input) => {
          await api.updateAliases(detail.row.id, input);
          onSaved("Nomes alternativos atualizados.");
        }}
      >
        <AliasRows />
      </GuardedForm>
    </GuardedModal>
  );
}
function AliasRows() {
  const { control } = useFormContext();
  const { fields, append, remove } = useFieldArray({ control, name: "aliases" });
  return (
    <div className="space-y-3">
      {!fields.length && <p className="text-sm text-muted-foreground">Nenhum nome alternativo cadastrado.</p>}
      <ul className="space-y-3">
        {fields.map((field, index) => (
          <li
            key={field.id}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3 sm:grid-cols-[minmax(0,1fr)_12rem_auto]"
          >
            <Field name={`aliases.${index}.alias`} label={`Nome ${index + 1}`} required />
            <div className="col-start-1 sm:col-start-auto">
              <Field name={`aliases.${index}.kind`} label="Tipo" options={C.CATALOG_ALIAS_KIND_LABELS} required />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="row-start-1 sm:row-start-auto"
              aria-label={`Tirar o nome ${index + 1}`}
              onClick={() => remove(index)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="outline"
        disabled={fields.length >= C.CATALOG_ALIASES_MAX}
        onClick={() => append({ alias: "", kind: "popular" })}
      >
        <Plus aria-hidden="true" />
        Incluir nome
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------- foto e bula

export function ImageDialog({
  product,
  onSaved,
  onReload,
  onClose,
}: {
  product: C.CatalogProductCard;
  onSaved: (message: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  const [file, setFile] = useState<{ blob: File; url: string } | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(
    () => () => {
      if (file) URL.revokeObjectURL(file.url);
    },
    [file],
  );
  function choose(next: File | undefined) {
    setProblem("");
    if (!next) return setFile(null);
    if (!(C.CATALOG_IMAGE_TYPES as readonly string[]).includes(next.type)) {
      setFile(null);
      return setProblem("Use uma imagem PNG, JPEG ou WebP.");
    }
    if (next.size > C.CATALOG_IMAGE_MAX_BYTES) {
      setFile(null);
      return setProblem("A imagem passa de 500 KB. Diminua o arquivo e escolha de novo.");
    }
    setFile({ blob: next, url: URL.createObjectURL(next) });
  }
  return (
    <GuardedModal
      title="Foto da apresentação"
      description={`${product.tradeName} · ${product.manufacturer}. Confira se a foto é desta apresentação.`}
      onClose={onClose}
    >
      <GuardedForm
        schema={C.CatalogImageQuerySchema}
        // A autorização é da foto nova: a da anterior não vale para ela.
        defaults={{ rights: "", seen: product.image?.updated.at }}
        label="Salvar a foto"
        disabled={!file}
        pending={!!file}
        onReload={onReload}
        onSave={async (input) => {
          await api.uploadImage(product.id, file!.blob, input);
          onSaved("Foto atualizada.");
        }}
      >
        <div className="flex flex-wrap items-center gap-4">
          <ProductPicture url={file?.url ?? product.image?.url ?? null} className="size-28" />
          <div className="min-w-0 flex-1 space-y-2">
            <label className="block text-sm font-medium" htmlFor="catalog-image">
              Arquivo da foto
            </label>
            <input
              id="catalog-image"
              type="file"
              accept={C.CATALOG_IMAGE_TYPES.join(",")}
              aria-describedby="catalog-image-help"
              className="block w-full text-sm file:mr-3 file:min-h-10 file:rounded-md file:border file:bg-background file:px-3"
              onChange={(event) => choose(event.target.files?.[0])}
            />
            <p id="catalog-image-help" className="text-sm text-muted-foreground">
              PNG, JPEG ou WebP, até 500 KB.
            </p>
            {problem && (
              <p role="alert" className="text-sm text-danger">
                {problem}
              </p>
            )}
          </div>
        </div>
        <Field name="rights" label="Autorização de uso *" options={C.CATALOG_IMAGE_RIGHTS_LABELS} required />
      </GuardedForm>
    </GuardedModal>
  );
}

function LeafletCheck() {
  const { control, setValue } = useFormContext();
  const url = String(useWatch({ control, name: "url" }) ?? "").trim();
  const valid = C.HttpsLinkSchema.safeParse(url).success;
  const {
    field: { ref, value, onBlur, onChange },
    fieldState,
  } = useController({ control, name: "confirmed" });
  // A confirmação é do link que estava escrito: com outro link, a pessoa confere de novo.
  const checked = useRef(url);
  useEffect(() => {
    if (checked.current === url) return;
    checked.current = url;
    setValue("confirmed", false, { shouldDirty: true });
  }, [url, setValue]);
  return (
    <div className="space-y-3">
      <Button asChild={valid} type="button" variant="outline" disabled={!valid}>
        {valid ? (
          <a href={url} target="_blank" rel="noopener noreferrer">
            <ExternalLink aria-hidden="true" />
            Abrir o link em outra aba
          </a>
        ) : (
          <span>Abrir o link em outra aba</span>
        )}
      </Button>
      <label className="flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          ref={ref}
          className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
          checked={!!value}
          aria-invalid={!!fieldState.error}
          onBlur={onBlur}
          onChange={(event) => onChange(event.target.checked)}
        />
        Abri o link e confirmo que é a bula desta apresentação.
      </label>
      {fieldState.error && (
        <p role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </div>
  );
}
export function LeafletDialog({
  product,
  today,
  onSaved,
  onReload,
  onClose,
}: {
  product: C.CatalogProductCard;
  today: string;
  onSaved: (message: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  return (
    <GuardedModal
      title="Bula da apresentação"
      description={`${product.tradeName} · ${product.manufacturer}. Use o link do fabricante ou da ANVISA.`}
      onClose={onClose}
    >
      <GuardedForm
        schema={C.CatalogLeafletRequestSchema}
        defaults={{
          url: product.leaflet?.url ?? "",
          edition: product.leaflet?.edition ?? "",
          documentDate: product.leaflet?.documentDate ?? "",
          confirmed: false,
          seen: product.leaflet?.verified.at ?? null,
        }}
        label="Salvar a bula"
        onReload={onReload}
        onSave={async (input) => {
          await api.saveLeaflet(product.id, input);
          onSaved("Bula registrada.");
        }}
      >
        <Field name="url" label="Link da bula *" help="Precisa começar com https://" required />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="edition" label="Versão do documento" />
          <Field name="documentDate" label="Data do documento" type="date" max={today} />
        </div>
        <LeafletCheck />
      </GuardedForm>
    </GuardedModal>
  );
}

// ---------------------------------------------------------------- ficha clínica

const CLINICAL_HELP: Partial<Record<C.CatalogClinicalField, string>> = {
  indications: "Copie ou resuma da fonte técnica. O CRM não sugere conteúdo clínico.",
};
/** O rascunho da ficha clínica: novo, ou uma revisão da que está publicada. */
export function ClinicalDialog({
  detail,
  sheet,
  base,
  productId,
  today,
  onSaved,
  onReload,
  onClose,
}: {
  detail: C.CatalogVaccineDetail;
  /** O rascunho em edição. */
  sheet?: C.CatalogClinicalSheet;
  /** A publicada que serve de ponto de partida. */
  base?: C.CatalogClinicalSheet;
  productId?: string;
  today: string;
  onSaved: (message: string) => void;
  onReload: () => void;
  onClose: () => void;
}) {
  const api = useCatalogWorkspace();
  const from = sheet ?? base;
  const fields = {
    ...Object.fromEntries(C.CATALOG_CLINICAL_FIELDS.map((f) => [f, from?.content[f] ?? ""])),
    sourceTitle: from?.source.title ?? "",
    sourceEdition: from?.source.edition ?? "",
    sourceDate: from?.source.date ?? "",
    sourceUrl: from?.source.url ?? "",
  };
  const inputs = (
    <>
      {C.CATALOG_CLINICAL_FIELDS.map((f) => (
        <Field key={f} name={f} label={C.CATALOG_CLINICAL_FIELD_LABELS[f]} type="textarea" help={CLINICAL_HELP[f]} />
      ))}
      <fieldset className="min-w-0 space-y-4 rounded-lg border p-4">
        <legend className="px-2 font-medium">Fonte técnica</legend>
        <p className="text-sm text-muted-foreground">
          A fonte e a data são obrigatórias para enviar à revisão do responsável técnico.
        </p>
        <Field
          name="sourceTitle"
          label="Fonte"
          help="Por exemplo, a bula do fabricante ou o calendário de uma sociedade."
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="sourceEdition" label="Versão ou edição" />
          <Field name="sourceDate" label="Data da fonte" type="date" max={today} />
        </div>
        <Field name="sourceUrl" label="Link da fonte" help="Precisa começar com https://" />
      </fieldset>
    </>
  );
  return (
    <GuardedModal
      title={sheet ? "Editar rascunho da ficha clínica" : base ? "Nova revisão da ficha clínica" : "Nova ficha clínica"}
      description="O rascunho não aparece no Atendimento. Só o responsável técnico publica."
      onClose={onClose}
    >
      {sheet ? (
        <GuardedForm
          preventUnchanged
          schema={C.CatalogClinicalUpdateRequestSchema}
          defaults={{ version: sheet.version, ...fields }}
          label="Salvar rascunho"
          onReload={onReload}
          onSave={async (input) => {
            await api.updateSheet(sheet.id, input);
            onSaved("Rascunho salvo.");
          }}
        >
          {inputs}
        </GuardedForm>
      ) : (
        <GuardedForm
          schema={C.CatalogClinicalCreateRequestSchema}
          defaults={{ productId: base ? base.productId : (productId ?? null), ...fields }}
          label="Salvar rascunho"
          onReload={onReload}
          onSave={async (input) => {
            await api.createSheet(detail.row.id, input);
            onSaved("Rascunho criado.");
          }}
        >
          {!base && <SheetScope products={detail.products} />}
          {inputs}
        </GuardedForm>
      )}
    </GuardedModal>
  );
}
function SheetScope({ products }: { products: C.CatalogProductCard[] }) {
  const { control } = useFormContext();
  return (
    <FormField control={control} name="productId" label="Esta ficha vale para">
      {(field, a11y) => (
        <select
          {...field}
          {...a11y}
          value={field.value ?? ""}
          className={selectClass}
          onChange={(event) => field.onChange(event.target.value || null)}
        >
          <option value="">A vacina, em todas as apresentações</option>
          {products
            .filter((p) => p.status === "active")
            .map((p) => (
              <option key={p.id} value={p.id}>
                Só {p.tradeName} ({p.manufacturer})
              </option>
            ))}
        </select>
      )}
    </FormField>
  );
}
