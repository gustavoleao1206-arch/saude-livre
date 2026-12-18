# NFS-e — tributos aproximados pela tabela do IBPT: relatório da etapa 2 (API)

_18/12/2026, Claude (sessão lateral do fiscal). ADR-0049 §4.9, contratos 0.63.0. Branch `feature/claude-fiscal-ibpt`._

## 1. Resumo

A parte do servidor está pronta e testada. Cada CNPJ tem o próprio token, a própria tabela e o próprio histórico. A nota usa
a tabela vigente na competência, com a fonte e a versão. **Nada foi publicado, e nada consulta o IBPT até o administrador
colar o token e ligar.** Faltam a tela (T-0093) e o primeiro teste com a API real.

## 2. O que foi feito

- **Contratos:** `fiscal-ibpt.ts`, 9 problemas, 4 ações de auditoria, OpenAPI e cliente regenerados.
- **Banco:** migração `20261218120000_m13_tributos_aproximados_ibpt`, aditiva, sem tocar em linha existente.
  - `fiscal_ibpt_settings`: ligado ou não, token cifrado e a situação da última consulta.
  - `fiscal_ibpt_rates`: histórico; só inclusão, e o encerramento do preenchimento manual. RLS forçado, purga e exportação da
    rede (sem o token).
- **API:** 6 rotas em `fiscal/settings/:legalEntityId/ibpt`, só com `fiscal.settings.manage` de rede.
- **Consulta:** só ao endereço oficial, sem redirecionamento, com limite de tempo e de tamanho. Saem o token, o CNPJ, a NBS
  e o estado; a descrição e o valor exigidos pela API são genéricos.
- **Rotina:** a cada hora procura quem está na hora de consultar. Uma consulta por dia; depois de falha, espera crescente.
- **Nota:** a prévia, a DPS (`pTotTrib` e `xInfComp`) e o retrato usam a mesma regra. A tabela nova não muda a nota que já
  saiu.
- **Web:** a fachada e a API fictícia, para a T-0093.

## 3. Testes executados (18/12/2026)

| O quê | Resultado |
|---|---|
| `packages/contracts` | 484 de 484 |
| `apps/web` (unitários e de componente) | 3.824 de 3.824 |
| IBPT, unitários (consulta, CSV, vigência) | 19 de 19 |
| IBPT, no `sl_test` | 10 de 10 |
| Todo o `test/fiscal`, com a nota usando a tabela do IBPT | passou |
| Isolamento entre redes das 2 tabelas novas (RLS) | passou |

- Os 10 cenários no banco cobrem: token cifrado e nunca devolvido, matriz e filial separadas, IBPT fora do ar, token
  recusado, CSV, manual e restauração, rotina e auditoria sem o token.
- **O que o banco local não deixou conferir:** a exportação, a eliminação da rede e o isolamento de todas as rotas. O
  `sl_test` tem as tabelas da frente ADR-0050, que esta branch não conhece, e esses testes recusam tabela desconhecida. A
  CI os roda num banco limpo.
- O `sl_test` voltou a como estava: só as duas tabelas desta migração foram retiradas.
- **HawkScan: não rodou** (falta a chave `HAWK_API_KEY`).

## 4. Não confirmado

- Os status de erro e o formato das datas da API do IBPT. O leitor recusa o que não reconhece e nunca zera.
- As colunas do CSV vêm do guia de importação da Senior
  (https://documentacao.senior.com.br/goup/5.10.4/menu_cadastros/f075iib.htm), não do próprio IBPT.

## 5. O que falta

1. A tela T-0093, do Codex, a partir de 24/12/2026 (limite de uso da conta), depois da T-0092.
2. O cadastro gratuito no IBPT e o token de cada CNPJ, colado pelo proprietário na tela.
3. O primeiro teste real, com "Testar e consultar tributação".
4. Integrar com a frente ADR-0050: as duas mexem nas mesmas listas, e a contagem de migrações passa a 84.
5. Publicar, pela sessão principal, com backup e o OK do proprietário.
