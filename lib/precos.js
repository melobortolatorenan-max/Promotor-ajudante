// Regras de preço do Promotor Ajudante e do app da agência.
// Usado pelo servidor (Vercel) para calcular a cobrança. Nunca confiar no valor vindo do app.
//
// Anual no Pix ou débito:
//   agência: (R$ 629,00 + R$ 500,00 × nº de promotores) com desconto da faixa
//   faixas: 1 a 5 = 10% · 6 a 10 = 15% · acima de 11 = 20%
// Promotor solo (sem agência): R$ 500,00 (sem desconto) — valor pendente de confirmação.

const AGENCIA_ANUAL = 629;
const PROMOTOR_ANUAL = 500;

function descontoPorQuantidade(n) {
  if (n <= 5) return 0.10;
  if (n <= 10) return 0.15;
  return 0.20;
}

function precoAnualPixDebito(tipo, qtd) {
  if (tipo === 'promotor') return PROMOTOR_ANUAL;
  if (tipo === 'agencia') {
    const n = Math.max(1, Math.floor(Number(qtd) || 1));
    const cheio = AGENCIA_ANUAL + PROMOTOR_ANUAL * n;
    return Math.round(cheio * (1 - descontoPorQuantidade(n)) * 100) / 100;
  }
  throw new Error('tipo-invalido');
}

module.exports = { precoAnualPixDebito, descontoPorQuantidade };
