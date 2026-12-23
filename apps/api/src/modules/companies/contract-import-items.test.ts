import { describe, expect, it } from 'vitest';
import { type CatalogItem, matchItem } from './contract-import-items.js';

const item = (
  itemKind: CatalogItem['itemKind'],
  name: string,
  more: Partial<Pick<CatalogItem, 'aliases' | 'composition'>> = {},
): CatalogItem => ({ itemKind, itemId: name, name, aliases: [], ...more });
const row = (description: string, itemKind: CatalogItem['itemKind'] | null = null, quantity = 1) => ({
  description,
  itemKind,
  quantity,
});
const names = (list: readonly { readonly name: string }[]) => list.map((c) => c.name).sort();

describe('o item do contrato no catálogo da clínica', () => {
  it('casa sozinho quando só um item tem o nome, sem ligar para acento, maiúscula ou "vacina"', () => {
    const catalog = [item('vaccine', 'Febre amarela'), item('vaccine', 'Tríplice viral', { aliases: ['SCR'] })];
    expect(matchItem(row('VACINA CONTRA A FEBRE AMARELA'), catalog)).toMatchObject({
      item: { name: 'Febre amarela' },
      issue: null,
    });
    expect(matchItem(row('triplice viral (dose avulsa)'), catalog).item?.name).toBe('Tríplice viral');
    expect(matchItem(row('SCR'), catalog).item?.name).toBe('Tríplice viral');
  });

  it('duas apresentações: não adivinha quando o nome não é de nenhuma, e pede confirmação quando é de uma', () => {
    const two = [item('vaccine', 'Hepatite A adulto'), item('vaccine', 'Hepatite A pediátrica')];
    const open = matchItem(row('Hepatite A'), two);
    expect(open.item).toBeNull();
    expect(names(open.candidates)).toEqual(['Hepatite A adulto', 'Hepatite A pediátrica']);
    expect(open.issue).not.toBeNull();
    const suggested = matchItem(row('Hepatite A'), [item('vaccine', 'Hepatite A'), two[1]!]);
    expect(suggested.item?.name).toBe('Hepatite A');
    expect(suggested.issue).toMatch(/Confirme/);
  });

  it('vacina e pacote com o mesmo nome: sugere o que está escrito igual e ainda pede confirmação', () => {
    const catalog = [item('vaccine', 'Hepatite B'), item('package', 'Pacote Hepatite B')];
    const literal = matchItem(row('Hepatite B'), catalog);
    expect(literal.item?.name).toBe('Hepatite B');
    expect(names(literal.candidates)).toEqual(['Hepatite B', 'Pacote Hepatite B']);
    expect(literal.issue).not.toBeNull();
    expect(matchItem(row('Vacina de hepatite B'), catalog)).toMatchObject({ item: null });
    // Quando a tabela diz que é dose, não há dúvida.
    expect(matchItem(row('Hepatite B', 'vaccine'), catalog)).toMatchObject({
      item: { itemKind: 'vaccine' },
      issue: null,
    });
  });

  it('o pacote de uma vacina casa pela vacina e pelo número de doses, nunca pela dose avulsa', () => {
    const vaccine = item('vaccine', 'HPV nonavalente');
    const pack = (name: string, doses: number) =>
      item('package', name, { composition: [{ vaccineId: 'HPV nonavalente', doses }] });
    const catalog = [vaccine, pack('Proteção jovem', 2), pack('Proteção adulta', 3)];
    expect(matchItem(row('HPV nonavalente', 'package', 3), catalog)).toMatchObject({
      item: { name: 'Proteção adulta' },
      issue: null,
    });
    const missing = matchItem(row('HPV nonavalente', 'package', 5), catalog);
    expect(missing.item).toBeNull();
    expect(missing.issue).toMatch(/Não achei este pacote/);
  });

  it('nome parecido vira opção, e nome desconhecido fica sem item', () => {
    const catalog = [item('vaccine', 'Meningocócica ACWY'), item('vaccine', 'Meningocócica B')];
    const near = matchItem(row('Meningocócica conjugada ACWY'), catalog);
    expect(near.item).toBeNull();
    expect(near.candidates[0]?.name).toBe('Meningocócica ACWY');
    expect(matchItem(row('Exame de sangue'), catalog)).toMatchObject({ item: null, candidates: [] });
  });
});
