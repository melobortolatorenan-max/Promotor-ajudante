// Cria o pagamento ANUAL por Pix ou débito no Mercado Pago, ligado ao usuário logado.
// Corpo: { tipo: 'agencia' }  — a quantidade de promotores é contada NO SERVIDOR
// (vinculos/{email da agência}/promotores). O número enviado pelo app é ignorado.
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
    const db = admin.firestore();

    const tipo = req.body && req.body.tipo;
    if (tipo !== 'agencia') return res.status(400).json({ erro: 'tipo-invalido' });

    // confirma que quem paga é uma agência cadastrada
    const agDoc = await db.collection('agencias').doc(dec.uid).get();
    if (!agDoc.exists) return res.status(403).json({ erro: 'nao-agencia' });

    // conta os promotores vinculados direto no banco
    const email = String(dec.email || '').trim().toLowerCase();
    if (!email) return res.status(403).json({ erro: 'sem-email' });
    const vinc = await db.collection('vinculos').doc(email).collection('promotores').get();
    const n = Math.max(1, vinc.size);

    const valor = precoAnualPixDebito('agencia', n);
    const base = process.env.APP_URL || `https://${req.headers.host}`;
    const referencia = JSON.stringify({ uid: dec.uid, tipo: 'agencia', qtd: n });

    const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
      body: JSON.stringify({
        items: [{ title: 'Plano anual da agência (' + n + ' promotor' + (n > 1 ? 'es' : '') + ')', quantity: 1, unit_price: valor, currency_id: 'BRL' }],
        statement_descriptor: 'PROMOTORAJUDANTE',
        external_reference: referencia,
        payer: dec.email ? { email: dec.email } : undefined,
        // Pix e débito somente: sem cartão de crédito neste pagamento avulso
        payment_methods: { excluded_payment_types: [{ id: 'credit_card' }, { id: 'ticket' }] },
        notification_url: `${base}/api/mp-webhook-planos`,
        back_urls: { success: 'https://agencia-ajudante.vercel.app/', failure: 'https://agencia-ajudante.vercel.app/', pending: 'https://agencia-ajudante.vercel.app/' },
        auto_return: 'approved',
      }),
    });
    const j = await r.json();
    if (!r.ok || !j.init_point) throw new Error('Mercado Pago: ' + JSON.stringify(j).slice(0, 300));
    return res.status(200).json({ url: j.init_point, valor, promotores: n });
  } catch (e) {
    console.error('criar-cobranca:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
