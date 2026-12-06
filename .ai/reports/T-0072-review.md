# T-0072 — Revisão do Claude

## Rodada 1 (06/12/2026)

**Parecer:** aprovada, com um ajuste de texto do Claude (descrito abaixo).

A base é a `feature/claude-esquema-inteiro` (com a A5, contratos 0.47.0, ADR-0042). O commit do Codex é o 6a98371, e o
ajuste do Claude é o 8022013. Os dois entraram no 52d156a.

### O pedido

O proprietário escolheu "A5 e A2 (Recomendado)" na pergunta E2 da análise do eAgenda (06/12/2026). A A2 propõe as
doses seguintes do esquema ao marcar uma dose e marca todas de uma vez.

### Escopo

`node scripts/scope-guard.mjs --files <os 6 arquivos do Codex> --branch feature/codex-T-0072-esquema-inteiro`: todos no
escopo de `.ai/scope/T-0072.json`.
- **Telas:** `series.tsx` (novo), `new.tsx`, `detail.tsx` e `slot-picker.tsx`.
- **Testes:** `tests/appointments/screens.test.tsx` (16 cenários novos).
- **Handoff:** `.ai/handoffs/T-0072-codex.md`.

### O que mudou

- **"Próximas doses do esquema"** (`series.tsx`):
  - cada dose com a vacina e a dose, "A partir de", a base, quem paga ("Dose já vendida", com o pacote, ou "A vender
    na chegada") e o estado;
  - a dose proposta vem marcada, com o dia, a hora e as vagas; "Mudar dia e hora" abre o `SlotPicker` no dia
    proposto, e o encaixe guarda o motivo;
  - a dose fora do prazo não tem caixa; a sem vaga tem "Escolher dia e hora";
  - o lote sai por `C.seriesEntries`, no máximo 8 horários, com o `useMutation` (sem duplo clique);
  - o erro `appointments.N.…` aparece na dose do horário N do lote **enviado** (a ordem fica guardada, mesmo que a
    recepção mude os horários depois);
  - o resultado ("1 agendamento criado") recebe o foco, mostra as doses, os avisos e os links, e a proposta recarrega.
- **Novo agendamento:** a seção no resultado "Agendamento criado", carregada na hora.
- **Detalhe:** "Ver as próximas doses do esquema" só no agendamento aberto e com `appointments.manage`; a leitura (que
  vai para a auditoria) só depois do clique. O detalhe recarrega depois do lote.
- **`SlotPicker`:** o dia inicial opcional (`initialDate`) e as vagas do horário escolhido no `onChange`. As outras
  telas não mudam.

### Segurança, LGPD e regras

- Nada de data, nome ou vacina em URL, `console` ou storage: os links levam só o id do agendamento.
- A tela não calcula intervalo, data mínima nem quem paga: tudo vem de `seriesPlan` e de `C.seriesEntries`.
- 403 na leitura esconde a seção; a origem encerrada mostra "Este agendamento não está mais aberto.".
- O horário lotado só entra com o motivo do encaixe (o botão do `SlotPicker` fica desabilitado sem ele), e a API
  confere de novo.

### Ajuste do Claude

- `series.tsx`: "1 vaga livre" no singular (era "1 vagas livres"), commit 8022013.

### Verificação

- **Web (worktree do Codex, depois do ajuste):** 180 arquivos e 3.202 testes; lint, typecheck e prettier sem erro.
- **Contratos:** 365 testes.
- **API (sl_integ_test):** a matriz de isolamento com as duas rotas novas e os testes da agenda passaram (5 arquivos,
  37 testes).
- **API, bateria completa (sl_integ_test):** 1.618 testes passaram e 1 falhou: o
  `tenant-purge.e2e.test.ts` (E9, a eliminação da rede). Ele passa sozinho (22 de 22). A causa é do teste, não da A2:
  o relógio do arquivo (`t0`) é tirado uma vez no começo e o lacre fica em `t0 + 2 min`. Com a bateria carregada, as
  gravações do teste caem depois do lacre e aparece também `activity_after_close`.
- **E2E de ponta a ponta (sl_integ_test):** 91 passaram e 3 foram pulados (os de sempre), em 9 min 18 s. O teste novo
  ("A2: no detalhe, propõe a próxima dose do esquema e agenda de uma vez") faz o caminho com a API real:
  - abre a proposta só depois do clique;
  - confere a 2ª dose marcada e a 3ª fora do prazo;
  - marca o lote (201) e confere a proposta recarregada só com a 3ª.

### Para depois

- O mock não calcula a base do pacote; a tela foi testada com uma resposta validada pelo contrato, e a API cobre o
  pacote nos testes dela ("A2: a dose de pacote segue pelo intervalo do pacote…").
