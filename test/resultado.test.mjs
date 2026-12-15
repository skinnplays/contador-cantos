import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codificar, decodificar, linkDaRoda, placarTexto } from '../resultado.js';

const roda = { ave: 'Delírio', especie: 'Coleiro', min: 15, porMinuto: [5, 6, 4, 3, 5, 6, 4, 3, 5, 4, 4, 5, 3, 4, 5], dez: 45, total: 66, quando: Date.UTC(2026, 11, 13, 15, 30) };

test('link da roda: vai e volta igual', () => {
  const d = decodificar(codificar(roda));
  assert.deepEqual(d, roda);
});

test('link da roda: cabe num link de WhatsApp e usa só caracteres de URL', () => {
  const l = linkDaRoda(roda);
  assert.ok(l.startsWith('https://contadorstrike.app/?r='));
  assert.ok(l.length < 300, String(l.length));
  assert.match(l.split('?r=')[1], /^[A-Za-z0-9_-]+$/);
});

test('link da roda: roda de 10 sem dez e nome com acento', () => {
  const r = { ave: 'Pé de Pano', especie: '', min: 10, porMinuto: [1, 2, 3, 0, 0, 0, 0, 0, 0, 4], dez: null, total: 10, quando: 1_800_000_000_000 };
  assert.deepEqual(decodificar(codificar(r)), r);
});

test('link da roda: link estragado ou malicioso abre o app normal', () => {
  for (const ruim of ['', 'xx', '!!!', 'a'.repeat(2000), codificar(roda).slice(0, 20), null, 123]) assert.equal(decodificar(ruim), null);
  const evil = Buffer.from(JSON.stringify({ v: 1, a: '<img src=x onerror=alert(1)>', e: '', m: 15, p: [1], t: 1, q: 1 })).toString('base64url');
  assert.equal(decodificar(evil).ave.includes('<'), false);
  const fora = Buffer.from(JSON.stringify({ v: 1, a: 'x', m: 99, p: [1], t: 1 })).toString('base64url');
  assert.equal(decodificar(fora), null);
  const negativo = Buffer.from(JSON.stringify({ v: 1, a: 'x', m: 10, p: [-1], t: 1 })).toString('base64url');
  assert.equal(decodificar(negativo), null);
});

test('link da roda: placar no jeito do torneio', () => {
  assert.equal(placarTexto(roda), '45-66 (dez-quinze)');
  assert.equal(placarTexto({ min: 10, total: 30, dez: 30 }), '30 cantos em 10 minutos');
  assert.equal(placarTexto({ min: 1, total: 1 }), '1 canto em 1 minuto');
});
