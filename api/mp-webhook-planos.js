// Aviso do Mercado Pago para as cobranças da agência.
// - pagamento anual (Pix ou débito) aprovado -> libera 365 dias
// - assinatura mensal autorizada -> libera 30 dias e processa os promotores
// - cobrança mensal recorrente aprovada -> soma 30 dias (cada pagamento só conta uma vez)
// Depois da primeira confirmação, envia convites a quem já tem conta e cria a conta de quem não tem.
// A confirmação (liberar dias + processar promotores) vive em lib/confirmar-pagamento.js,
// usada também por verificar-pagamento.js (botão "Já paguei" do app).
const admin = require('firebase-admin');
const { iniciar, liberar, processarPromotores, confirmarCobrancaPaga } = require('../lib/confirmar-pagamento');

async function mp(caminho) {
  const r = await fetch('https://api.mercadopago.com' + caminho, {
    headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
  });
  return r.json();
}

module.exports = async (req, res) => {
  try {
    iniciar();
    const db = admin.firestore();
    const tipo = (req.query && (req.query.type || req.query.topic)) || (req.body && req.body.type) || '';
    const id = (req.query && (req.query['data.id'] || req.query.id)) || (req.body && req.body.data && req.body.data.id);
    if (!id) return res.status(200).end();

    // 1) pagamento anual (Pix ou débito)
    // 1a) aviso de ordem (Pix direto, Orders API): a ordem traz o status do pagamento.
    // O id do pagamento da ordem (PAY...) não é um id da API /v1/payments.
    if (tipo.includes('order')) {
      const j = await mp('/v1/orders/' + encodeURIComponent(id));
      if (!j.id || !j.external_reference) return res.status(200).end();
      const pag = (j.transactions && j.transactions.payments && j.transactions.payments[0]) || {};
      if (pag.status !== 'processed' && j.status !== 'processed') return res.status(200).end();
      const conf = await confirmarCobrancaPaga(db, j.external_reference, String(pag.id || id), Number(pag.amount || pag.paid_amount || 0));
      if (conf.erro) console.error('mp-webhook-planos:', conf.erro, id, pag.amount);
      return res.status(200).end();
    }
    // 1b) aviso de pagamento (preferência de checkout antiga ou pagamento numérico)
    if (tipo.includes('payment') && !tipo.includes('authorized')) {
      const p = await mp('/v1/payments/' + encodeURIComponent(id));
      if (p.status !== 'approved' || !p.external_reference) return res.status(200).end();
      const conf = await confirmarCobrancaPaga(db, p.external_reference, String(id), Number(p.transaction_amount));
      if (conf.erro) console.error('mp-webhook-planos:', conf.erro, id, p.transaction_amount);
      return res.status(200).end();
    }

    // 2) assinatura mensal autorizada no cartão
    if (tipo.includes('subscription_preapproval') && !tipo.includes('authorized_payment')) {
      const pa = await mp('/preapproval/' + encodeURIComponent(id));
      if (pa.status !== 'authorized' || !pa.external_reference) return res.status(200).end();
      const ref = db.collection('cobrancas').doc(pa.external_reference);
      const s = await ref.get();
      if (!s.exists || s.data().status === 'ativo') return res.status(200).end();
      await ref.update({ status: 'ativo', preapprovalId: id, ativadoEm: admin.firestore.FieldValue.serverTimestamp() });
      await liberar(db, s.data().agenciaUid, 30);
      await processarPromotores(db, pa.external_reference);
      return res.status(200).end();
    }

    // 3) cada cobrança mensal recorrente aprovada
    if (tipo.includes('subscription_authorized_payment')) {
      const ap = await mp('/authorized_payments/' + encodeURIComponent(id));
      if (!['approved', 'processed'].includes(ap.status) || !ap.preapproval_id) return res.status(200).end();
      const q = await db.collection('cobrancas').where('preapprovalId', '==', String(ap.preapproval_id)).limit(1).get();
      if (q.empty) return res.status(200).end();
      const cdoc = q.docs[0];
      const pagRef = cdoc.ref.collection('pagamentos').doc(String(id));
      const ja = await pagRef.get();
      if (ja.exists) return res.status(200).end();
      await pagRef.set({ valor: ap.transaction_amount || null, pagoEm: admin.firestore.FieldValue.serverTimestamp() });
      await liberar(db, cdoc.data().agenciaUid, 30);
      return res.status(200).end();
    }

    return res.status(200).end();
  } catch (e) {
    console.error('mp-webhook-planos:', e);
    return res.status(500).end();
  }
};
