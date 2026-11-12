"use client";
import { useId } from "react";
import {
  useController,
  type Control,
  type FieldPath,
  type FieldValues,
  type ControllerRenderProps,
} from "react-hook-form";
import { Field, FieldLabel, FieldDescription, FieldError } from "@/components/ui/field";
export function FormField<
  T extends FieldValues,
  TContext = unknown,
  TTransformedValues = T,
  TName extends FieldPath<T> = FieldPath<T>,
>({
  control,
  name,
  label,
  help,
  children,
}: {
  control: Control<T, TContext, TTransformedValues>;
  name: TName;
  label: string;
  help?: string;
  children: (
    field: ControllerRenderProps<T, TName>,
    accessibility: { id: string; "aria-describedby": string | undefined; "aria-invalid": boolean },
  ) => React.ReactNode;
}) {
  const id = useId();
  const { field, fieldState } = useController({ control, name });
  const describedBy = [help && `${id}-help`, fieldState.error && `${id}-error`].filter(Boolean).join(" ") || undefined;
  return (
    <Field data-invalid={!!fieldState.error}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children(field, { id, "aria-describedby": describedBy, "aria-invalid": !!fieldState.error })}
      {help && <FieldDescription id={`${id}-help`}>{help}</FieldDescription>}
      {fieldState.error && <FieldError id={`${id}-error`}>{fieldState.error.message}</FieldError>}
    </Field>
  );
}
