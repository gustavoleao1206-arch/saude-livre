"use client";
import { RecordControls } from "@/components/ds/record-controls";
import { useCallback, useId, useState, type ReactNode } from "react";
import * as C from "@sl/contracts";
import { useController, useFormContext, useFormState, useWatch, type FieldValues } from "react-hook-form";
import { FormField } from "@/components/ds/form-field";
import { useSession } from "@/lib/session/session-provider";
import { Button } from "@/components/ui/button";
import { ConsumablesList } from "./consumables";
import { TaxFields, taxDefaults, taxDetails } from "./tax-fields";
import { useStockLocation } from "@/features/stock/center/url";
import { RndsCodeField, RndsCodes } from "./rnds-codes";
import { StatusBadge } from "@/components/ds/status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  allPages,
  Field,
  Filter,
  ListState,
  lockedMessage,
  Modal,
  Notice,
  statuses,
  selectClass,
  SupplyBadge,
  SupplyError,
  SupplyForm,
  SupplyPage,
  useCursor,
  useLoad,
  useSupplies,
} from "@/features/purchases/shared";
export const formatAnvisa = (value: string) => value.replace(/^(\d)(\d{4})(\d{4})(\d{3})(\d)$/, "$1.$2.$3.$4-$5");
const tabs = { vacinas: "vaccines", apresentacoes: "products", insumos: "consumables" } as const;
export function CatalogPage() {
  const { params, update } = useStockLocation();
  const current = tabs[params.get("aba") as keyof typeof tabs] ?? "vaccines";
  return (
    <SupplyPage title="Catálogo de vacinas e insumos" permission="stock.read">
      <Tabs
        value={current}
        onValueChange={(value) => {
          const [aba] = Object.entries(tabs).find(([, tab]) => tab === value)!;
          update({ aba: aba === "vacinas" ? undefined : aba }, true);
        }}
      >
        <TabsList aria-label="Catálogo" className="mb-4 min-h-11">
          <TabsTrigger value="vaccines" className="px-4">
            Vacinas
          </TabsTrigger>
          <TabsTrigger value="products" className="px-4">
            Apresentações
          </TabsTrigger>
          <TabsTrigger value="consumables" className="px-4">
            Insumos
          </TabsTrigger>
        </TabsList>
        <TabsContent value="vaccines">
          <CatalogList kind="vaccines" />
        </TabsContent>
        <TabsContent value="products">
          <CatalogList kind="products" />
        </TabsContent>
        <TabsContent value="consumables">
          <ConsumablesList />
        </TabsContent>
      </Tabs>
    </SupplyPage>
  );
}
function CatalogList({ kind }: { kind: "vaccines" | "products" }) {
  const { catalog } = useSupplies();
  const session = useSession();
  const manage = session.networkPermissions.includes("stock.catalog.manage");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [vaccineId, setVaccineId] = useState("");
  const [editing, setEditing] = useState<C.Vaccine | C.VaccineProduct | "new" | null>(null);
  const [changing, setChanging] = useState<C.Vaccine | C.VaccineProduct | null>(null);
  const [message, setMessage] = useState("");
  const vaccines = useLoad(
    useCallback(() => allPages((cursor) => catalog.listVaccines({ cursor, limit: 100 })), [catalog]),
  );
  const list = useCursor<C.Vaccine | C.VaccineProduct>(
    useCallback(
      (cursor) =>
        kind === "vaccines"
          ? catalog.listVaccines({ q, status: (status as C.ActiveStatus) || undefined, cursor })
          : catalog.listProducts({
              q,
              status: (status as C.ActiveStatus) || undefined,
              vaccineId: vaccineId || undefined,
              cursor,
            }),
      [catalog, q, status, vaccineId, kind],
    ),
  );
  function done(text: string) {
    setEditing(null);
    setChanging(null);
    setMessage(text);
    list.reload();
    vaccines.reload();
  }
  const reload = () => {
    setEditing(null);
    setChanging(null);
    list.reload();
    vaccines.reload();
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          {kind === "vaccines"
            ? "Vacinas e vias de administração da rede"
            : "Embalagens, fatores de conversão e conservação"}
        </p>
        {manage && (
          <Button onClick={() => setEditing("new")}>{kind === "vaccines" ? "Nova vacina" : "Nova apresentação"}</Button>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter
          label={kind === "vaccines" ? "Buscar por nome ou sigla" : "Buscar nome comercial, fabricante, GTIN ou ANVISA"}
          value={q}
          onChange={setQ}
        />
        <Filter label="Situação" value={status} onChange={setStatus} options={statuses} />
        {kind === "products" && (
          <Filter
            label="Vacina"
            value={vaccineId}
            onChange={setVaccineId}
            options={{ "": "Todas", ...Object.fromEntries((vaccines.data ?? []).map((v) => [v.id, v.name])) }}
          />
        )}
      </div>
      <SupplyError error={vaccines.error} reload={vaccines.reload} />
      <p role="status" tabIndex={-1} data-supply-result className="text-success">
        {message}
      </p>
      <ul className="divide-y rounded-xl border bg-card">
        {list.items.map((row) => (
          <li key={row.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words font-semibold">{"tradeName" in row ? row.tradeName : row.name}</h2>
                {"tradeName" in row ? (
                  <p className="text-sm text-muted-foreground">
                    {row.vaccineName} · {row.manufacturer}
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {row.abbreviation ?? "Sem sigla"} · {C.VACCINE_ROUTE_LABELS[row.route]} · {row.productCount}{" "}
                    apresentações ativas
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {"tradeName" in row && row.status === "active" && !row.ncm && (
                  <SupplyBadge warning>Falta o NCM</SupplyBadge>
                )}
                <StatusBadge status={row.status === "active" ? "Ativo" : "Desativado"} />
              </div>
            </div>
            {!("tradeName" in row) && (
              <p className="text-sm">
                Linha no cartão de vacinas:{" "}
                {row.cardGroup ? C.VACCINE_CARD_GROUP_LABELS[row.cardGroup] : "Outras vacinas"}
              </p>
            )}
            {!("tradeName" in row) && (
              <p className="text-sm">
                Também conta para:{" "}
                {row.alsoCovers.length
                  ? row.alsoCovers.map((group) => C.VACCINE_CARD_GROUP_LABELS[group]).join(", ")
                  : "Nenhuma outra linha"}
              </p>
            )}
            {"tradeName" in row && (
              <>
                <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
                  {Object.entries({
                    "Registro ANVISA": formatAnvisa(row.anvisaRegistration),
                    GTIN: row.gtin ?? "Não informado",
                    ...taxDetails(row),
                    "Doses por frasco": row.dosesPerVial,
                    "Frascos por embalagem": row.vialsPerPack,
                    "Validade depois de aberto": row.openVialHours ? `${row.openVialHours} horas` : "Não informada",
                    Conservação: `${row.storageMinC.toLocaleString("pt-BR", { minimumFractionDigits: 1 })} a ${row.storageMaxC.toLocaleString("pt-BR", { minimumFractionDigits: 1 })} °C`,
                  }).map(([label, value]) => (
                    <div key={label}>
                      <dt className="text-muted-foreground">{label}</dt>
                      <dd className="font-medium">{value}</dd>
                    </div>
                  ))}
                </dl>
                {row.locked && (
                  <Notice>
                    <SupplyBadge>Em uso</SupplyBadge>
                    <p className="mt-2">{lockedMessage}</p>
                  </Notice>
                )}
              </>
            )}
            <RndsCodes row={row} vaccines={vaccines.data ?? []} />
            <div className="flex flex-wrap gap-2">
              <RecordControls
                label={"tradeName" in row ? row.tradeName : row.name}
                edit={{
                  onSelect: () => setEditing(row),
                  disabledReason: !manage ? "Sem permissão para gerir o catálogo." : null,
                }}
                remove={{
                  effect: "deactivate",
                  recordName: "este cadastro",
                  disabledReason: !manage
                    ? "Sem permissão para gerir o catálogo."
                    : row.status !== "active"
                      ? "Este cadastro já está inativo."
                      : null,
                  onConfirm: async () => {
                    await (kind === "vaccines" ? catalog.deactivateVaccine : catalog.deactivateProduct)(row.id, {
                      version: row.version,
                    });
                    done("Situação atualizada com sucesso.");
                  },
                }}
              />
              {manage && row.status !== "active" && (
                <Button
                  variant="outline"
                  onClick={() => setChanging(row)}
                  aria-label={`Reativar ${"tradeName" in row ? row.tradeName : row.name}`}
                >
                  Reativar
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <ListState list={list} />
      {editing && (
        <Modal
          title={
            kind === "vaccines"
              ? editing === "new"
                ? "Nova vacina"
                : "Editar vacina"
              : editing === "new"
                ? "Nova apresentação"
                : "Editar apresentação"
          }
          onClose={() => setEditing(null)}
        >
          {kind === "vaccines" ? (
            <VaccineForm
              vaccine={editing === "new" ? undefined : (editing as C.Vaccine)}
              onSaved={() => done("Vacina salva com sucesso.")}
              onReload={reload}
            />
          ) : (
            <ProductForm
              product={editing === "new" ? undefined : (editing as C.VaccineProduct)}
              vaccines={vaccines.data ?? []}
              onSaved={() => done("Apresentação salva com sucesso.")}
              onReload={reload}
            />
          )}
        </Modal>
      )}
      {changing && (
        <Modal
          title={`${changing.status === "active" ? "Desativar" : "Reativar"} ${kind === "vaccines" ? "vacina" : "apresentação"}`}
          onClose={() => setChanging(null)}
        >
          <p>{"tradeName" in changing ? changing.tradeName : changing.name}</p>
          <SupplyForm
            schema={C.VersionedRequestSchema}
            defaults={{ version: changing.version }}
            label="Confirmar"
            onReload={reload}
            onSave={async (input) => {
              const method =
                kind === "vaccines"
                  ? changing.status === "active"
                    ? catalog.deactivateVaccine
                    : catalog.reactivateVaccine
                  : changing.status === "active"
                    ? catalog.deactivateProduct
                    : catalog.reactivateProduct;
              await method(changing.id, input);
              done("Situação atualizada com sucesso.");
            }}
          >
            <p className="text-sm">
              {changing.status === "active"
                ? "O cadastro deixará de estar disponível para novos pedidos."
                : "O cadastro voltará a estar disponível."}
            </p>
          </SupplyForm>
        </Modal>
      )}
    </div>
  );
}
export function CardGroupField() {
  const { control, getValues, setValue } = useFormContext();
  return (
    <FormField control={control} name="cardGroup" label="Linha no cartão de vacinas">
      {(field, a11y) => (
        <select
          {...field}
          {...a11y}
          value={field.value ?? ""}
          className={selectClass}
          onChange={(event) => {
            field.onChange(event.target.value || null);
            setValue(
              "alsoCovers",
              (getValues("alsoCovers") ?? []).filter((group: string) => group !== event.target.value),
              { shouldDirty: true },
            );
          }}
        >
          <option value="">Outras vacinas (sem linha no cartão)</option>
          {C.VACCINE_CARD_GROUPS.map((group) => (
            <option key={group} value={group}>
              {C.VACCINE_CARD_GROUP_LABELS[group]}
            </option>
          ))}
        </select>
      )}
    </FormField>
  );
}
export function AlsoCoversField() {
  const { control } = useFormContext();
  const cardGroup = useWatch({ control, name: "cardGroup" });
  const { field, fieldState } = useController({ control, name: "alsoCovers" });
  const id = useId();
  return (
    <fieldset
      className="min-w-0 space-y-3"
      aria-describedby={`${id}-help${fieldState.error ? ` ${id}-error` : ""}`}
      aria-invalid={!!fieldState.error}
    >
      <legend className="text-sm font-medium">Também conta para</legend>
      <p id={`${id}-help`} className="text-sm text-muted-foreground">
        Para vacinas combinadas: a dose conta também para estas linhas na situação vacinal (por exemplo, a tetraviral
        conta para a varicela).
      </p>
      <div className="grid gap-2 sm:grid-cols-2">
        {C.VACCINE_CARD_GROUPS.filter((group) => group !== cardGroup).map((group, index) => (
          <label key={group} className="flex min-h-11 items-center gap-3 text-sm">
            <input
              type="checkbox"
              ref={index === 0 ? field.ref : undefined}
              className="size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
              checked={(field.value ?? []).includes(group)}
              onBlur={field.onBlur}
              onChange={(e) =>
                field.onChange(
                  e.target.checked
                    ? [...(field.value ?? []), group]
                    : field.value.filter((value: string) => value !== group),
                )
              }
            />
            {C.VACCINE_CARD_GROUP_LABELS[group]}
          </label>
        ))}
      </div>
      {fieldState.error && (
        <p id={`${id}-error`} role="alert" className="text-sm text-danger">
          {fieldState.error.message}
        </p>
      )}
    </fieldset>
  );
}
export function VaccineForm({
  vaccine,
  onSaved,
  onReload,
}: {
  vaccine?: C.Vaccine;
  /** Na vacina nova, com o cadastro criado. */
  onSaved: (saved?: C.Vaccine) => void;
  onReload: () => void;
}) {
  const { catalog } = useSupplies();
  return (
    <SupplyForm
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
        }
      }
      onReload={onReload}
      onSave={async (data) => {
        if (vaccine) {
          const changes = Object.fromEntries(
            Object.entries(data).filter(([key, value]) =>
              key === "alsoCovers"
                ? [...data.alsoCovers].sort().join() !== [...vaccine.alsoCovers].sort().join()
                : value !== vaccine[key as keyof C.Vaccine],
            ),
          );
          await catalog.updateVaccine(vaccine.id, { ...changes, version: vaccine.version });
          onSaved();
        } else onSaved(await catalog.createVaccine(data));
      }}
    >
      <Field name="name" label="Nome da vacina" required />
      <Field name="abbreviation" label="Sigla" />
      <Field name="route" label="Via de administração" options={C.VACCINE_ROUTE_LABELS} required />
      <RndsCodeField name="sipniCode" label="Código no SI-PNI (RNDS)" />
      <CardGroupField />
      <AlsoCoversField />
    </SupplyForm>
  );
}
export const volumeLabel = "Volume do frasco ou da seringa (mL)";
export const volumeHelp = "Opcional. Ajuda a reconhecer a caixa na chegada; não entra na conta de doses.";
const LATER = ["sipniCode", "rndsManufacturerCode", "ncm", "cest", "taxClassCode"];
/** O que dá para completar depois. Abre sozinho quando um destes campos tem erro: nada fica escondido impedindo salvar. */
function LaterFields({ children }: { children: ReactNode }) {
  const { errors } = useFormState();
  const [open, setOpen] = useState(false);
  const wrong = LATER.some((name) => name in errors);
  return (
    <details
      open={open || wrong}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="space-y-4 rounded-lg border px-3 py-2"
    >
      <summary className="min-h-8 cursor-pointer py-1 text-sm font-medium text-link">
        Códigos da RNDS e impostos (opcional, dá para completar depois no catálogo)
      </summary>
      {children}
    </details>
  );
}

export function ProductForm({
  product,
  vaccines,
  initial,
  header,
  quick,
  onSaved,
  onReload,
}: {
  product?: C.VaccineProduct;
  vaccines: C.Vaccine[];
  /** O que a nota já diz da apresentação nova. O que ela não diz (doses, conservação) quem cadastra informa. */
  initial?: FieldValues;
  /** O que aparece antes dos campos, dentro do formulário: as apresentações parecidas já cadastradas. */
  header?: ReactNode;
  /** No meio de outra tarefa: os códigos da RNDS e os impostos ficam recolhidos, para completar depois no catálogo. */
  quick?: boolean;
  onSaved: (saved?: C.VaccineProduct) => void;
  onReload?: () => void;
}) {
  const { catalog } = useSupplies();
  const id = product?.id;
  const loadHint = useCallback(() => catalog.productNoteHint(id!), [catalog, id]);
  const codes = (
    <>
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
    </>
  );
  return (
    <SupplyForm
      preventUnchanged={!!product}
      schema={C.VaccineProductCreateRequestSchema}
      defaults={
        (product && { ...product, ...taxDefaults(product) }) ?? {
          vaccineId: "",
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
          ...initial,
        }
      }
      onReload={onReload}
      onSave={async (data) => {
        if (product) {
          const { vaccineId: _vaccineId, ...fields } = data;
          void _vaccineId;
          await catalog.updateProduct(product.id, { ...fields, version: product.version });
          onSaved();
        } else onSaved(await catalog.createProduct(data));
      }}
    >
      {product?.locked && <Notice>{lockedMessage}</Notice>}
      {header}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="vaccineId"
          label="Vacina"
          disabled={!!product}
          options={Object.fromEntries(
            vaccines.map((v) => [v.id, `${v.name}${v.status === "inactive" ? " (desativada)" : ""}`]),
          )}
          required
        />
        {!quick && codes}
        <Field name="manufacturer" label="Fabricante" required />
        <Field name="tradeName" label="Nome comercial" required />
        <Field
          name="anvisaRegistration"
          label="Registro ANVISA"
          format={formatAnvisa}
          help="13 dígitos: 1.2345.6789.012-3"
          required
        />
        <Field name="gtin" label="GTIN" help="8, 12, 13 ou 14 dígitos, com dígito verificador." />
        <Field name="dosesPerVial" label="Doses por frasco" type="number" disabled={product?.locked} required />
        <Field name="vialsPerPack" label="Frascos por embalagem" type="number" disabled={product?.locked} required />
        <Field
          name="openVialHours"
          label="Validade depois de aberto (horas)"
          type="number"
          disabled={product?.locked}
          help="Obrigatória quando houver mais de uma dose por frasco."
        />
        <Field name="volumeMl" label={volumeLabel} type="number" help={volumeHelp} />
        <Field name="storageMinC" label="Conservação mínima (°C)" type="number" disabled={product?.locked} required />
        <Field name="storageMaxC" label="Conservação máxima (°C)" type="number" disabled={product?.locked} required />
      </div>
      {quick ? (
        <LaterFields>
          <div className="grid gap-4 sm:grid-cols-2">{codes}</div>
          <TaxFields loadHint={product && loadHint} />
        </LaterFields>
      ) : (
        <TaxFields loadHint={product && loadHint} />
      )}
    </SupplyForm>
  );
}
