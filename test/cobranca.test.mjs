import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  hostDeTeste, escolherPixApi, pedidoPixTeste, textoLiberar, textoPreviaGratis, lerPrecos,
  mensagemCodigo, novoPendente, lerPendente, situacaoPendente, nuncaVence, limitado, passeVale, textoPasse, textoComprar,
  deveAvisarUso, diaBR, ehRobo,
 codigoRenovavel, horaDeRenovar } from '../cobranca.js';

const OFICIAL = 'https://contador-strike-pix.contadorstrike.workers.dev';

test('modo de teste do Pix só vale no PC e na rede de casa', () => {
  for (const h of ['localhost', '127.0.0.1', '192.168.15.5', '10.0.0.7', '172.20.1.2', '[::1]', 'meu-pc.local']) assert.ok(hostDeTeste(h), h);
  for (const h of ['contadorstrike.app', 'www.contadorstrike.app', '8.8.8.8', '172.32.0.1', '192.169.1.1', '', undefined]) assert.ok(!hostDeTeste(h), String(h));
});

test('?pix=fake no site de verdade é ignorado (não dá vídeo de graça)', () => {
  assert.equal(pedidoPixTeste('contadorstrike.app', 'fake'), null);
  assert.equal(pedidoPixTeste('contadorstrike.app', 'https://outro.servidor'), null);
  // quem já tinha ?pix=fake guardado no celular volta a pagar
  assert.equal(escolherPixApi('contadorstrike.app', 'fake', OFICIAL), OFICIAL);
  assert.equal(escolherPixApi('contadorstrike.app', 'https://outro.servidor', OFICIAL), OFICIAL);
  // ?pix=0 sempre limpa
  assert.equal(pedidoPixTeste('contadorstrike.app', '0'), 'limpar');
});

test('?pix=fake continua funcionando no PC para testar', () => {
  assert.equal(pedidoPixTeste('127.0.0.1', 'fake'), 'salvar');
  assert.equal(pedidoPixTeste('192.168.15.5', 'https://x.workers.dev'), 'salvar');
  assert.equal(pedidoPixTeste('127.0.0.1', 'http://inseguro'), null);
  assert.equal(pedidoPixTeste('127.0.0.1', null), null);
  assert.equal(escolherPixApi('127.0.0.1', 'fake', OFICIAL), 'fake');
  assert.equal(escolherPixApi('127.0.0.1', '', OFICIAL), OFICIAL);
});

test('botão de liberar mostra o preço só quando precisa pagar', () => {
  assert.equal(textoLiberar(true, 1), '✓ Liberar vídeo · R$ 1');
  assert.equal(textoLiberar(true, 2.9), '✓ Liberar vídeo · R$ 2,90');
  assert.equal(textoLiberar(true, undefined), '✓ Liberar vídeo'); // sem preço guardado ainda
  assert.equal(textoLiberar(false, 1), '✓ Salvar vídeo'); // pacote ativo ou já pago
});

test('prévia avisa que é grátis e quanto custa o vídeo limpo', () => {
  assert.equal(textoPreviaGratis({ video: 1, pacote: 14.9 }),
    'Prévia grátis. O vídeo limpo, com o placar, sai por R$ 1 ou vídeos à vontade por 30 dias (R$ 14,90).');
  assert.equal(textoPreviaGratis({ video: 1 }), 'Prévia grátis. O vídeo limpo, com o placar, sai por R$ 1.');
  assert.match(textoPreviaGratis(null), /^Prévia grátis\./);
});

test('preços guardados: aceita só o que faz sentido', () => {
  assert.deepEqual(lerPrecos('{"video":1,"pacote":19.9}'), { video: 1, pacote: 19.9 });
  assert.equal(lerPrecos('{"video":0}'), null);
  assert.equal(lerPrecos('quebrado'), null);
  assert.equal(lerPrecos(''), null);
});

test('mensagem do código para o WhatsApp tem código, validade e como usar', () => {
  const m = mensagemCodigo('STRIKE-AB12CD', '2027-01-09T15:00:00Z', 2);
  assert.match(m, /STRIKE-AB12CD/);
  assert.match(m, /Vale até 09\/01\/2027 em até 2 celulares\./);
  assert.match(m, /abra https:\/\/contadorstrike\.app e toque/);
  assert.match(m, /Tenho cupom ou código/);
  assert.doesNotMatch(mensagemCodigo('STRIKE-AB12CD', '2027-01-09T15:00:00Z'), /em até/); // sem o número de celulares
});

test('Pix pendente: guarda o necessário para retomar e confere depois', () => {
  const agora = Date.parse('2026-12-10T12:00:00Z');
  const cob = { id: 123456, valor: 1, copiaECola: 'pix-cc', qrPng: 'AAAA', expiraEm: '2026-12-10T12:30:00Z' };
  const p = novoPendente(cob, 'video-1', 'video', agora);
  assert.deepEqual(p, { id: '123456', chave: '', video: 'video-1', produto: 'video', valor: 1, copiaECola: 'pix-cc', qrPng: 'AAAA', expiraEm: '2026-12-10T12:30:00Z', criado: agora });
  // lido de volta do celular
  assert.deepEqual(lerPendente(JSON.stringify(p), agora + 60_000), p);
  // velho demais (o vídeo já foi apagado), quebrado ou sem vídeo: ignora
  assert.equal(lerPendente(JSON.stringify(p), agora + 8 * 86_400_000), null);
  assert.equal(lerPendente('{', agora), null);
  assert.equal(lerPendente(JSON.stringify({ ...p, video: '' }), agora), null);
  assert.equal(lerPendente(JSON.stringify({ ...p, id: '../admin' }), agora), null);
});

test('Pix pendente: pago libera, dentro do prazo espera, vencido pede outro', () => {
  const p = { expiraEm: '2026-12-10T12:30:00Z' };
  const antes = Date.parse('2026-12-10T12:10:00Z');
  const depois = Date.parse('2026-12-10T13:00:00Z');
  assert.equal(situacaoPendente(p, true, depois), 'pago'); // caiu mesmo voltando tarde
  assert.equal(situacaoPendente(p, false, antes), 'esperar');
  assert.equal(situacaoPendente(p, false, depois), 'vencido');
});

// ---------- código guardado (pago ou cortesia) ----------

test('código cortesia: nunca vence, com ou sem limite de vídeos', () => {
  const agora = Date.parse('2026-12-10T12:00:00Z');
  const meu = { codigo: 'STRIKE-AAAAAA', expira: '2099-12-31T23:59:59.000Z', usos: null, restam: null };
  assert.ok(nuncaVence(meu.expira));
  assert.ok(passeVale(meu, agora));
  assert.ok(!limitado(meu));
  assert.equal(textoPasse(meu, agora), '✓ Seu código libera vídeos à vontade.');

  const amigo = { codigo: 'STRIKE-BBBBBB', expira: '2099-12-31T23:59:59.000Z', usos: 5, restam: 3 };
  assert.ok(limitado(amigo) && passeVale(amigo, agora));
  assert.equal(textoPasse(amigo, agora), '✓ Seu código libera mais 3 vídeos.');
  assert.equal(textoPasse({ ...amigo, restam: 1, expira: '2027-01-09T12:00:00Z' }, agora), '✓ Seu código libera mais 1 vídeo até 09/01.');
  // acabou os vídeos: não vale mais (cai no Pix)
  assert.ok(!passeVale({ ...amigo, restam: 0 }, agora));
});

test('pacote pago continua como antes', () => {
  const agora = Date.parse('2026-12-10T12:00:00Z');
  const pacote = { codigo: 'STRIKE-CCCCCC', expira: '2026-12-25T12:00:00Z', usos: null, restam: null };
  assert.ok(passeVale(pacote, agora));
  assert.equal(textoPasse(pacote, agora), '✓ Seu pacote vale até 25/12.');
  assert.equal(textoPasse({ ...pacote, expira: '2026-12-12T11:00:00Z' }, agora), '✓ Seu pacote vence em 2 dias (12/12).');
  assert.ok(!passeVale({ ...pacote, expira: '2026-12-01T00:00:00Z' }, agora));
  assert.ok(!passeVale(null, agora));
  // código guardado antes desta versão (sem usos/restam) segue sem limite
  assert.ok(passeVale({ codigo: 'STRIKE-DDDDDD', expira: '2026-12-25T12:00:00Z' }, agora));
});

test('botão de liberar com código que conta vídeos', () => {
  assert.equal(textoLiberar(false, 1, 3), '✓ Liberar vídeo · restam 3 no código');
  assert.equal(textoLiberar(false, 1, null), '✓ Salvar vídeo');
});

test('botão de comprar antes de gravar', () => {
  assert.equal(textoComprar(19.9), '⭐ Strike Pro 30 dias · vídeos e histórico · R$ 19,90');
  assert.equal(textoComprar(undefined), '⭐ Comprar o Strike Pro');
});

test('Pix do pacote comprado antes de gravar (sem vídeo) também é retomado', () => {
  const agora = Date.parse('2026-12-10T12:00:00Z');
  const p = novoPendente({ id: 99, valor: 19.9, copiaECola: 'cc', expiraEm: '2026-12-10T12:30:00Z' }, null, 'pacote', agora);
  assert.equal(p.video, null);
  assert.deepEqual(lerPendente(JSON.stringify(p), agora), p);
  // sem o campo video (dado quebrado) continua ignorado
  const { video, ...semVideo } = p;
  assert.equal(lerPendente(JSON.stringify(semVideo), agora), null);
});

test('linkAjuda: WhatsApp do dono com o número do Pix, sem a chave', async () => {
  const CB = await import('../cobranca.js');
  const u = new URL(CB.linkAjuda('123456789'));
  assert.equal(u.origin + u.pathname, 'https://wa.me/5511989406508');
  assert.match(u.searchParams.get('text'), /Número do Pix: 123456789/);
  assert.doesNotMatch(CB.linkAjuda(undefined), /Pix%3A/);
});

test('linkPerdiCodigo: WhatsApp do dono pedindo nome, data e comprovante', async () => {
  const CB = await import('../cobranca.js');
  const u = new URL(CB.linkPerdiCodigo());
  assert.equal(u.origin + u.pathname, 'https://wa.me/5511989406508');
  assert.match(u.searchParams.get('text'), /Perdi meu código[\s\S]*Nome[\s\S]*Data[\s\S]*comprovante/);
});

test('histórico completo: qualquer código dentro da validade libera (até o de vídeos contados já esgotado)', async () => {
  const { liberaHistorico } = await import('../cobranca.js');
  const agora = Date.parse('2026-12-12T12:00:00Z');
  const futuro = '2027-01-11T00:00:00Z';
  assert.equal(liberaHistorico({ codigo: 'STRIKE-AAAAAA', expira: futuro, usos: null }, agora), true);
  assert.equal(liberaHistorico({ codigo: 'STRIKE-AAAAAA', expira: futuro, usos: 5, restam: 0 }, agora), true);
  assert.equal(liberaHistorico({ codigo: 'STRIKE-AAAAAA', expira: '2026-12-01T00:00:00Z' }, agora), false);
  assert.equal(liberaHistorico(null, agora), false);
});

test('link de divulgador: guarda os anteriores (até 3, sem repetir)', async () => {
  const { novoRef } = await import('../cobranca.js');
  assert.deepEqual(novoRef(null, 'VIDRO', 1), { cupom: 'VIDRO', em: 1 });
  let r = novoRef({ cupom: 'VIDRO', em: 1 }, 'PASSARO', 2);
  assert.deepEqual(r, { cupom: 'PASSARO', em: 2, antes: [{ cupom: 'VIDRO', em: 1 }] });
  r = novoRef(r, 'PASSARO', 3); // tocou na notificação de novo: não perde quem trouxe
  assert.deepEqual(r, { cupom: 'PASSARO', em: 3, antes: [{ cupom: 'VIDRO', em: 1 }] });
  for (const [i, c] of ['A1', 'B1', 'C1', 'D1'].entries()) r = novoRef(r, c, 10 + i);
  assert.deepEqual(r.antes.map((x) => x.cupom), ['C1', 'B1', 'A1']);
  assert.deepEqual(novoRef({ cupom: 5, antes: 'x' }, 'VIDRO', 4), { cupom: 'VIDRO', em: 4 });
});

test('cupom do link: com ou sem acento dá no mesmo, igual ao servidor', async () => {
  const { normCupom } = await import('../cobranca.js');
  const servidor = (await import('../pix-worker/worker.js')).normCupom;
  for (const [txt, certo] of [['xará', 'XARA'], ['XARA\u0301', 'XARA'], [' bcso ', 'BCSO'], ['com espaço', ''], ['a', ''], [null, '']]) {
    assert.equal(normCupom(txt), certo);
    assert.equal(servidor(txt), certo);
  }
});

test('celulares únicos: avisa uma vez por dia, e de novo só se instalou; robô fica de fora', () => {
  assert.equal(deveAvisarUso(null, '2026-12-22', false), true);
  assert.equal(deveAvisarUso('2026-12-22|0', '2026-12-22', false), false);
  assert.equal(deveAvisarUso('2026-12-22|0', '2026-12-22', true), true);
  assert.equal(deveAvisarUso('2026-12-22|1', '2026-12-22', false), false);
  assert.equal(deveAvisarUso('2026-12-21|1', '2026-12-22', true), true);
  assert.equal(diaBR(Date.parse('2026-12-23T02:59:00Z')), '2026-12-22');
  assert.equal(ehRobo({ userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1)' }), true);
  assert.equal(ehRobo({ userAgent: 'Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile' }), false);
});

test('renovar: só código pago com data, e o botão aparece na última semana', () => {
  const agora = Date.parse('2026-01-01T00:00:00Z');
  const p = { codigo: 'STRIKE-ABCDEF', expira: '2026-01-20T00:00:00Z', usos: null };
  assert.equal(codigoRenovavel(p), 'STRIKE-ABCDEF');
  assert.equal(codigoRenovavel({ ...p, usos: 2 }), '');
  assert.equal(codigoRenovavel({ ...p, expira: '2099-12-31T23:59:59.000Z' }), '');
  assert.equal(codigoRenovavel(null), '');
  assert.equal(horaDeRenovar(p, agora), false);
  assert.equal(horaDeRenovar({ ...p, expira: '2026-01-05T00:00:00Z' }, agora), true);
});
