# T-0090 — Parecer de revisão (Claude)

**Tarefa:** configuração fiscal em 11 abas, descrição automática, IBS/CBS por vigência, prévia da nota e retrato no detalhe (ADR-0049, contratos 0.60.0)
**Branch:** `feature/codex-T-0090-configuracao-fiscal-em-abas` (a partir de `feature/claude-fiscal-nfse-descricao` b05be7fc) · **Data:** 15/12/2026
**Decisão:** ✅ aprovada na rodada 2.

## Rodada 1 — ⚠️ correções pedidas (`.ai/prompts/codex/T-0090-r2.md`)

### 1. Escopo

- Comando: `node scripts/scope-guard.mjs --base feature/claude-fiscal-nfse-descricao --branch feature/codex-T-0090-configuracao-fiscal-em-abas`.
  Resultado: 14 arquivos, todos dentro de `.ai/scope/T-0090.json`. A base é a branch fiscal: contra a `develop`, o guarda
  acusaria os contratos 0.60.0, que são do Claude.
- Nenhum arquivo proibido tocado: `data.ts`, mocks, `lib`, `components/ui`, `ds`, `e2e`, `packages`.
- Arquivos novos:
  - `config-controls.tsx`, `config-panels.tsx`, `description-settings.tsx`, `note-content.tsx`, `sale-preview.tsx` e `tax-rules.tsx`;
  - o teste `tests/fiscal/configuration-screens.test.tsx` (14 testes).
- Arquivos alterados: `settings.tsx`, `national-settings.tsx`, `sale-section.tsx`, `detail.tsx` e os testes `screens` e `national-screens`.

### 2. Verificação executada pelo Claude (saída conferida)

| Comando | Resultado |
|---|---|
| `pnpm --filter @sl/web lint` | 0 |
| `pnpm --filter @sl/web typecheck` | 0 |
| `pnpm --filter @sl/web test` | 214 arquivos, **3.711 testes**, todos passando |
| `playwright test e2e/commerce.spec.ts` (dev, com mocks) | 12 de 13 passaram. Os 6 de axe e largura (claro e escuro; 375, 768 e 1440 px) incluem `/fiscal/configuracao`. |
| Teste visual provisório (fora do repositório): as 11 abas em 375 px, claro e escuro, com axe e largura | **as 11 abas passaram** nos dois temas |
| O mesmo teste, na prévia da nota em 375 px | **falhou**: axe `list` e tabela espremida (itens 1 e 2 abaixo) |

Sobre o teste do caixa, "Gerente consulta cancelamentos e diferenças…" (`commerce.spec.ts:285`):
- No modo de desenvolvimento (`next dev`), falhou 2 de 3 vezes nesta branch, com `ERR_ABORTED`: a tela volta ao login logo depois da troca de perfil. Na branch base passou 3 de 3.
- O teste não passa pelas telas fiscais, e o próprio arquivo registra essa corrida na troca de perfil.
- Na bateria completa no modo da CI (build de produção), **passou de primeira**. Era a lentidão de compilar no modo de desenvolvimento, não a mudança.

E2E completos com mocks, no modo da CI (`CI=1 playwright test --project=chromium`, build de produção): **358 passaram**,
nenhum instável, em 2,6 min.

### 3. Segurança e LGPD

- **URL.** Só `?aba=` e `?cnpj=<legalEntityId>` (um UUID). Nenhum CNPJ, CPF, nome ou valor na URL.
- **Armazenamento local, console e HTML cru.** Nenhum `localStorage`, `sessionStorage`, `console.*` nem `dangerouslySetInnerHTML` nos arquivos fiscais.
- **Dados do paciente na descrição (LGPD).**
  - Os 4 campos sensíveis começam desligados (padrão dos contratos).
  - Ligar um deles abre uma confirmação que explica quem recebe a nota, e que a prévia mascara o CPF mas a nota leva o CPF inteiro.
  - O exemplo do editor usa só dados fictícios (`Paciente Fictício Exemplo`, CPF de zeros) e `maskPersonalData: true`.
- **Prévia.**
  - O tomador vem da API já mascarado.
  - "Emitir nota fiscal" só aparece com `canEmit` da API, sem nota existente e com `canWriteAt(sale.unitId)` (`fiscal.write` na unidade).
  - Há confirmação e trava contra duplo clique. A emissão continua sendo "pôr na fila", e a API é a barreira real.
  - A prévia não reserva numeração (está escrito na tela).
- **Permissões na interface.**
  - Configuração: só quem tem `fiscal.settings.manage`.
  - Histórico: só com `admin.audit.read`; sem a permissão, a aba explica.
  - "Editar informações permitidas" (na prévia): só com `fiscal.settings.manage`.
- **Concorrência.**
  - A configuração e a descrição mandam `version`.
  - Num conflito, a tela recarrega e avisa.
  - Trocar de CNPJ com alterações não salvas pede confirmação, inclusive pelo voltar do navegador.
- **Regras de IBS/CBS.**
  - Não há regra fixa no código: "Preencher com os valores de 2026" só preenche o formulário. O texto pede para conferir com o contador, e quem salva é o administrador.
  - Para corrigir, revoga-se com motivo (de 5 a 300 caracteres) e cadastra-se de novo.
  - A simulação de R$ 580,00 usa `computeIbsCbs` dos contratos.
- **Produção.** O ambiente "Produção" continua recusado pela API. A tela avisa que a produção emite nota com valor fiscal e só vale com o OK do proprietário e do contador.

### 4. Correções pedidas (rodada 2)

1. **Prévia em 375 px (bloqueante).** O `[overflow-wrap:anywhere]` no contêiner raiz espreme a tabela de linhas, que sai quebrada letra por letra. Pedido: aplicar só nos blocos de texto e fazer a tabela rolar dentro da região.
2. **Axe `list` na prévia (bloqueante).** O `<li role="alert">` deixa de ser item de lista. Pedido: mover o `role="alert"` para um elemento interno.
3. **Regressão: botão "Usar o sugerido (030101)" do cIndOp removido.** É uma função que já existia e o valor é o da empresa. Pedido: devolver o botão e o teste que clicava nele.
4. **Acessibilidade.** Sumiram o `aria-required` (com o emissor ligado) e as explicações ligadas aos campos (`help`). Pedido: devolver ambos. Os balões `?` ficam só como complemento, sem texto repetido.
5. **Tabelas vazias.** Alíquotas, classificações e sequências da DPS aparecem sem mensagem. Pedido: uma frase para cada uma.
6. **Link "Abrir …" do diagnóstico.** O link não leva o `cnpj`. Pedido: incluí-lo no `href`.

### 5. Pontos observados (não bloqueiam)

- O mock fiscal não grava eventos de auditoria: o teste do histórico usa um `listAuditEvents` simulado. Com a API real, a
  auditoria já existe (as 4 entidades são auditadas). Quem decide ligar a auditoria no mock é o Claude, dono dos mocks.
- O aviso de produção virou texto fixo. Antes aparecia só ao escolher "Produção". Aceito.
- Em 375 px, a lista de abas rola na horizontal e mostra 2 abas por vez. Aceito: o axe passou e a ordem das abas segue a numeração.

## Rodada 2 — ✅ aprovada

O Codex aplicou as 6 correções sem sair do escopo. Comando do guarda: `scope-guard --base feature/claude-fiscal-nfse-descricao`.
As mudanças ficaram em 10 arquivos, os mesmos da rodada 1. O que mudou em cada ponto:

1. **Prévia.**
   - O `overflow-wrap:anywhere` ficou só nos textos livres: descrição, informações complementares, prestador e tomador.
   - As tabelas de linhas e de tributos rolam dentro da própria região, com as colunas curtas sem quebra.
2. **Conferência.** O `<li>` voltou a ser item de lista, e o `role="alert"` foi para um `<p>` interno.
3. **cIndOp.** O botão "Usar o sugerido (030101)" voltou e só preenche o campo. O teste da Produção Restrita volta a clicar nele.
4. **Campos do emissor.**
   - Com o emissor ligado, `aria-required` em NBS, série da DPS, CST, cClassTrib e nos 3 tributos aproximados.
   - As explicações voltaram como `help`, ligadas ao campo. O `Digits` aceita `required`, e o `ToggleField`, `help`.
   - O balão repetido da espera pela aplicação saiu.
5. **Tabelas vazias:** "Nenhuma alíquota cadastrada.", "Nenhuma classificação cadastrada." e "Nenhuma sequência usada ainda.".
6. **Diagnóstico.** O link "Abrir …" leva `aba` e `cnpj` (o UUID). Clique com modificador abre em outra aba, como um link comum.

Testes novos em `configuration-screens.test.tsx` (4): o cIndOp, o obrigatório nos dois ambientes com as descrições
acessíveis, as tabelas vazias e a lista da conferência.

### Verificação executada pelo Claude (saída conferida)

| Comando | Resultado |
|---|---|
| `pnpm --filter @sl/web lint` · `typecheck` | 0 · 0 |
| `pnpm --filter @sl/web test` | 214 arquivos, **3.715 testes**, todos passando |
| `prettier --check` (fiscal) · `git diff --check` | 0 · 0 |
| Teste visual provisório em 375 px: as 11 abas nos 2 temas e a prévia, com axe e largura | **3/3** — a tabela da prévia rola na horizontal, sem palavra quebrada |
| E2E com mocks, modo da CI (`CI=1 playwright test --project=chromium`, build de produção) | **358 passaram**, nenhum instável |

Aprovada: commit 5e1c330a na branch do Codex ("[T-0090, implementado pelo Codex, revisado pelo Claude]"), integrada em
`feature/claude-fiscal-nfse-descricao`. Os pontos não bloqueantes da seção 5 continuam valendo.
