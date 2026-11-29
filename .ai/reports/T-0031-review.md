# Revisão da T-0031 (Claude): próxima dose no novo agendamento

**Parecer: aprovada (27/11/2026, rodada 1).** O commit `967d06d` foi mesclado na branch `feature/claude-proxima-dose`, que leva ao `develop` a API, os contratos 0.13.2 e esta tela.

Esta tarefa fecha a pendência da revisão da T-0028. A Recepção agenda (`appointments.manage`), mas não tem `applications.read` nem `stock.read`, por isso não via a sugestão de data, que vinha do cartão de vacinas e do catálogo.

## Entregue pelo Claude (`2c28f4b`)

- **A rota:** `GET /appointments/next-doses?unitId&patientId`, com `appointments.manage`.
  - Devolve a próxima dose de cada esquema: a linha do cartão, a dose, `due`/`upcoming`, `dueFrom`, a nota e as vacinas ativas do catálogo daquela linha.
  - Não traz o histórico de aplicações, as doses de outro local nem os dados da pessoa.
  - A leitura é auditada como `appointment.next_doses_viewed`; em `changes` vai só a contagem de linhas.
- **O cálculo:** a rota e o aviso `before_due_date` do agendamento usam a mesma função, `next-doses.ts`.
- **Contratos 0.13.2:** os esquemas, a fachada `AppointmentsData.nextDoses` e a rota na API fictícia dos E2E.
- **Testes da rota:**
  - e2e: a resposta só tem as quatro chaves; há o evento de auditoria; a pessoa inexistente dá 404;
  - matriz de isolamento: a pessoa de outra rede responde como inexistente e sem rastro, e a unidade de outra rede é recusada.

## Entregue pelo Codex

- A tela "Novo agendamento" usa só `api.nextDoses`:
  - em cada dose escolhida aparece "Pelo cartão: já pode tomar" ou "a partir de dd/mm/aaaa";
  - há uma lista recolhível "Próximas doses pelo cartão de vacinas";
  - os estados "sem data de nascimento" e "nenhuma dose prevista" têm mensagem própria;
  - saíram as chamadas ao cartão e ao catálogo.
- Correção de um efeito lateral que os testes acharam: o botão "Recarregar" do componente de estado submetia o formulário. A tela agora só cria o agendamento pelo botão com `type="submit"`.
- O mock implementa `nextDoses` com as regras da API. São 16 testes novos: 7 de tela e 9 do mock.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard --base feature/claude-proxima-dose`) | ✅ 6 arquivos, todos no escopo da T-0031 |
| Contratos, Prettier, lint, tipos, OpenAPI em dia, gitleaks, auditoria | ✅ |
| Testes | ✅ contratos 188, API 1.078 (2 pulados; 1 novo) e web 1.927 (16 novos) |
| E2E com mocks | ✅ 225 de 225 |
| E2E de ponta a ponta | ✅ 60 de 60 no `sl_test`. A primeira rodada falhou só no preparo do meu teste, porque o PATCH na vacina já estava na linha da gripe; o teste foi corrigido |
| LGPD | ✅ A resposta é mínima e a leitura auditada. Na URL só vão os identificadores, e o E2E de ponta a ponta confere que não sai nome nem CPF |

## Fica de fora

- **O botão "Recarregar" de `Loading`** (`features/appointments/shared.tsx`) não tem `type="button"`. Esta tela ficou protegida, mas outro formulário da agenda que use `Loading` dentro do `<form>` pode ter o mesmo efeito. Vale uma correção de uma linha numa próxima tarefa do Codex.
- **O mock não recalcula o calendário:** ele traz previsões sintéticas. O cálculo de verdade é testado na API e nos contratos.
