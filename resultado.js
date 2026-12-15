// Link do resultado: a roda vai inteira dentro do endereço (?r=...), sem servidor.
// Quem recebe o link abre o app e vê o resultado minuto a minuto, com o convite para contar a sua.
// Só números e o nome da ave; nada pessoal.

export const SITE = 'https://contadorstrike.app/';
const MAX_NOME = 40;
const MAX_MIN = 30;

const b64url = (txt) => btoa(unescape(encodeURIComponent(txt))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const deB64url = (s) => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
const limpa = (t) => String(t ?? '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, MAX_NOME);
const contagem = (n) => (Number.isInteger(n) && n >= 0 && n <= 999 ? n : null);

/**
 * d: { ave, especie, min (duração da roda), porMinuto: [n...], dez (ou null), total, quando (ms) }
 * Devolve o texto que vai no ?r=.
 */
export function codificar(d) {
  const o = {
    v: 1, a: limpa(d.ave), e: limpa(d.especie), m: d.min,
    p: (d.porMinuto || []).slice(0, MAX_MIN), t: d.total,
    ...(d.dez != null && { z: d.dez }),
    q: Math.round((d.quando || Date.now()) / 60000), // minutos desde 1970: data e hora, curto
  };
  return b64url(JSON.stringify(o));
}

/** Lê o ?r=. Qualquer coisa estranha devolve null (o app abre normal). */
export function decodificar(txt) {
  if (typeof txt !== 'string' || txt.length > 1500 || !/^[A-Za-z0-9_-]+$/.test(txt)) return null;
  let o;
  try { o = JSON.parse(deB64url(txt)); } catch { return null; }
  if (!o || o.v !== 1 || typeof o !== 'object') return null;
  const min = Number.isInteger(o.m) && o.m >= 1 && o.m <= MAX_MIN ? o.m : null;
  const total = contagem(o.t);
  const porMinuto = Array.isArray(o.p) && o.p.length <= MAX_MIN ? o.p.map(contagem) : null;
  if (!min || total == null || !porMinuto || porMinuto.includes(null)) return null;
  const dez = o.z == null ? null : contagem(o.z);
  const quando = Number.isFinite(o.q) && o.q > 0 ? o.q * 60000 : null;
  return { ave: limpa(o.a), especie: limpa(o.e), min, porMinuto, dez, total, quando };
}

export const linkDaRoda = (d, site = SITE) => `${site}?r=${codificar(d)}`;

/** Placar no jeito do torneio: "45-62 (dez-quinze)" ou "62 cantos em 15 minutos". */
export function placarTexto(d) {
  if (d.min === 15 && d.dez != null) return `${d.dez}-${d.total} (dez-quinze)`;
  return `${d.total} ${d.total === 1 ? 'canto' : 'cantos'} em ${d.min} ${d.min === 1 ? 'minuto' : 'minutos'}`;
}
