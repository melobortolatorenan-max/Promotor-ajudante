// Avisa a agência que um promotor concluiu a rota do dia.
// 1) Notificação no celular, para quem já tem o app da agência com avisos ativados.
// 2) E-mail, quando não há aparelho com avisos.
// Mesmo canal do pedido de aprovação (api/notificar-aprovador.js).
// Variáveis na Vercel: FIREBASE_SERVICE_ACCOUNT e GMAIL_APP_PASSWORD.
const admin = require('firebase-admin');
const nodemailer = require('nodemailer');

const APP_EMAIL = 'melobortolato.renan@gmail.com';

function iniciar() {
  if (!admin.apps.length) admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
}
const esc = (t) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ erro: 'metodo' });
  try {
    iniciar();
    const token = (req.headers.authorization || '').replace('Bearer ', '');
    const decoded = await admin.auth().verifyIdToken(token);
    const { id } = req.body || {};
    if (!id) return res.status(400).json({ erro: 'id' });

    const snap = await admin.firestore().collection('rotasConcluidas').doc(id).get();
    if (!snap.exists) return res.status(404).json({ erro: 'nao-encontrada' });
    const r = snap.data();
    if (r.promotorUid !== decoded.uid) return res.status(403).json({ erro: 'proibido' });

    const titulo = 'Rota concluída';
    const corpo = `${r.promotorNome || 'Promotor'} concluiu a rota de hoje · ${r.feitas || 0} de ${r.total || 0} lojas`;
    const transporte = nodemailer.createTransport({ service: 'gmail', auth: { user: APP_EMAIL, pass: process.env.GMAIL_APP_PASSWORD } });
    let push = 0, email = 0;

    const ag = await admin.firestore().collection('agencias').doc(r.agenciaUid).get();
    const tokens = ag.exists ? (ag.data().fcmTokens || []) : [];
    if (tokens.length) {
      const resp = await admin.messaging().sendEachForMulticast({
        tokens,
        notification: { title: titulo, body: corpo },
        webpush: { fcmOptions: { link: 'https://agencia-ajudante.vercel.app/' } },
      });
      push += resp.successCount;
    }
    if (push === 0 && r.agenciaEmail) {
      await transporte.sendMail({
        from: `Agência Ajudante <${APP_EMAIL}>`,
        to: r.agenciaEmail,
        subject: `${titulo}: ${corpo}`,
        html: `<p><b>${esc(corpo)}</b></p><p>Abra o app da agência para ver o andamento da equipe.</p>`,
      });
      email++;
    }
    return res.status(200).json({ push, email });
  } catch (e) {
    console.error(e);
    return res.status(500).json({ erro: 'falha' });
  }
};
