// Service worker do Promotor Ajudante:
//  1) notificações push (Firebase Cloud Messaging)
//  2) funcionamento sem internet (guarda o app e as bibliotecas no aparelho)
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging-compat.js');
// Config embutida (valores publicos, mesmos de firebase-config.js):
// importScripts('firebase-config.js') revalidava na rede (max-age=0) a cada
// partida fria do SW e, em ponto sem sinal dentro da loja, segurava TODAS
// as respostas do cache: o app demorava muito ou nem abria.
self.FIREBASE_CONFIG = {
  apiKey: "AIzaSyA2AdNO_jA2qFWau_26QTuX5zdIfZ4Xndo",
  authDomain: "promotor-ajudante.firebaseapp.com",
  projectId: "promotor-ajudante",
  storageBucket: "promotor-ajudante.firebasestorage.app",
  messagingSenderId: "1013089986545",
  appId: "1:1013089986545:web:d10d77cdaba9f90b028650"
};

try {
  firebase.initializeApp(self.FIREBASE_CONFIG);
  firebase.messaging();   // com o app fechado, o Firebase exibe a notificação e abre o link ao tocar
} catch (e) { /* aparelho sem suporte a notificações: o app continua funcionando normalmente */ }

const CACHE = 'promotor-ajudante-v55';

// Arquivos do próprio app (abrem na hora pela cópia guardada; a internet atualiza em segundo plano)
const LOCAIS = ['./', 'index.html', 'styles.css', 'app.js', 'regras.mjs', 'vigia.js', 'firebase-config.js', 'manifest.json', 'logo.png', 'robo.png', 'robo-login.png', 'logo-modo-claro.png', 'logo-abertura.png', 'icon-192.png', 'icon-512.png'];
// Bibliotecas externas com versão fixa (ficam guardadas e abrem na hora)
const HOSTS_CDN = ['unpkg.com', 'www.gstatic.com', 'fonts.googleapis.com', 'fonts.gstatic.com', 'raw.githubusercontent.com'];
const CDN = [
  'https://unpkg.com/lucide@0.469.0/dist/umd/lucide.min.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-app-check.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js',
  'https://www.gstatic.com/firebasejs/10.14.1/firebase-messaging.js',
  'https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;900&display=swap',
];

async function baixar(url) {
  try { return await fetch(url, { mode: 'cors', credentials: 'omit' }); }
  catch (_) {
    // Biblioteca JS/CSS guardada como "opaque" (no-cors) é recusada pelo
    // navegador ao importar o módulo: o app nem abre sem internet.
    // Só fonte/imagem pode ficar opaca.
    if (/\.(js|mjs|css)(\?|$)/.test(url)) throw _;
    return fetch(url, { mode: 'no-cors' });
  }
}
// Procura a cópia em qualquer versão guardada: se a cópia nova ficou
// incompleta (atualização interrompida, limpeza do aparelho), a antiga
// ainda abre o app em vez de esperar uma rede que não responde.
async function copiaGuardada(req, opcoes) {
  const cache = await caches.open(CACHE);
  return (await cache.match(req, opcoes)) || caches.match(req, opcoes);
}
async function guardarUm(url, cache) {
  try {
    const externo = url.indexOf('http') === 0 && new URL(url).origin !== self.location.origin;
    const r = externo ? await baixar(url) : await fetch(url, { cache: 'reload' });
    if (r && (r.ok || r.type === 'opaque')) { await cache.put(url, r); return true; }
  } catch (_) {}
  return false;
}
// Guarda tambem os arquivos de fonte (woff2) citados no CSS do Google Fonts,
// senao a fonte nao abre sem internet
async function guardarFontes(cache) {
  try {
    const cssUrl = CDN.find(u => u.indexOf('fonts.googleapis.com') >= 0);
    let css = '';
    const guardado = await cache.match(cssUrl, { ignoreVary: true });
    if (guardado) css = await guardado.clone().text();
    if (!css || css.indexOf('woff2') < 0) {
      const r = await fetch(cssUrl, { mode: 'cors', credentials: 'omit' });
      if (r && r.ok) { css = await r.clone().text(); await cache.put(cssUrl, r); }
    }
    const fontes = [...new Set([...css.matchAll(/url\((https:[^)]+\.woff2)\)/g)].map(m => m[1]))];
    await Promise.all(fontes.map(u => guardarUm(u, cache)));
  } catch (_) {}
}
// Guarda tudo no aparelho; confere o que ficou faltando e tenta de novo
async function guardarTudo() {
  const cache = await caches.open(CACHE);
  const todos = [...LOCAIS, ...CDN];
  for (let volta = 0; volta < 2; volta++) {
    const faltando = [];
    for (const u of todos) {
      const tem = await cache.match(u, { ignoreSearch: true, ignoreVary: true });
      if (!tem) faltando.push(u);
    }
    if (faltando.length) await Promise.all(faltando.map(u => guardarUm(u, cache)));
  }
  await guardarFontes(cache);
  // Só apaga as cópias antigas quando a nova está completa. Antes apagava
  // no activate mesmo faltando arquivo: sem internet o app não abria.
  let completa = true;
  for (const u of todos) {
    if (!(await cache.match(u, { ignoreSearch: true, ignoreVary: true }))) { completa = false; break; }
  }
  if (completa) {
    const nomes = await caches.keys();
    await Promise.all(nomes.filter(n => n !== CACHE).map(n => caches.delete(n)));
  }
}

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(guardarTudo()); });
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    // Não apaga cópias antigas aqui: elas são o plano B se a nova estiver
    // incompleta. A limpeza acontece em guardarTudo, com a nova completa.
    await self.clients.claim();
    const janelas = await self.clients.matchAll({ type: 'window' });
    janelas.forEach(j => j.postMessage('sw-ativo-v1'));   // a página guarda as bibliotecas que ainda faltam
  })());
});
// A página (botão "Guardar app no aparelho" em Configurações) pede para guardar tudo de novo
self.addEventListener('message', (e) => { if (e.data === 'guardar-tudo') e.waitUntil(guardarTudo()); });

// Cópia do aparelho primeiro; a internet atualiza em segundo plano (abrir sem internet é instantâneo)
async function cachePrimeiro(req) {
  const cache = await caches.open(CACHE);
  const guardado = await copiaGuardada(req, { ignoreSearch: true, ignoreVary: true });
  // Sem internet: entrega a cópia na hora, sem disparar fetch que só vai
  // pendurar/concorrer com a abertura (era um por arquivo).
  if (guardado) {
    // Atualiza em segundo plano so o essencial e com limite de tempo: em
    // sinal fraco, um fetch pendurado por arquivo saturava a conexao e
    // competia com a abertura/sincronizacao. Imagem/icone nao revalida aqui
    // (a versao nova do SW guarda tudo de novo no install).
    const essencial = req.mode === 'navigate' || /\.(html|js|mjs|css)$/.test(new URL(req.url).pathname);
    const lenta = self.navigator.connection && /2g/.test(self.navigator.connection.effectiveType || '');
    if (essencial && self.navigator.onLine && !lenta) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 4000);
      fetch(req, { signal: ctl.signal }).then((r) => { clearTimeout(t); if (r && r.ok) cache.put(req, r.clone()).catch(() => {}); }).catch(() => clearTimeout(t));
    }
    return guardado;
  }
  const rede = fetch(req).then((r) => { if (r && r.ok) cache.put(req, r.clone()).catch(() => {}); return r; }).catch(() => null);
  const limite = new Promise((res) => setTimeout(() => res(null), 6000));
  const r = await Promise.race([rede, limite]);
  if (r) return r;
  if (req.mode === 'navigate') return (await copiaGuardada('./index.html', { ignoreVary: true }) || await copiaGuardada('./', { ignoreVary: true }));
  throw new Error('sem-rede-sem-copia');
}
// Cópia do aparelho primeiro; se não houver, busca na internet e guarda
async function cacheOuRede(req) {
  const cache = await caches.open(CACHE);
  const guardado = await copiaGuardada(req, { ignoreVary: true });
  if (guardado && guardado.type !== 'opaque') return guardado;
  // Sem cópia utilizável: busca na rede, mas com limite de tempo. Em sinal
  // fraco o fetch pode pendurar por minutos e segurar a abertura inteira.
  const rede = fetch(req).then((r) => {
    if (r && r.ok) cache.put(req, r.clone()).catch(() => {});
    return r;
  }).catch(() => null);
  const limite = new Promise((res) => setTimeout(() => res(null), 8000));
  const r = await Promise.race([rede, limite]);
  if (r) return r;
  if (guardado) return guardado;   // opaca é melhor que nada p/ fonte/imagem
  throw new Error('sem-rede-sem-copia');
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let url; try { url = new URL(req.url); } catch (_) { return; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;
  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith('firebase-messaging-sw.js')) return;
    if (url.pathname.startsWith('/api/')) return;   // cobrança e notificações passam direto, sem guardar resposta
    e.respondWith(cachePrimeiro(req));
  } else if (HOSTS_CDN.includes(url.hostname)) {
    e.respondWith(cacheOuRede(req));
  }
  // qualquer outra coisa (Firestore, login, notificações) passa direto, sem interferência
});
