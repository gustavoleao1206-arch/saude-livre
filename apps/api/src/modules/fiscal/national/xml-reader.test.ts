import { describe, expect, it } from 'vitest';
import { readXml, XmlReadError, xmlAt, xmlText } from './xml-reader.js';

describe('leitor de XML dos documentos que vêm de fora (ADR-0050)', () => {
  it('lê elementos, atributos, texto, CDATA, entidades e comentários, sem o prefixo do namespace', () => {
    const root = readXml(
      '\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- nota --><n:a xmlns:n="urn:x" Id=\'1&amp;2\'>' +
        '<n:b>Jo&#227;o &amp; Cia &lt;3&gt; &#x41;</n:b><n:b/><c><![CDATA[<d>não é elemento</d>]]></c ></n:a>\n',
    );
    expect(root.name).toBe('a');
    expect(root.attributes['Id']).toBe('1&2');
    expect(root.children.map((c) => c.name)).toEqual(['b', 'b', 'c']);
    expect(xmlText(root, 'b')).toBe('João & Cia <3> A');
    expect(xmlText(root, 'c')).toBe('<d>não é elemento</d>');
    expect(xmlAt(root, 'c/d')).toBeNull();
    expect(xmlText(root, 'x/y')).toBeNull();
  });

  it('recusa DTD, entidade desconhecida, marcação torta, caractere de controle e documento grande demais', () => {
    const recusados = [
      '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>',
      '<!DOCTYPE a [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;">]><a>&b;</a>',
      '<a>&x;</a>',
      '<a>&constructor;</a>',
      '<a>&#0;</a>',
      '<a>&#xD800;</a>',
      '<a>\u0000</a>',
      '<a>a & b</a>',
      '<a><b></a></b>',
      '<a>',
      '</a>',
      '<a/><b/>',
      'texto<a/>',
      '<a/>texto',
      '',
      '<a b=1/>',
      '<a b="1"c="2"/>',
      '<1a/>',
      '<a><!-- sem fim</a>',
      '<a>'.repeat(61) + '</a>'.repeat(61),
      `<a>${'<b/>'.repeat(20_001)}</a>`,
    ];
    for (const xml of recusados) expect(() => readXml(xml), xml.slice(0, 60)).toThrow(XmlReadError);
  });
});
