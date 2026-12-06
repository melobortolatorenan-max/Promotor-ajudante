// Cria o pagamento ANUAL por Pix no Mercado Pago e devolve o QR Code.
// Corpo: { plano: 'anual', promotores: [{ nome, email }] }
// (O plano mensal continua pela assinatura no cartão em criar-cobranca.)
// Guarda a cobrança em cobrancas/{id}. O aviso do Mercado Pago (mp-webhook-planos) confirma e age.
const admin = require('firebase-admin');
const crypto = require('crypto');
const { valorAgencia, quantidade } = require('../lib/precos');

const ORIGENS = ['https://promotor-ajudante.vercel.app', 'https://agencia-ajudante.vercel.app'];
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

    // só o plano anual tem Pix direto; o mensal é assinatura no cartão (criar-cobranca)
    const plano = req.body && req.body.plano;
    if (plano !== 'anual') return res.status(400).json({ erro: 'plano-invalido' });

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
      metodo: 'pix', status: 'aguardando', criadoEm: admin.firestore.FieldValue.serverTimestamp(),
    });

    const base = process.env.APP_URL || `https://${req.headers.host}`;
    const titulo = `Plano anual da agência (${n} promotor${n > 1 ? 'es' : ''})`;
    const r = await fetch('https://api.mercadopago.com/v1/payments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN,
        'X-Idempotency-Key': id,
      },
      body: JSON.stringify({
        transaction_amount: valor,
        description: titulo,
        payment_method_id: 'pix',
        payer: { email: agenciaEmail },
        external_reference: id,
        notification_url: `${base}/api/mp-webhook-planos`,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.id) throw new Error('mp-pix:' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
    const dados = (j.point_of_interaction && j.point_of_interaction.transaction_data) || {};
    if (!dados.qr_code || !dados.qr_code_base64) throw new Error('mp-pix-sem-qrcode');
    await db.collection('cobrancas').doc(id).update({ pagamentoId: String(j.id) });
    return res.status(200).json({
      cobrancaId: id, valor, qtd: n,
      qrCode: dados.qr_code_base64,
      copiaCola: dados.qr_code,
      expiracao: j.date_of_expiration || null,
    });
  } catch (e) {
    console.error('criar-pix:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
