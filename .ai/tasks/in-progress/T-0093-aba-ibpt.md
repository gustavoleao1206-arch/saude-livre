---
id: T-0093
titulo: Aba Transparência tributária – IBPT
branch: feature/claude-fiscal-ibpt
worktree: ../saude-livre-worktrees/fiscal-ibpt
base: develop@988d6004
contrato: 0.63.0 (`fiscal-ibpt.ts`)
depende_de: []
criada_em: 2026-12-18
---

# T-0093 — Aba Transparência tributária – IBPT

## Objetivo

Item 6 do pedido do proprietário de 15/12/2026 (ADR-0049, etapa 2): a aba 7 da configuração fiscal passa a ter, por CNPJ,
o token, a consulta, a importação do CSV, o preenchimento manual, a volta à tabela automática e o histórico.

## Arquivos reservados (trava)

- `apps/web/src/features/fiscal/`: `settings.tsx`, `config-panels.tsx` e `ibpt*.tsx`;
- `apps/web/tests/fiscal/ibpt*.test.tsx`.

A T-0092 anda ao mesmo tempo em outra worktree e reserva `shared.tsx`, `distribution*` e a página
`fiscal/emitidas-e-recebidas`: não mexer neles aqui.

## Telas, estados e permissões

### 1. O pedido

O proprietário pediu a seção "Transparência tributária – IBPT" (Lei 12.741/2012 e Decreto 8.264/2014), por CNPJ, com: ativar
a integração; token; CNPJ; estado; município; NBS; código do serviço; percentuais federal, estadual e municipal; fonte;
versão da tabela; última atualização; início e fim da vigência. E os botões: Testar conexão; Consultar tributação; Atualizar
tabela; Sincronizar agora; Importar tabela CSV; Restaurar configuração automática.

São tributos **aproximados**, só para informar o consumidor. Não são o ISS, o IBS nem a CBS devidos. Diga isso uma vez.

### 2. O que já existe

- A aba 7 (`case "ibpt"`) em `src/features/fiscal/settings.tsx`, com os três percentuais digitados
  (`national.approximateTaxes`), a prévia do texto e o aviso "chega na próxima etapa".
- Auxiliares em `shared.tsx` (`useFiscal`, `useLoad`, `LoadState`, `Section`, `Result`, `Field`, `Table`, `dateTime`) e os
  painéis por aba em `config-panels.tsx`. O diálogo com motivo já existe em `tax-rules.tsx` (revogar).
- Componentes em `src/components/ui/` e `src/components/ds/`.

| Função da fachada | O que faz |
|---|---|
| `ibpt(id)` | A situação, a tabela em uso, a última consulta e as 30 cargas mais recentes |
| `updateIbpt(id, input)` | Liga, desliga e troca o token. Sem `token`, o guardado continua; `null` apaga |
| `syncIbpt(id, "test")` | Consulta o IBPT e mostra, sem guardar |
| `syncIbpt(id, "sync")` | Consulta e guarda a tabela nova |
| `importIbptTable(id, file)` | Envia o CSV oficial, com o nome original |
| `saveIbptRate(id, input)` | Preenchimento manual, com motivo |
| `restoreIbpt(id, { reason })` | Encerra o manual e volta à tabela automática |

Permissão: a da página (`fiscal.settings.manage`, rede).

### 3. A aba

O painel do IBPT é separado do formulário das outras abas: tem as próprias ações e não entra no "Salvar" da configuração.

**3.1 Situação**, no topo:
- o rótulo de `FISCAL_IBPT_STATUS_LABELS` com ícone e texto (a cor nunca é o único sinal);
- da tabela em uso (`current`): os três percentuais com vírgula, a versão, a vigência (início e fim), a fonte
  (`FISCAL_IBPT_RATE_SOURCE_LABELS`) e quando foi carregada e por quem (`userId` nulo = "rotina automática");
- o que se consulta: CNPJ, estado, município (IBGE) e NBS. Vêm da configuração do CNPJ e aqui são só de leitura. Falta o NBS
  ou o município: "Preencha {o NBS | o município} na aba {nome}", com o link para a aba;
- a última consulta (`lastCheckedAt` e `FISCAL_IBPT_RESULT_LABELS`) e a próxima (`nextCheckAt`), quando houver;
- `expiring` e `expired`: alerta com o vencimento e "Atualize a tabela".

**3.2 Integração:**
- o interruptor "Consultar o IBPT automaticamente". Explique: "Uma vez por dia. A nota nunca espera o IBPT.";
- o token num campo de senha (`type="password"`, `autocomplete="off"`), **sempre vazio**. Com um guardado: "Token guardado
  desde {data}. Cole outro só para trocar." e "Apagar token", com confirmação;
- "O token é gratuito, um por CNPJ, no site deolhonoimposto.ibpt.org.br.";
- "Salvar integração", com a `version` atual. Conflito: recarregue com aviso, como na configuração. Limpe o campo do token
  depois de salvar, de falhar por conflito e de sair da aba.

**3.3 Ações:**
- "Testar conexão" e "Consultar tributação" fazem a mesma chamada (`test`): junte num botão só, "Testar e consultar
  tributação". Mostre os percentuais, a versão e a vigência da resposta, com "Consulta de teste: nada foi guardado.";
- "Atualizar tabela" e "Sincronizar agora" também são a mesma (`sync`): um botão, "Atualizar tabela agora".
  `updated` = "Tabela atualizada"; `unchanged` = "A tabela já estava em dia";
- sem token guardado, os dois ficam desabilitados, com o motivo ao lado;
- "Importar tabela CSV": um arquivo `.csv`, até 5 MB. Ajuda: "Baixe a tabela do estado no site do IBPT e envie sem abrir no
  Excel e sem mudar o nome.";
- "Preencher manualmente": diálogo com os três percentuais, o início e o fim da vigência, a versão e o motivo, com
  `FiscalIbptManualRateSchema` (a vírgula vira ponto antes de enviar, como nos outros percentuais). Aviso: "Vale antes da
  tabela automática, até vencer ou você restaurar.";
- "Restaurar configuração automática": só com um manual em uso, com confirmação e motivo;
- toda falha mostra a mensagem da API. Depois de uma falha de consulta, recarregue a situação: **a tabela guardada continua
  à vista**.

**3.4 Percentuais digitados** (`national.approximateTaxes`, do formulário): ficam num bloco recolhido, "Percentuais usados
só sem tabela do IBPT vigente", aberto quando não há tabela em uso. Continuam obrigatórios com o emissor nacional ligado,
como hoje. A prévia do texto usa a tabela em uso, se houver. Tire o aviso "chega na próxima etapa".

**3.5 Histórico:** as 30 cargas numa tabela (data, quem, fonte, versão, vigência, os três percentuais e, nas encerradas, por
quem, quando e o motivo). No celular, cartões ou rolagem dentro da tabela, nunca da página.

**3.6 Histórico de alterações (aba 11):** inclua os eventos `fiscal_ibpt_settings` (com `entityId` = o CNPJ) e
`fiscal_ibpt_rate`.

### 4. O que não fazer

- Não invente, sugira nem preencha percentual. Nada de zero como padrão nem de "valores de exemplo" no formulário.
- O token não vai para URL, `console`, storage, estado global nem mensagem de erro.
- Não mude a fachada, os mocks, `src/lib/**`, `components/ui/**`, `components/ds/**`, os contratos nem os E2E. Se faltar
  algo neles, escreva no relatório.
- Nada de CNPJ real em código ou teste.

### 5. Critérios de aceite e testes

- As quatro situações (`valid`, `expiring`, `expired`, `missing`) e os estados carregando, erro e sem permissão.
- Testes de componente em `tests/fiscal/`, com a API fictícia (`getFiscalStore(session).ibptAnswers[cnpj]` controla a
  resposta do IBPT): ligar sem token; token que não volta; testar sem guardar; atualizar; IBPT fora do ar com a tabela à
  vista; CSV de outro estado; manual e restauração; conflito de versão.
- `axe` sem violação; 375 px sem rolagem lateral; claro e escuro; foco de volta ao botão depois de cada diálogo.
- Comandos: `pnpm --filter @sl/web lint`, `pnpm --filter @sl/web typecheck`, `pnpm --filter @sl/web test` e
  `pnpm --filter @sl/web build`.

## Histórico
- 2026-12-18 — criada (pending).
- 2026-12-18 — em andamento com o Claude Code (ADR-0051).
- 2026-12-18 — tela pronta e revisada (`.ai/reports/T-0093-review.md`); CI verde.
- 2026-12-18 — `develop` 68438d08 trazida para a branch (b83632ae), CI 50336551447 verde; a sessão principal integra.
