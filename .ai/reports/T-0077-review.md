# T-0077 — Revisão do Claude (escolher a vacina ao agendar)

**Parecer: aprovada na primeira rodada.** Commit 11b0d4f6 na `feature/codex-T-0077-vacina-ao-agendar`, com merge na
`feature/claude-agenda-vacinas` (3d9f796a).

## Pedido

O proprietário escreveu em 08/12/2026: "No agendamento faltou incluir qual vacina ou vacinas o paciente vai tomar".

A seção de doses só oferecia as doses compradas e as vacinas com preço vigente na unidade. Com nenhuma das duas, não
havia vacina para escolher.

A correção tem duas partes:
- **API, do Claude:** contratos 0.52.0, com `GET /appointments/vaccine-options`;
- **tela, do Codex:** esta tarefa.

## Escopo

- `node scripts/scope-guard.mjs --base feature/claude-agenda-vacinas --branch feature/codex-T-0077-vacina-ao-agendar`
  verificou 5 arquivos, todos no escopo de T-0077:
  - `dose-picker.tsx`, `new.tsx`, `shared.tsx`;
  - `tests/appointments/screens.test.tsx`;
  - o relatório.
- Sem `--base`, o guarda compara com o `develop` local, que estava atrasado (05ae532b). Por isso acusou 340 arquivos
  dos merges anteriores. Não era alteração do Codex.
- Nenhuma dependência nova. Nenhuma mudança na fachada, nos mocks, nos contratos nem nos E2E.

## Leitura do diff

- **`useDoseOptions`:** troca `sales.currentPrices` por `api.vaccineOptions({ unitId })`. As doses compradas e as
  próximas doses do cartão continuam como estavam.
- **"2. Qual vacina?":**
  - "Doses já compradas", com as mesmas regras: pacote vencido e dose já escolhida ficam desabilitados;
  - "Vacinas do catálogo", com a busca "Buscar vacina" (`type="search"`, rótulo visível, `C.normalizeCatalogName` nos
    dois lados) e a contagem em `aria-live`;
  - as sugeridas pelo cartão vêm primeiro, com o selo em texto. A ordenação é estável;
  - a lista rola por dentro (`max-h-80`), é focável e tem nome acessível;
  - mensagens para catálogo vazio e para busca sem resultado.
- **Rótulos dos botões:** mantêm o formato dos E2E: `Adicionar {nome} · {preço | sem preço na unidade} · A vender`.
- **`SelectedDose.kind` (`purchased` | `to_sell`):**
  - corrige a armadilha: sem `price`, a vacina sem preço apareceria como "Dose comprada";
  - o aviso "Sem preço nesta unidade: …" tem texto e ícone com `aria-hidden`;
  - o corpo enviado à API não mudou: `{ entitlementId }` ou `{ vaccineId }`.
- **`Loading`:** ganhou `retryLabel` e `type="button"`. Antes, "Recarregar" dentro do formulário do encaixe o enviava.
  É uma correção a mais, bem-vinda.
- **`new.tsx`:** a dose comprada que chega pelo link entra como `kind: "purchased"`. O `fit-in-dialog.tsx` usa o mesmo
  componente sem mudança.

## Segurança, permissões e LGPD

- A lista vem de `appointments.manage` na unidade. A API recusa a unidade fora do vínculo. O teste da API cobre a
  Recepção (permitida), o Aplicador (403) e a outra unidade (400). A matriz de isolamento cobre a outra rede.
- O termo da busca fica só no estado do componente: não vai para URL, storage nem `console`.
- Nenhum preço é calculado na tela. Sem preço, o agendamento segue, e a venda na chegada continua exigindo preço
  (`sale.price_not_found`).

## Acessibilidade e responsividade

- Rótulo visível na busca, contagem anunciada, botões com nome único, a situação em texto e foco visível na lista.
- O Codex não conseguiu abrir o servidor no sandbox (EPERM na porta). O Claude acrescentou ao E2E de ponta a ponta:
  - a verificação de 375 px sem rolagem lateral, com a vacina sem preço escolhida e o aviso na tela;
  - o título novo ("2. Qual vacina?").

## Testes executados pelo Claude

| Verificação | Resultado |
|---|---|
| `vitest run tests/appointments` (web) | 4 arquivos, 141 testes, verde |
| `pnpm --filter @sl/web lint` e `typecheck` | verde |
| `vitest run` (web, suíte inteira, depois do merge) | 190 arquivos, 3.309 testes, verde |
| `vitest run` (contratos) | 28 arquivos, 407 testes, verde |
| `agenda-m07c.e2e.test.ts` no banco `sl_integ_test` (testes da agenda na API) | 7 testes, verde (inclui o novo, 0.52.0) |
| Isolamento na API (`test/isolation`) | 18 testes, verde (a rota nova na matriz) |

| Suíte inteira da API (`sl_integ_test`) | 1.656 testes verdes, 30 pulados. A eliminação da rede estourou os 20 s com a máquina carregada pelo E2E com mocks; sozinha, passou com 22 de 22 |
| E2E de ponta a ponta (`sl_integ_test`, portas 3192/3392) | 94 verdes, 4 pulados (o dia fechado e a redefinição de senha), com a vacina sem preço agendada pela tela e conferida a 375 px |
| E2E com mocks (porta 3193) | 358 verdes |
