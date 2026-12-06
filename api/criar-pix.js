// Cria o pagamento ANUAL por Pix no Mercado Pago e devolve o QR Code.
// Corpo: { plano: 'anual', promotores: [{ nome, email }] }
// (O plano mensal continua pela assinatura no cartão em criar-cobranca.)
// Guarda a cobrança em cobrancas/{id}. O aviso do Mercado Pago (mp-webhook-planos)
// confirma e age; o app também confirma direto em verificar-pagamento.
// Usa a Orders API (POST /v1/orders): a API antiga /v1/payments rejeita as
// credenciais APP_USR- das aplicações novas com 401 "Unauthorized use of live credentials".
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

    const titulo = `Plano anual da agência (${n} promotor${n > 1 ? 'es' : ''})`;
    const valorStr = valor.toFixed(2);
    const r = await fetch('https://api.mercadopago.com/v1/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN,
        'X-Idempotency-Key': id,
      },
      body: JSON.stringify({
        type: 'online',
        processing_mode: 'automatic',
        external_reference: id,
        description: titulo,
        total_amount: valorStr,
        transactions: { payments: [{ amount: valorStr, payment_method: { id: 'pix', type: 'bank_transfer' } }] },
        payer: { email: agenciaEmail },
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('mp-orders:' + r.status + ' ' + JSON.stringify(j).slice(0, 300));
    const pag = (j.transactions && j.transactions.payments && j.transactions.payments[0]) || {};
    const pm = pag.payment_method || {};
    let qrCode = pm.qr_code_base64 || null;
    let copiaCola = pm.qr_code || null;
    let expiracao = pag.date_of_expiration || null;
    // se a ordem não trouxe o QR, busca o pagamento direto
    if ((!qrCode || !copiaCola) && pag.id) {
      const rp = await fetch('https://api.mercadopago.com/v1/payments/' + encodeURIComponent(String(pag.id)), {
        headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
      });
      const pj = await rp.json().catch(() => ({}));
      const dados = (pj.point_of_interaction && pj.point_of_interaction.transaction_data) || {};
      qrCode = qrCode || dados.qr_code_base64 || null;
      copiaCola = copiaCola || dados.qr_code || null;
      expiracao = expiracao || pj.date_of_expiration || null;
    }
    if (!qrCode || !copiaCola) throw new Error('mp-orders-sem-qrcode');
    await db.collection('cobrancas').doc(id).update({ pagamentoId: String(pag.id || ''), orderId: String(j.id || '') });
    return res.status(200).json({
      cobrancaId: id, valor, qtd: n,
      qrCode,
      copiaCola,
      expiracao,
    });
  } catch (e) {
    console.error('criar-pix:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
