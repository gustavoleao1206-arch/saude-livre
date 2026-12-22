import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useForm } from "react-hook-form";
import * as C from "@sl/contracts";
import { CepLookupField, useCepLookup } from "@/features/addresses/cep-lookup";
import { SessionProvider } from "@/lib/session/session-provider";
import { getMockSession } from "@/mocks/session";
import { addressesMockControls } from "@/mocks/addresses/data";

const requests = vi.hoisted(() => vi.fn());
vi.mock("@/features/addresses/data", async () => {
  const { createAddressesMock } = await import("@/mocks/addresses/data");
  return {
    createAddressesData: (session: C.SessionContext) => {
      const api = createAddressesMock(session);
      return {
        lookupCep: (cep: string) => {
          requests(cep);
          return api.lookupCep(cep);
        },
      };
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/session/data", () => ({ changeActiveUnit: vi.fn() }));
const labels = {
  street: "Logradouro",
  district: "Bairro",
  city: "Cidade",
  uf: "UF",
  number: "Número",
  complement: "Complemento",
};
type Values = Record<keyof typeof labels | "postalCode", string>;
function Harness({ defaults = {} }: { defaults?: Partial<Values> }) {
  const form = useForm<Values>({
    defaultValues: {
      postalCode: "",
      street: "",
      district: "",
      city: "",
      uf: "PE",
      number: "42",
      complement: "Sala 2",
      ...defaults,
    },
  });
  const lookup = useCepLookup(form);
  return (
    <form method="post">
      <CepLookupField form={form} lookup={lookup} />
      {Object.entries(labels).map(([name, label]) => (
        <label key={name}>
          {label}
          <input {...form.register(name as keyof Values)} />
        </label>
      ))}
    </form>
  );
}
const mount = (defaults?: Partial<Values>, session = getMockSession()) =>
  render(
    <SessionProvider session={session}>
      <Harness defaults={defaults} />
    </SessionProvider>,
  );
const input = (label: string) => screen.getByLabelText(label, { exact: true });
const found = () => screen.findByText("Endereço do CEP preenchido. Confira e informe o número.");
async function enter(cep: string) {
  const user = userEvent.setup();
  await user.clear(input("CEP"));
  await user.type(input("CEP"), cep);
}
beforeEach(() => requests.mockClear());
afterEach(() => {
  addressesMockControls.delayMs = 0;
});

it("consulta com oito dígitos, associa o status e foca Número sem tocar número/complemento", async () => {
  mount();
  expect(input("CEP")).toHaveAccessibleDescription("Digite o CEP para preencher o endereço.");
  expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
  await enter("57035-123");
  await found();
  expect(requests).toHaveBeenCalledExactlyOnceWith("57035123");
  for (const [label, value] of Object.entries({
    Logradouro: "Rua Simulada 123",
    Bairro: "Bairro Simulado",
    Cidade: "Maceió",
    UF: "AL",
    Número: "42",
    Complemento: "Sala 2",
  }))
    expect(input(label)).toHaveValue(value);
  expect(input("Número")).toHaveFocus();
  expect(input("CEP")).toHaveAccessibleDescription(screen.getByRole("status").textContent!);
});

it("consulta colagem e não consulta CEP incompleto", async () => {
  mount();
  await enter("57035");
  expect(requests).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.clear(input("CEP"));
  await user.paste("57035-123");
  await found();
  expect(input("CEP")).toHaveValue("57035-123");
  expect(requests).toHaveBeenCalledTimes(1);
});

it("preserva o logradouro manual e troca os valores da consulta anterior", async () => {
  mount();
  const user = userEvent.setup();
  await user.type(input("Logradouro"), "Rua escolhida");
  await enter("57035-123");
  await found();
  expect(input("Logradouro")).toHaveValue("Rua escolhida");
  await user.clear(input("Logradouro"));
  await enter("57035-456");
  await found();
  expect(input("Logradouro")).toHaveValue("Rua Simulada 456");
  await enter("57035-789");
  await found();
  expect(input("Logradouro")).toHaveValue("Rua Simulada 789");
  await user.clear(input("Logradouro"));
  await user.type(input("Logradouro"), "Correção manual");
  await enter("57035-321");
  await found();
  expect(input("Logradouro")).toHaveValue("Correção manual");
});

it("CEP geral limpa apenas valores da consulta e foca Logradouro", async () => {
  mount();
  await enter("57035-123");
  await found();
  await enter("57000-000");
  expect(await screen.findByText("CEP geral de Maceió/AL. Informe o logradouro e o bairro.")).toBeVisible();
  expect(input("Logradouro")).toHaveValue("");
  expect(input("Bairro")).toHaveValue("");
  expect(input("Cidade")).toHaveValue("Maceió");
  expect(input("UF")).toHaveValue("AL");
  expect(input("Logradouro")).toHaveFocus();
});

it("CEP geral preserva logradouro salvo e bairro manual", async () => {
  mount({ street: "Rua salva" });
  await userEvent.setup().type(input("Bairro"), "Bairro manual");
  await enter("57000-000");
  await screen.findByText(/CEP geral de/);
  expect(input("Logradouro")).toHaveValue("Rua salva");
  expect(input("Bairro")).toHaveValue("Bairro manual");
});

it.each([
  ["00000-123", "address.cep_not_found"],
  ["99000-123", "address.cep_lookup_unavailable"],
  ["98000-123", "address.cep_lookup_limit_reached"],
] as const)("mostra o catálogo para %s sem mudar os campos", async (cep, code) => {
  mount({ street: "Rua salva", district: "Bairro salvo", city: "Recife" });
  await enter(cep);
  expect(await screen.findByText(C.problemCodeInfo(code).message)).toBeVisible();
  expect(input("Logradouro")).toHaveValue("Rua salva");
  expect(input("Bairro")).toHaveValue("Bairro salvo");
  expect(input("Cidade")).toHaveValue("Recife");
  expect(input("UF")).toHaveValue("PE");
  expect(input("CEP")).toBeEnabled();
});

it("erro de permissão é aviso e mantém endereço editável", async () => {
  mount({}, { ...getMockSession(), permissions: [] });
  await enter("57035-123");
  expect(await screen.findByText(C.problemCodeInfo("access.forbidden").message)).toBeVisible();
  await userEvent.setup().type(input("Logradouro"), "Rua manual");
  expect(input("Logradouro")).toHaveValue("Rua manual");
});

it("não consulta ao montar nem ao sair de um CEP salvo; substitui valores salvos após mudança", async () => {
  mount({ postalCode: "57035-123", street: "Rua salva", city: "Recife" });
  const user = userEvent.setup();
  await user.click(input("CEP"));
  await user.tab();
  expect(requests).not.toHaveBeenCalled();
  expect(input("Logradouro")).toHaveValue("Rua salva");
  await enter("57035-456");
  await found();
  expect(input("Logradouro")).toHaveValue("Rua Simulada 456");
  expect(input("Cidade")).toHaveValue("Maceió");
});

it("reutiliza CEP respondido e só repete indisponibilidade ao sair do campo", async () => {
  mount();
  await enter("57035-123");
  await found();
  await enter("57035-456");
  await found();
  await enter("57035-123");
  await found();
  expect(requests).toHaveBeenCalledTimes(2);
  expect(input("Logradouro")).toHaveValue("Rua Simulada 123");
  await enter("99000-123");
  await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message);
  addressesMockControls.delayMs = 30;
  await userEvent.setup().tab();
  expect(screen.getByRole("status")).toHaveTextContent("Buscando o endereço…");
  await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message);
  expect(requests).toHaveBeenCalledTimes(4);
});

it("não repete não encontrado ou limite ao sair do campo", async () => {
  mount();
  for (const cep of ["00000123", "98000123"]) {
    await enter(cep);
    await waitFor(() => expect(screen.getByRole("status")).not.toHaveTextContent("Buscando"));
    await userEvent.setup().tab();
  }
  expect(requests).toHaveBeenCalledTimes(2);
});

// Ajuste do Claude (revisão da T-0067): "fora do ar" e "limite" não ficam guardados; o "não existe", sim.
it("fora do ar e limite não ficam guardados: digitar o mesmo CEP de novo consulta de novo", async () => {
  mount();
  for (const cep of ["99000123", "98000123", "00000123"]) {
    await enter(cep);
    await waitFor(() => expect(screen.getByRole("status")).not.toHaveTextContent("Buscando"));
    await enter("57035123");
    await found();
    await enter(cep);
    await waitFor(() => expect(screen.getByRole("status")).not.toHaveTextContent("Buscando"));
  }
  // 99… e 98…: 2 consultas cada; 00…: 1 (guardado); 57035123: 1 (guardado).
  expect(requests).toHaveBeenCalledTimes(6);
});

it("anuncia a busca e ignora resposta antiga, inclusive se o CEP voltar ao original", async () => {
  mount();
  addressesMockControls.delayMs = 120;
  fireEvent.change(input("CEP"), { target: { value: "57035123" } });
  expect(screen.getByRole("status")).toHaveTextContent("Buscando o endereço…");
  expect(input("CEP")).toBeEnabled();
  addressesMockControls.delayMs = 0;
  fireEvent.change(input("CEP"), { target: { value: "57035456" } });
  await found();
  expect(input("Logradouro")).toHaveValue("Rua Simulada 456");
  fireEvent.change(input("CEP"), { target: { value: "57035123" } });
  await waitFor(() => expect(input("Logradouro")).toHaveValue("Rua Simulada 123"));
  await userEvent.setup().type(input("Logradouro"), " manual");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 140));
  });
  expect(input("Logradouro")).toHaveValue("Rua Simulada 123 manual");
});

it("descarta a resposta ao apagar CEP e não rouba foco ou sobrescreve edição durante busca", async () => {
  mount();
  addressesMockControls.delayMs = 100;
  fireEvent.change(input("CEP"), { target: { value: "57035123" } });
  fireEvent.change(input("CEP"), { target: { value: "57035" } });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  expect(input("Logradouro")).toHaveValue("");
  expect(screen.getByRole("status")).toHaveTextContent("Digite o CEP");
  fireEvent.change(input("CEP"), { target: { value: "57035456" } });
  await userEvent.setup().type(input("Logradouro"), "Rua manual");
  await found();
  expect(input("Logradouro")).toHaveValue("Rua manual");
  expect(input("Logradouro")).toHaveFocus();
});

it("trocar a sessão descarta busca anterior e usa as novas permissões", async () => {
  const mounted = mount();
  addressesMockControls.delayMs = 100;
  fireEvent.change(input("CEP"), { target: { value: "57035123" } });
  expect(screen.getByRole("status")).toHaveTextContent("Buscando o endereço…");
  mounted.rerender(
    <SessionProvider session={{ ...getMockSession(), permissions: [] }}>
      <Harness />
    </SessionProvider>,
  );
  expect(screen.getByRole("status")).toHaveTextContent("Digite o CEP");
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  expect(input("Logradouro")).toHaveValue("");
  addressesMockControls.delayMs = 0;
  await enter("57035-456");
  expect(await screen.findByText(C.problemCodeInfo("access.forbidden").message)).toBeVisible();
});

// Pedido do proprietário de 22/12/2026: um botão ao lado do CEP.
const button = () => screen.getByRole("button", { name: "Buscar endereço" });

it("botão: busca o CEP que já estava salvo, sem digitar de novo, e leva o foco ao Número", async () => {
  mount({ postalCode: "57035-123", city: "Recife" });
  expect(requests).not.toHaveBeenCalled();
  await userEvent.setup().click(button());
  await found();
  expect(requests).toHaveBeenCalledExactlyOnceWith("57035123");
  expect(input("Logradouro")).toHaveValue("Rua Simulada 123");
  expect(input("Cidade")).toHaveValue("Maceió");
  expect(input("Número")).toHaveFocus();
});

it("botão: não envia o formulário e não repete a busca em andamento nem a já respondida", async () => {
  mount();
  const submit = vi.fn((event: Event) => event.preventDefault());
  input("CEP").closest("form")!.addEventListener("submit", submit);
  addressesMockControls.delayMs = 60;
  fireEvent.change(input("CEP"), { target: { value: "57035123" } });
  const user = userEvent.setup();
  await user.dblClick(button());
  expect(screen.getByRole("status")).toHaveTextContent("Buscando o endereço…");
  await found();
  expect(input("Número")).toHaveFocus();
  await user.click(button());
  await found();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(submit).not.toHaveBeenCalled();
});

it("botão: CEP vazio ou incompleto pede os 8 números, sem consultar", async () => {
  mount();
  const user = userEvent.setup();
  await user.click(button());
  expect(screen.getByRole("status")).toHaveTextContent("Digite os 8 números do CEP para buscar o endereço.");
  expect(input("CEP")).toHaveFocus();
  await user.type(input("CEP"), "57035");
  await user.click(button());
  expect(screen.getByRole("status")).toHaveTextContent("Digite os 8 números do CEP para buscar o endereço.");
  expect(requests).not.toHaveBeenCalled();
});

it("botão: mostra o endereço do CEP e avisa o que manteve; com o campo apagado, preenche", async () => {
  mount();
  const user = userEvent.setup();
  await user.type(input("Logradouro"), "Rua escolhida");
  await enter("57035-123");
  await found();
  await user.click(button());
  expect(screen.getByRole("status")).toHaveTextContent(
    "Endereço do CEP: Rua Simulada 123, Bairro Simulado, Maceió/AL. Mantivemos o que já estava em Logradouro. Para trocar, apague o campo e busque de novo.",
  );
  expect(input("Logradouro")).toHaveValue("Rua escolhida");
  await user.clear(input("Logradouro"));
  await user.click(button());
  await found();
  expect(input("Logradouro")).toHaveValue("Rua Simulada 123");
});

it("botão: tenta de novo quando a consulta estava fora do ar", async () => {
  mount();
  await enter("99000-123");
  await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message);
  const before = requests.mock.calls.length;
  await userEvent.setup().click(button());
  await waitFor(() => expect(requests.mock.calls.length).toBeGreaterThan(before));
  expect(await screen.findByText(C.problemCodeInfo("address.cep_lookup_unavailable").message)).toBeVisible();
});

it("botão: a resposta não tira o foco de quem já está em outro campo", async () => {
  mount({ postalCode: "57035-123" });
  addressesMockControls.delayMs = 60;
  const user = userEvent.setup();
  await user.click(button());
  await user.click(input("Complemento"));
  await found();
  expect(input("Complemento")).toHaveFocus();
});
