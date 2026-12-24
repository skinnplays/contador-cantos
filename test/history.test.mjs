import test from 'node:test';
import assert from 'node:assert/strict';
import * as H from '../history.js';

const sess = (bird, n, durationMin = 15, finished = true) => ({
  durationMin, bird, vistoStep: 50, events: Array.from({ length: n }, (_, i) => 1000 + i * 3000), elapsedBefore: 0, startedAt: null, finished,
});
const rodada = (bird, n, at, d = 15) => H.roundFromSession(sess(bird, n, d), at, [], []);

test('mesmo pássaro com maiúsculas, acentos e espaços diferentes', () => {
  assert.equal(H.birdKey('  Maréchal   LMD '), H.birdKey('marechal lmd'));
});

test('só salva roda encerrada, com nome e com cantos', () => {
  assert.equal(H.roundFromSession(sess('Rajada', 10, 15, false), 1, [], []), null);
  assert.equal(H.roundFromSession(sess('', 10), 1, [], []), null);
  assert.equal(H.roundFromSession(sess('Rajada', 0), 1, [], []), null);
  assert.equal(rodada('Rajada', 10, 1).total, 10);
});

test('a mesma roda não entra duas vezes', () => {
  let h = H.emptyHistory();
  h = H.addRound(h, rodada('Rajada', 40, 1));
  h = H.addRound(h, rodada('Rajada', 40, 2));
  assert.equal(h.rounds.length, 1);
});

test('recorde e média separados por tempo de roda', () => {
  let h = H.emptyHistory();
  for (const [n, d, at] of [[100, 15, 1], [120, 15, 2], [80, 10, 3]]) h = H.addRound(h, rodada('Rajada', n, at, d));
  const sm = H.summary(H.roundsOf(h, 'rajada'));
  assert.deepEqual([sm[15].best, sm[15].avg, sm[10].best], [120, 110, 80]);
});

test('compara a roda nova com as anteriores', () => {
  let h = H.emptyHistory();
  h = H.addRound(h, rodada('Rajada', 100, 1));
  const nova = rodada('Rajada', 130, 2);
  h = H.addRound(h, nova);
  assert.deepEqual(H.compare(H.roundsOf(h, 'Rajada'), nova), { kind: 'record', before: 100 });
  const fraca = rodada('Rajada', 90, 3);
  h = H.addRound(h, fraca);
  assert.equal(H.compare(H.roundsOf(h, 'Rajada'), fraca).kind, 'avg');
});

test('lista de aves: mais recente primeiro, com recorde por tempo de roda', () => {
  let h = H.emptyHistory();
  h = H.addRound(h, rodada('Rajada', 100, 1));
  h = H.addRound(h, rodada('Xerife', 90, 5, 10));
  h = H.addRound(h, rodada('rajada', 120, 9));
  const l = H.birdsList(h);
  assert.deepEqual(l.map((b) => [b.bird, b.count, b.best[15] ?? null]), [['rajada', 2, 120], ['Xerife', 1, null]]);
});

test('nome digitado depois da roda acabar salva a roda, e corrigir o nome não duplica', () => {
  const s = sess('m', 152, 10);
  let h = H.upsertRound(H.emptyHistory(), H.roundFromSession(s, 5, [], []));
  for (const nome of ['ma', 'mandrak']) h = H.upsertRound(h, H.roundFromSession({ ...s, bird: nome }, 9, [], []));
  assert.equal(h.rounds.length, 1);
  assert.deepEqual([h.rounds[0].bird, h.rounds[0].at, h.rounds[0].total], ['mandrak', 5, 152]);
  h = H.upsertRound(h, rodada('Xerife', 90, 7));
  assert.equal(h.rounds.length, 2);
});

test('histórico estragado vira vazio, e apagar funciona', () => {
  assert.deepEqual(H.parseHistory('{lixo'), H.emptyHistory());
  let h = H.addRound(H.emptyHistory(), rodada('Rajada', 5, 1));
  h = H.addRound(h, rodada('Xerife', 5, 2));
  assert.deepEqual(H.knownBirds(h), ['Xerife', 'Rajada']);
  assert.equal(H.removeBird(h, 'rajada').rounds.length, 1);
});

test('agrupa por dia: a de 10 e a de 15 da mesma ave no mesmo dia viram dez-quinze', () => {
  const dia = (at) => String(Math.floor(at / 100));
  const rs = [rodada('Rajada', 70, 101, 10), rodada('Rajada', 150, 105, 15), rodada('Rajada', 60, 201, 10)];
  const d = H.byDay(rs, dia);
  assert.deepEqual(d.map((x) => [x.day, x.dez, x.quinze, x.rounds.length]), [['2', 60, null, 1], ['1', 70, 150, 2]]);
});

// ---------- Strike Pro: histórico completo ----------
test('grátis mostra as últimas 5 rodas da ave; o resto fica trancado (mas guardado)', () => {
  let h = H.emptyHistory();
  for (let i = 1; i <= 8; i++) h = H.addRound(h, rodada('Marechal', 100 + i, i * 1000));
  const todas = H.roundsByKey(h, 'marechal');
  const g = H.rodasVisiveis(todas, false);
  assert.equal(g.rodas.length, 5);
  assert.equal(g.trancadas, 3);
  assert.deepEqual(g.rodas.map((r) => r.total), [108, 107, 106, 105, 104]); // as mais novas
  assert.equal(H.rodasVisiveis(todas, true).rodas.length, 8);
  assert.equal(H.rodasVisiveis(todas, true).trancadas, 0);
  assert.equal(H.rodasVisiveis(todas.slice(0, 5), false).trancadas, 0);
  assert.equal(h.rounds.length, 8); // nada é apagado
});

test('carência: só as aves que já tinham mais de 5 rodas, por 30 dias', () => {
  let h = H.emptyHistory();
  for (let i = 1; i <= 6; i++) h = H.addRound(h, rodada('Marechal', 100 + i, i * 1000));
  for (let i = 1; i <= 3; i++) h = H.addRound(h, rodada('Trovão', 90 + i, i * 1000));
  const agora = Date.parse('2026-12-12T12:00:00Z');
  const c = H.iniciarCarencia(h, agora);
  assert.deepEqual(c.aves, ['marechal']);
  assert.equal(c.ate, agora + 30 * 86_400_000);
  assert.equal(H.emCarencia(c, 'marechal', agora + 29 * 86_400_000), true);
  assert.equal(H.emCarencia(c, 'marechal', agora + 31 * 86_400_000), false);
  assert.equal(H.emCarencia(c, 'trovao', agora), false);
  // quem não tinha nenhuma ave assim não ganha carência depois (fica guardado ate = 0)
  const nova = H.iniciarCarencia(H.emptyHistory(), agora);
  assert.deepEqual(nova, { ate: 0, aves: [] });
  assert.equal(H.emCarencia(nova, 'marechal', agora), false);
  // ida e volta pelo armazenamento
  assert.deepEqual(H.lerCarencia(JSON.stringify(c)), c);
  assert.equal(H.lerCarencia('lixo'), null);
  assert.equal(H.lerCarencia(null), null);
});

test('segurança: roda com texto no lugar dos números (vinda da nuvem) é recusada', () => {
  const ok = rodada('Fubá', 30, Date.now());
  assert.equal(H.isRound({ ...ok, perMinute: [1, 2, 3] }), true);
  assert.equal(H.isRound({ ...ok, perMinute: ['<img src=x onerror=alert(1)>'] }), false);
  assert.equal(H.isRound({ ...ok, perMinute: [-1] }), false);
  assert.equal(H.isRound({ ...ok, vistos: ['<b>'] }), false);
});
