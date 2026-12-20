# T-0097 — Parecer de revisão

**Tarefa:** catálogo de vacinas novo (ADR-0060, contratos 0.79.0)
**Branch:** `feature/claude-catalogo-vacinas` · **Data:** 20/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** ✅ pronta para integrar na `develop`. Não publicada, e nada foi gravado em produção.

## 1. Como foi revisada

Dois pareceres independentes, cada um de um agente que não construiu o código e só leu o diff: um da API, dos contratos e da migração, outro
das telas. Depois de corrigir, reli as correções e escrevi um teste para cada defeito que a tela ou a resposta mostra. O que foi executado,
com os números, está em `T-0097-testes.md`.

## 2. Achados e destino

### API, contratos e migração (13 achados e 1 suspeita, nenhum grave)

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | Média | Quem via envios só em outra unidade recebia "0 erros" nesta | Corrigido: `restricted` quando a unidade consultada não está na permissão |
| 2 | Média | Busca de envios com erro sem índice | Corrigido: índice parcial em `rnds_outbox` |
| 3 | Média | Custo zero conhecido aparecia como "sem custo", com margem de 100% | Corrigido |
| 4 | Baixa | Caractere de controle no link virava erro 500 | Corrigido na validação |
| 5 | Baixa | Foto trocada ficava presa no navegador | Corrigido: só guarda quando a versão do endereço é a atual |
| 6 | Baixa | Foto e bula sem controle de concorrência | Corrigido: `seen` e 409 |
| 7 | Baixa | No Atendimento, saíam contratos, o autor do nome alternativo e filtros de gestão | Corrigido: nada disso sai da API nesse modo |
| 8 | Baixa | Data da fonte no futuro era aceita | Corrigido |
| 9 | Baixa | A auditoria não dizia que o tipo do nome alternativo mudou | Corrigido |
| 10 | Baixa | Falha em pacotes ou contratos derrubava o preço junto | Corrigido: cada parte falha sozinha |
| 11 | Baixa | Autor sem chave estrangeira | Corrigido: oito chaves, cada uma com índice |
| 12 | Baixa | A ficha publicada deixava trocar quem enviou ou devolveu, por SQL direto | Corrigido na guarda do banco |
| 13 | Baixa | A foto guardava local e aparelho de quem fotografou | Corrigido: os metadados saem antes de gravar |
| S1 | Suspeita | Ano zero na data | Corrigido: a partir de 1900 |

### Telas (1 grave, 9 médios, 11 baixos e 4 suspeitas)

| # | Gravidade | Achado | Destino |
|---|---|---|---|
| 1 | **Grave** | "Atualizar preço" de outra unidade abria o preço da unidade ativa, sem aviso | Corrigido: a tela avisa e não preenche. Testes na tela e no navegador |
| 2 | Média | Trocar de unidade com contrato escolhido derrubava a lista | Corrigido: o contrato sai junto; endereço antigo ganha explicação e saída |
| 3 | Média | Vacina fora do contrato aparecia como "Sem preço definido" e travava a venda | Corrigido: "Fora do contrato", com o nome do contrato no filtro |
| 4 | Média | "Recarregar" apagava o digitado | Corrigido: pergunta antes |
| 5 | Média | "Abrir este cadastro" pulava a mesma pergunta | Corrigido |
| 6 | Média | O aviso de sucesso ficava atrás da ficha | Corrigido: aparece e é anunciado dentro dela |
| 7 | Média | A ficha não listava NCM nem apresentação faltando | Corrigido, com o atalho que abre o campo certo |
| 8 | Média | Contratos no Atendimento | Corrigido na API (item 7 acima) |
| 9 | Média | Bula continuava "conferida" depois de trocar o link | Corrigido |
| 10 | Média | Foto e bula: a última gravação vencia em silêncio | Corrigido (item 6 acima) |
| 11 | Baixa | O resumo do novo preço comparava coisas diferentes e falava a cada tecla | Corrigido |
| 12 | Baixa | Nada dizia que a venda é da vacina, e não da marca escolhida | Corrigido: aviso na tela de destino |
| 13 | Baixa | Nota do preço não aparecia na comparação | Corrigido |
| 14 | Baixa | Com erro, os indicadores carregavam para sempre | Corrigido |
| 15 | Baixa | Um texto digitado há instantes voltava depois de limpar | Corrigido |
| 16 | Baixa | Trocar a unidade no painel fechava o campo em uso | Corrigido |
| 17 | Baixa | "Corrigir" rolava a tela sem levar o teclado | Corrigido |
| 18 | Baixa | O botão "Excluir" desativa o cadastro | **Mantido.** É o padrão de todo o CRM, pedido pelo proprietário, e a confirmação explica o efeito |
| 19 | Baixa | `?aba=insumos` abria para quem só vende | Corrigido |
| 20 | Baixa | Venda clássica sem aviso quando a vacina está sem preço | Corrigido |
| 21 | Baixa | "Só em outra unidade" para quem tem uma só | Corrigido |
| S1 | Suspeita | Foco atrás da barra fixa | Corrigido e conferido no navegador, nos dois sentidos |
| S2 | Suspeita | As faixas de validade somam a unidade toda | Confirmado. É a regra de hoje da Central; a tela agora diz isso |
| S3 | Suspeita | Mensagem errada no pacote para vacina desativada | Corrigido |
| S4 | Suspeita | Faltam campanhas com preço na aba Comercial | Confirmado: o CRM não tem esse cadastro. Fica registrado como não disponível |

Na conferência das capturas apareceu mais um: duas vacinas comparadas por inteiro vinham como "Diferente" em fabricante, embalagem e
conservação, com o mesmo texto dos dois lados. Corrigido.

## 3. Segurança, permissões e LGPD

- **Quem decide é a API.** O modo Atendimento é um parâmetro, e a resposta já sai sem custo, margem, lote, contrato, pendência, histórico e
  rascunho clínico. Os testes leem o JSON, não só a tela.
- **Rede e unidade:** id de outra rede ou unidade responde como inexistente ou proibido. As quatro tabelas têm RLS forçada e entraram nas
  listas de isolamento, limpeza, máscara da auditoria e eliminação da rede.
- **Dado pessoal:** o catálogo não mostra paciente. Os envios ao DataSUS aparecem só em números. Nos atalhos, o endereço leva só
  identificadores internos. No navegador fica só a escolha entre catálogo novo e anterior.
- **Arquivos enviados:** tipo conferido pelos bytes, SVG recusado, 500 KB, `nosniff`, sem metadados. O servidor nunca abre o link da bula.
- **Arquivos sensíveis do web** (`CLAUDE.md`, seção 2): nenhum mudou. Nenhuma dependência nova.
- **Conteúdo clínico:** nenhum foi escrito. Os textos dos testes são sintéticos e dizem isso.

## 4. Fica para depois

- **Na junção com a conciliação (T-0096):** `tenant-purge.e2e.test.ts` confere o número de migrações. Ele dizia 98, e a `develop` em
  `a15b91c8` já tinha 99: a `20261220150000` entrou sem atualizar o teste. Aqui ficou 100; com a `20261220160000`, passa a 101.
- **Volume de envios com erro:** o índice cobre, mas o teste de desempenho não cria envios.
- **Catálogo muito grande:** a busca lê o cadastro inteiro da rede. Vale até alguns milhares de itens (ADR-0060, 2.2).
