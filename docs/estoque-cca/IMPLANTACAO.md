# Execução local, homologação e reversão

> A tela nova do estoque e da entrada de notas (ADR-0061) tem guia próprio: [Tela nova do estoque](./TELA-NOVA.md).

A versão do estoque está em uma área de trabalho local com base em `fa463cce91c1a2a30072e01c14186d0cbf410a73`. A migração e as rotinas foram exercitadas apenas com dados de demonstração. A implantação em produção depende de nova autorização expressa do responsável.

## Abrir a central localmente

O [guia original](../../README.md) apresenta os pré-requisitos do monorepo. Use Node 26.13 ou superior dentro da linha 26, pnpm 12.15, PostgreSQL 18 e os navegadores do Playwright. Em um checkout novo, sem arquivos de ambiente da clínica, `pnpm setup` prepara os bancos de desenvolvimento e teste, permissões, dependências, hooks e navegador. Se já existir um ambiente, confirme a origem das URLs e o isolamento antes de qualquer comando de banco. A nova estrutura depende da migração de transferências.

```bash
pnpm setup
STOCK_CENTRAL_UNITS='*' pnpm dev
```

Com uma rede de demonstração configurada, entre pelo CRM local e abra [Estoque](http://localhost:3100/estoque). A API local usa [a porta 3333](http://localhost:3333/api/v1/health). Para uma rede descartável ainda vazia, o [procedimento de bootstrap](../../README.md) cria o usuário de demonstração e o primeiro acesso com troca de senha e MFA. Guarde senhas temporárias fora do repositório. Não use credenciais ou chaves fiscais reais para estes testes.

## Testar em bases descartáveis

Os testes de API têm uma base própria. Os testes de navegador com servidor real usam uma **segunda base exclusivamente descartável**. O script `e2e-fullstack.sh` limpa os dados de tenant da base selecionada por `DATABASE_URL` e `DATABASE_MIGRATION_URL`. Verifique as duas URLs localmente antes de iniciar e mantenha a cópia para reconciliação fora dessas suítes. Use apenas a base de testes preparada, com migrações e papéis instalados. Os testes de API compartilham tabelas. A execução normal é sequencial. Para dividir a suíte, atribua uma base independente a cada parte, incluindo as variáveis com sufixo `_TEST`.

```bash
pnpm --filter @sl/contracts build
pnpm contracts:openapi
pnpm format:check
pnpm lint
pnpm typecheck
pnpm --filter @sl/contracts test
pnpm --filter @sl/api test
pnpm --filter @sl/web test --maxWorkers=5
git diff --check
```

Pare servidores de desenvolvimento nas portas escolhidas. As execuções abaixo compilam a interface em modo otimizado local. A fonte Cabin precisa estar disponível ao compilador. No ensaio isolado, o recurso foi servido de um arquivo local já disponível. A variável `CI=1` mantém os provedores públicos desligados no roteiro integrado. Remova configurações de serviços reais do ambiente de teste.

```bash
CI=1 STOCK_CENTRAL_UNITS='*' pnpm --filter @sl/web test:e2e stock-workspace.spec.ts stock-pending.spec.ts stock.spec.ts --project=chromium --workers=4 --retries=0
CI=1 STOCK_CENTRAL_UNITS='*' pnpm --filter @sl/web test:e2e stock-workspace.spec.ts --project=firefox --workers=3 --retries=0
CI=1 STOCK_CENTRAL_UNITS='' pnpm --filter @sl/web test:e2e stock-pending.spec.ts stock.spec.ts --project=chromium --workers=4 --retries=0
CI=1 STOCK_CENTRAL_UNITS='*' bash scripts/e2e-fullstack.sh --project=fullstack-reports --project=fullstack-purchase-suggestions --workers=2 --retries=0
```

Para gerar imagens com as massas sintéticas, adicione `CCA_ESTOQUE_CAPTURAS=1` e `CCA_EVIDENCE` apontando para uma pasta privada no primeiro comando. O assistente de regularização também guarda imagens na pasta de resultados de testes do navegador. Os cenários de navegador usam uma rede de demonstração com nomes de unidades fictícios e permissões controladas. Confira [os cenários de aceite](README.md) e [a conferência dos dados](CONFERENCIA.md).

## Habilitação da interface

- O servidor web lê `STOCK_CENTRAL_UNITS` no [layout do estoque](../../apps/web/src/app/%28app%29/estoque/layout.tsx). Uma lista de UUIDs separados por vírgulas habilita apenas essas unidades ativas. O valor `*` inclui todas as unidades da sessão. Uma string vazia desliga. Sem variável, o padrão é ligado no servidor de desenvolvimento e desligado no servidor compilado.
- A unidade ativa determina a disponibilidade do novo painel. A opção de consulta da rede continua limitada às unidades autorizadas pelo servidor. A variável de ativação não concede permissões.
- Em **Mais ações → Usar visão clássica**, a pessoa altera só a preferência local daquele usuário, rede e unidade no navegador. **Usar nova central** desfaz a preferência. `/estoque?painel=indicadores` dá acesso direto aos indicadores anteriores.
- A variável controla a página principal e a navegação. As correções de autorização, elegibilidade, consistência, contratos, relatórios e as páginas operacionais compartilhadas são comuns às duas visões. A interface clássica usa o servidor atual.

## Sequência para uma futura homologação

1. Gere o artefato da mesma revisão de contratos, API, web e migração. Confira novamente a matriz e os arquivos alterados. Bloqueie envios externos em homologação e garanta uma única instância responsável pelas rotinas. Confira a lista de unidades autorizadas com o responsável.
2. Ensaie backup e restauração antes de migrar. Salve uma cópia lógica consistente, as permissões necessárias, a relação de anexos e os objetos correspondentes em área controlada. Valide a leitura do arquivo, a restauração em base nova, os vínculos e os totais. Registre horário, versão e assinaturas. Use somente dados sintéticos ou cópia anonimizada autorizada em homologação. O backup anterior da entrega fiscal não cobre esta mudança.
3. Pause os escritores, inclusive os processadores que podem movimentar saldo. Fixe um único instante, as datas civis por unidade e a revisão de referência. Extraia os identificadores e assinaturas por registro, os livros, custos, títulos, reservas, pendências, transferências e anexos. Compare restaurado e original antes da migração. A [conferência reproduzível](CONFERENCIA.md) contém o protocolo e o ensaio sintético.
4. No ambiente isolado, aplique a migração versionada com `pnpm --filter @sl/api db:deploy` usando a conexão de migração do ensaio. Refaça a conferência sem movimentos intermediários. Os quatro campos de auditoria novos ficam inicialmente nulos nos registros históricos. Nenhum lançamento retroativo é necessário. Os vínculos de versões de recebimento novas têm índice de unicidade.
5. Atualize web e API juntas, com a nova central inicialmente desativada. Clientes que exigem valores monetários obrigatórios podem rejeitar campos agora nulos por falta de permissão. Atualize as sessões e evite misturar clientes antigos com operações parciais. Libere apenas um executor das rotinas já cadastradas. Confirme saúde, permissões por perfil e reconciliação.
6. Comece por uma unidade piloto autorizada, por exemplo Ponta Verde. Configure seu UUID no ambiente do servidor web, reinicie a instância conforme o processo do projeto e abra nova sessão. Faça a conferência por perfil, compare os dois painéis, observe a atualização automática, uma rodada das rotinas e o relatório programado. Repita com Serraria somente após conferir os resultados. Em uma unidade sem histórico, confirme que a previsão indica essa limitação.
7. Antes de qualquer promoção, valide com a equipe em homologação se a prioridade é reconhecida em até dez segundos, se as leituras na rede coincidem com os livros e se a operação em celular, leitor e impressora é adequada. Somente o responsável pode autorizar a publicação posterior.

## Monitoramento e interrupção

Compare a posição por unidade, vacina, apresentação, lote ou origem sem lote e situação. Confira o custo conhecido com aritmética decimal, as doses sem custo e o custo das reservas. Compare os deltas dos dois livros aos saldos e use `stock_transfer_divergences()` no escopo autorizado. Confira as exceções documentadas sem ajustar saldos automaticamente. Nas primeiras operações, acompanhe a chave da NF-e, os títulos, o resultado das reservas, os vínculos de aplicação e as parcelas em trânsito. Confira fila de aprovações, última execução de cada rotina, tentativas, períodos e ausência de notificações duplicadas. Acompanhe latência e falhas de `center`, `alerts` e `routines` sem registrar documentos nem dados pessoais.

Interrompa a expansão diante de qualquer divergência sem explicação, duplicidade, alteração de autorização, perda de rota, exposição de dados, falha parcial sem tratamento ou degradação que impeça a operação. Guarde evidências técnicas com acesso restrito. Bloqueie a operação afetada até o diagnóstico quando houver risco para as doses.

## Voltar com os movimentos preservados

1. Desative a central para a unidade removendo seu UUID, ou configure a variável vazia para todas. Atualize o servidor web e a sessão. Para retorno individual, use a preferência do navegador.
2. Mantenha a API compatível, a migração, os processadores únicos e todos os movimentos válidos. Confira os mesmos lotes e origens nas duas visões, os valores conhecidos, os pedidos em andamento e o trânsito residual. O teste integrado registrou dois lotes e voltou à tela clássica antes de reabrir a nova central.
3. Se o risco estiver no servidor, pause a operação afetada e preserve os dados correntes e os registros de auditoria. Corrija para a frente com uma revisão que interprete todas as parcelas e os novos campos. Um servidor antigo ignora recebimentos parciais e pode calcular trânsito incorreto.
4. Em desastre, restaure em outra instância, valide o ponto restaurado, recupere também os eventos posteriores confirmados por trilha e logs disponíveis e reconcilie antes de trocar a origem. Exija decisão operacional e autorização específicas. Repor cegamente uma cópia anterior pode apagar movimentos legítimos. O ensaio local não mediu tempo nem capacidade de recuperação da VPS.
