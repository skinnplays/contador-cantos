// Histórico na nuvem (Strike Pro): regras do celular (nuvem.js) e a rota /historico do servidor
// (D1 simulado com node:sqlite), incluindo dois celulares com o mesmo código.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as H from '../history.js';
import * as N from '../nuvem.js';
import worker, { lerEnvioHistorico, RODAS_POR_RESPOSTA } from '../pix-worker/worker.js';

const SCHEMA = fs.readFileSync(new URL('../pix-worker/schema.sql', import.meta.url), 'utf8');
const ORIGEM = 'https://contadorstrike.app';
const CODIGO = 'STRIKE-ABC234';
const FUTURO = new Date(Date.now() + 30 * 86_400_000).toISOString();

const sess = (bird, n, durationMin = 15, inicio = 1000) => ({
  durationMin, bird, vistoStep: 50, events: Array.from({ length: n }, (_, i) => inicio + i * 3000), elapsedBefore: 0, startedAt: null, finished: true,
});
const rodada = (bird, n, at, inicio = 1000) => H.roundFromSession(sess(bird, n, 15, inicio), at, [], []);

function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const prep = (sql, args = []) => ({
    bind: (...a) => prep(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
  });
  return { prepare: (sql) => prep(sql), raw: db };
}
function kv() {
  const m = new Map();
  return {
    get: async (k, tipo) => { const v = m.get(k); return v == null ? null : tipo === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, v); },
  };
}

let env;
const passe = (extra = {}) => ({ expira: FUTURO, aparelhos: [], max: 2, usos: null, plano: 'pacote', ...extra });
beforeEach(async () => {
  env = { MP_ACCESS_TOKEN: 'x', PASSES: kv(), DB: d1(), ORIGENS: ORIGEM };
  await env.PASSES.put(`passe:${CODIGO}`, JSON.stringify(passe()));
});

async function chamar(corpo) {
  const r = await worker.fetch(new Request('https://pix.test/historico', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: ORIGEM }, body: JSON.stringify(corpo),
  }), env);
  return { status: r.status, dados: await r.json() };
}

// um celular de mentira: histórico + estado da nuvem, sincroniza igual ao app.js
function celular(aparelho, codigo = CODIGO) {
  const c = { aparelho, codigo, hist: H.emptyHistory(), salvo: null };
  c.sync = async () => {
    let est = N.lerEstado(c.salvo, c.codigo);
    for (let volta = 0; volta < 40; volta++) {
      const enviado = N.mudancas(c.hist, est.foto);
      const r = await chamar({ codigo: c.codigo, aparelho, anterior: est.anterior || undefined, desde: N.desdeDo(est, volta === 0), rodas: enviado.rodas, apagadas: enviado.apagadas });
      if (r.status !== 200) return r;
      c.hist = N.aplicar(c.hist, r.dados.rodas, enviado);
      est = N.avancar(est, enviado, r.dados);
      c.salvo = JSON.stringify(est);
      if (!enviado.resto && !r.dados.mais) return r;
    }
    throw new Error('não terminou');
  };
  return c;
}
const nomes = (h) => h.rounds.map((r) => `${r.bird}:${r.total}`).sort();

// ---------- regras do celular ----------
test('mudanças: rodas novas, renomeadas e apagadas desde a foto', () => {
  const a = rodada('Rajada', 40, 1), b = rodada('Trovão', 50, 2, 5000);
  let h = H.addRound(H.addRound(H.emptyHistory(), a), b);
  let m = N.mudancas(h, {});
  assert.equal(m.rodas.length, 2);
  assert.deepEqual(m.apagadas, []);
  const foto = { [H.sigOf(a.id)]: a.id, [H.sigOf(b.id)]: b.id };
  assert.equal(N.mudancas(h, foto).rodas.length, 0);
  h = H.upsertRound(h, rodada('Rajadinha', 40, 9)); // nome corrigido: mesma roda
  h = H.removeRound(h, b.id);
  m = N.mudancas(h, foto);
  assert.deepEqual(m.rodas.map((x) => x.roda.bird), ['Rajadinha']);
  assert.deepEqual(m.apagadas, [H.sigOf(b.id)]);
});

test('mudanças vão em partes de 200', () => {
  let h = H.emptyHistory();
  for (let i = 0; i < 250; i++) h = H.addRound(h, rodada('Rajada', 10, i, 1000 + i));
  const m = N.mudancas(h, {});
  assert.equal(m.rodas.length, 200);
  assert.equal(m.resto, true);
});

test('aplicar: junta, troca o nome, apaga e ignora lixo e o próprio eco', () => {
  const a = rodada('Rajada', 40, 1);
  const h = H.addRound(H.emptyHistory(), a);
  assert.equal(N.aplicar(h, [{ sig: H.sigOf(a.id), roda: a }]), h, 'nada mudou: mesmo objeto');
  assert.equal(N.aplicar(h, [{ sig: 'x', roda: { id: 'lixo' } }, null]), h);
  const ren = { ...a, id: a.id.replace('rajada', 'trovao'), bird: 'Trovão', key: 'trovao' };
  assert.deepEqual(nomes(N.aplicar(h, [{ sig: H.sigOf(a.id), roda: ren }])), ['Trovão:40']);
  assert.equal(N.aplicar(h, [{ sig: H.sigOf(a.id), roda: null }]).rounds.length, 0);
  // eco do que acabou de mandar não desfaz o que mudou aqui enquanto isso
  const enviado = { rodas: [{ sig: H.sigOf(a.id), roda: ren }], apagadas: [] };
  assert.equal(N.aplicar(h, [{ sig: H.sigOf(a.id), roda: ren }], enviado), h);
});

test('estado: código novo começa do zero e leva o anterior', () => {
  const e = N.avancar(N.lerEstado(null, CODIGO), { rodas: [], apagadas: [] }, { rodas: [], cursor: { t: 50, sig: 'a' } });
  assert.deepEqual([e.codigo, e.t, e.sig, e.anterior], [CODIGO, 50, 'a', null]);
  const outro = N.lerEstado(JSON.stringify(e), 'STRIKE-XYZ789');
  assert.deepEqual([outro.codigo, outro.t, outro.anterior], ['STRIKE-XYZ789', 0, CODIGO]);
  assert.deepEqual(N.lerEstado('{estragado', CODIGO).foto, {});
  assert.deepEqual(N.desdeDo({ t: 500_000, sig: 'z' }, true), { t: 500_000 - N.FOLGA_MS, sig: '' });
  assert.deepEqual(N.desdeDo({ t: 500_000, sig: 'z' }, false), { t: 500_000, sig: 'z' });
});

// ---------- servidor ----------
test('servidor recusa envio estranho', () => {
  assert.equal(lerEnvioHistorico({ rodas: [{ sig: "1'; drop", roda: { id: 'a' } }] }), null);
  assert.equal(lerEnvioHistorico({ rodas: [{ sig: '15|1|2|3', roda: 'texto' }] }), null);
  assert.equal(lerEnvioHistorico({ rodas: [{ sig: '15|1|2|3', roda: { id: 'a', x: 'y'.repeat(30_000) } }] }), null);
  assert.equal(lerEnvioHistorico({ rodas: Array(201).fill({ sig: '15|1|2|3', roda: { id: 'a' } }) }), null);
  assert.equal(lerEnvioHistorico({ desde: { t: -1 } }), null);
  assert.ok(lerEnvioHistorico({}));
});

test('sem código válido não entra: inválido, inexistente, vencido, cancelado, celulares demais', async () => {
  const base = { aparelho: 'aparelho-1234', rodas: [], apagadas: [] };
  assert.equal((await chamar({ ...base, codigo: 'nada' })).status, 400);
  assert.equal((await chamar({ ...base, codigo: 'STRIKE-ZZZ999' })).status, 404);
  assert.equal((await chamar({ ...base, codigo: CODIGO, aparelho: 'x' })).status, 400);
  await env.PASSES.put(`passe:${CODIGO}`, JSON.stringify(passe({ expira: new Date(Date.now() - 1000).toISOString() })));
  assert.equal((await chamar({ ...base, codigo: CODIGO })).status, 410);
  await env.PASSES.put(`passe:${CODIGO}`, JSON.stringify(passe({ cancelado: 'x' })));
  assert.equal((await chamar({ ...base, codigo: CODIGO })).status, 404);
  await env.PASSES.put(`passe:${CODIGO}`, JSON.stringify(passe({ aparelhos: ['aparelho-aaaa', 'aparelho-bbbb'] })));
  assert.equal((await chamar({ ...base, codigo: CODIGO })).status, 409);
});

test('dois celulares com o mesmo código: o histórico vai e volta, nome corrigido e apagado também', async () => {
  const A = celular('aparelho-AAAA1111');
  const B = celular('aparelho-BBBB2222');
  const r1 = rodada('Rajada', 40, 1), r2 = rodada('Trovão', 55, 2, 7000);
  A.hist = H.addRound(H.addRound(A.hist, r1), r2);
  assert.equal((await A.sync()).status, 200);
  B.hist = H.addRound(B.hist, rodada('Bala', 30, 3, 9000));
  await B.sync();
  assert.deepEqual(nomes(B.hist), ['Bala:30', 'Rajada:40', 'Trovão:55'], 'celular novo recebe tudo');
  await A.sync();
  assert.deepEqual(nomes(A.hist), nomes(B.hist));
  // A corrige o nome e apaga uma; B recebe
  A.hist = H.upsertRound(A.hist, rodada('Rajadão', 40, 99));
  A.hist = H.removeRound(A.hist, r2.id);
  await A.sync();
  await B.sync();
  assert.deepEqual(nomes(B.hist), ['Bala:30', 'Rajadão:40']);
  // sincronizar de novo sem mudança não muda nada
  const antes = B.hist;
  await B.sync();
  assert.equal(B.hist, antes);
  const n = env.DB.raw.prepare('SELECT COUNT(*) AS n FROM rodas WHERE apagada = 0').get().n;
  assert.equal(n, 2);
});

test('muitas rodas vão e voltam em partes', async () => {
  const A = celular('aparelho-AAAA1111');
  for (let i = 0; i < RODAS_POR_RESPOSTA + 120; i++) A.hist = H.addRound(A.hist, rodada('Rajada', 10 + (i % 50), i + 1, 1000 + i));
  await A.sync();
  const B = celular('aparelho-BBBB2222');
  await B.sync();
  assert.equal(B.hist.rounds.length, RODAS_POR_RESPOSTA + 120);
});

test('renovou com outro código: o histórico do código anterior vem junto', async () => {
  const A = celular('aparelho-AAAA1111');
  A.hist = H.addRound(A.hist, rodada('Rajada', 40, 1));
  await A.sync();
  const NOVO = 'STRIKE-NEW234';
  await env.PASSES.put(`passe:${NOVO}`, JSON.stringify(passe()));
  // o código antigo venceu; o celular entra com o novo
  await env.PASSES.put(`passe:${CODIGO}`, JSON.stringify(passe({ aparelhos: ['aparelho-AAAA1111'], expira: new Date(Date.now() - 1000).toISOString() })));
  A.codigo = NOVO;
  await A.sync();
  // celular novo, só com o código novo, recebe o histórico antigo
  const B = celular('aparelho-BBBB2222', NOVO);
  await B.sync();
  assert.deepEqual(nomes(B.hist), ['Rajada:40']);
});

test('não copia o histórico de um código que este celular nunca usou', async () => {
  const A = celular('aparelho-AAAA1111');
  A.hist = H.addRound(A.hist, rodada('Rajada', 40, 1));
  await A.sync();
  const NOVO = 'STRIKE-NEW234';
  await env.PASSES.put(`passe:${NOVO}`, JSON.stringify(passe()));
  const intruso = await chamar({ codigo: NOVO, aparelho: 'aparelho-INTRUSO1', anterior: CODIGO, rodas: [], apagadas: [] });
  assert.equal(intruso.status, 200);
  assert.deepEqual(intruso.dados.rodas, []);
});
