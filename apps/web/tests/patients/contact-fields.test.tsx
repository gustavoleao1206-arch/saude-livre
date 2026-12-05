import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { FormProvider, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as C from "@sl/contracts";
import { ContactFields } from "@/features/patients/contact-fields";

const telephone = "8233334444";
const whatsapp = "82999998888";
const maskedTelephone = "(82) 3333-4444";
const maskedWhatsapp = "(82) 99999-8888";
const save = vi.fn();

function Harness({
  phones = [],
  prefix = "",
  isMinor = false,
  validate = false,
}: {
  phones?: C.PhoneInput[];
  prefix?: string;
  isMinor?: boolean;
  validate?: boolean;
}) {
  const person = { phones, email: "" };
  const defaults =
    prefix === "newGuardian." ? { newGuardian: person } : prefix ? { guardians: [{ newGuardian: person }] } : person;
  const form = useForm({
    defaultValues: { version: 1, ...defaults },
    // O mesmo contrato de edição usado no formulário real.
    resolver: validate ? zodResolver(C.PatientUpdateRequestSchema) : undefined,
  });
  const { dirtyFields } = form.formState;
  return (
    <FormProvider {...form}>
      <form onSubmit={form.handleSubmit((values) => save(values, dirtyFields))}>
        <ContactFields prefix={prefix} isMinor={isMinor} />
        <button type="submit">Salvar</button>
        <button type="button" onClick={() => form.reset()}>
          Restaurar
        </button>
      </form>
    </FormProvider>
  );
}

it.each([
  ["só telefone", telephone, "", [{ number: maskedTelephone, whatsapp: false }]],
  ["só WhatsApp", "", whatsapp, [{ number: maskedWhatsapp, whatsapp: true }]],
  [
    "dois diferentes",
    telephone,
    whatsapp,
    [
      { number: maskedTelephone, whatsapp: false },
      { number: maskedWhatsapp, whatsapp: true },
    ],
  ],
  ["dois iguais", whatsapp, maskedWhatsapp, [{ number: maskedWhatsapp, whatsapp: true }]],
  ["internacional", "+351912345678", "", [{ number: "+351912345678", whatsapp: false }]],
] as const)("grava %s na lista do contrato", async (_, phone, wa, expected) => {
  save.mockClear();
  render(<Harness />);
  fireEvent.change(screen.getByLabelText("Telefone"), { target: { value: phone } });
  fireEvent.change(screen.getByLabelText("WhatsApp"), { target: { value: wa } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ phones: expected }),
      expect.objectContaining({ phones: true }),
    ),
  );
  expect(screen.getByLabelText("Telefone")).toHaveValue(
    phone.startsWith("+") ? phone : phone ? (phone === telephone ? maskedTelephone : maskedWhatsapp) : "",
  );
  expect(screen.getByLabelText("WhatsApp")).toHaveValue(wa ? maskedWhatsapp : "");
});

it("apagar os dois números grava [] e permite continuar editando depois de desduplicar", async () => {
  save.mockClear();
  render(<Harness phones={[{ number: whatsapp, whatsapp: true }]} />);
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText("Telefone"));
  expect(screen.getByLabelText("WhatsApp")).toHaveValue(maskedWhatsapp);
  await user.clear(screen.getByLabelText("WhatsApp"));
  await user.click(screen.getByRole("button", { name: "Salvar" }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({ phones: [] }),
      expect.objectContaining({ phones: true }),
    ),
  );
});

it.each([
  ["um sem WhatsApp", [{ number: telephone, whatsapp: false }], maskedTelephone, ""],
  ["um com WhatsApp", [{ number: whatsapp, whatsapp: true }], maskedWhatsapp, maskedWhatsapp],
  [
    "um de cada",
    [
      { number: telephone, whatsapp: false },
      { number: whatsapp, whatsapp: true },
    ],
    maskedTelephone,
    maskedWhatsapp,
  ],
  [
    "WhatsApp primeiro",
    [
      { number: whatsapp, whatsapp: true },
      { number: telephone, whatsapp: false },
    ],
    maskedTelephone,
    maskedWhatsapp,
  ],
  [
    "dois com WhatsApp",
    [
      { number: telephone, whatsapp: true },
      { number: whatsapp, whatsapp: true },
    ],
    maskedTelephone,
    maskedWhatsapp,
  ],
] satisfies [string, C.PhoneInput[], string, string][])(
  "exibe %s e salva sem alterar valores ou flags",
  async (_, phones, phone, wa) => {
    save.mockClear();
    render(<Harness phones={phones} />);
    expect(screen.getByLabelText("Telefone")).toHaveValue(phone);
    expect(screen.getByLabelText("WhatsApp")).toHaveValue(wa);
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ phones }), {}));
  },
);

it.each(["", "newGuardian.", "guardians.0.newGuardian."])(
  "normaliza o placeholder vazio em %s e só envia os campos do contrato",
  async (prefix) => {
    save.mockClear();
    render(<Harness prefix={prefix} phones={[{ number: "", whatsapp: true }]} />);
    expect(screen.getByLabelText("Telefone")).toHaveValue("");
    expect(screen.getByLabelText("WhatsApp")).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    const values = save.mock.lastCall![0];
    const person = prefix === "newGuardian." ? values.newGuardian : prefix ? values.guardians[0].newGuardian : values;
    expect(person.phones).toEqual([]);
    expect(person).not.toHaveProperty("telephone");
    expect(person).not.toHaveProperty("whatsapp");
    fireEvent.change(screen.getByLabelText("WhatsApp"), { target: { value: whatsapp } });
    await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
    const updated = save.mock.lastCall![0];
    const updatedPerson =
      prefix === "newGuardian." ? updated.newGuardian : prefix ? updated.guardians[0].newGuardian : updated;
    expect(updatedPerson.phones).toEqual([{ number: maskedWhatsapp, whatsapp: true }]);
  },
);

it.each(["Telefone", "WhatsApp"])("associa erro do contrato ao campo %s e sua ajuda", async (label) => {
  render(<Harness validate />);
  fireEvent.change(screen.getByLabelText(label), { target: { value: "123" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  const alert = await screen.findByRole("alert");
  expect(screen.getByLabelText(label)).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText(label)).toHaveAccessibleDescription(
    `Com DDD, ou internacional com + ${alert.textContent}`,
  );
  expect(screen.getByLabelText(label === "Telefone" ? "WhatsApp" : "Telefone")).toHaveAttribute(
    "aria-invalid",
    "false",
  );
});

it("o erro em phones.1.number acompanha o WhatsApp quando há dois números", async () => {
  render(<Harness phones={[{ number: telephone, whatsapp: false }]} validate />);
  fireEvent.change(screen.getByLabelText("WhatsApp"), { target: { value: "123" } });
  await userEvent.click(screen.getByRole("button", { name: "Salvar" }));
  await screen.findByRole("alert");
  expect(screen.getByLabelText("WhatsApp")).toHaveAttribute("aria-invalid", "true");
  expect(screen.getByLabelText("Telefone")).toHaveAttribute("aria-invalid", "false");
});

it("restaurar o formulário recupera os contatos originais após edição", async () => {
  render(
    <Harness
      phones={[
        { number: telephone, whatsapp: true },
        { number: whatsapp, whatsapp: true },
      ]}
    />,
  );
  await userEvent.clear(screen.getByLabelText("Telefone"));
  await userEvent.click(screen.getByRole("button", { name: "Restaurar" }));
  expect(screen.getByLabelText("Telefone")).toHaveValue(maskedTelephone);
  expect(screen.getByLabelText("WhatsApp")).toHaveValue(maskedWhatsapp);
});

it("rótulos sem asterisco, ajuda acessível, três campos e orientação do menor", () => {
  render(<Harness isMinor />);
  expect(screen.getByRole("group", { name: "Contatos" })).toHaveAccessibleDescription(
    "O menor utiliza os telefones dos responsáveis.",
  );
  for (const label of ["Telefone", "WhatsApp"]) {
    expect(screen.getByLabelText(label)).toHaveAccessibleDescription("Com DDD, ou internacional com +");
    expect(screen.getByLabelText(label)).not.toBeRequired();
  }
  expect(screen.getByLabelText("E-mail")).toHaveAttribute("type", "email");
  expect(screen.getAllByRole("textbox")).toHaveLength(3);
});
