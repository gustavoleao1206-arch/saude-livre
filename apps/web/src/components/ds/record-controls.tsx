"use client";
import { useState, type ComponentProps } from "react";
import { DeleteDialog } from "./delete-dialog";
import { RecordActions, type RecordAction } from "./record-actions";
import { problemMessage } from "@/lib/api/problem";

type Action = Pick<RecordAction, "onSelect" | "disabledReason">;
type Deletion = Omit<ComponentProps<typeof DeleteDialog>, "onClose"> & {
  disabledReason?: string | null;
};

/** Composição do menu e da confirmação; as regras e operações pertencem à tela. */
export function RecordControls({
  label,
  variant,
  edit,
  remove,
  onOpenChange,
}: {
  label: string;
  variant?: "list" | "detail";
  edit?: Action;
  remove?: Action | Deletion;
  onOpenChange?: (open: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <RecordActions
        label={label}
        variant={variant}
        onOpenChange={onOpenChange}
        items={[
          ...(edit ? [{ ...edit, key: "edit", label: "Alterar" }] : []),
          ...(remove
            ? [
                {
                  key: "delete",
                  label: "Excluir",
                  tone: "danger" as const,
                  disabledReason: remove.disabledReason,
                  onSelect: "onSelect" in remove ? remove.onSelect : () => setConfirming(true),
                },
              ]
            : []),
        ]}
      />
      {confirming && remove && "onConfirm" in remove && (
        <DeleteDialog {...remove} onClose={() => setConfirming(false)} />
      )}
    </>
  );
}

/** Consulta o detalhe somente ao abrir o menu, quando a lista não traz versão ou permissões. */
export function DeferredRecordControls<T>({
  label,
  load,
  children,
  actions = ["edit", "remove"],
}: {
  label: string;
  load: () => Promise<T>;
  children: (record: T) => Pick<ComponentProps<typeof RecordControls>, "edit" | "remove">;
  actions?: ("edit" | "remove")[];
}) {
  const [record, setRecord] = useState<T>();
  const [error, setError] = useState<string>();
  const blocked = { onSelect: () => {}, disabledReason: error ?? "Carregando as ações deste registro…" };
  return (
    <RecordControls
      label={label}
      {...(record ? children(record) : Object.fromEntries(actions.map((key) => [key, blocked])))}
      onOpenChange={(open) => {
        if (!open) return;
        setRecord(undefined);
        setError(undefined);
        void load()
          .then(setRecord)
          .catch((error: unknown) => setError(`${problemMessage(error)} Feche e abra o menu para tentar novamente.`));
      }}
    />
  );
}
