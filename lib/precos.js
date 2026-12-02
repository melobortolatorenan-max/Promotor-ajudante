// Regras de preço do Promotor Ajudante e do app da agência.
// Valores fixos, calculados no servidor. Nunca confiar no valor vindo do app.
//
// Agência com N promotores:
//   Mensal (cartão, renovação automática): (R$ 59,90 + R$ 49,90 × N), sem desconto
//   Anual (Pix ou débito): (R$ 629,00 + R$ 500,00 × N) com desconto da faixa
//     faixas: 1 a 5 = 10% · 6 a 10 = 15% · acima de 11 = 20%
// Promotor solo (sem agência): R$ 500,00 anual (valor pendente de confirmação).

const AGENCIA_ANUAL = 629;
const AGENCIA_MENSAL = 59.90;
const PROMOTOR_ANUAL = 500;
const PROMOTOR_MENSAL = 49.90;

function descontoPorQuantidade(n) {
  if (n <= 5) return 0.10;
  if (n <= 10) return 0.15;
  return 0.20;
}

function quantidade(n) {
  return Math.max(1, Math.floor(Number(n) || 1));
}

function valorAgencia(n, plano) {
  const q = quantidade(n);
  if (plano === 'mensal') return Math.round((AGENCIA_MENSAL + PROMOTOR_MENSAL * q) * 100) / 100;
  if (plano === 'anual') {
    const cheio = AGENCIA_ANUAL + PROMOTOR_ANUAL * q;
    return Math.round(cheio * (1 - descontoPorQuantidade(q)) * 100) / 100;
  }
  throw new Error('plano-invalido');
}

function precoAnualPixDebito(tipo, qtd) {
  if (tipo === 'promotor') return PROMOTOR_ANUAL;
  if (tipo === 'agencia') return valorAgencia(qtd, 'anual');
  throw new Error('tipo-invalido');
}

module.exports = { valorAgencia, precoAnualPixDebito, descontoPorQuantidade, quantidade };
