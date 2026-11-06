import { expect, expectTypeOf, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { FormField } from "./form-field";

const schema = z.object({
  quantity: z.string().regex(/^\d+$/, "Informe um número inteiro").transform(Number),
  active: z.boolean().default(true),
});
type Input = z.input<typeof schema>;
type Output = z.output<typeof schema>;

it("infere entrada, contexto e saída transformada sem casts e associa ajuda e erro", async () => {
  const submit = vi.fn<(value: Output) => void>();
  function Form() {
    const form = useForm<Input, { locale: string }, Output>({
      resolver: zodResolver(schema),
      context: { locale: "pt-BR" },
      defaultValues: { quantity: "" },
    });
    return (
      <form
        onSubmit={form.handleSubmit((value) => {
          expectTypeOf(value.quantity).toEqualTypeOf<number>();
          expectTypeOf(value.active).toEqualTypeOf<boolean>();
          submit(value);
        })}
      >
        <FormField control={form.control} name="quantity" label="Quantidade" help="Use um número inteiro.">
          {(field, a11y) => {
            expectTypeOf(field.value).toEqualTypeOf<string>();
            return <input {...field} {...a11y} />;
          }}
        </FormField>
        <button type="submit">Salvar</button>
      </form>
    );
  }
  const user = userEvent.setup();
  render(<Form />);
  const input = screen.getByRole("textbox", { name: "Quantidade" });
  expect(input).toHaveAccessibleDescription("Use um número inteiro.");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
  expect(input).toHaveAccessibleDescription("Use um número inteiro. Informe um número inteiro");
  expect(submit).not.toHaveBeenCalled();
  await user.type(input, "42");
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() => expect(submit).toHaveBeenCalledWith({ quantity: 42, active: true }));
  expect(input).toHaveAttribute("aria-invalid", "false");
});
