import { describe, expect, it } from 'vitest';
import { CpfLookupSourceSchema, PatientCpfLookupRequestSchema, PatientCpfLookupResultSchema } from './index.js';

/** CPF sintético com dígitos verificadores válidos (não é de ninguém). */
const CPF = '52998224725';

describe('consulta de CPF (0.56.0, ADR-0046)', () => {
  it('o pedido aceita só o CPF, formatado ou não; a data de nascimento é opcional', () => {
    expect(PatientCpfLookupRequestSchema.parse({ cpf: '529.982.247-25' })).toEqual({ cpf: CPF });
    expect(PatientCpfLookupRequestSchema.parse({ cpf: CPF, birthDate: '1990-05-10' })).toEqual({
      cpf: CPF,
      birthDate: '1990-05-10',
    });
    expect(PatientCpfLookupRequestSchema.safeParse({ cpf: '11111111111' }).success).toBe(false);
    expect(PatientCpfLookupRequestSchema.safeParse({}).success).toBe(false);
    // A data, quando vem, continua validada (aba antiga aberta durante a publicação).
    expect(PatientCpfLookupRequestSchema.safeParse({ cpf: CPF, birthDate: '1990-02-31' }).success).toBe(false);
  });

  it('o resultado traz a data de nascimento encontrada, e a fonte pode ser a Assertiva', () => {
    expect(CpfLookupSourceSchema.options).toContain('assertiva');
    const found = {
      matched: true,
      fullName: 'Pessoa Fictícia da Silva',
      socialName: null,
      birthDate: '1985-07-21',
      situation: null,
      source: 'assertiva',
    } as const;
    expect(PatientCpfLookupResultSchema.parse(found)).toEqual(found);
    const notFound = { ...found, matched: false, fullName: null, birthDate: null };
    expect(PatientCpfLookupResultSchema.parse(notFound)).toEqual(notFound);
    expect(PatientCpfLookupResultSchema.safeParse({ ...found, birthDate: '21/07/1985' }).success).toBe(false);
    const { birthDate: _omitted, ...withoutBirthDate } = found;
    expect(PatientCpfLookupResultSchema.safeParse(withoutBirthDate).success).toBe(false);
  });
});
