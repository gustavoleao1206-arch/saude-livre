# T-0069 — Revisão do Claude

## Rodada 1 (05/12/2026)

**Parecer:** aprovada. A rodada 2 veio de um pedido novo do proprietário, não de um defeito da entrega.

A base é a `feature/claude-cadastro-contatos` (develop 54d6ba3, contratos 0.43.0, sem mudança de contrato). O commit é
o 011a890.

### O pedido

O proprietário, com três capturas do formulário de cadastro: "exclua essa parte. nao precisa registrar autorizacao.
Retire o nome opcional. Em contatos tera: telefone, whatsapp e e-mail e retire o nome opcional de e-mail".

### Escopo

`scope-guard --base feature/claude-cadastro-contatos`: 10 arquivos, todos no escopo de `.ai/scope/T-0069.json`.
- **Novos:** `contact-fields.tsx` e `tests/patients/contact-fields.test.tsx` (19 testes).
- **Alterados:** `fields.tsx`, `form.tsx` e quatro testes de pacientes.
- **Apagado:** `initial-consents.tsx`.

### O que mudou

- **Sem os consentimentos no cadastro novo.**
  - `InitialConsents` sai do formulário, e o ajuste dele no "Remover responsável" sai junto.
  - A fachada continua mandando `initialConsents: []`, o padrão do contrato: a lista vazia não registra nada.
  - Os consentimentos seguem na página do paciente ("Consentimentos de comunicação"). Sem registro, a pessoa não
    recebe lembretes nem ofertas (a regra de sempre).
- **"Endereço"** sem "(opcional)".
- **Contatos: Telefone, WhatsApp e E-mail** (`ContactFields`), no paciente e no responsável novo.
  - Os dois números viram a lista `phones` do contrato: os iguais viram um telefone com WhatsApp; os vazios não vão.
  - **A exibição não grava:** salvar sem mexer devolve os telefones como estavam, inclusive dois com WhatsApp.
  - Os erros de `phones.N.number` aparecem no campo que gerou o número.
  - O valor inicial vazio do responsável novo (`[{ number: "", whatsapp: true }]`) vira `[]`.
  - A ajuda: "Informe ao menos o telefone ou o WhatsApp." (maior) ou "O menor utiliza os telefones dos responsáveis."

### Segurança e LGPD

- **Nenhum dado pessoal em console, storage ou URL.**
- **Sem consentimento registrado no cadastro, nenhuma comunicação é autorizada.** Retirar a seção não amplia nada.

## Rodada 2 (05/12/2026)

**Parecer:** aprovada. O commit é o 9476f44, integrado no ef57207.

### O pedido

"nao precisa informar qual unidade cadastrou", com a captura da coluna "Unidade do cadastro".

### O que mudou

`scope-guard`: 14 arquivos no escopo. A unidade do cadastro sai de quatro lugares:
- da tabela "Todos os pacientes" (o cabeçalho, a célula e o esqueleto de carregamento);
- da `PersonList` (busca e escolha de responsável);
- da janela "Provável duplicidade";
- do cabeçalho do cadastro.

O **filtro** "Unidade do cadastro" da lista fica: ele não mostra a unidade de ninguém.

### Os ajustes do Claude

`e2e/patients.spec.ts`, `e2e/patients-real.spec.ts` e `e2e/patients-consents.spec.ts` foram atualizados para os
campos "Telefone" e "WhatsApp" e para o cadastro novo sem consentimentos (commit 037be99).

### Verificação

| Comando | Resultado |
| --- | --- |
| `pnpm --filter @sl/web lint` | Aprovado |
| `pnpm --filter @sl/web typecheck` | Aprovado |
| `pnpm --filter @sl/web test` | Aprovado: 179 arquivos, 3.151 testes |
| `prettier --check` (src e tests do web) | Aprovado |
| Playwright com a API fictícia: `patients.spec.ts` e `patients-consents.spec.ts` | Aprovado: 20 testes, com o axe e as larguras de 375, 768 e 1440 px |
| Revisão visual (Playwright, temporária): edição e cadastro novo a 375 px, lista a 1440 px, claro e escuro | Aprovada |
| Fila de ponta a ponta (`E2E_FULLSTACK=1`, banco `sl_integ_test`) | Resultado no histórico da tarefa |

### Observação, anterior a esta tarefa

O telefone gravado em E.164 aparece como `+5582…` no formulário de edição, como antes. A página do paciente formata com
`formatPhone`. A navegação estrutural "Pacientes › Pacientes" repete a chave `Pacientes` (aviso do React só no modo de
desenvolvimento).
