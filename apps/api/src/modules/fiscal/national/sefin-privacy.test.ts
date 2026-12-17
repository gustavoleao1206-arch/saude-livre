import { describe, it, expect } from 'vitest';
import { sefinErrors } from './sefin-api.js';

describe('NFS-e · privacidade da rejeição', () => {
  it('mantém apenas o código e a orientação segura da Sefin', () => {
    const response = sefinErrors(
      {
        erros: [
          { codigo: 'E0014', descricao: 'Nome sintético', complemento: '000.000.000-00' },
          { codigo: 'TOKEN-SINTETICO', descricao: 'Conteúdo sensível' },
        ],
      },
      422,
    );
    expect(response.map((error) => error.code)).toEqual(['E0014', 'http_422']);
    expect(JSON.stringify(response)).not.toMatch(/sintético|TOKEN|000\.000|sensível/);
  });
});
