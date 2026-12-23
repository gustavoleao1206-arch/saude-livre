# T-0106 — parecer de revisão (Claude, 18/12/2026)

**Situação: aprovada em 23/12/2026, com os testes de banco verdes.** O texto abaixo é o de 18/12, quando eles ainda não tinham rodado.

## Revisão de 23/12/2026

- **Erro achado pelos testes de banco:** `POST /patients/sex-backfill` devolvia 500. O gatilho de `patients` exige a `version` subindo de
  1 em 1, e a rotina não a subia. Nada chegava a ser gravado. Corrigido; quem estiver com a ficha aberta é avisado ao salvar.
- **Dicionário:** só nomes brasileiros comuns, escolhidos sem olhar a base (repositório público), com teste contra nome em duas listas.
- **DataSUS:** o registro enviado à RNDS não leva o sexo. O único efeito na aplicação já existia: com sexo masculino, o campo "Condição
  maternal" abre em "Não se aplica". O campo fica à vista e o profissional pode mudar antes de registrar.

## O que foi revisto no diff inteiro

| Frente | Achado |
|---|---|
| Segurança / permissões | `admin.data.import` de rede (sensível, MFA) + `patients.write` na unidade ativa, iguais às do ADR-0040. O `assertCanWritePatients` repete a checagem do serviço das mães, não a afrouxa. |
| Tenant / RLS | A procura e a gravação rodam dentro de `TenantDb.run`, no tenant da sessão. Nenhum id de rede vem do corpo. As duas rotas entraram no teste de isolamento, com controle positivo (a vítima conta o próprio cadastro) e negativo (o atacante não conta o da outra rede, e a gravação que o contaria é recusada). |
| LGPD | Prévia, resposta e auditoria de fecho só têm contagens. A auditoria por cadastro grava `{ fields: ['sex'], source: 'first_name' }` — nome do campo e origem, nunca o valor, como nas demais edições. Nenhum nome sai da API nem aparece na tela. |
| Concorrência | Lotes de 50 numa transação, com `PatientStore.lock` nas linhas e reconferência dentro do lote. `expectedFillable` barra a divergência entre prévia e gravação (409, nada gravado). `Idempotency-Key` obrigatória, resposta guardável porque só tem contagens. |
| Não sobrescrever | O filtro é `sex: null` na busca **e** de novo no `findMany` do lote. `not_informed` é valor preenchido, não lacuna: fica intocado, e o teste cobre isso. |
| Acessibilidade | O card repete o padrão do irmão: `role="region"` com rótulo, `role="status"` no andamento e no resultado, `role="alert"` no erro, foco devolvido ao botão que abriu o diálogo. |
| Honestidade com quem usa | O diálogo diz, em palavras, que o valor é deduzido do primeiro nome e não informado pelo paciente. |

## Testes executados

```
apps/api  vitest test/patients/first-name-sex.test.ts  → 1 arquivo, 8 testes, passou
apps/web  vitest tests/admin/imports                   → 4 arquivos, 57 testes, passou
packages/contracts  vitest                             → 35 arquivos, 480 testes, passou
pnpm typecheck     → contratos, api e web: Done
pnpm lint          → contratos, api e web: Done
pnpm format:check  → All matched files use Prettier code style!
pnpm contracts:openapi → OpenAPI e tipos regenerados e commitados
```

## O que NÃO rodou, e por quê

`apps/api/test/patients/sex-backfill.e2e.test.ts` e `apps/api/test/isolation/routes.ts` **não rodaram**. O ambiente
desta sessão tem apenas PostgreSQL 16; o projeto exige o 18 (`compose.dev.yml`: `postgres:18.6-alpine3.24`), e a
primeira migração para em `function uuidv7() does not exist`. Subi um cluster 16 local só para confirmar que era isso,
e desliguei em seguida.

Portanto **`pnpm check --e2e` não foi executado por inteiro** e a definição de pronto (CLAUDE.md §6) ainda não está
atendida. A branch foi enviada; falta abrir o PR, porque a CI de branch de feature roda no pull request
(`scripts/push.sh`: "Branch de feature: a CI roda no pull request"). O `gh` desta sessão está sem token válido.

## Pendências antes do merge

1. Abrir o PR de `feature/claude-sexo-primeiro-nome` e esperar a CI verde (é ela que roda o `sl_test`).
2. Conferir, na saída da CI, os dois testes que faltam acima.
3. Mover a ficha para `completed/` e atualizar o `DEVELOPMENT_STATUS.md`.

## Decisão que é do proprietário

A consulta de CPF (ADR-0046/0047/0048) devolve `dadosCadastrais.sexo` da Assertiva — **dado de base cadastral, não
dedução**. Preencher a base inteira por ali seriam ~2.300 consultas pagas, com limite de uso: impacto financeiro, fora
da autoridade do Claude (CLAUDE.md §1). Esta rotina não fecha essa porta — como nunca sobrescreve, a consulta de CPF
pode depois corrigir e completar o que ficou.
