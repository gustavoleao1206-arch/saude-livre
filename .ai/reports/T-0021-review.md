# Revisão da T-0021 (Claude): telas do M08

**Parecer: aprovada (22/11/2026).** Mesclada no `develop`.

As telas usam a API do M08 (ADR-0013), pela fachada `features/applications/data.ts`.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 19 arquivos, todos no escopo da T-0021 |
| `pnpm check --e2e` (Prettier, lint, tipos, OpenAPI, segredos, auditoria) | ✅ |
| Vitest | ✅ contratos 159, web 1.795, API 986 |
| E2E com mocks e axe | ✅ 215 de 215 (sem E2E novos: a API fictícia das aplicações é do Claude, na C-17) |
| LGPD | ✅ nada em `localStorage`, `sessionStorage`, console ou parâmetro de URL; o histórico só carrega no clique |

## Entregue

- **Fila da unidade:** os direitos de dose pendentes.
- **Aplicação em passos:**
  - pessoa e responsável do menor;
  - triagem, com bloqueio e motivo;
  - lote FEFO, ou outro lote com motivo;
  - dose, via e local;
  - comprovante.
- **Caderneta no detalhe do paciente:**
  - histórico com leitura auditada;
  - estornadas riscadas;
  - estorno por outra pessoa;
  - impressão.
- **Registro profissional** no detalhe do usuário e rótulos de auditoria novos.
- **Mock** com as regras da API.

## Pendências

- **C-17:**
  - API fictícia das aplicações para os E2E com mocks;
  - E2E de ponta a ponta da aplicação;
  - roteiro "Testar a Etapa 5".
- Validação da triagem pelo responsável técnico (D2).
