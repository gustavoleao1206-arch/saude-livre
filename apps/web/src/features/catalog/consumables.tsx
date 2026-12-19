"use client";
import { useCallback, useState } from "react";
import * as C from "@sl/contracts";
import { RecordControls } from "@/components/ds/record-controls";
import { StatusBadge } from "@/components/ds/status-badge";
import { Button } from "@/components/ui/button";
import {
  Field,
  Filter,
  ListState,
  Modal,
  Notice,
  SupplyBadge,
  SupplyForm,
  useCursor,
  useSupplies,
} from "@/features/purchases/shared";
import { useSession } from "@/lib/session/session-provider";
import { TaxFields, taxDefaults, taxDetails } from "./tax-fields";

const lockedUnit =
  "A unidade de controle não muda depois do primeiro movimento. Para usar outra, cadastre um insumo novo.";

/** (ADR-0054 §11) Os insumos da rede: seringa, agulha, luva e o que mais a clínica compra e gasta. */
export function ConsumablesList() {
  const { catalog } = useSupplies();
  const manage = useSession().networkPermissions.includes("stock.catalog.manage");
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("active");
  const [category, setCategory] = useState("");
  const [editing, setEditing] = useState<C.Consumable | "new" | null>(null);
  const [message, setMessage] = useState("");
  const list = useCursor<C.Consumable>(
    useCallback(
      (cursor) =>
        catalog.listConsumables({
          q,
          status: (status as C.ActiveStatus) || undefined,
          category: (category as C.ConsumableCategory) || undefined,
          cursor,
        }),
      [catalog, q, status, category],
    ),
  );
  const reload = () => {
    setEditing(null);
    list.reload();
  };
  const done = (text: string) => {
    setMessage(text);
    reload();
  };
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap justify-between gap-3">
        <p className="text-sm text-muted-foreground">O que a clínica compra e gasta e não é vacina</p>
        {manage && <Button onClick={() => setEditing("new")}>Novo insumo</Button>}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Filter label="Buscar por nome ou GTIN" value={q} onChange={setQ} />
        <Filter
          label="Categoria"
          value={category}
          onChange={setCategory}
          options={{ "": "Todas", ...C.CONSUMABLE_CATEGORY_LABELS }}
        />
        <Filter
          label="Situação"
          value={status}
          onChange={setStatus}
          options={{ active: "Ativos", inactive: "Desativados", "": "Todos" }}
        />
      </div>
      <p role="status" tabIndex={-1} data-supply-result className="text-success">
        {message}
      </p>
      <ul className="divide-y rounded-xl border bg-card">
        {list.items.map((row) => (
          <li key={row.id} className="space-y-3 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="break-words font-semibold">{row.name}</h2>
                <p className="text-sm text-muted-foreground">{C.CONSUMABLE_CATEGORY_LABELS[row.category]}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {row.status === "active" && !row.ncm && <SupplyBadge warning>Falta o NCM</SupplyBadge>}
                <StatusBadge status={row.status === "active" ? "Ativo" : "Desativado"} />
              </div>
            </div>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries({
                "Unidade de controle": C.CONSUMABLE_UNIT_LABELS[row.unit],
                GTIN: row.gtin ?? "Não informado",
                ...taxDetails(row),
              }).map(([label, value]) => (
                <div key={label}>
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="font-medium">{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              <RecordControls
                label={row.name}
                edit={{
                  onSelect: () => setEditing(row),
                  disabledReason: !manage ? "Sem permissão para gerir o catálogo." : null,
                }}
                remove={{
                  effect: "deactivate",
                  recordName: "este insumo",
                  disabledReason: !manage
                    ? "Sem permissão para gerir o catálogo."
                    : row.status !== "active"
                      ? "Este insumo já está inativo."
                      : null,
                  onConfirm: async () => {
                    await catalog.deactivateConsumable(row.id, { version: row.version });
                    done("Insumo desativado. O saldo continua e ainda pode ser gasto.");
                  },
                }}
              />
              {manage && row.status !== "active" && <Reactivate row={row} onDone={done} onReload={reload} />}
            </div>
          </li>
        ))}
      </ul>
      <ListState list={list} />
      {editing && (
        <Modal title={editing === "new" ? "Novo insumo" : "Editar insumo"} onClose={() => setEditing(null)}>
          <ConsumableForm
            consumable={editing === "new" ? undefined : editing}
            onSaved={() => done("Insumo salvo com sucesso.")}
            onReload={reload}
          />
        </Modal>
      )}
    </div>
  );
}

function Reactivate({
  row,
  onDone,
  onReload,
}: {
  row: C.Consumable;
  onDone: (text: string) => void;
  onReload: () => void;
}) {
  const { catalog } = useSupplies();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)} aria-label={`Reativar ${row.name}`}>
        Reativar
      </Button>
      {open && (
        <Modal title="Reativar insumo" onClose={() => setOpen(false)}>
          <p>{row.name}</p>
          <SupplyForm
            schema={C.VersionedRequestSchema}
            defaults={{ version: row.version }}
            label="Confirmar"
            onReload={onReload}
            onSave={async (input) => {
              await catalog.reactivateConsumable(row.id, input);
              onDone("Insumo reativado.");
            }}
          >
            <p className="text-sm">O insumo voltará a aparecer no recebimento e no saldo.</p>
          </SupplyForm>
        </Modal>
      )}
    </>
  );
}

export function ConsumableForm({
  consumable,
  defaults,
  onSaved,
  onReload,
}: {
  consumable?: C.Consumable;
  /** O que a nota já diz do insumo novo. */
  defaults?: Partial<C.ConsumableCreateRequest>;
  onSaved: (saved: C.Consumable) => void;
  onReload?: () => void;
}) {
  const { catalog } = useSupplies();
  const id = consumable?.id;
  const loadHint = useCallback(() => catalog.consumableNoteHint(id!), [catalog, id]);
  return (
    <SupplyForm
      preventUnchanged={!!consumable}
      schema={C.ConsumableCreateRequestSchema}
      defaults={{
        name: consumable?.name ?? "",
        category: consumable?.category ?? "",
        unit: consumable?.unit ?? "",
        gtin: consumable?.gtin ?? "",
        ...taxDefaults(consumable),
        ...defaults,
      }}
      onReload={onReload}
      onSave={async (data) => {
        onSaved(
          consumable
            ? await catalog.updateConsumable(consumable.id, { ...data, version: consumable.version })
            : await catalog.createConsumable(data),
        );
      }}
    >
      {consumable?.locked && <Notice>{lockedUnit}</Notice>}
      <Field name="name" label="Nome do insumo" help="Como a equipe chama, com a medida. Ex.: Seringa 3 mL." required />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="category" label="Categoria" options={C.CONSUMABLE_CATEGORY_LABELS} required />
        <Field
          name="unit"
          label="Unidade de controle"
          options={C.CONSUMABLE_UNIT_LABELS}
          disabled={consumable?.locked}
          help="A unidade em que a equipe conta e gasta. A caixa da nota é convertida no recebimento."
          required
        />
        <Field name="gtin" label="GTIN" help="8, 12, 13 ou 14 dígitos, com dígito verificador." />
      </div>
      <TaxFields loadHint={consumable && loadHint} />
    </SupplyForm>
  );
}
