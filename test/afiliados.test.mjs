// Painel dos divulgadores: fluxo completo no servidor (D1 simulado com node:sqlite, Mercado Pago falso).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker, { atribuir, normCupom, precos, comDesconto, montarPlanos, criarToken, lerToken, diaBR, redeDoIp } from '../pix-worker/worker.js';

const SCHEMA = fs.readFileSync(new URL('../pix-worker/schema.sql', import.meta.url), 'utf8');
const ORIGEM = 'https://contadorstrike.app';
const ADMIN = 'admin-token-de-teste-1234567890';

// D1 mínimo em cima do SQLite do Node
function d1() {
  const db = new DatabaseSync(':memory:');
  db.exec(SCHEMA);
  const prep = (sql, args = []) => ({
    bind: (...a) => prep(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => { const r = db.prepare(sql).run(...args); return { meta: { changes: r.changes } }; },
  });
  const batch = async (lista) => {
    db.exec('BEGIN');
    try { const r = []; for (const s of lista) r.push(await s.run()); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };
  return { prepare: (sql) => prep(sql), batch, raw: db };
}
function kv() {
  const m = new Map();
  return {
    get: async (k, tipo) => { const v = m.get(k); return v == null ? null : tipo === 'json' ? JSON.parse(v) : v; },
    put: async (k, v) => { m.set(k, v); },
  };
}

// Mercado Pago falso: guarda os pagamentos criados; `aprovar(id)` marca como pago
let pagamentos;
let fetchOriginal;
function mpFalso() {
  pagamentos = new Map();
  let prox = 1000;
  fetchOriginal = globalThis.fetch;
  globalThis.fetch = async (u, op = {}) => {
    const url = String(u);
    if (url === 'https://api.mercadopago.com/v1/payments' && op.method === 'POST') {
      const b = JSON.parse(op.body);
      const pg = { id: prox++, status: 'pending', payment_method_id: 'pix', transaction_amount: b.transaction_amount, metadata: b.metadata, notification_url: b.notification_url,
        point_of_interaction: { transaction_data: { qr_code: 'pix-copia-e-cola', qr_code_base64: 'AAAA' } } };
      pagamentos.set(String(pg.id), pg);
      return Response.json(pg, { status: 201 });
    }
    const m = url.match(/payments\/(\d+)$/);
    if (m) return pagamentos.has(m[1]) ? Response.json(pagamentos.get(m[1])) : Response.json({}, { status: 404 });
    throw new Error(`fetch inesperado: ${url}`);
  };
}
const aprovar = (id) => Object.assign(pagamentos.get(String(id)), { status: 'approved', date_approved: new Date().toISOString() });

let env;
beforeEach(() => {
  mpFalso();
  env = { MP_ACCESS_TOKEN: 'x', PASSES: kv(), DB: d1(), ADMIN_TOKEN: ADMIN, SESSAO_SEGREDO: 'segredo-de-teste', ORIGENS: ORIGEM, PRECO_VIDEO: '1', PRECO_PACOTE: '19.90' };
});
afterEach(() => { globalThis.fetch = fetchOriginal; });

async function chamar(metodo, caminho, { corpo, token, origem = ORIGEM, ip } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (origem) headers.Origin = origem;
  if (ip) headers['CF-Connecting-IP'] = ip;
  if (token) headers.Authorization = `Bearer ${token}`;
  const r = await worker.fetch(new Request(`https://pix.test${caminho}`, { method: metodo, headers, body: corpo ? JSON.stringify(corpo) : undefined }), env);
  const txt = await r.text();
  let dados = txt;
  try { dados = JSON.parse(txt); } catch { /* texto */ }
  return { status: r.status, dados };
}
const criarParceiro = (extra = {}) => chamar('POST', '/admin/parceiro', { token: ADMIN, corpo: { cupom: 'arqueiro', nome: 'Arqueiro', comissao: 30, desconto: 25, senha: 'segredo1', ...extra } });
const entrar = async (senha = 'segredo1') => (await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha } })).dados.token;

// ---------- regras puras ----------
test('cupom normalizado e inválidos descartados', () => {
  assert.equal(normCupom(' arqueiro '), 'ARQUEIRO');
  assert.equal(normCupom('xará'), 'XARA');
  assert.equal(normCupom('XARA\u0301'), 'XARA'); // acento separado (alguns teclados)
  assert.equal(normCupom('Ração'), 'RACAO');
  assert.equal(normCupom('a'), '');
  assert.equal(normCupom('com espaço'), '');
  assert.equal(normCupom("x'; drop"), '');
});

test('atribuição: cupom aplicado vence o link; link vale por 30 dias', () => {
  const agora = Date.parse('2026-12-04T12:00:00Z');
  const dia = 86_400_000;
  assert.deepEqual(atribuir('ARQUEIRO', { cupom: 'OUTRO', em: agora }, agora), { cupom: 'ARQUEIRO', origem: 'cupom' });
  assert.deepEqual(atribuir('', { cupom: 'outro', em: agora - 29 * dia }, agora), { cupom: 'OUTRO', origem: 'link' });
  assert.equal(atribuir('', { cupom: 'OUTRO', em: agora - 31 * dia }, agora), null);
  assert.equal(atribuir('', { cupom: 'OUTRO', em: agora + 5 * dia }, agora), null); // data no futuro: ignora
  assert.equal(atribuir('', null, agora), null);
});

test('preço: divulgador sem desconto ainda devolve o cupom (para contar a venda)', () => {
  const e = { PRECO_VIDEO: '1', PRECO_PACOTE: '19.90' };
  const sem = precos(e, 'ARQUEIRO', { cupom: 'ARQUEIRO', desconto: 0 });
  assert.deepEqual([sem.video, sem.pacoteCheio, sem.pacote, sem.cupom], [1, 19.9, 19.9, 'ARQUEIRO']);
  assert.equal(precos(e, 'ARQUEIRO', { cupom: 'ARQUEIRO', desconto: 25 }).pacote, 14.9);
});

test('desconto em %: arredonda para baixo de 10 em 10 centavos e não vale no avulso', () => {
  assert.equal(comDesconto(19.9, 25), 14.9);
  assert.equal(comDesconto(149.9, 20), 119.9);
  assert.equal(comDesconto(1, 90), 0.5); // nunca abaixo de R$ 0,50
  const planos = montarPlanos({ PRECO_VIDEO: '2.90', PRECO_PACOTE: '19.90' }, [{ id: 'pro365', nome: 'Anual', preco: 149.9, dias: 365, aparelhos: 2, ativo: 1 }]);
  const p = precos({}, 'ARQUEIRO', { cupom: 'ARQUEIRO', desconto: 20 }, planos);
  assert.deepEqual(p.planos.map((x) => [x.id, x.preco]), [['video', 2.9], ['pacote', 15.9], ['pro365', 119.9]]);
});

test('planos de fábrica: só avulso e Pro 30 dias à venda; os novos esperam o dono ligar', () => {
  const p = montarPlanos({ PRECO_VIDEO: '1', PRECO_PACOTE: '19.90' });
  assert.deepEqual(p.map((x) => x.id), ['video', 'pacote', 'pro180', 'pro365', 'criatorio']);
  assert.deepEqual(p.filter((x) => x.ativo).map((x) => x.id), ['video', 'pacote']);
  // o dono não consegue tirar o avulso nem o Pro 30 dias de venda
  assert.equal(montarPlanos({}, [{ id: 'pacote', nome: 'x', preco: 20, dias: 30, aparelhos: 2, ativo: 0 }])[1].ativo, 1);
});

test('token: vale 30 dias, não aceita assinatura trocada', async () => {
  const t = await criarToken('s', 'ARQUEIRO', 0);
  assert.equal(await lerToken('s', t, 1000), 'ARQUEIRO');
  assert.equal(await lerToken('outro', t, 1000), null);
  assert.equal(await lerToken('s', t.replace('ARQUEIRO', 'TROVAO'), 1000), null);
  assert.equal(await lerToken('s', t, 31 * 86_400_000), null);
  assert.equal(await lerToken('s', t, 1000, 'outra-senha'), null);
});

// ---------- administrador ----------
test('admin: sem o token certo não entra', async () => {
  assert.equal((await chamar('GET', '/admin/parceiros')).status, 401);
  assert.equal((await chamar('GET', '/admin/parceiros', { token: 'errado' })).status, 401);
});

test('admin: valida o cadastro e nunca guarda a senha em texto', async () => {
  assert.equal((await chamar('POST', '/admin/parceiro', { token: ADMIN, corpo: { cupom: 'X Y', nome: 'a', comissao: 10, senha: '123456' } })).status, 400);
  assert.equal((await criarParceiro({ comissao: 150 })).status, 400);
  assert.equal((await criarParceiro({ senha: '' })).status, 400); // novo precisa de senha
  assert.equal((await criarParceiro()).status, 200);
  const linha = env.DB.raw.prepare('SELECT * FROM parceiros').get();
  assert.equal(linha.cupom, 'ARQUEIRO');
  assert.ok(!JSON.stringify(linha).includes('segredo1'));
  // editar sem mandar senha mantém a senha
  assert.equal((await criarParceiro({ senha: undefined, comissao: 25 })).status, 200);
  assert.ok(await entrar());
});

// ---------- login do divulgador ----------
test('login: senha errada recusa e bloqueia depois de 8 erros na hora', async () => {
  await criarParceiro();
  for (let i = 0; i < 8; i++) assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'errada' } })).status, 401);
  assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'segredo1' } })).status, 429);
});

test('login: quem erra de propósito em outra conexão não trava o divulgador', async () => {
  await criarParceiro();
  const tentar = (senha, ip) => chamar('POST', '/parceiro/entrar', { ip, corpo: { cupom: 'ARQUEIRO', senha } });
  for (let i = 0; i < 9; i++) await tentar('errada', '203.0.113.9');
  assert.equal((await tentar('segredo1', '203.0.113.9')).status, 429);
  assert.equal((await tentar('segredo1', '198.51.100.7')).status, 200);
  // ataque espalhado por muitas conexões: ainda há um teto por cupom
  for (let i = 0; i < 200; i++) await tentar('errada', `10.0.${i >> 8}.${i & 255}`);
  assert.equal((await tentar('errada', '192.0.2.1')).status, 429);
});

test('conexão IPv6 conta pela rede da casa (/64)', () => {
  assert.equal(redeDoIp('2804:14c:1:2:aaaa::1'), redeDoIp('2804:014c:1:2:bbbb:0:0:9'));
  assert.notEqual(redeDoIp('2804:14c:1:2::1'), redeDoIp('2804:14c:1:3::1'));
  assert.equal(redeDoIp('2804::1'), '2804:0:0:0');
  assert.equal(redeDoIp('203.0.113.9'), '203.0.113.9');
});

test('trocar a senha encerra os logins antigos (pelo dono ou pelo divulgador)', async () => {
  await criarParceiro();
  const situacao = async (token) => (await chamar('GET', '/parceiro/painel', { token })).status;
  const a = await entrar();
  await criarParceiro({ senha: undefined, comissao: 35 }); // editar sem trocar a senha não derruba
  assert.equal(await situacao(a), 200);
  await criarParceiro({ senha: 'segredo2' });
  assert.equal(await situacao(a), 401);

  const b = await entrar('segredo2');
  const c = await entrar('segredo2');
  const novo = (await chamar('POST', '/parceiro/senha', { token: b, corpo: { atual: 'segredo2', nova: 'segredo3' } })).dados.token;
  assert.deepEqual([await situacao(b), await situacao(c), await situacao(novo)], [401, 401, 200]);
});

test('login: divulgador desativado não entra e token antigo para de valer', async () => {
  await criarParceiro();
  const token = await entrar();
  assert.equal((await chamar('GET', '/parceiro/painel', { token })).status, 200);
  await criarParceiro({ senha: undefined, ativo: false });
  assert.equal((await chamar('GET', '/parceiro/painel', { token })).status, 401);
  assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'segredo1' } })).status, 401);
});

test('troca de senha pede a atual', async () => {
  await criarParceiro();
  const token = await entrar();
  assert.equal((await chamar('POST', '/parceiro/senha', { token, corpo: { atual: 'xx', nova: 'novasenha' } })).status, 400);
  assert.equal((await chamar('POST', '/parceiro/senha', { token, corpo: { atual: 'segredo1', nova: 'novasenha' } })).status, 200);
  assert.ok(await entrar('novasenha'));
});

test("senha do divulgador: dono vê a que definiu; some quando ele troca; nunca no painel dele nem no banco em texto", async () => {
  await criarParceiro();
  const lista = async () => (await chamar("GET", "/admin/parceiros", { token: ADMIN })).dados.parceiros[0];
  let p = await lista();
  assert.equal(p.senha, "segredo1");
  assert.equal(p.senhaTrocada, false);
  assert.equal(p.senha_hash, undefined);
  assert.equal(p.senha_cifrada, undefined);
  const linha = env.DB.raw.prepare("SELECT senha_cifrada FROM parceiros").get();
  assert.ok(linha.senha_cifrada && !linha.senha_cifrada.includes("segredo1"));
  const token = await entrar();
  assert.doesNotMatch(JSON.stringify((await chamar("GET", "/parceiro/painel", { token })).dados), /segredo1/);
  await criarParceiro({ senha: undefined });
  assert.equal((await lista()).senha, "segredo1", "editar sem senha mantém");
  await chamar("POST", "/parceiro/senha", { token, corpo: { atual: "segredo1", nova: "minhasenha" } });
  p = await lista();
  assert.equal(p.senha, null);
  assert.equal(p.senhaTrocada, true);
  await criarParceiro({ senha: "nova12345" });
  assert.equal((await lista()).senha, "nova12345");
  assert.equal((await chamar("GET", "/admin/parceiros", { token: "errado-errado-errado" })).status, 401);
});

// ---------- cliques ----------
test('clique: conta 1 por celular por dia, só para divulgador ativo', async () => {
  await criarParceiro();
  for (let i = 0; i < 3; i++) await chamar('POST', '/clique', { corpo: { cupom: 'arqueiro', aparelho: 'aparelho-aaaa-1' } });
  await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: 'aparelho-bbbb-2' } });
  assert.deepEqual((await chamar('POST', '/clique', { corpo: { cupom: 'NINGUEM', aparelho: 'aparelho-cccc-3' } })).dados, { ok: false });
  assert.equal((await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: 'x' } })).status, 400);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM cliques').get().n, 2);
  // o código do celular não fica guardado como veio
  assert.ok(!env.DB.raw.prepare('SELECT aparelho FROM cliques').all().some((r) => r.aparelho.includes('aparelho')));
});

test('clique de outro site é recusado', async () => {
  await criarParceiro();
  assert.equal((await chamar('POST', '/clique', { origem: 'https://malicioso.example', corpo: { cupom: 'ARQUEIRO', aparelho: 'aparelho-aaaa-1' } })).status, 403);
});

// ---------- vendas ----------
test('venda com cupom: desconto, comissão de 30% e registro uma vez só', async () => {
  await criarParceiro();
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'arqueiro' } })).dados;
  assert.equal(pix.valor, 14.9);
  const pg = pagamentos.get(pix.id);
  assert.equal(pg.metadata.parceiro, 'ARQUEIRO');
  assert.equal(pg.metadata.origem, 'cupom');
  assert.equal(pg.notification_url, 'https://pix.test/mp/aviso');
  // ainda não pago: nada registrado
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM vendas').get().n, 0);
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`)).dados;
  assert.equal(st.pago, true);
  assert.match(st.codigo, /^STRIKE-/);
  // o app consulta de novo e o Mercado Pago também avisa: continua 1 venda
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  await chamar('POST', '/mp/aviso', { origem: null, corpo: { type: 'payment', data: { id: pix.id } } });
  const v = env.DB.raw.prepare('SELECT * FROM vendas').all();
  assert.equal(v.length, 1);
  assert.equal(v[0].valor, 14.9);
  assert.equal(v[0].comissao_valor, 4.47);
  assert.equal(v[0].produto, 'pacote');
});

test('cupom digitado com acento: dá o desconto, conta a venda e serve no login', async () => {
  await criarParceiro();
  assert.equal((await chamar('GET', '/planos?cupom=' + encodeURIComponent('arqueíro'))).dados.cupom, 'ARQUEIRO');
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'Arqueíro' } })).dados;
  assert.equal(pix.valor, 14.9);
  assert.equal(pagamentos.get(pix.id).metadata.parceiro, 'ARQUEIRO');
  assert.equal((await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEÍRO', aparelho: 'aparelho-aaaa-1' } })).dados.ok, true);
  assert.equal((await chamar('POST', '/admin/parceiro', { token: ADMIN, corpo: { cupom: 'XARÁ', nome: 'Xará', comissao: 40, desconto: 20, ativo: true, senha: 'senha-boa-123' } })).status, 200);
  assert.ok(env.DB.raw.prepare("SELECT 1 FROM parceiros WHERE cupom = 'XARA'").get());
  assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'xará', senha: 'senha-boa-123' } })).status, 200);
});

test('cupom do próprio app (0%): dá o desconto e a venda continua de quem trouxe a pessoa', async () => {
  await criarParceiro();
  await criarParceiro({ cupom: 'OUTRO', nome: 'Outro', comissao: 40, desconto: 20, senha: 'segredo2' });
  await criarParceiro({ cupom: 'PASSARO', nome: 'cupom app', comissao: 0, desconto: 20, senha: 'segredo3' });
  const agora = Date.now(), dia = 86_400_000;
  const comprar = async (cupom, ref, produto = 'pacote') => {
    const pix = (await chamar('POST', '/pix', { corpo: { produto, cupom, ref } })).dados;
    aprovar(pix.id);
    await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
    const v = env.DB.raw.prepare('SELECT cupom, valor, comissao_valor AS c, origem FROM vendas WHERE pagamento = ?').get(pix.id);
    return [v.cupom, v.valor, v.c, v.origem];
  };
  const veio = { cupom: 'ARQUEIRO', em: agora - 5 * dia };
  const notif = { cupom: 'PASSARO', em: agora, antes: [veio] };
  assert.deepEqual(await comprar('PASSARO', notif), ['ARQUEIRO', 15.9, 4.77, 'link']);
  assert.deepEqual(await comprar('PASSARO', veio), ['ARQUEIRO', 15.9, 4.77, 'link']); // digitou o cupom
  assert.deepEqual(await comprar('', notif, 'video'), ['ARQUEIRO', 1, 0.3, 'link']);
  // cupom de outro divulgador continua vencendo o link
  assert.deepEqual(await comprar('OUTRO', notif), ['OUTRO', 15.9, 6.36, 'cupom']);
  // ninguém trouxe, ou faz mais de 30 dias: fica no cupom do app, sem comissão
  assert.deepEqual(await comprar('PASSARO', { cupom: 'PASSARO', em: agora }), ['PASSARO', 15.9, 0, 'cupom']);
  assert.deepEqual(await comprar('PASSARO', { cupom: 'PASSARO', em: agora, antes: [{ cupom: 'ARQUEIRO', em: agora - 31 * dia }] }), ['PASSARO', 15.9, 0, 'cupom']);
  assert.deepEqual(await comprar('PASSARO', { cupom: 'PASSARO', em: agora, antes: 'lixo' }), ['PASSARO', 15.9, 0, 'cupom']);
  // divulgador desativado não recebe
  await criarParceiro({ ativo: false });
  assert.deepEqual(await comprar('PASSARO', notif), ['PASSARO', 15.9, 0, 'cupom']);
});

test('venda pelo link (sem cupom): vídeo avulso conta para quem divulgou', async () => {
  await criarParceiro();
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'video', ref: { cupom: 'ARQUEIRO', em: Date.now() - 86_400_000 } } })).dados;
  assert.equal(pix.valor, 1);
  aprovar(pix.id);
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  const v = env.DB.raw.prepare('SELECT * FROM vendas').get();
  assert.equal(v.origem, 'link');
  assert.equal(v.comissao_valor, 0.3);
});

test('link vencido, cupom desconhecido ou sem divulgador: venda entra como direta, sem comissão', async () => {
  await criarParceiro();
  for (const corpo of [
    { produto: 'video', ref: { cupom: 'ARQUEIRO', em: Date.now() - 40 * 86_400_000 } },
    { produto: 'pacote', cupom: 'NINGUEM' },
    { produto: 'video' },
  ]) {
    const pix = (await chamar('POST', '/pix', { corpo })).dados;
    aprovar(pix.id);
    await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  }
  assert.equal(env.DB.raw.prepare("SELECT COUNT(*) AS n FROM vendas WHERE cupom <> ''").get().n, 0);
  const diretas = env.DB.raw.prepare("SELECT * FROM vendas WHERE cupom = ''").all();
  assert.deepEqual(diretas.map((v) => [v.origem, v.comissao_valor]), [['direta', 0], ['direta', 0], ['direta', 0]]);
});

test('aviso do Mercado Pago registra a venda mesmo se o app fechou', async () => {
  await criarParceiro();
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'ARQUEIRO' } })).dados;
  aprovar(pix.id);
  const r = await chamar('POST', `/mp/aviso?type=payment&data.id=${pix.id}`, { origem: null, corpo: {} });
  assert.equal(r.status, 200);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM vendas').get().n, 1);
});

test('aviso falso (pagamento que não é nosso ou não existe) não registra nada', async () => {
  await criarParceiro();
  pagamentos.set('77', { id: 77, status: 'approved', payment_method_id: 'pix', transaction_amount: 100, metadata: { app: 'outro', parceiro: 'ARQUEIRO' } });
  await chamar('POST', '/mp/aviso', { origem: null, corpo: { type: 'payment', data: { id: '77' } } });
  await chamar('POST', '/mp/aviso', { origem: null, corpo: { type: 'payment', data: { id: '999' } } });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM vendas').get().n, 0);
});

test('comissão fica a do dia da venda, mesmo se mudar depois', async () => {
  await criarParceiro();
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'ARQUEIRO' } })).dados;
  aprovar(pix.id);
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  await criarParceiro({ senha: undefined, comissao: 50 });
  assert.equal(env.DB.raw.prepare('SELECT comissao_valor FROM vendas').get().comissao_valor, 4.47);
});

// ---------- painel e repasses ----------
test('painel: cliques, vendas, ganho, repasse e a receber', async () => {
  await criarParceiro();
  await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: 'aparelho-aaaa-1' } });
  await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: 'aparelho-bbbb-2' } });
  for (const corpo of [{ produto: 'pacote', cupom: 'ARQUEIRO' }, { produto: 'pacote', cupom: 'ARQUEIRO' }, { produto: 'video', cupom: 'ARQUEIRO' }]) {
    const pix = (await chamar('POST', '/pix', { corpo })).dados;
    aprovar(pix.id);
    await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  }
  assert.equal((await chamar('POST', '/admin/repasse', { token: ADMIN, corpo: { cupom: 'ARQUEIRO', valor: 5, obs: 'Pix dia 04' } })).status, 200);
  const token = await entrar();
  const p = (await chamar('GET', '/parceiro/painel', { token })).dados;
  assert.equal(p.cliques, 2);
  assert.equal(p.vendas, 3);
  assert.equal(p.valor, 30.8);
  assert.equal(p.ganho, 9.24);
  assert.deepEqual(p.porProduto, { pacote: { n: 2, valor: 29.8 }, video: { n: 1, valor: 1 } });
  assert.deepEqual(p.saldo, { ganho: 9.24, repassado: 5, aReceber: 4.24, vendas: 3, valor: 30.8 });
  assert.equal(p.ultimas.length, 3);
  assert.equal(p.repasses[0].obs, 'Pix dia 04');
  const hoje = p.porDia.find((d) => d.dia === diaBR());
  assert.deepEqual([hoje.cliques, hoje.vendas], [2, 3]);
  // o painel nunca mostra quem comprou
  assert.ok(!JSON.stringify(p).includes('pagamento'));
});

test('painel: período sem movimento e outro divulgador não vê os números do primeiro', async () => {
  await criarParceiro();
  await chamar('POST', '/admin/parceiro', { token: ADMIN, corpo: { cupom: 'TROVAO', nome: 'Trovão', comissao: 20, senha: 'outra123' } });
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'ARQUEIRO' } })).dados;
  aprovar(pix.id);
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  const tokenT = (await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'TROVAO', senha: 'outra123' } })).dados.token;
  const t = (await chamar('GET', '/parceiro/painel', { token: tokenT })).dados;
  assert.equal(t.vendas, 0);
  const token = await entrar();
  const antigo = (await chamar('GET', '/parceiro/painel?de=2020-01-01&ate=2020-01-31', { token })).dados;
  assert.equal(antigo.vendas, 0);
  assert.equal(antigo.porDia.length, 31);
  assert.equal(antigo.saldo.ganho, 4.47); // saldo é de sempre, não do período
});

test('admin: lista com totais e vendas de um divulgador', async () => {
  await criarParceiro();
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'ARQUEIRO' } })).dados;
  aprovar(pix.id);
  await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  const l = (await chamar('GET', '/admin/parceiros', { token: ADMIN })).dados.parceiros;
  assert.equal(l[0].saldo.aReceber, 4.47);
  const v = (await chamar('GET', '/admin/vendas?cupom=ARQUEIRO', { token: ADMIN })).dados.vendas;
  assert.equal(v[0].pagamento, pix.id);
});

// ---------- planos (Strike Pro) ----------
const editarPlano = (corpo) => chamar('POST', '/admin/plano', { token: ADMIN, corpo });

test('planos: só o dono edita, e os valores são conferidos', async () => {
  assert.equal((await chamar('POST', '/admin/plano', { corpo: { id: 'pro365', nome: 'x', preco: 1 } })).status, 401);
  assert.equal((await editarPlano({ id: 'inventado', nome: 'x', preco: 10, dias: 30, aparelhos: 2 })).status, 404);
  assert.equal((await editarPlano({ id: 'pro365', nome: 'Anual', preco: 0, dias: 365, aparelhos: 2 })).status, 400);
  assert.equal((await editarPlano({ id: 'pro365', nome: 'Anual', preco: 149.9, dias: 0, aparelhos: 2 })).status, 400);
  assert.equal((await editarPlano({ id: 'pro365', nome: 'Anual', preco: 149.9, dias: 365, aparelhos: 0 })).status, 400);
  assert.equal((await editarPlano({ id: 'pro365', nome: 'Anual', preco: 139.9, dias: 365, aparelhos: 2, ativo: true })).status, 200);
  const l = (await chamar('GET', '/admin/planos', { token: ADMIN })).dados.planos;
  assert.deepEqual(l.find((p) => p.id === 'pro365'), { id: 'pro365', nome: 'Anual', preco: 139.9, dias: 365, aparelhos: 2, ativo: 1 });
});

test('planos: fora de venda não aparece no app e não pode ser comprado', async () => {
  const antes = (await chamar('GET', '/planos')).dados;
  assert.deepEqual(antes.planos.map((p) => p.id), ['video', 'pacote']);
  // recusa em vez de virar avulso: senão a tela mostraria um preço e o Pix sairia de outro
  const r = await chamar('POST', '/pix', { corpo: { produto: 'pro365' } });
  assert.equal(r.status, 409);
  assert.equal(r.dados.foraDeVenda, true);
  assert.equal(pagamentos.size, 0); // nenhum Pix criado no Mercado Pago
  // sem produto continua sendo o avulso (app antigo)
  const pix = (await chamar('POST', '/pix', { corpo: {} })).dados;
  assert.equal(pix.produto, 'video');
  assert.equal(pix.valor, 1);
});

test('Pix pago do pacote devolve quantos celulares o código aceita', async () => {
  await editarPlano({ id: 'criatorio', nome: 'Criatório', preco: 49.9, dias: 30, aparelhos: 5, ativo: true });
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'criatorio' } })).dados;
  aprovar(pix.id);
  assert.equal((await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados.aparelhos, 5);
  const pac = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  aprovar(pac.id);
  assert.equal((await chamar('GET', `/pix/${pac.id}?k=${pac.chave}`)).dados.aparelhos, 2);
});

test('planos: Criatório à venda com cupom gera código de 30 dias para 5 celulares', async () => {
  await criarParceiro();
  await editarPlano({ id: 'criatorio', nome: 'Criatório', preco: 49.9, dias: 30, aparelhos: 5, ativo: true });
  const pl = (await chamar('GET', '/planos?cupom=ARQUEIRO')).dados;
  assert.equal(pl.planos.find((p) => p.id === 'criatorio').preco, 37.4); // 49,90 - 25%
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'criatorio', cupom: 'ARQUEIRO' } })).dados;
  assert.equal(pix.valor, 37.4);
  assert.equal(pagamentos.get(pix.id).metadata.produto, 'plano-criatorio');
  // o dono muda o plano depois da compra: o código continua com o que foi pago
  await editarPlano({ id: 'criatorio', nome: 'Criatório', preco: 59.9, dias: 15, aparelhos: 3, ativo: true });
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  assert.match(st.codigo, /^STRIKE-/);
  assert.ok(Math.abs(Date.parse(st.expira) - Date.now() - 30 * 86_400_000) < 60_000);
  for (let i = 2; i <= 5; i++) assert.equal((await chamar('POST', '/passe', { corpo: { codigo: st.codigo, aparelho: `celular-000${i}` } })).status, 200);
  const sexto = await chamar('POST', '/passe', { corpo: { codigo: st.codigo, aparelho: 'celular-0006' } });
  assert.equal(sexto.status, 409);
  assert.match(sexto.dados.erro, /5 celulares/);
  // a venda entra com o plano certo e a comissão do divulgador
  const v = env.DB.raw.prepare('SELECT * FROM vendas').get();
  assert.deepEqual([v.produto, v.valor, v.comissao_valor], ['criatorio', 37.4, 11.22]);
});

test('planos: admin vê vendas de cada plano, com e sem divulgador', async () => {
  await criarParceiro();
  for (const corpo of [{ produto: 'pacote', cupom: 'ARQUEIRO' }, { produto: 'pacote' }, { produto: 'video' }]) {
    const pix = (await chamar('POST', '/pix', { corpo })).dados;
    aprovar(pix.id);
    await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`);
  }
  const d = (await chamar('GET', '/admin/planos', { token: ADMIN })).dados;
  assert.deepEqual(d.vendas30.pacote, { n: 2, valor: 34.8, comissao: 4.47 });
  assert.deepEqual(d.vendasTudo.video, { n: 1, valor: 1, comissao: 0 });
  // separado: diretas (sem cupom) × divulgador
  const tot = d.origens.direta.valor + d.origens.divulgador.valor;
  assert.equal(d.origens.direta.n, 2);
  assert.equal(d.origens.direta.n30, 2);
  assert.equal(d.origens.divulgador.n, 1);
  assert.equal(Math.round(tot * 100), Math.round((34.8 + 1) * 100));
  const diretas = (await chamar('GET', '/admin/vendas?cupom=', { token: ADMIN })).dados.vendas;
  assert.deepEqual(diretas.map((x) => x.origem).sort(), ['direta', 'direta']);
  // a venda direta não aparece para o divulgador
  const p = (await chamar('GET', '/parceiro/painel', { token: await entrar() })).dados;
  assert.equal(p.vendas, 1);
  assert.deepEqual(p.planos.map((x) => [x.id, x.preco]), [['video', 1], ['pacote', 14.9]]);
});

test('pacote antigo (Pix criado antes dos planos) continua valendo 30 dias e 2 celulares', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  const pg = pagamentos.get(pix.id);
  delete pg.metadata.dias; delete pg.metadata.aparelhos; // Pix de antes dos planos
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  assert.ok(Math.abs(Date.parse(st.expira) - Date.now() - 30 * 86_400_000) < 60_000);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: st.codigo, aparelho: 'celular-0002' } })).status, 200);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: st.codigo, aparelho: 'celular-0003' } })).status, 409);
});

// ---------- códigos cortesia ----------
const cortesia = (corpo) => chamar('POST', '/admin/cortesia', { corpo, token: ADMIN });
const usar = (codigo, video, aparelho = 'celular-0001') => chamar('POST', '/passe/usar', { corpo: { codigo, aparelho, video } });

test('cortesia: só o dono gera, e precisa dizer para quem é', async () => {
  assert.equal((await chamar('POST', '/admin/cortesia', { corpo: { obs: 'eu' } })).status, 401);
  assert.equal((await cortesia({ obs: '' })).status, 400);
  assert.equal((await cortesia({ obs: 'João', videos: 0 })).status, 400);
  assert.equal((await cortesia({ obs: 'João', dias: 5000 })).status, 400);
  assert.equal((await cortesia({ obs: 'João', aparelhos: 0 })).status, 400);
});

test('cortesia sem limite (meu celular): nunca vence, quantos celulares e vídeos quiser', async () => {
  const c = (await cortesia({ obs: 'meu celular', dias: null, aparelhos: null, videos: null })).dados;
  assert.match(c.codigo, /^STRIKE-[A-Z0-9]{10}$/);
  assert.equal(c.nuncaVence, true);
  for (let i = 1; i <= 6; i++) {
    const r = await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: `celular-000${i}` } });
    assert.equal(r.status, 200);
    assert.deepEqual([r.dados.usos, r.dados.restam], [null, null]);
  }
  for (let i = 0; i < 30; i++) assert.equal((await usar(c.codigo, `video-${String(i).padStart(4, '0')}`)).status, 200);
  // não entra em vendas nem comissão
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM vendas').get().n, 0);
});

test('cortesia com limite de vídeos: conta no servidor, liberar o mesmo vídeo de novo não gasta', async () => {
  const c = (await cortesia({ obs: 'Amigo Zé', dias: 30, aparelhos: 1, videos: 2 })).dados;
  assert.equal(c.nuncaVence, false);
  const ativ = (await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).dados;
  assert.deepEqual([ativ.usos, ativ.restam], [2, 2]);
  assert.equal((await usar(c.codigo, 'video-aaaa')).dados.restam, 1);
  assert.equal((await usar(c.codigo, 'video-aaaa')).dados.restam, 1); // outro trecho / baixar de novo
  assert.equal((await usar(c.codigo, 'video-bbbb')).dados.restam, 0);
  const fim = await usar(c.codigo, 'video-cccc');
  assert.equal(fim.status, 403);
  assert.equal(fim.dados.esgotado, true);
  assert.match(fim.dados.erro, /2 vídeos/);
  // o celular ainda consegue baixar de novo os que já liberou
  assert.equal((await usar(c.codigo, 'video-bbbb')).status, 200);
  // só 1 celular
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0002' } })).status, 409);
  assert.equal((await usar(c.codigo, 'video-dddd', 'celular-0002')).status, 409);
  // o painel mostra o uso
  const l = (await chamar('GET', '/admin/cortesias', { token: ADMIN })).dados.cortesias;
  assert.deepEqual(l.map((x) => [x.codigo, x.obs, x.celulares, x.maxCelulares, x.videos, x.usados]), [[c.codigo, 'Amigo Zé', 1, 1, 2, 2]]);
});

test('cortesia cancelada para de valer (o app apaga o código guardado no próximo acesso)', async () => {
  const c = (await cortesia({ obs: 'Amigo Tião', videos: 5 })).dados;
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).status, 200);
  assert.equal((await chamar('POST', '/admin/cortesia/cancelar', { corpo: { codigo: c.codigo }, token: ADMIN })).status, 200);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).status, 404);
  assert.equal((await usar(c.codigo, 'video-aaaa')).status, 404);
  const l = (await chamar('GET', '/admin/cortesias', { token: ADMIN })).dados.cortesias;
  assert.ok(l[0].cancelado);
  // código pago não é cancelado por aqui
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  aprovar(pix.id);
  const pago = (await chamar('GET', `/pix/${pix.id}?k=${pix.chave}`)).dados.codigo;
  assert.equal((await chamar('POST', '/admin/cortesia/cancelar', { corpo: { codigo: pago }, token: ADMIN })).status, 404);
});

test('código pago (pacote) libera vídeos à vontade pelo /passe/usar', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  const r = await usar(st.codigo, 'video-aaaa');
  assert.equal(r.status, 200);
  assert.equal(r.dados.restam, null);
});

test('segurança: sem a chave de quem gerou o Pix, ninguém consulta nem pega o código', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  assert.match(pix.chave, /^[\w-]{20,}$/);
  aprovar(pix.id);
  // quem só sabe o número do pagamento (ex.: chutando números vizinhos ao seu)
  for (const q of ['', '?k=', '?k=chave-errada', '?ap=celular-9999']) {
    const r = await chamar('GET', `/pix/${pix.id}${q}`);
    assert.equal(r.status, 404, q);
    assert.equal(r.dados.codigo, undefined);
  }
  // o Mercado Pago guarda só o hash da chave
  assert.notEqual(pagamentos.get(pix.id).metadata.chave, pix.chave);
  // com a chave, o celular de quem pagou recebe o código
  const ok = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  assert.match(ok.codigo, /^STRIKE-/);
});

test('segurança: limite de pedidos por IP (ações e consultas separadas)', async () => {
  const cheio = { limit: async () => ({ success: false }) };
  const livre = { limit: async () => ({ success: true }) };
  env.LIMITE = cheio; env.LIMITE_LEVE = livre;
  // ações bloqueadas: gerar Pix, ativar código, login do divulgador, painel do dono
  assert.equal((await chamar('POST', '/pix', { corpo: { produto: 'video' } })).status, 429);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: 'STRIKE-AAAAAA', aparelho: 'celular-0001' } })).status, 429);
  assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'x' } })).status, 429);
  assert.equal((await chamar('GET', '/admin/cortesias', { token: ADMIN })).status, 429);
  // consultas seguem (o app confere o Pix a cada 3 s)
  assert.equal((await chamar('GET', '/planos')).status, 200);
  env.LIMITE = livre; env.LIMITE_LEVE = cheio;
  assert.equal((await chamar('GET', '/planos')).status, 429);
  assert.equal((await chamar('POST', '/pix', { corpo: { produto: 'video' } })).status, 200);
  // a chave do limite é por IP e por grupo
  const chaves = [];
  env.LIMITE = { limit: async ({ key }) => { chaves.push(key); return { success: true }; } };
  await chamar('POST', '/pix', { corpo: { produto: 'video' } });
  assert.match(chaves[0], /^acao:/);
});

// ---------- estorno e cancelamento de códigos pagos ----------
const estornar = (id, status = 'refunded') => Object.assign(pagamentos.get(String(id)), { status });
const aviso = (id) => chamar('POST', '/mp/aviso', { origem: null, corpo: { type: 'payment', data: { id: String(id) } } });
async function comprarPacote(corpo = { produto: 'pacote', cupom: 'ARQUEIRO' }) {
  const pix = (await chamar('POST', '/pix', { corpo })).dados;
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  await aviso(pix.id);
  return { pix, codigo: st.codigo };
}
const ativar = (codigo, aparelho = 'celular-0001') => chamar('POST', '/passe', { corpo: { codigo, aparelho } });

test('estorno no Mercado Pago: cancela o código, tira a venda das contas e a comissão do divulgador', async () => {
  await criarParceiro();
  const { pix, codigo } = await comprarPacote();
  assert.equal((await ativar(codigo)).status, 200);
  let l = (await chamar('GET', '/admin/parceiros', { token: ADMIN })).dados.parceiros;
  assert.equal(l[0].saldo.vendas, 1);
  assert.ok(l[0].saldo.ganho > 0);

  estornar(pix.id);
  assert.equal((await aviso(pix.id)).status, 200);
  const r = await ativar(codigo);
  assert.equal(r.status, 404);
  assert.equal(r.dados.cancelado, true);
  assert.match(r.dados.erro, /cancelado/);
  // gastar vídeo também recusa (o app apaga o código do celular)
  assert.equal((await usar(codigo, 'video-0001')).status, 404);

  l = (await chamar('GET', '/admin/parceiros', { token: ADMIN })).dados.parceiros;
  assert.deepEqual([l[0].saldo.vendas, l[0].saldo.ganho, l[0].saldo.aReceber], [0, 0, 0]);
  const v = (await chamar('GET', '/admin/vendas?cupom=ARQUEIRO', { token: ADMIN })).dados.vendas;
  assert.equal(v.length, 1);
  assert.ok(v[0].estornado);
  const pl = (await chamar('GET', '/admin/planos', { token: ADMIN })).dados;
  assert.equal(pl.vendasTudo.pacote, undefined);
  assert.deepEqual(pl.estornos, { n: 1, valor: v[0].valor });
  const painelP = (await chamar('GET', '/parceiro/painel', { token: await entrar() })).dados;
  assert.equal(painelP.vendas, 0);
  assert.equal(painelP.ultimas.length, 0);

  // aviso repetido não muda nada; consulta do Pix estornado não devolve código
  await aviso(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0001&k=${pix.chave}`)).dados;
  assert.equal(st.pago, false);
  assert.equal(st.codigo, undefined);
  const busca = (await chamar('GET', `/admin/codigo?busca=${pix.id}`, { token: ADMIN })).dados;
  assert.equal(busca.codigo.motivo, 'estorno');
  assert.equal(busca.pagamento.situacao, 'estornado');
});

test('contestação no banco (chargeback) também cancela, com o motivo certo', async () => {
  const { pix, codigo } = await comprarPacote({ produto: 'pacote' });
  estornar(pix.id, 'charged_back');
  await aviso(pix.id);
  assert.equal((await ativar(codigo)).status, 404);
  const b = (await chamar('GET', `/admin/codigo?busca=${codigo}`, { token: ADMIN })).dados;
  assert.equal(b.codigo.motivo, 'contestação no banco');
  assert.ok(b.venda.estornado);
});

test('estorno que o aviso não trouxe: a busca no painel confere no Mercado Pago e cancela', async () => {
  const { pix, codigo } = await comprarPacote({ produto: 'pacote' });
  estornar(pix.id); // sem aviso
  assert.equal((await ativar(codigo)).status, 200);
  const b = (await chamar('GET', `/admin/codigo?busca=${pix.id}`, { token: ADMIN })).dados;
  assert.ok(b.codigo.cancelado);
  assert.equal((await ativar(codigo)).status, 404);
});

test('painel: acha código pago pelo número do Pix ou pelo código, cancela e reativa', async () => {
  const { pix, codigo } = await comprarPacote({ produto: 'pacote' });
  // só o dono
  assert.equal((await chamar('GET', `/admin/codigo?busca=${pix.id}`)).status, 401);
  assert.equal((await chamar('POST', '/admin/codigo/cancelar', { corpo: { codigo } })).status, 401);

  const porPix = (await chamar('GET', `/admin/codigo?busca=${pix.id}`, { token: ADMIN })).dados;
  assert.equal(porPix.codigo.codigo, codigo);
  assert.equal(porPix.codigo.plano, 'pacote');
  assert.equal(porPix.codigo.cancelado, null);
  assert.equal(porPix.pagamento.situacao, 'pago');
  const porCodigo = (await chamar('GET', `/admin/codigo?busca=${codigo.toLowerCase().replace('-', ' ')}`, { token: ADMIN })).dados;
  assert.equal(porCodigo.codigo.pagamento, String(pix.id));

  const c = await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo } });
  assert.equal(c.status, 200);
  assert.ok(c.dados.cancelado);
  assert.equal(c.dados.motivo, 'cancelado pelo dono');
  assert.equal((await ativar(codigo)).status, 404);
  // cancelar à mão não mexe na venda (dinheiro só volta pelo estorno no Mercado Pago)
  const b = (await chamar('GET', `/admin/codigo?busca=${codigo}`, { token: ADMIN })).dados;
  assert.equal(b.venda.estornado, null);

  const re = await chamar('POST', '/admin/codigo/reativar', { token: ADMIN, corpo: { codigo } });
  assert.equal(re.dados.cancelado, null);
  assert.equal((await ativar(codigo)).status, 200);
});

// ---------- trocar o nome e apagar cupom ----------
const AP = 'aparelho-de-teste-01';
const parceiros = async () => (await chamar('GET', '/admin/parceiros', { token: ADMIN })).dados.parceiros;
const renomear = (cupomAtual, cupom, extra = {}) => chamar('POST', '/admin/parceiro', { token: ADMIN, corpo: { cupomAtual, cupom, nome: 'Arqueiro', comissao: 30, desconto: 25, ...extra } });
const apagarCupom = (cupom, token = ADMIN) => chamar('POST', '/admin/parceiro/apagar', { token, corpo: { cupom } });
const vender = async (corpo) => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', ...corpo } })).dados;
  aprovar(pix.id);
  await chamar('GET', `/pix/${pix.id}?ap=${AP}&k=${pix.chave}`);
  return pix;
};

test('renomear cupom: histórico, login, link antigo e Pix em andamento seguem com a mesma pessoa', async () => {
  await criarParceiro();
  await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: AP } });
  await vender({ cupom: 'ARQUEIRO' });
  await chamar('POST', '/admin/repasse', { token: ADMIN, corpo: { cupom: 'ARQUEIRO', valor: 1 } });
  const sessao = await entrar();
  const andamento = (await chamar('POST', '/pix', { corpo: { produto: 'pacote', cupom: 'ARQUEIRO' } })).dados;

  assert.equal((await renomear('ARQUEIRO', 'flecha')).status, 200);
  let [p, ...resto] = await parceiros();
  assert.equal(resto.length, 0);
  assert.deepEqual([p.cupom, p.cliques30, p.saldo.vendas, p.saldo.repassado, p.senha], ['FLECHA', 1, 1, 1, 'segredo1']);

  // Pix gerado antes da troca e pago depois
  aprovar(andamento.id);
  await chamar('GET', `/pix/${andamento.id}?ap=${AP}&k=${andamento.chave}`);
  // nome antigo: preço, cupom, link e visita
  const pl = (await chamar('GET', '/planos?cupom=ARQUEIRO')).dados;
  assert.deepEqual([pl.cupom, pl.pacote], ['FLECHA', 14.9]);
  await vender({ cupom: 'ARQUEIRO' });
  await vender({ ref: { cupom: 'ARQUEIRO', em: Date.now() } });
  assert.equal((await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: 'aparelho-de-teste-02' } })).dados.ok, true);
  [p] = await parceiros();
  assert.deepEqual([p.saldo.vendas, p.cliques30], [4, 2]);

  // quem já estava logado continua, e dá para entrar pelos dois nomes
  assert.equal((await chamar('GET', '/parceiro/painel', { token: sessao })).dados.cupom, 'FLECHA');
  for (const cupom of ['ARQUEIRO', 'FLECHA']) assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom, senha: 'segredo1' } })).dados.cupom, 'FLECHA');
});

test('renomear cupom: de novo, de volta e nomes ocupados', async () => {
  await criarParceiro();
  await criarParceiro({ cupom: 'OUTRO', nome: 'Outro' });
  assert.equal((await renomear('ARQUEIRO', 'OUTRO')).status, 409);
  assert.equal((await renomear('NAOTEM', 'NOVO')).status, 404);
  assert.equal((await renomear('ARQUEIRO', 'FLECHA', { senha: '123' })).status, 400); // erro não troca nada
  assert.deepEqual((await parceiros()).map((p) => p.cupom).sort(), ['ARQUEIRO', 'OUTRO']);

  await renomear('ARQUEIRO', 'FLECHA');
  await renomear('FLECHA', 'ALVO');
  for (const c of ['ARQUEIRO', 'FLECHA', 'ALVO']) assert.equal((await chamar('GET', `/planos?cupom=${c}`)).dados.cupom, 'ALVO');
  // nome antigo não pode ir para outra pessoa
  assert.equal((await criarParceiro({ nome: 'Intruso' })).status, 409);
  assert.equal((await renomear('OUTRO', 'ARQUEIRO')).status, 409);
  // mas a própria pessoa pode voltar
  assert.equal((await renomear('ALVO', 'ARQUEIRO')).status, 200);
  for (const c of ['ARQUEIRO', 'FLECHA', 'ALVO']) assert.equal((await chamar('GET', `/planos?cupom=${c}`)).dados.cupom, 'ARQUEIRO');
  // desativado: o nome antigo também para
  await renomear('ARQUEIRO', 'ARQUEIRO', { ativo: false });
  assert.equal((await chamar('GET', '/planos?cupom=FLECHA')).dados.cupom, null);
});

test('apagar cupom: só o dono, sem vendas nem repasses', async () => {
  await criarParceiro();
  await chamar('POST', '/clique', { corpo: { cupom: 'ARQUEIRO', aparelho: AP } });
  assert.equal((await apagarCupom('ARQUEIRO', 'errado')).status, 401);
  assert.equal((await apagarCupom('NAOTEM')).status, 404);
  const pix = await vender({ cupom: 'ARQUEIRO' });
  assert.equal((await apagarCupom('ARQUEIRO')).status, 409);
  assert.equal((await parceiros()).length, 1);

  // venda estornada não segura o cupom, mas fica no registro
  estornar(pix.id);
  await chamar('GET', `/admin/codigo?busca=${pix.id}`, { token: ADMIN });
  await chamar('POST', '/admin/repasse', { token: ADMIN, corpo: { cupom: 'ARQUEIRO', valor: 1 } });
  assert.equal((await apagarCupom('ARQUEIRO')).status, 409);
  env.DB.raw.exec('DELETE FROM repasses');
  assert.equal((await apagarCupom('ARQUEIRO')).status, 200);
  assert.equal((await parceiros()).length, 0);
  assert.equal((await chamar('GET', '/admin/vendas?cupom=', { token: ADMIN })).dados.vendas.length, 1);
  assert.equal((await chamar('GET', '/planos?cupom=ARQUEIRO')).dados.cupom, null);
});

test('venda no instante em que o dono troca o nome ou apaga o cupom não se perde', async () => {
  // roda `acao` no último momento antes de a venda ser gravada
  const noInstante = (acao) => {
    const original = env.DB.prepare;
    env.DB.prepare = (sql) => {
      if (!/INTO vendas/.test(sql)) return original(sql);
      env.DB.prepare = original;
      return { bind: (...a) => ({ run: async () => { await acao(); return original(sql).bind(...a).run(); } }) };
    };
  };
  const vendas = () => env.DB.raw.prepare('SELECT cupom, origem, comissao_valor AS c FROM vendas ORDER BY pagamento').all().map((v) => ({ ...v }));
  await criarParceiro();
  noInstante(() => renomear('ARQUEIRO', 'FLECHA'));
  await vender({ cupom: 'ARQUEIRO' });
  assert.deepEqual(vendas(), [{ cupom: 'FLECHA', origem: 'cupom', c: 4.47 }]);

  await criarParceiro({ cupom: 'OUTRO', nome: 'Outro' });
  noInstante(() => apagarCupom('OUTRO'));
  await vender({ cupom: 'OUTRO' });
  assert.deepEqual(vendas()[1], { cupom: '', origem: 'direta', c: 0 });
});

test('apagar e criar de novo o mesmo cupom: o login antigo não abre o painel da pessoa nova', async () => {
  await criarParceiro();
  const antiga = await entrar();
  await renomear('ARQUEIRO', 'FLECHA');
  await apagarCupom('FLECHA');
  assert.equal((await criarParceiro({ nome: 'Outra pessoa', senha: 'segredo2' })).status, 200);
  assert.equal((await chamar('GET', '/parceiro/painel', { token: antiga })).status, 401);
  assert.equal((await chamar('GET', '/parceiro/painel', { token: await entrar('segredo2') })).status, 200);
});

test('painel: liberar celulares abre as vagas do código sem mexer no resto', async () => {
  const { codigo } = await comprarPacote({ produto: 'pacote' });
  const usar = (aparelho) => chamar('POST', '/passe', { corpo: { codigo, aparelho } });
  const buscar = async () => (await chamar('GET', `/admin/codigo?busca=${codigo}`, { token: ADMIN })).dados.codigo;
  const liberar = (token) => chamar('POST', '/admin/codigo/liberar', { token, corpo: { codigo } });
  for (const a of ['celular-perdido-01', 'celular-perdido-02', 'celular-perdido-03']) await usar(a);
  assert.equal((await usar('celular-novo-0001')).status, 409); // lotado
  const antes = await buscar();
  assert.equal(antes.celulares, 2);

  assert.equal((await liberar()).status, 401); // só o dono
  const r = await liberar(ADMIN);
  assert.equal(r.status, 200);
  assert.equal(r.dados.celulares, 0);
  assert.equal(r.dados.liberacoes, 1);
  assert.equal(r.dados.expira, antes.expira);
  assert.equal((await liberar(ADMIN)).dados.liberacoes, 1); // já vazio: não conta de novo

  assert.equal((await usar('celular-novo-0001')).status, 200);
  assert.equal((await usar('celular-novo-0002')).status, 200);
  assert.equal((await usar('celular-novo-0003')).status, 409); // o limite continua valendo

  await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo } });
  assert.equal((await liberar(ADMIN)).status, 409);
  assert.equal((await chamar('POST', '/admin/codigo/liberar', { token: ADMIN, corpo: { codigo: 'STRIKE-ZZZZZZ' } })).status, 404);
});

test('painel: busca de vídeo avulso, código cortesia e buscas inválidas', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'video' } })).dados;
  aprovar(pix.id);
  const v = (await chamar('GET', `/admin/codigo?busca=${pix.id}`, { token: ADMIN })).dados;
  assert.equal(v.codigo, null);
  assert.equal(v.pagamento.produto, 'video');

  const cort = (await cortesia({ obs: 'João', dias: 30, aparelhos: 1, videos: 3 })).dados;
  const bc = (await chamar('GET', `/admin/codigo?busca=${cort.codigo}`, { token: ADMIN })).dados;
  assert.equal(bc.codigo.cortesia, true);
  assert.equal(bc.pagamento, null);
  await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: cort.codigo } });
  assert.equal((await ativar(cort.codigo)).status, 404);

  assert.equal((await chamar('GET', '/admin/codigo?busca=xyz', { token: ADMIN })).status, 400);
  assert.equal((await chamar('GET', '/admin/codigo?busca=STRIKE-ZZZZZZ', { token: ADMIN })).status, 404);
  assert.equal((await chamar('GET', '/admin/codigo?busca=999999', { token: ADMIN })).status, 404);
  assert.equal((await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: 'STRIKE-ZZZZZZ' } })).status, 404);
});

// ---------- celulares únicos ----------
test('uso: conta cada celular uma vez por dia, com novos, sistemas e períodos', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T15:00:00Z') });
  const usar = (aparelho, sistema = 'android', instalado = false) => chamar('POST', '/uso', { corpo: { aparelho, sistema, instalado } });
  const uso = async () => (await chamar('GET', '/admin/uso', { token: ADMIN })).dados;
  assert.equal((await uso()).total.celulares, 0);
  for (let i = 0; i < 3; i++) assert.equal((await usar('celular-aaaa-1')).dados.ok, true);
  await usar('celular-bbbb-2', 'iphone'); await usar('celular-bbbb-2', 'iphone');
  let u = await uso();
  assert.deepEqual([u.hoje.celulares, u.hoje.novos, u.hoje.android, u.hoje.iphone, u.hoje.instalado], [2, 2, 1, 1, 0]);
  // instalou no mesmo dia: não conta de novo, só marca
  await usar('celular-aaaa-1', 'android', true);
  // 22h em Brasília do mesmo dia já é dia 2 em UTC: ainda é o mesmo dia
  t.mock.timers.setTime(Date.parse('2026-12-02T01:00:00Z'));
  await usar('celular-aaaa-1');
  u = await uso();
  assert.deepEqual([u.dia, u.hoje.celulares, u.hoje.instalado, u.total.voltaram], ['2026-12-01', 2, 1, 0]);
  // 10 dias depois
  t.mock.timers.setTime(Date.parse('2026-12-11T15:00:00Z'));
  await usar('celular-aaaa-1'); await usar('celular-cccc-3', 'windows');
  u = await uso();
  assert.deepEqual([u.hoje.celulares, u.hoje.novos, u.hoje.outro], [2, 1, 1]);
  assert.deepEqual([u.d7.celulares, u.d30.celulares, u.total.celulares, u.total.voltaram, u.desde], [2, 3, 3, 1, '2026-12-01']);
  assert.deepEqual(u.porDia.map((x) => ({ ...x })), [{ dia: '2026-12-01', unicos: 2, novos: 2 }, { dia: '2026-12-11', unicos: 2, novos: 1 }]);
  // o código do celular não fica guardado como veio
  assert.ok(!env.DB.raw.prepare('SELECT aparelho FROM aparelhos').all().some((r) => r.aparelho.includes('celular')));
});

test('uso: recusa dado inválido, outro site e quem não é o dono; cota separada das compras', async () => {
  assert.equal((await chamar('POST', '/uso', { corpo: { aparelho: 'x' } })).status, 400);
  assert.equal((await chamar('POST', '/uso')).status, 400);
  assert.equal((await chamar('POST', '/uso', { origem: 'https://malicioso.example', corpo: { aparelho: 'celular-aaaa-1' } })).status, 403);
  assert.equal((await chamar('GET', '/admin/uso', { token: 'errado' })).status, 401);
  const chaves = [];
  const lim = (nome) => ({ limit: async ({ key }) => { chaves.push(`${nome}:${key}`); return { success: true }; } });
  env.LIMITE = lim('justo'); env.LIMITE_LEVE = lim('leve');
  await chamar('POST', '/uso', { ip: '1.2.3.4', corpo: { aparelho: 'celular-aaaa-1' } });
  assert.deepEqual(chaves, ['leve:uso:1.2.3.4']);
});

test('segurança: códigos novos têm 10 letras e os antigos de 6 seguem aceitos', async () => {
  const c = (await cortesia({ obs: 'João' })).dados;
  assert.match(c.codigo, /^STRIKE-[A-Z0-9]{10}$/);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).status, 200);
  // um código antigo de 6 letras ainda é procurado (404 = formato aceito, só não existe)
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: 'STRIKE-AAAAAA', aparelho: 'celular-0001' } })).status, 404);
});

test('segurança: o limite por IP conta o /64 inteiro no IPv6', async () => {
  const chaves = [];
  env.LIMITE = { limit: async ({ key }) => { chaves.push(key); return { success: true }; } };
  await chamar('POST', '/pix', { corpo: { produto: 'video' }, ip: '2001:db8:1:2:aaaa::1' });
  await chamar('POST', '/pix', { corpo: { produto: 'video' }, ip: '2001:db8:1:2:bbbb::9' });
  assert.equal(chaves[0], chaves[1]);
});

test('segurança: quem chuta códigos para depois de 20 erros por hora, sem travar outra conexão', async () => {
  const chutar = (ip, i) => chamar('POST', '/passe', { corpo: { codigo: `STRIKE-AAAA${String.fromCharCode(65 + (i % 26))}${String.fromCharCode(65 + Math.floor(i / 26))}`, aparelho: 'celular-0001' }, ip });
  for (let i = 0; i < 20; i++) assert.equal((await chutar('2001:db8:9:9::1', i)).status, 404);
  assert.equal((await chutar('2001:db8:9:9::2', 21)).status, 429); // mesmo /64, outro endereço
  const c = (await cortesia({ obs: 'Maria' })).dados;
  // outra conexão continua ativando normalmente
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0002' }, ip: '203.0.113.7' })).status, 200);
});

test('segurança: Pix antigo, sem chave, mostra que está pago mas não entrega o código', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  delete pagamentos.get(pix.id).metadata.chave;
  aprovar(pix.id);
  const st = (await chamar('GET', `/pix/${pix.id}?ap=celular-0009`)).dados;
  assert.equal(st.pago, true);
  assert.equal(st.codigo, undefined);
});

test('segurança: troca de senha do divulgador trava depois de 8 senhas atuais erradas', async () => {
  await criarParceiro();
  const token = await entrar();
  for (let i = 0; i < 8; i++) {
    assert.equal((await chamar('POST', '/parceiro/senha', { token, corpo: { atual: `errada${i}`, nova: 'outra-senha' } })).status, 400);
  }
  assert.equal((await chamar('POST', '/parceiro/senha', { token, corpo: { atual: 'segredo1', nova: 'outra-senha' } })).status, 429);
});

test('segurança: aviso do Mercado Pago exige assinatura válida quando o segredo está configurado', async () => {
  const { createHmac } = await import('node:crypto');
  env.MP_WEBHOOK_SECRET = 'segredo-mp';
  const enviar = (headers) => worker.fetch(new Request('https://pix.test/mp/aviso?data.id=123&type=payment', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ type: 'payment', data: { id: '123' } }),
  }), env);
  assert.equal((await enviar({})).status, 401);
  assert.equal((await enviar({ 'x-signature': 'ts=1,v1=00', 'x-request-id': 'r1' })).status, 401);
  const v1 = createHmac('sha256', 'segredo-mp').update('id:123;request-id:r1;ts:1;').digest('hex');
  assert.notEqual((await enviar({ 'x-signature': `ts=1,v1=${v1}`, 'x-request-id': 'r1' })).status, 401);
});

// KV como o de verdade: a gravação demora a aparecer para quem lê (aqui, 20 ms)
const dormir = (ms) => new Promise((r) => setTimeout(r, ms));
const kvLento = (kv) => ({ get: kv.get, put: (k, v, o) => { setTimeout(() => kv.put(k, v, o), 20); return Promise.resolve(); } });

test('segurança: várias consultas ao mesmo tempo do mesmo Pix pago dão um código só, e o estorno cancela esse código', async () => {
  const pix = (await chamar('POST', '/pix', { corpo: { produto: 'pacote' } })).dados;
  aprovar(pix.id);
  env.PASSES = kvLento(env.PASSES);
  const consultas = await Promise.all([1, 2, 3, 4].map((i) => chamar('GET', `/pix/${pix.id}?ap=celular-000${i}&k=${pix.chave}`)));
  const codigos = new Set(consultas.map((r) => r.dados.codigo));
  assert.equal(codigos.size, 1);
  await dormir(50);
  estornar(pix.id);
  await aviso(pix.id);
  await dormir(50);
  const [codigo] = codigos;
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo, aparelho: 'celular-0001' } })).status, 404);
});

test('segurança: celulares entrando ao mesmo tempo não passam do limite do código', async () => {
  const c = (await cortesia({ obs: 'João', aparelhos: 2 })).dados;
  env.PASSES = kvLento(env.PASSES);
  const r = await Promise.all([1, 2, 3, 4, 5].map((i) => chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: `celular-100${i}` } })));
  assert.equal(r.filter((x) => x.status === 200).length, 2);
  assert.equal(r.filter((x) => x.status === 409).length, 3);
  await dormir(50);
  // o dono libera o código: os celulares saem também do D1 e outro celular consegue entrar
  assert.equal((await chamar('POST', '/admin/codigo/liberar', { token: ADMIN, corpo: { codigo: c.codigo } })).status, 200);
  await dormir(50);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-2001' } })).status, 200);
});

test('segurança: vídeos liberados ao mesmo tempo não passam do limite da cortesia', async () => {
  const c = (await cortesia({ obs: 'João', videos: 2 })).dados;
  env.PASSES = kvLento(env.PASSES);
  const r = await Promise.all([1, 2, 3, 4, 5].map((i) => usar(c.codigo, `video-00000${i}`)));
  assert.equal(r.filter((x) => x.status === 200).length, 2);
  assert.equal(r.filter((x) => x.status === 403).length, 3);
  await dormir(50);
  // liberar de novo um vídeo que já entrou não gasta e continua funcionando
  const ok = r.findIndex((x) => x.status === 200);
  assert.equal((await usar(c.codigo, `video-00000${ok + 1}`)).status, 200);
});

test('segurança: estorno não é desfeito quando o app regrava uma cópia antiga do passe', async () => {
  const { pix, codigo } = await comprarPacote({ produto: 'pacote' });
  const copiaAntiga = await env.PASSES.get(`passe:${codigo}`); // o que /passe/usar tinha lido antes do estorno
  estornar(pix.id);
  await aviso(pix.id);
  await env.PASSES.put(`passe:${codigo}`, copiaAntiga); // a regravação que chegou depois e apagou o "cancelado"
  const r = await chamar('POST', '/passe', { corpo: { codigo, aparelho: 'celular-0001' } });
  assert.equal(r.status, 404);
  assert.equal(r.dados.cancelado, true);
  // e o KV volta a mostrar o cancelamento (o painel do dono lê de lá)
  assert.ok((await env.PASSES.get(`passe:${codigo}`, 'json')).cancelado);
});

test('segurança: cancelamento do dono vale mesmo com o KV regravado; reativar libera de novo', async () => {
  const c = (await cortesia({ obs: 'João' })).dados;
  const copiaAntiga = await env.PASSES.get(`passe:${c.codigo}`);
  assert.equal((await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: c.codigo } })).status, 200);
  await env.PASSES.put(`passe:${c.codigo}`, copiaAntiga);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).status, 404);
  assert.equal((await chamar('POST', '/admin/codigo/reativar', { token: ADMIN, corpo: { codigo: c.codigo } })).status, 200);
  assert.equal((await chamar('POST', '/passe', { corpo: { codigo: c.codigo, aparelho: 'celular-0001' } })).status, 200);
});

test('segurança: senhas erradas ao mesmo tempo contam todas (o limite de 8 por rede não é furado por rajada)', async () => {
  await criarParceiro();
  env.PASSES = kvLento(env.PASSES);
  const r = await Promise.all(Array.from({ length: 20 }, (_, i) => chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: `errada${i}` } })));
  assert.equal(r.filter((x) => x.status === 401).length, 8);
  assert.equal(r.filter((x) => x.status === 429).length, 12);
  // a senha certa, logo depois, também espera (a rede já gastou as 8 tentativas da hora)
  assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'segredo1' } })).status, 429);
});

test('segurança: login certo não gasta tentativa', async () => {
  await criarParceiro();
  for (let i = 0; i < 12; i++) assert.equal((await chamar('POST', '/parceiro/entrar', { corpo: { cupom: 'ARQUEIRO', senha: 'segredo1' } })).status, 200);
});

test('segurança: código com muitos vídeos já liberados continua com o limite atômico', async () => {
  const c = (await cortesia({ obs: 'João', videos: 1000 })).dados;
  const passe = await env.PASSES.get(`passe:${c.codigo}`, 'json');
  passe.videos = Array.from({ length: 498 }, (_, i) => `antigo-${String(i).padStart(4, '0')}`);
  passe.usados = 998; // 2 vídeos sobrando
  await env.PASSES.put(`passe:${c.codigo}`, JSON.stringify(passe));
  env.PASSES = kvLento(env.PASSES);
  const r = await Promise.all([1, 2, 3, 4, 5].map((i) => usar(c.codigo, `novo-video-${i}`)));
  assert.equal(r.filter((x) => x.status === 200).length, 2);
  assert.equal(r.filter((x) => x.status === 403).length, 3);
});

// ---------- renovação no mesmo código ----------
const FONE1 = 'aparelho-um-0001';
const FONE2 = 'aparelho-dois-002';
const FONE3 = 'aparelho-tres-003';
const DIA = 86_400_000;
const ver = (pix, ap = FONE1) => chamar('GET', `/pix/${pix.id}?k=${pix.chave}&ap=${ap}`);
const passe = (codigo, ap = FONE1) => chamar('POST', '/passe', { corpo: { codigo, aparelho: ap } });
const gerar = async (extra = {}) => (await chamar('POST', '/pix', { corpo: { produto: 'pacote', ...extra } })).dados;
async function comprar(extra = {}, ap = FONE1) {
  const pix = await gerar(extra);
  aprovar(pix.id);
  return { pix, ...(await ver(pix, ap)).dados };
}
const renovar = (codigo, ap = FONE1) => comprar({ renovar: codigo, aparelho: ap }, ap);
const avisarPg = (id) => chamar('POST', '/mp/aviso', { origem: null, corpo: { type: 'payment', data: { id } } });
const estornarPg = async (id) => { pagamentos.get(String(id)).status = 'charged_back'; await avisarPg(id); };
const dias = (iso) => Math.round((Date.parse(iso) - Date.now()) / DIA);
const vencer = async (codigo) => {
  const p = await env.PASSES.get(`passe:${codigo}`, 'json');
  p.expira = new Date(Date.now() - DIA).toISOString();
  await env.PASSES.put(`passe:${codigo}`, JSON.stringify(p));
};

test('renovar antes de vencer soma os dias no mesmo código, e conferir de novo não soma outra vez', async () => {
  const a = await comprar();
  const b = await renovar(a.codigo);
  assert.equal(b.codigo, a.codigo);
  assert.equal(b.renovado, true);
  assert.equal(dias(b.expira), 60);
  for (let i = 0; i < 3; i++) {
    await ver(b.pix);
    await ver(a.pix);
    await avisarPg(b.pix.id);
    assert.equal((await passe(a.codigo)).dados.expira, b.expira);
    await chamar('POST', '/historico', { corpo: { codigo: a.codigo, aparelho: FONE1 } });
    await chamar('POST', '/passe/usar', { corpo: { codigo: a.codigo, aparelho: FONE1, video: 'video-000001' } });
  }
  assert.equal((await passe(a.codigo)).dados.expira, b.expira);
});

test('renovar depois de vencido conta do pagamento e o segundo celular segue sem digitar nada', async () => {
  const a = await comprar();
  await passe(a.codigo, FONE2);
  await vencer(a.codigo);
  assert.equal((await passe(a.codigo)).status, 410);
  assert.equal((await passe(a.codigo)).dados.codigo, a.codigo);
  const b = await renovar(a.codigo);
  assert.equal(dias(b.expira), 30);
  assert.equal((await passe(a.codigo, FONE2)).dados.expira, b.expira);
});

test('pedidos ao mesmo tempo creditam a renovação uma vez só', async () => {
  const a = await comprar();
  const pix = await gerar({ renovar: a.codigo, aparelho: FONE1 });
  aprovar(pix.id);
  env.PASSES = kvLento(env.PASSES);
  await Promise.all([...Array(10)].map(() => ver(pix)).concat(avisarPg(pix.id)));
  await dormir(60);
  assert.equal(dias((await passe(a.codigo)).dados.expira), 60);
});

test('o aviso do Mercado Pago renova mesmo com o app fechado', async () => {
  const a = await comprar();
  const pix = await gerar({ renovar: a.codigo, aparelho: FONE1 });
  aprovar(pix.id);
  await avisarPg(pix.id);
  assert.equal(dias((await passe(a.codigo)).dados.expira), 60);
});

test('estorno de uma renovação tira só os dias dela: não dá para derrubar o código de outra pessoa', async () => {
  const vitima = await comprar();
  const golpe = await renovar(vitima.codigo, FONE1);
  await estornarPg(golpe.pix.id);
  const r = await passe(vitima.codigo);
  assert.equal(r.status, 200);
  assert.equal(r.dados.expira, vitima.expira);
});

test('estorno que chega antes do crédito não deixa creditar depois', async () => {
  const a = await comprar();
  const pix = await gerar({ renovar: a.codigo, aparelho: FONE1 });
  aprovar(pix.id);
  await estornarPg(pix.id);
  await ver(pix);
  pagamentos.get(pix.id).status = 'approved';
  await ver(pix);
  assert.equal((await passe(a.codigo)).dados.expira, a.expira);
});

test('estorno da compra original com renovação paga: ficam só os dias renovados; estornando as duas, acaba', async () => {
  const a = await comprar();
  const b = await renovar(a.codigo);
  await estornarPg(a.pix.id);
  await estornarPg(a.pix.id);
  assert.equal(dias((await passe(a.codigo)).dados.expira), 30);
  await estornarPg(b.pix.id);
  assert.equal((await passe(a.codigo)).status, 410);
});

test('não renova cortesia, cancelado nem plano com outro número de celulares', async () => {
  const cortesia = (await chamar('POST', '/admin/cortesia', { token: ADMIN, corpo: { obs: 'João', dias: 30, aparelhos: null, videos: null } })).dados;
  const a = await comprar();
  await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: a.codigo } });
  for (const codigo of [cortesia.codigo, a.codigo]) {
    const r = await gerar({ renovar: codigo, aparelho: FONE1 });
    assert.equal(r.naoRenova, true, codigo);
    assert.equal(r.id, undefined);
  }
  const b = await comprar();
  const p = await env.PASSES.get(`passe:${b.codigo}`, 'json');
  await env.PASSES.put(`passe:${b.codigo}`, JSON.stringify({ ...p, max: 10 }));
  assert.equal((await gerar({ renovar: b.codigo, aparelho: FONE1 })).naoRenova, true);
  assert.equal(pagamentos.size, 2);
});

test('cancelado enquanto pagava: o cliente recebe um código novo, não perde o dinheiro', async () => {
  const a = await comprar();
  const pix = await gerar({ renovar: a.codigo, aparelho: FONE1 });
  await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: a.codigo } });
  aprovar(pix.id);
  const r = (await ver(pix)).dados;
  assert.ok(r.codigo && r.codigo !== a.codigo);
  assert.equal(r.renovado, undefined);
  assert.equal((await ver(pix)).dados.codigo, r.codigo);
});

test('pagar a renovação não abre vaga para um terceiro celular', async () => {
  const a = await comprar();
  await passe(a.codigo, FONE2);
  const r = await gerar({ renovar: a.codigo, aparelho: FONE3 });
  assert.equal(r.naoRenova, true);
  assert.equal((await passe(a.codigo, FONE3)).status, 409);
});

test('chutar códigos pela renovação também trava', async () => {
  let ultimo;
  for (let i = 0; i < 21; i++) ultimo = await chamar('POST', '/pix', { corpo: { produto: 'pacote', renovar: `STRIKE-ZZZZZZZ${String.fromCharCode(65 + i)}22`, aparelho: FONE1 }, ip: '10.0.0.9' });
  assert.equal(ultimo.status, 429);
});

test('o vídeo avulso ignora o código guardado', async () => {
  const a = await comprar();
  const pix = await gerar({ produto: 'video', renovar: a.codigo, aparelho: FONE1 });
  assert.equal(pix.renova, undefined);
});

test('perdeu o celular com o código vencido: o dono libera, e o celular novo renova e entra', async () => {
  const a = await comprar();
  await passe(a.codigo, FONE2);
  await vencer(a.codigo);
  assert.equal((await gerar({ renovar: a.codigo, aparelho: FONE3 })).naoRenova, true);
  assert.equal((await chamar('POST', '/admin/codigo/liberar', { token: ADMIN, corpo: { codigo: a.codigo } })).status, 200);
  const b = await renovar(a.codigo, FONE3);
  assert.equal(b.codigo, a.codigo);
  assert.equal((await passe(a.codigo, FONE3)).status, 200);
});

test('D1 falhando no estorno da compra original não cancela o código renovado', async () => {
  const a = await comprar();
  await renovar(a.codigo);
  const db = env.DB;
  env.DB = { ...db, prepare: (sql) => { if (sql.startsWith('SELECT 1 AS ok FROM renovacao')) throw new Error('D1 caiu'); return db.prepare(sql); } };
  pagamentos.get(a.pix.id).status = 'charged_back';
  assert.equal((await avisarPg(a.pix.id)).status, 500);
  env.DB = db;
  assert.equal((await passe(a.codigo)).status, 200);
  await avisarPg(a.pix.id);
  assert.equal(dias((await passe(a.codigo)).dados.expira), 30);
});

test('renovação que virou código novo: estornar o primeiro Pix dele depois de renovado tira os dias dele', async () => {
  const a = await comprar();
  const pix = await gerar({ renovar: a.codigo, aparelho: FONE1 });
  await chamar('POST', '/admin/codigo/cancelar', { token: ADMIN, corpo: { codigo: a.codigo } });
  aprovar(pix.id);
  const novo = (await ver(pix)).dados;
  const b = await renovar(novo.codigo);
  assert.equal(dias(b.expira), 60);
  await estornarPg(pix.id);
  assert.equal(dias((await passe(novo.codigo)).dados.expira), 30);
});
