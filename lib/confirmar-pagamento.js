// Confirmação de pagamento aprovado, usada pelo webhook (mp-webhook-planos)
// e pela verificação no app (verificar-pagamento).
// - liberar: soma dias ao acesso da agência (a partir do que ainda falta, se houver)
// - processarPromotores: envia convites e cria a conta de cada promotor (uma vez só por cobrança)
// - confirmarCobrancaPaga: marca a cobrança como paga quando o valor confere;
//   idempotente (segunda chamada não libera os dias de novo).
const admin = require('firebase-admin');

const DIA = 86400000;

function iniciar() {
  if (!admin.apps.length) {
    admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
  }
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

// Marca a cobrança como paga quando o valor confere, libera 365 dias e processa
// os promotores. Retorna { ok: true } ou { erro } ('cobranca-ausente' | 'valor-divergente').
async function confirmarCobrancaPaga(db, cobrancaId, pagamentoId, valorPago) {
  const ref = db.collection('cobrancas').doc(cobrancaId);
  let cobranca = null;
  let marcado = false;
  let divergente = false;
  await db.runTransaction(async (t) => {
    const s = await t.get(ref);
    if (!s.exists) return;
    const c = s.data();
    if (c.status === 'pago') { cobranca = c; return; }
    if (Math.abs(Number(valorPago) - Number(c.valor)) > 0.01) { divergente = true; return; }
    t.update(ref, { status: 'pago', pagamentoId: String(pagamentoId), pagoEm: admin.firestore.FieldValue.serverTimestamp() });
    cobranca = c;
    marcado = true;
  });
  if (divergente) return { erro: 'valor-divergente' };
  if (!cobranca) return { erro: 'cobranca-ausente' };
  if (!marcado) return { ok: true, jaEstavaPago: true, cobranca };
  await liberar(db, cobranca.agenciaUid, 365);
  await processarPromotores(db, cobrancaId);
  return { ok: true, cobranca };
}

module.exports = { iniciar, liberar, processarPromotores, confirmarCobrancaPaga };
