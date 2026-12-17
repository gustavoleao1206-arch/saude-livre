# Conferência da migração e retorno à visão clássica

**Ensaio de 16/12/2026, local e sintético.** Nenhum dado de Ponta Verde ou Serraria foi extraído. Os dados abaixo vêm de três ensaios independentes. Somá-los produziria um total sem sentido.

## Ensaio estrutural

A referência partiu da árvore `fa463cce`, PostgreSQL 18 em contêiner temporário e 149 migrações aplicadas. A carga foi gerada com `createFullTenantFixture` em duas redes de teste, rótulos `a` e `b`. Para essa massa foi realizado um backup lógico no formato customizado `pg_dump -Fc`. A restauração com `pg_restore --exit-on-error` ocorreu em outra base que conservou os mesmos papéis e permissões. O serviço da aplicação ficou desligado nessas bases durante toda a comparação. Os testes com mutações rodaram em outras bases descartáveis.

A [migração 150](../../apps/api/prisma/migrations/20261216220000_m10_transferencias_parciais/migration.sql) adiciona os carimbos opcionais de aprovação na transferência e a versão e temperatura de cada recebimento no vínculo com o movimento. Atualiza as validações de consistência e protege o recebimento contra repetição. Os seis cabeçalhos e seis vínculos históricos da amostra conservaram os campos novos nulos. Não foi feito preenchimento retroativo.

| Medida em 16/12, dia civil fixo | Antes | Restaurado | Após a migração final |
| --- | ---: | ---: | ---: |
| Tabelas de aplicação | 144 | 144 | 144 |
| Linhas originais | 447 | 447 | 447 |
| Posições por rede, unidade, vacina, apresentação e lote ou origem | 10 | 10 | 10 |
| Saldos de lote | 8 | 8 | 8 |
| Movimentos de lote | 24 | 24 | 24 |
| Origens de cadastro pendente | 2 | 2 | 2 |
| Movimentos de pendências | 2 | 2 | 2 |
| Físico, incluindo pendências | 36 | 36 | 36 |
| Disponível | 26 | 26 | 26 |
| Reservado | 2 | 2 | 2 |
| Bloqueado | 2 | 2 | 2 |
| Vencido em lote | 0 | 0 | 0 |
| Cadastro pendente | 6 | 6 | 6 |
| Em trânsito, fora do físico das unidades | 4 | 4 | 4 |
| Custo de aquisição nas linhas de recebimento desta massa | R$ 0,00 | R$ 0,00 | R$ 0,00 |
| Custo documentado do saldo pendente | R$ 60,0000 | R$ 60,0000 | R$ 60,0000 |

O [arquivo de conferência](evidencias/conferencia.csv) contém a contagem e três assinaturas por tabela. O [verificador](conferir.py) projeta as colunas originais, inclui nulos, identificadores, vínculos, datas, responsáveis, documentos, quantidades e valores, converte cada linha para JSONB, ordena os registros com ordenação binária e inclui um prefixo de comprimento antes do hash. A única tabela técnica excluída é `_prisma_migrations`. O campo de data de referência é constante. A leitura usa uma transação de leitura repetível e valores decimais do PostgreSQL. A conferência da projeção de posições mantém separadamente a identificação de cada pendência sem lote.

- SHA-256 dos três manifestos completos, idêntico em todos os casos, `3d2a9218bf60d094af50b998548716e002111282acb67014f6577aa5df73dc5f`.
- SHA-256 das posições detalhadas, `df3c7580b418f6f655ee853f202ab384bd5f3fb8c4695e91d042415a0f3524f8`.
- SHA-256 do SQL ensaiado, `8ca642d7549bf288087982dae4bd2f18c887420318419ef16889bb3b779eb4ac`.
- Conferência adicional no banco migrado por junção completa de `stock_balances` com as somas dos deltas por rede, unidade e lote. Nenhuma divergência física, de reserva ou de bloqueio. A comparação de `stock_pending_items.doses_remaining` com `sum(stock_pending_movements.doses_delta)` por rede, unidade e registro também retornou zero diferenças.
- O primeiro ensaio de compatibilidade encontrou uma guarda SQL que rejeitava o vínculo de recebimento antigo sem versão. A migração final aceita o formato anterior para operações sem parcelas e impede a volta a ele após uma parcela versionada. O ensaio final partiu da restauração anterior à migração. Os testes de isolamento e acertos voltaram a passar.

Para reproduzir, use exclusivamente um ambiente vazio e isolado com os papéis de `infra/docker/postgres/init/01-roles.sh`. O script de conferência aceita somente um contêiner local cujo nome começa por `sl-cca-`. No código de referência, aplique as migrações e o catálogo de permissões. Crie os dois tenants com a função de suporte em `apps/api/test/support/full-tenant.ts`. Mantenha a base sem escritores. Exporte o backup para um diretório privado. Crie a base `sl_restore` vazia e restaure nela o backup, incluindo as permissões. Aponte a URL de migração de teste para essa restauração. Execute a partir da árvore desta entrega, com o identificador do contêiner de teste em `ID` e os arquivos em uma pasta privada.

```bash
python3 docs/estoque-cca/conferir.py "$ID" sl_dev 2026-12-16 "$DIR/antes.json"
python3 docs/estoque-cca/conferir.py "$ID" sl_restore 2026-12-16 "$DIR/restaurado.json" "$DIR/antes.json"
pnpm --filter @sl/api db:deploy
python3 docs/estoque-cca/conferir.py "$ID" sl_restore 2026-12-16 "$DIR/migrada.json" "$DIR/antes.json"
```

Identificadores e datas de criação mudam entre cargas independentes. Compare os três manifestos da mesma carga. O verificador registra resultados agregados e aborta se houver diferença. O backup e os segredos temporários ficam fora do projeto. O ensaio confere os registros de anexos da base sintética. Não acessou arquivos reais, armazenamento externo nem backups da VPS.

## Ensaio de negócio e reversão

1. O teste de API `stock-pending.e2e.test.ts` cria 29 vacinas, carrega e aprova 207 doses em 18 origens, consulta a nova e a antiga central e compara todos os indicadores e as linhas. Sete doses não têm custo informado. O custo conhecido é R$ 48.862,01. A tela identifica a ausência de validade e as 126 doses de Qdenga e Influenza. Um profissional de uma unidade recebe a projeção sem valores. Acesso direto à outra unidade é recusado.
2. A prova de regularização distribui 50 e depois 30 das 80 doses de Qdenga. A posição física permanece em 207 e as pendentes passam de 207 a 157 e 127. O teste também verifica excesso, repetição, autorização, concorrência e bloqueio. Consulte [regularização](regularizacao.md).
3. O teste de navegador `supplies-real.spec.ts` usa o serviço NestJS local e uma rede de demonstração separada. Cria pedido, aprova, confirma XML de dois lotes de 20 doses, pesquisa o código do fornecedor, confere ambos no painel, volta à visão clássica e reativa a nova. Os dois lotes continuam em 20. Não houve envio a fornecedor nem transmissão fiscal.
4. [Transferências](transferencias.md) usa outra massa. Nas três etapas, 17 + 2 + 8, 17 + 8 + 2 e 17 + 10 + 0 preservam 27 doses. Os últimos termos são o trânsito.

Os montantes dos ensaios medem a preservação de dados sintéticos. Não validam o estoque atual da clínica, a disponibilidade de um arquivo da produção ou o tempo necessário para restaurar a base de produção.
