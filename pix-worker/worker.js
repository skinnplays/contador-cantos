// Cobrança Pix do vídeo da parcial (Contador Strike), via Mercado Pago, e painel dos divulgadores.
// Roda na Cloudflare (Workers). Segredos (nunca no código):
//   MP_ACCESS_TOKEN  chave do Mercado Pago          npx wrangler secret put MP_ACCESS_TOKEN
//   ADMIN_TOKEN      senha do painel do dono        npx wrangler secret put ADMIN_TOKEN
//   SESSAO_SEGREDO   assina o login dos divulgadores npx wrangler secret put SESSAO_SEGREDO
//
//   GET  /planos?cupom=X     planos à venda e preços (com o desconto do cupom, se valer)
//   POST /pix                cria um Pix {produto: id do plano, cupom?, ref?:{cupom, em}}
//   GET  /pix/:id?ap=..&k=.. situação (k = chave devolvida ao criar); se for plano com dias pago, devolve o código
//   POST /passe              ativa/confere um código {codigo, aparelho}
//   POST /clique             alguém abriu o link de um divulgador {cupom, aparelho}
//   POST /uso                o app foi aberto hoje neste celular {aparelho, sistema, instalado} (conta celulares únicos)
//   (renovação: POST /pix com {renovar, aparelho} soma dias no mesmo código; estorno tira só esses dias)
//   POST /mp/aviso           aviso do Mercado Pago (pagamento mudou): registra a venda
//   POST /parceiro/entrar    login do divulgador {cupom, senha} -> {token}
//   GET  /parceiro/painel    números do divulgador (?de=AAAA-MM-DD&ate=AAAA-MM-DD)
//   POST /parceiro/senha     troca a senha {atual, nova}
//   GET  /admin/parceiros    todos os divulgadores com totais (dono)
//   POST /admin/parceiro     cria/edita divulgador {cupom, nome, comissao, desconto, senha?, ativo, cupomAtual?}
//                            cupomAtual = nome de hoje, quando o dono está trocando o nome do cupom
//   POST /admin/parceiro/apagar {cupom}  só sem venda nem repasse (com histórico, o certo é desativar)
//   GET  /admin/planos       planos (preço, dias, celulares, à venda ou não) e vendas de cada um
//   POST /admin/plano        edita um plano {id, nome, preco, dias, aparelhos, ativo}
//   POST /admin/repasse      registra um pagamento feito ao divulgador {cupom, valor, obs}
//   GET  /admin/vendas?cupom=X  vendas de um divulgador (cupom vazio = vendas diretas, sem divulgador)
//   GET  /admin/uso          celulares únicos: hoje, 7 e 30 dias, total, por sistema e por dia
//   POST /admin/cortesia     gera código grátis {obs, dias|null, aparelhos|null, videos|null} (null = sem limite)
//   GET  /admin/cortesias    códigos cortesia com uso
//   POST /admin/cortesia/cancelar  {codigo}
//   GET  /admin/codigo?busca=X  acha um código (pago ou cortesia) pelo código ou pelo número do Pix
//   POST /admin/codigo/cancelar {codigo, motivo?}   POST /admin/codigo/reativar {codigo}
//   POST /admin/codigo/liberar  {codigo}  esquece os celulares do código (cliente perdeu ou trocou de aparelho)
//   Estorno ou contestação no Mercado Pago (aviso em /mp/aviso): cancela o código e tira a venda das contas.
//   POST /passe/usar         gasta 1 vídeo de um código com limite {codigo, aparelho, video}
//   POST /historico          histórico na nuvem (Strike Pro) {codigo, aparelho, anterior?, desde:{t,sig}, rodas:[{sig,roda}], apagadas:[sig]}
//                            grava o que o celular mudou e devolve o que mudou na nuvem depois de `desde`
//
// Planos (Strike Pro): vídeo avulso, Pro 30 dias, Temporada (6 meses), Anual e Criatório (5 celulares).
// Os planos com dias geram um código STRIKE-XXXXXX, pago uma vez, sem renovação automática.
// O dono muda preço, dias, celulares e o que está à venda no admin.html (tabela "planos" do D1).
// Códigos ficam no KV "PASSES"; planos, divulgadores, cliques e vendas no D1 "DB" (schema.sql).
// Uma compra conta para o divulgador quando usa o cupom dele ou quando o celular abriu o link
// dele nos últimos 30 dias.

const DIAS_PACOTE = 30;
const MAX_APARELHOS = 2;
// código cortesia "nunca vence": uma data bem longe (o app só compara datas)
export const SEM_VENCIMENTO = '2099-12-31T23:59:59.000Z';
const VIDEOS_LEMBRADOS = 500; // ids de vídeo já liberados por código (liberar de novo não gasta)
const VALIDADE_MIN = 30;
const DIAS_LINK = 30;
const DIA_MS = 86_400_000;
const SESSAO_DIAS = 30;
const MAX_TENTATIVAS = 8; // erros de senha por cupom, em cada conexão, por hora
const MAX_TENTATIVAS_CUPOM = 200; // e somando todas as conexões (o cupom é público: baixo demais deixaria um estranho travar o login)
const PBKDF2_VOLTAS = 10_000; // leve: o plano grátis do Workers tem pouco tempo de CPU
const MP = 'https://api.mercadopago.com/v1/payments';
// planos de fábrica; o que o dono mudar no admin fica no D1 e vale por cima destes.
// video e pacote estão sempre à venda (são os dois botões principais do app).
const PLANOS_PADRAO = [
  { id: 'video', nome: 'Vídeo avulso', preco: null, dias: 0, aparelhos: 0, ativo: 1 },
  { id: 'pacote', nome: 'Pro 30 dias', preco: null, dias: 30, aparelhos: 2, ativo: 1 },
  { id: 'pro180', nome: 'Pro Temporada (6 meses)', preco: 89.9, dias: 180, aparelhos: 2, ativo: 0 },
  { id: 'pro365', nome: 'Pro Anual', preco: 149.9, dias: 365, aparelhos: 2, ativo: 0 },
  { id: 'criatorio', nome: 'Criatório (5 celulares)', preco: 49.9, dias: 30, aparelhos: 5, ativo: 0 },
];
const SEMPRE_A_VENDA = ['video', 'pacote'];
// nome do produto guardado no Mercado Pago (os dois antigos continuam iguais)
const metaDe = (id) => ({ video: 'video-parcial', pacote: 'pacote-30d' }[id] || `plano-${id}`);
const idDeMeta = (m) => PLANOS_PADRAO.find((p) => metaDe(p.id) === m)?.id || null;
const LETRAS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O e 1/I, para não confundir

const centavos = (v) => Math.round(Number(v) * 100);
const reais2 = (v) => Math.round(Number(v) * 100) / 100;
const aparelhoOk = (a) => typeof a === 'string' && /^[\w-]{8,64}$/.test(a);
const diaOk = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
/** dia AAAA-MM-DD no horário de Brasília (sem horário de verão desde 2019) */
export const diaBR = (ms = Date.now()) => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10);

/** cupom em maiúsculas e sem acento (XARÁ = XARA), só letras, números, - e _ (2 a 20); senão '' */
export function normCupom(txt) {
  const s = String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  return /^[A-Z0-9_-]{2,20}$/.test(s) ? s : '';
}

/** Planos de fábrica com o que o dono mudou no admin (`linhas` = tabela planos do D1). */
export function montarPlanos(env, linhas = []) {
  const mudou = Object.fromEntries((linhas || []).map((l) => [l.id, l]));
  return PLANOS_PADRAO.map((base) => {
    const p = { ...base, ...(mudou[base.id] || {}) };
    if (p.preco == null) p.preco = Number(base.id === 'video' ? env.PRECO_VIDEO || 1 : env.PRECO_PACOTE || 19.9);
    return {
      id: base.id, nome: String(p.nome), preco: reais2(p.preco), dias: Number(p.dias) || 0,
      aparelhos: Number(p.aparelhos) || 0, ativo: SEMPRE_A_VENDA.includes(base.id) || Number(p.ativo) === 1 ? 1 : 0,
    };
  });
}

/** preço com desconto de X%, arredondado para baixo de 10 em 10 centavos (19,90 - 25% = 14,90) */
export function comDesconto(preco, pct) {
  const c = Math.round(preco * (100 - pct));
  return Math.max(0.5, Math.floor(c / 10) / 10);
}

/**
 * Preços dos planos à venda. `parceiro` (linha do D1) dá o desconto em % nos planos com dias (o
 * avulso não tem desconto). `cupom` volta preenchido quando o cupom é de um divulgador válido, mesmo sem desconto.
 * Os campos video, pacote e pacoteCheio continuam para o app antigo.
 */
export function precos(env, cupomPedido, parceiro, planos = montarPlanos(env)) {
  const nome = normCupom(cupomPedido);
  let cupom = null;
  let desc = 0;
  if (parceiro && nome && parceiro.cupom === nome) {
    cupom = nome;
    desc = Math.min(90, Math.max(0, Number(parceiro.desconto) || 0));
  }
  const lista = planos.filter((p) => p.ativo).map((p) => {
    let preco = p.preco;
    if (p.dias > 0 && desc > 0) preco = comDesconto(p.preco, desc);
    return { id: p.id, nome: p.nome, dias: p.dias, aparelhos: p.aparelhos, cheio: p.preco, preco };
  });
  const achar = (id) => lista.find((p) => p.id === id);
  return { video: achar('video').preco, pacoteCheio: achar('pacote').cheio, pacote: achar('pacote').preco, cupom, desconto: desc, planos: lista };
}

/** cupom do próprio app: cadastrado com 0% de comissão */
const ehDaCasa = (p) => !(Number(p?.comissao) > 0);

/** O divulgador (com comissão) do link mais recente ainda dentro do prazo, entre o atual e os anteriores. */
async function quemTrouxe(env, ref) {
  for (const x of [ref, ...(Array.isArray(ref?.antes) ? ref.antes.slice(0, 3) : [])]) {
    const q = atribuir('', x);
    const dono = q && await parceiroAtivo(env, q.cupom);
    if (dono && !ehDaCasa(dono)) return { cupom: dono.cupom, origem: 'link' };
  }
  return null;
}

/**
 * De quem é a venda: o cupom aplicado na compra vale primeiro; senão o link aberto neste
 * celular nos últimos 30 dias. Devolve {cupom, origem} ou null.
 */
export function atribuir(cupomAplicado, ref, agora = Date.now()) {
  const c = normCupom(cupomAplicado);
  if (c) return { cupom: c, origem: 'cupom' };
  const r = normCupom(ref?.cupom);
  const em = Number(ref?.em);
  if (r && Number.isFinite(em) && em <= agora + DIA_MS && agora - em <= DIAS_LINK * DIA_MS) return { cupom: r, origem: 'link' };
  return null;
}

export function normalizarCodigo(txt) {
  const s = String(txt || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^STRIKE/, '');
  // 6 letras: códigos antigos (continuam valendo). 10 letras: os novos, longos demais para chutar.
  return s.length === 6 || s.length === TAMANHO_CODIGO ? `STRIKE-${s}` : null;
}

const TAMANHO_CODIGO = 10;
function novoCodigo() {
  const b = crypto.getRandomValues(new Uint8Array(TAMANHO_CODIGO));
  return `STRIKE-${[...b].map((x) => LETRAS[x % LETRAS.length]).join('')}`;
}

// ---------- criptografia (Web Crypto, igual no Workers e no Node) ----------
const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const sha256 = async (txt) => hex(await crypto.subtle.digest('SHA-256', enc.encode(txt)));

/** compara sem revelar pelo tempo onde a diferença está */
function igual(a, b) {
  a = String(a); b = String(b);
  let d = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) d |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return d === 0;
}

export async function hashSenha(senha, sal = hex(crypto.getRandomValues(new Uint8Array(16)))) {
  const chave = await crypto.subtle.importKey('raw', enc.encode(String(senha)), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(sal), iterations: PBKDF2_VOLTAS }, chave, 256);
  return { hash: hex(bits), sal };
}

// Cópia da senha do divulgador que só o painel do dono consegue abrir (AES-GCM).
// Só guarda a senha que o DONO definiu; se o divulgador troca a própria senha, a cópia é apagada.
const deB64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
async function chaveSenhas(segredo) {
  const bits = await crypto.subtle.digest('SHA-256', enc.encode(`senhas-divulgadores:${segredo}`));
  return crypto.subtle.importKey('raw', bits, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
export async function cifrarSenha(segredo, senha) {
  if (!segredo) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await chaveSenhas(segredo), enc.encode(String(senha)));
  return `${b64url(iv)}.${b64url(ct)}`;
}
export async function decifrarSenha(segredo, cifrada) {
  if (!segredo || !cifrada) return null;
  try {
    const [iv, ct] = String(cifrada).split('.');
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: deB64url(iv) }, await chaveSenhas(segredo), deB64url(ct)));
  } catch { return null; }
}

const hexHmac = async (segredo, txt) => {
  const k = await crypto.subtle.importKey('raw', enc.encode(segredo), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', k, enc.encode(txt)));
};
/**
 * Confere o cabeçalho x-signature do aviso do Mercado Pago ("ts=...,v1=...").
 * A assinatura é o HMAC-SHA256 de "id:<data.id>;request-id:<x-request-id>;ts:<ts>;" com a assinatura secreta
 * do painel do Mercado Pago (segredo MP_WEBHOOK_SECRET). Sem o segredo configurado, não confere (aceita).
 */
export async function avisoAssinadoOk(env, req, url) {
  if (!env.MP_WEBHOOK_SECRET) return true;
  const partes = Object.fromEntries(String(req.headers.get('x-signature') || '').split(',').map((x) => x.trim().split('=')));
  if (!partes.ts || !partes.v1) return false;
  let id = url.searchParams.get('data.id') || '';
  if (/^[a-z0-9]+$/i.test(id)) id = id.toLowerCase();
  const pedido = req.headers.get('x-request-id') || '';
  const manifesto = `${id ? `id:${id};` : ''}${pedido ? `request-id:${pedido};` : ''}ts:${partes.ts};`;
  return igual(await hexHmac(env.MP_WEBHOOK_SECRET, manifesto), partes.v1);
}

async function hmac(segredo, txt) {
  const k = await crypto.subtle.importKey('raw', enc.encode(segredo), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', k, enc.encode(txt)));
}
/**
 * token do divulgador: CUPOM.validade.assinatura. `marca` (o sal da senha, novo a cada troca) entra na
 * assinatura: trocar a senha encerra os logins abertos, e cupom recriado não aceita o login de antes.
 */
export async function criarToken(segredo, cupom, agora = Date.now(), marca = '') {
  const exp = agora + SESSAO_DIAS * DIA_MS;
  return `${cupom}.${exp}.${await hmac(segredo, `${cupom}.${exp}.${marca}`)}`;
}
export async function lerToken(segredo, token, agora = Date.now(), marca = '') {
  const [cupom, exp, sig] = String(token || '').split('.');
  if (!normCupom(cupom) || !/^\d+$/.test(exp || '') || !sig) return null;
  if (Number(exp) < agora) return null;
  return igual(sig, await hmac(segredo, `${cupom}.${exp}.${marca}`)) ? cupom : null;
}

// ---------- banco ----------
const catalogo = async (env) => montarPlanos(env, env.DB ? (await env.DB.prepare('SELECT * FROM planos').all()).results : []);
/** Divulgador pelo cupom de hoje ou por um nome antigo (cupom renomeado). Usar sempre o .cupom devolvido. */
const acharParceiro = async (env, cupom) => (!env.DB || !cupom ? null
  : (await env.DB.prepare('SELECT * FROM parceiros WHERE cupom = ?').bind(cupom).first())
    || (await env.DB.prepare('SELECT p.* FROM cupons_antigos a JOIN parceiros p ON p.cupom = a.cupom WHERE a.antigo = ?').bind(cupom).first()));
const parceiroAtivo = async (env, cupom) => {
  const p = await acharParceiro(env, cupom);
  return p?.ativo === 1 ? p : null;
};

/** Confere no Mercado Pago que o pagamento é nosso e no valor que cobramos. */
async function buscarPagamento(env, id) {
  const r = await fetch(`${MP}/${id}`, { headers: { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` } });
  if (!r.ok) return null;
  const pg = await r.json();
  const meta = pg.metadata || {};
  const produto = idDeMeta(meta.produto);
  const nosso = produto && pg.payment_method_id === 'pix' && meta.app === 'contador-strike'
    && centavos(pg.transaction_amount) === Number(meta.valor);
  return nosso ? { pg, meta, produto } : null;
}

/**
 * Guarda a venda (uma vez por pagamento). Todas as vendas entram, para o dono ver quanto vende cada
 * plano; as sem divulgador ficam com cupom '' e origem 'direta'. A comissão é a do dia da venda.
 */
async function registrarVenda(env, { pg, meta, produto }) {
  if (!env.DB || pg.status !== 'approved') return false;
  const cupom = normCupom(meta.parceiro);
  const valor = reais2(pg.transaction_amount);
  const quando = Date.parse(pg.date_approved || '') || Date.now();
  // acha o divulgador (nome de hoje ou antigo) no mesmo comando que grava: se o dono trocar o nome ou
  // apagar o cupom neste instante, a venda não fica presa a um nome que não existe mais
  const r = await env.DB.prepare(`INSERT OR IGNORE INTO vendas (pagamento, cupom, produto, valor, comissao_pct, comissao_valor, origem, em, dia)
      SELECT ?, COALESCE(p.cupom, ''), ?, v.valor, COALESCE(p.comissao, 0), ROUND(v.valor * COALESCE(p.comissao, 0) / 100, 2),
        CASE WHEN p.cupom IS NULL THEN 'direta' ELSE ? END, ?, ?
      FROM (SELECT ? AS valor) v LEFT JOIN parceiros p ON p.cupom = COALESCE(
        (SELECT cupom FROM parceiros WHERE cupom = ?), (SELECT cupom FROM cupons_antigos WHERE antigo = ?))`)
    .bind(String(pg.id), produto, meta.origem === 'link' ? 'link' : 'cupom', new Date(quando).toISOString(), diaBR(quando), valor, cupom, cupom)
    .run();
  return (r?.meta?.changes ?? 0) > 0;
}

// ---------- renovação: o mesmo código ganha mais dias (tabela renovacao no D1) ----------
// A validade é calculada a partir dos pagamentos, nunca somada por cima: pode rodar quantas vezes for.
// passe.base guarda a validade da compra original; passe.expira é sempre o resultado da conta.
async function aplicarRenovacoes(env, codigo, passe) {
  if (!passe || passe.cortesia || !env.DB) return passe;
  let linhas = [];
  try {
    linhas = (await env.DB.prepare('SELECT pagamento, dias, pago_em, estornado FROM renovacao WHERE codigo = ? ORDER BY pago_em, pagamento').bind(codigo).all()).results;
  } catch (e) { console.error('renovacao falhou:', e?.message || e); } // vale a última data gravada no passe
  if (!linhas.length) return passe;
  const base = passe.base || passe.expira;
  const baseEstornada = linhas.some((l) => l.pagamento === passe.pagamento && l.estornado);
  let fim = baseEstornada ? 0 : Date.parse(base);
  for (const l of linhas) if (!l.estornado) fim = Math.max(fim, l.pago_em) + l.dias * DIA_MS;
  passe.base = base;
  passe.expira = new Date(fim || Date.parse(passe.criado) || 0).toISOString();
  return passe;
}
/** O passe do código, já com as renovações pagas. */
const lerPasse = async (env, codigo) => aplicarRenovacoes(env, codigo, await env.PASSES.get(`passe:${codigo}`, 'json'));
/** Grava no KV a validade atual (para o painel e para o caso de o D1 falhar depois). */
async function atualizarPasse(env, codigo) {
  const passe = await lerPasse(env, codigo);
  if (passe) await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
  return passe;
}

/** Por que este código não pode ser renovado com este plano (null = pode). */
async function recusaRenovacao(env, codigo, passe, plano) {
  if (passe.cancelado || (await canceladoNoD1(env, codigo))) return 'Este código foi cancelado.';
  if (passe.cortesia || passe.usos != null || passe.expira === SEM_VENCIMENTO) return 'Este código não pode ser renovado.';
  // senão daria para comprar um plano de muitos celulares uma vez e renovar pelo preço do menor
  if (maxAparelhos(passe) !== plano.aparelhos) return `Este código é de ${maxAparelhos(passe)} celulares e este plano é de ${plano.aparelhos}.`;
  return null;
}

/**
 * Pix de renovação pago: credita os dias uma vez só. Devolve o código renovado, ou '' se não deu
 * (cancelado enquanto pagava): aí o pagamento ganha um código novo, como uma compra comum.
 * A decisão fica gravada na primeira vez. Se o D1 falhar, dá erro e o app ou o aviso tentam de novo.
 */
async function creditarRenovacao(env, { pg, meta }) {
  const ler = () => env.DB.prepare('SELECT codigo FROM renovacao WHERE pagamento = ?').bind(String(pg.id)).first();
  let linha = await ler();
  if (!linha) {
    const codigo = normalizarCodigo(meta.renova);
    const passe = codigo ? await env.PASSES.get(`passe:${codigo}`, 'json') : null;
    const serve = passe && !passe.cancelado && !passe.cortesia && !(await canceladoNoD1(env, codigo));
    await env.DB.prepare('INSERT INTO renovacao (pagamento, codigo, dias, pago_em) VALUES (?, ?, ?, ?) ON CONFLICT (pagamento) DO NOTHING')
      .bind(String(pg.id), serve ? codigo : '', Number(meta.dias), Date.parse(pg.date_approved || '') || Date.now()).run();
    linha = await ler();
  }
  if (linha.codigo) await atualizarPasse(env, linha.codigo);
  return linha.codigo;
}

// estorno feito pelo dono (refunded) ou contestação do pagador no banco (charged_back)
export const ESTORNADO = ['refunded', 'charged_back'];

/**
 * Pagamento estornado: cancela o código daquela compra e tira a venda das contas (e a comissão
 * do divulgador). Pode rodar várias vezes sem estragar nada. Devolve o código cancelado agora, se havia.
 */
async function registrarEstorno(env, { pg, meta }) {
  if (!ESTORNADO.includes(pg.status)) return null;
  const agora = new Date().toISOString();
  if (env.DB) await env.DB.prepare('UPDATE vendas SET estornado = ? WHERE pagamento = ? AND estornado IS NULL').bind(agora, String(pg.id)).run();
  // estorno de uma renovação: tira só os dias deste Pix, NUNCA cancela o código (senão qualquer um
  // renovaria o código de outra pessoa e pediria o dinheiro de volta para derrubar o dela)
  if (meta?.renova && env.DB && env.PASSES) {
    await env.DB.prepare(`INSERT INTO renovacao (pagamento, codigo, dias, pago_em, estornado) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (pagamento) DO UPDATE SET estornado = COALESCE(estornado, excluded.estornado)`)
      .bind(String(pg.id), normalizarCodigo(meta.renova) || '', Number(meta.dias) || 0, Date.parse(pg.date_approved || '') || Date.now(), agora).run();
    const { codigo: renovado } = await env.DB.prepare('SELECT codigo FROM renovacao WHERE pagamento = ?').bind(String(pg.id)).first();
    if (renovado) { await atualizarPasse(env, renovado); return null; }
    // '' = este Pix virou um código novo: segue o estorno comum
  }
  let codigo = env.PASSES ? await env.PASSES.get(`pg:${pg.id}`) : null;
  if (!codigo && env.DB) {
    try { codigo = (await env.DB.prepare('SELECT codigo FROM codigo_pix WHERE pagamento = ?').bind(String(pg.id)).first())?.codigo || null; } catch { /* tabela ainda não criada */ }
  }
  const motivo = pg.status === 'charged_back' ? 'contestação no banco' : 'estorno';
  // estornou a compra original de um código que tem renovação paga: cai só a parte da compra
  if (codigo && env.DB) {
    // sem try: se o D1 falhar, o aviso responde erro e o Mercado Pago tenta de novo (nunca cancela no escuro)
    const renovado = await env.DB.prepare('SELECT 1 AS ok FROM renovacao WHERE codigo = ? AND pagamento != ? AND estornado IS NULL').bind(codigo, String(pg.id)).first();
    if (renovado) {
      await env.DB.prepare('INSERT INTO renovacao (pagamento, codigo, dias, pago_em, estornado) VALUES (?, ?, 0, 0, ?) ON CONFLICT (pagamento) DO UPDATE SET codigo = excluded.codigo, dias = 0, estornado = COALESCE(estornado, excluded.estornado)').bind(String(pg.id), codigo, agora).run();
      await atualizarPasse(env, codigo);
      return null;
    }
  }
  if (codigo) await marcarCancelado(env, codigo, agora, motivo);
  const passe = codigo ? await lerPasse(env, codigo) : null;
  if (!passe || passe.cancelado) return null;
  passe.cancelado = agora;
  passe.motivo = motivo;
  await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
  return codigo;
}

const NOME_STATUS = { approved: 'pago', pending: 'aguardando pagamento', in_process: 'em análise', refunded: 'estornado', charged_back: 'contestado no banco', cancelled: 'cancelado / expirou', rejected: 'recusado' };
const resumoPg = ({ pg, produto }) => ({
  id: String(pg.id), status: pg.status, situacao: NOME_STATUS[pg.status] || pg.status, produto,
  valor: reais2(pg.transaction_amount), pagoEm: pg.date_approved || null,
});
/** O que a busca do painel mostra: o código (se houver) e a venda ligada a ele. */
async function resumoBusca(env, codigo, idPg) {
  const passe = codigo ? await lerPasse(env, codigo) : null;
  const venda = idPg && env.DB ? await env.DB.prepare('SELECT cupom, valor, comissao_valor AS comissao, estornado FROM vendas WHERE pagamento = ?').bind(String(idPg)).first() : null;
  return { codigo: passe ? resumoCodigo(codigo, passe) : null, venda };
}

// vendas que valem (as estornadas ficam guardadas, mas fora das contas)
const VALE = 'estornado IS NULL';
const SOMA_VENDAS = 'SELECT COUNT(*) AS n, COALESCE(SUM(valor), 0) AS valor, COALESCE(SUM(comissao_valor), 0) AS comissao FROM vendas';

/** Saldo do divulgador: tudo o que ganhou, o que já recebeu e o que falta receber. */
async function saldo(env, cupom) {
  const g = await env.DB.prepare(`${SOMA_VENDAS} WHERE cupom = ? AND ${VALE}`).bind(cupom).first();
  const r = await env.DB.prepare('SELECT COALESCE(SUM(valor), 0) AS v FROM repasses WHERE cupom = ?').bind(cupom).first();
  const ganho = reais2(g.comissao);
  const repassado = reais2(r.v);
  return { ganho, repassado, aReceber: reais2(ganho - repassado), vendas: g.n, valor: reais2(g.valor) };
}

async function painel(env, cupom, de, ate) {
  const p = await env.DB.prepare('SELECT cupom, nome, comissao, desconto FROM parceiros WHERE cupom = ?').bind(cupom).first();
  if (!p) return null;
  const cliques = await env.DB.prepare('SELECT COUNT(*) AS n FROM cliques WHERE cupom = ? AND dia BETWEEN ? AND ?').bind(cupom, de, ate).first();
  const tot = await env.DB.prepare(`${SOMA_VENDAS} WHERE cupom = ? AND dia BETWEEN ? AND ? AND ${VALE}`).bind(cupom, de, ate).first();
  const porProduto = (await env.DB.prepare(`SELECT produto, COUNT(*) AS n, SUM(valor) AS valor FROM vendas WHERE cupom = ? AND dia BETWEEN ? AND ? AND ${VALE} GROUP BY produto`).bind(cupom, de, ate).all()).results;
  const cliquesDia = (await env.DB.prepare('SELECT dia, COUNT(*) AS n FROM cliques WHERE cupom = ? AND dia BETWEEN ? AND ? GROUP BY dia').bind(cupom, de, ate).all()).results;
  const vendasDia = (await env.DB.prepare(`SELECT dia, COUNT(*) AS n, SUM(comissao_valor) AS comissao FROM vendas WHERE cupom = ? AND dia BETWEEN ? AND ? AND ${VALE} GROUP BY dia`).bind(cupom, de, ate).all()).results;
  const ultimas = (await env.DB.prepare(`SELECT em, produto, valor, comissao_valor AS comissao, origem FROM vendas WHERE cupom = ? AND dia BETWEEN ? AND ? AND ${VALE} ORDER BY em DESC LIMIT 50`).bind(cupom, de, ate).all()).results;
  const repasses = (await env.DB.prepare('SELECT em, valor, obs FROM repasses WHERE cupom = ? ORDER BY em DESC LIMIT 12').bind(cupom).all()).results;
  // série por dia (no máximo 62 dias, para o gráfico)
  const porDia = [];
  const cd = Object.fromEntries(cliquesDia.map((x) => [x.dia, x.n]));
  const vd = Object.fromEntries(vendasDia.map((x) => [x.dia, x]));
  for (let t = Date.parse(`${de}T12:00:00Z`), fimT = Date.parse(`${ate}T12:00:00Z`); t <= fimT && porDia.length < 62; t += DIA_MS) {
    const dia = new Date(t).toISOString().slice(0, 10);
    porDia.push({ dia, cliques: cd[dia] || 0, vendas: vd[dia]?.n || 0, comissao: reais2(vd[dia]?.comissao || 0) });
  }
  return {
    cupom: p.cupom, nome: p.nome, comissao: p.comissao, desconto: p.desconto,
    // os preços que quem usa o cupom paga em cada plano à venda
    planos: precos(env, p.cupom, p, await catalogo(env)).planos,
    periodo: { de, ate },
    cliques: cliques.n, vendas: tot.n, valor: reais2(tot.valor), ganho: reais2(tot.comissao),
    porProduto: Object.fromEntries(porProduto.map((x) => [x.produto, { n: x.n, valor: reais2(x.valor) }])),
    porDia, ultimas, repasses, saldo: await saldo(env, cupom),
  };
}

// ---------- códigos (pagos e cortesia) ----------
// passe no KV: {expira, aparelhos: [ids], max (null = sem limite), usos (null = vídeos à vontade),
//               usados, videos: [ids já liberados], cortesia?, obs?, cancelado?}

const maxAparelhos = (passe) => (passe.max === null ? Infinity : passe.max || MAX_APARELHOS);
const restam = (passe) => (passe.usos == null ? null : Math.max(0, passe.usos - (passe.usados || 0)));

/** O que o app precisa saber do código (validade e, se tiver limite, quantos vídeos restam). */
export const infoPasse = (codigo, passe) => ({ ativo: true, codigo, expira: passe.expira, usos: passe.usos ?? null, restam: restam(passe) });

// ---------- contadores de tentativas (tabela tentativas no D1; sem D1, KV como antes) ----------
const SOMA_TENTATIVA = 'INSERT INTO tentativas (chave, n, expira) VALUES (?, 1, ?) ON CONFLICT (chave) DO UPDATE SET n = n + 1 RETURNING n';
const expiraTentativa = () => Date.now() + 2 * 3_600_000;
async function limparTentativas(env) {
  // de vez em quando apaga as linhas de horas que já passaram
  if (Math.random() < 0.02) await env.DB.prepare('DELETE FROM tentativas WHERE expira < ?').bind(Date.now()).run();
}
/** Quantas tentativas erradas a chave já tem (D1, ou KV sem D1). */
async function lerContador(env, chave) {
  if (env.DB) {
    try { return (await env.DB.prepare('SELECT n FROM tentativas WHERE chave = ?').bind(chave).first())?.n || 0; } catch (e) { console.error('tentativas falhou:', e?.message || e); }
  }
  return Number(await env.PASSES.get(chave)) || 0;
}
/** Soma 1 erro na chave, numa operação só do D1 (pedidos ao mesmo tempo contam todos). */
async function somarContador(env, chave, atual) {
  if (env.DB) {
    try { await env.DB.prepare(SOMA_TENTATIVA).bind(chave, expiraTentativa()).first(); await limparTentativas(env); return; } catch (e) { console.error('tentativas falhou:', e?.message || e); }
  }
  await env.PASSES.put(chave, String(atual + 1), { expirationTtl: 3700 });
}
/**
 * Tentativa de senha (login e troca de senha do divulgador). No D1 a tentativa é contada ANTES de conferir
 * a senha, e devolvida se a senha estiver certa: uma rajada de pedidos ao mesmo tempo não escapa do limite.
 * Devolve { bloqueado, errou(), acertou() }.
 */
async function contarTentativa(env, chaves, limites) {
  if (env.DB) {
    try {
      const ns = [];
      for (const c of chaves) ns.push((await env.DB.prepare(SOMA_TENTATIVA).bind(c, expiraTentativa()).first()).n);
      await limparTentativas(env);
      return {
        bloqueado: ns.some((n, i) => n > limites[i]),
        errou: async () => {},
        acertou: async () => {
          for (const c of chaves) await env.DB.prepare('UPDATE tentativas SET n = n - 1 WHERE chave = ? AND n > 0').bind(c).run();
        },
      };
    } catch (e) { console.error('tentativas falhou:', e?.message || e); }
  }
  const ns = (await Promise.all(chaves.map((c) => env.PASSES.get(c)))).map((n) => Number(n) || 0);
  return {
    bloqueado: ns.some((n, i) => n >= limites[i]),
    errou: () => Promise.all(chaves.map((c, i) => env.PASSES.put(c, String(ns[i] + 1), { expirationTtl: 3700 }))),
    acertou: async () => {},
  };
}

// ---------- códigos cancelados (tabela codigo_cancelado no D1) ----------
// O cancelamento também fica no passe do KV (o painel mostra), mas o D1 é quem decide: as rotas do app
// regravam o passe inteiro, e uma regravação com uma cópia de antes do cancelamento o apagaria do KV.
async function marcarCancelado(env, codigo, em, motivo) {
  if (!env.DB) return;
  try {
    await env.DB.prepare('INSERT INTO codigo_cancelado (codigo, em, motivo) VALUES (?, ?, ?) ON CONFLICT (codigo) DO NOTHING').bind(codigo, em, motivo).run();
  } catch (e) { console.error('codigo_cancelado falhou:', e?.message || e); }
}
async function desmarcarCancelado(env, codigo) {
  if (!env.DB) return;
  try { await env.DB.prepare('DELETE FROM codigo_cancelado WHERE codigo = ?').bind(codigo).run(); } catch (e) { console.error('codigo_cancelado falhou:', e?.message || e); }
}
async function canceladoNoD1(env, codigo) {
  if (!env.DB) return null;
  try { return await env.DB.prepare('SELECT em, motivo FROM codigo_cancelado WHERE codigo = ?').bind(codigo).first(); } catch { return null; }
}

/**
 * Erros de código por conexão (/64 no IPv6), por hora: quem chuta códigos para depois de MAX_ERROS_CODIGO.
 * É por conexão, não geral: um robô errando de propósito não trava a ativação dos outros clientes.
 */
const MAX_ERROS_CODIGO = 20;
async function chaveErrosCodigo(req) {
  return `erro-codigo:${Math.floor(Date.now() / 3_600_000)}:${(await sha256(redeDoIp(req.headers.get('CF-Connecting-IP')))).slice(0, 16)}`;
}
async function errosDeCodigo(env, req) {
  const chave = await chaveErrosCodigo(req);
  return [chave, await lerContador(env, chave)];
}
const MUITOS_ERROS_CODIGO = { erro: 'Muitos códigos errados. Espere 1 hora e tente de novo.' };
/** Confere o código e o celular; conta o erro quando o código não existe. Devolve [status, erro] ou null se ok. */
async function conferirCodigo(env, req, codigo, passe, aparelho, [chave, erros]) {
  if (passe && !passe.cancelado) {
    const c = await canceladoNoD1(env, codigo);
    if (c) {
      // o KV perdeu o cancelamento (regravado com uma cópia antiga): vale o D1, e o KV volta a mostrar
      passe.cancelado = c.em;
      passe.motivo = c.motivo;
      await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
    }
  }
  const erro = entrarNoAparelho(passe, aparelho);
  if (erro && !passe) await somarContador(env, chave, erros);
  if (erro || !passe.mudou) return erro;
  // celular novo: confirma a vaga no D1 (o KV pode estar desatualizado ou ter outro pedido ao mesmo tempo)
  const antes = passe.aparelhos.filter((a) => a !== aparelho);
  const coube = await reservar(env, codigo, 'ap', aparelho, maxAparelhos(passe), antes);
  if (coube === false) {
    passe.aparelhos = antes;
    delete passe.mudou;
    const max = maxAparelhos(passe);
    return [409, { erro: `Este código já está em uso em ${max} ${max === 1 ? 'celular' : 'celulares'}.` }];
  }
  return null;
}

/**
 * Reserva um celular ou um vídeo no código, até `limite`, numa operação só do D1 (o KV não tem isso: dois
 * pedidos ao mesmo tempo passariam juntos do limite). `jaTem` são os que o KV já conhece (entram primeiro,
 * para os códigos de antes desta tabela). Devolve true (coube ou já estava), false (cheio) ou null (sem D1
 * ou o D1 falhou: quem chama segue com a conta do KV, como antes).
 */
async function reservar(env, codigo, tipo, valor, limite, jaTem = []) {
  if (!env.DB || !Number.isFinite(limite)) return null;
  try {
    await env.DB.batch([
      // os que o KV já conhece entram numa instrução só (json_each), por mais que sejam
      env.DB.prepare(`INSERT OR IGNORE INTO passe_uso (codigo, tipo, valor) SELECT ?, ?, value FROM json_each(?)`)
        .bind(codigo, tipo, JSON.stringify(jaTem.map(String))),
      env.DB.prepare(`INSERT OR IGNORE INTO passe_uso (codigo, tipo, valor)
        SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM passe_uso WHERE codigo = ? AND tipo = ?) < ?`).bind(codigo, tipo, valor, codigo, tipo, limite),
    ]);
    return !!(await env.DB.prepare('SELECT 1 AS ok FROM passe_uso WHERE codigo = ? AND tipo = ? AND valor = ?').bind(codigo, tipo, valor).first());
  } catch (e) {
    console.error('reserva falhou:', e?.message || e);
    return null;
  }
}

/** Confere se o código vale e entra neste celular se ainda couber. Devolve [status, erro] ou null se ok. */
function entrarNoAparelho(passe, aparelho) {
  if (!passe) return [404, { erro: 'Código não encontrado.' }];
  if (passe.cancelado) return [404, { erro: 'Este código foi cancelado.', cancelado: true }];
  if (Date.parse(passe.expira) < Date.now()) return [410, { erro: 'Este pacote venceu.', vencido: true, expira: passe.expira }];
  if (passe.aparelhos.includes(aparelho)) return null;
  const max = maxAparelhos(passe);
  if (passe.aparelhos.length >= max) return [409, { erro: `Este código já está em uso em ${max} ${max === 1 ? 'celular' : 'celulares'}.` }];
  passe.aparelhos.push(aparelho);
  passe.mudou = true;
  return null;
}

/** Linha do código cortesia no painel do dono. */
export function resumoCortesia(codigo, p) {
  return {
    obs: p.obs || '', criado: p.criado, expira: p.expira, nuncaVence: p.expira === SEM_VENCIMENTO,
    celulares: p.aparelhos.length, maxCelulares: p.max ?? null, videos: p.usos ?? null, usados: p.usados || 0,
    cancelado: p.cancelado || null, vencido: Date.parse(p.expira) < Date.now(),
  };
}

/** Qualquer código (pago ou cortesia) na busca do painel do dono. */
export const resumoCodigo = (codigo, p) => ({
  codigo, ...resumoCortesia(codigo, p), liberacoes: p.liberacoes || 0, cortesia: !!p.cortesia, plano: p.plano || '', pagamento: p.pagamento || '',
  motivo: p.motivo || '',
});

/**
 * Limite de pedidos por IP (Rate Limiting da Cloudflare, bindings LIMITE e LIMITE_LEVE no wrangler.toml):
 * segura robôs chutando códigos, senhas ou gerando Pix sem parar. Sem o binding (testes), não limita.
 */
/** IPv6: a casa inteira (/64) conta como uma conexão, senão bastaria trocar o final do endereço. */
export const redeDoIp = (ip) => {
  const s = String(ip || 'sem-ip');
  if (!s.includes(':')) return s;
  const [ini, fim] = s.split('::');
  const a = ini ? ini.split(':') : [];
  const b = fim ? fim.split(':') : [];
  const cheio = fim === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return cheio.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '').toLowerCase()).join(':');
};
async function dentroDoLimite(limitador, req, grupo) {
  if (!limitador) return true;
  const rede = redeDoIp(req.headers.get('CF-Connecting-IP'));
  try { return (await limitador.limit({ key: `${grupo}:${rede}` })).success; } catch (e) { console.error("limite falhou:", e?.message || e); return true; }
}

// ---------- celulares únicos ----------
const SISTEMAS = ['android', 'iphone', 'outro'];
/** Marca que o celular usou o app hoje. Repetir no mesmo dia não conta de novo. */
async function registrarUso(env, b, hoje = diaBR()) {
  const ap = (await sha256(`uso:${b.aparelho}`)).slice(0, 32);
  // as duas linhas vão juntas (transação): dois avisos ao mesmo tempo não contam dobrado
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO uso_dia (dia, unicos, novos)
      SELECT ?, 1, NOT EXISTS (SELECT 1 FROM aparelhos WHERE aparelho = ?)
      WHERE NOT EXISTS (SELECT 1 FROM aparelhos WHERE aparelho = ? AND ultimo >= ?)
      ON CONFLICT (dia) DO UPDATE SET unicos = unicos + 1, novos = novos + excluded.novos`).bind(hoje, ap, ap, hoje),
    env.DB.prepare(`INSERT INTO aparelhos (aparelho, sistema, instalado, primeiro, ultimo) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (aparelho) DO UPDATE SET instalado = MAX(instalado, excluded.instalado),
        dias = dias + (excluded.ultimo > ultimo), ultimo = MAX(ultimo, excluded.ultimo)`)
      .bind(ap, SISTEMAS.includes(b.sistema) ? b.sistema : 'outro', b.instalado === true ? 1 : 0, hoje, hoje),
  ]);
}
async function resumoUso(env, agora = Date.now()) {
  const ini = (n) => diaBR(agora - (n - 1) * DIA_MS);
  const periodo = async (de) => env.DB.prepare(`SELECT COUNT(*) AS celulares, COALESCE(SUM(primeiro >= ?), 0) AS novos,
    COALESCE(SUM(sistema = 'android'), 0) AS android, COALESCE(SUM(sistema = 'iphone'), 0) AS iphone, COALESCE(SUM(sistema = 'outro'), 0) AS outro,
    COALESCE(SUM(instalado), 0) AS instalado, COALESCE(SUM(dias > 1), 0) AS voltaram, MIN(primeiro) AS desde
    FROM aparelhos WHERE ultimo >= ?`).bind(de, de).first();
  const [hoje, d7, d30, total] = await Promise.all([periodo(ini(1)), periodo(ini(7)), periodo(ini(30)), periodo('')]);
  const porDia = (await env.DB.prepare('SELECT dia, unicos, novos FROM uso_dia WHERE dia >= ? ORDER BY dia').bind(ini(30)).all()).results;
  return { dia: ini(1), desde: total.desde, hoje, d7, d30, total, porDia };
}

// ---------- histórico na nuvem (Strike Pro) ----------
// A conta é o código STRIKE (no celular que entrou com ele). Cada roda vai pela assinatura dela
// (tempo|cantos|1º canto|último canto): corrigir o nome da ave troca a roda, não duplica.
const SIG_OK = /^[\d.|-]{3,80}$/;
export const RODAS_POR_ENVIO = 200;
export const RODAS_POR_RESPOSTA = 500;
export const MAX_RODAS_NUVEM = 5000;
const MAX_BYTES_RODA = 20_000;

/** Confere o que o celular mandou. Devolve {linhas: [{s, d, a}], desde} ou null se veio algo estranho. */
export function lerEnvioHistorico(b) {
  const rodas = Array.isArray(b?.rodas) ? b.rodas : [];
  const apagadas = Array.isArray(b?.apagadas) ? b.apagadas : [];
  if (rodas.length > RODAS_POR_ENVIO || apagadas.length > RODAS_POR_ENVIO) return null;
  const linhas = [];
  for (const x of rodas) {
    const r = x?.roda;
    const d = r && typeof r === 'object' && !Array.isArray(r) && typeof r.id === 'string' ? JSON.stringify(r) : '';
    if (!SIG_OK.test(String(x?.sig)) || !d || d.length > MAX_BYTES_RODA) return null;
    linhas.push({ s: x.sig, d, a: 0 });
  }
  for (const sig of apagadas) {
    if (!SIG_OK.test(String(sig))) return null;
    linhas.push({ s: sig, d: '', a: 1 });
  }
  const t = Number(b?.desde?.t ?? 0);
  const sig = String(b?.desde?.sig ?? '');
  if (!Number.isFinite(t) || t < 0 || sig.length > 80) return null;
  return { linhas, desde: { t: Math.floor(t), sig } };
}

/** Grava o que o celular mudou e devolve o que mudou na nuvem depois de `desde`. [status, dados] */
async function sincronizarHistorico(env, codigo, b, envio) {
  const agora = Date.now();
  // renovou com outro código: traz o histórico do código anterior, se este celular usou aquele código
  const anterior = normalizarCodigo(b.anterior);
  if (anterior && anterior !== codigo) {
    const velho = await env.PASSES.get(`passe:${anterior}`, 'json');
    if (velho?.aparelhos?.includes(b.aparelho)) {
      await env.DB.prepare(`INSERT OR IGNORE INTO rodas (codigo, sig, dados, apagada, atualizado)
        SELECT ?, sig, dados, apagada, ? FROM rodas WHERE codigo = ?`).bind(codigo, agora, anterior).run();
    }
  }
  const novas = envio.linhas.filter((l) => !l.a).length;
  if (novas) {
    const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM rodas WHERE codigo = ? AND apagada = 0').bind(codigo).first();
    if (n + novas > MAX_RODAS_NUVEM) return [413, { erro: `A nuvem guarda até ${MAX_RODAS_NUVEM} rodas por código.`, cheio: true }];
  }
  if (envio.linhas.length) {
    // uma consulta só (o D1 limita consultas e parâmetros por pedido): as rodas vão juntas num JSON
    await env.DB.prepare(`INSERT INTO rodas (codigo, sig, dados, apagada, atualizado)
      SELECT ?, json_extract(value, '$.s'), json_extract(value, '$.d'), json_extract(value, '$.a'), ? FROM json_each(?) WHERE true
      ON CONFLICT (codigo, sig) DO UPDATE SET dados = excluded.dados, apagada = excluded.apagada, atualizado = excluded.atualizado`)
      .bind(codigo, agora, JSON.stringify(envio.linhas)).run();
  }
  const { t, sig } = envio.desde;
  const { results } = await env.DB.prepare(`SELECT sig, dados, apagada, atualizado FROM rodas
    WHERE codigo = ? AND (atualizado > ? OR (atualizado = ? AND sig > ?)) ORDER BY atualizado, sig LIMIT ?`)
    .bind(codigo, t, t, sig, RODAS_POR_RESPOSTA + 1).all();
  const mais = results.length > RODAS_POR_RESPOSTA;
  const lista = results.slice(0, RODAS_POR_RESPOSTA);
  const rodas = lista.map((r) => {
    let roda = null;
    if (!r.apagada) { try { roda = JSON.parse(r.dados); } catch { /* estragada: vai como apagada */ } }
    return { sig: r.sig, roda };
  });
  const ult = lista.at(-1);
  return [200, { rodas, mais, cursor: ult ? { t: ult.atualizado, sig: ult.sig } : { t, sig } }];
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const corpo = async () => { try { return await req.json(); } catch { return {}; } };

    // aviso do Mercado Pago: vem do servidor deles (sem Origin). Não confia no corpo:
    // busca o pagamento de novo no Mercado Pago antes de registrar.
    if (req.method === 'POST' && url.pathname === '/mp/aviso') {
      if (!env.MP_ACCESS_TOKEN) return new Response('sem configuração', { status: 503 });
      // cada aviso faz uma consulta ao Mercado Pago com o token da loja: limita e confere a assinatura antes
      if (!(await dentroDoLimite(env.LIMITE_LEVE, req, 'aviso'))) return new Response('muitos pedidos', { status: 429 });
      if (!(await avisoAssinadoOk(env, req, url))) return new Response('assinatura inválida', { status: 401 });
      const b = await corpo();
      const tipo = b.type || b.topic || url.searchParams.get('type') || url.searchParams.get('topic');
      const id = String(b.data?.id || url.searchParams.get('data.id') || url.searchParams.get('id') || '');
      if (tipo === 'payment' && /^\d{1,20}$/.test(id)) {
        try {
          const pago = await buscarPagamento(env, id);
          if (pago) {
            await registrarVenda(env, pago);
            await registrarEstorno(env, pago);
            if (pago.pg.status === 'approved' && pago.meta.renova && env.DB && env.PASSES) await creditarRenovacao(env, pago);
          }
        } catch (err) {
          console.log('falha no aviso', String(err));
          return new Response('erro', { status: 500 }); // o Mercado Pago tenta de novo
        }
      }
      return new Response('ok');
    }

    const origem = req.headers.get('Origin') || '';
    const permitidas = (env.ORIGENS || 'https://contadorstrike.app').split(',').map((s) => s.trim());
    const cors = {
      'Access-Control-Allow-Origin': permitidas.includes(origem) ? origem : permitidas[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (dados, status = 200) => new Response(JSON.stringify(dados), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!permitidas.includes(origem)) return json({ erro: 'origem não permitida' }, 403);

    // consultas (preços, situação do Pix a cada 3 s) têm folga; o resto (gerar Pix, códigos, senhas) é mais justo
    const consulta = req.method === 'GET' && (url.pathname === '/planos' || /^\/pix\/\d+$/.test(url.pathname));
    // aviso de uso: cota própria e folgada (muitos celulares abrem o app juntos no Wi-Fi do clube)
    const uso = req.method === 'POST' && url.pathname === '/uso';
    if (!(await dentroDoLimite(consulta || uso ? env.LIMITE_LEVE : env.LIMITE, req, uso ? 'uso' : consulta ? 'consulta' : 'acao'))) {
      return json({ erro: 'Muitas tentativas. Espere um minuto e tente de novo.' }, 429);
    }

    const bearer = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const rota = (metodo, caminho) => req.method === metodo && url.pathname === caminho;

    try {
      // ---------- divulgadores ----------
      if (url.pathname.startsWith('/parceiro/') || url.pathname.startsWith('/admin/') || url.pathname === '/clique' || uso) {
        if (!env.DB) return json({ erro: 'painel não configurado' }, 503);

        if (rota('POST', '/clique')) {
          const b = await corpo();
          const pedido = normCupom(b.cupom);
          if (!pedido || !aparelhoOk(b.aparelho)) return json({ erro: 'dados inválidos' }, 400);
          const cupom = (await parceiroAtivo(env, pedido))?.cupom;
          if (!cupom) return json({ ok: false });
          await env.DB.prepare('INSERT OR IGNORE INTO cliques (cupom, aparelho, dia) VALUES (?, ?, ?)')
            .bind(cupom, (await sha256(`${cupom}:${b.aparelho}`)).slice(0, 32), diaBR()).run();
          return json({ ok: true });
        }

        if (uso) {
          const b = await corpo();
          if (!aparelhoOk(b?.aparelho)) return json({ erro: 'dados inválidos' }, 400);
          await registrarUso(env, b);
          return json({ ok: true });
        }

        if (url.pathname.startsWith('/admin/')) {
          if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 16 || !igual(bearer, env.ADMIN_TOKEN)) return json({ erro: 'sem acesso' }, 401);

          if (rota('GET', '/admin/parceiros')) {
            const lista = (await env.DB.prepare('SELECT cupom, nome, comissao, desconto, ativo, criado, senha_cifrada, senha_hash FROM parceiros ORDER BY criado').all()).results;
            const de30 = diaBR(Date.now() - 29 * DIA_MS);
            for (const p of lista) {
              p.senha = await decifrarSenha(env.SESSAO_SEGREDO, p.senha_cifrada);
              p.senhaTrocada = !p.senha && !!p.senha_hash; // ele trocou a senha (ou é de antes da cópia)
              delete p.senha_cifrada; delete p.senha_hash;
              p.saldo = await saldo(env, p.cupom);
              p.cliques30 = (await env.DB.prepare('SELECT COUNT(*) AS n FROM cliques WHERE cupom = ? AND dia >= ?').bind(p.cupom, de30).first()).n;
            }
            return json({ parceiros: lista });
          }
          if (rota('POST', '/admin/parceiro')) {
            const b = await corpo();
            const cupom = normCupom(b.cupom);
            const nome = String(b.nome || '').trim().slice(0, 60);
            const comissao = Number(b.comissao);
            const desconto = b.desconto === '' || b.desconto == null ? 0 : Number(b.desconto);
            if (!cupom) return json({ erro: 'Cupom: use de 2 a 20 letras ou números, sem espaço.' }, 400);
            if (!nome) return json({ erro: 'Falta o nome.' }, 400);
            if (!(comissao >= 0 && comissao <= 100)) return json({ erro: 'Comissão: de 0 a 100 (%).' }, 400);
            if (!(desconto >= 0 && desconto <= 90)) return json({ erro: 'Desconto do cupom: de 0 a 90 (%).' }, 400);
            const atual = normCupom(b.cupomAtual);
            const trocar = !!atual && atual !== cupom;
            const existe = await env.DB.prepare('SELECT cupom FROM parceiros WHERE cupom = ?').bind(cupom).first();
            if (!existe && !trocar && !b.senha) return json({ erro: 'Divulgador novo precisa de senha.' }, 400);
            if (b.senha && String(b.senha).length < 6) return json({ erro: 'Senha: pelo menos 6 caracteres.' }, 400);
            // nome antigo de outra pessoa: os links dela ainda contam para ela
            const antigo = await env.DB.prepare('SELECT cupom FROM cupons_antigos WHERE antigo = ?').bind(cupom).first();
            if (antigo && !(trocar && antigo.cupom === atual)) return json({ erro: `${cupom} é o nome antigo do cupom ${antigo.cupom} e os links dele ainda valem. Escolha outro nome.` }, 409);
            if (trocar) {
              if (existe) return json({ erro: `Já existe um divulgador com o cupom ${cupom}.` }, 409);
              if (!(await env.DB.prepare('SELECT cupom FROM parceiros WHERE cupom = ?').bind(atual).first())) return json({ erro: 'Divulgador não encontrado.' }, 404);
              const sql = (txt, ...args) => env.DB.prepare(txt).bind(...args);
              // tudo junto ou nada: visitas, vendas e repasses acompanham o nome novo
              await env.DB.batch([
                sql('UPDATE parceiros SET cupom = ? WHERE cupom = ?', cupom, atual),
                sql('UPDATE vendas SET cupom = ? WHERE cupom = ?', cupom, atual),
                sql('UPDATE repasses SET cupom = ? WHERE cupom = ?', cupom, atual),
                sql('UPDATE OR REPLACE cliques SET cupom = ? WHERE cupom = ?', cupom, atual),
                sql('DELETE FROM cupons_antigos WHERE antigo = ?', cupom),
                sql('UPDATE cupons_antigos SET cupom = ? WHERE cupom = ?', cupom, atual),
                sql('INSERT INTO cupons_antigos (antigo, cupom) VALUES (?, ?)', atual, cupom),
              ]);
            }
            const ativo = b.ativo === false || b.ativo === 0 ? 0 : 1;
            await env.DB.prepare(`INSERT INTO parceiros (cupom, nome, comissao, desconto, ativo, criado) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(cupom) DO UPDATE SET nome = excluded.nome, comissao = excluded.comissao, desconto = excluded.desconto, ativo = excluded.ativo`)
              .bind(cupom, nome, comissao, desconto, ativo, new Date().toISOString()).run();
            if (b.senha) {
              const h = await hashSenha(b.senha);
              await env.DB.prepare('UPDATE parceiros SET senha_hash = ?, senha_sal = ?, senha_cifrada = ? WHERE cupom = ?')
                .bind(h.hash, h.sal, await cifrarSenha(env.SESSAO_SEGREDO, b.senha), cupom).run();
            }
            return json({ ok: true, cupom });
          }
          if (rota('POST', '/admin/parceiro/apagar')) {
            const cupom = normCupom((await corpo()).cupom);
            if (!cupom || !(await env.DB.prepare('SELECT cupom FROM parceiros WHERE cupom = ?').bind(cupom).first())) return json({ erro: 'Divulgador não encontrado.' }, 404);
            const sql = (txt, ...args) => env.DB.prepare(txt).bind(...args);
            const apagado = 'WHERE cupom = ? AND NOT EXISTS (SELECT 1 FROM parceiros WHERE cupom = ?)';
            // confere e apaga na mesma transação: uma venda que chegue agora não se perde
            const [r] = await env.DB.batch([
              sql(`DELETE FROM parceiros WHERE cupom = ? AND NOT EXISTS (SELECT 1 FROM vendas WHERE cupom = ? AND ${VALE})
                AND NOT EXISTS (SELECT 1 FROM repasses WHERE cupom = ?)`, cupom, cupom, cupom),
              // só sobram vendas estornadas: ficam no registro, sem divulgador
              sql(`UPDATE vendas SET cupom = '', origem = 'direta', comissao_pct = 0, comissao_valor = 0 ${apagado}`, cupom, cupom),
              sql(`DELETE FROM cliques ${apagado}`, cupom, cupom),
              sql(`DELETE FROM cupons_antigos ${apagado}`, cupom, cupom),
            ]);
            if (!r.meta.changes) {
              return json({ erro: `${cupom} tem vendas ou pagamentos registrados e não pode ser apagado, para não perder as contas. Em Editar, mude a situação para Desativado.` }, 409);
            }
            return json({ ok: true });
          }
          if (rota('GET', '/admin/planos')) {
            const de30 = diaBR(Date.now() - 29 * DIA_MS);
            const soma = async (filtro, ...args) => Object.fromEntries((await env.DB.prepare(`SELECT produto, COUNT(*) AS n, SUM(valor) AS valor, SUM(comissao_valor) AS comissao FROM vendas WHERE ${VALE} ${filtro} GROUP BY produto`).bind(...args).all()).results
              .map((x) => [x.produto, { n: x.n, valor: reais2(x.valor), comissao: reais2(x.comissao) }]));
            const est = await env.DB.prepare('SELECT COUNT(*) AS n, COALESCE(SUM(valor), 0) AS valor FROM vendas WHERE estornado IS NOT NULL').first();
            // vendas diretas (sem cupom nem link de divulgador) × vendas que vieram de divulgador
            const origens = { direta: { n30: 0, valor30: 0, n: 0, valor: 0 }, divulgador: { n30: 0, valor30: 0, n: 0, valor: 0 } };
            for (const x of (await env.DB.prepare(`SELECT CASE WHEN cupom = '' THEN 'direta' ELSE 'divulgador' END AS o, COUNT(*) AS n, SUM(valor) AS valor,
                SUM(CASE WHEN dia >= ? THEN 1 ELSE 0 END) AS n30, SUM(CASE WHEN dia >= ? THEN valor ELSE 0 END) AS valor30
                FROM vendas WHERE ${VALE} GROUP BY o`).bind(de30, de30).all()).results) {
              origens[x.o] = { n30: x.n30, valor30: reais2(x.valor30), n: x.n, valor: reais2(x.valor) };
            }
            return json({ planos: await catalogo(env), vendas30: await soma('AND dia >= ?', de30), vendasTudo: await soma(''), origens, estornos: { n: est.n, valor: reais2(est.valor) } });
          }
          if (rota('POST', '/admin/plano')) {
            const b = await corpo();
            const base = PLANOS_PADRAO.find((p) => p.id === b.id);
            if (!base) return json({ erro: 'Plano não encontrado.' }, 404);
            const nome = String(b.nome || '').trim().slice(0, 40);
            const preco = reais2(b.preco);
            const video = base.id === 'video';
            const dias = video ? 0 : Math.round(Number(b.dias));
            const aparelhos = video ? 0 : Math.round(Number(b.aparelhos));
            if (!nome) return json({ erro: 'Falta o nome do plano.' }, 400);
            if (!(preco >= 0.5 && preco <= 5000)) return json({ erro: 'Preço: de R$ 0,50 a R$ 5.000.' }, 400);
            if (!video && !(dias >= 1 && dias <= 730)) return json({ erro: 'Dias: de 1 a 730.' }, 400);
            if (!video && !(aparelhos >= 1 && aparelhos <= 20)) return json({ erro: 'Celulares: de 1 a 20.' }, 400);
            const ativo = SEMPRE_A_VENDA.includes(base.id) || b.ativo === true || b.ativo === 1 ? 1 : 0;
            await env.DB.prepare(`INSERT INTO planos (id, nome, preco, dias, aparelhos, ativo, atualizado) VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(id) DO UPDATE SET nome = excluded.nome, preco = excluded.preco, dias = excluded.dias, aparelhos = excluded.aparelhos, ativo = excluded.ativo, atualizado = excluded.atualizado`)
              .bind(base.id, nome, preco, dias, aparelhos, ativo, new Date().toISOString()).run();
            return json({ ok: true, planos: await catalogo(env) });
          }
          if (rota('POST', '/admin/repasse')) {
            const b = await corpo();
            const cupom = normCupom(b.cupom);
            const valor = reais2(b.valor);
            if (!cupom || !(await env.DB.prepare('SELECT cupom FROM parceiros WHERE cupom = ?').bind(cupom).first())) return json({ erro: 'Divulgador não encontrado.' }, 404);
            if (!(valor > 0)) return json({ erro: 'Valor inválido.' }, 400);
            await env.DB.prepare('INSERT INTO repasses (cupom, valor, obs, em) VALUES (?, ?, ?, ?)')
              .bind(cupom, valor, String(b.obs || '').slice(0, 120), new Date().toISOString()).run();
            return json({ ok: true, saldo: await saldo(env, cupom) });
          }
          // ---------- códigos cortesia (para o dono e amigos) ----------
          if (rota('POST', '/admin/cortesia')) {
            if (!env.PASSES) return json({ erro: 'códigos não configurados' }, 503);
            const b = await corpo();
            const obs = String(b.obs || '').trim().slice(0, 60);
            const lim = (v) => (v === null || v === undefined || v === '' ? null : Math.round(Number(v))); // null = sem limite
            const dias = lim(b.dias);
            const max = lim(b.aparelhos);
            const usos = lim(b.videos);
            if (!obs) return json({ erro: 'Escreva para quem é o código (ex.: "meu celular", "João").' }, 400);
            if (dias !== null && !(dias >= 1 && dias <= 3650)) return json({ erro: 'Dias: de 1 a 3650, ou "nunca vence".' }, 400);
            if (max !== null && !(max >= 1 && max <= 50)) return json({ erro: 'Celulares: de 1 a 50, ou "sem limite".' }, 400);
            if (usos !== null && !(usos >= 1 && usos <= 1000)) return json({ erro: 'Vídeos: de 1 a 1000, ou "à vontade".' }, 400);
            let codigo = novoCodigo();
            while (await env.PASSES.get(`passe:${codigo}`)) codigo = novoCodigo();
            const agora = new Date().toISOString();
            const passe = {
              expira: dias === null ? SEM_VENCIMENTO : new Date(Date.now() + dias * DIA_MS).toISOString(),
              aparelhos: [], max, plano: 'cortesia', cupom: '', pagamento: '', criado: agora,
              cortesia: true, obs, usos, usados: 0, videos: [],
            };
            await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
            await env.DB.prepare('INSERT INTO cortesias (codigo, obs, criado) VALUES (?, ?, ?)').bind(codigo, obs, agora).run();
            return json({ ok: true, codigo, ...resumoCortesia(codigo, passe) });
          }
          if (rota('GET', '/admin/cortesias')) {
            if (!env.PASSES) return json({ cortesias: [] });
            const linhas = (await env.DB.prepare('SELECT codigo, obs, criado FROM cortesias ORDER BY criado DESC LIMIT 300').all()).results;
            const cortesias = [];
            for (const l of linhas) {
              const passe = await lerPasse(env, l.codigo);
              if (passe) cortesias.push({ codigo: l.codigo, ...resumoCortesia(l.codigo, passe) });
            }
            return json({ cortesias });
          }
          if (rota('POST', '/admin/cortesia/cancelar')) {
            const b = await corpo();
            const codigo = normalizarCodigo(b.codigo);
            const passe = codigo && env.PASSES ? await lerPasse(env, codigo) : null;
            if (!passe?.cortesia) return json({ erro: 'Código cortesia não encontrado.' }, 404);
            passe.cancelado = new Date().toISOString();
            await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
            return json({ ok: true, codigo });
          }
          if (rota('GET', '/admin/uso')) return json(await resumoUso(env));
          if (rota('GET', '/admin/vendas')) {
            const cupom = normCupom(url.searchParams.get('cupom'));
            const vendas = (await env.DB.prepare('SELECT pagamento, em, produto, valor, comissao_valor AS comissao, origem, estornado FROM vendas WHERE cupom = ? ORDER BY em DESC LIMIT 200').bind(cupom).all()).results;
            return json({ vendas });
          }
          // ---------- qualquer código (pago ou cortesia): achar pelo código ou pelo número do Pix ----------
          if (rota('GET', '/admin/codigo')) {
            if (!env.PASSES) return json({ erro: 'códigos não configurados' }, 503);
            const busca = String(url.searchParams.get('busca') || '').trim();
            const numPix = /^\d{1,20}$/.test(busca) ? busca : '';
            let codigo = numPix ? await env.PASSES.get(`pg:${numPix}`) : normalizarCodigo(busca);
            if (numPix && !codigo) {
              try { codigo = (await env.DB.prepare('SELECT codigo FROM renovacao WHERE pagamento = ?').bind(numPix).first())?.codigo || null; } catch { /* tabela ainda não criada */ }
            }
            if (!numPix && !codigo) return json({ erro: 'Digite o código (STRIKE-XXXXXX) ou o número do Pix.' }, 400);
            const passe = codigo ? await lerPasse(env, codigo) : null;
            if (!passe) codigo = null;
            // situação do pagamento no Mercado Pago (para ver se o estorno já entrou)
            const idPg = numPix || passe?.pagamento || '';
            let pagamento = null;
            if (idPg && env.MP_ACCESS_TOKEN) {
              const achado = await buscarPagamento(env, idPg).catch(() => null);
              if (achado) {
                await registrarEstorno(env, achado); // estorno que o aviso do Mercado Pago não trouxe: resolve agora
                pagamento = resumoPg(achado);
              }
            }
            if (!passe && !pagamento) return json({ erro: numPix ? 'Nenhum Pix nosso com esse número.' : 'Código não encontrado.' }, 404);
            return json({ ...(await resumoBusca(env, codigo, idPg)), pagamento });
          }
          if (rota('POST', '/admin/codigo/cancelar') || rota('POST', '/admin/codigo/reativar')) {
            const cancelar = url.pathname.endsWith('/cancelar');
            const b = await corpo();
            const codigo = normalizarCodigo(b.codigo);
            const passe = codigo && env.PASSES ? await lerPasse(env, codigo) : null;
            if (!passe) return json({ erro: 'Código não encontrado.' }, 404);
            if (cancelar) {
              passe.cancelado ||= new Date().toISOString();
              passe.motivo = String(b.motivo || '').trim().slice(0, 80) || passe.motivo || 'cancelado pelo dono';
              await marcarCancelado(env, codigo, passe.cancelado, passe.motivo);
            } else {
              delete passe.cancelado; delete passe.motivo;
              await desmarcarCancelado(env, codigo);
            }
            await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
            return json({ ok: true, ...resumoCodigo(codigo, passe) });
          }
          // cliente perdeu ou trocou de celular: zera os aparelhos. Quem ainda usa entra de novo sozinho
          // ao abrir o app. Validade, vídeos usados e histórico na nuvem não mudam.
          if (rota('POST', '/admin/codigo/liberar')) {
            const codigo = normalizarCodigo((await corpo()).codigo);
            const passe = codigo && env.PASSES ? await lerPasse(env, codigo) : null;
            if (!passe) return json({ erro: 'Código não encontrado.' }, 404);
            if (passe.cancelado) return json({ erro: 'Este código está cancelado.' }, 409);
            // vencido e pago também libera: quem perdeu o celular precisa de vaga para renovar
            if (passe.cortesia && Date.parse(passe.expira) < Date.now()) return json({ erro: 'Este código já venceu.' }, 409);
            if (env.DB) {
              try { await env.DB.prepare("DELETE FROM passe_uso WHERE codigo = ? AND tipo = 'ap'").bind(codigo).run(); } catch (e) { console.error('liberar no D1 falhou:', e?.message || e); }
            }
            if (passe.aparelhos.length) {
              passe.aparelhos = [];
              passe.liberacoes = (passe.liberacoes || 0) + 1;
              await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
            }
            return json({ ok: true, ...resumoCodigo(codigo, passe) });
          }
          return json({ erro: 'não encontrado' }, 404);
        }

        // ---------- painel do divulgador ----------
        if (!env.SESSAO_SEGREDO) return json({ erro: 'painel não configurado' }, 503);
        if (rota('POST', '/parceiro/entrar')) {
          const b = await corpo();
          const pedido = normCupom(b.cupom);
          const errado = 'Cupom ou senha não conferem.';
          if (!pedido || !b.senha) return json({ erro: errado }, 401);
          const p = await parceiroAtivo(env, pedido); // aceita o nome antigo do cupom
          const cupom = p?.cupom || pedido;
          // o limite curto é por conexão: quem erra de propósito não trava o login do dono do cupom
          const total = `login:${cupom}:${Math.floor(Date.now() / 3_600_000)}`;
          const chave = `${total}:${(await sha256(redeDoIp(req.headers.get('CF-Connecting-IP')))).slice(0, 16)}`;
          const tentativa = await contarTentativa(env, [chave, total], [MAX_TENTATIVAS, MAX_TENTATIVAS_CUPOM]);
          if (tentativa.bloqueado) return json({ erro: 'Muitas tentativas erradas. Espere 1 hora e tente de novo.' }, 429);
          const ok = p?.senha_hash && igual((await hashSenha(b.senha, p.senha_sal)).hash, p.senha_hash);
          if (!ok) {
            await tentativa.errou();
            return json({ erro: errado }, 401);
          }
          await tentativa.acertou();
          return json({ token: await criarToken(env.SESSAO_SEGREDO, cupom, Date.now(), p.senha_sal), cupom, nome: p.nome });
        }

        const logado = await parceiroAtivo(env, normCupom(bearer.split('.')[0]));
        const cupom = logado?.cupom;
        if (!cupom || !(await lerToken(env.SESSAO_SEGREDO, bearer, Date.now(), logado.senha_sal))) return json({ erro: 'Entre de novo com seu cupom e senha.' }, 401);

        if (rota('GET', '/parceiro/painel')) {
          const hoje = diaBR();
          const de = diaOk(url.searchParams.get('de')) ? url.searchParams.get('de') : `${hoje.slice(0, 7)}-01`;
          const ate = diaOk(url.searchParams.get('ate')) ? url.searchParams.get('ate') : hoje;
          return json(await painel(env, cupom, de <= ate ? de : ate, ate));
        }
        if (rota('POST', '/parceiro/senha')) {
          const b = await corpo();
          const p = await parceiroAtivo(env, cupom);
          // mesmo limite do login: quem tem o token mas não a senha não consegue chutar a senha atual
          const total = `senha:${cupom}:${Math.floor(Date.now() / 3_600_000)}`;
          const chave = `${total}:${(await sha256(redeDoIp(req.headers.get('CF-Connecting-IP')))).slice(0, 16)}`;
          const tentativa = await contarTentativa(env, [chave, total], [MAX_TENTATIVAS, MAX_TENTATIVAS_CUPOM]);
          if (tentativa.bloqueado) return json({ erro: 'Muitas tentativas erradas. Espere 1 hora e tente de novo.' }, 429);
          if (!igual((await hashSenha(String(b.atual || ''), p.senha_sal)).hash, p.senha_hash)) {
            await tentativa.errou();
            return json({ erro: 'A senha atual não confere.' }, 400);
          }
          await tentativa.acertou();
          if (String(b.nova || '').length < 6) return json({ erro: 'A senha nova precisa de pelo menos 6 caracteres.' }, 400);
          const h = await hashSenha(b.nova);
          // senha escolhida por ele: o dono não vê (apaga a cópia)
          await env.DB.prepare('UPDATE parceiros SET senha_hash = ?, senha_sal = ?, senha_cifrada = NULL WHERE cupom = ?').bind(h.hash, h.sal, cupom).run();
          // os outros celulares saem; este continua com o login novo
          return json({ ok: true, token: await criarToken(env.SESSAO_SEGREDO, cupom, Date.now(), h.sal) });
        }
        return json({ erro: 'não encontrado' }, 404);
      }

      // ---------- cobrança ----------
      if (!env.MP_ACCESS_TOKEN || !env.PASSES) return json({ erro: 'cobrança não configurada' }, 503);
      const auth = { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` };

      if (rota('GET', '/planos')) {
        const pedido = normCupom(url.searchParams.get('cupom'));
        const parceiro = await parceiroAtivo(env, pedido);
        return json(precos(env, parceiro?.cupom || pedido, parceiro, await catalogo(env)));
      }

      // cria a cobrança
      if (rota('POST', '/pix')) {
        const b = await corpo();
        const digitado = normCupom(b.cupom);
        const parceiro = await parceiroAtivo(env, digitado);
        const pedido = parceiro?.cupom || digitado;
        const p = precos(env, pedido, parceiro, await catalogo(env));
        // plano fora de venda (ou desconhecido): recusa, para o app não mostrar um preço e cobrar outro
        const plano = p.planos.find((x) => x.id === (b.produto || 'video'));
        if (!plano) return json({ erro: 'Este plano não está mais à venda. Escolha outra opção.', foraDeVenda: true }, 409);
        const produto = plano.id;
        const valor = plano.preco;
        // renovação: o Pix soma dias num código que já existe
        let renova = '';
        if (b.renovar && plano.dias > 0) {
          if (!env.DB) return json({ erro: 'Não dá para renovar agora.' }, 503);
          const nao = (erro, status = 409) => json({ erro, naoRenova: true }, status);
          const codigo = normalizarCodigo(b.renovar);
          if (!codigo || !aparelhoOk(b.aparelho)) return nao('Código inválido.', 400);
          const [chaveErros, erros] = await errosDeCodigo(env, req);
          if (erros >= MAX_ERROS_CODIGO) return json(MUITOS_ERROS_CODIGO, 429);
          const passe = await lerPasse(env, codigo);
          if (!passe) { await somarContador(env, chaveErros, erros); return nao('Código não encontrado.', 404); }
          const recusa = await recusaRenovacao(env, codigo, passe, plano);
          if (recusa) return nao(recusa);
          // celular de fora com o código cheio: pagaria e não conseguiria entrar
          if (!passe.aparelhos.includes(b.aparelho) && passe.aparelhos.length >= maxAparelhos(passe)) {
            return nao('Este código já está em uso em outros celulares. Peça ao suporte para liberar.');
          }
          await env.DB.prepare('SELECT 1 FROM renovacao LIMIT 1').first(); // sem a tabela, não cobra
          renova = codigo;
        }
        // de quem é a venda: cupom válido de divulgador, senão o link aberto nos últimos 30 dias
        // cupom do próprio app (0% de comissão): dá o desconto, mas a venda continua de quem trouxe a pessoa
        let quem = atribuir(parceiro ? pedido : '', b.ref);
        if (quem?.origem === 'link') {
          const dono = await parceiroAtivo(env, quem.cupom);
          quem = dono ? { ...quem, cupom: dono.cupom, casa: ehDaCasa(dono) } : null;
        } else if (quem) quem.casa = ehDaCasa(parceiro);
        if (quem?.casa) quem = (await quemTrouxe(env, b.ref)) || quem;
        const expira = new Date(Date.now() + VALIDADE_MIN * 60_000);
        // chave só do celular que gerou o Pix: sem ela, ninguém consulta este pagamento (nem pega o código)
        const chave = b64url(crypto.getRandomValues(new Uint8Array(18)));
        const r = await fetch(MP, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json', 'X-Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({
            transaction_amount: valor,
            description: `${plano.nome} - Contador Strike`,
            payment_method_id: 'pix',
            // o app não pede e-mail de ninguém; o Mercado Pago exige um, então vai o da loja
            payer: { email: env.EMAIL_PAGADOR || 'pix@contadorstrike.app' },
            date_of_expiration: expira.toISOString().replace('Z', '-00:00'),
            // o Mercado Pago avisa aqui quando o pagamento muda (registra a venda mesmo se o app fechar)
            ...(url.protocol === 'https:' ? { notification_url: `${url.origin}/mp/aviso` } : {}),
            metadata: {
              app: 'contador-strike', produto: metaDe(produto), valor: centavos(valor),
              // o código vale o que foi pago, mesmo se o dono mudar o plano depois
              dias: plano.dias, aparelhos: plano.aparelhos,
              cupom: plano.dias > 0 ? p.cupom || '' : '',
              parceiro: quem?.cupom || '', origem: quem?.origem || '',
              chave: await sha256(chave),
              ...(renova ? { renova } : {}),
            },
          }),
        });
        const pg = await r.json();
        const tx = pg?.point_of_interaction?.transaction_data;
        if (!r.ok || !tx?.qr_code) {
          console.log('erro ao criar pix', r.status, JSON.stringify(pg).slice(0, 500));
          return json({ erro: 'não foi possível gerar o Pix agora' }, 502);
        }
        return json({ id: String(pg.id), chave, valor, produto, ...(renova ? { renova } : {}), copiaECola: tx.qr_code, qrPng: tx.qr_code_base64, expiraEm: expira.toISOString() });
      }

      // consulta a situação
      const m = url.pathname.match(/^\/pix\/(\d{1,20})$/);
      if (req.method === 'GET' && m) {
        const achado = await buscarPagamento(env, m[1]);
        if (!achado) return json({ erro: 'cobrança não encontrada' }, 404);
        const { pg, meta, produto } = achado;
        // Pix novos exigem a chave de quem gerou (os antigos, de antes dela, seguem sem)
        if (meta.chave && !igual(await sha256(url.searchParams.get('k') || ''), meta.chave)) return json({ erro: 'cobrança não encontrada' }, 404);
        const pago = pg.status === 'approved';
        if (pago) await registrarVenda(env, achado);
        else await registrarEstorno(env, achado);
        // Pix antigos (antes dos planos) não têm dias no metadata: o pacote era 30 dias, 2 celulares
        const dias = Number(meta.dias) || (produto === 'pacote' ? DIAS_PACOTE : 0);
        if (!pago || !(dias > 0)) return json({ status: pg.status, pago, produto });
        // Pix antigo, de antes da chave: nada prova que quem pergunta pagou, então não entrega o código.
        // Quem comprou recupera pelo painel do dono (/admin/codigo, busca pelo número do Pix).
        if (!meta.chave) return json({ status: pg.status, pago, produto, erro: 'Este Pix é antigo. Peça o seu código ao suporte.' });

        if (meta.renova) {
          if (!env.DB) return json({ erro: 'Não deu para renovar agora.' }, 503);
          const renovado = await creditarRenovacao(env, achado);
          if (renovado) {
            const passe = await lerPasse(env, renovado);
            // o celular entra pelo /passe, com o limite de sempre: pagar não abre vaga a mais
            return json({ status: pg.status, pago, produto, codigo: renovado, expira: passe.expira, aparelhos: passe.max || MAX_APARELHOS, renovado: true });
          }
        }

        // plano com dias pago: um código por pagamento (se já foi gerado, devolve o mesmo)
        const chavePg = `pg:${pg.id}`;
        let codigo = await env.PASSES.get(chavePg);
        let passe = codigo ? await lerPasse(env, codigo) : null;
        if (!passe) {
          const novo = novoCodigo();
          codigo = novo;
          if (env.DB) {
            try {
              // a primeira consulta grava; outra ao mesmo tempo não grava e lê o código da primeira
              await env.DB.prepare('INSERT INTO codigo_pix (pagamento, codigo, criado) VALUES (?, ?, ?) ON CONFLICT (pagamento) DO NOTHING')
                .bind(String(pg.id), novo, new Date().toISOString()).run();
              codigo = (await env.DB.prepare('SELECT codigo FROM codigo_pix WHERE pagamento = ?').bind(String(pg.id)).first())?.codigo || novo;
            } catch (e) { console.error('codigo_pix falhou:', e?.message || e); }
          }
          if (codigo !== novo) passe = await lerPasse(env, codigo);
        }
        if (!passe) {
          const ap = url.searchParams.get('ap');
          passe = {
            expira: new Date(Date.now() + dias * DIA_MS).toISOString(),
            aparelhos: aparelhoOk(ap) ? [ap] : [], max: Number(meta.aparelhos) || MAX_APARELHOS,
            plano: produto, cupom: meta.cupom || '', pagamento: String(pg.id),
            criado: new Date().toISOString(),
          };
          await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
          await env.PASSES.put(chavePg, codigo);
        }
        return json({ status: pg.status, pago, produto, codigo, expira: passe.expira, aparelhos: passe.max || MAX_APARELHOS });
      }

      // ativa um código neste celular (ou só confere se ainda vale)
      if (rota('POST', '/passe')) {
        const b = await corpo();
        const codigo = normalizarCodigo(b.codigo);
        if (!codigo) return json({ erro: 'Código inválido. Ele tem o formato STRIKE-XXXXXX.' }, 400);
        if (!aparelhoOk(b.aparelho)) return json({ erro: 'aparelho inválido' }, 400);
        const errosCodigo = await errosDeCodigo(env, req);
        if (errosCodigo[1] >= MAX_ERROS_CODIGO) return json(MUITOS_ERROS_CODIGO, 429);
        const passe = await lerPasse(env, codigo);
        const erro = await conferirCodigo(env, req, codigo, passe, b.aparelho, errosCodigo);
        if (erro) return json(erro[1].vencido ? { ...erro[1], codigo } : erro[1], erro[0]);
        if (passe.mudou) { delete passe.mudou; await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe)); }
        return json(infoPasse(codigo, passe));
      }

      // gasta 1 vídeo de um código com limite (o mesmo vídeo liberado de novo não gasta)
      if (rota('POST', '/passe/usar')) {
        const b = await corpo();
        const codigo = normalizarCodigo(b.codigo);
        const video = String(b.video || '');
        if (!codigo) return json({ erro: 'Código inválido. Ele tem o formato STRIKE-XXXXXX.' }, 400);
        if (!aparelhoOk(b.aparelho) || !/^[\w-]{6,64}$/.test(video)) return json({ erro: 'dados inválidos' }, 400);
        const errosCodigo = await errosDeCodigo(env, req);
        if (errosCodigo[1] >= MAX_ERROS_CODIGO) return json(MUITOS_ERROS_CODIGO, 429);
        const passe = await lerPasse(env, codigo);
        const erro = await conferirCodigo(env, req, codigo, passe, b.aparelho, errosCodigo);
        if (erro) return json(erro[1], erro[0]);
        delete passe.mudou;
        if (passe.usos != null) {
          passe.videos ||= [];
          if (!passe.videos.includes(video)) {
            // vídeos contados antes que a lista lembrasse todos (a lista guarda os últimos VIDEOS_LEMBRADOS)
            const esquecidos = Math.max(0, (passe.usados || 0) - passe.videos.length);
            const coube = restam(passe) <= 0 ? false : await reservar(env, codigo, 'video', video, passe.usos - esquecidos, passe.videos);
            if (coube === false) {
              return json({ erro: `Este código já liberou os ${passe.usos} ${passe.usos === 1 ? 'vídeo' : 'vídeos'} dele.`, esgotado: true, ...infoPasse(codigo, passe), ativo: false }, 403);
            }
            passe.usados = (passe.usados || 0) + 1;
            passe.videos = [...passe.videos, video].slice(-VIDEOS_LEMBRADOS);
          }
        }
        await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe));
        return json({ ok: true, ...infoPasse(codigo, passe) });
      }

      // histórico na nuvem (Strike Pro): só com código válido, no celular que entrou com ele
      if (rota('POST', '/historico')) {
        if (!env.DB) return json({ erro: 'nuvem não configurada' }, 503);
        const b = await corpo();
        const codigo = normalizarCodigo(b.codigo);
        if (!codigo) return json({ erro: 'Código inválido. Ele tem o formato STRIKE-XXXXXX.' }, 400);
        if (!aparelhoOk(b.aparelho)) return json({ erro: 'aparelho inválido' }, 400);
        const envio = lerEnvioHistorico(b);
        if (!envio) return json({ erro: 'dados inválidos' }, 400);
        const errosCodigo = await errosDeCodigo(env, req);
        if (errosCodigo[1] >= MAX_ERROS_CODIGO) return json(MUITOS_ERROS_CODIGO, 429);
        const passe = await lerPasse(env, codigo);
        const erro = await conferirCodigo(env, req, codigo, passe, b.aparelho, errosCodigo);
        if (erro) return json(erro[1], erro[0]);
        if (passe.mudou) { delete passe.mudou; await env.PASSES.put(`passe:${codigo}`, JSON.stringify(passe)); }
        const [status, dados] = await sincronizarHistorico(env, codigo, b, envio);
        return json(status === 200 ? { ...infoPasse(codigo, passe), ...dados } : dados, status);
      }

      return json({ erro: 'não encontrado' }, 404);
    } catch (err) {
      console.log('falha', String(err));
      return json({ erro: 'falha no servidor' }, 500);
    }
  },
};
