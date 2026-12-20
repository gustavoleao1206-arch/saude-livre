"use client";
import type { z } from "zod";
import { Field, Modal } from "@/features/purchases/shared";
import { SupplyForm } from "@/features/sales/form-errors";

/** A ação que só pede o motivo. */
export function ReasonDialog({
  title,
  description,
  label,
  schema,
  onClose,
  onSave,
}: {
  title: string;
  description: string;
  label: string;
  schema: z.ZodType<{ reason: string }>;
  onClose: () => void;
  onSave: (reason: string) => Promise<void>;
}) {
  return (
    <Modal title={title} description={description} onClose={onClose}>
      <SupplyForm schema={schema} defaults={{ reason: "" }} label={label} onSave={({ reason }) => onSave(reason)}>
        <Field name="reason" label="Motivo" type="textarea" required />
      </SupplyForm>
    </Modal>
  );
}
