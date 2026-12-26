// Regras da cobrança do vídeo da parcial que não dependem da tela (testadas em test/cobranca.test.mjs).

const reais = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',').replace(/,00$/, '')}`;

/**
 * O endereço de teste do Pix (?pix=fake ou ?pix=https://...) só vale no computador de quem
 * desenvolve ou na rede de casa (celular apontando para o PC). No site de verdade é ignorado:
 * senão qualquer um abriria com ?pix=fake e teria vídeo de graça para sempre.
 */
export function hostDeTeste(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h.endsWith('.local')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

/** Que servidor do Pix usar: o de teste guardado só em host de teste; senão o oficial. */
export function escolherPixApi(hostname, salvo, oficial) {
  return (hostDeTeste(hostname) && salvo) || oficial;
}

/** Cupom do link em maiúsculas e sem acento (XARÁ = XARA), igual ao servidor; '' se não servir. */
export function normCupom(txt) {
  const s = String(txt || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
  return /^[A-Z0-9_-]{2,20}$/.test(s) ? s : '';
}

/**
 * Link de divulgador aberto agora, guardando em `antes` até 3 links anteriores. O cupom do próprio app
 * (0% de comissão, ex.: o da notificação) não tira a venda de quem trouxe a pessoa: o servidor decide.
 */
export function novoRef(anterior, cupom, agora = Date.now()) {
  const vistos = new Set([cupom]);
  const antes = [anterior, ...(Array.isArray(anterior?.antes) ? anterior.antes : [])]
    .filter((x) => x && typeof x.cupom === 'string' && Number.isFinite(x.em) && !vistos.has(x.cupom) && vistos.add(x.cupom))
    .slice(0, 3).map((x) => ({ cupom: x.cupom, em: x.em }));
  return { cupom, em: agora, ...(antes.length ? { antes } : {}) };
}

/** Dia no horário de Brasília (AAAA-MM-DD), igual ao do servidor. */
export const diaBR = (ms = Date.now()) => new Date(ms - 3 * 3_600_000).toISOString().slice(0, 10);

/**
 * Contagem de celulares únicos: avisar o servidor agora? `marca` = último aviso aceito ("2026-12-22|1").
 * Uma vez por dia; e mais uma se no mesmo dia a pessoa passou a usar o app instalado.
 */
export function deveAvisarUso(marca, dia, instalado) {
  const [d, i] = String(marca || '').split('|');
  return d !== dia || (instalado && i !== '1');
}
/** Robô de busca ou de teste: não é celular de ninguém. */
export const ehRobo = (nav) => !!nav?.webdriver || /bot|crawl|spider|headless|lighthouse/i.test(nav?.userAgent || '');

/** O que fazer com ?pix= no endereço: 'limpar', 'salvar' (só em host de teste) ou nada (null). */
export function pedidoPixTeste(hostname, param) {
  if (param === '0') return 'limpar';
  if (!hostDeTeste(hostname)) return null;
  return param === 'fake' || /^https:\/\//.test(param || '') ? 'salvar' : null;
}

/**
 * Texto do botão de liberar, já com o preço quando a pessoa ainda precisa pagar.
 * `restam`: código com limite de vídeos (liberar gasta 1); null = sem limite ou já liberado.
 */
export function textoLiberar(precisaPagar, precoVideo, restam = null) {
  if (!precisaPagar) return restam != null ? `✓ Liberar vídeo · restam ${restam} no código` : '✓ Salvar vídeo';
  return precoVideo > 0 ? `✓ Liberar vídeo · ${reais(precoVideo)}` : '✓ Liberar vídeo';
}

// ---------- código de acesso guardado no celular (pago ou cortesia) ----------
// {codigo, expira, usos (null = vídeos à vontade), restam}

const dataCurta = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
/** Código cortesia "nunca vence" (o servidor usa 31/12/2099). */
export const nuncaVence = (expira) => new Date(expira).getUTCFullYear() >= 2099;
/** Código com número de vídeos contado (cortesia de amigo). */
export const limitado = (p) => p?.usos != null;
/** Ainda libera: dentro da validade e, se tiver limite, com vídeo sobrando. */
export const passeVale = (p, agora = Date.now()) => !!p && Date.parse(p.expira) > agora && !(limitado(p) && !(p.restam > 0));

/** Código guardado que dá para renovar (mais dias no mesmo código); '' se não há. O servidor confere. */
export const codigoRenovavel = (p) => (p?.codigo && !limitado(p) && !nuncaVence(p.expira) ? p.codigo : '');
export const DIAS_AVISO_RENOVAR = 7;
/** Faltando poucos dias, o botão de renovar aparece antes de vencer. */
export const horaDeRenovar = (p, agora = Date.now()) => !!codigoRenovavel(p) && Date.parse(p.expira) - agora < DIAS_AVISO_RENOVAR * 86_400_000;

/** O código libera o histórico completo enquanto estiver na validade (mesmo o de vídeos contados). */
export const liberaHistorico = (p, agora = Date.now()) => !!p && Date.parse(p.expira) > agora;

/** Linha da prévia para quem tem código válido. */
export function textoPasse(p, agora = Date.now()) {
  const ate = nuncaVence(p.expira) ? '' : ` até ${dataCurta(p.expira)}`;
  if (limitado(p)) return `✓ Seu código libera mais ${p.restam} ${p.restam === 1 ? 'vídeo' : 'vídeos'}${ate}.`;
  if (nuncaVence(p.expira)) return '✓ Seu código libera vídeos à vontade.';
  const d = Math.ceil((Date.parse(p.expira) - agora) / 86_400_000);
  return d <= 3
    ? `✓ Seu pacote vence em ${d} ${d === 1 ? 'dia' : 'dias'} (${dataCurta(p.expira)}).`
    : `✓ Seu pacote vale até ${dataCurta(p.expira)}.`;
}

/** Aviso na prévia para quem não tem pacote: a prévia é grátis e quanto custa o vídeo limpo. */
export function textoPreviaGratis(precos) {
  const v = Number(precos?.video);
  const p = Number(precos?.pacote);
  if (!(v > 0)) return 'Prévia grátis. O vídeo limpo, com o placar, sai depois do Pix.';
  const pacote = p > 0 ? ` ou vídeos à vontade por 30 dias (${reais(p)})` : '';
  return `Prévia grátis. O vídeo limpo, com o placar, sai por ${reais(v)}${pacote}.`;
}

/** Botão de comprar na tela da câmera, antes de gravar. */
export function textoComprar(precoPacote) {
  return precoPacote > 0 ? `⭐ Strike Pro 30 dias · vídeos e histórico · ${reais(precoPacote)}` : '⭐ Comprar o Strike Pro';
}

/** Preços guardados do último /planos (para mostrar mesmo sem internet). */
export function lerPrecos(txt) {
  try {
    const p = JSON.parse(txt || 'null');
    return p && Number(p.video) > 0 ? { video: Number(p.video), pacote: Number(p.pacote) || 0 } : null;
  } catch { return null; }
}

/** Mensagem para a pessoa mandar o código do pacote para o próprio WhatsApp. */
export function mensagemCodigo(codigo, expira, aparelhos = 0, site = 'https://contadorstrike.app') {
  const ate = new Date(expira).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const cel = aparelhos > 0 ? ` em até ${aparelhos} ${aparelhos === 1 ? 'celular' : 'celulares'}` : '';
  return [
    `Meu código do Contador Strike: ${codigo}`,
    `Vale até ${ate}${cel}.`,
    `Para usar em outro celular: abra ${site} e toque em "Tenho cupom ou código" (no Liberar vídeo da parcial ou no 📒 histórico, em Salvar na nuvem).`,
  ].join('\n');
}

/** Servidor oficial da cobrança (Pix e códigos). */
export const PIX_API = 'https://contador-strike-pix.contadorstrike.workers.dev';

/** WhatsApp do dono para quem tiver problema no pagamento (DDI 55 + DDD 11). */
export const SUPORTE_ZAP = '5511989406508';

/** Link do WhatsApp de ajuda; leva o número do Pix (nunca a chave) para o dono achar o pagamento. */
export function linkAjuda(pixId) {
  const linhas = ['Olá! Preciso de ajuda com o pagamento do vídeo no Contador Strike.'];
  if (pixId) linhas.push(`Número do Pix: ${pixId}`);
  return `https://wa.me/${SUPORTE_ZAP}?text=${encodeURIComponent(linhas.join('\n'))}`;
}

/** Link "Perdi meu código": pede os dados que o dono usa para achar a compra no Mercado Pago. */
export function linkPerdiCodigo() {
  const linhas = ['Olá! Perdi meu código do Strike Pro (Contador Strike).', 'Nome de quem pagou: ', 'Data do pagamento: ', 'Vou mandar o comprovante do Pix aqui.'];
  return `https://wa.me/${SUPORTE_ZAP}?text=${encodeURIComponent(linhas.join('\n'))}`;
}

// ---------- Pix em andamento (protege quem paga e o navegador fecha no app do banco) ----------
// Antes de mandar a pessoa ao banco, o app guarda o vídeo no celular e anota o Pix aqui.
// Ao voltar (mesmo se o navegador tiver fechado), confere o pagamento e libera.

const VALE_MS = 7 * 86_400_000; // igual ao tempo que o vídeo fica guardado

export function novoPendente(cob, videoId, produto, agora = Date.now()) {
  return {
    id: String(cob.id), chave: String(cob.chave || ''), video: videoId, produto,
    valor: Number(cob.valor) || 0, copiaECola: cob.copiaECola || '', qrPng: cob.qrPng || '',
    expiraEm: cob.expiraEm || new Date(agora + 30 * 60_000).toISOString(), criado: agora,
  };
}

export function lerPendente(txt, agora = Date.now()) {
  try {
    const p = JSON.parse(txt || 'null');
    // video: id do vídeo guardado, ou null quando o pacote foi comprado antes de gravar
    if (!p || !/^[\w-]{1,40}$/.test(String(p.id)) || !(p.video === null || (typeof p.video === 'string' && p.video))) return null;
    if (!(agora - Number(p.criado) < VALE_MS)) return null; // velho demais: o vídeo já sumiu
    return p;
  } catch { return null; }
}

/**
 * Depois de consultar o Pix guardado: 'pago' (libera), 'esperar' (ainda dá para pagar este Pix)
 * ou 'vencido' (não foi pago e não dá mais: precisa gerar outro).
 */
export function situacaoPendente(p, pago, agora = Date.now()) {
  if (pago) return 'pago';
  return agora < Date.parse(p.expiraEm) ? 'esperar' : 'vencido';
}
