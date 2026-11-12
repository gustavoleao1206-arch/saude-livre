import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { generateTemporaryPassword } from '../../core/auth/passwords.js';
import {
  chooseCredentialsOutput,
  CredentialsFile,
  credentialsLines,
  CredentialsOutputError,
} from './credentials-output.js';

// Gerada na hora (nenhum literal com cara de segredo no repositório).
const PASSWORD = generateTemporaryPassword();
const EXPIRES = new Date('2026-11-09T23:00:00.000Z');
const credentials = { email: 'admin@exemplo.test', temporaryPassword: PASSWORD, expiresAt: EXPIRES };

describe('saída da senha provisória dos comandos locais', () => {
  describe('chooseCredentialsOutput', () => {
    it('terminal interativo (stdout é TTY) e sem opções: exibe no terminal', () => {
      expect(chooseCredentialsOutput({ stdoutIsTTY: true })).toEqual({ kind: 'terminal' });
      expect(chooseCredentialsOutput({ stdoutIsTTY: true, printPassword: true })).toEqual({ kind: 'terminal' });
    });

    it('stdout fora de terminal e sem opção: recusa (a senha iria para log)', () => {
      const attempt = () => chooseCredentialsOutput({ stdoutIsTTY: false });
      expect(attempt).toThrow(CredentialsOutputError);
      expect(attempt).toThrow(/--credentials-file/);
      expect(attempt).toThrow(/--print-password/);
    });

    it('--print-password fora de terminal: opt-in explícito com aviso', () => {
      const output = chooseCredentialsOutput({ stdoutIsTTY: false, printPassword: true });
      expect(output.kind).toBe('stdout');
      expect(output.kind === 'stdout' && output.warning).toMatch(/não é um terminal/);
    });

    it('--credentials-file resolve o caminho relativo a partir da pasta informada (terminal ou não)', () => {
      expect(chooseCredentialsOutput({ stdoutIsTTY: false, credentialsFile: 'senha.txt', baseDir: '/tmp/x' })).toEqual({
        kind: 'file',
        path: '/tmp/x/senha.txt',
      });
      expect(chooseCredentialsOutput({ stdoutIsTTY: true, credentialsFile: '/abs/senha.txt' })).toEqual({
        kind: 'file',
        path: '/abs/senha.txt',
      });
    });

    it('recusa as duas opções juntas e caminho vazio', () => {
      expect(() =>
        chooseCredentialsOutput({ stdoutIsTTY: false, credentialsFile: 'a.txt', printPassword: true }),
      ).toThrow(CredentialsOutputError);
      expect(() => chooseCredentialsOutput({ stdoutIsTTY: false, credentialsFile: '  ' })).toThrow(
        CredentialsOutputError,
      );
    });
  });

  describe('credentialsLines', () => {
    it('no terminal (ou opt-in) a senha aparece uma vez; com arquivo, nunca', () => {
      const terminal = credentialsLines({ kind: 'terminal' }, credentials, 'America/Maceio').join('\n');
      expect(terminal.split(PASSWORD)).toHaveLength(2);
      expect(terminal).toContain('admin@exemplo.test');
      expect(terminal).toContain('America/Maceio');

      const stdout = credentialsLines({ kind: 'stdout', warning: 'x' }, credentials, 'America/Maceio').join('\n');
      expect(stdout.split(PASSWORD)).toHaveLength(2);

      const file = credentialsLines({ kind: 'file', path: '/tmp/senha.txt' }, credentials, 'America/Maceio').join('\n');
      expect(file).not.toContain(PASSWORD);
      expect(file).toContain('/tmp/senha.txt');
      expect(file).toContain('admin@exemplo.test');
    });
  });

  describe('CredentialsFile', () => {
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), 'sl-credenciais-'));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it('cria o arquivo com permissão 0600 e grava só a senha e a validade', async () => {
      const path = join(dir, 'senha.txt');
      const file = await CredentialsFile.create(path);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      await file.save(credentials, 'America/Maceio');

      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const content = await readFile(path, 'utf8');
      expect(content.split(PASSWORD)).toHaveLength(2);
      expect(content).toContain(EXPIRES.toISOString());
      expect(content).not.toContain('admin@exemplo.test');
    });

    it('recusa arquivo existente sem tocar no conteúdo', async () => {
      const path = join(dir, 'existente.txt');
      await writeFile(path, 'conteúdo anterior');
      await expect(CredentialsFile.create(path)).rejects.toBeInstanceOf(CredentialsOutputError);
      expect(await readFile(path, 'utf8')).toBe('conteúdo anterior');
    });

    it('discard apaga o arquivo criado (comando que não chegou a gerar a senha)', async () => {
      const path = join(dir, 'descartado.txt');
      const file = await CredentialsFile.create(path);
      await file.discard();
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  });
});
