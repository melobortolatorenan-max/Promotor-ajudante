    // Vigia de carregamento: se o app não sair da tela "Carregando...", mostra o motivo.
    // Sem internet o app abre com os dados guardados no aparelho — isso não é erro.
    window.__erros = [];
    window.addEventListener('error', function (e) { window.__erros.push((e.message || 'erro') + (e.lineno ? ' (linha ' + e.lineno + ')' : '')); });
    window.addEventListener('unhandledrejection', function (e) { window.__erros.push(String((e.reason && e.reason.message) || e.reason)); });

    // Teste de verdade se há internet (navigator.onLine diz que há quando o Wi-Fi está ligado sem internet)
    function __temInternet() {
      return new Promise(function (ok) {
        var feito = false;
        var t = setTimeout(function () { if (!feito) { feito = true; ok(false); } }, 2500);
        fetch('https://www.google.com/generate_204', { method: 'GET', mode: 'no-cors', cache: 'no-store' })
          .then(function () { if (!feito) { feito = true; clearTimeout(t); ok(true); } })
          .catch(function () { if (!feito) { feito = true; clearTimeout(t); ok(false); } });
      });
    }
    function __temSW() { try { return !!(navigator.serviceWorker && navigator.serviceWorker.controller); } catch (_) { return false; } }
    function __texto(html) { var el = document.getElementById('carregando-txt'); if (el) el.innerHTML = html; return el; }
    var __estiloSub = 'style="text-transform:none;font-weight:500;letter-spacing:0;color:#9ca3af;font-size:11px;line-height:1.5;display:block"';
    var __btnTentar = '<br><button onclick="location.reload()" style="background:#f59e0b;color:#030712;font-weight:900;border:0;border-radius:12px;padding:12px 18px;font-size:11px;text-transform:uppercase">Tentar de novo</button>';
    function __fatal() {
        var t = document.getElementById('carregando-txt');
        if (!t) return;
        var motivo = window.__erros.length
            ? 'Erro: ' + String(window.__erros[0]).replace(/[<>&]/g, '')
            : 'O arquivo do app pode estar incompleto (cortado ao colar no GitHub) ou a internet falhou.';
        t.innerHTML = 'O app não conseguiu iniciar<br><br><span ' + __estiloSub + '>' + motivo + '</span><br>' + __btnTentar;
    }
    function __semInternet() {
        __texto('Sem conexão com a internet.<br><span ' + __estiloSub + '>Verifique o Wi-Fi ou os dados do celular e tente de novo.</span><br><br><button data-reload="1" style="background:#f59e0b;color:#030712;font-weight:900;border:0;border-radius:12px;padding:12px 18px;font-size:11px">Tentar de novo</button>');
    }

    // Botão "tentar de novo" da tela de carregamento (sem onclick no HTML)
    document.addEventListener('click', (e) => {
      if (e.target.closest && e.target.closest('[data-reload]')) location.reload();
    });
    // Aos 4 s, sem internet: avisa que vai abrir com os dados guardados (quando o aparelho já guardou o app)
    setTimeout(() => {
      if (window.__appOk) return;
      __temInternet().then((online) => {
        if (window.__appOk || online) return;
        if (__temSW()) __texto('Sem internet.<br><span ' + __estiloSub + '>Abrindo com os dados guardados no aparelho…</span>');
        else __semInternet();
      });
    }, 4000);
    // Aos 12 s: com a cópia guardada a caminho (celular lento), dá mais tempo em vez de mostrar erro
    setTimeout(function () {
        if (window.__appOk) return;
        if (__temSW()) {
            __texto('Abrindo com os dados guardados no aparelho…');
            setTimeout(function () { if (!window.__appOk) __fatal(); }, 20000);
            return;
        }
        __temInternet().then((online) => {
            if (window.__appOk) return;
            if (!online) __semInternet();
            else __fatal();
        });
    }, 12000);
    window.addEventListener('online', () => { if (!window.__appOk) location.reload(); });
