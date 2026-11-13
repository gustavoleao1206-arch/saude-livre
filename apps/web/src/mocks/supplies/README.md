# Suprimentos — mock em memória (T-0008)

As fachadas de catálogo, fornecedores e compras delegam a estes módulos. Dados são inteiramente sintéticos. Uma loja por `session.tenant.id`, compartilhada pelos perfis no mesmo contexto JavaScript. Navegação pelo Next preserva a loja; recarregar a página, abrir outra aba ou reiniciar o processo restaura as sementes. Nenhum dado é colocado em storage, URL ou console. A C-11 substitui as fachadas pela API real.

## Sementes

- Quatro vacinas, uma desativada; seis apresentações (uma multidose, uma travada pelo uso nos pedidos e uma desativada).
- Quatro fornecedores, com licenças válida, a vencer em 15 dias, vencida ontem e sem validade. A situação é recalculada com `supplierLicenseStatus` em cada leitura, usando o dia no fuso da unidade ativa.
- Oito pedidos, um por situação do contrato. O pedido 2 foi submetido pelo Gerente (Bruno Modelo): Administrador e Financeiro podem aprová-lo; o pedido 5 tem 40 de 100 doses recebidas.
- Gerente: R$ 20.000,00. Financeiro e Administrador: sem limite. A atualização substitui a tabela inteira; papéis omitidos ficam sem alçada.

## Regras

Validação de entrada/saída pelos contratos 0.4.2; cópias nas respostas; tenant e unidades visíveis; permissão de rede para catálogo, fornecedores e alçadas; versões nas alterações; nome de vacina normalizado sem acentos/caixa e com dígitos (`normalizeCatalogName`); GTIN e CNPJ únicos; validação conjunta da faixa e multidose inclusive em PATCH parcial; fatores travados após primeiro pedido; vacina/apresentação/fornecedor inativos e licença bloqueante; 1–50 itens sem repetição; dinheiro em texto, cálculos com BigInt e `lineTotalCents`; transições do contrato, motivos obrigatórios; autores, editores e todos os submetedores não aprovam; maior alçada entre vínculos aplicáveis; ações e fila calculadas para o usuário; aviso somente em pedido submetido que cabe na alçada com valor, quando a soma em 30 dias de submetidos, aprovados, enviados, parcialmente recebidos, recebidos e encerrados do mesmo fornecedor/unidade passa dessa alçada. Rejeição exige permissão e não autoria, sem exigir alçada. Submissão e aprovação revalidam fornecedor; edição só o revalida quando muda. Submissão não revalida apresentações.

Criação de pedido exige `purchases.write` na unidade ativa (`access.forbidden` se ausente); com essa permissão, unidade do corpo sem escrita retorna `validation_failed` em `unitId`. Busca por nome comercial, fabricante, razão social e nome fantasia ignora caixa, mas preserva acentos; nome de vacina continua usando `normalizeCatalogName`.

Lista de fornecedores usa `SupplierListItem`, sem contato. Edições sem mudança retornam `validation_failed` no caminho vazio; situação idêntica e primeiro uso da apresentação não incrementam versão. `editorIds` exclui o criador, cresce na edição de outra pessoa e na rejeição com quem havia submetido; submeter não o altera. Datas/filtros usam o fuso da unidade ativa.

`SessionContext` não expõe IDs de papéis/vínculos. O mock associa explicitamente os IDs sintéticos de usuário aos papéis (não usa `roleLabel` ou permissões para adivinhar papel). `suppliesMockControls.memberships[userId]` permite simular múltiplos vínculos e unidades. Usuários desconhecidos não têm alçada configurada. O backend real calcula estes vínculos; a interface só consome `allowedActions` e `approvalBlockedBy`.

## Testes

- `suppliesMockControls.latencyMs`: latência por verificação de permissão (padrão 150 ms; testes usam 0).
- `suppliesMockControls.now`: relógio ISO opcional para testes de data.
- `suppliesMockControls.memberships`: vínculos sintéticos explícitos para testar alçada e maior limite.
- `resetSuppliesStore()`: limpa todas as lojas, vínculos de teste e relógio. Não muda a latência escolhida.
- `getSuppliesStore(session)` e `supplyId(n)`: inspeção e sementes determinísticas exclusivamente para testes. Telas não importam a loja.

O suporte E2E existente só aceita os perfis anteriores; os cenários novos alternam Gerente/Administrador por cookie e navegação RSC, preservando a memória. A inclusão de Financeiro na API fictícia de `e2e/support` fica para o Claude/C-11 (arquivo fora do escopo).
