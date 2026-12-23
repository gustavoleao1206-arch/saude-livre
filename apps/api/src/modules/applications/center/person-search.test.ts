import { describe, expect, it } from 'vitest';
import { parseSearch } from './person-search.js';

const valores = (texto: string, cpf: ((c: string) => Uint8Array<ArrayBuffer>) | null = null) =>
  parseSearch(texto, cpf).people?.values ?? null;

/** (ADR-0068) O que a busca da Central entende de cada texto. */
describe('busca da Central de Vacinação', () => {
  it('código com algarismo procura só o código: a letra que sobra não vira nome', () => {
    expect(valores('8A915341')).toEqual(['8a915341']);
    expect(valores('12345678')).toEqual(['12345678']);
    expect(parseSearch('12345678', null).saleNumber).toBe(12345678);
  });

  it('nome sem acento e em qualquer ordem; oito letras valem como nome e como código', () => {
    expect(valores('Conceição  José')).toEqual(['%conceicao%', '%jose%']);
    expect(valores('Fadadeba')).toEqual(['fadadeba', '%fadadeba%']);
  });

  it('CPF só para quem lê o cadastro, e nunca como texto na consulta', () => {
    expect(parseSearch('529.982.247-25', null)).toMatchObject({ impossible: true, byCpf: false });
    const comPermissao = parseSearch('529.982.247-25', () => new Uint8Array([1, 2]));
    expect(comPermissao.byCpf).toBe(true);
    expect(JSON.stringify(comPermissao.people!.values)).not.toContain('529');
    // CPF inválido e pontuação sozinha não acham ninguém.
    expect(parseSearch('111.111.111-11', () => new Uint8Array([1])).impossible).toBe(true);
    expect(parseSearch('--', null).impossible).toBe(true);
  });
});
