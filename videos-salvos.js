// Vídeos da parcial guardados no celular para liberar depois (ex.: no clube sem internet).
// Ficam no IndexedDB do navegador: o vídeo limpo, os toques no +1 e o trecho escolhido.
// Nada vai para a internet. Apagados sozinhos depois de VALIDADE_DIAS.

const DB = 'contador-strike-videos';
const ST = 'videos';
export const VALIDADE_DIAS = 7;
const VALIDADE_MS = VALIDADE_DIAS * 24 * 60 * 60 * 1000;

const pedido = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

function abrir() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains(ST)) r.result.createObjectStore(ST, { keyPath: 'id' }); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function comStore(modo, fn) {
  const db = await abrir();
  try {
    const t = db.transaction(ST, modo);
    const out = await fn(t.objectStore(ST));
    await new Promise((res, rej) => { t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
    return out;
  } finally {
    db.close();
  }
}

export const novoId = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export async function salvar(v) {
  // pede ao celular para não apagar os dados do app quando faltar espaço
  try { await navigator.storage?.persist?.(); } catch { /* ok */ }
  await comStore('readwrite', (s) => pedido(s.put(v)));
}

export const obter = (id) => comStore('readonly', (s) => pedido(s.get(id)));
export const apagar = (id) => comStore('readwrite', (s) => pedido(s.delete(id)));

// Lista do mais novo para o mais antigo; apaga os vencidos.
export async function listar() {
  const todos = await comStore('readonly', (s) => pedido(s.getAll()));
  const agora = Date.now();
  const vencidos = todos.filter((v) => agora - v.criado > VALIDADE_MS);
  for (const v of vencidos) await apagar(v.id).catch(() => {});
  return todos.filter((v) => !vencidos.includes(v)).sort((a, b) => b.criado - a.criado);
}

// Quantos ainda esperam o Pix (para o aviso).
export async function pendentes() {
  try { return (await listar()).filter((v) => !v.pago).length; } catch { return 0; }
}

export async function atualizar(id, mudancas) {
  const v = await obter(id);
  if (v) await salvar({ ...v, ...mudancas });
}

export const diasRestantes = (v) => Math.max(0, Math.ceil((v.criado + VALIDADE_MS - Date.now()) / (24 * 60 * 60 * 1000)));

// Lembrete na agenda do celular (arquivo .ics): funciona sem internet, no Android e no iPhone.
export function lembreteIcs(quando, n = 1) {
  const p = (x) => String(x).padStart(2, '0');
  const local = (d) => `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}00`;
  const fim = new Date(quando.getTime() + 15 * 60_000);
  const agora = new Date();
  const utc = `${agora.getUTCFullYear()}${p(agora.getUTCMonth() + 1)}${p(agora.getUTCDate())}T${p(agora.getUTCHours())}${p(agora.getUTCMinutes())}00Z`;
  const url = 'https://contadorstrike.app/?camera=1&videos=1';
  const txt = n === 1 ? 'Você tem um vídeo da parcial para liberar.' : `Você tem ${n} vídeos da parcial para liberar.`;
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Contador Strike//PT-BR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${novoId()}@contadorstrike.app`,
    `DTSTAMP:${utc}`,
    `DTSTART:${local(quando)}`,
    `DTEND:${local(fim)}`,
    'SUMMARY:Liberar vídeos da roda (Contador Strike)',
    `DESCRIPTION:${txt} Abra o app: ${url}`,
    `URL:${url}`,
    'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY', 'DESCRIPTION:Liberar vídeos da roda (Contador Strike)', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].join('\r\n');
}

// Sugestão de horário: 13:30; se já passou, a próxima meia hora cheia daqui a pelo menos 30 min.
export function horarioSugerido(agora = new Date()) {
  const d = new Date(agora);
  const alvo = new Date(agora);
  alvo.setHours(13, 30, 0, 0);
  if (alvo.getTime() - d.getTime() >= 15 * 60_000) return alvo;
  d.setMinutes(d.getMinutes() + 30, 0, 0);
  d.setMinutes(d.getMinutes() <= 30 ? 30 : 60);
  return d;
}
