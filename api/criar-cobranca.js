// Cria a cobrança da agência no Mercado Pago.
// Corpo: { plano: 'anual' | 'mensal', promotores: [{ nome, email }] }
// - anual: pagamento avulso por Pix ou débito (valor com desconto da faixa)
// - mensal: assinatura no cartão de crédito com renovação automática (sem desconto)
// Guarda a cobrança em cobrancas/{id}. O aviso do Mercado Pago (mp-webhook-planos) confirma e age.
const admin = require('firebase-admin');
const crypto = require('crypto');
const { valorAgencia, quantidade } = require('../lib/precos');

const ORIGENS = ['https://promotor-ajudante.vercel.app', 'https://agencia-ajudante.vercel.app'];
const URL_AGENCIA = 'https://agencia-ajudante.vercel.app/';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PROMOTORES = 200;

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

    const agDoc = await db.collection('agencias').doc(dec.uid).get();
    if (!agDoc.exists) return res.status(403).json({ erro: 'nao-agencia' });
    const agenciaEmail = String(dec.email || '').trim().toLowerCase();
    const agenciaNome = (agDoc.data() && (agDoc.data().nomeExibido || agDoc.data().nome)) || '';

    const plano = req.body && req.body.plano;
    if (plano !== 'anual' && plano !== 'mensal') return res.status(400).json({ erro: 'plano-invalido' });

    // limpa a lista: sem duplicados, sem a própria agência, e-mail válido, nome preenchido
    const vistos = new Set();
    const promotores = [];
    for (const p of (Array.isArray(req.body.promotores) ? req.body.promotores : [])) {
      const email = String((p && p.email) || '').trim().toLowerCase();
      const nome = String((p && p.nome) || '').trim().slice(0, 120);
      if (!EMAIL_RE.test(email) || !nome || email === agenciaEmail || vistos.has(email)) continue;
      vistos.add(email);
      promotores.push({ nome, email });
      if (promotores.length >= MAX_PROMOTORES) break;
    }
    if (!promotores.length) return res.status(400).json({ erro: 'sem-promotores' });

    const n = quantidade(promotores.length);
    // VALOR_TESTE (variável na Vercel): quando existir, cobra esse valor em vez do calculado.
    // Use só para testes reais em valor simbólico. Apague a variável para voltar ao valor normal.
    const valorTeste = Number(process.env.VALOR_TESTE);
    const valor = valorTeste > 0 ? valorTeste : valorAgencia(n, plano);
    if (valorTeste > 0) console.warn('VALOR_TESTE ativo: cobrança de', valorTeste);
    const id = crypto.randomBytes(12).toString('hex');
    await db.collection('cobrancas').doc(id).set({
      agenciaUid: dec.uid, agenciaEmail, agenciaNome, plano, promotores, qtd: n, valor,
      status: 'aguardando', criadoEm: admin.firestore.FieldValue.serverTimestamp(),
    });

    const base = process.env.APP_URL || `https://${req.headers.host}`;
    const notificacao = `${base}/api/mp-webhook-planos`;
    const titulo = `Plano ${plano} da agência (${n} promotor${n > 1 ? 'es' : ''})`;

    let url;
    if (plano === 'anual') {
      const r = await fetch('https://api.mercadopago.com/checkout/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
        body: JSON.stringify({
          items: [{ title: titulo, quantity: 1, unit_price: valor, currency_id: 'BRL' }],
          statement_descriptor: 'PROMOTORAJUDANTE',
          external_reference: id,
          payment_methods: { excluded_payment_types: [{ id: 'credit_card' }, { id: 'ticket' }] },
          notification_url: notificacao,
          back_urls: { success: URL_AGENCIA, failure: URL_AGENCIA, pending: URL_AGENCIA },
          auto_return: 'approved',
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.init_point) { console.error('mp-preferencia-body:', JSON.stringify(j).slice(0, 500)); throw new Error('mp-preferencia:' + r.status); }
      url = j.init_point;
    } else {
      const r = await fetch('https://api.mercadopago.com/preapproval', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
        body: JSON.stringify({
          reason: titulo,
          external_reference: id,
          payer_email: agenciaEmail,
          back_url: URL_AGENCIA,
          notification_url: notificacao,
          auto_recurring: { frequency: 1, frequency_type: 'months', transaction_amount: valor, currency_id: 'BRL' },
          status: 'pending',
        }),
      });
      const j = await r.json();
      if (!r.ok || !j.init_point) { console.error('mp-assinatura-body:', JSON.stringify(j).slice(0, 500)); throw new Error('mp-assinatura:' + r.status); }
      await db.collection('cobrancas').doc(id).update({ preapprovalId: j.id || null });
      url = j.init_point;
    }
    return res.status(200).json({ url, valor, qtd: n });
  } catch (e) {
    console.error('criar-cobranca:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
