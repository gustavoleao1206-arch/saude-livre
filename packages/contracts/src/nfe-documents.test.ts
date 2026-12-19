import { describe, expect, it } from 'vitest';
import {
  cnpjCompanyRoot,
  commercialUnitFromText,
  FINANCE_TITLE_CANCELLABLE_ORIGINS,
  FINANCE_TITLE_EDITABLE_ORIGINS,
  FINANCE_TITLE_ORIGIN_LABELS,
  FiscalDistributionNoteListQuerySchema,
  isSameCompany,
  NfeDocumentListQuerySchema,
  nfeAccessKeyCheckDigit,
  StockTransferFiscalIssueResolveSchema,
} from './index.js';

const first43 = '2726121144477700016155001000000301112345678';
const KEY = first43 + String(nfeAccessKeyCheckDigit(first43));

describe('Notas de entrada e transferência Matriz → Filial (0.68.0, ADR-0054)', () => {
  it('a empresa é a raiz do CNPJ, com ou sem máscara e com letras', () => {
    expect(cnpjCompanyRoot('11.444.777/0001-61')).toBe('11444777');
    expect(isSameCompany('11444777000161', '11.444.777/0002-42')).toBe(true);
    expect(isSameCompany('12ABC34501DE35', '12abc34501ff00')).toBe(true);
    expect(isSameCompany('11444777000161', '11222333000181')).toBe(false);
  });

  it('a unidade da nota vira dose, frasco ou embalagem; "UN" não diz qual', () => {
    expect(['CX', ' caixa ', 'EMB'].map(commercialUnitFromText)).toEqual(['pack', 'pack', 'pack']);
    expect(['FR', 'Frasco', 'VIAL'].map(commercialUnitFromText)).toEqual(['vial', 'vial', 'vial']);
    expect(['DOSE', 'doses'].map(commercialUnitFromText)).toEqual(['dose', 'dose']);
    expect(['UN', 'UNID', 'PC', ''].map(commercialUnitFromText)).toEqual([null, null, null, null]);
  });

  it('a baixa da pendência pede a chave da nota de ajuste ou a explicação', () => {
    const errors = (value: object) =>
      StockTransferFiscalIssueResolveSchema.safeParse(value).error?.issues.map((i) => i.path.join('.')) ?? [];
    expect(errors({ resolution: 'note_cancelled' })).toEqual([]);
    expect(errors({ resolution: 'return_note' })).toEqual(['nfeKey']);
    expect(errors({ resolution: 'loss_note', nfeKey: '' })).toEqual(['nfeKey']);
    expect(errors({ resolution: 'loss_note', nfeKey: KEY })).toEqual([]);
    expect(errors({ resolution: 'other', note: '' })).toEqual(['note']);
    expect(errors({ resolution: 'other', note: 'Carta de correção' })).toEqual([]);
    // "Nota usada em outro envio" só o sistema grava.
    expect(errors({ resolution: 'reused' })).toEqual(['resolution']);
  });

  it('a lista recusa período invertido e número com letras', () => {
    expect(NfeDocumentListQuerySchema.safeParse({ from: '2026-12-02', to: '2026-12-01' }).success).toBe(false);
    expect(NfeDocumentListQuerySchema.safeParse({ number: 'NF 12' }).success).toBe(false);
    expect(NfeDocumentListQuerySchema.parse({ number: ' 12 ' }).number).toBe('12');
  });

  it('a nota recebida vira conta a pagar a conferir, que o Financeiro completa ou cancela (0.72.0)', () => {
    expect(FINANCE_TITLE_ORIGIN_LABELS.received_note).toBe('Nota recebida');
    expect(FINANCE_TITLE_EDITABLE_ORIGINS).toContain('received_note');
    expect(FINANCE_TITLE_CANCELLABLE_ORIGINS).toContain('received_note');
    const query = (withoutPayable: string) =>
      FiscalDistributionNoteListQuerySchema.safeParse({
        legalEntityId: '019b0000-0000-7000-8000-000000000000',
        withoutPayable,
      });
    expect(query('true').data?.withoutPayable).toBe('true');
    expect(query('talvez').success).toBe(false);
  });
});
