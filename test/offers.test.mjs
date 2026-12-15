import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickOffer, PRODUCTS, PESOS } from '../offers.js';

const P = [
  { id: 'a', durations: [15], tiers: ['saude'] },
  { id: 'b', durations: [15], tiers: ['saude'] },
  { id: 'c', durations: [15], tiers: ['saude'] },
];
const LIM = { 15: { max: 140, low: 60 } };
const pesos = { a: 3, b: 1, c: 0.5 };

test('sugestões: fora da faixa não mostra nada', () => {
  assert.equal(pickOffer(15, 200, {}, P, LIM, '', () => 0, pesos), null);
});

test('sugestões: primeiro mostra o que a pessoa ainda não viu', () => {
  const p = pickOffer(15, 10, { a: 1, b: 2 }, P, LIM, '', () => 0, pesos);
  assert.equal(p.id, 'c');
});

test('sugestões: todos vistos → sorteia pelo peso sem repetir o último', () => {
  const seen = { a: 3, b: 1, c: 2 }; // "a" foi o último
  for (const r of [0, 0.3, 0.6, 0.99]) {
    const p = pickOffer(15, 10, seen, P, LIM, '', () => r, pesos);
    assert.notEqual(p.id, 'a');
  }
  // b tem peso 1 e c 0,5: b ocupa 2/3 do sorteio
  assert.equal(pickOffer(15, 10, seen, P, LIM, '', () => 0.6, pesos).id, 'b');
  assert.equal(pickOffer(15, 10, seen, P, LIM, '', () => 0.7, pesos).id, 'c');
});

test('sugestões: produto com mais cliques aparece mais vezes', () => {
  const n = { a: 0, b: 0, c: 0 };
  let x = 1;
  const rand = () => { x = (x * 9301 + 49297) % 233280; return x / 233280; };
  for (let i = 0; i < 3000; i++) n[pickOffer(15, 10, {}, P, LIM, '', rand, pesos).id]++;
  assert.ok(n.a > n.b && n.b > n.c, JSON.stringify(n));
});

test('sugestões: só um produto possível continua aparecendo', () => {
  assert.equal(pickOffer(15, 10, { a: 5 }, [P[0]], LIM, '', () => 0.5, pesos).id, 'a');
});

test('sugestões: todo peso aponta para um produto que existe', () => {
  const ids = new Set(PRODUCTS.map((p) => p.id));
  for (const id of Object.keys(PESOS)) assert.ok(ids.has(id), id);
});
