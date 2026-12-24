# T-0113 — Parecer de revisão

**Tarefa:** Doses pendentes com o desenho da Central nova (contratos 0.97.0, sem mudança)
**Branch:** `feature/claude-doses-pendentes` · **Data:** 24/12/2026 · **Construída e revisada pelo Claude Code** (ADR-0051)
**Decisão:** aprovada tecnicamente. Juntar e publicar dependem do OK do proprietário. **Sem migração, sem variável nova e sem dependência nova.**

## 1. O que muda

Só a aba "Doses pendentes" de `/aplicacoes`, nas unidades de `VACCINATION_ROOM_REDESIGN_UNITS` (hoje, a Serraria). Ao publicar, ela aparece lá sem outro passo.

- **Datas:** cinco números clicáveis, o total e as quatro partes dele. Gravam o mesmo `periodo` no endereço.
- **Situação:** "Sem horário", "Agendadas" e "Todas em aberto" num seletor; "Só com lote reservado" ao lado. O mesmo `situacao`. A frase que explicava a soma saiu.
- **Lista agrupada** por quando, na ordem que o servidor já manda. A tela não reordena nada.
- **O próximo passo de cada dose** no botão da linha, escolhido entre o que a pessoa já podia fazer. O resto fica no menu.
- **Vazios diferentes** para "não há dose", "está tudo com horário" e "nada neste recorte", com o caminho até onde há doses.
- **Rodapé da Central nova** (todas as áreas): os dois links para as telas anteriores ganharam uma linha própria. Mesmos botões e mesmo efeito.

Três mudanças de uso, de propósito: o botão da linha era sempre "Conferir dose" e agora é "Agendar" quando falta horário (conferir continua a um toque, no nome da vacina e no
menu); "Pendentes" passou a se chamar "Sem horário", que é o que o filtro mostra; e a ordem das datas começa pelo total.

## 2. O que não muda

- **A Central anterior.** As regras da fila saíram de `center/room.tsx` para `center/dose-queue.tsx`, sem alteração, para as duas telas usarem as mesmas. Prova: 48 imagens da
  Central anterior (sala e pendentes, 8 situações, 2 perfis, 3 tamanhos) com o código de antes e o de agora: 45 iguais byte a byte, e 3 com variação de 1 nível de cor, em 255, em até
  37 pontos de cantos arredondados.
- **As outras áreas da Central nova**, fora o rodapé. A consulta de doses da Sala (`/aplicacoes?periodo=…`) deu imagem idêntica em 1366 × 768, tablet, celular e tema escuro.
- **API, contratos, banco, permissões, estoque, agenda, pagamento e DATASUS.** Nenhum arquivo sensível do web foi tocado.

## 3. Verificações executadas

Tudo com dados fictícios.

| O quê | Resultado |
|---|---|
| Componentes, site inteiro | 4.946 de 4.946; 23 são novos, da aba |
| A aba no navegador (`[T-0113]`), Chrome e Firefox | 16 de 16 |
| As outras provas da Central nova, Chrome e Firefox | 50 de 50 |
| A Central anterior no navegador, Chrome e Firefox | 36 de 36 |
| Acessibilidade (axe, WCAG 2.2 AA) | sem violação em 5 situações × 4 tamanhos, no tema escuro, com falha e com a atualização parada |
| Tipos, lint e formatação | sem erro; os 2 avisos do lint são de `guardian-panel.tsx`, que já estava assim |
| CI | na nota de entrega |

Conferido em imagem: cheia, vazia, tudo com horário, sem resultado, todas as unidades, carregando, falha e atualização parada, em 1366 × 768, 1073 × 817, 768 × 1024 e 390 × 844, no
claro e no escuro (escuro em 1366 × 768 e 390 × 844). Sem permissão: em teste de componente.

## 4. Segurança e LGPD

- O CPF continua fora da tela e do endereço. Nome e busca não vão para o endereço, e há teste disso.
- A linha não mostra dado novo: venda, pacote e pagamento já estavam em "Detalhes", e o pagamento só aparece a quem pode ver vendas.
- Com o CPF na busca, a lista não se repete sozinha, para não gastar o limite de consultas da hora.
- **HawkScan não rodou:** não há chave configurada.

## 5. Limites e sugestões

- **A hora em "Atualizado às" é a do computador de quem olha**, quando a resposta chegou. Esta consulta não traz a hora do servidor, como a da sala traz. Trazer pede mudança na API.
- **"A data já passou" não é o mesmo que "Atrasada".** O número "Dias anteriores" inclui horários que passaram e compras de outro dia para aplicar na hora. A etiqueta "Atrasada"
  continua sendo a do servidor.
- **Sugestão, fora desta entrega:** a consulta de doses que a Sala abre em "Mais filtros › Hoje, dose a dose" continua no desenho anterior. Pode usar a mesma lista nova.
- Não testado: com dados reais, em produção, e num celular ou tablet de verdade.
