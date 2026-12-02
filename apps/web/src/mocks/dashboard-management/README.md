# Mock do painel gerencial

`createDashboardManagementMock(session)` implementa `DashboardManagementData` para Vitest e a API fictícia de E2E. A tela usa a fachada real; o mock deve ser injetado pelo teste.

Os dados são sintéticos e determinísticos: agregados diários por unidade, sem pessoas, rede, relógio ou persistência. Consultas passam pelos esquemas do contrato via `parseInput` (erros `validation_failed` por campo); respostas passam por `parse`. Sem permissão ou com unidade fora do alcance, retorna `access.forbidden`.

Receita, custo, despesas, resultado, margem e séries são coerentes. Todo detalhamento soma o indicador, inclusive por dia/unidade e nas doses inteiras. Vacinas sem custo têm `zeroCost`. Estoque e vencidos representam uma posição fictícia fixa em 02/12/2026.

A sessão só informa permissões efetivas na unidade ativa e na rede. Sem permissão de rede, o mock limita as unidades à ativa; a API real resolve todas as unidades autorizadas quando `unitId` é omitido.
