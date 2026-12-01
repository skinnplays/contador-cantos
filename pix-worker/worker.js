// Cobrança Pix do vídeo da parcial (Contador Strike), via Mercado Pago.
// Roda na Cloudflare (Workers). A chave do Mercado Pago NÃO fica aqui: é o segredo
// MP_ACCESS_TOKEN, gravado com `npx wrangler secret put MP_ACCESS_TOKEN`.
//
//   POST /pix        cria uma cobrança Pix de R$ 1  -> { id, copiaECola, qrPng, expiraEm }
//   GET  /pix/:id    situação da cobrança           -> { status, pago }
//
// O app consulta a situação a cada poucos segundos até o pagamento cair.

const VALOR = 1.0;
const DESCRICAO = 'Vídeo da parcial - Contador Strike';
const VALIDADE_MIN = 30;
const MP = 'https://api.mercadopago.com/v1/payments';

export default {
  async fetch(req, env) {
    const origem = req.headers.get('Origin') || '';
    const permitidas = (env.ORIGENS || 'https://contadorstrike.app').split(',').map((s) => s.trim());
    const cors = {
      'Access-Control-Allow-Origin': permitidas.includes(origem) ? origem : permitidas[0],
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    };
    const json = (dados, status = 200) => new Response(JSON.stringify(dados), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (!permitidas.includes(origem)) return json({ erro: 'origem não permitida' }, 403);
    if (!env.MP_ACCESS_TOKEN) return json({ erro: 'cobrança não configurada' }, 503);

    const url = new URL(req.url);
    const auth = { Authorization: `Bearer ${env.MP_ACCESS_TOKEN}` };

    try {
      // cria a cobrança
      if (req.method === 'POST' && url.pathname === '/pix') {
        const expira = new Date(Date.now() + VALIDADE_MIN * 60_000);
        const r = await fetch(MP, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json', 'X-Idempotency-Key': crypto.randomUUID() },
          body: JSON.stringify({
            transaction_amount: VALOR,
            description: DESCRICAO,
            payment_method_id: 'pix',
            // o app não pede e-mail de ninguém; o Mercado Pago exige um, então vai o da loja
            payer: { email: env.EMAIL_PAGADOR || 'pix@contadorstrike.app' },
            date_of_expiration: expira.toISOString().replace('Z', '-00:00'),
            metadata: { app: 'contador-strike', produto: 'video-parcial' },
          }),
        });
        const p = await r.json();
        const tx = p?.point_of_interaction?.transaction_data;
        if (!r.ok || !tx?.qr_code) {
          console.log('erro ao criar pix', r.status, JSON.stringify(p).slice(0, 500));
          return json({ erro: 'não foi possível gerar o Pix agora' }, 502);
        }
        return json({ id: String(p.id), copiaECola: tx.qr_code, qrPng: tx.qr_code_base64, expiraEm: expira.toISOString() });
      }

      // consulta a situação
      const m = url.pathname.match(/^\/pix\/(\d{1,20})$/);
      if (req.method === 'GET' && m) {
        const r = await fetch(`${MP}/${m[1]}`, { headers: auth });
        if (!r.ok) return json({ erro: 'cobrança não encontrada' }, 404);
        const p = await r.json();
        // só vale um Pix deste produto, deste valor
        const nosso = p.payment_method_id === 'pix' && Number(p.transaction_amount) === VALOR
          && p.metadata?.produto === 'video-parcial';
        if (!nosso) return json({ erro: 'cobrança não encontrada' }, 404);
        return json({ status: p.status, pago: p.status === 'approved' });
      }

      return json({ erro: 'não encontrado' }, 404);
    } catch (err) {
      console.log('falha', String(err));
      return json({ erro: 'falha no servidor de pagamento' }, 500);
    }
  },
};
