import { test } from 'node:test';
import assert from 'node:assert/strict';
import { precos, normalizarCodigo } from '../pix-worker/worker.js';

const env = { PRECO_VIDEO: '1', PRECO_PACOTE: '19.90' };

test('preços sem cupom', () => {
  const p = precos(env, '');
  assert.deepEqual([p.video, p.pacoteCheio, p.pacote, p.cupom], [1, 19.9, 19.9, null]);
  assert.deepEqual(p.planos.map((x) => x.id), ['video', 'pacote']);
});

test('cupom do parceiro baixa só o pacote, sem diferenciar maiúsculas', () => {
  const p = precos(env, ' arqueiro ', { cupom: 'ARQUEIRO', desconto: 25 });
  assert.deepEqual([p.video, p.pacoteCheio, p.pacote, p.cupom], [1, 19.9, 14.9, 'ARQUEIRO']);
});

test('cupom sem cadastro não dá desconto, nem com a lista fixa de antigamente', () => {
  for (const e of [env, { ...env, CUPONS: '{"ARQUEIRO": 14.90}' }]) {
    const p = precos(e, 'ARQUEIRO');
    assert.deepEqual([p.pacote, p.cupom], [19.9, null]);
  }
});

test('código aceita com ou sem STRIKE-, minúsculas e espaços', () => {
  assert.equal(normalizarCodigo('strike-ab23cd'), 'STRIKE-AB23CD');
  assert.equal(normalizarCodigo(' AB23 CD '), 'STRIKE-AB23CD');
  assert.equal(normalizarCodigo('STRIKE-ABC'), null);
  assert.equal(normalizarCodigo(''), null);
});
