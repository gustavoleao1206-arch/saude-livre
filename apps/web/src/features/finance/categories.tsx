"use client";
import { RecordActions } from "@/components/ds/record-actions";
import { DeleteDialog } from "@/components/ds/delete-dialog";
import { contractInput } from "@/features/sales/validation";
import { useCallback, useState } from "react";
import { useFormContext, useWatch } from "react-hook-form";
import { z } from "zod";
import * as C from "@sl/contracts";
import { Button } from "@/components/ui/button";
import {
  CommercePage,
  useCommerce,
  useLoad,
  LoadState,
  Section,
  Table,
  Modal,
  CommerceForm,
  Field,
  Result,
  SupplyBadge,
  optionsFor,
} from "@/features/sales/shared";
export function CategoriesPage() {
  return (
    <CommercePage title="Categorias financeiras" finance permission="finance.read">
      <Categories />
    </CommercePage>
  );
}
function Categories() {
  const { finance, network } = useCommerce();
  const state = useLoad(useCallback(() => finance.categories({}), [finance]));
  const [edit, setEdit] = useState<C.FinanceCategory | "new" | null>(null),
    [toggle, setToggle] = useState<C.FinanceCategory | null>(null),
    [remove, setRemove] = useState<C.FinanceCategory | null>(null),
    [result, setResult] = useState("");
  const manage = network("finance.settings.manage");
  return (
    <>
      <LoadState state={state} />
      <Result focusKey={result}>{result}</Result>
      <Section title="Receitas e despesas">
        {manage && <Button onClick={() => setEdit("new")}>Nova categoria</Button>}
        <Table caption="Categorias em dois níveis" labels={["Categoria", "Tipo", "Categoria-mãe", "Situação", "Ações"]}>
          {state.data?.items.map((c) => (
            <tr key={c.id}>
              <td>
                {c.name} {c.systemKey && <SupplyBadge>Do sistema · sem edição</SupplyBadge>}
              </td>
              <td>{C.FINANCE_CATEGORY_DIRECTION_LABELS[c.direction]}</td>
              <td>{c.parentName ?? "Primeiro nível"}</td>
              <td>{c.status === "active" ? "Ativa" : "Desativada"}</td>
              <td>
                <RecordActions
                  label={c.name}
                  items={[
                    {
                      key: "edit",
                      label: "Alterar",
                      disabledReason: c.systemKey
                        ? "Categoria do sistema: não se altera nem se exclui."
                        : !manage
                          ? "Sem permissão de rede para gerir categorias."
                          : null,
                      onSelect: () => setEdit(c),
                    },
                    {
                      key: "delete",
                      label: "Excluir",
                      tone: "danger",
                      disabledReason:
                        (c.systemKey
                          ? "Categoria do sistema: não se altera nem se exclui."
                          : !manage
                            ? "Sem permissão de rede para gerir categorias."
                            : null) ?? (c.status !== "active" ? "Registro já inativo: use Reativar." : null),
                      onSelect: () => setRemove(c),
                    },
                  ]}
                />
                {manage && !c.systemKey && c.status !== "active" && (
                  <Button variant="outline" onClick={() => setToggle(c)}>
                    Reativar {c.name}
                  </Button>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Section>
      {edit && (
        <Modal title={edit === "new" ? "Nova categoria" : "Editar categoria"} onClose={() => setEdit(null)}>
          <CommerceForm
            schema={
              edit === "new"
                ? z
                    .object({
                      name: z.string(),
                      direction: C.FinanceCategoryDirectionSchema,
                      parentId: z.string().transform((v) => v || null),
                    })
                    .transform(contractInput(C.FinanceCategoryCreateRequestSchema))
                : C.FinanceCategoryUpdateRequestSchema
            }
            defaults={
              edit === "new"
                ? { name: "", direction: "expense", parentId: "" }
                : { name: edit.name, version: edit.version }
            }
            label="Salvar categoria"
            onSave={async (v) => {
              if (edit === "new") await finance.createCategory(C.FinanceCategoryCreateRequestSchema.parse(v));
              else await finance.updateCategory(edit.id, C.FinanceCategoryUpdateRequestSchema.parse(v));
              setEdit(null);
              state.reload();
              setResult("Categoria salva.");
            }}
          >
            <Field name="name" label="Nome da categoria" />
            {edit === "new" && (
              <>
                <Field name="direction" label="Tipo da categoria" options={C.FINANCE_CATEGORY_DIRECTION_LABELS} />
                <ParentField categories={state.data?.items ?? []} />
              </>
            )}
          </CommerceForm>
        </Modal>
      )}
      {remove && (
        <DeleteDialog
          effect="deactivate"
          recordName="esta categoria"
          description="Ela sai das listas e continua no histórico. Você pode reativá-la depois."
          onClose={() => setRemove(null)}
          onConfirm={async () => {
            await finance.deactivateCategory(remove.id, { version: remove.version });
            state.reload();
            setResult("Situação da categoria atualizada.");
          }}
        />
      )}
      {toggle && (
        <Modal title="Alterar situação da categoria" onClose={() => setToggle(null)}>
          <CommerceForm
            schema={C.FinanceVersionRequestSchema}
            defaults={{ version: toggle.version }}
            label="Reativar categoria"
            onSave={async (v) => {
              await finance.reactivateCategory(toggle.id, v);
              setToggle(null);
              state.reload();
              setResult("Situação da categoria atualizada.");
            }}
          >
            <p>{toggle.name}</p>
          </CommerceForm>
        </Modal>
      )}
    </>
  );
}
function ParentField({ categories }: { categories: C.FinanceCategory[] }) {
  const { control } = useFormContext();
  const direction = useWatch({ control, name: "direction" });
  return (
    <Field
      name="parentId"
      label="Categoria-mãe (opcional)"
      options={optionsFor(categories.filter((c) => c.direction === direction && !c.parentId && c.status === "active"))}
      help="Sem categoria-mãe: primeiro nível. Uma filha sempre usa uma mãe do mesmo tipo."
    />
  );
}
