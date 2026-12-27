import * as L from './logic.js';
import * as H from './history.js';
import * as CB from './cobranca.js';
import * as N from './nuvem.js';
import { pickOffer, tierFor, SPECIES, podeConvidar } from './offers.js';
import * as R from './resultado.js';
import { renderArt, renderHistoryCard, renderRoundCard, canvasToFile } from './share.js';
import { ilu } from './install-art.js';
import { startTour, tourSeen, isTourOpen } from './tour.js';

const KEY = 'contador-cantos.sessao.v1';
const $ = (id) => document.getElementById(id);

const el = {
  wake: $('wake'), bird: $('bird'), timer: $('timer'), bar: $('bar'), status: $('status'),
  timerCard: $('timerCard'), total: $('total'), avg: $('avg'), forecast: $('forecast'),
  forecastLabel: $('forecastLabel'), avgCard: $('avgCard'), forecastCard: $('forecastCard'),
  minutes: $('minutes'), startPause: $('startPause'), reset: $('reset'),
  anuncio: $('anuncio'), plus: $('plus'), confirm: $('confirm'),
  durations: [...document.querySelectorAll('.duration button[data-min]')], parcialBtn: $('parcialBtn'),
  vistoSteps: [...document.querySelectorAll('.visto-step button')],
  vistoList: $('vistoList'), toast: $('toast'), toastTitle: $('toastTitle'), toastText: $('toastText'),
  install: $('install'), iosHelp: $('iosHelp'), swap: $('swap'),
};

// ---------- altura real da tela ----------
// Mede a área visível e passa para o CSS (--dvh). Remede quando a tela muda, quando o
// app volta do segundo plano e algumas vezes logo após abrir, porque alguns Android
// só informam a altura certa depois que as barras do sistema terminam de aparecer.
// Celular no modo "Site para computador" do Chrome: a página é desenhada como se a tela
// tivesse ~980px e o app fica espremido no meio. Aí aplicamos zoom para voltar ao
// tamanho do celular (só em tela de toque pequena; PC e tablet ficam como estão).
function zoomCelular() {
  const toque = window.matchMedia?.('(pointer: coarse)').matches;
  const tela = Math.min(screen.width, screen.height);
  const larg = screen.width || 0;
  if (!toque || !tela || tela >= 600 || !larg) return 1;
  const z = window.innerWidth / larg;
  return z > 1.3 ? z : 1;
}
function fitViewport() {
  const z = zoomCelular();
  document.documentElement.style.zoom = z > 1 ? String(z) : '';
  const h = window.innerHeight || document.documentElement.clientHeight;
  if (h > 0) document.documentElement.style.setProperty('--dvh', `${h / z / 100}px`);
}
fitViewport();
for (const ev of ['resize', 'orientationchange', 'pageshow', 'focus']) window.addEventListener(ev, fitViewport);
window.visualViewport?.addEventListener('resize', fitViewport);
document.addEventListener('visibilitychange', () => { if (!document.hidden) fitViewport(); });
[60, 250, 700, 1500, 3000].forEach((ms) => setTimeout(fitViewport, ms));

// ---------- posição dos botões (preferência de cada celular) ----------
const LAYOUT_KEY = 'contador-cantos.botoes-no-meio';
let controlsUp = false;
try { controlsUp = localStorage.getItem(LAYOUT_KEY) === '1'; } catch { /* sem armazenamento */ }
function applyLayout() {
  document.querySelector('.app').classList.toggle('controls-up', controlsUp);
  el.swap.setAttribute('aria-pressed', String(controlsUp));
}
applyLayout();
el.swap.addEventListener('click', () => {
  controlsUp = !controlsUp;
  applyLayout();
  try { localStorage.setItem(LAYOUT_KEY, controlsUp ? '1' : '0'); } catch { /* sem armazenamento */ }
});

let s = load() ?? L.createSession(15);
let warnedLastMinute = false;

function load() {
  try {
    const o = JSON.parse(localStorage.getItem(KEY));
    return L.isValid(o) ? L.normalize(o) : null;
  } catch { return null; }
}

function save() {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* sem armazenamento: segue só em memória */ }
}

// Exibição da publicidade: conta ao abrir o app e a cada roda iniciada (o GoatCounter junta
// as repetições do mesmo uso, então o número é "usos com a marca na tela").
function anuncioId() { return el.anuncio?.dataset.anuncio || 'anuncio'; }
function contarAnuncio() { if (el.anuncio) track(`anuncio-${anuncioId()}-mostrou`); }

function update(next) {
  if (next === s) return;
  // salva no histórico quando a roda acaba, ou quando o nome é digitado/corrigido depois de acabar
  const saveRound = !next.parcial && next.finished && (!s.finished || next.bird !== s.bird);
  const comecou = !L.hasStarted(s) && L.hasStarted(next);
  s = next;
  if (comecou) contarAnuncio(); // a marca fica na tela durante toda a roda
  save();
  if (saveRound) recordRound();
  render();
}

// ---------- tela sempre ligada ----------
let wakeLock = null;
async function keepScreenOn() {
  if (!('wakeLock' in navigator)) { el.wake.dataset.state = 'unsupported'; el.wake.textContent = 'Tela pode apagar'; return; }
  if (wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    el.wake.dataset.state = 'on';
    el.wake.textContent = 'Tela ligada';
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
      el.wake.dataset.state = 'off';
      el.wake.textContent = 'Toque para manter a tela ligada';
    });
  } catch {
    el.wake.dataset.state = 'off';
    el.wake.textContent = 'Toque para manter a tela ligada';
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') keepScreenOn();
});
document.addEventListener('pointerdown', keepScreenOn, { capture: true });

// ---------- instalar e tela cheia ----------
const isInstalled = () => matchMedia('(display-mode: standalone)').matches
  || matchMedia('(display-mode: fullscreen)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// Contagem anônima de eventos no GoatCounter (sem dados pessoais).
// O script carrega em segundo plano; se ainda não chegou, tenta de novo por alguns segundos.
function track(name, tries = 20) {
  try {
    if (window.goatcounter?.count) {
      window.goatcounter.count({ path: name, title: name, event: true });
    } else if (tries > 0) {
      setTimeout(() => track(name, tries - 1), 500);
    }
  } catch { /* sem contagem */ }
}
// App instalado: conta o uso por sistema e, uma vez por aparelho, a instalação nova.
// (o app instalado tem memória própria, então a marquinha também funciona no iPhone)
const systemName = isIOS ? 'iphone' : /android/i.test(navigator.userAgent) ? 'android' : 'outro';
const INSTALL_SEEN_KEY = 'contador-cantos.instalado-contado';
if (isInstalled()) {
  track('app-aberto-instalado');
  track(`app-aberto-instalado-${systemName}`);
  try {
    if (!localStorage.getItem(INSTALL_SEEN_KEY)) {
      localStorage.setItem(INSTALL_SEEN_KEY, String(Date.now()));
      track(`app-instalado-novo-${systemName}`);
    }
  } catch { /* sem armazenamento: não conta a instalação nova */ }
}

let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e;
  if (!isInstalled()) el.install.hidden = false;
});
window.addEventListener('appinstalled', () => {
  installEvent = null; el.install.hidden = true;
  track('instalar-concluido');
});
// Mostra o botão sempre que não estiver instalado; se o navegador não oferecer
// a instalação automática, o botão explica como instalar pelo menu.
if (!isInstalled()) el.install.hidden = false;

el.install.addEventListener('click', async () => {
  track('instalar-clique');
  if (installEvent) {
    installEvent.prompt();
    const { outcome } = await installEvent.userChoice;
    installEvent = null;
    track(outcome === 'accepted' ? 'instalar-aceito' : 'instalar-recusado');
    if (outcome === 'accepted') el.install.hidden = true;
    return;
  }
  openInstallGuide();
});

function openInstallGuide() {
  const g = installGuide();
  track(`instalar-instrucoes-${g.kind}`);
  $('installTitle').textContent = g.title;
  // textos e desenhos fixos do app (nada vem de fora)
  $('installSteps').innerHTML = g.steps
    .map(([text, art]) => `<li><span>${text}</span>${art ? ilu(art) : ''}</li>`).join('');
  $('installAfter').hidden = !!g.openOutside;
  $('installCopy').hidden = !g.openOutside;
  $('installCopy').textContent = 'Copiar link';
  $('installNota').hidden = !pointerFor(g);
  hideNudge();
  el.iosHelp.returnValue = ''; // fechar com "voltar"/Esc não mostra a seta
  el.iosHelp.showModal();
  // o foco vai para o título (autofocus); o iPhone ainda rola depois de abrir,
  // então volta para o topo de novo nos próximos quadros
  const topo = () => { el.iosHelp.scrollTop = 0; };
  topo(); requestAnimationFrame(topo); setTimeout(topo, 120); setTimeout(topo, 350);
}

// Os desenhos do passo a passo não são botões: tem gente tocando neles. Ao fechar
// o passo a passo (ou tocar num desenho), a seta amarela aponta o botão de verdade.
const pointerFor = (g) => { const n = g.point || g.nudge; return n && n.pos !== 'none' ? n : null; };
function pointToRealButton() {
  const n = pointerFor(installGuide());
  if (!n || isInstalled()) return;
  $('nudgeTitle').textContent = 'É aqui, no navegador';
  $('nudgeText').innerHTML = n.text; // texto fixo do app
  nudge.dataset.pos = n.pos;
  nudge.classList.add('strong');
  nudge.hidden = false;
}
el.iosHelp.addEventListener('close', () => { if (el.iosHelp.returnValue === 'ok') pointToRealButton(); });
$('installSteps').addEventListener('click', (e) => {
  if (!e.target.closest('.ilu')) return;
  track('instalar-tocou-desenho');
  el.iosHelp.close('ok');
});

// ---------- aviso automático de instalação (iPhone/iPad e navegador de apps) ----------
// O iPhone não deixa o site instalar sozinho; então, na primeira visita, um balão
// aponta para o botão certo do navegador. Some ao tocar fora e volta no máximo a cada 3 dias.
const NUDGE_KEY = 'contador-cantos.instalar-aviso';
const NUDGE_INTERVAL_MS = 3 * 24 * 60 * 60 * 1000;
const nudge = $('installNudge');
function hideNudge(remember = false) {
  if (nudge.hidden) return;
  nudge.hidden = true;
  if (remember) { try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch { /* sem armazenamento */ } }
}
function nudgeAllowed() {
  let last = 0;
  try { last = Number(localStorage.getItem(NUDGE_KEY)) || 0; } catch { return false; }
  return Date.now() - last > NUDGE_INTERVAL_MS;
}
function nudgeFree() {
  const anyOpen = [...document.querySelectorAll('dialog')].some((d) => d.open);
  return !anyOpen && !isTourOpen() && (!L.hasStarted(s) || s.finished);
}
function maybeShowNudge(tries = 60) {
  if (isInstalled() || !nudgeAllowed()) return;
  const n = installGuide().nudge;
  if (!n) return;
  if (!nudgeFree()) { if (tries > 0) setTimeout(() => maybeShowNudge(tries - 1), 1500); return; }
  $('nudgeTitle').textContent = 'Instale o Contador Strike';
  $('nudgeText').innerHTML = n.text; // texto fixo do app
  nudge.dataset.pos = n.pos;
  nudge.classList.remove('strong');
  nudge.hidden = false;
  try { localStorage.setItem(NUDGE_KEY, String(Date.now())); } catch { /* sem armazenamento */ }
  track(`instalar-aviso-${installGuide().kind}`);
}
$('nudgeHow').addEventListener('click', () => { track('instalar-aviso-ver'); openInstallGuide(); });
$('nudgeClose').addEventListener('click', () => { track('instalar-aviso-fechar'); hideNudge(true); });
document.addEventListener('pointerdown', (e) => {
  if (!nudge.hidden && !nudge.contains(e.target)) hideNudge(true);
}, { capture: true });
setTimeout(() => maybeShowNudge(), 2500);

$('installCopy').addEventListener('click', async () => {
  const url = 'https://contadorstrike.app/';
  try { await navigator.clipboard.writeText(url); }
  catch {
    const t = document.createElement('textarea'); t.value = url; document.body.append(t);
    t.select(); try { document.execCommand('copy'); } catch { /* sem cópia */ } t.remove();
  }
  $('installCopy').textContent = 'Link copiado ✓';
  track('instalar-copiar-link');
});

// Escolhe o passo a passo certo para o aparelho e o navegador em uso.
// Safari 26 (iOS 26) escondeu o Compartilhar dentro do menu "⋯"; navegadores de
// dentro de apps (Instagram, Facebook...) não instalam, então pedimos para abrir fora.
function installGuide() {
  const ua = navigator.userAgent;
  const inApp = /Instagram|FBAN|FBAV|FB_IAB|FBIOS|musical_ly|Bytedance|TikTok|Snapchat|LinkedInApp|Pinterest|Line\//i.test(ua);
  const appName = /Instagram/i.test(ua) ? 'Instagram' : /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? 'Facebook'
    : /musical_ly|Bytedance|TikTok/i.test(ua) ? 'TikTok' : 'aplicativo';
  const outside = isIOS ? 'Safari' : 'Chrome';
  const share = '<b>Compartilhar</b> (o quadrado com a seta para cima)';
  const add = 'Role a lista e toque em <b>Adicionar à Tela de Início</b>';
  // no iPhone a janela do Compartilhar abre fechada: o "Adicionar" fica escondido na setinha
  const more = ['Na janela que abrir, toque na <b>setinha para baixo</b> (ou em <b>Ver mais</b>) para abrir a lista completa.', 'sheetMore'];

  // cada passo: [texto, desenho opcional do install-art.js]
  // nudge: balão automático (pos = para onde a seta aponta)
  if (inApp) {
    return {
      kind: `app-${appName.toLowerCase()}`, openOutside: true, title: `Abra no ${outside} para instalar`,
      steps: [
        [`Você está no navegador do ${appName}, que não instala apps.`],
        [`Toque nos três pontinhos <b>${isIOS ? '⋯' : '⋮'}</b> no canto de cima.`, 'inappDots'],
        [`Escolha <b>Abrir no navegador</b> (ou <b>Abrir no ${outside}</b>).`, 'inappOpen'],
        [`Não tem essa opção? Toque em <b>Copiar link</b> aqui embaixo e cole no ${outside}.`],
        ['Lá, toque em <b>⬇ Instalar</b> de novo.', 'installBtn'],
      ],
      nudge: { pos: 'top-right', text: `Toque em <b>${isIOS ? '⋯' : '⋮'}</b> aqui em cima e escolha <b>Abrir no navegador</b>.` },
    };
  }
  if (!isIOS && /SamsungBrowser/i.test(ua)) {
    return {
      kind: 'samsung', title: 'Instalar no Samsung Internet',
      steps: [
        ['Toque no menu <b>≡</b> (três risquinhos), na barra de baixo, à direita.', 'samsungMenu'],
        ['Toque em <b>Adicionar página a</b>.', 'samsungAdd'],
        ['Escolha <b>Tela inicial</b> e toque em <b>Adicionar</b>.', 'samsungTarget'],
        ['Se aparecer um ícone de <b>download/instalar</b> na barra de endereço, pode tocar nele também.'],
      ],
      nudge: { pos: 'bottom-right', text: 'Toque em <b>≡</b> aqui embaixo, depois em <b>Adicionar página a</b> e <b>Tela inicial</b>.' },
    };
  }
  if (!isIOS) {
    return {
      kind: 'outros', title: 'Instalar no Android',
      steps: [
        ['Abra este site no <b>Chrome</b>.'],
        ['Toque no menu <b>⋮</b> (canto de cima, à direita).', 'androidDots'],
        ['Toque em <b>Instalar app</b> ou <b>Adicionar à tela inicial</b>.', 'androidInstall'],
      ],
      nudge: null,
      // só a seta depois do passo a passo (sem balão automático no Android)
      point: { pos: 'top-right', text: 'Toque no menu <b>⋮</b> aqui em cima e depois em <b>Instalar app</b>.' },
    };
  }

  const iPad = !/iphone|ipod/i.test(ua);
  const device = iPad ? 'iPad' : 'iPhone';
  const os = ua.match(/OS (\d+)_(\d+)/);
  const iosVer = os ? +os[1] + +os[2] / 10 : 0;
  const safariVer = +(ua.match(/Version\/(\d+)/)?.[1] || 0);
  const browser = /CriOS/.test(ua) ? 'Chrome' : /FxiOS/.test(ua) ? 'Firefox' : /EdgiOS/.test(ua) ? 'Edge'
    : /OPiOS|OPT\//.test(ua) ? 'Opera' : /GSA\//.test(ua) ? 'app do Google' : /Ddg\/|DuckDuckGo/.test(ua) ? 'DuckDuckGo'
    : (/Safari\//.test(ua) && safariVer) ? 'Safari' : 'outro';

  if (browser === 'Safari' && safariVer >= 26) {
    return {
      kind: 'iphone-safari26', title: `Instalar no ${device}`,
      steps: [
        [`Toque nos três pontinhos <b>⋯</b> ${iPad ? 'no alto da tela' : 'ao lado do endereço do site, embaixo à direita'}.`, 'bar26'],
        [`Toque em ${share}.`, 'menuShare'],
        more,
        [`${add}.`, 'sheetAdd'],
        ['Deixe <b>Abrir como App Web</b> ligado e toque em <b>Adicionar</b>.', 'confirm26'],
      ],
      nudge: {
        pos: iPad ? 'top-right' : 'bottom-right',
        text: `Toque em <b>⋯</b> ${iPad ? 'aqui em cima' : 'aqui embaixo'}, depois em <b>Compartilhar</b>, na <b>setinha</b> e em <b>Adicionar à Tela de Início</b>.`,
      },
    };
  }
  if (browser === 'Safari') {
    return {
      kind: 'iphone-safari', title: `Instalar no ${device}`,
      steps: [
        [`Toque no botão ${share}, ${iPad ? 'no alto da tela, à direita' : 'na barra de baixo (ou de cima) do Safari'}.`, iPad ? 'topShare' : 'barOld'],
        more,
        [`${add}.`, 'sheetAdd'],
        ['Toque em <b>Adicionar</b>, no canto de cima.', 'confirm'],
      ],
      nudge: {
        pos: iPad ? 'top-right' : 'bottom-center',
        text: `Toque em <b>Compartilhar</b> ${iPad ? 'aqui em cima' : 'aqui embaixo'}, na <b>setinha</b> e em <b>Adicionar à Tela de Início</b>.`,
      },
    };
  }
  // Chrome, Edge, Firefox... só instalam no iPhone a partir do iOS 16.4
  if (browser !== 'outro' && iosVer >= 16.4) {
    const first = browser === 'Chrome'
      ? `Toque em ${share}, no alto da tela, ao lado do endereço do site.`
      : `Abra o menu do ${browser} e toque em ${share}.`;
    const chrome = browser === 'Chrome';
    return {
      kind: `iphone-${browser.toLowerCase().replace(/\s/g, '-')}`, title: `Instalar no ${device}`,
      steps: [
        [first, chrome ? 'topShare' : ''],
        more,
        [`${add} (se não aparecer, toque em <b>Mais</b> ou <b>Editar ações</b>).`, 'sheetAdd'],
        ['Toque em <b>Adicionar</b>.', 'confirm'],
        ['Não achou a opção? Abra <b>contadorstrike.app</b> no <b>Safari</b> e instale por lá.'],
      ],
      nudge: chrome
        ? { pos: 'top-right', text: 'Toque em <b>Compartilhar</b> aqui em cima, na <b>setinha</b> e em <b>Adicionar à Tela de Início</b>.' }
        : { pos: 'none', text: `Dá para instalar este app no seu ${device}. Toque em <b>Ver como</b>.` },
    };
  }
  return {
    kind: 'iphone-abrir-safari', openOutside: true, title: 'Abra no Safari para instalar',
    steps: [
      [`Neste navegador o ${device} não deixa instalar o app.`],
      ['Toque em <b>Copiar link</b> aqui embaixo.'],
      ['Abra o <b>Safari</b>, cole o link na barra de endereço e abra o site.', 'safariUrl'],
      ['Lá, toque em <b>⬇ Instalar</b> de novo.', 'installBtn'],
    ],
    nudge: { pos: 'none', text: 'Para instalar o app, abra este site no <b>Safari</b>. Toque em <b>Ver como</b>.' },
  };
}

// No navegador (sem instalar), entra em tela cheia ao tocar em +1 ou Iniciar.
// Precisa ser no "soltar o dedo": é aí que o navegador libera tela cheia e som.
function goFullscreen() {
  const root = document.documentElement;
  if (isInstalled() || document.fullscreenElement || !root.requestFullscreen) return;
  root.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
el.plus.addEventListener('pointerup', goFullscreen);
el.startPause.addEventListener('pointerup', goFullscreen);

// ---------- som e vibração ----------
let audio = null;
function unlockAudio() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* sem áudio */ }
}
document.addEventListener('pointerdown', unlockAudio, { capture: true });
document.addEventListener('pointerup', unlockAudio, { capture: true });
document.addEventListener('touchend', unlockAudio, { capture: true });
document.addEventListener('keydown', unlockAudio, { capture: true });

// Som de clique a cada canto: garante um retorno no iPhone, onde a vibração
// nem sempre funciona. Ligado por padrão onde o celular não vibra; botão 🔊 no topo.
const SOUND_KEY = 'contador-cantos.som-toque';
const soundBtn = $('sound');
let tapSound = typeof navigator.vibrate !== 'function';
try { const v = localStorage.getItem(SOUND_KEY); if (v !== null) tapSound = v === '1'; } catch { /* sem armazenamento */ }
let camMic = false; // a câmera está usando o microfone
function applyTapSound() {
  soundBtn.setAttribute('aria-pressed', String(tapSound));
  soundBtn.setAttribute('aria-label', tapSound ? 'Som do toque ligado' : 'Som do toque desligado');
  // iPhone no modo silencioso muta o som de sites; "playback" toca mesmo assim.
  // Mas em "playback" o iPhone recusa o microfone: com a câmera ligada volta para "auto".
  try { if (navigator.audioSession) navigator.audioSession.type = tapSound && !camMic ? 'playback' : 'auto'; } catch { /* sem suporte */ }
}
applyTapSound();
soundBtn.addEventListener('click', () => {
  tapSound = !tapSound;
  try { localStorage.setItem(SOUND_KEY, tapSound ? '1' : '0'); } catch { /* sem armazenamento */ }
  applyTapSound();
  track(tapSound ? 'som-ligado' : 'som-desligado');
  if (tapSound) { unlockAudio(); click(); }
});

// Durante a filmagem o clique do +1 fica mudo, para não entrar no som do vídeo.
let camQuiet = false;
let noise = null;
function click(low = false) {
  try {
    if (!tapSound || !audio || camQuiet) return;
    if (!noise) {
      noise = audio.createBuffer(1, Math.floor(audio.sampleRate * 0.03), audio.sampleRate);
      const d = noise.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / d.length) ** 4;
    }
    const t = audio.currentTime;
    const src = audio.createBufferSource();
    src.buffer = noise;
    const f = audio.createBiquadFilter();
    f.type = 'bandpass'; f.frequency.value = low ? 1400 : 3200; f.Q.value = 1.2;
    const g = audio.createGain();
    g.gain.value = low ? 1.6 : 1.3;
    src.connect(f).connect(g).connect(audio.destination);
    src.start(t);
  } catch { /* sem áudio */ }
}

function beep(freq = 880, ms = 180, times = 1) {
  try {
    if (!audio) return;
    for (let i = 0; i < times; i++) {
      const t = audio.currentTime + i * (ms / 1000 + 0.12);
      const o = audio.createOscillator();
      const g = audio.createGain();
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.25, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + ms / 1000);
      o.connect(g).connect(audio.destination);
      o.start(t);
      o.stop(t + ms / 1000);
    }
  } catch { /* sem áudio */ }
}
// iPhone (Safari) não tem navigator.vibrate. Desde o iOS 18, acionar um
// <input type="checkbox" switch> gera um toque háptico do sistema.
let hapticLabel = null;
function iosTap() {
  if (!hapticLabel) {
    hapticLabel = document.createElement('label');
    hapticLabel.setAttribute('aria-hidden', 'true');
    hapticLabel.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;pointer-events:none';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('switch', '');
    input.tabIndex = -1;
    hapticLabel.appendChild(input);
    document.body.appendChild(hapticLabel);
  }
  hapticLabel.click();
}
const canVibrate = typeof navigator.vibrate === 'function';
function vibrate(p) {
  try {
    if (canVibrate) { navigator.vibrate(p); return; }
    // padrão [vibra, pausa, vibra, ...] -> um toque por trecho de vibração
    const parts = Array.isArray(p) ? p : [p];
    let t = 0;
    for (let i = 0; i < parts.length; i += 2) {
      if (t === 0) iosTap(); else setTimeout(iosTap, t);
      t += (parts[i] || 0) + (parts[i + 1] || 0);
    }
  } catch { /* sem vibração */ }
}

// ---------- ações ----------
function plus() {
  const now = Date.now();
  if (s.finished) return;
  let next = L.isRunning(s) ? s : L.start(s, now);
  next = L.addCanto(next, now);
  el.plus.classList.add('pressed');
  setTimeout(() => el.plus.classList.remove('pressed'), 90);
  piscarTimer('mais');
  update(next);
  if (L.justReachedVisto(s)) announceVisto(L.vistos(s).at(-1));
  else { click(); tapFeedback(25); }
}

// No iPhone o toque háptico só sai quando o dedo solta (evento "click");
// no "encostar" (pointerdown, onde o canto é contado) o sistema ignora.
let pendingTap = 0;
function tapFeedback(ms) {
  if (canVibrate) { vibrate(ms); return; }
  pendingTap = Date.now();
}
function flushTap() {
  if (pendingTap && Date.now() - pendingTap < 800) iosTap();
  pendingTap = 0;
}

let toastTimer = 0;
function announceVisto(v) {
  el.toastTitle.textContent = `${v.n}º VISTO`;
  el.toastText.textContent = `${v.count} cantos · ${fmtClock(Math.floor(v.ms / 1000))}`;
  el.toast.hidden = false;
  vibrate([400, 100, 400]);
  beep(1175, 160, 2);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.hidden = true; }, 4000);
}
el.toast.addEventListener('pointerdown', () => { el.toast.hidden = true; });

function minus() {
  if (s.events.length === 0) return;
  click(true);
  if (canVibrate) vibrate([15, 40, 15]); else tapFeedback();
  piscarTimer('menos');
  update(L.removeCanto(s));
}

// Feedback visual de cada toque: o cronômetro pisca vermelho no +1 e amarelo no −1.
// Recomeça a cada toque (tirar a classe, forçar o navegador a notar, pôr de novo).
function piscarTimer(tipo) {
  const c = el.timerCard;
  c.classList.remove('tap-mais', 'tap-menos');
  void c.offsetWidth;
  c.classList.add(tipo === 'menos' ? 'tap-menos' : 'tap-mais');
}
el.timerCard.addEventListener('animationend', () => el.timerCard.classList.remove('tap-mais', 'tap-menos'));

function startPause() {
  if (s.finished) return reset();
  const now = Date.now();
  update(L.isRunning(s) ? L.pause(s, now) : L.start(s, now));
}

function reset() {
  if (!L.hasStarted(s)) return;
  el.confirm.returnValue = '';
  el.confirm.showModal();
}
el.confirm.addEventListener('close', () => {
  if (el.confirm.returnValue !== 'ok') return;
  warnedLastMinute = false;
  el.toast.hidden = true;
  update(L.renew(s));
});

// pointerdown responde na hora (sem esperar o "click"), importante para contar rápido.
// Os botões de contar não tiram o foco do campo (preventDefault no toque). Se o nome da ave
// ficou selecionado sem digitar, o teclado voltava a cada +1: fecha o teclado antes.
function soltarCampo() {
  const a = document.activeElement;
  if (a && a.matches?.('input, textarea')) a.blur();
}
el.plus.addEventListener('pointerdown', (e) => { if (e.button === 0) { e.preventDefault(); soltarCampo(); plus(); } });
el.plus.addEventListener('click', flushTap);
el.plus.addEventListener('contextmenu', (e) => e.preventDefault());

// Publicidade no lugar do −1 (o −1 da tela saiu: quem marca compensa deixando de marcar o
// próximo canto; o −1 continua no teclado/controle Bluetooth e na câmera).
// Só abre com o contador parado, para um toque na correria não tirar a pessoa da roda.
// O nome do anunciante (para o GoatCounter) fica no data-anuncio do index.html.
// Sem anunciante: banner "Anuncie aqui", que abre o WhatsApp do dono. Com anunciante: trocar o link
// aqui e, no index.html, a imagem, os textos, rel="sponsored" e a etiqueta <span class="anuncio-tag">Publicidade</span>.
// Anterior: Almeida's (anuncio-almeidas.png, https://s.shopee.com.br/70MUDIdDVG).
const ANUNCIO = {
  link: `https://wa.me/${CB.SUPORTE_ZAP}?text=${encodeURIComponent('Olá! Quero anunciar no app Contador Strike. Como funciona?')}`, // vazio = não abre nada
};
if (ANUNCIO.link) el.anuncio.href = ANUNCIO.link;
el.anuncio.addEventListener('click', (e) => {
  if (L.isRunning(s) || !ANUNCIO.link) { e.preventDefault(); return; }
  track(`anuncio-${anuncioId()}-clique`);
});
contarAnuncio(); // app aberto: a marca já está na tela
el.anuncio.addEventListener('contextmenu', (e) => e.preventDefault());
el.startPause.addEventListener('click', startPause);
el.reset.addEventListener('click', reset);
el.durations.forEach((b) => b.addEventListener('click', () => update(L.setDuration(s, Number(b.dataset.min)))));

// ---------- contagem parcial (1 a 3 min, de 15 em 15 s; não vai para o histórico) ----------
const PARCIAL_KEY = 'contador-cantos.parcial-min';
const parcialDlg = $('parcialDlg');
const parcialRange = $('parcialRange');
const parcialValor = $('parcialValor');
const fmtDur = (min) => { const t = Math.round(min * 60); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
let parcialMin = 2;
try { const v = Number(localStorage.getItem(PARCIAL_KEY)); if (L.isParcialDuration(v)) parcialMin = v; } catch { /* sem armazenamento */ }
function showParcial() {
  parcialValor.textContent = fmtDur(parcialMin);
  parcialRange.value = String(parcialMin);
  $('parcialMenos').disabled = parcialMin <= L.PARCIAL.min;
  $('parcialMais').disabled = parcialMin >= L.PARCIAL.max;
}
function stepParcial(d) {
  parcialMin = Math.min(L.PARCIAL.max, Math.max(L.PARCIAL.min, parcialMin + d * L.PARCIAL.step));
  showParcial();
}
el.parcialBtn.addEventListener('click', () => {
  if (L.hasStarted(s)) return;
  if (s.parcial) parcialMin = s.durationMin;
  showParcial();
  parcialDlg.returnValue = '';
  parcialDlg.showModal();
  track('parcial-aberta');
});
$('parcialMenos').addEventListener('click', () => stepParcial(-1));
$('parcialMais').addEventListener('click', () => stepParcial(1));
parcialRange.addEventListener('input', () => { parcialMin = Number(parcialRange.value); showParcial(); });
parcialDlg.addEventListener('close', () => {
  const v = parcialDlg.returnValue;
  if (v !== 'ok' && v !== 'cam') return;
  try { localStorage.setItem(PARCIAL_KEY, String(parcialMin)); } catch { /* sem armazenamento */ }
  warnedLastMinute = false;
  update(L.setParcial(s, parcialMin));
  track('parcial-escolhida');
  if (v === 'cam') abrirCamera();
});

// ---------- link de divulgador (?cupom=NOME) ----------
// Guarda quem indicou (vale 30 dias para as compras deste celular), já deixa o cupom preenchido
// e conta a visita no painel do divulgador (1 por celular por dia; o código do celular é aleatório).
(() => {
  const cupom = CB.normCupom(new URLSearchParams(location.search).get('cupom'));
  if (!cupom) return;
  let aparelho = '';
  try {
    let anterior = null;
    try { anterior = JSON.parse(localStorage.getItem('contador-cantos.ref') || 'null'); } catch { /* estragado: começa de novo */ }
    localStorage.setItem('contador-cantos.ref', JSON.stringify(CB.novoRef(anterior, cupom)));
    localStorage.setItem('contador-cantos.cupom', cupom);
    aparelho = localStorage.getItem('contador-cantos.aparelho') || '';
    if (!aparelho) {
      aparelho = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem('contador-cantos.aparelho', aparelho);
    }
  } catch { return; }
  track('link-divulgador');
  let base = 'https://contador-strike-pix.contadorstrike.workers.dev';
  try { base = localStorage.getItem('contador-cantos.pix-api') || base; } catch { /* padrão */ }
  if (!/^https:\/\//.test(base)) return; // teste com ?pix=fake: não conta
  fetch(`${base}/clique`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
    body: JSON.stringify({ cupom, aparelho }),
  }).catch(() => { /* sem internet: só não conta a visita */ });
})();

// ---------- parcial com câmera (aparece em todo celular que consegue gravar) ----------
try { localStorage.removeItem('contador-cantos.camera-teste'); } catch { /* sobra da fase de teste (?camera=1) */ }
const camOk = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder && HTMLCanvasElement.prototype.captureStream);
$('parcialCam').hidden = !camOk;
let camAberta = false;
let aoFecharCamera = null; // o que fazer quando a câmera (ou a loja) fechar
async function abrirCamera(opcoes = {}) {
  if (camAberta) return;
  camAberta = true;
  try {
    const cam = await import('./camera.js');
    await cam.openCamera({
      getSession: () => s,
      plus, minus,
      // som/vibração do +1 e do −1 da câmera (os cantos da gravação livre ficam na câmera)
      toque: (menos) => {
        if (menos) { click(true); if (canVibrate) vibrate([15, 40, 15]); else tapFeedback(); } else { click(); tapFeedback(25); }
      },
      start: () => update(L.start(s, Date.now())),
      renew: () => { update(L.renew(s)); el.bird.value = s.bird; },
      setBird: (v) => { update(L.setBird(s, v)); el.bird.value = s.bird; },
      getOwner: () => artPrefs.owner || '',
      setOwner: (v) => { artPrefs.owner = String(v).slice(0, 40); saveArtPrefs(); },
      getSpecies: () => currentSpecies(),
      setQuiet: (v) => { camQuiet = v; },
      setMic: (v) => { camMic = v; applyTapSound(); },
      track,
      onClose: () => {
        camAberta = false;
        avisarVideosGuardados();
        sincronizarNuvem(); // pode ter comprado ou digitado um código agora
        const f = aoFecharCamera;
        aoFecharCamera = null;
        f?.();
      },
    }, opcoes);
  } catch {
    camAberta = false;
    aoFecharCamera = null;
    alert(opcoes.loja ? 'Não foi possível abrir a compra agora. Confira a internet e tente de novo.' : 'Não foi possível abrir a câmera agora.');
  }
}
// Vídeos da parcial guardados para liberar depois (gravados sem internet no clube).
async function avisarVideosGuardados() {
  document.querySelector('.videos-aviso')?.remove();
  if (!camOk) return;
  let n = 0;
  try { n = await (await import('./videos-salvos.js')).pendentes(); } catch { /* sem armazenamento */ }
  if (!n || camAberta) return;
  const aviso = document.createElement('div');
  aviso.className = 'videos-aviso';
  aviso.setAttribute('role', 'status');
  const txt = document.createElement('span');
  txt.textContent = n === 1 ? '📼 1 vídeo da roda esperando para liberar' : `📼 ${n} vídeos da roda esperando para liberar`;
  const ver = document.createElement('button');
  ver.type = 'button';
  ver.className = 'btn primary';
  ver.textContent = 'Ver';
  ver.addEventListener('click', () => { aviso.remove(); abrirCamera({ lista: true }); });
  const fechar = document.createElement('button');
  fechar.type = 'button';
  fechar.className = 'videos-aviso-x';
  fechar.setAttribute('aria-label', 'Fechar aviso');
  fechar.textContent = '✕';
  fechar.addEventListener('click', () => aviso.remove());
  aviso.append(txt, ver, fechar);
  // no fluxo da página, logo abaixo do topo: não cobre o +1 durante a roda
  const topo = document.querySelector('.topbar');
  if (topo) topo.after(aviso); else document.body.prepend(aviso);
}
// Pix começado e não terminado (o navegador fechou no app do banco): volta direto para o vídeo
let pixPendente = false;
try {
  const p = JSON.parse(localStorage.getItem('contador-cantos.pix-pendente') || 'null');
  // video null = pacote comprado antes de gravar (o app reabre a tela do Pix para entregar o código)
  pixPendente = !!p && 'video' in p && Date.now() - Number(p.criado) < 7 * 86_400_000;
} catch { /* sem armazenamento */ }
function pixPendenteSemVideo() {
  try { return !JSON.parse(localStorage.getItem('contador-cantos.pix-pendente') || 'null')?.video; } catch { return false; }
}
// compra do Pro começada pelo histórico num celular sem câmera compatível: retoma só a loja
if (!camOk && pixPendente && pixPendenteSemVideo()) abrirCamera({ loja: true });
if (camOk) {
  if (pixPendente) abrirCamera();
  // link do lembrete da agenda / notificação: abre direto a lista
  else if (new URLSearchParams(location.search).get('videos') === '1') abrirCamera({ lista: true });
  else avisarVideosGuardados();
  window.addEventListener('online', avisarVideosGuardados);
}
el.vistoSteps.forEach((b) => b.addEventListener('click', () => update(L.setVistoStep(s, Number(b.dataset.step)))));
el.bird.value = s.bird;
// Roda encerrada e já salva com um nome: escrever outro nome é contar OUTRA ave (não
// renomear a roda que acabou, senão a roda da primeira ave ia parar no nome da segunda).
// Nesse caso o nome só vale ao terminar de digitar, e abre uma roda nova para ela.
let rodaTravada = false;
const rodaSalvaComNome = () => !s.parcial && s.finished && !!H.birdKey(s.bird)
  && hist.rounds.some((r) => r.id === currentRoundId());
el.bird.addEventListener('focus', () => { rodaTravada = rodaSalvaComNome(); });
el.bird.addEventListener('input', () => { if (!rodaTravada) update(L.setBird(s, el.bird.value)); });
el.bird.addEventListener('change', () => {
  if (!rodaTravada) return;
  rodaTravada = false;
  const nome = el.bird.value.trim();
  if (nome && H.birdKey(nome) !== H.birdKey(s.bird)) {
    const antes = s.bird.trim();
    update(L.renew(s, nome));
    track('roda-nova-pelo-nome');
    el.toastTitle.textContent = 'RODA NOVA';
    el.toastText.textContent = `${antes} ficou salvo no histórico. Pronto para contar ${nome}.`;
    el.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, 4000);
  }
  el.bird.value = s.bird;
});
el.bird.addEventListener('keydown', (e) => { if (e.key === 'Enter') el.bird.blur(); });

// Teclado ou controle Bluetooth (passador de slides), se alguém usar.
document.addEventListener('keydown', (e) => {
  if (e.target === el.bird || camAberta || isTourOpen() || parcialDlg.open || el.confirm.open || el.iosHelp.open || histDlg?.open || offerDlg.open || pushDlg.open || artDlg.open || e.repeat) return;
  if ([' ', 'Enter', 'ArrowUp', 'ArrowRight', 'PageDown', '+'].includes(e.key)) { e.preventDefault(); plus(); }
  else if (['Backspace', 'ArrowDown', 'ArrowLeft', 'PageUp', '-'].includes(e.key)) { e.preventDefault(); minus(); }
});

// ---------- desenho ----------
const fmtClock = (sec) => `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
const fmtAvg = (v) => (v === null ? '—' : v.toLocaleString('pt-BR', { minimumFractionDigits: 1, maximumFractionDigits: 1 }));

let builtFor = 0;
function buildMinutes() {
  el.minutes.innerHTML = '';
  for (let i = 0; i < L.minuteCount(s); i++) {
    const c = document.createElement('div');
    c.className = 'cell';
    c.innerHTML = `<span class="heat"></span><span class="v" hidden></span><span class="m">${i + 1}º min</span><span class="c">0</span>`;
    el.minutes.append(c);
  }
  builtFor = s.durationMin;
  el.minutes.classList.toggle('parcial', !!s.parcial);
}

let vistoKey = '';
function renderVistos(vs) {
  const missing = L.cantosToNextVisto(s);
  const key = `${s.vistoStep}|${vs.length}|${missing}|${s.finished}`;
  if (key === vistoKey) return;
  vistoKey = key;
  el.vistoSteps.forEach((b) => b.setAttribute('aria-checked', String(Number(b.dataset.step) === s.vistoStep)));
  const chips = vs.map((v) => `<span class="vchip"><b>${v.n}º</b>${fmtClock(Math.floor(v.ms / 1000))}</span>`);
  if (!s.finished) chips.push(`<span class="vchip next">${vs.length + 1}º: faltam ${missing}</span>`);
  if (s.finished && vs.length === 0) chips.push('<span class="vchip next">nenhum visto</span>');
  el.vistoList.innerHTML = chips.join('');
  el.vistoList.scrollLeft = el.vistoList.scrollWidth;
}

function render() {
  const now = Date.now();
  const durMs = s.durationMin * L.MS_MIN;
  const elapsed = L.elapsedMs(s, now);
  const remainingSec = Math.ceil((durMs - elapsed) / 1000);
  const running = L.isRunning(s);
  const started = L.hasStarted(s);
  const cur = L.minuteIndex(s, elapsed);

  el.timer.textContent = fmtClock(remainingSec);
  el.bar.style.width = `${(elapsed / durMs) * 100}%`;
  el.timerCard.classList.toggle('warn', running && remainingSec <= 10);
  el.timerCard.classList.toggle('done', s.finished);
  const modo = s.parcial ? `Parcial de ${fmtDur(s.durationMin)}` : '';
  el.status.textContent = s.finished ? (s.parcial ? `${modo} encerrada — resultado` : 'Tempo encerrado — resultado final')
    : running ? (s.parcial ? `${modo} · ${cur + 1}º minuto` : `Contando · ${cur + 1}º minuto de ${s.durationMin}`)
    : started ? (s.parcial ? `${modo} · pausada` : 'Pausado')
    : s.parcial ? `${modo} · toque em +1 ou Iniciar` : 'Toque em +1 ou Iniciar para começar';

  const st = L.stats(s, now);
  el.total.textContent = st.total;
  el.avg.textContent = fmtAvg(st.avg);
  el.forecast.textContent = st.forecast ?? '—';
  const provisional = st.provisional && st.forecast !== null;
  el.avgCard.classList.toggle('provisional', provisional);
  el.forecastCard.classList.toggle('provisional', provisional);

  if (builtFor !== s.durationMin) buildMinutes();
  const vs = L.vistos(s);
  renderVistos(vs);
  const vistoByMinute = {};
  for (const v of vs) (vistoByMinute[L.minuteIndex(s, v.ms)] ??= []).push(`V${v.n}`);

  const counts = L.perMinute(s);
  const max = Math.max(1, ...counts);
  [...el.minutes.children].forEach((cell, i) => {
    const badge = cell.querySelector('.v');
    badge.hidden = !vistoByMinute[i];
    badge.textContent = vistoByMinute[i]?.join(' ') ?? '';
    const reached = s.finished || i <= cur;
    cell.querySelector('.c').textContent = reached ? counts[i] : '–';
    cell.querySelector('.heat').style.height = `${(counts[i] / max) * 100}%`;
    cell.classList.toggle('current', !s.finished && started && i === cur);
    cell.classList.toggle('future', !reached || (!started && i === 0));
  });

  el.startPause.textContent = s.finished ? (s.parcial ? 'Nova parcial' : 'Nova roda') : running ? 'Pausar' : started ? 'Continuar' : 'Iniciar';
  el.forecastLabel.textContent = s.finished ? 'Resultado' : 'Previsão';
  el.plus.disabled = s.finished;
  // publicidade: clicável só com o contador parado (antes de iniciar, pausado ou no fim)
  el.anuncio.classList.toggle('travado', running);
  el.anuncio.setAttribute('aria-disabled', String(running));
  el.anuncio.tabIndex = running ? -1 : 0;
  el.reset.disabled = !started;
  el.reset.hidden = s.finished;
  shareBtn.hidden = !s.finished || !!s.parcial;
  el.durations.forEach((b) => {
    b.setAttribute('aria-checked', String(!s.parcial && Number(b.dataset.min) === s.durationMin));
    b.disabled = started;
  });
  el.parcialBtn.setAttribute('aria-checked', String(!!s.parcial));
  el.parcialBtn.disabled = started;
  el.parcialBtn.textContent = s.parcial ? fmtDur(s.durationMin) : 'Parcial';
  el.parcialBtn.setAttribute('aria-label', s.parcial ? `Contagem parcial de ${fmtDur(s.durationMin)}` : 'Contagem parcial');
  renderHistChip();
}

// ---------- histórico do pássaro (só neste celular) ----------
var hist = (() => { try { return H.parseHistory(localStorage.getItem(H.HISTORY_KEY)); } catch { return H.emptyHistory(); } })();

// Strike Pro: o mesmo código da câmera libera o histórico completo de todas as aves
const PASSE_KEY = 'contador-cantos.passe';
const lerPasse = () => { try { return JSON.parse(localStorage.getItem(PASSE_KEY) || 'null'); } catch { return null; } };
const proHistorico = () => CB.liberaHistorico(lerPasse());
// carência: calculada uma vez, quando esta versão abre pela primeira vez
var carencia = (() => {
  try {
    const salva = H.lerCarencia(localStorage.getItem(H.CARENCIA_KEY));
    if (salva) return salva;
    const nova = H.iniciarCarencia(hist, Date.now());
    localStorage.setItem(H.CARENCIA_KEY, JSON.stringify(nova));
    return nova;
  } catch { return null; }
})();
const lerAparelho = () => { try { return localStorage.getItem('contador-cantos.aparelho') || ''; } catch { return ''; } };
const baseApi = () => { try { return CB.escolherPixApi(location.hostname, localStorage.getItem('contador-cantos.pix-api') || '', CB.PIX_API); } catch { return ''; } };
const guardarPasseDe = (p, d) => localStorage.setItem(PASSE_KEY, JSON.stringify({ ...p, expira: d.expira, usos: d.usos ?? null, restam: d.restam ?? null }));
// Celulares únicos: uma vez por dia, com internet, avisa que este celular usou o app. Vai só um código
// aleatório, o sistema e se está instalado. Sem resposta, tenta de novo quando o app voltar à tela.
let avisandoUso = false;
async function avisarUso() {
  if (avisandoUso || document.visibilityState !== 'visible' || !navigator.onLine || CB.ehRobo(navigator)) return;
  const MARCA = 'contador-cantos.uso';
  avisandoUso = true;
  try {
    const base = baseApi();
    if (!/^https:\/\//.test(base) || (CB.hostDeTeste(location.hostname) && base === CB.PIX_API)) return; // teste não entra na conta
    const dia = CB.diaBR();
    const instalado = isInstalled();
    if (!CB.deveAvisarUso(localStorage.getItem(MARCA), dia, instalado)) return;
    let ap = lerAparelho();
    if (!ap) {
      ap = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      localStorage.setItem('contador-cantos.aparelho', ap);
    }
    const r = await fetch(`${base}/uso`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, keepalive: true,
      body: JSON.stringify({ aparelho: ap, sistema: systemName, instalado }),
    });
    if (r.ok) localStorage.setItem(MARCA, `${dia}|${instalado ? 1 : 0}`);
  } catch { /* sem internet ou sem armazenamento: fica para depois */ } finally { avisandoUso = false; }
}
avisarUso();
document.addEventListener('visibilitychange', avisarUso);
window.addEventListener('online', avisarUso);

// confere em silêncio, com internet, se o código ainda vale (cancelado por estorno some daqui); depois sincroniza a nuvem
(async () => {
  const p = lerPasse();
  const ap = lerAparelho();
  const base = baseApi();
  if (!p?.codigo || !ap || !base || base === 'fake' || !navigator.onLine) return;
  try {
    const r = await fetch(`${base}/passe`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ codigo: p.codigo, aparelho: ap }) });
    if (r.status === 404 || r.status === 409) localStorage.removeItem(PASSE_KEY);
    else if (r.ok) { const d = await r.json(); if (d?.ativo && d.expira) guardarPasseDe(p, d); }
  } catch { /* sem internet: vale o que está guardado */ }
  sincronizarNuvem();
})();

// ---------- histórico na nuvem (Strike Pro) ----------
// Com o código válido, cada roda salva (ou apagada) vai para a nuvem; em outro celular, entrando com o
// mesmo código, o histórico volta. Sem internet, fica para a próxima vez que o app abrir ou voltar o sinal.
var nuvem = { estado: '', quando: 0 }; // estado: '' | salvando | ok | offline | erro | cheio
let nuvemRodando = null;
let nuvemDeNovo = false;
let nuvemTimer = 0;
function agendarNuvem() {
  clearTimeout(nuvemTimer);
  nuvemTimer = setTimeout(sincronizarNuvem, 2000);
}
function sincronizarNuvem() {
  if (nuvemRodando) { nuvemDeNovo = true; return nuvemRodando; }
  nuvemRodando = (async () => {
    try { do { nuvemDeNovo = false; await nuvemUmaVez(); } while (nuvemDeNovo); } finally { nuvemRodando = null; }
  })();
  return nuvemRodando;
}
function mostrarNuvem(estado) {
  nuvem = { estado, quando: estado === 'ok' ? Date.now() : nuvem.quando };
  const n = $('histNota');
  if (n && histDlg?.open) n.innerHTML = textoNotaHist();
}
async function nuvemUmaVez() {
  const p = lerPasse();
  const ap = lerAparelho();
  const base = baseApi();
  if (!CB.liberaHistorico(p) || !ap || !base || base === 'fake') return;
  if (!navigator.onLine) { mostrarNuvem('offline'); return; }
  let est;
  try { est = N.lerEstado(localStorage.getItem(N.NUVEM_KEY), p.codigo); } catch { return; }
  let mudouAqui = false;
  mostrarNuvem('salvando');
  for (let volta = 0; volta < 40; volta++) {
    const enviado = N.mudancas(hist, est.foto);
    let r, d;
    try {
      r = await fetch(`${base}/historico`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo: p.codigo, aparelho: ap, anterior: est.anterior || undefined, desde: N.desdeDo(est, volta === 0), rodas: enviado.rodas, apagadas: enviado.apagadas }),
      });
      d = await r.json();
    } catch { mostrarNuvem('offline'); break; }
    if (!r.ok) {
      if (r.status === 404 || r.status === 409) localStorage.removeItem(PASSE_KEY); // cancelado ou o código foi para outros celulares
      else if (r.status === 410 && d?.expira) guardarPasseDe(p, d); // venceu: o histórico fica guardado na nuvem
      mostrarNuvem(d?.cheio ? 'cheio' : 'erro');
      if (r.status === 404 || r.status === 410) renderAposNuvem();
      break;
    }
    if (d?.expira) guardarPasseDe(p, d);
    const novo = N.aplicar(hist, d.rodas || [], enviado);
    if (novo !== hist) { hist = novo; saveHist(false); mudouAqui = true; }
    est = N.avancar(est, enviado, d);
    try { localStorage.setItem(N.NUVEM_KEY, JSON.stringify(est)); } catch { /* sem armazenamento */ }
    if (!enviado.resto && !d.mais) { mostrarNuvem('ok'); break; }
  }
  if (mudouAqui) { track('historico-nuvem-baixou'); renderAposNuvem(); }
}
// a nuvem trouxe rodas (ou o código venceu): atualiza o que está na tela
function renderAposNuvem() {
  render();
  if (!histDlg?.open) return;
  if (!$('histAveView').hidden && H.roundsByKey(hist, histAtual).length) openHistory(histAtual, true);
  else openBirdList(true);
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && Date.now() - nuvem.quando > 60_000) sincronizarNuvem();
});
window.addEventListener('online', () => sincronizarNuvem());

function saveHist(nuvemTambem = true) {
  try { localStorage.setItem(H.HISTORY_KEY, JSON.stringify(hist)); } catch { /* sem armazenamento */ }
  histKey = '';
  fillBirdNames();
  if (nuvemTambem) agendarNuvem();
}
function recordRound() {
  if (s.parcial) return; // parcial não vai para o histórico
  const r = H.roundFromSession(s, Date.now(), L.perMinute(s), L.vistos(s));
  const next = H.upsertRound(hist, r);
  if (next === hist) return;
  const nova = next.rounds.length > hist.rounds.length;
  hist = next;
  saveHist();
  if (nova) track('historico-roda-salva');
}
function fillBirdNames() {
  $('birdNames').innerHTML = H.knownBirds(hist).map((n) => `<option value="${escapeHtml(n)}"></option>`).join('');
}
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const mmss = (ms) => { const t = Math.round(ms / 1000); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };
var histChip = $('histChip');
var histKey = '';
function currentRoundId() {
  const r = s.finished ? H.roundFromSession(s, 0, [], []) : null;
  return r?.id ?? null;
}
function renderHistChip() {
  if (!histChip || !hist) return; // ainda carregando
  const k = `${H.birdKey(s.bird)}|${s.durationMin}|${s.finished}|${s.events.length}|${hist.rounds.length}`;
  if (k === histKey) return;
  histKey = k;
  const rounds = H.roundsOf(hist, s.bird);
  if (!rounds.length) { histChip.hidden = true; return; }
  const curId = currentRoundId();
  const cur = curId && rounds.find((r) => r.id === curId);
  let html;
  if (cur) {
    const c = H.compare(rounds, cur);
    html = c.kind === 'record' ? `🏆 <b>Novo recorde!</b> Antes: ${c.before}`
      : c.kind === 'first' ? '📒 Primeira roda salva no histórico'
      : c.diff > 0 ? `📈 <b>${c.diff} acima</b> da média dele (${c.avg})`
      : c.diff < 0 ? `📉 ${-c.diff} abaixo da média dele (${c.avg})` : `Na média dele (${c.avg})`;
  } else {
    const sm = H.summary(rounds);
    const d = sm[s.durationMin] ? s.durationMin : Number(Object.keys(sm)[0]);
    const x = sm[d];
    html = `📒 ${rounds.length} ${rounds.length === 1 ? 'roda' : 'rodas'} · recorde <b>${x.best}</b> · média ${x.avg} <span class="muted">(${d} min)</span>`;
  }
  histChip.innerHTML = `${html} <span class="hist-mais">›</span>`;
  histChip.hidden = false;
}

var histDlg = $('histDlg');
var histAtual = ''; // ave aberta (chave normalizada)
const fmtDate = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit' });
function showHistDlg(view) {
  $('histAvesView').hidden = view !== 'aves';
  $('histAveView').hidden = view !== 'ave';
  if (!histDlg.open) histDlg.showModal();
  $(view === 'aves' ? 'histAvesTitle' : 'histTitle').focus({ preventScroll: true });
  const topo = () => { histDlg.scrollTop = 0; };
  topo(); requestAnimationFrame(topo); setTimeout(topo, 120);
}
// lista de todas as aves (botão 📒 no topo)
// nota embaixo da lista: só neste celular (grátis) ou na nuvem (Strike Pro)
function textoNotaHist(vazia = H.birdsList(hist).length === 0) {
  const sozinha = vazia ? '' : 'Cada roda que chega ao fim com o nome do pássaro entra aqui sozinha.';
  const p = lerPasse();
  if (!CB.liberaHistorico(p)) {
    return `Fica salvo só neste celular. ${sozinha}<button type="button" class="btn hist-nuvem-pro">☁️ Salvar na nuvem com o Strike Pro</button>`;
  }
  const st = { salvando: ' Salvando…', ok: ' Tudo salvo.', offline: ' Sem internet agora: salva quando o sinal voltar.',
    erro: ' Não deu para salvar agora; o app tenta de novo sozinho.', cheio: ' A nuvem encheu (5.000 rodas).' }[nuvem.estado] || '';
  return `☁️ <b>Salvo na nuvem</b> com o código <b>${escapeHtml(p.codigo)}</b>.${st} Em outro celular, entre com o mesmo código e o histórico volta. ${sozinha}`;
}
function openBirdList(silencioso = false) {
  if (!silencioso) track('historico-lista');
  $('histNota').innerHTML = textoNotaHist();
  const aves = H.birdsList(hist);
  $('histAves').innerHTML = aves.length ? aves.map((b) => {
    const rec = [15, 10].filter((d) => b.best[d]).map((d) => `<b>${b.best[d]}</b> em ${d} min`).join(' · ');
    return `<li><button type="button" class="hist-ave" data-key="${escapeHtml(b.key)}">
      <span class="hist-ave-nome">${escapeHtml(b.bird)}</span>
      <span class="muted">${b.count} ${b.count === 1 ? 'roda' : 'rodas'} · recorde ${rec} · última ${fmtDate(b.last)}</span>
      <span class="hist-mais" aria-hidden="true">›</span></button></li>`;
  }).join('') : '<li class="hist-vazio">Nenhuma roda salva ainda.<br>Escreva o nome do pássaro (antes ou depois de contar): quando a roda terminar, ela entra aqui sozinha.</li>';
  showHistDlg('aves');
}
// histórico de uma ave
// rodas desta ave que aparecem: todas com o Pro ou na carência; senão as últimas 5
function visiveisDa(key) {
  const todas = H.roundsByKey(hist, key);
  const pro = proHistorico();
  const carenciaAte = !pro && H.emCarencia(carencia, key, Date.now()) ? carencia.ate : 0;
  return { todas, pro, carenciaAte, ...H.rodasVisiveis(todas, pro || !!carenciaAte) };
}
function openHistory(key, silencioso = false) {
  const vis = visiveisDa(key);
  const todas = vis.todas;
  if (!todas.length) return openBirdList(silencioso);
  const rounds = vis.rodas;
  histAtual = key;
  if (!silencioso) {
    track('historico-aberto');
    if (vis.trancadas) track('historico-trancado');
  }
  $('histTitle').textContent = todas[0].bird;
  $('histSub').textContent = ` · ${todas.length} ${todas.length === 1 ? 'roda salva' : 'rodas salvas'}`;
  // recorde e média contam todas as rodas (igual ao resumo da tela de contagem, que é grátis)
  const sm = H.summary(todas);
  $('histCards').innerHTML = [15, 10].filter((d) => sm[d]).map((d) => `
    <div class="hist-card"><span class="muted">${d} min · ${sm[d].count} ${sm[d].count === 1 ? 'roda' : 'rodas'}</span>
    <div><b class="num">${sm[d].best}</b><small>recorde</small></div><div><b class="num">${sm[d].avg}</b><small>média</small></div></div>`).join('');
  // evolução: últimas 12 rodas do tempo mais usado
  const d = [15, 10].sort((a, b) => (sm[b]?.count ?? 0) - (sm[a]?.count ?? 0))[0];
  const serie = rounds.filter((r) => r.durationMin === d).slice(0, 12).reverse();
  const smVis = H.summary(rounds);
  const max = Math.max(1, ...serie.map((r) => r.total));
  const W = 260, Hh = 90, bw = W / Math.max(serie.length, 6);
  $('histChart').innerHTML = serie.length < 2 ? '' : `<p class="muted hist-chart-tit">Evolução nas rodas de ${d} min</p>
    <svg class="hist-chart" viewBox="0 0 ${W} ${Hh + 16}" aria-hidden="true">${serie.map((r, i) => {
      const h = Math.max(3, (r.total / max) * Hh), x = i * bw + bw * 0.15;
      return `<rect class="${r.total === smVis[d].best ? 'top' : ''}" x="${x}" y="${Hh - h}" width="${bw * 0.7}" height="${h}" rx="3"/>`
        + `<text x="${x + bw * 0.35}" y="${Hh + 12}" text-anchor="middle">${r.total}</text>`;
    }).join('')}</svg>`;
  // por dia: a de 10 (classificatória) e a de 15 (final) da ave no mesmo dia ficam juntas
  let i = 0;
  const dataLonga = (t) => new Date(t).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const aviso = vis.carenciaAte
    ? `<li class="hist-aviso">🎁 <span>Histórico completo liberado até <b>${dataLonga(vis.carenciaAte)}</b>. Depois ficam as últimas ${H.RODAS_GRATIS} rodas grátis, ou todas com o <b>Strike Pro</b>.</span></li>`
    : vis.pro && todas.length > H.RODAS_GRATIS ? '<li class="hist-aviso pro">⭐ <span><b>Strike Pro</b>: histórico completo e salvo na nuvem</span></li>' : '';
  const trancado = !vis.trancadas ? '' : `<li class="hist-trancado">
      <span class="hist-cadeado" aria-hidden="true">🔒</span>
      <span><b>${vis.trancadas} ${vis.trancadas === 1 ? 'roda mais antiga' : 'rodas mais antigas'}</b><small>Continuam guardadas neste celular. O grátis mostra as últimas ${H.RODAS_GRATIS}.</small></span>
      <button type="button" class="btn primary hist-pro">⭐ Ver com o Pro</button></li>`;
  $('histList').innerHTML = aviso + H.byDay(rounds, fmtDate).map((dia) => `
    <li class="hist-dia"><span>${dia.day}</span>${dia.dez != null && dia.quinze != null
      ? `<span><b class="num">${dia.dez}</b> nos dez · <b class="num">${dia.quinze}</b> nos quinze</span>` : ''}</li>`
    + dia.rounds.map((r) => { i++; return `
    <li${r.total === sm[r.durationMin].best ? ' class="top"' : ''}>
      <button type="button" class="hist-abrir" aria-expanded="false" aria-controls="histMin${i}">
        <span class="hist-data">${fmtHora(r.at)}<small>${r.durationMin} min</small></span>
        <b class="num">${r.total}</b>
        <span class="muted hist-v">${r.vistos.length ? `1º visto ${mmss(r.vistos[0])}` : 'sem visto'}</span>
        <span class="hist-seta" aria-hidden="true">▾</span>
      </button>
      <button type="button" class="hist-del" data-id="${escapeHtml(r.id)}" aria-label="Apagar esta roda">✕</button>
      <div class="hist-det" id="histMin${i}" hidden>
        <div class="minutes hist-minutos">${minutosDaRoda(r)}</div>
        <button type="button" class="btn share hist-share" data-id="${escapeHtml(r.id)}">Compartilhar esta roda</button>
      </div>
    </li>`; }).join('')).join('') + trancado;
  // "Contar esta ave" só faz sentido se não for a ave que já está no contador
  $('histUsar').hidden = H.birdKey(s.bird) === key && !s.finished;
  showHistDlg('ave');
}
$('histBtn').addEventListener('click', openBirdList);
histChip.addEventListener('click', () => openHistory(H.birdKey(s.bird)));
$('histAves').addEventListener('click', (e) => { const b = e.target.closest('.hist-ave'); if (b) openHistory(b.dataset.key); });
$('histVoltar').addEventListener('click', openBirdList);
// grade "minuto a minuto" de uma roda salva (igual à da tela do contador)
function minutosDaRoda(r) {
  // só números: a roda pode ter vindo da nuvem, e o valor vai direto no HTML
  const pm = (r.perMinute || []).map((n) => Math.max(0, Math.floor(Number(n))) || 0);
  const max = Math.max(1, ...pm);
  const vPorMin = {};
  r.vistos.forEach((ms, k) => (vPorMin[Math.min(Math.floor(ms / 60000), r.durationMin - 1)] ??= []).push(`V${k + 1}`));
  return Array.from({ length: r.durationMin }, (_, i) => `<div class="cell"><span class="heat" style="height:${((pm[i] ?? 0) / max) * 100}%"></span>`
    + `${vPorMin[i] ? `<span class="v">${vPorMin[i].join(' ')}</span>` : ''}<span class="m">${i + 1}º min</span><span class="c">${pm[i] ?? 0}</span></div>`).join('');
}
const fmtHora = (t) => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
const nosDezQuinze = (dez, quinze) => [dez != null && `${dez} nos dez`, quinze != null && `${quinze} nos quinze`].filter(Boolean).join(' · ');
const RODAPE = 'Marcado com o Contador Strike: https://contadorstrike.app';
// compartilha só texto (WhatsApp etc.); sem compartilhar no aparelho, copia
// compartilha a imagem (ficha) com o texto junto; sem imagem no aparelho, manda só o texto; no computador, baixa a imagem e copia o texto
let compartilhando = false;
async function compartilhar(btn, gerar, text, evento) {
  if (compartilhando) return;
  compartilhando = true;
  const antes = btn.textContent;
  let file = null;
  try { file = await canvasToFile(await gerar(), 'contador-strike-historico.jpg'); } catch { /* sem imagem */ }
  try {
    if (file && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], text }); track(`${evento}-imagem`); }
    else if (navigator.share) { await navigator.share({ text }); track(`${evento}-texto`); }
    else {
      if (file) downloadFile(file);
      await navigator.clipboard?.writeText(text);
      track(`${evento}-download`);
      btn.textContent = 'Imagem baixada e texto copiado';
      setTimeout(() => { btn.textContent = antes; }, 2500);
    }
  } catch (err) {
    if (err?.name !== 'AbortError' && file) downloadFile(file);
  } finally { compartilhando = false; }
}
const vistosDaRoda = (r) => r.vistos.map((ms, k) => ({ n: k + 1, min: Math.min(Math.floor(ms / 60000), r.durationMin - 1), hora: mmss(ms) }));
function fichaDaRoda(r) {
  const dia = H.byDay(H.roundsByKey(hist, r.key), fmtDate).find((d) => d.rounds.includes(r));
  return renderRoundCard({ bird: r.bird, especie: currentSpecies(), quando: `${new Date(r.at).toLocaleDateString('pt-BR')} às ${fmtHora(r.at)}`,
    durationMin: r.durationMin, total: r.total, dez: r.durationMin === 15 ? dia?.dez ?? null : null,
    perMinute: r.perMinute || [], vistos: vistosDaRoda(r) });
}
function fichaDoHistorico(rounds) {
  return renderHistoryCard({ bird: rounds[0].bird, especie: currentSpecies(), total: rounds.length, resumo: H.summary(rounds),
    dias: H.byDay(rounds, fmtDate).map((d) => ({ date: d.day, dez: d.dez, quinze: d.quinze })) });
}
function textoDaRoda(r) {
  const sp = currentSpecies();
  const dia = H.byDay(H.roundsByKey(hist, r.key), fmtDate).find((d) => d.rounds.includes(r));
  const placar = r.durationMin === 15 && dia?.dez != null ? nosDezQuinze(dia.dez, r.total) : `${r.total} cantos em ${r.durationMin} minutos`;
  const link = R.linkDaRoda({
    ave: r.bird, especie: sp, min: r.durationMin, porMinuto: r.perMinute || [],
    dez: r.durationMin === 15 ? dia?.dez ?? null : null, total: r.total, quando: r.at,
  });
  return [`🔥 ${sp ? sp + ' ' : ''}${r.bird}: ${placar}`, `📅 ${new Date(r.at).toLocaleDateString('pt-BR')} às ${fmtHora(r.at)}`,
    `📊 Veja a roda minuto a minuto: ${link}`, 'Marcado com o Contador Strike'].join('\n');
}
function textoDoHistorico(rounds) {
  const sp = currentSpecies();
  const sm = H.summary(rounds);
  const tem = (m, f) => (sm[m] ? sm[m][f] : null);
  const dias = H.byDay(rounds, fmtDate).slice(0, 10).map((d) => `• ${d.day}: ${nosDezQuinze(d.dez, d.quinze)}`);
  return [`📒 Histórico de ${rounds[0].bird}${sp ? ` (${sp})` : ''}`,
    `🏆 Recorde: ${nosDezQuinze(tem(10, 'best'), tem(15, 'best'))}`, `📊 Média: ${nosDezQuinze(tem(10, 'avg'), tem(15, 'avg'))}`,
    '', ...dias, '', RODAPE].join('\n');
}
$('histShare').addEventListener('click', (e) => {
  const rounds = visiveisDa(histAtual).rodas;
  if (rounds.length) compartilhar(e.currentTarget, () => fichaDoHistorico(rounds), textoDoHistorico(rounds), 'historico-compartilhar');
});
// "Ver com o Pro": fecha o histórico (a tela do Pix fica por cima de tudo) e volta para a mesma ave depois
function abrirPro() {
  const ave = histAtual;
  track('historico-ver-pro');
  histDlg.close();
  aoFecharCamera = () => { if (ave && H.roundsByKey(hist, ave).length) openHistory(ave); };
  abrirCamera({ loja: true });
}
// grátis: "Salvar na nuvem com o Strike Pro" (também é por aqui que o celular novo entra com o código)
$('histNota').addEventListener('click', (e) => {
  if (!e.target.closest('.hist-nuvem-pro')) return;
  track('historico-nuvem-pro');
  histDlg.close();
  aoFecharCamera = () => openBirdList();
  abrirCamera({ loja: true });
});
$('histList').addEventListener('click', (e) => {
  if (e.target.closest('.hist-pro')) { abrirPro(); return; }
  const sh = e.target.closest('.hist-share');
  if (sh) {
    const r = hist.rounds.find((x) => x.id === sh.dataset.id);
    if (r) compartilhar(sh, () => fichaDaRoda(r), textoDaRoda(r), 'historico-roda-compartilhar');
    return;
  }
  const ab = e.target.closest('.hist-abrir');
  if (ab) {
    const aberto = ab.getAttribute('aria-expanded') === 'true';
    ab.setAttribute('aria-expanded', String(!aberto));
    $(ab.getAttribute('aria-controls')).hidden = aberto;
    if (!aberto) track('historico-minutos');
    return;
  }
  const b = e.target.closest('.hist-del'); if (!b) return;
  if (!confirm('Apagar esta roda do histórico?')) return;
  hist = H.removeRound(hist, b.dataset.id); saveHist(); render();
  openHistory(histAtual);
});
$('histClear').addEventListener('click', () => {
  const nome = H.roundsByKey(hist, histAtual)[0]?.bird || '';
  if (!confirm(`Apagar todo o histórico de ${nome}${proHistorico() ? ' (neste celular e na nuvem)' : ' neste celular'}?`)) return;
  hist = H.removeBird(hist, histAtual); saveHist(); render();
  openBirdList();
});
// coloca o nome da ave no contador (sem precisar digitar)
$('histUsar').addEventListener('click', () => {
  const nome = H.roundsByKey(hist, histAtual)[0]?.bird || '';
  if (!nome) return;
  track('historico-contar-ave');
  // roda encerrada: já prepara uma roda nova com esta ave; antes ou durante a roda: só troca o nome
  update(s.finished ? L.renew(s, nome) : L.setBird(s, nome));
  el.bird.value = s.bird;
  histDlg.close();
});
fillBirdNames();
if (s.finished) recordRound(); // roda que terminou com o app fechado

// ---------- sugestão de produto ao fim da prova ----------
const OFFERS_SEEN_KEY = 'contador-cantos.anuncios-vistos';
const offerDlg = $('offer');
let offerShown = null;
function showOffer() {
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem(OFFERS_SEEN_KEY)) || {}; } catch { /* sem armazenamento */ }
  const total = s.events.length;
  const p = pickOffer(s.durationMin, total, seen, undefined, undefined, currentSpecies());
  // segurança: só abre links https (evita "javascript:" ou endereços estranhos por engano)
  if (!p || !/^https:\/\//i.test(p.link)) return false;
  offerShown = p;
  seen[p.id] = Date.now();
  try { localStorage.setItem(OFFERS_SEEN_KEY, JSON.stringify(seen)); } catch { /* sem armazenamento */ }

  const hint = tierFor(s.durationMin, total) === 'saude'
    ? 'Pássaro cantando pouco pode estar em muda ou precisando de reforço.'
    : 'Seu pássaro pode render mais!';
  $('offerResult').textContent = `Resultado: ${total} cantos em ${s.durationMin} minutos. ${hint}`;
  $('offerName').textContent = p.name;
  $('offerText').textContent = p.text || '';
  const img = $('offerImg');
  img.hidden = !p.image;
  if (p.image) { img.src = p.image; img.alt = p.name; }
  $('offerLink').href = p.link;
  $('offerLink').textContent = p.cta || 'Ver produto';
  track(`produto-${p.id}-mostrou`);
  // espera o alerta de fim de tempo antes de abrir
  setTimeout(() => { if (!offerDlg.open) offerDlg.showModal(); }, 1500);
  return true;
}
$('offerLink').addEventListener('click', () => {
  if (offerShown) track(`produto-${offerShown.id}-clicou`);
  offerDlg.close();
});

// ---------- arte de resultado ("Monte sua arte") ----------
// Ao tocar em Compartilhar, abre a tela com prévia, tema, espécie e campos opcionais.
// Preferências (tema, espécie, proprietário, plantel, cidade) ficam lembradas no celular.
const ART_KEY = 'contador-cantos.arte';
const shareBtn = $('share');
const artDlg = $('arte');
const artPreview = $('artePreview');
const artInputs = {
  bird: $('arteBird'), especie: $('arteEspecie'), outra: $('arteEspecieOutra'), outraWrap: $('arteOutraWrap'),
  owner: $('arteOwner'), plantel: $('artePlantel'), cidade: $('arteCidade'),
};
const temaBtns = [...document.querySelectorAll('.tema-btn')];
let artPrefs = { tema: 'esmeralda', especie: '', especieOutra: '', owner: '', plantel: '', cidade: '' };
try { artPrefs = { ...artPrefs, ...(JSON.parse(localStorage.getItem(ART_KEY)) || {}) }; } catch { /* sem armazenamento */ }
function saveArtPrefs() {
  try { localStorage.setItem(ART_KEY, JSON.stringify(artPrefs)); } catch { /* sem armazenamento */ }
}
function currentSpecies() {
  return artPrefs.especie === 'Outra' ? String(artPrefs.especieOutra || '').trim() : artPrefs.especie;
}

// opções de espécie
artInputs.especie.innerHTML = '';
for (const [value, label] of [['', 'Escolha a espécie'], ...SPECIES.map((x) => [x, x]), ['Outra', 'Outra…']]) {
  const o = document.createElement('option');
  o.value = value; o.textContent = label;
  artInputs.especie.append(o);
}

function dezCount() {
  return s.events.filter((ms) => ms < 10 * L.MS_MIN).length;
}

// Placar da arte: começa só com o que foi marcado no app (roda de 10 → só "nos dez";
// roda de 15 → dez e quinze). A pessoa pode corrigir ou completar a cantada que não
// marcou no app. A correção vale só para esta roda e não é salva.
const placarInputs = { dez: $('arteDez'), quinze: $('arteQuinze'), reset: $('artePlacarReset') };
let placarEdit = null; // { key, dez, quinze } ou null = usar o do app
function roundKey() { return `${s.durationMin}|${s.events.length}|${s.events.at(-1) ?? ''}`; }
function appPlacar() {
  return s.durationMin === 15
    ? { dez: dezCount(), quinze: s.events.length }
    : { dez: s.events.length, quinze: null };
}
function placarEdited() { return !!placarEdit && placarEdit.key === roundKey(); }
function currentPlacar() { return placarEdited() ? placarEdit : appPlacar(); }
function parseCount(v) {
  const n = parseInt(String(v).trim(), 10);
  return Number.isFinite(n) && n >= 0 ? Math.min(n, 999) : null;
}
function fillPlacar() {
  const p = currentPlacar();
  placarInputs.dez.value = p.dez ?? '';
  placarInputs.quinze.value = p.quinze ?? '';
  const a = appPlacar();
  placarInputs.reset.hidden = p.dez === a.dez && p.quinze === a.quinze;
}
for (const input of [placarInputs.dez, placarInputs.quinze]) {
  input.addEventListener('input', () => {
    placarEdit = { key: roundKey(), dez: parseCount(placarInputs.dez.value), quinze: parseCount(placarInputs.quinze.value) };
    const a = appPlacar();
    placarInputs.reset.hidden = placarEdit.dez === a.dez && placarEdit.quinze === a.quinze;
    scheduleArt();
  });
}
placarInputs.reset.addEventListener('click', () => {
  placarEdit = null;
  fillPlacar();
  refreshArt();
});

function artData() {
  const pm = L.perMinute(s);
  const p = currentPlacar();
  const a = appPlacar();
  // melhor minuto só quando a cantada da duração marcada no app não foi alterada
  const appKey = s.durationMin === 15 ? 'quinze' : 'dez';
  const best = p[appKey] === a[appKey] ? Math.max(0, ...pm) : 0;
  return {
    bird: s.bird,
    especie: currentSpecies(),
    durationMin: s.durationMin,
    total: s.events.length,
    dez: p.dez,
    quinze: p.quinze,
    melhorQtd: best,
    melhorMin: pm.indexOf(best) + 1,
    date: new Date().toLocaleDateString('pt-BR'),
    owner: String(artPrefs.owner || '').trim(),
    plantel: String(artPrefs.plantel || '').trim(),
    cidade: String(artPrefs.cidade || '').trim(),
  };
}

let artFile = null;
let artSeq = 0;
let artUrl = '';
let artPending = null;
function refreshArt() {
  const seq = ++artSeq;
  artFile = null;
  artDlg.classList.add('rendering');
  artPending = (async () => {
    try {
      const canvas = await renderArt(artData(), artPrefs.tema);
      const file = await canvasToFile(canvas);
      if (seq !== artSeq) return null;
      artFile = file;
      if (artUrl) URL.revokeObjectURL(artUrl);
      artUrl = URL.createObjectURL(file);
      artPreview.src = artUrl;
      return file;
    } catch { return null; } finally {
      if (seq === artSeq) artDlg.classList.remove('rendering');
    }
  })();
  return artPending;
}
let artTimer = 0;
function scheduleArt() { clearTimeout(artTimer); artTimer = setTimeout(refreshArt, 250); }

function fillArtForm() {
  artInputs.bird.value = s.bird;
  artInputs.especie.value = artPrefs.especie || '';
  artInputs.outra.value = artPrefs.especieOutra || '';
  artInputs.outraWrap.hidden = artPrefs.especie !== 'Outra';
  artInputs.owner.value = artPrefs.owner || '';
  artInputs.plantel.value = artPrefs.plantel || '';
  artInputs.cidade.value = artPrefs.cidade || '';
  fillPlacar();
  temaBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.tema === artPrefs.tema)));
}

temaBtns.forEach((b) => b.addEventListener('click', () => {
  artPrefs.tema = b.dataset.tema;
  temaBtns.forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  saveArtPrefs();
  refreshArt();
}));
artInputs.bird.addEventListener('input', () => {
  update(L.setBird(s, artInputs.bird.value));
  el.bird.value = s.bird;
  scheduleArt();
});
artInputs.especie.addEventListener('change', () => {
  artPrefs.especie = artInputs.especie.value;
  artInputs.outraWrap.hidden = artPrefs.especie !== 'Outra';
  saveArtPrefs();
  refreshArt();
});
for (const [key, input] of [['especieOutra', artInputs.outra], ['owner', artInputs.owner], ['plantel', artInputs.plantel], ['cidade', artInputs.cidade]]) {
  input.addEventListener('input', () => { artPrefs[key] = input.value; saveArtPrefs(); scheduleArt(); });
}
// Enter nos campos não fecha a janela
artDlg.querySelector('form').addEventListener('submit', (e) => {
  if (e.submitter?.value !== 'close') e.preventDefault();
});
artDlg.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); e.target.blur(); }
});

shareBtn.addEventListener('click', () => {
  track('arte-aberta');
  fillArtForm();
  artDlg.showModal();
  refreshArt();
});

function shareText() {
  const name = s.bird.trim() || 'Meu pássaro';
  const sp = currentSpecies();
  const { dez, quinze } = currentPlacar();
  const placar = dez != null && quinze != null ? `${dez}-${quinze} (dez-quinze)`
    : quinze != null ? `${quinze} cantos em 15 minutos`
    : dez != null ? `${dez} cantos em 10 minutos`
    : `${s.events.length} cantos em ${s.durationMin} minutos`;
  const link = R.linkDaRoda({
    ave: name, especie: sp, min: s.durationMin, porMinuto: L.perMinute(s),
    dez: s.durationMin === 15 ? dez : null, total: quinze ?? dez ?? s.events.length, quando: Date.now(),
  });
  return `🔥 ${sp ? sp + ' ' : ''}${name}: ${placar}!\n📊 Veja a roda minuto a minuto: ${link}\nMarcado com o Contador Strike`;
}
function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
$('arteShare').addEventListener('click', async () => {
  track(`arte-tema-${artPrefs.tema}`);
  const file = artFile || await artPending;
  const text = shareText();
  try {
    if (file && navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], text });
      track('compartilhar-imagem');
    } else if (navigator.share) {
      await navigator.share({ text });
      track('compartilhar-texto');
    } else if (file) {
      downloadFile(file);
      track('compartilhar-download');
    }
  } catch (err) {
    // cancelado pela pessoa: não faz nada; outro erro: baixa a imagem
    if (err?.name !== 'AbortError' && file) downloadFile(file);
  }
});

// ---------- convite para notificações (OneSignal) ----------
// O cartão aparece ao abrir o app (ou ao voltar depois de um tempo) e no fim de uma roda que NÃO mostrou
// produto: no máximo 1 vez por dia, e 3 dias depois de um "Agora não". O sino no topo abre quando a pessoa quiser.
// O pedido oficial do celular só aparece se a pessoa tocar em "Quero receber".
const PUSH_ASKED_KEY = 'contador-cantos.push-convite';
const PUSH_NO_KEY = 'contador-cantos.push-recusou';
const pushDlg = $('push');
/** O aparelho aceita notificações e a pessoa ainda não permitiu nem bloqueou. */
function pushPossivel() {
  const OS = window.OneSignalReady;
  try { return !!OS && OS.Notifications.isPushSupported() && OS.Notifications.permissionNative === 'default'; } catch { return false; }
}
function pushEligible() {
  if (!pushPossivel()) return false;
  try { return podeConvidar(Number(localStorage.getItem(PUSH_ASKED_KEY)) || 0, Number(localStorage.getItem(PUSH_NO_KEY)) || 0); } catch { return false; }
}
function pushRecusou() { try { localStorage.setItem(PUSH_NO_KEY, String(Date.now())); } catch { /* sem armazenamento */ } }
function abrirConvite(origem, frase = '') {
  $('pushResult').textContent = frase;
  $('pushResult').hidden = !frase;
  track('push-convite-mostrou');
  track(`push-convite-${origem}`);
  if (origem !== 'sino') { try { localStorage.setItem(PUSH_ASKED_KEY, String(Date.now())); } catch { /* sem armazenamento */ } }
  pushDlg.showModal();
}
function showPushInvite() {
  if (!pushEligible()) return;
  const frase = `Boa roda! ${s.events.length} cantos em ${s.durationMin} minutos.`;
  setTimeout(() => { if (!pushDlg.open && !offerDlg.open && pushEligible()) abrirConvite('fim-da-roda', frase); }, 1500);
}
function mostrarSino() { $('sino').hidden = !pushPossivel(); }
window.addEventListener('onesignal-pronto', mostrarSino);
mostrarSino();
$('sino').addEventListener('click', () => { if (pushPossivel()) abrirConvite('sino'); else mostrarSino(); });
$('pushYes').addEventListener('click', () => {
  track('push-convite-sim');
  pushDlg.close();
  const OS = window.OneSignalReady;
  if (!OS) return;
  // precisa ser chamado direto no toque (exigência do iPhone)
  OS.Notifications.requestPermission()
    .then(() => { if (OS.Notifications.permission) track('push-permitiu'); else { track('push-negou'); pushRecusou(); } })
    .catch(() => {})
    .finally(mostrarSino);
});
$('pushNo').addEventListener('click', () => { track('push-convite-agora-nao'); pushRecusou(); pushDlg.close(); });

function loop() {
  const now = Date.now();
  const next = L.tick(s, now);
  if (next !== s) {
    s = next;
    save();
    // o tempo acabou: a roda vai para o histórico na hora (antes só entrava ao reabrir o app
    // ou ao mexer no nome, e aí podia ser salva com o nome da próxima ave)
    if (s.finished) recordRound();
    vibrate([300, 120, 300, 120, 300]);
    beep(660, 350, 3);
    if (s.finished && !s.parcial && !showOffer()) showPushInvite();
  } else if (L.isRunning(s) && !s.parcial && !warnedLastMinute && s.durationMin * L.MS_MIN - L.elapsedMs(s, now) <= L.MS_MIN) {
    warnedLastMinute = true;
    vibrate([120, 80, 120]);
    beep(990, 120, 2);
  }
  render();
}

render();
keepScreenOn();
setInterval(loop, 200);

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  // Quando uma versão nova do app assume, recarrega uma vez (a contagem fica salva).
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded) return;
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then((reg) => reg.update())
    .catch(() => {});
}

// ---------- resultado aberto por link (?r=...) ----------
// Quem recebe o link vê a roda do amigo minuto a minuto e o convite para contar a sua.
// O ?r= sai do endereço na hora, para não reabrir ao recarregar nem ir junto se instalar.
(function abrirRodaDoLink() {
  let params;
  try { params = new URLSearchParams(location.search); } catch { return; }
  const cod = params.get('r');
  if (cod == null) return;
  params.delete('r');
  const resto = params.toString();
  try { history.replaceState(null, '', location.pathname + (resto ? `?${resto}` : '') + location.hash); } catch { /* ok */ }
  const d = R.decodificar(cod);
  if (!d) { track('resultado-link-invalido'); return; }
  const dlg = $('rodaLink');
  $('rlNome').textContent = `${d.especie ? d.especie + ' ' : ''}${d.ave || 'Pássaro'}`;
  $('rlPlacar').textContent = R.placarTexto(d);
  const max = Math.max(1, ...d.porMinuto);
  const box = $('rlMinutos');
  box.replaceChildren(...d.porMinuto.map((n, i) => {
    const col = document.createElement('div');
    col.className = 'rl-col';
    const num = document.createElement('span');
    num.className = 'rl-n';
    num.textContent = n;
    const bar = document.createElement('i');
    bar.style.height = `${Math.round((n / max) * 100)}%`;
    const lab = document.createElement('span');
    lab.className = 'rl-m';
    lab.textContent = `${i + 1}º`;
    col.append(num, bar, lab);
    return col;
  }));
  box.setAttribute('aria-label', `Cantos por minuto: ${d.porMinuto.join(', ')}`);
  $('rlQuando').textContent = d.quando ? `Roda de ${new Date(d.quando).toLocaleDateString('pt-BR')} às ${fmtHora(d.quando)}` : '';
  $('rlContar').addEventListener('click', () => track('resultado-link-contar'), { once: true });
  dlg.showModal();
  track('resultado-link-aberto');
})();

// ---------- link da compra do Pro (?pro=1, usado nas notificações) ----------
// Abre direto a tela com o que vem no Pro e o preço. Não interrompe uma roda em andamento nem um Pix
// pela metade; quem já tem o Pro vai para o histórico. O ?pro= sai do endereço para não reabrir ao recarregar.
(function abrirProDoLink() {
  let params;
  try { params = new URLSearchParams(location.search); } catch { return; }
  if (params.get('pro') !== '1') return;
  params.delete('pro');
  const resto = params.toString();
  try { history.replaceState(null, '', location.pathname + (resto ? `?${resto}` : '') + location.hash); } catch { /* ok */ }
  track('link-pro');
  if (pixPendente || L.isRunning(s)) return;
  if (proHistorico()) openBirdList(true); else abrirCamera({ loja: true });
})();

// ---------- guia de primeiro uso ----------
$('help').addEventListener('click', () => startTour(track));
// Abre sozinho só para quem nunca viu e não tem roda em andamento.
if (!tourSeen() && !L.hasStarted(s)) {
  setTimeout(() => {
    const anyOpen = [...document.querySelectorAll('dialog')].some((d) => d.open);
    if (!anyOpen && !camAberta && !isTourOpen() && !L.hasStarted(s)) startTour(track);
  }, 700);
}

// ---------- convite de notificações ao abrir ----------
// Fica de fora: a primeira visita (guia), a abertura em que aparece o aviso de instalar, roda começada,
// câmera ou compra aberta, Pix pela metade e quem está digitando. Se não der agora, só na próxima abertura.
const jaConhecia = tourSeen();
let ultimoToque = 0;
document.addEventListener('pointerdown', () => { ultimoToque = Date.now(); }, { capture: true, passive: true });
function conviteLivre() {
  return document.visibilityState === 'visible' && nudgeFree() && nudge.hidden && !camAberta && !pixPendente
    && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
}
function convidarAoAbrir(tentativas = 8) {
  if (!conviteLivre()) return;
  // o OneSignal ainda carregando, ou a pessoa acabou de tocar na tela: espera um pouco
  if (!window.OneSignalReady || Date.now() - ultimoToque < 1500) {
    if (tentativas > 0) setTimeout(() => convidarAoAbrir(tentativas - 1), 1000);
    return;
  }
  if (pushEligible()) abrirConvite('ao-abrir');
}
const vaiAvisarInstalar = !isInstalled() && nudgeAllowed() && !!installGuide().nudge;
if (jaConhecia && !vaiAvisarInstalar) setTimeout(convidarAoAbrir, 1500);
// o app instalado costuma só "voltar" em vez de abrir de novo: depois de 30 min fora, vale como abertura
let saiuEm = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { saiuEm = Date.now(); return; }
  if (saiuEm && Date.now() - saiuEm > 30 * 60_000) setTimeout(convidarAoAbrir, 1500);
});

// ---------- bloqueios: menu do botão direito, F12 e atalhos de inspeção ----------
document.addEventListener('contextmenu', (e) => {
  if (!e.target.closest('input, textarea')) e.preventDefault();
});
document.addEventListener('keydown', (e) => {
  const k = e.key.toUpperCase();
  const ctrl = e.ctrlKey || e.metaKey;
  if (
    k === 'F12' ||
    (ctrl && e.shiftKey && ['I', 'J', 'C'].includes(k)) ||
    (ctrl && e.altKey && ['I', 'J', 'C'].includes(k)) ||
    (ctrl && k === 'U')
  ) e.preventDefault();
});
