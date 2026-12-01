// Parcial com câmera: filma a ave com o placar, a logo do criatório, o nome da ave e o
// proprietário desenhados por cima do vídeo, com o som do microfone.
// Tudo acontece no celular: a câmera vai para um <canvas>, o overlay é desenhado nele e
// o canvas é gravado (MediaRecorder). Nada é enviado para a internet.
//
// Depois de gravar aparece a PRÉVIA, propositalmente ruim (borrada, com "PRÉVIA" passeando
// e o placar coberto), para não servir se alguém gravar a tela. O vídeo limpo só sai ao aprovar.
import * as L from './logic.js';

// Cobrança Pix (R$ 1 por gravação, via Mercado Pago, servidor em pix-worker/).
// Vazio = sem cobrança (fase de teste). Preencher com o endereço do servidor ao ligar.
// Teste: abrir o app com ?pix=fake simula um pagamento; ?pix=<endereço> usa outro servidor; ?pix=0 volta ao normal.
const PIX_API = '';
const PIX_KEY = 'contador-cantos.pix-api';
const pixApi = () => lerPref(PIX_KEY, '') || PIX_API;
const cobrando = () => !!pixApi();

const LOGO_KEY = 'contador-cantos.criatorio-logo';
const QUAL_KEY = 'contador-cantos.camera-qualidade';
const LENTE_KEY = 'contador-cantos.camera-lente';

// O desenho usa medidas "lógicas" (720x1280 em pé, 1280x720 deitado) ampliadas pela qualidade.
const QUALIDADES = {
  hd: { nome: 'HD', esc: 1, bitrate: 5_000_000, cam: [1280, 720] },
  fhd: { nome: 'Full HD', esc: 1.5, bitrate: 8_000_000, cam: [1920, 1080] },
  uhd: { nome: '4K', esc: 3, bitrate: 20_000_000, cam: [3840, 2160] },
};
const FIM_MS = 2500; // o vídeo continua um pouco depois do fim, mostrando o resultado
const CONTAGEM = 3; // 3, 2, 1 antes de começar

const DISPLAY = '"Anton", "Arial Black", Impact, system-ui, sans-serif';
const TEXT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const C = { brand: '#2bb39a', accent: '#f2c14e', text: '#f1f7f5', muted: '#c9dcd8', rec: '#ff3b30' };

export const cameraSupported = () => !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder
  && HTMLCanvasElement.prototype.captureStream);

const lerPref = (k, d) => { try { return localStorage.getItem(k) || d; } catch { return d; } };
const salvarPref = (k, v) => { try { localStorage.setItem(k, v); } catch { /* sem armazenamento */ } };

let api = null;
let root = null;
let q = {};
let stream = null; // vídeo + microfone
let video = null;
let canvas = null;
let ctx = null;
let raf = 0;
let recorder = null;
let chunks = [];
let descartar = false;
let phase = 'idle'; // idle | contagem | gravando | fim | previa
let contagemAte = 0;
let fimTimer = 0;
let logoImg = null;
let appLogo = null;
let semSom = false;
let previaUrl = '';
let arquivo = null;
let arquivoPronto = null; // arquivo já liberado (vídeo todo ou trecho)
let tipoArquivo = '';
let recIni = 0;
let pvDur = 0; // duração da prévia (s)
let corte = { ini: 0, fim: 0 }; // trecho escolhido (s)
let exportando = null; // preparação do trecho em andamento
let pago = null; // id do Pix pago para esta gravação (libera todas as exportações dela)
let hctx = null; // camada do placar na tela (não gravada)
let eventos = []; // momento (s no vídeo) de cada canto marcado
let sessDur = 0; // duração da parcial (s)
let offsetEv = 0;
let rafPv = 0;
let melhor = null; // melhor minuto { ini, fim, n }
// Formato do vídeo: segue o celular (em pé ou deitado) até começar a gravar, depois fica fixo.
let qual = QUALIDADES[lerPref(QUAL_KEY, 'fhd')] ? lerPref(QUAL_KEY, 'fhd') : 'fhd';
let horiz = false;
let W = 720;
let H = 1280;
let ESC = QUALIDADES[qual].esc;
// Ajustes da câmera (lente, zoom, foco, luz, lanterna): só o que o aparelho oferece aparece na tela.
let track = null;
let ajuste = null;
let aba = '';
let lentes = []; // câmeras traseiras: { id, nome }
let pode4k = false;
let trocando = false;
let geo = { x: 0, y: 0, w: W, h: H }; // onde o quadro da câmera foi desenhado (para o toque de foco)
// Zoom único, como no app de câmera: abaixo de 1× usa a grande-angular, de 1× para cima a principal.
// A grande-angular dos celulares mostra mais ou menos o dobro da principal (0,5×).
const FATOR_AMPLA = 0.5;
let zoomEf = 1; // zoom "do usuário" (0,5× a 8×), independente da lente aberta
let maxPrincipal = 4;
let congelado = null; // último quadro, mostrado enquanto a outra lente abre (evita piscar preto)

const fmt = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
const fmtAvg = (v) => (v === null ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));

function loadImg(src) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

let fontReady = null;
function loadFont() {
  fontReady ??= (async () => {
    try { const f = new FontFace('Anton', 'url(anton-latin.woff2)'); await f.load(); document.fonts.add(f); } catch { /* fonte do sistema */ }
  })();
  return fontReady;
}

function medidas(deitado) {
  horiz = deitado;
  W = deitado ? 1280 : 720;
  H = deitado ? 720 : 1280;
  ESC = QUALIDADES[qual].esc;
  if (canvas) {
    canvas.width = Math.round(W * ESC);
    canvas.height = Math.round(H * ESC);
  }
  for (const c of [q.hud, q.pvHud]) if (c) { c.width = W; c.height = H; }
  if (root) root.dataset.video = deitado ? 'deitado' : 'empe';
}

// ---------- tela ----------
function montar() {
  root = document.createElement('div');
  root.className = 'cam';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'true');
  root.setAttribute('aria-label', 'Parcial com câmera');
  root.innerHTML = `
    <div class="cam-stage"><canvas class="cam-canvas" aria-hidden="true"></canvas><canvas class="cam-hud" aria-hidden="true"></canvas></div>
    <button type="button" class="cam-close" aria-label="Fechar câmera">✕</button>
    <div class="cam-tools" hidden>
      <div class="cam-tabs" role="toolbar" aria-label="Ajustes da câmera (não aparecem no vídeo)">
        <button type="button" class="cam-tab" data-aba="lente" aria-expanded="false" hidden>Lente</button>
        <button type="button" class="cam-tab" data-aba="zoom" aria-expanded="false">1×</button>
        <button type="button" class="cam-tab" data-aba="luz" aria-expanded="false" hidden>Luz</button>
        <button type="button" class="cam-tab cam-torch" aria-pressed="false" hidden>Lanterna</button>
      </div>
      <div class="cam-painel" hidden>
        <div class="cam-painel-topo"><span class="cam-chips"></span><output class="cam-valor"></output></div>
        <input type="range" class="cam-slider">
      </div>
    </div>
    <p class="cam-msg" hidden></p>
    <div class="cam-setup">
      <div class="cam-fields">
        <input class="cam-bird" type="text" maxlength="40" placeholder="Nome da ave" aria-label="Nome da ave" enterkeyhint="done">
        <input class="cam-owner" type="text" maxlength="40" placeholder="Proprietário" aria-label="Proprietário" enterkeyhint="done">
      </div>
      <div class="cam-logo-row">
        <button type="button" class="btn ghost cam-logo">Logo do criatório</button>
        <button type="button" class="btn ghost cam-logo-del" hidden>Tirar logo</button>
        <input class="cam-file" type="file" accept="image/*" hidden>
      </div>
      <div class="cam-qual" role="radiogroup" aria-label="Qualidade do vídeo">
        <span>Qualidade</span>
        <button type="button" role="radio" data-q="hd">HD</button>
        <button type="button" role="radio" data-q="fhd">Full HD</button>
        <button type="button" role="radio" data-q="uhd" hidden>4K</button>
      </div>
      <button type="button" class="btn primary cam-rec">● Gravar</button>
    </div>
    <div class="cam-count" hidden>
      <button type="button" class="btn minus cam-minus" aria-label="−1 canto (retirar)">−1</button>
      <button type="button" class="btn plus cam-plus" aria-label="+1 canto"><span class="plus-big">+1</span> <span class="plus-sub">canto</span></button>
    </div>
    <div class="cam-previa" hidden>
      <div class="cam-pv">
        <video class="cam-pv-video" playsinline disablepictureinpicture disableremoteplayback
          controlslist="nodownload noplaybackrate noremoteplayback nofullscreen"></video>
        <canvas class="cam-pv-hud" aria-hidden="true"></canvas>
        <div class="cam-pv-cover">Placar liberado no vídeo final</div>
        <div class="cam-pv-mark" aria-hidden="true">PRÉVIA</div>
        <button type="button" class="cam-pv-replay" hidden>▶ Ver de novo</button>
      </div>
      <div class="cam-pv-ctl">
      <div class="cam-tl">
        <button type="button" class="cam-tl-play" aria-label="Tocar">▶</button>
        <input type="range" class="cam-tl-bar" min="0" step="0.1" value="0" aria-label="Posição no vídeo">
        <span class="cam-tl-tempo">0:00 / 0:00</span>
        <button type="button" class="cam-tl-som" aria-label="Som" aria-pressed="true">🔊</button>
      </div>
      <div class="cam-corte">
        <div class="row">
          <button type="button" class="btn ghost cam-ini">⇤ Início aqui</button>
          <button type="button" class="btn ghost cam-fim">Fim aqui ⇥</button>
        </div>
        <p class="cam-corte-info"></p>
        <button type="button" class="btn ghost cam-melhor" hidden></button>
        <button type="button" class="cam-todo" hidden>Usar o vídeo todo</button>
      </div>
      <p class="cam-pv-info"></p>
      <div class="cam-pix" hidden>
        <p class="cam-pix-tit">Pague <b>R$ 1</b> no Pix para liberar o vídeo</p>
        <img class="cam-pix-qr" alt="QR Code do Pix" width="200" height="200" hidden>
        <input class="cam-pix-codigo" type="text" readonly aria-label="Código Pix copia e cola">
        <button type="button" class="btn primary cam-pix-copiar">Copiar código Pix</button>
        <p class="cam-pix-st" role="status"></p>
        <button type="button" class="btn ghost cam-pix-cancelar">Cancelar</button>
      </div>
      <div class="cam-export" hidden>
        <p class="cam-export-txt"></p>
        <button type="button" class="btn ghost cam-export-cancel">Cancelar</button>
      </div>
      <div class="row cam-pv-row">
        <button type="button" class="btn ghost cam-discard">Descartar</button>
        <button type="button" class="btn primary cam-approve">Aprovar e salvar</button>
      </div>
      </div>
    </div>`;
  document.body.append(root);
  const $ = (c) => root.querySelector(c);
  q = {
    canvas: $('.cam-canvas'), stage: $('.cam-stage'), hud: $('.cam-hud'), pvHud: $('.cam-pv-hud'), melhor: $('.cam-melhor'), close: $('.cam-close'), msg: $('.cam-msg'), setup: $('.cam-setup'),
    bird: $('.cam-bird'), owner: $('.cam-owner'), logo: $('.cam-logo'), logoDel: $('.cam-logo-del'), file: $('.cam-file'),
    qual: $('.cam-qual'), rec: $('.cam-rec'), count: $('.cam-count'), plus: $('.cam-plus'), minus: $('.cam-minus'),
    previa: $('.cam-previa'), pv: $('.cam-pv'), pvVideo: $('.cam-pv-video'), pvCover: $('.cam-pv-cover'), pvInfo: $('.cam-pv-info'),
    discard: $('.cam-discard'), approve: $('.cam-approve'), pvRow: $('.cam-pv-row'), replay: $('.cam-pv-replay'),
    tl: $('.cam-tl'), tlPlay: $('.cam-tl-play'), tlBar: $('.cam-tl-bar'), tlTempo: $('.cam-tl-tempo'), tlSom: $('.cam-tl-som'),
    corte: $('.cam-corte'), marcaIni: $('.cam-ini'), marcaFim: $('.cam-fim'), corteInfo: $('.cam-corte-info'), todo: $('.cam-todo'),
    exportBox: $('.cam-export'), exportTxt: $('.cam-export-txt'), exportCancel: $('.cam-export-cancel'),
    pix: $('.cam-pix'), pixQr: $('.cam-pix-qr'), pixCodigo: $('.cam-pix-codigo'), pixCopiar: $('.cam-pix-copiar'),
    pixSt: $('.cam-pix-st'), pixCancelar: $('.cam-pix-cancelar'),
    tools: $('.cam-tools'), tabs: $('.cam-tabs'), torch: $('.cam-torch'), painel: $('.cam-painel'),
    chips: $('.cam-chips'), valor: $('.cam-valor'), slider: $('.cam-slider'),
  };
  canvas = q.canvas;
  ctx = canvas.getContext('2d');
  hctx = q.hud.getContext('2d');
  medidas(innerWidth > innerHeight);

  q.close.addEventListener('click', fechar);
  q.bird.addEventListener('input', () => api.setBird(q.bird.value));
  q.owner.addEventListener('input', () => api.setOwner(q.owner.value));
  for (const i of [q.bird, q.owner]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
  q.logo.addEventListener('click', () => q.file.click());
  q.file.addEventListener('change', escolherLogo);
  q.logoDel.addEventListener('click', () => {
    logoImg = null;
    try { localStorage.removeItem(LOGO_KEY); } catch { /* sem armazenamento */ }
    q.logoDel.hidden = true;
  });
  q.qual.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-q]');
    if (!b || phase !== 'idle' || trocando || b.dataset.q === qual) return;
    qual = b.dataset.q;
    salvarPref(QUAL_KEY, qual);
    medidas(horiz);
    atualizarQual();
    trocarVideo(track?.getSettings?.().deviceId || null); // reabre a câmera na nova resolução
    api.track(`camera-qualidade-${qual}`);
  });
  q.rec.addEventListener('click', comecarContagem);
  // pointerdown conta na hora, como no botão principal do app
  q.plus.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); if (phase === 'gravando') api.plus(); } });
  q.minus.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); if (phase === 'gravando') api.minus(); } });
  for (const b of [q.plus, q.minus]) b.addEventListener('contextmenu', (e) => e.preventDefault());
  q.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !ajuste) return;
    if (b === q.torch) { ajuste.torch = !ajuste.torch; ajuste.mexeu.add('torch'); aplicar(); atualizarAjustes(); return; }
    aba = aba === b.dataset.aba ? '' : b.dataset.aba;
    atualizarAjustes();
  });
  q.chips.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !ajuste) return;
    if (aba === 'lente') {
      const l = lentes[Number(b.dataset.v)];
      if (!l) return;
      if (l === lenteAmpla()) zoomEf = FATOR_AMPLA;
      if (l === lentePrincipal()) zoomEf = 1;
      trocarVideo(l.id);
      return;
    }
    if (aba === 'zoom') { setZoom(Number(b.dataset.v)); return; }
    if (aba === 'luz') { ajuste.luz.valor = 0; ajuste.mexeu.add('luz'); }
    aplicar();
    atualizarAjustes();
  });
  q.slider.addEventListener('input', () => {
    if (!ajuste) return;
    const v = Number(q.slider.value);
    if (aba === 'zoom') { setZoom(v); return; }
    if (aba === 'luz') { ajuste.luz.valor = v; ajuste.mexeu.add('luz'); }
    aplicar();
    atualizarAjustes();
  });
  ligarGestos();
  ligarTimeline();
  q.discard.addEventListener('click', descartarVideo);
  q.approve.addEventListener('click', aprovar);
  document.addEventListener('visibilitychange', esconderPrevia);
  window.addEventListener('blur', esconderPrevia);
  window.addEventListener('focus', mostrarPrevia);
}

function mensagem(t) {
  q.msg.hidden = !t;
  q.msg.textContent = t || '';
}

function mostrar(fase) {
  phase = fase;
  root.dataset.phase = fase;
  q.setup.hidden = fase !== 'idle';
  q.count.hidden = !(fase === 'contagem' || fase === 'gravando' || fase === 'fim');
  q.previa.hidden = fase !== 'previa';
  q.tools.hidden = fase === 'previa' || !ajuste;
  q.stage.hidden = fase === 'previa';
  q.plus.disabled = q.minus.disabled = fase !== 'gravando';
  q.rec.textContent = `● Gravar parcial de ${fmt(api.getSession().durationMin * L.MS_MIN)}`;
}

function atualizarQual() {
  for (const b of q.qual.querySelectorAll('button[data-q]')) {
    b.setAttribute('aria-checked', String(b.dataset.q === qual));
    b.disabled = trocando;
  }
  q.qual.querySelector('[data-q="uhd"]').hidden = !pode4k && qual !== 'uhd';
}

// ---------- abrir / fechar ----------
export async function openCamera(appApi) {
  if (root) return;
  api = appApi;
  // teste da cobrança: ?pix=fake (simulado), ?pix=<endereço do servidor>, ?pix=0 (volta ao normal)
  const pixParam = new URLSearchParams(location.search).get('pix');
  if (pixParam === '0') { try { localStorage.removeItem(PIX_KEY); } catch { /* ok */ } } else if (pixParam === 'fake' || /^https:\/\//.test(pixParam || '')) salvarPref(PIX_KEY, pixParam);
  montar();
  q.bird.value = api.getSession().bird;
  q.owner.value = api.getOwner();
  try { const d = localStorage.getItem(LOGO_KEY); if (d) logoImg = await loadImg(d); } catch { /* sem armazenamento */ }
  q.logoDel.hidden = !logoImg;
  appLogo = await loadImg('icon-192.png');
  loadFont();
  atualizarQual();
  mostrar('idle');
  desenhar();
  await ligarCamera();
}

// Restrições do vídeo: a lente escolhida (ou a traseira padrão) na resolução da qualidade escolhida.
function restricoes(id, comZoom) {
  const [w, h] = QUALIDADES[qual].cam;
  const v = { width: { ideal: w }, height: { ideal: h }, frameRate: { ideal: 30 } };
  if (id) v.deviceId = { exact: id }; else v.facingMode = { ideal: 'environment' };
  // zoom: true pede ao Chrome o controle de zoom da câmera; quem não entende ignora (ou recusa e tentamos sem).
  if (comZoom) v.zoom = true;
  return v;
}

async function ligarCamera() {
  mensagem('Abrindo a câmera…');
  q.rec.disabled = true;
  // Sem filtros de voz: eles cortam o canto da ave achando que é ruído.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const salva = lerPref(LENTE_KEY, '');
  const tentativas = [...(salva ? [salva] : []), null]
    .flatMap((id) => [{ video: restricoes(id, true), audio }, { video: restricoes(id, false), audio }])
    .concat([{ video: restricoes(null, false) }]);
  stream = null;
  let erro = null;
  for (const c of tentativas) {
    try {
      stream = await navigator.mediaDevices.getUserMedia(c);
      semSom = !c.audio;
      break;
    } catch (err) {
      erro = err;
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') break;
    }
  }
  if (!stream) {
    if (erro?.name === 'NotAllowedError' || erro?.name === 'SecurityError') {
      mensagem('Sem permissão para a câmera e o microfone. Libere nas configurações do navegador e tente de novo.');
      api.track('camera-negada');
    } else {
      mensagem('Não foi possível abrir a câmera deste celular.');
      api.track('camera-erro');
    }
    return;
  }
  if (!root) { pararCamera(); return; } // fechou enquanto abria
  video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  video.srcObject = new MediaStream(stream.getVideoTracks());
  try { await video.play(); } catch { /* alguns celulares tocam só depois do primeiro quadro */ }
  mensagem(semSom ? 'Microfone indisponível: o vídeo vai sair sem som.' : '');
  zoomEf = 1;
  congelado = null;
  prepararAjustes();
  await listarLentes();
  q.rec.disabled = false;
  api.track('camera-aberta');
}

// Câmeras traseiras que o navegador mostra. Os nomes só vêm depois da permissão.
function nomeLente(label, i) {
  const l = label.toLowerCase();
  // Android: "camera 0, facing back" é sempre a principal; as outras traseiras vêm sem dizer o tipo
  // (costumam ser a grande-angular ou a tele).
  const and = l.match(/camera\s*(\d+), facing back/);
  if (and) return and[1] === '0' ? 'Principal' : 'Outra lente'; // listarLentes acerta o nome
  if (/tripla|triple/.test(l)) return 'Tripla';
  if (/dupla|dual/.test(l)) return /ampla|grande|wide/.test(l) ? 'Dupla ampla' : 'Dupla';
  if (/ultra/.test(l)) return '0,5× Ultra';
  if (/tele/.test(l)) return 'Tele';
  if (/grande.?angular|wide/.test(l)) return 'Grande-angular';
  if (/tras|back|rear/.test(l) && !/\d/.test(l)) return 'Principal';
  return `Lente ${i + 1}`;
}

async function listarLentes() {
  lentes = [];
  try {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.label);
    const numero = (d) => Number(d.label.match(/camera\s*(\d+)/i)?.[1] ?? 99);
    const tras = devs.filter((d) => !/front|frontal|dianteira|user|selfie|facetime/i.test(d.label))
      .sort((a, b) => numero(a) - numero(b)); // Android: principal (camera 0) primeiro
    const usados = new Map();
    // Android com uma só lente extra: quase sempre é a grande-angular (testado num Android 10)
    const extras = tras.filter((d) => nomeLente(d.label, 0) === 'Outra lente').length;
    lentes = tras.map((d, i) => {
      let nome = nomeLente(d.label, i);
      if (nome === 'Outra lente' && extras === 1) nome = 'Grande-angular';
      const n = (usados.get(nome) || 0) + 1;
      usados.set(nome, n);
      if (n > 1) nome = `${nome} ${n}`;
      return { id: d.deviceId, nome, ampla: /^(Grande-angular|0,5× Ultra)$/.test(nome) };
    });
  } catch { /* sem lista de câmeras */ }
  atualizarAjustes();
  // O Chrome pode abrir uma lente secundária: começa na principal (sempre, quando o zoom é único).
  const principal = lentePrincipal();
  if (principal && principal.id !== idAtual() && (lenteAmpla() || !lerPref(LENTE_KEY, ''))) {
    zoomEf = 1;
    await trocarVideo(principal.id);
  }
}

const idAtual = () => track?.getSettings?.().deviceId;
const lentePrincipal = () => lentes.find((l) => l.nome === 'Principal');
const lenteAmpla = () => lentes.find((l) => l.ampla);
// zoom único só quando há principal + grande-angular e uma das duas está aberta (a tele fica de fora)
const unificado = () => !!(lentePrincipal() && lenteAmpla() && [lentePrincipal().id, lenteAmpla().id].includes(idAtual()));
const naAmpla = () => unificado() && idAtual() === lenteAmpla().id;

// Troca a câmera (lente ou resolução). Funciona também gravando: o vídeo gravado é o canvas,
// então só a imagem de dentro muda; o som e o placar continuam.
async function trocarVideo(id) {
  if (trocando || !stream) return;
  trocando = true;
  atualizarQual();
  const abaAntes = aba;
  // guarda o último quadro para mostrar enquanto a outra câmera abre
  if (video?.readyState >= 2 && video.videoWidth) {
    congelado = document.createElement('canvas');
    congelado.width = video.videoWidth;
    congelado.height = video.videoHeight;
    congelado.getContext('2d').drawImage(video, 0, 0);
  }
  // muitos celulares não abrem duas câmeras ao mesmo tempo: fecha a atual antes
  for (const t of stream.getVideoTracks()) { t.stop(); stream.removeTrack(t); }
  let novo = null;
  for (const v of [restricoes(id, true), restricoes(id, false)]) {
    try { novo = await navigator.mediaDevices.getUserMedia({ video: v }); break; } catch { /* tenta a próxima */ }
  }
  if (!novo && id) {
    try { novo = await navigator.mediaDevices.getUserMedia({ video: restricoes(null, false) }); } catch { /* nada */ }
    mensagem('Essa câmera não abriu no navegador; voltei para a principal.');
    setTimeout(() => mensagem(''), 3000);
  }
  if (!root || !stream) { novo?.getTracks().forEach((t) => t.stop()); trocando = false; return; }
  if (!novo) { mensagem('Não foi possível reabrir a câmera.'); trocando = false; atualizarQual(); return; }
  const t = novo.getVideoTracks()[0];
  stream.addTrack(t);
  video.srcObject = new MediaStream([t]);
  try { await video.play(); } catch { /* toca no próximo quadro */ }
  const usado = t.getSettings?.().deviceId;
  if (usado) salvarPref(LENTE_KEY, usado);
  trocando = false;
  prepararAjustes();
  aba = abaAntes === 'luz' && !ajuste.luz ? '' : abaAntes; // o painel aberto continua aberto
  setZoom(zoomEf); // aplica o zoom na lente nova (e troca de novo se o dedo já passou de 1×)
  atualizarQual();
  api.track('camera-trocou');
}

function pararCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  track = null;
  ajuste = null;
  aba = '';
  if (q.tools) q.tools.hidden = true;
  if (video) { video.srcObject = null; video = null; }
}

function fechar() {
  if (phase === 'contagem' || phase === 'gravando' || phase === 'fim') {
    if (!confirm('Parar a gravação e descartar o vídeo?')) return;
    descartar = true;
    if (recorder?.state === 'recording') recorder.stop();
    api.renew();
  }
  clearTimeout(fimTimer);
  cancelAnimationFrame(raf);
  pararCamera();
  limparPrevia();
  document.removeEventListener('visibilitychange', esconderPrevia);
  window.removeEventListener('blur', esconderPrevia);
  window.removeEventListener('focus', mostrarPrevia);
  api.setQuiet(false);
  root.remove();
  root = null;
  phase = 'idle';
  api.onClose?.();
}

// ---------- logo ----------
async function escolherLogo() {
  const f = q.file.files?.[0];
  q.file.value = '';
  if (!f) return;
  const url = URL.createObjectURL(f);
  const img = await loadImg(url);
  URL.revokeObjectURL(url);
  if (!img) { mensagem('Não deu para abrir essa imagem.'); return; }
  // guarda pequena (256 px), recortada em quadrado, para caber no celular
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const k = Math.max(S / img.width, S / img.height);
  const w = img.width * k;
  const h = img.height * k;
  c.getContext('2d').drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
  const data = c.toDataURL('image/png');
  logoImg = await loadImg(data);
  try { localStorage.setItem(LOGO_KEY, data); } catch { /* sem espaço: vale só agora */ }
  q.logoDel.hidden = false;
  mensagem('');
  api.track('camera-logo');
}

// ---------- desenho (o que aparece na tela é exatamente o que é gravado) ----------
function rr(x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h);
}

function cabe(text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t}…`;
}

// Posição de cada parte do overlay. Em pé: tudo empilhado embaixo. Deitado: identificação à
// esquerda e placar à direita, numa faixa só embaixo (a ave fica livre no resto da imagem).
function layout() {
  if (!horiz) {
    const py = H - 330;
    return {
      grad: H - 640, chip: { y: H - 560, h: 50, f: 26 },
      id: { y: H - 490, R: 64, nf: 54, ny: 62, lf: 29, ly: 108, dir: W - 36 },
      placar: { x: 36, y: py, w: W - 72, h: 190, gap: 14, lf: 24, ly: 44, vf: [104, 84], vb: 30 },
      marca: { y: py + 190 + 22, s: 40, f: [23, 21] }, conta: 320,
    };
  }
  const pw = 540;
  const px = W - 36 - pw;
  return {
    grad: H - 340, chip: { y: H - 300, h: 44, f: 22 },
    id: { y: H - 236, R: 54, nf: 46, ny: 52, lf: 24, ly: 90, dir: px - 24 },
    placar: { x: px, y: H - 216, w: pw, h: 156, gap: 12, lf: 19, ly: 36, vf: [84, 68], vb: 24 },
    marca: { y: H - 50, s: 34, f: [20, 18] }, conta: 240,
  };
}

// O vídeo é gravado LIMPO (só a câmera). O placar vai numa camada por cima, só na tela;
// no vídeo final ele é desenhado na exportação, contando a partir do trecho escolhido.
function desenhar() {
  raf = requestAnimationFrame(desenhar);
  const now = Date.now();
  const s = api.getSession();
  // antes de gravar, o formato acompanha o celular (em pé ou deitado)
  if (phase === 'idle' && (innerWidth > innerHeight) !== horiz) medidas(innerWidth > innerHeight);

  ctx.setTransform(ESC, 0, 0, ESC, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  if (!(trocando && congelado) && video && video.readyState >= 2 && video.videoWidth) {
    // zoom digital (recorte do quadro) quando o aparelho não oferece zoom de verdade
    const zd = ajuste && !ajuste.zoom.hw ? ajuste.zoom.valor : 1;
    const k = Math.max(W / video.videoWidth, H / video.videoHeight) * zd;
    const w = video.videoWidth * k;
    const h = video.videoHeight * k;
    geo = { x: (W - w) / 2, y: (H - h) / 2, w, h };
    ctx.drawImage(video, geo.x, geo.y, w, h);
    if (!trocando) congelado = null;
  } else if (congelado) ctx.drawImage(congelado, geo.x, geo.y, geo.w, geo.h);

  // camada da tela (não gravada)
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, W, H);
  desenharOverlay(hctx, estadoAoVivo(s, now));

  // 3, 2, 1
  if (phase === 'contagem') {
    const falta = Math.ceil((contagemAte - now) / 1000);
    if (falta <= 0) iniciarGravacao();
    else {
      const P = layout();
      hctx.fillStyle = 'rgba(0,0,0,.35)';
      hctx.fillRect(0, 0, W, H);
      hctx.textAlign = 'center';
      hctx.fillStyle = '#fff';
      hctx.font = `${P.conta}px ${DISPLAY}`;
      hctx.fillText(String(falta), W / 2, H / 2 + P.conta * 0.34);
      hctx.textAlign = 'left';
    }
  }

  if (phase === 'gravando' && s.finished) {
    mostrar('fim');
    fimTimer = setTimeout(() => { if (recorder?.state === 'recording') recorder.stop(); }, FIM_MS);
  }
}

// Placar ao vivo, a partir da sessão do app.
function estadoAoVivo(s, now) {
  const dur = s.durationMin * L.MS_MIN;
  const st = L.stats(s, now);
  let chip = `PARCIAL ${fmt(dur)}`;
  let cor = C.brand;
  if (phase === 'gravando') { chip = `● GRAVANDO · PARCIAL ${fmt(dur)}`; cor = C.rec; }
  if (phase === 'fim' || s.finished) { chip = 'RESULTADO FINAL'; cor = C.accent; }
  return {
    chip, cor, cantos: st.total, media: st.avg,
    tempoRotulo: s.finished ? 'PARCIAL' : 'TEMPO',
    tempo: s.finished ? fmt(dur) : fmt(dur - L.elapsedMs(s, now)),
  };
}

// Placar do trecho escolhido, no instante t (s) do vídeo gravado: o tempo começa cheio
// no início do trecho e conta para baixo; os cantos começam do zero ali.
function estadoTrecho(t, ini, fim, final = false) {
  const D = fim - ini;
  const tau = Math.min(Math.max(t - ini, 0), D);
  const acabou = final || t >= fim - 0.02;
  const n = eventos.filter((e) => e >= ini && e < (acabou ? fim : ini + tau)).length;
  let media = null;
  if (acabou) media = D > 0 ? n / (D / 60) : null;
  else if (tau > 0 || n > 0) media = n / (Math.max(tau * 1000, L.MIN_DIVISOR_MS) / L.MS_MIN);
  return {
    chip: acabou ? 'RESULTADO FINAL' : `● PARCIAL ${fmtS(D)}`,
    cor: acabou ? C.accent : C.rec,
    cantos: n, media,
    tempoRotulo: acabou ? 'PARCIAL' : 'TEMPO',
    tempo: acabou ? fmtS(D) : fmt((D - tau) * 1000),
  };
}

// Desenha o placar inteiro (situação, identificação, placar, marca) no contexto c,
// em medidas lógicas W x H (quem chama ajusta a escala).
function desenharOverlay(c, e) {
  const antes = ctx;
  ctx = c; // rr() e cabe() usam ctx
  try {
    const P = layout();
    const g = c.createLinearGradient(0, P.grad, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(0.3, 'rgba(0,0,0,.45)');
    g.addColorStop(1, 'rgba(0,0,0,.85)');
    c.fillStyle = g;
    c.fillRect(0, P.grad, W, H - P.grad);
    c.textBaseline = 'alphabetic';

    // situação: parcial / gravando / resultado
    c.font = `800 ${P.chip.f}px ${TEXT}`;
    const cw = c.measureText(e.chip).width + 40;
    rr(36, P.chip.y, cw, P.chip.h, P.chip.h / 2);
    c.fillStyle = e.cor;
    c.fill();
    c.fillStyle = e.cor === C.accent ? '#2b1d00' : '#fff';
    c.fillText(e.chip, 56, P.chip.y + P.chip.h * 0.7);

    // logo do criatório, ave, espécie e proprietário
    const { y: iy, R } = P.id;
    let x = 36;
    if (logoImg) {
      const cx = 36 + R;
      const cy = iy + R;
      c.save();
      c.beginPath();
      c.arc(cx, cy, R, 0, Math.PI * 2);
      c.fillStyle = '#fff';
      c.fill();
      c.clip();
      c.drawImage(logoImg, cx - R, cy - R, R * 2, R * 2);
      c.restore();
      c.lineWidth = 4;
      c.strokeStyle = C.brand;
      c.beginPath();
      c.arc(cx, cy, R, 0, Math.PI * 2);
      c.stroke();
      x = 36 + R * 2 + 22;
    }
    const maxW = P.id.dir - x;
    c.fillStyle = C.text;
    c.font = `bold ${P.id.nf}px ${TEXT}`;
    c.fillText(cabe(api.getSession().bird.trim() || 'Nome da ave', maxW), x, iy + P.id.ny);
    c.font = `600 ${P.id.lf}px ${TEXT}`;
    c.fillStyle = C.muted;
    const owner = api.getOwner().trim();
    const linha2 = [api.getSpecies(), owner && `Proprietário: ${owner}`].filter(Boolean).join(' · ');
    if (linha2) c.fillText(cabe(linha2, maxW), x, iy + P.id.ly);

    // placar
    const boxes = [
      ['CANTOS', String(e.cantos), C.accent],
      [e.tempoRotulo, e.tempo, C.text],
      ['MÉDIA/MIN', fmtAvg(e.media), C.text],
    ];
    const pl = P.placar;
    const bw = (pl.w - pl.gap * 2) / 3;
    boxes.forEach(([label, value, corV], i) => {
      const bx = pl.x + i * (bw + pl.gap);
      rr(bx, pl.y, bw, pl.h, 22);
      c.fillStyle = 'rgba(11,31,29,.82)';
      c.fill();
      c.lineWidth = 3;
      c.strokeStyle = i === 0 ? C.accent : 'rgba(43,179,154,.8)';
      c.stroke();
      c.textAlign = 'center';
      c.fillStyle = C.muted;
      c.font = `700 ${pl.lf}px ${TEXT}`;
      c.fillText(label, bx + bw / 2, pl.y + pl.ly);
      c.fillStyle = corV;
      c.font = `${pl.vf[i === 0 ? 0 : 1]}px ${DISPLAY}`;
      c.fillText(value, bx + bw / 2, pl.y + pl.h - pl.vb);
      c.textAlign = 'left';
    });

    // marca do app, discreta, na última linha
    const m = P.marca;
    const base = m.y + m.s * 0.72;
    if (appLogo) c.drawImage(appLogo, 36, m.y, m.s, m.s);
    c.fillStyle = C.text;
    c.font = `700 ${m.f[0]}px ${TEXT}`;
    c.fillText('Contador Strike', 36 + m.s + 10, base);
    c.fillStyle = C.muted;
    c.font = `500 ${m.f[1]}px ${TEXT}`;
    c.textAlign = 'right';
    c.fillText('contadorstrike.app', W - 36, base);
    c.textAlign = 'left';
  } finally {
    ctx = antes;
  }
}

// ---------- ajustes da câmera ----------
const faixa = (c) => !!c && Number.isFinite(c.min) && Number.isFinite(c.max) && c.max > c.min;
const limitar = (v, a) => Math.min(a.max, Math.max(a.min, v));
const num = (v, d = 1) => v.toLocaleString('pt-BR', { minimumFractionDigits: d, maximumFractionDigits: d });

function prepararAjustes() {
  track = stream?.getVideoTracks()[0] || null;
  let caps = {};
  let st = {};
  try { caps = track?.getCapabilities?.() || {}; st = track?.getSettings?.() || {}; } catch { /* sem ajustes */ }
  pode4k = Math.max(caps.width?.max || 0, caps.height?.max || 0) >= 3840;
  const z = caps.zoom;
  const zoom = faixa(z)
    ? { hw: true, min: z.min, max: Math.min(z.max, 10), step: z.step || 0.1, valor: st.zoom ?? z.min }
    : { hw: false, min: 1, max: 4, step: 0.1, valor: 1 }; // zoom digital: recorta o quadro
  const modos = caps.focusMode || [];
  const ec = caps.exposureCompensation;
  ajuste = {
    zoom,
    // foco por toque na imagem: o foco automático passa a mirar o ponto tocado
    focoModo: modos.includes('continuous') ? 'continuous' : modos.includes('single-shot') ? 'single-shot' : null,
    luz: faixa(ec) ? { min: ec.min, max: ec.max, step: ec.step || 0.1, valor: st.exposureCompensation ?? 0 } : null,
    torch: caps.torch ? false : null,
    ponto: null,
    mexeu: new Set(),
  };
  if (!lentes.length || idAtual() === lentePrincipal()?.id) maxPrincipal = zoom.max;
  aba = '';
  atualizarAjustes();
  atualizarQual();
  q.tools.hidden = phase === 'previa';
}

// Manda só o que o usuário mexeu, tudo junto: assim um ajuste não desfaz o outro.
function estado(comPonto = true) {
  const c = {};
  const m = ajuste.mexeu;
  if (m.has('zoom') && ajuste.zoom.hw) c.zoom = ajuste.zoom.valor;
  if (m.has('foco') && ajuste.focoModo) c.focusMode = ajuste.focoModo;
  if (m.has('luz') && ajuste.luz) c.exposureCompensation = ajuste.luz.valor;
  if (m.has('torch') && ajuste.torch !== null) c.torch = ajuste.torch;
  if (comPonto && ajuste.ponto) c.pointsOfInterest = [ajuste.ponto];
  return c;
}

let aplicando = false;
let sujo = false;
async function aplicar() {
  sujo = true;
  if (aplicando) return;
  aplicando = true;
  // o slider dispara muitas vezes: aplica o valor mais recente quando a câmera termina o anterior
  while (sujo && track && ajuste) {
    sujo = false;
    const t = track;
    // Se o aparelho não aceitar focar num ponto, o primeiro conjunto é ignorado inteiro
    // e vale o segundo (o mesmo, sem o ponto): o foco automático refaz o foco.
    const conjuntos = ajuste.ponto ? [estado(), estado(false)] : [estado()];
    try { await t.applyConstraints({ advanced: conjuntos }); } catch { /* o aparelho recusou esse valor */ }
  }
  aplicando = false;
}

// Faixa do zoom que o usuário vê: com zoom único vai de 0,5× até o máximo da principal.
function faixaZoom() {
  if (!unificado()) return ajuste.zoom;
  return { min: FATOR_AMPLA, max: maxPrincipal, step: 0.1 };
}

function setZoom(v) {
  if (!ajuste) return;
  const f = faixaZoom();
  zoomEf = limitar(Math.round(limitar(v, f) / f.step) * f.step, f);
  if (unificado()) {
    // passou de 1×: troca de lente (a troca chama setZoom de novo com a lente nova)
    const quer = zoomEf < 1 ? lenteAmpla() : lentePrincipal();
    if (quer.id !== idAtual()) { atualizarAjustes(); trocarVideo(quer.id); return; }
  }
  const z = ajuste.zoom;
  z.valor = limitar(naAmpla() ? zoomEf / FATOR_AMPLA : zoomEf, z);
  if (z.hw) { ajuste.mexeu.add('zoom'); aplicar(); }
  atualizarAjustes();
}

const fmtX = (v) => `${num(v, Math.abs(v - Math.round(v)) < 0.05 ? 0 : 1)}×`;

function atualizarAjustes() {
  if (!ajuste || !q.tabs) return;
  const tab = (n) => q.tabs.querySelector(`[data-aba="${n}"]`);
  // com zoom único, o botão Lente só aparece se houver outras lentes além das duas (ex.: tele)
  tab('lente').hidden = lentes.length < 2 || (lentes.length === 2 && !!lenteAmpla() && !!lentePrincipal());
  tab('zoom').textContent = fmtX(zoomEf);
  tab('luz').hidden = !ajuste.luz;
  q.torch.hidden = ajuste.torch === null;
  q.torch.setAttribute('aria-pressed', String(!!ajuste.torch));
  for (const b of q.tabs.querySelectorAll('[data-aba]')) b.setAttribute('aria-expanded', String(b.dataset.aba === aba));
  q.painel.hidden = !aba;
  if (!aba) return;
  const z = faixaZoom();
  let chips;
  if (aba === 'lente') {
    chips = lentes.map((l, i) => [l.nome, i, l.id === idAtual()]);
  } else if (aba === 'zoom') {
    chips = [z.min < 1 ? z.min : null, 1, 2, 3, 5].filter((v) => v !== null && v >= z.min && v <= z.max).slice(0, 5)
      .map((v) => [fmtX(v), v, Math.abs(zoomEf - v) < 0.05]);
  } else chips = [['Normal', 0, ajuste.luz.valor === 0]];
  const html = chips.map(([t, v, on]) => `<button type="button" class="cam-chip" data-v="${v}" aria-pressed="${on}"${trocando ? ' disabled' : ''}>${t}</button>`).join('');
  if (q.chips.innerHTML !== html) q.chips.innerHTML = html;
  q.chips.classList.toggle('lentes', aba === 'lente');
  q.slider.hidden = aba === 'lente';
  if (aba === 'lente') { q.valor.textContent = ''; return; }
  const cfg = aba === 'zoom' ? z : ajuste.luz;
  q.slider.min = cfg.min;
  q.slider.max = cfg.max;
  q.slider.step = cfg.step;
  q.slider.value = aba === 'zoom' ? zoomEf : cfg.valor;
  q.slider.setAttribute('aria-label', aba === 'zoom' ? 'Zoom' : 'Luz (exposição)');
  q.valor.textContent = aba === 'zoom' ? `${num(zoomEf)}×` : `${ajuste.luz.valor > 0 ? '+' : ''}${num(ajuste.luz.valor)}`;
}

// Pinça com dois dedos = zoom. Toque rápido = focar naquele ponto (onde o aparelho deixa).
function ligarGestos() {
  const dedos = new Map();
  let pinca = null;
  let toque = null;
  const dist = () => { const [a, b] = [...dedos.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  q.hud.addEventListener('pointerdown', (e) => {
    if (!ajuste) return;
    dedos.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { q.hud.setPointerCapture(e.pointerId); } catch { /* ok */ }
    if (dedos.size === 2) { pinca = { d: dist(), z: zoomEf }; toque = null; }
    if (dedos.size === 1) toque = { x: e.clientX, y: e.clientY, t: Date.now() };
  });
  q.hud.addEventListener('pointermove', (e) => {
    if (!dedos.has(e.pointerId)) return;
    dedos.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinca && dedos.size === 2 && ajuste) setZoom(pinca.z * (dist() / pinca.d));
  });
  const soltar = (e) => {
    if (!dedos.has(e.pointerId)) return;
    dedos.delete(e.pointerId);
    if (e.type === 'pointerup' && toque && !pinca && dedos.size === 0
      && Math.hypot(e.clientX - toque.x, e.clientY - toque.y) < 12 && Date.now() - toque.t < 400) focarEm(e.clientX, e.clientY);
    if (dedos.size < 2) pinca = null;
    if (dedos.size === 0) toque = null;
  };
  q.hud.addEventListener('pointerup', soltar);
  q.hud.addEventListener('pointercancel', soltar);
}

function focarEm(cx, cy) {
  if (!ajuste) return;
  aba = ''; // tocar na imagem também fecha o painel aberto
  // tela -> canvas (object-fit: contain) -> quadro da câmera (0 a 1)
  const r = canvas.getBoundingClientRect();
  const s = Math.min(r.width / W, r.height / H);
  const lx = (cx - r.left - (r.width - W * s) / 2) / s;
  const ly = (cy - r.top - (r.height - H * s) / 2) / s;
  ajuste.ponto = { x: Math.min(1, Math.max(0, (lx - geo.x) / geo.w)), y: Math.min(1, Math.max(0, (ly - geo.y) / geo.h)) };
  ajuste.mexeu.add('foco');
  aplicar();
  atualizarAjustes();
  const rb = root.getBoundingClientRect();
  const anel = document.createElement('div');
  anel.className = 'cam-foco-anel';
  anel.style.left = `${cx - rb.left}px`;
  anel.style.top = `${cy - rb.top}px`;
  root.append(anel);
  setTimeout(() => anel.remove(), 900);
}

// ---------- gravação ----------
function tipoVideo() {
  const tipos = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus', 'video/webm'];
  return tipos.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function comecarContagem() {
  if (!stream || trocando) return;
  if (L.hasStarted(api.getSession())) api.renew();
  api.setQuiet(true); // o clique do +1 não entra no som do vídeo
  contagemAte = Date.now() + CONTAGEM * 1000;
  mostrar('contagem');
  api.track(`camera-gravar-${qual}-${horiz ? 'deitado' : 'empe'}`);
}

function iniciarGravacao() {
  const out = canvas.captureStream(30);
  for (const t of stream.getAudioTracks()) out.addTrack(t);
  const tipo = tipoVideo();
  try {
    recorder = new MediaRecorder(out, { ...(tipo && { mimeType: tipo }), videoBitsPerSecond: QUALIDADES[qual].bitrate, audioBitsPerSecond: 128_000 });
  } catch {
    recorder = new MediaRecorder(out);
  }
  chunks = [];
  descartar = false;
  recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  recorder.onstop = gravacaoParou;
  recorder.start(1000);
  recIni = performance.now();
  api.start();
  offsetEv = (performance.now() - recIni) / 1000;
  mostrar('gravando');
}

function gravacaoParou() {
  api.setQuiet(false);
  if (descartar || !root) { chunks = []; return; }
  const tipo = recorder.mimeType || chunks[0]?.type || 'video/webm';
  const blob = new Blob(chunks, { type: tipo });
  chunks = [];
  tipoArquivo = tipo;
  arquivo = new File([blob], `${nomeBase()}.${extensao(tipo)}`, { type: tipo.split(';')[0] });
  arquivoPronto = null;
  const durRec = (performance.now() - recIni) / 1000;
  const sess = api.getSession();
  sessDur = sess.durationMin * 60;
  eventos = sess.events.map((ms) => ms / 1000 + offsetEv);
  pararCamera();
  cancelAnimationFrame(raf);
  // a faixa vermelha cobre exatamente o placar, no formato em que o vídeo foi gravado
  const pl = layout().placar;
  const pct = (v, t) => `${(v / t) * 100}%`;
  Object.assign(q.pvCover.style, { left: pct(pl.x, W), top: pct(pl.y, H), width: pct(pl.w, W), height: pct(pl.h, H) });
  q.pv.classList.toggle('deitado', horiz);
  previaUrl = URL.createObjectURL(blob);
  q.pvVideo.src = previaUrl;
  q.pvVideo.muted = false;
  const mb = Math.max(1, Math.round(blob.size / 1e6));
  pago = null; // cada gravação nova é uma cobrança nova
  q.pvInfo.textContent = cobrando()
    ? `Gostou? Escolha o trecho e pague R$ 1 no Pix para liberar o vídeo limpo (vale para todos os trechos desta gravação).`
    : `Fase de teste: aprovar libera o vídeo limpo sem cobrança (${mb} MB).`;
  q.discard.textContent = 'Descartar';
  pvDur = durRec;
  corte = { ini: 0, fim: fimPadrao() };
  melhor = melhorMinuto();
  mostrarExportando(false);
  mostrar('previa');
  atualizarTimeline();
  cancelAnimationFrame(rafPv);
  loopPrevia();
  duracaoReal(durRec).then((d) => {
    if (!previaUrl) return;
    pvDur = d;
    corte = { ini: 0, fim: fimPadrao() };
    melhor = melhorMinuto();
    atualizarTimeline();
    q.pvVideo.currentTime = 0;
    q.pvVideo.play().catch(() => {}); // toca uma vez só
  });
  api.track('camera-previa');
}

const extensao = (tipo) => (tipo.includes('mp4') ? 'mp4' : 'webm');
function nomeBase() {
  const ave = (api.getSession().bird.trim() || 'ave').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').toLowerCase() || 'ave';
  return `contador-strike-parcial-${ave}`;
}

function esperar(el, ev, ms = 4000) {
  return new Promise((res) => {
    const t = setTimeout(() => { el.removeEventListener(ev, ok); res(false); }, ms);
    function ok() { clearTimeout(t); el.removeEventListener(ev, ok); res(true); }
    el.addEventListener(ev, ok);
  });
}

// O Chrome às vezes não grava a duração no arquivo (fica "infinita"): força o cálculo
// pulando para o fim; se não der, usa o tempo medido na gravação.
async function duracaoReal(medida) {
  const v = q.pvVideo;
  if (v.readyState < 1) await esperar(v, 'loadedmetadata');
  if (!Number.isFinite(v.duration)) {
    v.currentTime = 1e101;
    await esperar(v, 'durationchange', 3000);
  }
  return Number.isFinite(v.duration) && v.duration > 0 ? v.duration : medida;
}

// ---------- prévia: linha do tempo e trecho ----------
const fmtS = (s) => { const t = Math.max(0, Math.round(s)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
// a parcial inteira vai até o fim do tempo (sem os segundinhos extras do fim da gravação)
const fimPadrao = () => Math.min(sessDur || pvDur, pvDur);
const trechoInteiro = () => corte.ini <= 0.25 && corte.fim >= fimPadrao() - 0.25;
const contar = (a, b) => eventos.filter((e) => e >= a && e < b).length;

// O minuto em que a ave mais cantou (só quando a parcial passa de 1 minuto).
function melhorMinuto() {
  const limite = fimPadrao();
  if (limite < 70) return null;
  let m = null;
  for (let a = 0; a + 60 <= limite + 0.001; a += 0.5) {
    const n = contar(a, a + 60);
    if (!m || n > m.n) m = { ini: a, fim: a + 60, n };
  }
  return m && m.n > 0 ? m : null;
}

// Na prévia, o placar já mostra o trecho: o tempo começa cheio no início marcado.
function loopPrevia() {
  rafPv = requestAnimationFrame(loopPrevia);
  if (!q.pvHud || q.previa.hidden) return;
  const c = q.pvHud.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, W, H);
  desenharOverlay(c, estadoTrecho(q.pvVideo.currentTime || 0, corte.ini, corte.fim));
}

function atualizarTimeline() {
  const v = q.pvVideo;
  const agora = Number.isFinite(v.currentTime) ? Math.min(v.currentTime, pvDur) : 0;
  q.tlBar.max = String(pvDur || 0);
  if (!arrastando) q.tlBar.value = String(agora);
  const a = pvDur ? (corte.ini / pvDur) * 100 : 0;
  const b = pvDur ? (corte.fim / pvDur) * 100 : 100;
  q.tlBar.style.background = `linear-gradient(to right, rgba(255,255,255,.18) ${a}%, var(--accent) ${a}%, var(--accent) ${b}%, rgba(255,255,255,.18) ${b}%)`;
  q.tlTempo.textContent = `${fmtS(agora)} / ${fmtS(pvDur)}`;
  const tocando = !v.paused && !v.ended;
  q.tlPlay.textContent = tocando ? '❚❚' : '▶';
  q.tlPlay.setAttribute('aria-label', tocando ? 'Pausar' : 'Tocar');
  q.tlSom.textContent = v.muted ? '🔇' : '🔊';
  q.tlSom.setAttribute('aria-pressed', String(!v.muted));
  const dur = corte.fim - corte.ini;
  const n = contar(corte.ini, corte.fim);
  const resumo = `${n} ${n === 1 ? 'canto' : 'cantos'} · ${fmtAvg(dur > 0 ? n / (dur / 60) : null)}/min`;
  q.corteInfo.textContent = trechoInteiro()
    ? `Parcial inteira (${fmtS(dur)}): ${resumo}. Para usar só um pedaço, pare no ponto e marque o início e o fim.`
    : `Trecho ${fmtS(corte.ini)} a ${fmtS(corte.fim)} (${fmtS(dur)}): ${resumo}`;
  q.todo.hidden = trechoInteiro();
  const mesmo = melhor && Math.abs(corte.ini - melhor.ini) < 0.3 && Math.abs(corte.fim - melhor.fim) < 0.3;
  q.melhor.hidden = !melhor || mesmo;
  if (melhor) q.melhor.textContent = `⭐ Melhor minuto: ${fmtS(melhor.ini)} a ${fmtS(melhor.fim)} (${melhor.n} cantos)`;
  if (arquivoPronto) return;
  q.approve.textContent = trechoInteiro()
    ? `${cobrando() && !pago ? 'Pagar R$ 1 e salvar' : 'Aprovar e salvar'} (${fmtS(dur)})`
    : `${cobrando() && !pago ? 'Pagar R$ 1 e salvar trecho' : 'Aprovar trecho'} (${fmtS(dur)})`;
}

let arrastando = false;
function ligarTimeline() {
  const v = q.pvVideo;
  const fimTrecho = () => v.currentTime >= corte.fim - 0.08;
  v.addEventListener('timeupdate', () => {
    if (!v.paused && fimTrecho() && !trechoInteiro()) v.pause(); // toca só até o fim do trecho
    atualizarTimeline();
  });
  for (const ev of ['play', 'pause', 'ended', 'volumechange', 'seeked']) v.addEventListener(ev, atualizarTimeline);
  const verDeNovo = () => { q.replay.hidden = !(v.ended || (v.paused && fimTrecho())); };
  for (const ev of ['play', 'pause', 'ended']) v.addEventListener(ev, verDeNovo);
  q.replay.addEventListener('click', () => { v.currentTime = corte.ini; v.play().catch(() => {}); });
  q.tlPlay.addEventListener('click', () => {
    if (!v.paused && !v.ended) { v.pause(); return; }
    if (fimTrecho() || v.currentTime < corte.ini - 0.05) v.currentTime = corte.ini;
    v.play().catch(() => {});
  });
  q.tlSom.addEventListener('click', () => { v.muted = !v.muted; });
  q.tlBar.addEventListener('input', () => {
    arrastando = true;
    v.pause();
    v.currentTime = Number(q.tlBar.value);
    atualizarTimeline();
  });
  q.tlBar.addEventListener('change', () => { arrastando = false; });
  const mudouCorte = () => { arquivoPronto = null; q.discard.textContent = 'Descartar'; atualizarTimeline(); };
  q.marcaIni.addEventListener('click', () => { corte.ini = Math.min(v.currentTime, Math.max(0, corte.fim - 1)); mudouCorte(); });
  q.marcaFim.addEventListener('click', () => { corte.fim = Math.max(v.currentTime, Math.min(pvDur, corte.ini + 1)); mudouCorte(); });
  q.todo.addEventListener('click', () => { corte = { ini: 0, fim: fimPadrao() }; mudouCorte(); });
  q.melhor.addEventListener('click', () => {
    if (!melhor) return;
    corte = { ini: melhor.ini, fim: melhor.fim };
    v.pause();
    v.currentTime = melhor.ini;
    mudouCorte();
  });
  q.exportCancel.addEventListener('click', () => { if (exportando) exportando.cancelar(); });
}

function limparPrevia() {
  exportando?.cancelar();
  cancelAnimationFrame(rafPv);
  if (q.pvVideo) { q.pvVideo.pause(); q.pvVideo.removeAttribute('src'); q.pvVideo.load(); }
  if (previaUrl) URL.revokeObjectURL(previaUrl);
  previaUrl = '';
  arquivo = null;
  arquivoPronto = null;
}

// A prévia some quando o app perde o foco (troca de app, central de controle…).
function esconderPrevia() {
  if (phase !== 'previa' || !q.pv) return;
  if (document.visibilityState === 'hidden' || !document.hasFocus()) {
    q.pv.classList.add('oculta');
    q.pvVideo.pause();
    // gerar o trecho depende da tela ligada: se sair do app, para
    if (exportando?.tela && document.visibilityState === 'hidden') exportando.cancelar('O app saiu da tela e o trecho parou. Toque em aprovar de novo e fique no app.');
  }
}
function mostrarPrevia() {
  if (phase !== 'previa' || !q.pv) return;
  q.pv.classList.remove('oculta');
}

async function descartarVideo() {
  if (exportando) return;
  if (q.discard.textContent === 'Descartar' && !confirm('Descartar este vídeo?')) return;
  limparPrevia();
  api.renew();
  api.track('camera-descartou');
  mostrar('idle');
  desenhar();
  await ligarCamera();
}

function mostrarExportando(sim, texto = '') {
  q.exportBox.hidden = !sim;
  q.exportTxt.textContent = texto;
  for (const el of [q.pvRow, q.corte, q.tl]) el.hidden = sim;
}

function mostrarPix(sim) {
  q.pix.hidden = !sim;
  q.previa.classList.toggle('pagando', sim); // prévia menor para caber o QR Code
  for (const el of [q.pvRow, q.corte, q.tl, q.pvInfo]) el.hidden = sim;
}

// Simulação para testar a tela sem servidor (?pix=fake): "paga" sozinho depois de 6 s.
function pixFalso() {
  const c = document.createElement('canvas');
  c.width = c.height = 200;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 200, 200);
  g.fillStyle = '#000';
  for (let i = 0; i < 400; i++) if (Math.random() > 0.5) g.fillRect((i % 20) * 10, Math.floor(i / 20) * 10, 10, 10);
  const criado = Date.now();
  return {
    cob: { id: 'teste', copiaECola: '00020126PIX-DE-TESTE-NAO-PAGAR', qrPng: c.toDataURL('image/png').split(',')[1], expiraEm: new Date(criado + 30 * 60_000).toISOString() },
    status: () => ({ pago: Date.now() - criado > 6000 }),
  };
}

// Gera o Pix, mostra QR Code e copia e cola, e espera o pagamento cair.
// Resolve true quando pago, false se a pessoa cancelar.
function cobrarPix() {
  return new Promise((resolve) => {
    const base = pixApi();
    const falso = base === 'fake' ? pixFalso() : null;
    let acabou = false;
    let timer = 0;
    let checar = null;
    const aoVoltar = () => { if (document.visibilityState === 'visible' && checar) { clearTimeout(timer); checar(); } };
    const sair = (ok) => {
      if (acabou) return;
      acabou = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      mostrarPix(false);
      resolve(ok);
    };
    q.pixCancelar.onclick = () => { api.track('camera-pix-cancelado'); sair(false); };
    q.pixQr.hidden = true;
    q.pixCodigo.value = '';
    q.pixCopiar.disabled = true;
    q.pixCopiar.textContent = 'Copiar código Pix';
    q.pixSt.textContent = 'Gerando o Pix…';
    mostrarPix(true);

    (async () => {
      let cob = null;
      try {
        cob = falso ? falso.cob : await (await fetch(`${base}/pix`, { method: 'POST' })).json();
      } catch { /* sem internet */ }
      if (acabou) return;
      if (!cob?.id) {
        q.pixSt.textContent = 'Não foi possível gerar o Pix agora. Confira a internet e tente de novo.';
        return;
      }
      api.track('camera-pix-gerado');
      q.pixQr.src = `data:image/png;base64,${cob.qrPng}`;
      q.pixQr.hidden = false;
      q.pixCodigo.value = cob.copiaECola;
      q.pixCopiar.disabled = false;
      q.pixCopiar.onclick = async () => {
        try {
          await navigator.clipboard.writeText(cob.copiaECola);
          q.pixCopiar.textContent = 'Código copiado ✓ Cole no app do banco';
        } catch {
          q.pixCodigo.focus();
          q.pixCodigo.select();
          q.pixCopiar.textContent = 'Selecione o código acima e copie';
        }
      };
      q.pixSt.textContent = 'Aguardando o pagamento… Pague no app do banco e volte aqui.';
      const expira = Date.parse(cob.expiraEm) || Date.now() + 30 * 60_000;
      checar = async () => {
        if (acabou) return;
        if (Date.now() > expira) { q.pixSt.textContent = 'Este Pix expirou. Toque em Cancelar e aprove de novo.'; return; }
        try {
          const r = falso ? falso.status() : await (await fetch(`${base}/pix/${encodeURIComponent(cob.id)}`)).json();
          if (r?.pago) {
            pago = cob.id;
            api.track('camera-pix-pago');
            q.pixSt.textContent = 'Pagamento confirmado! Preparando o vídeo…';
            setTimeout(() => sair(true), 700);
            return;
          }
        } catch { /* tenta de novo */ }
        timer = setTimeout(checar, 3000);
      };
      // ao voltar do app do banco, confere na hora
      document.addEventListener('visibilitychange', aoVoltar);
      timer = setTimeout(checar, 3000);
    })();
  });
}

async function aprovar() {
  if (!arquivo || exportando) return;
  if (arquivoPronto) { await entregar(arquivoPronto); return; }
  // o placar é desenhado agora, contando a partir do início do trecho (vídeo todo também)
  api.track(trechoInteiro() ? 'camera-aprovou' : 'camera-aprovou-trecho');
  // o áudio do trecho só pode ser ligado dentro do toque: cria aqui, antes de qualquer espera
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  ac.resume().catch(() => {});
  // cobrança: R$ 1 no Pix, uma vez por gravação
  if (cobrando() && !pago) {
    const ok = await cobrarPix();
    if (!ok) { ac.close().catch(() => {}); return; }
    atualizarTimeline();
  }
  const inicioPrep = performance.now();
  try {
    try {
      try {
        arquivoPronto = await exportarRapido(corte.ini, corte.fim, true); // com o chip de vídeo
      } catch (err) {
        if (/cancelad/i.test(err?.message || '')) throw err;
        console.warn('exportação rápida por hardware falhou, tentando sem:', err);
        arquivoPronto = await exportarRapido(corte.ini, corte.fim, false);
      }
      ac.close().catch(() => {});
    } catch (err) {
      if (/cancelad/i.test(err?.message || '')) throw err;
      // aparelho sem suporte (ou falhou): faz em tempo real
      console.warn('exportação rápida indisponível:', err);
      api.track('camera-export-tempo-real');
      arquivoPronto = await cortar(corte.ini, corte.fim, ac);
    }
  } catch (err) {
    mostrarExportando(false);
    if (err?.message) q.pvInfo.textContent = err.message;
    return;
  }
  mostrarExportando(false);
  // compartilhar exige um toque novo (o anterior "venceu" durante a preparação)
  q.approve.textContent = 'Enviar / salvar vídeo';
  q.pvInfo.textContent = 'Vídeo pronto em ' + Math.round((performance.now() - inicioPrep) / 1000) + ' s! Toque em "Enviar / salvar vídeo".';
}

async function entregar(file) {
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      api.track('camera-video-compartilhado');
    } else baixar(file);
  } catch (err) {
    if (err?.name !== 'AbortError') baixar(file);
  }
  q.approve.textContent = 'Salvar de novo';
  q.discard.textContent = 'Nova parcial';
}

// Exportação rápida: lê os quadros direto do arquivo (sem tocar o vídeo), desenha o placar
// e codifica com o chip de vídeo do celular (WebCodecs). O som é copiado sem regravar.
// Bem mais rápido que tempo real; se o aparelho não suportar, cai no modo em tempo real.
async function exportarRapido(ini, fim, hardware) {
  const hw = hardware ? { hardwareAcceleration: 'prefer-hardware' } : {};
  if (!('VideoEncoder' in window) || !('VideoDecoder' in window)) throw new Error('sem-webcodecs');
  const MB = await import('./vendor/mediabunny.js');
  let cancelado = '';
  exportando = { tela: false, cancelar(msg = 'Preparação cancelada.') { cancelado = msg; } };
  const total = fim - ini;
  mostrarExportando(true, `Preparando o vídeo… 0% de ${fmtS(total)}.`);
  const input = new MB.Input({ formats: MB.ALL_FORMATS, source: new MB.BlobSource(arquivo) });
  try {
    const vt = await input.getPrimaryVideoTrack();
    if (!vt) throw new Error('sem-video');
    const at = await input.getPrimaryAudioTrack();
    const largura = vt.displayWidth;
    const altura = vt.displayHeight;
    const bitrate = QUALIDADES[qual].bitrate;
    if (!(await MB.canEncodeVideo('avc', { width: largura, height: altura, bitrate }))) throw new Error('sem-encoder');

    const c = document.createElement('canvas');
    c.width = largura;
    c.height = altura;
    const g = c.getContext('2d');
    const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
    // 'realtime' prioriza velocidade; a taxa de bits alta mantém a qualidade
    const vsrc = new MB.CanvasSource(c, { codec: 'avc', bitrate, keyFrameInterval: 2, latencyMode: 'realtime', ...hw });
    output.addVideoTrack(vsrc, { frameRate: 30 });
    const somOk = at && ['aac', 'opus'].includes(at.codec);
    const asrc = somOk ? new MB.EncodedAudioPacketSource(at.codec) : null;
    if (asrc) output.addAudioTrack(asrc);
    await output.start();

    // O placar só muda quando muda um número: fica guardado pronto e é redesenhado só aí
    // (antes era refeito do zero 30 vezes por segundo).
    const placar = document.createElement('canvas');
    placar.width = largura;
    placar.height = altura;
    const pg = placar.getContext('2d');
    let chave = '';
    const pintar = (sample, t, final) => {
      const e = estadoTrecho(t, ini, fim, final);
      const k = `${e.chip}|${e.cantos}|${e.tempo}|${fmtAvg(e.media)}`;
      if (k !== chave) {
        chave = k;
        pg.setTransform(1, 0, 0, 1, 0, 0);
        pg.clearRect(0, 0, largura, altura);
        pg.setTransform(largura / W, 0, 0, altura / H, 0, 0);
        desenharOverlay(pg, e);
      }
      if (sample) sample.draw(g, 0, 0, largura, altura);
      g.drawImage(placar, 0, 0);
    };

    const video = (async () => {
      const sink = new MB.VideoSampleSink(vt, hw);
      let ultimoTs = -1;
      for await (const sample of sink.samples(ini, fim)) {
        try {
          if (cancelado) throw new Error(cancelado);
          const ts = Math.max(0, sample.timestamp - ini);
          if (ts <= ultimoTs) continue; // quadro repetido no começo do trecho
          ultimoTs = ts;
          pintar(sample, sample.timestamp, false);
          await vsrc.add(ts, sample.duration || 1 / 30);
          q.exportTxt.textContent = `Preparando o vídeo… ${Math.min(99, Math.round((ts / total) * 100))}% de ${fmtS(total)}.`;
        } finally {
          sample.close();
        }
      }
      // segura o RESULTADO FINAL por alguns segundos sobre o último quadro
      const ultimo = await sink.getSample(Math.max(ini, fim - 0.05));
      const passo = 0.1;
      for (let k = 0; k * passo < FIM_MS / 1000; k++) {
        pintar(ultimo, fim, true);
        await vsrc.add(total + k * passo, passo);
      }
      ultimo?.close();
      vsrc.close();
    })();

    const som = (async () => {
      if (!asrc) return;
      const psink = new MB.EncodedPacketSink(at);
      const config = await at.getDecoderConfig();
      let primeiro = true;
      const inicio = (await psink.getPacket(ini)) || (await psink.getFirstPacket());
      if (inicio) {
        for await (const p of psink.packets(inicio)) {
          if (cancelado) throw new Error(cancelado);
          if (p.timestamp >= fim) break;
          const ts = p.timestamp - ini;
          if (ts < 0) continue;
          await asrc.add(p.clone({ timestamp: ts }), primeiro ? { decoderConfig: config } : undefined);
          primeiro = false;
        }
      }
      asrc.close();
    })();

    await Promise.all([video, som]);
    await output.finalize();
    const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
    const nome = `${nomeBase()}${trechoInteiro() ? '' : `-trecho-${fmtS(ini).replace(':', 'm')}s`}.mp4`;
    api.track('camera-export-rapido');
    return new File([blob], nome, { type: 'video/mp4' });
  } catch (err) {
    if (cancelado) throw new Error(cancelado);
    throw err;
  } finally {
    exportando = null;
    input.dispose?.();
  }
}

// Gera o trecho tocando o vídeo limpo escondido e gravando de novo, em tempo real.
// (O navegador não sabe cortar um vídeo pronto sem regravar.)
function cortar(ini, fim, ac) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.className = 'cam-export-video';
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.preload = 'auto';
    v.src = previaUrl;
    root.append(v);
    q.pvVideo.pause();
    let rec = null;
    let parado = false;
    let erro = null;
    const partes = [];
    const fimTudo = () => {
      parado = true;
      try { v.pause(); } catch { /* ok */ }
      v.removeAttribute('src');
      v.remove();
      ac.close().catch(() => {});
      exportando = null;
    };
    exportando = {
      tela: true, // o modo em tempo real precisa da tela ligada
      cancelar(msg = 'Preparação cancelada.') {
        if (parado) return;
        erro = new Error(msg);
        if (rec?.state === 'recording') rec.stop(); else { fimTudo(); reject(erro); }
      },
    };
    const total = fim - ini;
    const inteiro = trechoInteiro();
    mostrarExportando(true, `Preparando o vídeo… 0:00 de ${fmtS(total)}. Fique no app até terminar.`);
    // destrava o vídeo com som ainda dentro do toque
    v.play().then(() => v.pause()).catch(() => {}).finally(async () => {
      if (parado) return;
      try {
        if (v.readyState < 1) await esperar(v, 'loadedmetadata');
        v.currentTime = ini;
        await esperar(v, 'seeked');
        const c = document.createElement('canvas');
        c.width = v.videoWidth || 1080;
        c.height = v.videoHeight || 1920;
        const g = c.getContext('2d');
        // cada quadro: imagem limpa + placar do trecho (contando a partir do início marcado)
        let finalizando = 0;
        const pintar = () => {
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.drawImage(v, 0, 0, c.width, c.height);
          g.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
          desenharOverlay(g, estadoTrecho(v.currentTime, ini, fim, !!finalizando));
        };
        pintar();
        const out = c.captureStream(30);
        const dest = ac.createMediaStreamDestination();
        ac.createMediaElementSource(v).connect(dest); // som vai só para o arquivo, não para o alto-falante
        for (const t of dest.stream.getAudioTracks()) out.addTrack(t);
        const tipo = tipoVideo();
        try {
          rec = new MediaRecorder(out, { ...(tipo && { mimeType: tipo }), videoBitsPerSecond: QUALIDADES[qual].bitrate, audioBitsPerSecond: 128_000 });
        } catch { rec = new MediaRecorder(out); }
        rec.ondataavailable = (e) => { if (e.data?.size) partes.push(e.data); };
        rec.onstop = () => {
          const t = rec.mimeType || partes[0]?.type || tipoArquivo;
          fimTudo();
          if (erro) { reject(erro); return; }
          const blob = new Blob(partes, { type: t });
          resolve(new File([blob], `${nomeBase()}${inteiro ? "" : `-trecho-${fmtS(ini).replace(":", "m")}s`}.${extensao(t)}`, { type: t.split(';')[0] }));
          api.track('camera-trecho-pronto');
        };
        const quadro = () => {
          if (parado) return;
          // chegou ao fim do trecho: para a imagem e segura o RESULTADO FINAL por alguns segundos
          if (!finalizando && (v.currentTime >= fim || v.ended)) { v.pause(); finalizando = performance.now(); }
          pintar();
          const feito = Math.min(v.currentTime - ini, total);
          q.exportTxt.textContent = `Preparando o vídeo… ${fmtS(feito)} de ${fmtS(total)}. Fique no app até terminar.`;
          if (finalizando && performance.now() - finalizando >= FIM_MS) { if (rec.state === 'recording') rec.stop(); return; }
          requestAnimationFrame(quadro);
        };
        rec.start(1000);
        await v.play();
        requestAnimationFrame(quadro);
      } catch {
        erro = new Error('Não deu para preparar o trecho neste celular. Tente o vídeo todo.');
        if (rec?.state === 'recording') rec.stop(); else { fimTudo(); reject(erro); }
      }
    });
  });
}

function baixar(file) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  api.track('camera-video-baixado');
}
