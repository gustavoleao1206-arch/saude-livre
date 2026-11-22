# Revisão da T-0022 (Claude): cartão de vacinas

**Parecer: aprovada (22/11/2026, rodada 2).** Mesclada no `develop`.

Pedido do proprietário: "Ao abrir o cadastro do cliente crie uma aba onde tem o cartão de vacina dele", no modelo impresso da rede (`SAUDELIVRE_Cartão_de_Vacinas_A4`). A base é do Claude (`24b71b1`, contratos 0.9.0):
- a linha do cartão no catálogo (`vaccines.card_group`);
- as duas grades;
- a regra de encaixe `placeOnVaccinationCard`.

## Conferido pelo Claude

| Verificação | Resultado |
|---|---|
| Escopo (`scope-guard`) | ✅ 14 arquivos, todos no escopo da T-0022 |
| `pnpm check --e2e` (Prettier, lint, tipos, OpenAPI, segredos, auditoria) | ✅ |
| Vitest | ✅ contratos 163, web 1.808, API 988 |
| E2E com mocks e axe | ✅ 215 de 215 |
| Regra de encaixe | ✅ a tela usa `placeOnVaccinationCard`, sem refazer a regra; estornadas fora do cartão |
| LGPD | ✅ o histórico carrega uma vez, ao abrir a aba; a aba não vai para a URL; o CPF da capa é sempre o mascarado (`cpfHint`) |
| Permissão | ✅ a aba só aparece com `applications.read` (unidade ou rede) |

## Entregue

- **Ficha do paciente com abas:** Cadastro, a padrão, e Cartão de vacinas. O histórico com estorno saiu da aba Cadastro e fica abaixo do cartão.
- **Cartão na tela:**
  - capa com nome, CPF mascarado, nascimento, mãe, pai (pelo vínculo de responsável), endereço e telefone;
  - as duas grades nas cores do impresso, cada espaço com Lab., Lote, Dose, Data e Ass.;
  - "Outras vacinas";
  - a nota "a validar pelo responsável técnico".
- **Impressão:** A4 paisagem com cores; capa com o logotipo oficial sobre a faixa da marca, sem as ilustrações; uma grade por folha.
- **Catálogo:** o campo "Linha no cartão de vacinas", com "Outras vacinas" para nenhuma linha.
- **Auditoria:** o rótulo do campo.

## Rodada 2 (pedida na revisão)

- **Nome da mãe na capa:** só aparece "Mãe não declarada" quando a mãe foi marcada como não declarada. Na rodada 1, aparecia para qualquer nome vazio.
- **Fonte da impressão:** a Cabin da marca, com Arial como reserva.

## Fica para depois

- **Responsável técnico:** a validação das linhas do cartão e do encaixe das doses, junto com a triagem.
- **Doses aplicadas fora da rede** (por exemplo, na rede pública) não entram no cartão: o sistema só tem as aplicações registradas nele. Transcrever essas doses é uma função nova, que depende de decisão do proprietário.
