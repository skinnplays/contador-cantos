// Histórico na nuvem (Strike Pro): regras puras da sincronização, testáveis em Node.
// O celular guarda uma "foto" do que já combinou com a nuvem ({assinatura: id da roda}).
// Diferença entre o histórico e a foto = o que mudou aqui (manda); o servidor devolve o que mudou lá.
import { sigOf, isRound, MAX_ROUNDS } from './history.js';

export const NUVEM_KEY = 'contador-cantos.nuvem';
export const POR_ENVIO = 200; // igual ao RODAS_POR_ENVIO do servidor
export const FOLGA_MS = 120_000; // ao começar, pede de novo os 2 últimos minutos (pedidos de 2 celulares ao mesmo tempo)

const vazio = (codigo, anterior = null) => ({ codigo, anterior, t: 0, sig: '', foto: {}, quando: 0 });

/** Estado guardado para este código. Código novo (renovou): começa do zero e leva o anterior para o servidor copiar. */
export function lerEstado(txt, codigo) {
  let e = null;
  try { e = JSON.parse(txt); } catch { /* vazio ou estragado */ }
  if (!e || typeof e !== 'object' || typeof e.codigo !== 'string' || !e.foto || typeof e.foto !== 'object') return vazio(codigo);
  if (e.codigo !== codigo) return vazio(codigo, e.anterior && !e.t ? e.anterior : e.codigo);
  return { ...vazio(codigo), ...e, t: Number(e.t) || 0, sig: String(e.sig || '') };
}

/** O que mudou neste celular desde a última vez (no máximo `max` de cada). */
export function mudancas(h, foto, max = POR_ENVIO) {
  const atual = new Map(h.rounds.map((r) => [sigOf(r.id), r]));
  const rodas = [];
  for (const [sig, r] of atual) if (foto[sig] !== r.id) rodas.push({ sig, roda: r });
  const apagadas = Object.keys(foto).filter((s) => !atual.has(s));
  return { rodas: rodas.slice(0, max), apagadas: apagadas.slice(0, max), resto: rodas.length > max || apagadas.length > max };
}

/**
 * Junta no histórico o que veio da nuvem (roda null = apagada). Devolve o mesmo objeto se nada mudou.
 * `enviado`: o eco do que este celular acabou de mandar é pulado (se a roda mudou aqui enquanto o
 * pedido ia e voltava, a versão nova não é trocada pela velha; ela vai na próxima volta).
 */
export function aplicar(h, recebidas, enviado = { rodas: [], apagadas: [] }) {
  const m = new Map(h.rounds.map((r) => [sigOf(r.id), r]));
  const eco = new Map(enviado.rodas.map((x) => [x.sig, x.roda.id]));
  const apaguei = new Set(enviado.apagadas);
  let mudou = false;
  for (const x of recebidas) {
    if (!x || typeof x.sig !== 'string') continue;
    if (x.roda ? eco.get(x.sig) === x.roda.id : apaguei.has(x.sig)) continue;
    if (!x.roda) { if (m.delete(x.sig)) mudou = true; continue; }
    if (!isRound(x.roda) || sigOf(x.roda.id) !== x.sig || m.get(x.sig)?.id === x.roda.id) continue;
    m.set(x.sig, x.roda);
    mudou = true;
  }
  if (!mudou) return h;
  return { v: 1, rounds: [...m.values()].sort((a, b) => a.at - b.at).slice(-MAX_ROUNDS) };
}

/** Estado depois de uma ida ao servidor que deu certo. */
export function avancar(est, enviado, resposta, agora = Date.now()) {
  const foto = { ...est.foto };
  for (const x of enviado.rodas) foto[x.sig] = x.roda.id;
  for (const s of enviado.apagadas) delete foto[s];
  for (const x of resposta.rodas || []) {
    if (x?.roda && isRound(x.roda) && sigOf(x.roda.id) === x.sig) foto[x.sig] = x.roda.id;
    else if (x?.sig) delete foto[x.sig];
  }
  const c = resposta.cursor || {};
  return { ...est, anterior: null, foto, t: Number(c.t) || est.t, sig: String(c.sig ?? est.sig), quando: agora };
}

/** `desde` do pedido: na 1ª volta, com folga; nas seguintes (paginando), o cursor exato. */
export const desdeDo = (est, primeira) => (primeira ? { t: Math.max(0, est.t - FOLGA_MS), sig: '' } : { t: est.t, sig: est.sig });
