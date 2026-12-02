// Cria o pagamento ANUAL por Pix ou débito no Mercado Pago, ligado ao usuário logado.
// Corpo: { tipo: 'agencia' | 'promotor', qtd: número de promotores (só agência) }
// Variáveis na Vercel: MP_ACCESS_TOKEN, FIREBASE_SERVICE_ACCOUNT (já usadas pelo app).
const admin = require('firebase-admin');
const { precoAnualPixDebito } = require('../lib/precos');

const ORIGENS = ['https://promotor-ajudante.vercel.app', 'https://agencia-ajudante.vercel.app'];

function iniciar() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const origem = req.headers.origin;
  if (ORIGENS.includes(origem)) res.setHeader('Access-Control-Allow-Origin', origem);
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  try {
    iniciar();
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ erro: 'sem-login' });
    const dec = await admin.auth().verifyIdToken(token);

    const tipo = req.body && req.body.tipo;
    const qtd = req.body && req.body.qtd;
    const valor = precoAnualPixDebito(tipo, qtd);   // lança erro se o tipo for inválido

    const base = process.env.APP_URL || `https://${req.headers.host}`;
    const referencia = JSON.stringify({ uid: dec.uid, tipo, qtd: tipo === 'agencia' ? Math.max(1, Math.floor(Number(qtd) || 1)) : 1 });
    const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
      body: JSON.stringify({
        items: [{ title: tipo === 'agencia' ? 'Plano anual da agência' : 'Plano anual do promotor', quantity: 1, unit_price: valor, currency_id: 'BRL' }],
        statement_descriptor: 'PROMOTORAJUDANTE',
        external_reference: referencia,
        payer: dec.email ? { email: dec.email } : undefined,
        // Pix e débito somente: sem cartão de crédito neste pagamento avulso
        payment_methods: { excluded_payment_types: [{ id: 'credit_card' }, { id: 'ticket' }] },
        notification_url: `${base}/api/mp-webhook-planos`,
        back_urls: { success: base + '/', failure: base + '/', pending: base + '/' },
        auto_return: 'approved',
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.init_point) throw new Error('Mercado Pago: ' + JSON.stringify(j).slice(0, 300));
    return res.status(200).json({ url: j.init_point, valor });
  } catch (e) {
    console.error('criar-cobranca:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
