// Aviso do Mercado Pago para as cobranças da agência.
// - pagamento anual (Pix/débito) aprovado -> libera 365 dias
// - assinatura mensal autorizada -> libera 30 dias e processa os promotores
// - cobrança mensal recorrente aprovada -> soma 30 dias (cada pagamento só conta uma vez)
// Depois da primeira confirmação, envia convites a quem já tem conta e cria a conta de quem não tem.
const admin = require('firebase-admin');
const crypto = require('crypto');

const DIA = 86400000;

function iniciar() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
}

async function mp(caminho) {
  const r = await fetch('https://api.mercadopago.com' + caminho, {
    headers: { Authorization: 'Bearer ' + process.env.MP_ACCESS_TOKEN },
  });
  return r.json();
}

// soma dias ao acesso da agência (a partir do que ainda falta, se houver)
async function liberar(db, uid, dias) {
  const ref = db.collection('assinaturas').doc(uid);
  await db.runTransaction(async (t) => {
    const atual = await t.get(ref);
    const ateAtual = atual.exists && atual.data().validaAte ? atual.data().validaAte.toMillis() : 0;
    const base = Math.max(Date.now(), ateAtual);
    t.set(ref, {
      validaAte: admin.firestore.Timestamp.fromMillis(base + dias * DIA),
      atualizadoEm: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
  });
}

// envia convite ou cria a conta de cada promotor (uma vez só por cobrança)
async function processarPromotores(db, cobrancaId) {
  const ref = db.collection('cobrancas').doc(cobrancaId);
  const snap = await ref.get();
  const c = snap.data();
  if (!c || c.promotoresProcessados) return;
  await ref.update({ promotoresProcessados: true });

  const agora = new Date();
  const expira = new Date(Date.now() + 15 * DIA);
  let transporte = null;
  if (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD) {
    try {
      const nodemailer = require('nodemailer');
      transporte = nodemailer.createTransport({ service: 'gmail', auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD } });
    } catch (e) { console.error('nodemailer indisponível:', e.message); }
  }

  for (const p of (c.promotores || [])) {
    let jaTemConta = true;
    try { await admin.auth().getUserByEmail(p.email); } catch (e) { jaTemConta = false; }

    if (!jaTemConta) {
      await admin.auth().createUser({ email: p.email, displayName: p.nome });   // sem senha: entra pelo link e cria a senha no app
    }

    // convite para aceitar o vínculo (mesmo formato usado pelo app)
    await db.collection('convites').doc(p.email).collection('pedidos').doc(c.agenciaUid).set({
      agenciaUid: c.agenciaUid, agenciaNome: c.agenciaNome || '', agenciaEmail: c.agenciaEmail,
      promotorEmail: p.email, status: 'pendente', criadoEm: agora, expiraEm: expira,
    });
    await db.collection('agencias').doc(c.agenciaUid).collection('convites').doc(p.email).set({
      promotorEmail: p.email, status: 'pendente', criadoEm: agora, expiraEm: expira,
    });

    // quem não tinha conta recebe o link para criar a senha
    if (!jaTemConta && transporte) {
      const destino = 'https://promotor-ajudante.vercel.app/?criarSenha=1&email=' + encodeURIComponent(p.email);
      const link = await admin.auth().generateSignInWithEmailLink(p.email, { url: destino, handleCodeInApp: true });
      await transporte.sendMail({
        from: process.env.GMAIL_USER,
        to: p.email,
        subject: 'Você foi convidado para o Promotor Ajudante',
        html: `<p>Olá, ${p.nome}.</p><p>${c.agenciaNome || 'Uma agência'} convidou você para o Promotor Ajudante.</p><p><a href="${link}">Clique aqui para entrar e criar sua senha</a>.</p>`,
      });
    }
  }
}

module.exports = async (req, res) => {
  try {
    iniciar();
    const db = admin.firestore();
    const tipo = (req.query && (req.query.type || req.query.topic)) || (req.body && req.body.type) || '';
    const id = (req.query && (req.query['data.id'] || req.query.id)) || (req.body && req.body.data && req.body.data.id);
    if (!id) return res.status(200).end();

    // 1) pagamento anual (Pix ou débito)
    if (tipo.includes('payment') && !tipo.includes('authorized')) {
      const p = await mp('/v1/payments/' + encodeURIComponent(id));
      if (p.status !== 'approved' || !p.external_reference) return res.status(200).end();
      const ref = db.collection('cobrancas').doc(p.external_reference);
      let cobranca = null;
      await db.runTransaction(async (t) => {
        const s = await t.get(ref);
        if (!s.exists || s.data().status === 'pago') return;
        const c = s.data();
        if (Math.abs(Number(p.transaction_amount) - Number(c.valor)) > 0.01) {
          console.error('valor divergente', id, p.transaction_amount, c.valor);
          return;
        }
        t.update(ref, { status: 'pago', pagamentoId: String(id), pagoEm: admin.firestore.FieldValue.serverTimestamp() });
        cobranca = c;
      });
      if (cobranca) {
        await liberar(db, cobranca.agenciaUid, 365);
        await processarPromotores(db, p.external_reference);
      }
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
