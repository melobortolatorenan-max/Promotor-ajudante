// Recebe o aviso do Mercado Pago quando um pagamento de plano anual (Pix/débito) é feito.
// Confere o pagamento no Mercado Pago, confere o valor e libera o acesso por 365 dias.
// Grava em assinaturas/{uid} (coleção nova; ligar ao acessoAte do app depois).
const admin = require('firebase-admin');
const { precoAnualPixDebito } = require('../lib/precos');

function iniciar() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
}

const DIAS_ANUAL = 365;

module.exports = async (req, res) => {
  try {
    iniciar();
    const id = (req.query && (req.query.id || req.query['data.id'])) || (req.body && req.body.data && req.body.data.id);
    if (!id) return res.status(200).end();

    const r = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(id)}`, {
      headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
    });
    const p = await r.json();
    if (!r.ok || p.status !== 'approved') return res.status(200).end();

    const ref = JSON.parse(p.external_reference || '{}');
    if (!ref.uid || !ref.tipo) return res.status(200).end();

    // confere o valor com a regra de preço (evita liberar com valor errado)
    const esperado = precoAnualPixDebito(ref.tipo, ref.qtd);
    if (Math.abs(Number(p.transaction_amount) - esperado) > 0.01) {
      console.error('valor divergente', id, p.transaction_amount, esperado);
      return res.status(200).end();
    }

    const db = admin.firestore();
    const docPag = db.collection('assinaturas').doc(ref.uid).collection('pagamentos').doc(String(id));
    await db.runTransaction(async (t) => {
      const ja = await t.get(docPag);
      if (ja.exists) return;   // aviso repetido: não libera de novo
      const docAss = db.collection('assinaturas').doc(ref.uid);
      const atual = await t.get(docAss);
      const agora = Date.now();
      const ateAtual = atual.exists && atual.data().validaAte ? atual.data().validaAte.toMillis() : 0;
      const base = Math.max(agora, ateAtual);            // soma o tempo que já faltava
      const validaAte = admin.firestore.Timestamp.fromMillis(base + DIAS_ANUAL * 86400000);
      t.set(docAss, { tipo: ref.tipo, plano: 'anual', qtd: ref.qtd, validaAte, atualizadoEm: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      t.set(docPag, { valor: esperado, pagoEm: admin.firestore.FieldValue.serverTimestamp(), metodo: p.payment_type_id || null });
    });
    return res.status(200).end();
  } catch (e) {
    console.error('mp-webhook-planos:', e);
    return res.status(500).end();
  }
};
