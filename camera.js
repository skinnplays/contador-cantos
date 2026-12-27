// Parcial com câmera: filma a ave com o placar, a logo do criatório, o nome da ave e o
// proprietário desenhados por cima do vídeo, com o som do microfone.
// Tudo acontece no celular: a câmera vai para um <canvas>, o overlay é desenhado nele e
// o canvas é gravado (MediaRecorder). Nada é enviado para a internet.
//
// Depois de gravar aparece a PRÉVIA, propositalmente ruim (borrada, com "PRÉVIA" passeando
// e o placar coberto), para não servir se alguém gravar a tela. O vídeo limpo só sai ao aprovar.
// Quem já pagou ou tem código ativo vê a prévia limpa. Na prévia a pessoa escolhe se o placar
// vai por cima do vídeo final ou se o vídeo sai só com a imagem e o som.
import * as L from './logic.js';
import * as VS from './videos-salvos.js';
import * as CB from './cobranca.js';

// Cobrança Pix (R$ 1 por gravação, via Mercado Pago, servidor em pix-worker/).
// Vazio = sem cobrança (fase de teste). Preencher com o endereço do servidor ao ligar.
// Teste (só no PC ou na rede de casa, nunca no site): ?pix=fake simula um pagamento;
// ?pix=<endereço> usa outro servidor; ?pix=0 volta ao normal.
const PIX_API = CB.PIX_API;
const PIX_KEY = 'contador-cantos.pix-api';
const pixApi = () => CB.escolherPixApi(location.hostname, lerPref(PIX_KEY, ''), PIX_API);
// Pix gerado e ainda não confirmado (o vídeo fica guardado até o pagamento cair)
const PEND_KEY = 'contador-cantos.pix-pendente';
// últimos preços vistos (para mostrar no botão e na prévia, mesmo sem internet)
const PRECOS_KEY = 'contador-cantos.precos';
const precosSalvos = () => CB.lerPrecos(lerPref(PRECOS_KEY, ''));
const lerPendente = () => CB.lerPendente(lerPref(PEND_KEY, ''));
function limparPendente() { try { localStorage.removeItem(PEND_KEY); } catch { /* ok */ } }
const cobrando = () => !!pixApi();

// Pacote 30 dias ilimitado: o código de acesso fica guardado neste celular e funciona sem
// internet até vencer. Sem renovação automática: quando vence, a pessoa compra outro.
const PASSE_KEY = 'contador-cantos.passe';
const APARELHO_KEY = 'contador-cantos.aparelho';
const CUPOM_KEY = 'contador-cantos.cupom';
const DIA_MS = 86_400_000;
const lerPasse = () => { try { return JSON.parse(localStorage.getItem(PASSE_KEY) || 'null'); } catch { return null; } };
const passeAtivo = () => CB.passeVale(lerPasse());
// código com limite de vídeos: cada vídeo liberado gasta 1, conferido no servidor (precisa de internet)
const passeLimitado = () => passeAtivo() && CB.limitado(lerPasse());
const precisaPagar = () => cobrando() && !pago && !passeAtivo();
// ainda falta liberar (pagando ou gastando 1 do código com limite)
const precisaLiberar = () => cobrando() && !pago && (!passeAtivo() || passeLimitado());
const reais = (v) => `R$ ${Number(v).toFixed(2).replace('.', ',').replace(/,00$/, '')}`;
const dataCurta = (iso) => new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' });
// r: resposta do servidor ({usos, restam} só nos códigos com limite de vídeos)
function guardarPasse(codigo, expira, r = {}) {
  salvarPref(PASSE_KEY, JSON.stringify({ codigo, expira, usos: r.usos ?? null, restam: r.restam ?? null }));
}
function aparelho() {
  let id = lerPref(APARELHO_KEY, '');
  if (!id) { id = VS.novoId(); salvarPref(APARELHO_KEY, id); }
  return id;
}
// texto da prévia sobre a cobrança (pacote ativo, perto de vencer, vencido ou avulso)
function textoCobranca() {
  const p = lerPasse();
  if (passeAtivo()) return CB.textoPasse(p);
  const gratis = CB.textoPreviaGratis(precosSalvos());
  if (p && CB.limitado(p) && Date.parse(p.expira) > Date.now()) return `Seu código já liberou todos os vídeos dele. ${gratis}`;
  return p ? `Seu pacote venceu em ${dataCurta(p.expira)}. ${gratis}` : gratis;
}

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
let comPlacar = true; // placar, nome e logo desenhados no vídeo final (a pessoa escolhe na prévia)
let corte = { ini: 0, fim: 0 }; // trecho escolhido (s)
let exportando = null; // preparação do trecho em andamento
let salvoId = null; // vídeo aberto da lista "para liberar depois"
let gravId = null; // id desta gravação (o código com limite não gasta de novo o mesmo vídeo)
let autoId = null; // vídeo guardado sozinho antes de ir pagar no banco (some depois de entregue)
let ident = null; // ave / proprietário / espécie gravados junto (vídeo guardado)
let lojaHistorico = false; // loja aberta pelo "Ver com o Pro" do histórico
let pago = null; // id do Pix pago para esta gravação (libera todas as exportações dela)
let hctx = null; // camada do placar na tela (não gravada)
let eventos = []; // momento (s no vídeo) de cada canto marcado
let sessDur = 0; // duração da parcial (s)
let offsetEv = 0;
let rafPv = 0;
let melhor = null; // melhor trecho do tamanho escolhido { ini, fim, n }
// Gravação livre: grava até o limite (ou até tocar em Parar); depois escolhe o trecho.
const LIMITE_KEY = 'contador-cantos.camera-limite';
const LIMITES = [5, 10, 15]; // minutos
const JANELAS = [60, 120, 180, 300]; // tamanhos de trecho sugeridos (s)
let limiteMin = 15;
let janela = 60; // tamanho do melhor trecho (s)
let evLive = []; // cantos da gravação em andamento (s desde o início do vídeo)
let editando = false; // a parte de escolher outro trecho está aberta
let semInternet = false; // o Pix não carregou: oferece guardar e pagar depois
const APAGAR = 'Apagar este vídeo';
// Formato do vídeo: segue o celular (em pé ou deitado) até começar a gravar, depois fica fixo.
let qual = QUALIDADES[lerPref(QUAL_KEY, 'fhd')] ? lerPref(QUAL_KEY, 'fhd') : 'fhd';
let horiz = false;
let W = 720;
let H = 1280;
let ESC = QUALIDADES[qual].esc;
// Ajustes da câmera (lente, zoom, foco, luz, lanterna): só o que o aparelho oferece aparece na tela.
let track = null;
// 60 quadros por segundo quando a câmera do celular aguenta (na mesma resolução); senão 30.
let fps = 30;
let fpsRec = 30; // do vídeo que está na prévia
let basicas = {}; // resolução e fps que valem mesmo quando o usuário mexe em zoom/luz/foco
const taxa = (f) => Math.round(QUALIDADES[qual].bitrate * (f > 30 ? 1.5 : 1));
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
        <button type="button" class="cam-tab cam-foco-solta" aria-label="Foco travado. Toque para voltar ao foco automático" hidden>🔒 Foco ✕</button>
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
      <p class="cam-nome-previa" aria-live="polite"></p>
      <button type="button" class="btn primary cam-pronto">✓ Pronto</button>
      <button type="button" class="btn primary cam-rec">● GRAVAR</button>
      <p class="cam-loja-info" hidden></p>
      <button type="button" class="btn ghost cam-loja" hidden></button>
      <button type="button" class="cam-ajustes-btn" aria-expanded="false"></button>
      <div class="cam-ajustes" hidden>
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
      <div class="cam-qual cam-limite" role="radiogroup" aria-label="Tempo máximo de gravação">
        <span>Gravar até</span>
        ${LIMITES.map((m) => `<button type="button" role="radio" data-l="${m}">${m} min</button>`).join('')}
      </div>
      <p class="cam-limite-info"></p>
      </div>
      <button type="button" class="btn ghost cam-videos" hidden>📼 Vídeos para liberar</button>
    </div>
    <button type="button" class="cam-parar" hidden>■ Parar gravação</button>
    <div class="cam-count" hidden>
      <button type="button" class="btn minus cam-minus" aria-label="−1 canto (retirar)">−1</button>
      <button type="button" class="btn plus cam-plus" aria-label="+1 canto"><span class="plus-big">+1</span> <span class="plus-sub">canto</span></button>
    </div>
    <div class="cam-lista" hidden>
      <h2 class="cam-lista-tit">Vídeos para liberar</h2>
      <p class="cam-lista-sub"></p>
      <ul class="cam-lista-itens"></ul>
      <button type="button" class="btn ghost cam-lista-voltar">Voltar para a câmera</button>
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
      <p class="cam-corte-info"></p>
      <p class="cam-pv-info"></p>
      <label class="cam-hud-opc"><input type="checkbox" class="cam-hud-chk" checked> Placar e nome da ave por cima do vídeo</label>
      <div class="cam-pv-row">
        <button type="button" class="btn primary cam-approve">Liberar vídeo</button>
        <button type="button" class="btn ghost cam-editar" aria-expanded="false">✂ Escolher outro trecho</button>
      </div>
      <div class="cam-corte" hidden>
        <div class="cam-janela" role="radiogroup" aria-label="Tamanho do melhor trecho">
          <span>Melhor trecho de</span>
          ${JANELAS.map((j) => `<button type="button" role="radio" data-j="${j}">${j / 60} min</button>`).join('')}
        </div>
        <button type="button" class="cam-todo" hidden>Usar o vídeo todo</button>
        <p class="cam-corte-dica">Ou pause no ponto que quiser e toque:</p>
        <div class="row">
          <button type="button" class="btn ghost cam-ini">⇤ Início aqui</button>
          <button type="button" class="btn ghost cam-fim">Fim aqui ⇥</button>
        </div>
        <button type="button" class="btn ghost cam-melhor" hidden></button>
      </div>
      <button type="button" class="btn ghost cam-depois" hidden>⏳ Liberar depois (sem internet agora)</button>
      <div class="cam-lembrete" hidden>
        <p class="cam-lembrete-tit">✓ Vídeo guardado no celular</p>
        <p class="cam-lembrete-txt">Pague e libere quando tiver internet, em <b>Vídeos para liberar</b>. Fica guardado por ${VS.VALIDADE_DIAS} dias.</p>
        <label class="cam-lembrete-hora">Lembrar às <input type="time" class="cam-hora"></label>
        <button type="button" class="btn primary cam-agenda">📅 Pôr lembrete na agenda</button>
        <button type="button" class="btn ghost cam-nova">Nova parcial</button>
      </div>
      <div class="cam-pix" hidden>
        <div class="cam-pix-planos">
          <div class="cam-pro-lista">
            <p class="cam-pro-tit">⭐ Strike Pro</p>
            <ul>
              <li><b>Vídeos à vontade</b> da parcial, com ou sem placar</li>
              <li><b>Melhor minuto</b> achado sozinho pelo app</li>
              <li><b>Logo do criatório</b> e nome da ave no vídeo</li>
              <li><b>Histórico completo</b>: todas as rodas de cada ave</li>
              <li><b>Salvo na nuvem</b>: trocou de celular, está tudo lá</li>
              <li>Vale em <b>2 celulares</b></li>
            </ul>
            <p class="cam-pro-obs">Pago uma vez no Pix. Sem renovação automática.</p>
          </div>
          <p class="cam-renova" hidden>Os planos Pro <b>renovam o seu código <span class="cam-renova-cod"></span></b>: o histórico continua. <button type="button" class="cam-renova-nao">Quero um código novo</button></p>
          <p class="cam-pix-tit cam-pix-escolha">Escolha uma opção:</p>
          <button type="button" class="btn primary cam-plano cam-plano-pacote"><span>⭐ Strike Pro 30 dias<small>vídeos à vontade e histórico completo</small></span><b class="cam-preco-pacote"></b></button>
          <div class="cam-planos-extra"></div>
          <button type="button" class="btn primary cam-plano cam-plano-video"><span>Só este vídeo</span><b class="cam-preco-video"></b></button>
          <details class="cam-pix-temcod">
            <summary>Tenho cupom ou código</summary>
            <div class="cam-pix-linha">
              <input class="cam-cupom" type="text" placeholder="Digite aqui" autocapitalize="characters" autocomplete="off" maxlength="20" aria-label="Cupom de desconto ou código do pacote">
              <button type="button" class="btn ghost cam-cupom-ok">Usar</button>
            </div>
            <a class="cam-pix-ajuda cam-perdi" href="${CB.linkPerdiCodigo()}" target="_blank" rel="noopener">Perdi meu código</a>
          </details>
        </div>
        <div class="cam-pix-pagar" hidden>
          <p class="cam-pix-tit">Pague <b class="cam-pix-valor"></b> no Pix</p>
          <ol class="cam-pix-passos">
            <li><button type="button" class="btn primary cam-pix-copiar">Copiar código Pix</button></li>
            <li>Abra o <b>app do seu banco</b>, vá em <b>Pix</b> e depois em <b>Pix Copia e Cola</b>.</li>
            <li>Cole o código e pague.</li>
            <li><b>Volte para cá.</b> O vídeo fica pronto sozinho.</li>
          </ol>
          <input class="cam-pix-codigo" type="text" readonly aria-label="Código Pix copia e cola" hidden>
          <details class="cam-pix-outro">
            <summary>Vai pagar com outro celular? Mostrar QR Code</summary>
            <img class="cam-pix-qr" alt="QR Code do Pix" width="200" height="200" hidden>
          </details>
        </div>
        <div class="cam-pix-feito" hidden>
          <p class="cam-pix-tit">✓ Pago! Strike Pro liberado até <b class="cam-pix-ate"></b></p>
          <p class="cam-pix-pro">Vídeos à vontade e o histórico completo de todas as aves.</p>
          <p class="cam-pix-anote">Tire um print desta tela. Com este código você usa em outro celular:<br><b class="cam-pix-cod"></b></p>
          <button type="button" class="btn ghost cam-pix-zap">📲 Mandar o código para o meu WhatsApp</button>
          <button type="button" class="btn primary cam-pix-continuar">Continuar</button>
        </div>
        <p class="cam-pix-st" role="status"></p>
        <a class="cam-pix-ajuda" href="https://wa.me/${CB.SUPORTE_ZAP}" target="_blank" rel="noopener">💬 Problema no pagamento? Fale com a gente no WhatsApp</a>
        <button type="button" class="btn ghost cam-pix-cancelar">Voltar</button>
      </div>
      <div class="cam-export" hidden>
        <p class="cam-export-txt"></p>
        <button type="button" class="btn ghost cam-export-cancel">Cancelar</button>
      </div>
      <button type="button" class="cam-discard">Apagar este vídeo</button>
      </div>
    </div>`;
  document.body.append(root);
  const $ = (c) => root.querySelector(c);
  q = {
    canvas: $('.cam-canvas'), stage: $('.cam-stage'), hud: $('.cam-hud'), pvHud: $('.cam-pv-hud'), melhor: $('.cam-melhor'), close: $('.cam-close'), msg: $('.cam-msg'), setup: $('.cam-setup'),
    loja: $('.cam-loja'), lojaInfo: $('.cam-loja-info'), pixEscolha: $('.cam-pix-escolha'),
    renova: $('.cam-renova'), renovaCod: $('.cam-renova-cod'), renovaNao: $('.cam-renova-nao'),
    bird: $('.cam-bird'), owner: $('.cam-owner'), nomePrevia: $('.cam-nome-previa'), pronto: $('.cam-pronto'),
    limite: $('.cam-limite'), limiteInfo: $('.cam-limite-info'), parar: $('.cam-parar'), janela: $('.cam-janela'), logo: $('.cam-logo'), logoDel: $('.cam-logo-del'), file: $('.cam-file'),
    qual: $('.cam-qual'), rec: $('.cam-rec'), count: $('.cam-count'), plus: $('.cam-plus'), minus: $('.cam-minus'),
    previa: $('.cam-previa'), pv: $('.cam-pv'), pvVideo: $('.cam-pv-video'), pvCover: $('.cam-pv-cover'), pvInfo: $('.cam-pv-info'),
    discard: $('.cam-discard'), approve: $('.cam-approve'), pvRow: $('.cam-pv-row'), replay: $('.cam-pv-replay'), hudChk: $('.cam-hud-chk'),
    tl: $('.cam-tl'), tlPlay: $('.cam-tl-play'), tlBar: $('.cam-tl-bar'), tlTempo: $('.cam-tl-tempo'), tlSom: $('.cam-tl-som'),
    corte: $('.cam-corte'), marcaIni: $('.cam-ini'), marcaFim: $('.cam-fim'), corteInfo: $('.cam-corte-info'), todo: $('.cam-todo'),
    exportBox: $('.cam-export'), exportTxt: $('.cam-export-txt'), exportCancel: $('.cam-export-cancel'),
    videos: $('.cam-videos'), depois: $('.cam-depois'), lembrete: $('.cam-lembrete'), hora: $('.cam-hora'),
    agenda: $('.cam-agenda'), nova: $('.cam-nova'), lista: $('.cam-lista'), listaSub: $('.cam-lista-sub'),
    listaItens: $('.cam-lista-itens'), listaVoltar: $('.cam-lista-voltar'),
    pix: $('.cam-pix'), pixQr: $('.cam-pix-qr'), pixCodigo: $('.cam-pix-codigo'), pixCopiar: $('.cam-pix-copiar'),
    pixSt: $('.cam-pix-st'), pixCancelar: $('.cam-pix-cancelar'),
    pixPlanos: $('.cam-pix-planos'), pixPagar: $('.cam-pix-pagar'), pixFeito: $('.cam-pix-feito'), pixValor: $('.cam-pix-valor'),
    planoPacote: $('.cam-plano-pacote'), planosExtra: $('.cam-planos-extra'), planoVideo: $('.cam-plano-video'), precoPacote: $('.cam-preco-pacote'), precoVideo: $('.cam-preco-video'),
    cupom: $('.cam-cupom'), cupomOk: $('.cam-cupom-ok'), temCod: $('.cam-pix-temcod'), pixOutro: $('.cam-pix-outro'),
    ajustesBtn: $('.cam-ajustes-btn'), ajustes: $('.cam-ajustes'), editar: $('.cam-editar'),
    pixAte: $('.cam-pix-ate'), pixCod: $('.cam-pix-cod'), pixContinuar: $('.cam-pix-continuar'), pixZap: $('.cam-pix-zap'),
    tools: $('.cam-tools'), tabs: $('.cam-tabs'), torch: $('.cam-torch'), focoSolta: $('.cam-foco-solta'), painel: $('.cam-painel'),
    chips: $('.cam-chips'), valor: $('.cam-valor'), slider: $('.cam-slider'),
  };
  canvas = q.canvas;
  ctx = canvas.getContext('2d');
  hctx = q.hud.getContext('2d');
  medidas(innerWidth > innerHeight);

  q.close.addEventListener('click', fechar);
  // ajuda no pagamento: na hora do toque, põe o número do Pix em andamento na mensagem
  $('.cam-perdi').addEventListener('click', () => api.track('camera-perdi-codigo'));
  $('.cam-pix-ajuda:not(.cam-perdi)').addEventListener('click', (e) => {
    e.currentTarget.href = CB.linkAjuda(lerPendente()?.id);
    api.track('camera-pix-ajuda');
  });
  q.bird.addEventListener('input', () => api.setBird(q.bird.value));
  q.owner.addEventListener('input', () => api.setOwner(q.owner.value));
  for (const i of [q.bird, q.owner]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') i.blur(); });
  ligarDigitacao();
  q.logo.addEventListener('click', () => q.file.click());
  q.file.addEventListener('change', escolherLogo);
  q.logoDel.addEventListener('click', () => {
    logoImg = null;
    try { localStorage.removeItem(LOGO_KEY); } catch { /* sem armazenamento */ }
    q.logoDel.hidden = true;
    atualizarQual();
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
  q.limite.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-l]');
    if (!b || phase !== 'idle') return;
    limiteMin = Number(b.dataset.l);
    salvarPref(LIMITE_KEY, String(limiteMin));
    atualizarQual();
    api.track(`camera-limite-${limiteMin}`);
  });
  q.ajustesBtn.addEventListener('click', () => {
    q.ajustes.hidden = !q.ajustes.hidden;
    q.ajustesBtn.setAttribute('aria-expanded', String(!q.ajustes.hidden));
  });
  q.editar.addEventListener('click', () => {
    const abrir = !editando;
    fecharEditor();
    editando = abrir;
    q.corte.hidden = !abrir;
    if (abrir) {
      q.editar.textContent = 'Pronto, fechar';
      q.editar.setAttribute('aria-expanded', 'true');
      api.track('camera-editar-trecho');
    }
  });
  q.rec.addEventListener('click', comecarContagem);
  q.parar.addEventListener('click', pararGravacao);
  // pointerdown conta na hora, como no botão principal do app. Os cantos ficam na própria
  // gravação (o app só dá o som/vibração), assim não dependem do tempo da roda.
  q.plus.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (phase !== 'gravando') return;
    evLive.push((performance.now() - recIni) / 1000);
    api.toque(false);
  });
  q.minus.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    if (phase !== 'gravando' || !evLive.length) return;
    evLive.pop();
    api.toque(true);
  });
  for (const b of [q.plus, q.minus]) b.addEventListener('contextmenu', (e) => e.preventDefault());
  q.tabs.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b || !ajuste) return;
    if (b === q.focoSolta) { soltarFoco(); return; }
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
  q.videos.addEventListener('click', abrirLista);
  q.loja.addEventListener('click', () => abrirLoja());
  q.listaVoltar.addEventListener('click', () => mostrar('idle'));
  q.depois.addEventListener('click', guardarParaDepois);
  q.agenda.addEventListener('click', porNaAgenda);
  q.nova.addEventListener('click', async () => {
    limparPrevia();
    api.renew();
    salvoId = null;
    ident = null;
    q.lembrete.hidden = true;
    mostrar('idle');
    desenhar();
    await ligarCamera();
  });
  q.discard.addEventListener('click', descartarVideo);
  q.approve.addEventListener('click', aprovar);
  document.addEventListener('visibilitychange', esconderPrevia);
  window.addEventListener('blur', esconderPrevia);
  window.addEventListener('focus', mostrarPrevia);
}

// acao (opcional): { texto, fn } vira um botão embaixo da mensagem
function mensagem(t, acao) {
  q.msg.hidden = !t;
  q.msg.textContent = t || '';
  if (t && acao) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'cam-msg-btn';
    b.textContent = acao.texto;
    b.addEventListener('click', acao.fn);
    q.msg.append(document.createElement('br'), b);
  }
}

// Sem microfone (ocupado por gravação de tela, ligação ou outro app): explica e deixa tentar de novo.
const AVISO_SEM_SOM = 'Microfone ocupado ou indisponível: o vídeo vai sair sem som. '
  + 'Desligue a gravação de tela, termine ligações e feche apps que usam o microfone (áudio do WhatsApp, Instagram…).';
function avisarSemSom() {
  mensagem(AVISO_SEM_SOM, {
    texto: '🎤 Tentar de novo',
    fn: async () => {
      if (phase !== 'idle' || !root) return;
      api.track('camera-som-tentou-de-novo');
      pararCamera();
      await ligarCamera();
      if (!semSom) api.track('camera-som-voltou');
    },
  });
}

function mostrar(fase) {
  phase = fase;
  root.dataset.phase = fase;
  q.setup.hidden = fase !== 'idle';
  q.count.hidden = !(fase === 'contagem' || fase === 'gravando' || fase === 'fim');
  // 'comprar': a tela do Pix (dentro da prévia) sem vídeo, aberta antes de gravar
  q.previa.hidden = fase !== 'previa' && fase !== 'comprar';
  q.previa.classList.toggle('loja', fase === 'comprar');
  q.lista.hidden = fase !== 'lista';
  const fora = fase === 'previa' || fase === 'lista' || fase === 'comprar';
  q.tools.hidden = fora || !ajuste;
  q.stage.hidden = fora;
  if (fase === 'idle') { contarGuardados(); atualizarLoja(); }
  q.plus.disabled = q.minus.disabled = fase !== 'gravando';
  q.parar.hidden = fase !== 'gravando';
}

function atualizarQual() {
  for (const b of q.qual.querySelectorAll('button[data-q]')) {
    b.setAttribute('aria-checked', String(b.dataset.q === qual));
    b.disabled = trocando;
  }
  q.qual.querySelector('[data-q="uhd"]').hidden = !pode4k && qual !== 'uhd';
  for (const b of q.limite.querySelectorAll('button[data-l]')) b.setAttribute('aria-checked', String(Number(b.dataset.l) === limiteMin));
  // tamanho máximo do vídeo (fica na memória do celular enquanto grava)
  const mb = Math.round(((taxa(fps) + 128_000) * limiteMin * 60) / 8 / 1e6 / 10) * 10;
  q.limiteInfo.textContent = `Pare quando quiser. ${limiteMin} min dá no máximo uns ${mb} MB`
    + (mb > 700 ? ' — em celular simples, prefira HD ou menos tempo.' : '.');
  q.ajustesBtn.textContent = `⚙ Ajustes: ${QUALIDADES[qual].nome}, até ${limiteMin} min${logoImg ? ', com logo' : ''}`;
}

// ---------- digitar nome da ave / proprietário ----------
// No celular o teclado cobre a parte de baixo, onde fica o placar: enquanto digita, o painel
// sobe para o topo, mostra como o nome vai sair no vídeo e tem um "Pronto" que fecha o teclado.
let vvLigado = false;
let tecladoAberto = false;
function ligarDigitacao() {
  const campos = [q.bird, q.owner];
  const previa = () => {
    const ave = q.bird.value.trim();
    const dono = q.owner.value.trim();
    q.nomePrevia.replaceChildren('Vai aparecer no vídeo: ');
    const b = document.createElement('b');
    b.textContent = ave || '(sem nome da ave)';
    q.nomePrevia.append(b);
    if (dono) {
      const d = document.createElement('b');
      d.textContent = dono;
      q.nomePrevia.append(' · Proprietário: ', d);
    }
  };
  const digitando = (sim) => {
    root.classList.toggle('digitando', sim);
    if (sim) previa(); else tecladoAberto = false;
  };
  for (const i of campos) {
    i.addEventListener('focus', () => digitando(true));
    i.addEventListener('input', previa);
    // trocar de um campo para o outro não fecha o modo
    i.addEventListener('blur', () => setTimeout(() => { if (root && !campos.includes(document.activeElement)) digitando(false); }, 0));
  }
  q.pronto.addEventListener('pointerdown', (e) => e.preventDefault()); // não deixa o toque mexer no foco antes
  q.pronto.addEventListener('click', () => { if (campos.includes(document.activeElement)) document.activeElement.blur(); else digitando(false); });
  // fechou o teclado pelo "voltar" do celular: sai do modo de digitar também
  if (!vvLigado && window.visualViewport) {
    vvLigado = true;
    visualViewport.addEventListener('resize', () => {
      if (!root?.classList.contains('digitando')) return;
      const r = visualViewport.height / innerHeight;
      if (r < 0.8) tecladoAberto = true;
      else if (tecladoAberto && r > 0.92) document.activeElement?.blur?.();
    });
  }
}

// ---------- abrir / fechar ----------
export async function openCamera(appApi, opcoes = {}) {
  if (root) return;
  api = appApi;
  // teste da cobrança: ?pix=fake (simulado), ?pix=<endereço do servidor>, ?pix=0 (volta ao normal)
  const pixParam = new URLSearchParams(location.search).get('pix');
  const pedidoTeste = CB.pedidoPixTeste(location.hostname, pixParam);
  if (pedidoTeste === 'limpar') { try { localStorage.removeItem(PIX_KEY); } catch { /* ok */ } } else if (pedidoTeste === 'salvar') salvarPref(PIX_KEY, pixParam);
  // link do parceiro: ?cupom=NOME já deixa o cupom preenchido
  const cupomParam = CB.normCupom(new URLSearchParams(location.search).get('cupom'));
  if (cupomParam) salvarPref(CUPOM_KEY, cupomParam);
  conferirPasse();
  atualizarPrecos();
  const lim = Number(lerPref(LIMITE_KEY, '15'));
  limiteMin = LIMITES.includes(lim) ? lim : 15;
  montar();
  liberarGiro();
  q.bird.value = api.getSession().bird;
  q.owner.value = api.getOwner();
  try { const d = localStorage.getItem(LOGO_KEY); if (d) logoImg = await loadImg(d); } catch { /* sem armazenamento */ }
  q.logoDel.hidden = !logoImg;
  appLogo = await loadImg('selo-192.png');
  loadFont();
  atualizarQual();
  mostrar('idle');
  desenhar();
  // ?debug (qualquer valor): painel com o que a câmera informa, atualizado a cada segundo
  modoDebug = /[?&]debug/i.test(location.search);
  if (modoDebug) { depurar('abrindo'); const id = setInterval(() => { if (!root) clearInterval(id); else depurar('tique'); }, 1000); }
  // voltou do app do banco com o navegador fechado no meio: reabre o vídeo e confere o Pix
  const pend = lerPendente();
  // só a loja (comprar o Pro pelo histórico): não liga a câmera; ao terminar, fecha
  if (opcoes.loja && !pend?.video) {
    await abrirLoja(pend || null, true);
    if (root) fechar();
    return;
  }
  if (pend && await retomarPendente(pend)) return;
  await ligarCamera();
  if (opcoes.lista) abrirLista();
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
  api.setMic(true); // antes de pedir o microfone (ver applyTapSound no app.js)
  // Sem filtros de voz: eles cortam o canto da ave achando que é ruído.
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  const salva = lerPref(LENTE_KEY, '');
  const tentativas = [...(salva ? [salva] : []), null]
    .flatMap((id) => [{ video: restricoes(id, true), audio }, { video: restricoes(id, false), audio }])
    // microfone no modo padrão do celular (alguns iPhones recusam os filtros desligados), e por último sem som
    .concat([{ video: restricoes(null, false), audio: true }, { video: restricoes(null, false) }]);
  stream = null;
  let erro = null;
  let erroSom = '';
  for (const c of tentativas) {
    try {
      stream = await navigator.mediaDevices.getUserMedia(c);
      semSom = !c.audio;
      break;
    } catch (err) {
      erro = err;
      if (c.audio) erroSom = err?.name || 'Erro';
      if (err?.name === 'NotAllowedError' || err?.name === 'SecurityError') break;
    }
  }
  // de que jeito o microfone falhou (NotReadableError = ocupado por outro app), para saber quantos passam por isso
  if (stream && semSom) api.track(`camera-sem-som-${erroSom.replace(/[^A-Za-z]/g, '').slice(0, 30) || 'Erro'}`);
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
  if (semSom) avisarSemSom(); else mensagem('');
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
  api?.setMic(false); // devolve o som do toque ao modo normal
  track = null;
  ajuste = null;
  aba = '';
  if (q.tools) q.tools.hidden = true;
  if (video) { video.srcObject = null; video = null; }
}

// O app instalado fica travado em pé (manifest "portrait"). Na câmera liberamos o giro
// para dar para gravar com o celular deitado; ao sair, volta a travar em pé.
// No navegador comum e no iPhone a trava não existe e a chamada só falha em silêncio.
function liberarGiro() {
  const o = screen.orientation;
  if (!o?.lock) return;
  o.lock('any').then(() => api.track('camera-giro-liberado'), (e) => api.track(`camera-giro-falhou-${e?.name || 'erro'}`));
}
function travarEmPe() {
  try { screen.orientation?.unlock?.(); } catch { /* sem suporte */ }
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
  travarEmPe();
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
  atualizarQual();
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
// Economia de bateria (o celular esquentava): a câmera manda ~30 quadros por segundo, mas a
// tela pede desenho 60 a 120 vezes. Só redesenha a câmera quando chega um quadro novo, e o
// placar só quando muda (relógio, toque, nome) ou uma vez por segundo.
let quadroNovo = true;
let videoVigiado = null;
let ultimoQuadro = 0;
let chaveHud = '';
function vigiarQuadros() {
  if (!video?.requestVideoFrameCallback || videoVigiado === video) return;
  const v = video;
  videoVigiado = v;
  const cb = () => { if (v !== video) return; quadroNovo = true; v.requestVideoFrameCallback(cb); };
  v.requestVideoFrameCallback(cb);
}
function precisaQuadro(agora) {
  if (video?.requestVideoFrameCallback) { vigiarQuadros(); return quadroNovo; }
  return agora - ultimoQuadro >= 1000 / fps - 3; // sem o aviso de quadro novo: no ritmo da câmera
}

function desenhar() {
  raf = requestAnimationFrame(desenhar);
  const now = Date.now();
  const agoraP = performance.now();
  // antes de gravar, o formato acompanha o celular (em pé ou deitado)
  let girou = false;
  if (phase === 'idle' && (innerWidth > innerHeight) !== horiz) { medidas(innerWidth > innerHeight); girou = true; }

  if (girou || congelado || precisaQuadro(agoraP)) {
  quadroNovo = false;
  ultimoQuadro = agoraP;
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
  }

  // camada da tela (não gravada): só redesenha quando algo do placar muda
  const e = estadoAoVivo();
  const chave = [phase, W, H, e.chip, e.cantos, e.tempo, fmtAvg(e.media), api.getSession().bird, api.getOwner(), api.getSpecies(),
    logoImg ? 1 : 0, Math.floor(now / 1000)].join('|');
  if (chave === chaveHud && phase !== 'contagem') return verLimite();
  chaveHud = chave;
  hctx.setTransform(1, 0, 0, 1, 0, 0);
  hctx.clearRect(0, 0, W, H);
  desenharOverlay(hctx, e);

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

  verLimite();
}
// chegou no limite: para sozinho
function verLimite() {
  if (phase === 'gravando' && (performance.now() - recIni) / 1000 >= limiteMin * 60) pararGravacao();
}

function pararGravacao() {
  if (phase !== 'gravando') return;
  mostrar('fim');
  if (recorder?.state === 'recording') recorder.stop();
  api.track('camera-parou');
}

// Placar ao vivo da gravação livre: o tempo sobe; falta 1 min, avisa quanto falta para o limite.
function estadoAoVivo() {
  const gravando = phase === 'gravando' || phase === 'fim';
  const t = gravando ? (performance.now() - recIni) / 1000 : 0;
  const n = gravando ? evLive.length : 0;
  const falta = limiteMin * 60 - t;
  let chip = `GRAVAÇÃO LIVRE · ATÉ ${limiteMin} MIN`;
  let cor = C.brand;
  if (gravando) {
    chip = falta <= 60 ? `● GRAVANDO · PARA EM ${fmtS(falta)}` : `● GRAVANDO · ATÉ ${limiteMin} MIN`;
    cor = C.rec;
  }
  return {
    chip, cor, cantos: n,
    media: n > 0 ? n / (Math.max(t * 1000, L.MIN_DIVISOR_MS) / L.MS_MIN) : null,
    tempoRotulo: 'TEMPO',
    tempo: fmtS(t),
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
    const id = ident || { ave: api.getSession().bird.trim(), dono: api.getOwner().trim(), especie: api.getSpecies() };
    c.fillText(cabe(id.ave || 'Nome da ave', maxW), x, iy + P.id.ny);
    c.font = `600 ${P.id.lf}px ${TEXT}`;
    c.fillStyle = C.muted;
    const linha2 = [id.especie, id.dono && `Proprietário: ${id.dono}`].filter(Boolean).join(' · ');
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
    // tocar na imagem trava o foco ali (single-shot foca uma vez e segura; senão, foca e passa para manual)
    focoModos: modos,
    focoModo: modos.includes('continuous') ? 'continuous' : modos.includes('single-shot') ? 'single-shot' : null,
    focoDist: null,
    travado: false,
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
  ligar60();
}

async function ligar60() {
  const t = track;
  fps = 30;
  basicas = {};
  if (!t) return;
  let caps = {};
  let st = {};
  try { caps = t.getCapabilities?.() || {}; st = t.getSettings?.() || {}; } catch { /* sem informação */ }
  if (!st.width || !st.height) return;
  basicas = { width: { ideal: st.width }, height: { ideal: st.height }, frameRate: { ideal: 30 } };
  // o maior fps que a câmera aceita nessa resolução (até 60; alguns celulares informam menos do que fazem)
  const opcoes = [...new Set([60, Math.min(60, Math.floor(caps.frameRate?.max || 0))])].filter((f) => f > 30);
  for (const f of opcoes) {
    const tenta = { width: { exact: st.width }, height: { exact: st.height }, frameRate: { exact: f } };
    try {
      await t.applyConstraints(tenta);
      if (t !== track) return;
      const real = t.getSettings().frameRate || 0;
      if (real > 31) { fps = Math.round(real); basicas = tenta; break; }
    } catch { /* não aceita esse fps nessa resolução */ }
  }
  if (t === track) { api.track(`camera-fps-${fps}`); atualizarQual(); }
  depurar('câmera aberta');
}

// Manda só o que o usuário mexeu, tudo junto: assim um ajuste não desfaz o outro.
function estado(comPonto = true) {
  const c = {};
  const m = ajuste.mexeu;
  if (m.has('zoom') && ajuste.zoom.hw) c.zoom = ajuste.zoom.valor;
  if (m.has('foco') && ajuste.focoModo) {
    c.focusMode = ajuste.focoModo;
    if (ajuste.focoModo === 'manual' && ajuste.focoDist != null) c.focusDistance = ajuste.focoDist;
  }
  if (m.has('luz') && ajuste.luz) c.exposureCompensation = ajuste.luz.valor;
  if (m.has('torch') && ajuste.torch !== null) c.torch = ajuste.torch;
  if (comPonto && ajuste.ponto && ajuste.focoModo !== 'manual') c.pointsOfInterest = [ajuste.ponto];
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
    try {
      await t.applyConstraints({ ...basicas, advanced: conjuntos });
      erroAjuste = '';
    } catch (err) { erroAjuste = `${err?.name || ''} ${err?.message || err}`; /* o aparelho recusou esse valor */ }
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
  q.focoSolta.hidden = !ajuste.travado;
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
  const modos = ajuste.focoModos;
  const vez = ++focoVez;
  const rb = root.getBoundingClientRect();
  root.querySelectorAll('.cam-foco-anel').forEach((a) => a.remove());
  const anel = document.createElement('div');
  anel.className = 'cam-foco-anel';
  anel.style.left = `${cx - rb.left}px`;
  anel.style.top = `${cy - rb.top}px`;
  root.append(anel);
  depurar('toque');
  let faixaD = null;
  try { faixaD = track?.getCapabilities?.().focusDistance; } catch { /* sem faixa */ }
  if (modos.includes('manual') && faixa(faixaD) && video) {
    // o próprio app acha o foco no ponto tocado e trava em manual (o single-shot de muitos
    // Android não mira no ponto e volta ao automático)
    anel.classList.add('focando');
    ajuste.travado = true;
    atualizarAjustes();
    autofocoApp(vez, ajuste.ponto, faixaD).finally(() => anel.remove());
    api.track('camera-foco-app');
    return;
  }
  // sem foco manual: pede ao aparelho para focar no ponto (do jeito que ele souber)
  setTimeout(() => anel.remove(), 900);
  if (modos.length) {
    ajuste.travado = true;
    ajuste.focoModo = modos.includes('single-shot') ? 'single-shot' : ajuste.focoModo;
    ajuste.focoDist = null;
  }
  ajuste.mexeu.add('foco');
  aplicar();
  atualizarAjustes();
  api.track('camera-foco-travado');
}

// Nitidez de um pedaço do quadro (energia do gradiente no canal verde).
// Leve de propósito: recorta e reduz o pedaço fora da tela principal (createImageBitmap) e mede
// só 64x64, para a imagem não engasgar durante a busca do foco.
let afCanvas = null;
const AF_N = 64;
async function nitidezNoPonto(p) {
  const v = video;
  if (!v?.videoWidth) return 0;
  const lado = Math.max(48, Math.round(Math.min(v.videoWidth, v.videoHeight) * 0.1));
  const sx = Math.min(v.videoWidth - lado, Math.max(0, Math.round(p.x * v.videoWidth - lado / 2)));
  const sy = Math.min(v.videoHeight - lado, Math.max(0, Math.round(p.y * v.videoHeight - lado / 2)));
  const N = AF_N;
  afCanvas ||= Object.assign(document.createElement('canvas'), { width: N, height: N });
  const c = afCanvas.getContext('2d', { willReadFrequently: true });
  let feito = false;
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(v, sx, sy, lado, lado, { resizeWidth: N, resizeHeight: N, resizeQuality: 'low' });
      c.drawImage(bmp, 0, 0);
      bmp.close?.();
      feito = true;
    } catch { /* cai no desenho direto */ }
  }
  if (!feito) c.drawImage(v, sx, sy, lado, lado, 0, 0, N, N);
  const px = c.getImageData(0, 0, N, N).data;
  let s = 0;
  for (let y = 1; y < N - 1; y++) {
    for (let x = 1; x < N - 1; x++) {
      const i = (y * N + x) * 4 + 1; // verde: quase todo o detalhe da imagem
      const gx = px[i + 4] - px[i - 4];
      const gy = px[i + N * 4] - px[i - N * 4];
      s += gx * gx + gy * gy;
    }
  }
  return s / ((N - 2) * (N - 2));
}

// espera a lente chegar na distância: pelo menos n quadros novos e minMs
function esperarQuadros(n, minMs = 0) {
  const v = video;
  const t0 = performance.now();
  if (!v?.requestVideoFrameCallback) return new Promise((r) => setTimeout(r, Math.max(n * 40, minMs)));
  return new Promise((r) => {
    const t = setTimeout(r, Math.max(n * 80, minMs + 200)); // segurança se a câmera parar
    let falta = n;
    const cb = () => {
      if (--falta <= 0 && performance.now() - t0 >= minMs) { clearTimeout(t); r(); } else v.requestVideoFrameCallback(cb);
    };
    v.requestVideoFrameCallback(cb);
  });
}

// Varre as distâncias de foco (perto -> longe) em poucos passos, para assim que a nitidez
// despenca depois do pico, refina com 2 medidas em volta da melhor e trava o foco manual.
async function autofocoApp(vez, ponto, fx) {
  const t = track;
  const vale = () => vez === focoVez && t === track && ajuste?.travado;
  const t0 = performance.now();
  let passos = 0;
  const medir = async (d) => {
    passos++;
    try { await t.applyConstraints({ ...basicas, advanced: [{ focusMode: 'manual', focusDistance: d }] }); } catch { return -1; }
    // a lente do celular leva um tempo para chegar e os primeiros quadros ainda vêm da posição
    // antiga; o primeiro salto (vindo do automático) é o maior
    if (passos === 1) await esperarQuadros(10, 400);
    else await esperarQuadros(5, 170);
    return nitidezNoPonto(ponto);
  };
  // passos iguais em 1/distância: mais pontos perto, onde o foco muda mais rápido
  const ida = (i, n) => 1 / (1 / fx.max + ((1 / fx.min - 1 / fx.max) * i) / (n - 1));
  const N = 8;
  const grossa = [];
  let k = 0;
  let caindo = 0;
  for (let i = 0; i < N; i++) {
    if (!vale()) return;
    const d = Math.min(fx.max, Math.max(fx.min, ida(N - 1 - i, N))); // de perto para longe
    const n = await medir(d);
    grossa.push({ d, n });
    if (n > grossa[k].n) { k = grossa.length - 1; caindo = 0; } else if (n < grossa[k].n * 0.6) caindo++;
    // já passou de um pico de verdade (bem acima do fundo desfocado): não precisa ir até o fim
    const fundo = Math.min(...grossa.map((p) => p.n));
    if (caindo >= 2 && grossa[k].n > fundo * 3) break;
  }
  const pts = [...grossa];
  // refina em 2 rodadas (em 1/distância): meio passo e depois um quarto de passo para cada
  // lado da melhor até agora
  const xMin = 1 / fx.max;
  const xMax = 1 / fx.min;
  let h = (xMax - xMin) / (N - 1);
  let melhorP = grossa[k];
  for (let rodada = 0; rodada < 2; rodada++) {
    h /= 2;
    const base = 1 / melhorP.d;
    for (const x of [base - h, base + h]) {
      if (x < xMin - 1e-9 || x > xMax + 1e-9 || !vale()) continue;
      const p = { d: 1 / x, n: await medir(1 / x) };
      pts.push(p);
      if (p.n > melhorP.n) melhorP = p;
    }
  }
  if (!vale()) return;
  // sem pico claro (pouco contraste, pouca luz, ponto liso): travar seria um chute; devolve o
  // foco ao automático do aparelho, mirando no ponto tocado
  const fundo = Math.min(...pts.map((p) => p.n).filter((n) => n >= 0));
  if (!(melhorP.n > fundo * 2.5 && melhorP.n - fundo > 8)) {
    const pt = ajuste.ponto;
    soltarFoco();
    ajuste.ponto = pt;
    aplicar();
    depurar(`sem pico claro em ${Math.round(performance.now() - t0)} ms, voltou ao automático (perto→longe: ${grossa.map((p) => Math.round(p.n)).join(' ')})`);
    api.track('camera-foco-sem-pico');
    return;
  }
  pts.sort((p, r) => 1 / p.d - 1 / r.d);
  const j = pts.indexOf(melhorP);
  // o pico costuma ficar entre duas medidas: parábola pela melhor e as vizinhas (em 1/distância)
  const esq = pts[j - 1];
  const dir = pts[j + 1];
  if (esq && dir) {
    const [x0, y0, x1, y1, x2, y2] = [1 / esq.d, esq.n, 1 / melhorP.d, melhorP.n, 1 / dir.d, dir.n];
    const den = (x1 - x0) * (y1 - y2) - (x1 - x2) * (y1 - y0);
    if (den !== 0) {
      const xv = x1 - 0.5 * (((x1 - x0) ** 2) * (y1 - y2) - ((x1 - x2) ** 2) * (y1 - y0)) / den;
      if (xv > x0 && xv < x2) melhorP = { d: Math.min(fx.max, Math.max(fx.min, 1 / xv)), n: melhorP.n };
    }
  }
  ajuste.focoModo = 'manual';
  ajuste.focoDist = melhorP.d;
  ajuste.mexeu.add('foco');
  await aplicar();
  depurar(`travado em manual ${melhorP.d.toFixed(2)} em ${Math.round(performance.now() - t0)} ms, ${passos} passos (perto→longe: ${grossa.map((p) => Math.round(p.n)).join(' ')})`);
}

let focoVez = 0;
let erroAjuste = '';
let modoDebug = false;
let ultimoDebug = 'abrindo';
// ?debug=1: mostra o que a câmera informa sobre o foco (para descobrir por que não trava)
function depurar(quando) {
  if (!modoDebug || !root) return;
  let caps = {};
  let st = {};
  try { caps = track?.getCapabilities?.() || {}; st = track?.getSettings?.() || {}; } catch { /* nada */ }
  if (quando !== 'tique') ultimoDebug = quando;
  let el = root.querySelector('.cam-debug');
  if (!el) { el = document.createElement('pre'); el.className = 'cam-debug'; root.append(el); }
  const fd = caps.focusDistance;
  el.textContent = [
    `[${ultimoDebug}] ${new Date().toLocaleTimeString('pt-BR')} · ${navigator.userAgent.match(/(Chrome|Firefox|Version)\/[\d.]+/)?.[0] || '?'}`,
    `câmera: ${track ? `${track.getSettings?.().width}x${track.getSettings?.().height} ${fps} fps` : '(desligada)'}`,
    `modos: ${(caps.focusMode || []).join(', ') || '(nenhum)'}`,
    `distância: ${fd ? `${fd.min} a ${fd.max}` : '(não informa)'}`,
    `agora: modo=${st.focusMode ?? '?'} dist=${st.focusDistance ?? '?'}`,
    `pedido: ${ajuste?.focoModo} ${ajuste?.focoDist ?? ''}`,
    `ponto: ${caps.pointsOfInterest !== undefined || 'pointsOfInterest' in st ? 'sim' : '?'}`,
    `erro: ${erroAjuste || '-'}`,
  ].join('\n');
}
// volta ao foco automático (botão "🔒 Foco ✕")
function soltarFoco() {
  if (!ajuste) return;
  focoVez++;
  const modos = ajuste.focoModos;
  ajuste.travado = false;
  ajuste.ponto = null;
  ajuste.focoDist = null;
  ajuste.focoModo = modos.includes('continuous') ? 'continuous' : modos.includes('single-shot') ? 'single-shot' : null;
  ajuste.mexeu.add('foco');
  aplicar();
  atualizarAjustes();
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
  if (semSom) mensagem(''); // o aviso já foi visto; não cobre a imagem enquanto grava
  api.track(`camera-gravar-${qual}-${horiz ? 'deitado' : 'empe'}`);
}

function iniciarGravacao() {
  fpsRec = fps;
  const out = canvas.captureStream(fps);
  for (const t of stream.getAudioTracks()) out.addTrack(t);
  const tipo = tipoVideo();
  try {
    recorder = new MediaRecorder(out, { ...(tipo && { mimeType: tipo }), videoBitsPerSecond: taxa(fps), audioBitsPerSecond: 128_000 });
  } catch {
    recorder = new MediaRecorder(out);
  }
  chunks = [];
  descartar = false;
  recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
  recorder.onstop = gravacaoParou;
  recorder.start(1000);
  recIni = performance.now();
  evLive = [];
  offsetEv = 0;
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
  gravId = VS.novoId();
  sessDur = durRec; // gravação livre: vale o vídeo todo
  eventos = evLive.map((t) => t + offsetEv);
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
  comPlacar = true; // cada vídeo começa com o placar; a pessoa tira se quiser
  q.hudChk.checked = true;
  salvoId = null;
  autoId = null;
  ident = null;
  q.lembrete.hidden = true;
  q.depois.disabled = false;
  q.pvInfo.classList.remove('ok');
  q.pvInfo.textContent = cobrando()
    ? textoCobranca()
    : `Fase de teste: sai sem cobrança (${mb} MB).`;
  q.pvInfo.hidden = !q.pvInfo.textContent;
  fecharEditor();
  q.discard.textContent = APAGAR;
  pvDur = durRec;
  janela = 60; // o app já escolhe o melhor minuto; o dono pode trocar o tamanho ou ajustar
  melhor = melhorTrecho();
  corte = trechoPadrao();
  mostrarExportando(false);
  mostrar('previa');
  atualizarTimeline();
  cancelAnimationFrame(rafPv);
  loopPrevia();
  duracaoReal(durRec).then((d) => {
    if (!previaUrl) return;
    pvDur = d;
    melhor = melhorTrecho();
    corte = trechoPadrao();
    atualizarTimeline();
    q.pvVideo.currentTime = corte.ini;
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

// O trecho de `janela` segundos em que a ave mais cantou (só se o vídeo for maior que ele).
function melhorTrecho() {
  const total = fimPadrao();
  if (total < janela + 5) return null;
  return L.melhorJanela(eventos, total, janela);
}
// Trecho inicial: o melhor trecho; sem ele (vídeo curto ou sem cantos), o vídeo todo.
const trechoPadrao = () => (melhor ? { ini: melhor.ini, fim: melhor.fim } : { ini: 0, fim: fimPadrao() });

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
  const umMinuto = Math.abs(dur - 60) < 0.5;
  const resumo = `${n} ${n === 1 ? 'canto' : 'cantos'}${umMinuto || dur <= 0 || !n ? '' : ` (${fmtAvg(n / (dur / 60))} por minuto)`}`;
  const mesmo = melhor && Math.abs(corte.ini - melhor.ini) < 0.3 && Math.abs(corte.fim - melhor.fim) < 0.3;
  const nomeJanela = janela === 60 ? 'o melhor minuto' : `os melhores ${janela / 60} minutos`;
  q.corteInfo.textContent = mesmo
    ? `⭐ O app escolheu ${nomeJanela}: ${resumo}`
    : trechoInteiro()
      ? `Vídeo inteiro (${fmtS(dur)}): ${resumo}`
      : `Trecho de ${fmtS(corte.ini)} a ${fmtS(corte.fim)}: ${resumo}`;
  q.todo.hidden = trechoInteiro();
  q.melhor.hidden = !melhor || mesmo;
  if (melhor) q.melhor.textContent = `⭐ Voltar ao melhor trecho: ${fmtS(melhor.ini)} a ${fmtS(melhor.fim)} (${melhor.n} cantos)`;
  // tamanhos que cabem no vídeo; o escolhido fica marcado
  let algum = false;
  for (const b of q.janela.querySelectorAll('button[data-j]')) {
    const j = Number(b.dataset.j);
    b.hidden = fimPadrao() < j + 5;
    algum ||= !b.hidden;
    b.setAttribute('aria-checked', String(j === janela && mesmo));
  }
  q.janela.hidden = !algum;
  estiloPrevia();
  q.depois.hidden = !(semInternet || !navigator.onLine) || !precisaLiberar() || !!salvoId || !!arquivoPronto || !!exportando || !q.pix.hidden || !q.lembrete.hidden;
  if (arquivoPronto) return;
  q.approve.textContent = CB.textoLiberar(precisaPagar(), precosSalvos()?.video, precisaLiberar() && passeLimitado() ? lerPasse().restam : null);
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
  const mudouCorte = () => { arquivoPronto = null; q.discard.textContent = APAGAR; atualizarTimeline(); };
  // com ou sem o placar por cima: o arquivo pronto (se já havia) precisa ser gerado de novo
  q.hudChk.addEventListener('change', () => {
    comPlacar = q.hudChk.checked;
    api.track(comPlacar ? 'camera-com-placar' : 'camera-sem-placar');
    if (arquivoPronto) { arquivoPronto = null; q.editar.hidden = false; q.pvInfo.classList.remove('ok'); q.pvInfo.textContent = pago ? '' : textoCobranca(); }
    atualizarTimeline();
  });
  q.marcaIni.addEventListener('click', () => { corte.ini = Math.min(v.currentTime, Math.max(0, corte.fim - 1)); mudouCorte(); });
  q.marcaFim.addEventListener('click', () => { corte.fim = Math.max(v.currentTime, Math.min(pvDur, corte.ini + 1)); mudouCorte(); });
  q.todo.addEventListener('click', () => { corte = { ini: 0, fim: fimPadrao() }; mudouCorte(); });
  const irParaMelhor = () => {
    if (!melhor) return;
    corte = { ini: melhor.ini, fim: melhor.fim };
    v.pause();
    v.currentTime = melhor.ini;
    mudouCorte();
  };
  q.melhor.addEventListener('click', irParaMelhor);
  // trocar o tamanho do trecho: o app acha de novo o melhor pedaço com esse tamanho
  q.janela.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-j]');
    if (!b) return;
    janela = Number(b.dataset.j);
    melhor = melhorTrecho();
    api.track(`camera-janela-${janela / 60}`);
    if (melhor) irParaMelhor();
    else { corte = { ini: 0, fim: Math.min(janela, fimPadrao()) }; v.pause(); v.currentTime = 0; mudouCorte(); }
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

// Prévia protegida (borrada, "PRÉVIA" passando e placar coberto) só para quem ainda não pagou.
// Quem pagou o vídeo ou tem código ativo (comprado ou cortesia com vídeos sobrando) vê limpa.
// Sem o placar escolhido, a prévia também mostra o vídeo sem ele.
function estiloPrevia() {
  if (!q.pv) return;
  q.pv.classList.toggle('limpa', !precisaPagar());
  q.pv.classList.toggle('sem-placar', !comPlacar);
}

// A prévia protegida some quando o app perde o foco (troca de app, central de controle…).
function esconderPrevia() {
  if (phase !== 'previa' || !q.pv) return;
  if (document.visibilityState === 'hidden' || !document.hasFocus()) {
    if (precisaPagar()) q.pv.classList.add('oculta');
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
  if (!salvoId && q.discard.textContent === APAGAR && !confirm('Apagar este vídeo?')) return;
  limparPrevia();
  if (!salvoId) { api.renew(); api.track('camera-descartou'); }
  esquecerAuto();
  salvoId = null;
  ident = null;
  mostrar('idle');
  desenhar();
  await ligarCamera();
}

// a escolha de outro trecho começa fechada em cada vídeo
function fecharEditor() {
  editando = false;
  q.editar.hidden = false;
  q.editar.textContent = '✂ Escolher outro trecho';
  q.editar.setAttribute('aria-expanded', 'false');
}

function mostrarExportando(sim, texto = '') {
  q.exportBox.hidden = !sim;
  q.exportTxt.textContent = texto;
  for (const el of [q.pvRow, q.tl, q.discard]) el.hidden = sim;
  q.corte.hidden = sim || !editando;
}

function mostrarPix(sim) {
  q.pix.hidden = !sim;
  q.depois.hidden = true;
  q.previa.classList.toggle('pagando', sim); // prévia menor para caber o QR Code
  for (const el of [q.pvRow, q.tl, q.pvInfo, q.discard]) el.hidden = sim;
  q.corte.hidden = sim || !editando;
}

// Simulação para testar a tela sem servidor (?pix=fake): "paga" sozinho depois de 6 s.
// Cupom de teste: ARQUEIRO. Código de teste: STRIKE-TESTE2.
function pixFalso() {
  const c = document.createElement('canvas');
  c.width = c.height = 200;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 200, 200);
  g.fillStyle = '#000';
  for (let i = 0; i < 400; i++) if (Math.random() > 0.5) g.fillRect((i % 20) * 10, Math.floor(i / 20) * 10, 10, 10);
  const expira = () => new Date(Date.now() + 30 * DIA_MS).toISOString();
  let criado = 0;
  let produto = lerPendente()?.produto || 'video'; // reaberto no meio do Pix: lembra o que era
  return {
    planos: (cupom) => {
      const ok = String(cupom || '').toUpperCase() === 'ARQUEIRO';
      return { video: 1, pacoteCheio: 19.9, pacote: ok ? 14.9 : 19.9, cupom: ok ? 'ARQUEIRO' : null };
    },
    cob: (p, valor) => {
      criado = Date.now();
      produto = p;
      return { id: `teste-${criado}`, valor, produto: p, copiaECola: '00020126PIX-DE-TESTE-NAO-PAGAR', qrPng: c.toDataURL('image/png').split(',')[1], expiraEm: new Date(criado + 30 * 60_000).toISOString() };
    },
    status: () => {
      const pg = Date.now() - criado > 6000;
      return pg && produto === 'pacote' ? { pago: true, codigo: 'STRIKE-TESTE2', expira: expira(), aparelhos: 2 } : { pago: pg };
    },
    // STRIKE-TESTE2: pacote sem limite. STRIKE-TESTE3: cortesia com 2 vídeos (conta neste navegador).
    passe: (codigo) => {
      const c = String(codigo).toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^STRIKE/, '');
      if (c === 'TESTE2') return { ativo: true, codigo: 'STRIKE-TESTE2', expira: expira(), usos: null, restam: null };
      if (c === 'TESTE3') return { ativo: true, codigo: 'STRIKE-TESTE3', expira: '2099-12-31T23:59:59.000Z', usos: 2, restam: 2 - usadosFalso().length };
      return { erro: 'Código não encontrado.' };
    },
    usar: (codigo, video) => {
      if (codigo !== 'STRIKE-TESTE3') return { ok: true, codigo, expira: expira(), usos: null, restam: null };
      const v = usadosFalso();
      const base = { codigo, expira: '2099-12-31T23:59:59.000Z', usos: 2 };
      if (!v.includes(video)) {
        if (v.length >= 2) return { erro: 'Este código já liberou os 2 vídeos dele.', esgotado: true, ...base, restam: 0 };
        v.push(video);
        salvarPref('contador-cantos.fake-usos', JSON.stringify(v));
      }
      return { ok: true, ...base, restam: 2 - v.length };
    },
  };
}
const usadosFalso = () => { try { return JSON.parse(lerPref('contador-cantos.fake-usos', '[]')); } catch { return []; } };

// Mostra os planos (só este vídeo / 30 dias ilimitado), gera o Pix escolhido, mostra QR Code
// e copia e cola, e espera o pagamento cair. Também ativa um código de pacote já comprado.
// Antes de mandar a pessoa ao banco, guarda o vídeo e o Pix no celular: se o navegador fechar
// no app do banco, ao voltar o app reabre o vídeo e confere (retomarPendente).
// `pend`: Pix já gerado para este vídeo (retomada) — pula a escolha e confere na hora.
// Resolve true quando liberado, false se a pessoa cancelar.
// `loja`: aberta antes de gravar (botão de comprar na câmera): só planos com dias, sem vídeo.
function cobrarPix(pend = null, aviso = '', loja = false) {
  return new Promise((resolve) => {
    const base = pixApi();
    const falso = base === 'fake' ? pixFalso() : null;
    const semNet = loja
      ? 'Sem internet agora. Para comprar precisa de sinal; para gravar, não.'
      : 'Sem internet agora. Toque em Voltar e depois em "Liberar depois": o vídeo fica guardado e você paga quando tiver sinal.';
    const pedir = async (caminho, dados) => (await fetch(`${base}${caminho}`, dados
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(dados) }
      : undefined)).json();
    let acabou = false;
    let timer = 0;
    let checar = null;
    let planos = null;
    let cobAtual = null; // Pix na tela agora
    let codigoNovo = false; // a pessoa escolheu (ou só dá) comprar um código novo em vez de renovar
    const aRenovar = () => (codigoNovo ? '' : CB.codigoRenovavel(lerPasse()));
    const mostrarRenova = () => {
      q.renova.hidden = !aRenovar();
      q.renovaCod.textContent = aRenovar();
    };
    q.renovaNao.onclick = () => { codigoNovo = true; mostrarRenova(); };
    const aoVoltar = () => { if (document.visibilityState === 'visible' && checar) { clearTimeout(timer); checar(); } };
    const sair = (ok) => {
      if (acabou) return;
      acabou = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', aoVoltar);
      mostrarPix(false);
      resolve(ok);
    };
    const etapa = (e) => {
      q.pixPlanos.hidden = e !== 'planos';
      q.pixPagar.hidden = e !== 'pagar';
      q.pixFeito.hidden = e !== 'feito';
      q.pixCancelar.hidden = e === 'feito';
    };
    // situação do Pix no servidor (null se não deu para saber); no máximo 6 s
    const consultar = async (id, chave = '') => {
      if (falso) return falso.status();
      try {
        return await Promise.race([
          pedir(`/pix/${encodeURIComponent(id)}?ap=${encodeURIComponent(aparelho())}&k=${encodeURIComponent(chave)}`),
          new Promise((r) => { setTimeout(() => r(null), 6000); }),
        ]);
      } catch { return null; }
    };
    // pagamento caiu: marca o vídeo como pago e, no pacote, mostra o código
    const confirmar = (r, id) => {
      pago = id;
      limparPendente();
      const guardado = salvoId || autoId;
      if (guardado) VS.atualizar(guardado, { pago }).catch(() => {});
      api.track(r.codigo ? 'camera-pacote-pago' : 'camera-pix-pago');
      if (r.codigo) {
        guardarPasse(r.codigo, r.expira);
        if (r.renovado) conferirPasse(); // celular novo entra no código renovado (com o limite de sempre)
        q.pixAte.textContent = dataCurta(r.expira);
        q.pixCod.textContent = r.codigo;
        q.pixSt.textContent = '';
        q.pixZap.textContent = '📲 Mandar o código para o meu WhatsApp';
        q.pixZap.onclick = () => mandarCodigo(r);
        etapa('feito');
        q.pixContinuar.textContent = lojaHistorico ? 'Ver o histórico completo' : loja ? '● Gravar agora' : 'Continuar';
        q.pixContinuar.onclick = () => sair(true);
      } else {
        q.pixSt.textContent = 'Pagamento confirmado! Preparando o vídeo…';
        setTimeout(() => sair(true), 700);
      }
    };
    q.pixCancelar.onclick = async () => {
      if (acabou) return;
      if (cobAtual) {
        // pode ter pago agora mesmo: confere uma última vez antes de largar o Pix
        clearTimeout(timer);
        q.pixCancelar.disabled = true;
        q.pixSt.textContent = 'Conferindo o pagamento…';
        const r = await consultar(cobAtual.id, cobAtual.chave);
        q.pixCancelar.disabled = false;
        if (acabou) return;
        if (r?.pago) { confirmar(r, cobAtual.id); return; }
        // sem resposta (sem internet): guarda tudo para conferir depois; não pagou: esquece
        if (r) { limparPendente(); esquecerAuto(); }
      }
      api.track('camera-pix-cancelado');
      sair(false);
    };

    const carregarPlanos = async (cupom) => {
      q.planoPacote.disabled = q.planoVideo.disabled = true;
      q.pixSt.textContent = 'Carregando…';
      try {
        planos = falso ? falso.planos(cupom) : await pedir(`/planos?cupom=${encodeURIComponent(cupom || '')}`);
      } catch { planos = null; }
      if (acabou) return;
      if (planos?.video == null) { planos = null; semInternet = true; q.pixSt.textContent = semNet; return; }
      semInternet = false;
      guardarPrecos(planos);
      q.precoVideo.textContent = reais(planos.video);
      const comDesconto = planos.cupom && planos.pacote < planos.pacoteCheio;
      q.precoPacote.innerHTML = comDesconto ? `<s>${reais(planos.pacoteCheio)}</s> ${reais(planos.pacote)}` : reais(planos.pacote);
      q.planoPacote.disabled = q.planoVideo.disabled = false;
      // planos a mais que o dono pôs à venda (Temporada, Anual, Criatório...)
      q.planosExtra.replaceChildren(...(planos.planos || []).filter((p) => p.id !== 'video' && p.id !== 'pacote').map((p) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn ghost cam-plano';
        const nome = document.createElement('span');
        nome.textContent = p.aparelhos > 2 ? `${p.nome} · ${p.aparelhos} celulares` : p.nome;
        const preco = document.createElement('b');
        preco.innerHTML = p.preco < p.cheio ? `<s>${reais(p.cheio)}</s> ${reais(p.preco)}` : reais(p.preco);
        b.append(nome, preco);
        b.onclick = () => pagar(p.id);
        return b;
      }));
      q.pixSt.textContent = '';
      if (!cupom) return;
      if (planos.cupom) {
        salvarPref(CUPOM_KEY, planos.cupom);
        q.cupom.value = planos.cupom;
        q.pixSt.textContent = comDesconto ? `✓ Cupom ${planos.cupom}: desconto nos planos Pro` : `✓ Cupom ${planos.cupom} aplicado`;
        q.temCod.open = false;
      } else {
        try { localStorage.removeItem(CUPOM_KEY); } catch { /* ok */ }
        q.pixSt.textContent = 'Não achamos esse cupom. Confira as letras.';
      }
    };
    const escolherDeNovo = (aviso) => {
      cobAtual = null;
      checar = null;
      clearTimeout(timer);
      etapa('planos');
      carregarPlanos(q.cupom.value).then(() => { if (!acabou && planos) q.pixSt.textContent = aviso; });
    };

    // mostra o Pix (copia e cola e QR Code) e fica conferindo até cair
    const esperar = (cob, imediato = false) => {
      cobAtual = cob;
      etapa('pagar');
      if (cob.valor > 0) q.pixValor.textContent = reais(cob.valor);
      q.pixQr.src = cob.qrPng ? `data:image/png;base64,${cob.qrPng}` : '';
      q.pixQr.hidden = !cob.qrPng;
      q.pixOutro.open = false;
      q.pixCodigo.hidden = true;
      q.pixCodigo.value = cob.copiaECola;
      q.pixCopiar.disabled = false;
      q.pixCopiar.textContent = 'Copiar código Pix';
      q.pixCopiar.onclick = async () => {
        try {
          await navigator.clipboard.writeText(cob.copiaECola);
          q.pixCopiar.textContent = '✓ Copiado! Agora abra o app do banco';
        } catch {
          q.pixCodigo.hidden = false;
          q.pixCodigo.focus();
          q.pixCodigo.select();
          q.pixCopiar.textContent = 'Segure o dedo no código acima e copie';
        }
      };
      q.pixSt.textContent = imediato ? 'Conferindo o pagamento…' : '⏳ Esperando o pagamento…';
      const expira = Date.parse(cob.expiraEm) || Date.now() + 30 * 60_000;
      let consultando = false;
      checar = async () => {
        if (acabou || consultando || cobAtual !== cob) return;
        consultando = true;
        const r = await consultar(cob.id, cob.chave);
        consultando = false;
        if (acabou || cobAtual !== cob) return;
        const sit = r ? CB.situacaoPendente({ expiraEm: new Date(expira).toISOString() }, r.pago) : null;
        if (sit === 'pago') { confirmar(r, cob.id); return; }
        if (sit === 'vencido' || (!r && Date.now() > expira + 60_000)) {
          // venceu sem pagar: escolhe e gera outro Pix ali mesmo
          limparPendente();
          escolherDeNovo('Aquele Pix venceu sem pagamento. Escolha de novo para gerar outro.');
          return;
        }
        q.pixSt.textContent = '⏳ Esperando o pagamento…';
        timer = setTimeout(checar, 3000);
      };
      // ao voltar do app do banco, confere na hora
      document.removeEventListener('visibilitychange', aoVoltar);
      document.addEventListener('visibilitychange', aoVoltar);
      timer = setTimeout(checar, imediato ? 0 : 3000);
    };

    const pagar = async (produto) => {
      if (!planos) return;
      // a tela anunciou renovação, mas o código saiu do celular nesse meio tempo (cancelado): avisa antes
      if (produto !== 'video' && !q.renova.hidden && !aRenovar()) {
        mostrarRenova();
        escolherDeNovo('Aquele código não vale mais. Se escolher de novo, vai comprar um código novo.');
        return;
      }
      api.track(`camera-pix-plano-${produto}`);
      etapa('pagar');
      const escolhido = planos.planos?.find((p) => p.id === produto);
      const valorTela = escolhido ? escolhido.preco : produto === 'pacote' ? planos.pacote : planos.video;
      q.pixValor.textContent = reais(valorTela);
      q.pixQr.hidden = true;
      q.pixOutro.open = false;
      q.pixCodigo.hidden = true;
      q.pixCodigo.value = '';
      q.pixCopiar.disabled = true;
      q.pixCopiar.textContent = 'Copiar código Pix';
      q.pixSt.textContent = 'Gerando o Pix…';
      let cob = null;
      try {
        // ref: link de divulgador aberto neste celular (o servidor só considera os últimos 30 dias)
        let ref = null;
        try { ref = JSON.parse(localStorage.getItem('contador-cantos.ref') || 'null'); } catch { /* sem link */ }
        const renovar = produto === 'video' ? '' : aRenovar();
        cob = falso ? falso.cob(produto, valorTela) : await pedir('/pix', { produto, cupom: planos.cupom || '', ref, ...(renovar ? { renovar, aparelho: aparelho() } : {}) });
      } catch { /* sem internet */ }
      if (acabou) return;
      // não vender outro código sem avisar: explica e espera a pessoa escolher de novo
      if (cob?.naoRenova) { codigoNovo = true; mostrarRenova(); escolherDeNovo(`${cob.erro} Se escolher de novo, vai comprar um código novo.`); return; }
      if (cob?.foraDeVenda) { escolherDeNovo(cob.erro); return; } // o dono tirou o plano da venda
      if (!cob?.id) {
        semInternet = !cob;
        q.pixSt.textContent = cob ? 'Não deu para gerar o Pix agora. Toque em Voltar e tente de novo.' : semNet;
        return;
      }
      api.track('camera-pix-gerado');
      // guarda o vídeo e o Pix antes da pessoa sair para o banco
      const vid = loja ? null : await protegerVideo();
      if (acabou) return;
      // comprado antes de gravar: anota o Pix sem vídeo (ao voltar do banco, entrega o código)
      if (vid || loja) salvarPref(PEND_KEY, JSON.stringify(CB.novoPendente(cob, vid || null, cob.produto || produto)));
      esperar(cob);
    };

    q.planoPacote.onclick = () => pagar('pacote');
    q.planoVideo.onclick = () => pagar('video');
    // um campo só: código do pacote (STRIKE-XXXXXX) ou cupom de desconto
    const ativarCodigo = async (codigo) => {
      q.pixSt.textContent = 'Conferindo o código…';
      let r = null;
      try { r = falso ? falso.passe(codigo) : await pedir('/passe', { codigo, aparelho: aparelho() }); } catch { /* sem internet */ }
      if (acabou) return true;
      if (r?.ativo) {
        guardarPasse(r.codigo, r.expira, r);
        api.track('camera-passe-ativado');
        if (CB.limitado(r) && !(r.restam > 0)) {
          q.pixSt.textContent = 'Este código já liberou todos os vídeos dele.';
          return true;
        }
        // código com limite: o vídeo é gasto logo depois (garantirPagamento), conferido no servidor
        if (!CB.limitado(r)) pago = 'passe';
        q.pixSt.textContent = CB.textoPasse(lerPasse());
        setTimeout(() => sair(true), 900);
        return true;
      }
      // código vencido: guarda para os planos renovarem esse mesmo código
      if (r?.vencido && r.codigo && !passeAtivo()) {
        guardarPasse(r.codigo, r.expira);
        codigoNovo = false;
        mostrarRenova();
        q.temCod.open = false;
        q.pixSt.textContent = 'Este código venceu. Escolha um plano Pro para renovar.';
        return true;
      }
      q.pixSt.textContent = r?.erro || 'Sem internet agora. Tente de novo quando tiver sinal.';
      return !!r;
    };
    q.cupomOk.onclick = async () => {
      const txt = q.cupom.value.trim();
      if (!txt) { q.cupom.focus(); return; }
      q.cupomOk.disabled = true;
      const limpo = txt.toUpperCase().replace(/[^A-Z0-9]/g, '');
      try {
        if (limpo.startsWith('STRIKE')) { await ativarCodigo(txt); return; }
        await carregarPlanos(txt);
        // não era cupom: pode ser o código do pacote digitado sem o STRIKE
        if (!acabou && planos && !planos.cupom && (limpo.length === 6 || limpo.length === 10)) await ativarCodigo(txt);
      } finally { q.cupomOk.disabled = false; }
    };
    q.cupom.onkeydown = (e) => { if (e.key === 'Enter') q.cupomOk.click(); };

    q.cupom.value = lerPref(CUPOM_KEY, '');
    q.temCod.open = false;
    mostrarRenova();
    q.precoVideo.textContent = q.precoPacote.textContent = '…';
    q.planosExtra.replaceChildren();
    q.planoVideo.hidden = loja; // "só este vídeo" não existe antes de gravar
    q.pixEscolha.textContent = loja ? 'Libere tudo isso agora:' : 'Escolha uma opção:';
    mostrarPix(true);
    if (pend) { esperar(pend, true); return; }
    etapa('planos');
    // aviso: ex. "Este código já liberou os 5 vídeos dele." (mostrado depois de carregar os planos)
    carregarPlanos(q.cupom.value).then(() => { if (aviso && !acabou && planos && !q.pixSt.textContent) q.pixSt.textContent = aviso; });
  });
}

// Guarda a gravação no celular (como o "Liberar depois") para não perder o vídeo se o
// navegador fechar enquanto a pessoa paga no app do banco. Devolve o id guardado.
async function protegerVideo() {
  if (salvoId || autoId) return salvoId || autoId;
  if (!arquivo) return null;
  const v = { ...registroVideo(), auto: true };
  try { await VS.salvar(v); } catch { return null; } // sem espaço: segue sem a proteção
  autoId = v.id;
  return v.id;
}

// Larga o vídeo guardado sozinho (já entregue, descartado ou Pix desistido).
function esquecerAuto() {
  if (!autoId) return;
  const id = autoId;
  autoId = null;
  if (lerPendente()?.video === id) limparPendente();
  VS.apagar(id).catch(() => {});
}

function registroVideo() {
  return {
    id: gravId || VS.novoId(), criado: Date.now(), arquivo, eventos, sessDur, pvDur, horiz, qual, fps: fpsRec,
    corte: { ...corte }, pago,
    ave: api.getSession().bird.trim(), dono: api.getOwner().trim(), especie: api.getSpecies(),
  };
}

// Manda o código do pacote para a própria pessoa (WhatsApp ou outro app), para não perder.
async function mandarCodigo(r) {
  const texto = CB.mensagemCodigo(r.codigo, r.expira, r.aparelhos);
  api.track('camera-codigo-enviado');
  try {
    if (navigator.share) { await navigator.share({ text: texto }); return; }
  } catch (err) {
    if (err?.name === 'AbortError') return;
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(texto)}`, '_blank', 'noopener');
}

function guardarPrecos(p) {
  if (Number(p?.video) > 0) salvarPref(PRECOS_KEY, JSON.stringify({ video: p.video, pacote: p.pacote }));
}

// Preços atuais em segundo plano (com o cupom guardado), para o botão e a prévia.
async function atualizarPrecos() {
  const base = pixApi();
  if (!base || base === 'fake' || !navigator.onLine) {
    if (base === 'fake') guardarPrecos(pixFalso().planos(lerPref(CUPOM_KEY, '')));
    return;
  }
  try {
    const r = await fetch(`${base}/planos?cupom=${encodeURIComponent(lerPref(CUPOM_KEY, ''))}`);
    guardarPrecos(await r.json());
    if (phase === 'previa' && root) atualizarTimeline();
    if (phase === 'idle') atualizarLoja();
  } catch { /* sem internet: fica o que estava guardado */ }
}

// Abre o vídeo do Pix que ficou no meio (navegador fechou no banco) e confere o pagamento.
async function retomarPendente(pend) {
  // compra feita antes de gravar (sem vídeo): reabre a tela do Pix e entrega o código
  if (!pend.video) { await abrirLoja(pend); return false; }
  const v = await VS.obter(pend.video).catch(() => null);
  if (!v) { limparPendente(); return false; }
  await abrirSalvo(v.id);
  if (v.auto) { autoId = v.id; salvoId = null; q.discard.textContent = APAGAR; }
  if (pago) { limparPendente(); return true; }
  api.track('camera-pix-retomado');
  const ok = await garantirPagamento(pend);
  if (ok) {
    q.pvInfo.hidden = false;
    q.pvInfo.classList.add('ok');
    q.pvInfo.textContent = '✓ Pagamento confirmado! Toque no botão abaixo para salvar o vídeo.';
  }
  return true;
}

// Botão de comprar na tela da câmera (antes de gravar): só os planos com dias.
async function abrirLoja(pend = null, doHistorico = false) {
  if (phase !== 'idle' && !pend) return;
  api.track(doHistorico ? 'historico-loja' : pend ? 'camera-loja-retomada' : 'camera-loja');
  lojaHistorico = doHistorico;
  mostrar('comprar');
  await cobrarPix(pend, '', true);
  lojaHistorico = false;
  pago = null; // a compra vale pelo código guardado, não por esta tela
  mostrar('idle');
}

// Linha do código e botão de comprar na tela da câmera.
function atualizarLoja() {
  if (!root || !q.loja) return;
  const ativo = passeAtivo();
  q.lojaInfo.hidden = !cobrando() || !ativo;
  if (ativo) q.lojaInfo.textContent = CB.textoPasse(lerPasse());
  const renovar = ativo && CB.horaDeRenovar(lerPasse());
  q.loja.hidden = !cobrando() || (ativo && !passeLimitado() && !renovar);
  q.loja.textContent = renovar ? '⭐ Renovar o Strike Pro (os dias somam)' : CB.textoComprar(precosSalvos()?.pacote);
}

// Libera esta gravação: código sem limite libera direto; código com limite gasta 1 vídeo
// (conferido no servidor); senão Pix (avulso ou pacote).
async function garantirPagamento(pend = null, tentativa = 0) {
  if (!cobrando() || pago) return true;
  const guardado = () => salvoId || autoId;
  const marcar = () => { if (guardado()) VS.atualizar(guardado(), { pago }).catch(() => {}); atualizarTimeline(); };
  let aviso = '';
  // com internet, confirma com o servidor antes de liberar (código estornado ou cancelado para aqui).
  // Sem resposta em 3 s ou sem internet, vale o código guardado, para funcionar no torneio sem sinal.
  if (tentativa === 0 && lerPasse() && navigator.onLine) {
    await Promise.race([conferirPasse(), new Promise((r) => setTimeout(r, 3000))]);
  }
  if (passeAtivo()) {
    if (!passeLimitado()) { pago = 'passe'; marcar(); return true; }
    const r = await gastarVideo();
    if (r === true) { marcar(); return true; }
    if (r === 'sem-internet') { atualizarTimeline(); return false; }
    aviso = r; // acabou ou foi cancelado: segue para o Pix com o aviso
  }
  const p = pend || lerPendente();
  const ok = await cobrarPix(p && p.video && p.video === guardado() ? p : null, aviso);
  if (!ok) { atualizarTimeline(); return false; }
  // acabou de ativar um código com limite: gasta 1 vídeo dele agora
  if (!pago && passeLimitado() && tentativa < 1) return garantirPagamento(null, tentativa + 1);
  marcar();
  return !!pago;
}

// Gasta 1 vídeo do código com limite. true = liberado; 'sem-internet'; ou o aviso do servidor.
async function gastarVideo() {
  const p = lerPasse();
  const base = pixApi();
  q.pvInfo.hidden = false;
  q.pvInfo.classList.remove('ok');
  q.pvInfo.textContent = 'Conferindo seu código…';
  let r = null;
  let status = 0;
  if (base === 'fake') { r = pixFalso().usar(p.codigo, gravId); status = r.ok ? 200 : 403; } else {
    try {
      const res = await fetch(`${base}/passe/usar`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codigo: p.codigo, aparelho: aparelho(), video: gravId }),
      });
      status = res.status;
      r = await res.json();
    } catch { /* sem internet */ }
  }
  if (r?.ok) {
    guardarPasse(r.codigo, r.expira, r);
    pago = 'passe';
    api.track('camera-codigo-usado');
    q.pvInfo.classList.add('ok');
    q.pvInfo.textContent = r.restam > 0
      ? `✓ Liberado pelo código. Restam ${r.restam} ${r.restam === 1 ? 'vídeo' : 'vídeos'}.`
      : '✓ Liberado pelo código. Este foi o último vídeo dele.';
    return true;
  }
  if (!r || status >= 500) {
    semInternet = true;
    q.pvInfo.textContent = 'Seu código conta os vídeos e precisa de internet para liberar. Toque em "Liberar depois": o vídeo fica guardado e você libera em casa.';
    return 'sem-internet';
  }
  if (r.esgotado) guardarPasse(p.codigo, p.expira, { usos: r.usos, restam: 0 });
  else if (status === 404 || status === 409) { try { localStorage.removeItem(PASSE_KEY); } catch { /* ok */ } }
  else if (status === 410) guardarPasse(p.codigo, r.expira || p.expira, p);
  q.pvInfo.textContent = textoCobranca();
  return r.erro || 'Seu código não liberou este vídeo.';
}

// Confere em silêncio, com internet, se o pacote guardado ainda vale (e a data certa).
// uma conferência por vez: quem chama junto (abrir a tela e liberar o vídeo) espera a mesma resposta
let conferindo = null;
function conferirPasse() {
  conferindo ||= conferirPasseAgora().finally(() => { conferindo = null; });
  return conferindo;
}
async function conferirPasseAgora() {
  const p = lerPasse();
  const base = pixApi();
  if (!p || !base || base === 'fake' || !navigator.onLine) return;
  try {
    const r = await fetch(`${base}/passe`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo: p.codigo, aparelho: aparelho() }),
    });
    const d = await r.json();
    if (d?.ativo) guardarPasse(d.codigo, d.expira, d);
    else if (r.status === 410) guardarPasse(p.codigo, d.expira || p.expira); // venceu: guarda para avisar
    else if (r.status === 404 || r.status === 409) localStorage.removeItem(PASSE_KEY);
    if (phase === 'idle') atualizarLoja();
  } catch { /* sem internet: vale o que está guardado */ }
}

async function aprovar() {
  if (!arquivo || exportando) return;
  if (arquivoPronto) { await entregar(arquivoPronto); return; }
  // o placar é desenhado agora, contando a partir do início do trecho (vídeo todo também)
  api.track(trechoInteiro() ? 'camera-aprovou' : 'camera-aprovou-trecho');
  // o áudio do trecho só pode ser ligado dentro do toque: cria aqui, antes de qualquer espera
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  ac.resume().catch(() => {});
  // cobrança: pacote ativo libera direto; senão Pix (avulso, uma vez por gravação, ou pacote)
  if (!(await garantirPagamento())) { ac.close().catch(() => {}); return; }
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
  q.approve.textContent = '📤 Enviar ou salvar o vídeo';
  q.editar.hidden = true;
  q.pvInfo.hidden = false;
  q.pvInfo.classList.add('ok');
  q.pvInfo.textContent = '✓ Vídeo pronto! Toque no botão abaixo para mandar no WhatsApp ou salvar.';
}

async function entregar(file) {
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file] });
      api.track('camera-video-compartilhado');
    } else baixar(file);
    esquecerAuto(); // entregue: a cópia guardada para o Pix não precisa mais ocupar espaço
  } catch (err) {
    if (err?.name !== 'AbortError') { baixar(file); esquecerAuto(); }
  }
  q.approve.textContent = '📤 Enviar ou salvar de novo';
  q.discard.textContent = '● Gravar outro vídeo';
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
    const bitrate = taxa(fpsRec);
    if (!(await MB.canEncodeVideo('avc', { width: largura, height: altura, bitrate }))) throw new Error('sem-encoder');

    const c = document.createElement('canvas');
    c.width = largura;
    c.height = altura;
    const g = c.getContext('2d');
    const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
    // 'realtime' prioriza velocidade; a taxa de bits alta mantém a qualidade
    const vsrc = new MB.CanvasSource(c, { codec: 'avc', bitrate, keyFrameInterval: 2, latencyMode: 'realtime', ...hw });
    output.addVideoTrack(vsrc, { frameRate: fpsRec });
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
    const placarOn = comPlacar; // escolha feita na prévia, na hora de salvar
    const pintar = (sample, t, final) => {
      if (!placarOn) { if (sample) sample.draw(g, 0, 0, largura, altura); return; }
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
          await vsrc.add(ts, sample.duration || 1 / fpsRec);
          q.exportTxt.textContent = `Preparando o vídeo… ${Math.min(99, Math.round((ts / total) * 100))}% de ${fmtS(total)}.`;
        } finally {
          sample.close();
        }
      }
      // segura o RESULTADO FINAL por alguns segundos sobre o último quadro (só com o placar)
      if (placarOn) {
        const ultimo = await sink.getSample(Math.max(ini, fim - 0.05));
        const passo = 0.1;
        for (let k = 0; k * passo < FIM_MS / 1000; k++) {
          pintar(ultimo, fim, true);
          await vsrc.add(total + k * passo, passo);
        }
        ultimo?.close();
      }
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
        const placarOn = comPlacar; // escolha feita na prévia, na hora de salvar
        const segura = placarOn ? FIM_MS : 0; // sem placar não há resultado final para mostrar
        const pintar = () => {
          g.setTransform(1, 0, 0, 1, 0, 0);
          g.drawImage(v, 0, 0, c.width, c.height);
          if (!placarOn) return;
          g.setTransform(c.width / W, 0, 0, c.height / H, 0, 0);
          desenharOverlay(g, estadoTrecho(v.currentTime, ini, fim, !!finalizando));
        };
        pintar();
        const out = c.captureStream(fpsRec);
        const dest = ac.createMediaStreamDestination();
        ac.createMediaElementSource(v).connect(dest); // som vai só para o arquivo, não para o alto-falante
        for (const t of dest.stream.getAudioTracks()) out.addTrack(t);
        const tipo = tipoVideo();
        try {
          rec = new MediaRecorder(out, { ...(tipo && { mimeType: tipo }), videoBitsPerSecond: taxa(fpsRec), audioBitsPerSecond: 128_000 });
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
          if (finalizando && performance.now() - finalizando >= segura) { if (rec.state === 'recording') rec.stop(); return; }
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

// ---------- vídeos guardados para liberar depois (sem internet no clube) ----------
async function contarGuardados() {
  const n = await VS.pendentes();
  if (!q.videos) return;
  q.videos.hidden = n === 0;
  q.videos.textContent = `📼 Vídeos para liberar (${n})`;
}

async function guardarParaDepois() {
  if (!arquivo || exportando) return;
  // já guardado sozinho para o Pix: vira um vídeo da lista "para liberar"
  const v = autoId ? { ...(await VS.obter(autoId).catch(() => null) || registroVideo()), auto: false } : registroVideo();
  if (autoId) { v.id = autoId; autoId = null; }
  q.depois.disabled = true;
  try {
    await VS.salvar(v);
  } catch {
    q.depois.disabled = false;
    q.pvInfo.textContent = 'Não deu para guardar o vídeo (falta espaço no celular?).';
    return;
  }
  salvoId = v.id;
  ident = { ave: v.ave, dono: v.dono, especie: v.especie };
  api.track('camera-guardou');
  // Android: avisa sozinho quando a internet voltar (mesmo com o app fechado)
  if (!navigator.onLine) navigator.serviceWorker?.ready.then((r) => r.sync?.register('videos-pendentes')).catch(() => {});
  mostrarLembrete();
}

function mostrarLembrete() {
  const d = VS.horarioSugerido();
  q.hora.value = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  q.agenda.textContent = '📅 Pôr lembrete na agenda';
  q.lembrete.hidden = false;
  for (const el of [q.pvRow, q.corte, q.tl, q.pvInfo, q.depois, q.discard]) el.hidden = true;
}

async function porNaAgenda() {
  const [h, m] = (q.hora.value || '13:30').split(':').map(Number);
  const quando = new Date();
  quando.setHours(h, m, 0, 0);
  if (quando.getTime() < Date.now()) quando.setDate(quando.getDate() + 1); // horário já passou: amanhã
  const n = Math.max(1, await VS.pendentes());
  const ics = new File([VS.lembreteIcs(quando, n)], 'lembrete-videos-da-roda.ics', { type: 'text/calendar' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(ics);
  a.download = ics.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  q.agenda.textContent = `✓ Lembrete das ${q.hora.value} criado. Abra o arquivo para pôr na agenda`;
  api.track('camera-lembrete-agenda');
}

async function abrirLista() {
  if (phase !== 'idle' && phase !== 'lista') return;
  mostrar('lista');
  let itens = [];
  try { itens = await VS.listar(); } catch { /* sem armazenamento */ }
  let usado = '';
  try {
    const e = await navigator.storage?.estimate?.();
    if (e?.usage) usado = ` · ${Math.round(e.usage / 1e6)} MB usados no celular`;
  } catch { /* ok */ }
  q.listaSub.textContent = itens.length
    ? `${itens.length} ${itens.length === 1 ? 'vídeo guardado' : 'vídeos guardados'}${usado}. Somem sozinhos em ${VS.VALIDADE_DIAS} dias.`
    : 'Nenhum vídeo guardado.';
  q.listaItens.replaceChildren(...itens.map((v) => {
    const li = document.createElement('li');
    li.className = 'cam-item';
    const d = new Date(v.criado);
    const quando = `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}`;
    const n = v.eventos.filter((e) => e < v.sessDur).length;
    const info = document.createElement('div');
    info.className = 'cam-item-info';
    const t = document.createElement('strong');
    t.textContent = v.ave || 'Ave sem nome';
    const sub = document.createElement('span');
    sub.textContent = `${quando} · vídeo ${fmtS(v.sessDur)} · ${n} cantos · ${Math.max(1, Math.round(v.arquivo.size / 1e6))} MB`;
    const st = document.createElement('span');
    st.className = v.pago ? 'cam-item-pago' : 'cam-item-pend';
    st.textContent = v.pago ? 'Liberado ✓ (pode baixar de novo)' : `Falta liberar · some em ${VS.diasRestantes(v)} ${VS.diasRestantes(v) === 1 ? 'dia' : 'dias'}`;
    info.append(t, sub, st);
    const abrirB = document.createElement('button');
    abrirB.type = 'button';
    abrirB.className = 'btn primary';
    abrirB.textContent = v.pago ? 'Abrir' : 'Liberar';
    abrirB.addEventListener('click', () => abrirSalvo(v.id));
    const apagarB = document.createElement('button');
    apagarB.type = 'button';
    apagarB.className = 'btn ghost';
    apagarB.textContent = 'Apagar';
    apagarB.addEventListener('click', async () => {
      if (!confirm(v.pago ? 'Apagar este vídeo do celular?' : 'Apagar este vídeo? Ele ainda não foi liberado.')) return;
      await VS.apagar(v.id).catch(() => {});
      api.track('camera-guardado-apagado');
      abrirLista();
    });
    const acoes = document.createElement('div');
    acoes.className = 'cam-item-acoes';
    acoes.append(abrirB, apagarB);
    li.append(info, acoes);
    return li;
  }));
}

// Abre um vídeo guardado na prévia, do jeito que estava (trecho, toques, ave e proprietário).
async function abrirSalvo(id) {
  const v = await VS.obter(id).catch(() => null);
  if (!v) { abrirLista(); return; }
  cancelAnimationFrame(raf);
  pararCamera();
  limparPrevia();
  salvoId = v.id;
  gravId = v.id;
  autoId = null;
  ident = { ave: v.ave, dono: v.dono, especie: v.especie };
  eventos = v.eventos;
  sessDur = v.sessDur;
  pvDur = v.pvDur;
  pago = v.pago || null;
  comPlacar = true;
  q.hudChk.checked = true;
  qual = QUALIDADES[v.qual] ? v.qual : qual;
  fpsRec = v.fps || 30;
  medidas(!!v.horiz);
  arquivo = v.arquivo;
  tipoArquivo = v.arquivo.type;
  arquivoPronto = null;
  const pl = layout().placar;
  const pct = (a, t) => `${(a / t) * 100}%`;
  Object.assign(q.pvCover.style, { left: pct(pl.x, W), top: pct(pl.y, H), width: pct(pl.w, W), height: pct(pl.h, H) });
  q.pv.classList.toggle('deitado', horiz);
  previaUrl = URL.createObjectURL(v.arquivo);
  q.pvVideo.src = previaUrl;
  q.pvVideo.muted = false;
  corte = { ...v.corte };
  janela = 60;
  melhor = melhorTrecho();
  q.pvInfo.classList.remove('ok');
  q.pvInfo.textContent = pago
    ? 'Já pago: pode baixar de novo ou escolher outro trecho.'
    : textoCobranca();
  q.discard.textContent = 'Voltar';
  q.pvInfo.hidden = !q.pvInfo.textContent;
  fecharEditor();
  q.lembrete.hidden = true;
  q.depois.hidden = true;
  mostrarExportando(false);
  mostrar('previa');
  atualizarTimeline();
  cancelAnimationFrame(rafPv);
  loopPrevia();
  api.track('camera-guardado-aberto');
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
