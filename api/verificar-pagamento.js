// Verifica no Mercado Pago se o Pix de uma cobrança foi aprovado e, se sim,
// confirma a cobrança (libera 365 dias e processa os promotores).
// Não depende do webhook: é o que o botão "Já paguei — verificar" do app chama.
// Corpo: { cobrancaId }
// O Pix é criado pela Orders API: o id do pagamento da ordem (PAY...) NÃO é um
// id da API /v1/payments — consultar /v1/payments/{PAY...} devolve 404.
// A leitura certa é GET /v1/orders/{orderId}: pagamento aprovado quando
// transactions.payments[0].status (ou o status da ordem) é 'processed'.
const admin = require('firebase-admin');
const { iniciar, confirmarCobrancaPaga } = require('../lib/confirmar-pagamento');

const ORIGENS = ['https://promotor-ajudante.vercel.app', 'https://agencia-ajudante.vercel.app'];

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
    const cobrancaId = String((req.body && req.body.cobrancaId) || '');
    if (!cobrancaId) return res.status(400).json({ erro: 'sem-cobranca' });
    const snap = await db.collection('cobrancas').doc(cobrancaId).get();
    if (!snap.exists) return res.status(404).json({ erro: 'cobranca-ausente' });
    const c = snap.data();
    if (c.agenciaUid !== dec.uid) return res.status(403).json({ erro: 'nao-agencia' });
    if (c.status === 'pago') return res.status(200).json({ pago: true, valor: c.valor });
    if (!c.orderId && !c.pagamentoId) return res.status(200).json({ pago: false, motivo: 'sem-pagamento' });
    let pago = false;
    let status = '';
    let pagId = '';
    let valorPago = 0;
    if (c.orderId) {
      const r = await fetch('https://api.mercadopago.com/v1/orders/' + encodeURIComponent(String(c.orderId)), {
        headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.id) throw new Error('mp-consulta-ordem:' + r.status);
      const pag = (j.transactions && j.transactions.payments && j.transactions.payments[0]) || {};
      status = String(pag.status || j.status || '');
      pago = pag.status === 'processed' || j.status === 'processed';
      pagId = String(pag.id || c.pagamentoId || '');
      valorPago = Number(pag.amount || pag.paid_amount || 0);
    } else if (/^\d+$/.test(String(c.pagamentoId))) {
      // cobrança antiga (pagamento numérico da API /v1/payments)
      const r = await fetch('https://api.mercadopago.com/v1/payments/' + encodeURIComponent(String(c.pagamentoId)), {
        headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
      });
      const p = await r.json().catch(() => ({}));
      if (!r.ok || !p.id) throw new Error('mp-consulta:' + r.status);
      status = String(p.status || '');
      pago = p.status === 'approved';
      pagId = String(p.id);
      valorPago = Number(p.transaction_amount || 0);
    } else {
      return res.status(200).json({ pago: false, motivo: 'sem-pagamento' });
    }
    if (!pago) return res.status(200).json({ pago: false, status });
    const conf = await confirmarCobrancaPaga(db, cobrancaId, pagId, valorPago);
    if (conf.erro) return res.status(200).json({ pago: false, motivo: conf.erro });
    return res.status(200).json({ pago: true, valor: c.valor });
  } catch (e) {
    console.error('verificar-pagamento:', e);
    return res.status(500).json({ erro: 'falha' });
  }
};
