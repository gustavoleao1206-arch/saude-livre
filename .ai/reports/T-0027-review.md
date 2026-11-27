# Revisão da T-0027 (Claude): telas dos pacotes do M09

**Parecer: aprovada (27/11/2026, rodada 2).**
- **Integração:** feita na branch `feature/claude-m09-pacotes` (merge `674d331`, commit `5a0c621`).
- **Do Claude:** a rota `pacotes` na lista de sessão, as rotas da API fictícia e o E2E vêm logo depois, no mesmo envio ao `develop`.

A retomada foi pedida pelo Luis em 27/11, repassada pelo Arnon. A sessão principal mandou seguir para a T-0027 depois de conferir a C-19. A API do M09 é do Claude (ADR-0016; contratos 0.14.0 a 0.14.3).

## Rodadas

### Rodada 1

**O que o Codex fez:**
- **Catálogo:** lista, novo pacote, detalhe com as versões e o preço, edição, nova composição, desativar e reativar.
- **Termo:** rascunho e publicação.
- **Venda:**
  - o pacote no preço e na venda, com a composição, a economia e os avisos;
  - o termo para assinatura;
  - as doses na venda e no paciente.
- **Troca e cancelamento:** a troca de vacina e o cancelamento pelas doses, com `packageRefundCents`.
- **Mocks e textos:** os mocks de pacotes e de vendas, os rótulos de auditoria e os perfis do mock.

**O que a revisão achou:**
- **Troca de vacina:** o diálogo lia o catálogo do estoque (`stock.read`), que a Recepção e o Caixa não têm. O Claude criou a leitura `GET /dose-entitlements/:id/package-swap-options` (contratos 0.14.3, `de6cde9`).
- **Pedidos do Codex que eram do Claude:**
  - a rota `pacotes` em `session-gate.ts`;
  - a API fictícia e os E2E.

### Rodada 2

**O que o Codex fez:**
- O diálogo de troca passou a usar `swapOptions`, com o aviso quando não há outra vacina da mesma linha.
- O mock ganhou a mesma regra da API, e vieram 6 testes novos.

**O que a revisão achou:** nada a corrigir.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 34 arquivos, todos no escopo da T-0027 |
| Prettier, lint, tipos, OpenAPI em dia e gitleaks | ✅ |
| Testes de componente do web | ✅ 1.976 (1.927 antes; 49 novos do Codex) |
| Testes dos contratos | ✅ 210 |
| Suíte da API | Ver o status da entrega (rodada com a 0.14.3) |
| E2E com mocks dos pacotes | ✅ 8 de 8 (`e2e/packages.spec.ts`) |
| Segurança e LGPD | ✅ Detalhes abaixo da tabela |
| Acessibilidade e largura | ✅ axe sem violações e sem rolagem horizontal em 375, 768 e 1440 px, claro e escuro. Telas conferidas: catálogo, novo pacote, detalhe, termo, a venda com as doses do pacote e a página do termo para assinatura |

**E2E dos pacotes, os casos:**
- larguras e temas;
- a Recepção só consulta;
- a venda completa: preço, rascunho com a composição, confirmação, "dose N de M", o aviso antes de pago e o termo para assinatura com o texto da versão gravada.

**Segurança e LGPD:**
- nenhum `dangerouslySetInnerHTML`, nenhum CPF e nenhum `localStorage` nas telas novas;
- o termo é texto puro;
- as páginas novas chamam `requireSession` e `SessionSync`;
- as ações escondidas são só de interface: quem decide é a API.

## Entregue pelo Claude nesta revisão

- **Rotas protegidas:** `src/lib/security/session-gate.ts` ganhou o segmento `pacotes`. O teste `session-gate.test.ts` volta a passar.
- **API fictícia:** `e2e/support/fake-commerce-api.ts` ganhou as rotas dos pacotes e do termo, a troca e as opções de troca, sobre o mock da T-0027, com o mesmo estado por mundo das vendas.
- **E2E:** `e2e/packages.spec.ts` (8 casos).

## Observações sem bloqueio

- **Termo para assinatura:** o aviso aparece como "Este documento não é nota fiscal", sem o ponto final do `RECEIPT_NOTICE`. É só o texto.
- **Detalhe do pacote:** o título é "Detalhes do pacote" e o nome fica no cartão. É coerente com as outras telas de detalhe.
- **Mock de aplicações:** continua com o estado dele e não simula `application.package_not_paid`. A regra vale na API, testada em `test/packages/package-sale.e2e.test.ts`, e a tela mostra a mensagem do problema.
- **E2E de ponta a ponta (`pnpm test:e2e:fullstack`):** não rodado.
  - O script apaga os dados do banco do `.env` (o `sl_dev` do Luis).
  - Contra o `sl_test`, ele disputaria o banco com a sessão do M07.
  - Fica para quando o banco puder ser usado sozinho.
