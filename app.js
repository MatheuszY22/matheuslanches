'use strict';
// Gerentes (acesso ao painel). A chave é o nome em minúsculas e sem acento; a senha fica só como SHA-256.
const ADMINS = {
  matheus: { name: 'Matheus', hash: 'aeefd4741ec5108880b213cef40536a41a46217b571d4857a18cf2426edcec47' },
  luciana: { name: 'Luciana', hash: '8d969eef6ecad3c29a3a629280e686cf0c3f5d5a86aff3ca12020c923adc6c92' },
};
const LS = 'lanchonete-v1';
const IP_HANDLE = 'matheus-tributino'; // InfiniteTag (InfinitePay), sem o $
const IP_API = 'https://api.checkout.infinitepay.io';
const IP_WEBHOOK = 'https://lm-lanches-webhook.lm-lanches-webhook.workers.dev'; // recebedor (Cloudflare): baixa o pedido mesmo se o cliente não voltar ao site
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
// Ícones em SVG (só apresentação)
const ICON = {
  dish: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 17h18"/><path d="M5 17a7 7 0 0 1 14 0"/><path d="M12 10V8"/><path d="M10 8h4"/><path d="M2 20h20"/></svg>',
  bag: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8h12l1 12H5L6 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
  check: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></svg>',
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dayLabel = (k) => k.split('-').reverse().join('/');
async function sha256(s) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---------- Estoque (por produto e sabor; só controla produtos com "Controlar estoque") ---------- */
const stockId = (pid, flavor) => pid + '__' + (flavor ? String(flavor).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-') : '_');
// PAUSADO em 11/12/2026 a pedido do dono (nem todas as vendas passam pelo sistema). Para voltar a controlar: true + fazer inventário.
const ESTOQUE_ATIVO = false;
const isTracked = (p) => ESTOQUE_ATIVO && !!p && p.track === true;
const stockQty = (pid, flavor) => Store.data.stock.find((s) => s.id === stockId(pid, flavor))?.qty || 0;
const available = (p, flavor) => (isTracked(p) ? stockQty(p.id, flavor) : Infinity);
const availableTotal = (p) => (!isTracked(p) ? Infinity : p.flavors?.length ? p.flavors.reduce((a, f) => a + stockQty(p.id, f), 0) : stockQty(p.id, ''));
const inCart = (pid, flavor) => S.cart.filter((i) => i.productId === pid && i.flavor === flavor).reduce((a, i) => a + i.qty, 0);
const stockItems = () => Store.data.products.filter(isTracked).sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((p) => (p.flavors?.length ? p.flavors : ['']).map((f) => ({ p, flavor: f, id: stockId(p.id, f), qty: stockQty(p.id, f) })));

/* ---------- Armazenamento: local (padrão) ou Firestore (se config.js tiver FIREBASE_CONFIG) ---------- */
const Store = {
  data: { products: [], orders: [], customers: [], stock: [], purchases: [], stockLog: [], reviews: [], settings: { pixKey: '', pixName: '', pixCity: '' } },
  cloud: !!window.FIREBASE_CONFIG,
  fs: null, onChange: () => {}, ordersUnsub: null,
  /* Data de corte ("zerar tudo"): pedidos, compras e lançamentos de estoque anteriores a settings.resetAt
     continuam guardados no banco, mas não entram em relatórios, pendentes nem no resultado. */
  raw: {},
  ready: { products: !window.FIREBASE_CONFIG }, // no modo local os produtos já estão carregados
  setCol(col, docs) { this.raw[col] = docs; this.data[col] = this.cut(col, docs); },
  cut(col, docs) { const t = this.data.settings.resetAt || 0; return t && ['orders', 'purchases', 'stockLog'].includes(col) ? docs.filter((x) => (x.createdAt || 0) >= t) : docs; },
  recut() { ['orders', 'purchases', 'stockLog'].forEach((c) => { if (this.raw[c]) this.data[c] = this.cut(c, this.raw[c]); }); },
  init() {
    if (this.cloud) {
      firebase.initializeApp(window.FIREBASE_CONFIG);
      this.fs = firebase.firestore();
      this.fs.collection('products').onSnapshot((s) => { this.data.products = s.docs.map((d) => d.data()); this.ready.products = true; this.onChange(); });
      this.fs.collection('stock').onSnapshot((s) => { this.data.stock = s.docs.map((d) => d.data()); this.onChange(); });
      this.fs.doc('config/main').onSnapshot((d) => { if (d.exists) this.data.settings = { ...this.data.settings, ...d.data() }; this.recut(); this.onChange(); });
    } else {
      try { Object.assign(this.data, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (e) {}
      addEventListener('storage', () => { try { Object.assign(this.data, JSON.parse(localStorage.getItem(LS) || '{}')); this.onChange(); } catch (e) {} });
    }
  },
  watchOrders() { // só o administrador assina os pedidos
    if (!this.cloud || this.ordersUnsub) return;
    this.ordersUnsub = ['orders', 'purchases', 'stockLog', 'customers', 'reviews'].map((col) =>
      this.fs.collection(col).onSnapshot((s) => { this.setCol(col, s.docs.map((d) => d.data())); this.onChange(); }, () => {}));
  },
  /* Mexe no estoque e grava outros documentos (pedido, histórico) de uma vez só.
     deltas: [{ id, productId, flavor, name, delta }]; falha inteira se algum item ficar negativo. */
  async applyStock(deltas, writes = [], guard, strict = true) {
    if (this.cloud && !deltas.length && !guard) { const bt = this.fs.batch(); writes.forEach((w) => bt.set(this.fs.collection(w.col).doc(w.obj.id), w.obj)); return bt.commit(); }
    const falta = (d, cur) => new Error('ESTOQUE:' + d.name + (d.flavor ? ' (' + d.flavor + ')' : '') + ': ' + (cur > 0 ? 'só restam ' + cur : 'acabou'));
    // guard: só aplica se o pedido ainda estiver num destes status (evita devolver o estoque duas vezes)
    const mudou = (g) => !g || !guard.status.includes(g.status);
    if (this.cloud) {
      return this.fs.runTransaction(async (tx) => {
        const refs = deltas.map((d) => this.fs.collection('stock').doc(d.id));
        const [gsnap, ...snaps] = await Promise.all([guard ? tx.get(this.fs.collection(guard.col).doc(guard.id)) : null, ...refs.map((r) => tx.get(r))]);
        if (guard && mudou(gsnap.exists ? gsnap.data() : null)) throw new Error('MUDOU');
        const next = deltas.map((d, i) => { const cur = snaps[i].exists ? snaps[i].data().qty : 0; if (strict && cur + d.delta < 0) throw falta(d, cur); return cur + d.delta; });
        deltas.forEach((d, i) => tx.set(refs[i], { id: d.id, productId: d.productId, flavor: d.flavor || '', qty: next[i] }));
        writes.forEach((w) => tx.set(this.fs.collection(w.col).doc(w.obj.id), w.obj));
      });
    }
    if (guard && mudou(this.data[guard.col].find((x) => x.id === guard.id))) throw new Error('MUDOU');
    const next = deltas.map((d) => { const cur = this.data.stock.find((s) => s.id === d.id)?.qty || 0; if (strict && cur + d.delta < 0) throw falta(d, cur); return cur + d.delta; });
    deltas.forEach((d, i) => {
      const row = { id: d.id, productId: d.productId, flavor: d.flavor || '', qty: next[i] }, k = this.data.stock.findIndex((s) => s.id === d.id);
      if (k >= 0) this.data.stock[k] = row; else this.data.stock.push(row);
    });
    writes.forEach((w) => { const arr = this.data[w.col], k = arr.findIndex((x) => x.id === w.obj.id); if (k >= 0) arr[k] = w.obj; else arr.push(w.obj); });
    this.save(); this.onChange();
  },
  // linhas de estoque de um pedido (só produtos com estoque controlado); sinal -1 baixa, +1 devolve
  stockLines(o, sinal) {
    const m = {};
    o.items.forEach((i) => {
      if (!isTracked(Store.data.products.find((p) => p.id === i.productId))) return;
      const id = stockId(i.productId, i.flavor);
      (m[id] ||= { id, productId: i.productId, flavor: i.flavor, name: i.name, delta: 0 }).delta += sinal * i.qty;
    });
    return Object.values(m);
  },
  placeOrder(order) { return this.applyStock(this.stockLines(order, -1), [{ col: 'orders', obj: order }], null, false); }, // venda nunca é barrada: o saldo pode ficar negativo
  // devolve o estoque e cancela, mas só se o pedido ainda estiver em aberto (lança 'MUDOU' se outro já mexeu)
  cancelOrder(o, reason) {
    return this.applyStock(this.stockLines(o, 1), [{ col: 'orders', obj: { ...o, status: 'cancelled', cancelledAt: Date.now(), cancelReason: reason || '' } }], { col: 'orders', id: o.id, status: ['pending'] });
  },
  save() { if (!this.cloud) localStorage.setItem(LS, JSON.stringify(this.data)); },
  async put(col, obj) {
    if (this.cloud) return this.fs.collection(col).doc(obj.id).set(obj);
    const arr = this.data[col]; const i = arr.findIndex((x) => x.id === obj.id);
    if (i >= 0) arr[i] = obj; else arr.push(obj);
    this.save(); this.onChange();
  },
  async getCustomer(key) {
    if (this.cloud) { const d = await this.fs.collection('customers').doc(key).get(); return d.exists ? d.data() : null; }
    return (this.data.customers || []).find((c) => c.id === key) || null;
  },
  async remove(col, id) {
    if (this.cloud) return this.fs.collection(col).doc(id).delete();
    this.data[col] = this.data[col].filter((x) => x.id !== id); this.save(); this.onChange();
  },
  async setSettings(s) {
    this.data.settings = { ...this.data.settings, ...s };
    if (this.cloud) return this.fs.doc('config/main').set(this.data.settings);
    this.save(); this.onChange();
  },
};

/* ---------- Pix copia e cola (BR Code estático) ---------- */
function crc16(str) {
  let crc = 0xffff;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const tlv = (id, v) => id + String(v.length).padStart(2, '0') + v;
const ascii = (s, n) => s.normalize('NFD').replace(/[^\x20-\x7e]/g, '').toUpperCase().slice(0, n);
function pixPayload({ key, name, city, amount, txid }) {
  const p =
    tlv('00', '01') + tlv('26', tlv('00', 'br.gov.bcb.pix') + tlv('01', key)) + tlv('52', '0000') + tlv('53', '986') +
    tlv('54', amount.toFixed(2)) + tlv('58', 'BR') + tlv('59', ascii(name, 25) || 'LANCHONETE') +
    tlv('60', ascii(city, 15) || 'BRASIL') + tlv('62', tlv('05', (txid || '***').replace(/[^A-Za-z0-9]/g, '').slice(0, 25) || '***')) + '6304';
  return p + crc16(p);
}

/* ---------- Estado de tela ---------- */
const nameKey = (n) => String(n || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const readSess = () => { try { return JSON.parse(localStorage.getItem('lanche-sess')); } catch (e) { return null; } };
const ADMIN_KEY = ADMINS[sessionStorage.getItem('lanche-admin')] ? sessionStorage.getItem('lanche-admin') : '';
const IS_ADMIN = !!ADMIN_KEY;
const S = { user: IS_ADMIN ? ADMINS[ADMIN_KEY].name : readSess()?.name || '', profile: IS_ADMIN ? null : readSess(), admin: IS_ADMIN, tab: 'dia', range: '7', cart: [], askPass: false, step: 'nome', pending: null, openOrders: [], enc: { data: '', obs: '' } };

/* Confirmação própria (substitui o confirm() do navegador, que alguns celulares e navegadores embutidos bloqueiam,
   deixando o botão sem resposta). Devolve uma Promise: true = Sim, false = Não. */
function ask(msg) {
  return new Promise((res) => {
    const box = $('#modal .box'), antes = box && !$('#modal').classList.contains('hidden') ? box.innerHTML : null;
    modal(`<h2>Confirmar</h2><p class="lead" style="white-space:pre-line">${esc(msg)}</p><div class="stack"><button class="btn" id="ask-sim">Sim</button><button class="btn sec" id="ask-nao">Não</button></div>`);
    const fim = (r) => { if (antes !== null) { $('#modal .box').innerHTML = antes; } else closeModal(); res(r); };
    $('#ask-sim').onclick = () => { if (antes === null) closeModal(); res(true); };
    $('#ask-nao').onclick = () => fim(false);
  });
}
function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.remove('hidden'); setTimeout(() => t.classList.add('hidden'), 2200); }
function modal(html) { const m = $('#modal'); m.innerHTML = `<div class="box">${html}</div>`; m.classList.remove('hidden'); m.onclick = (e) => { if (e.target === m) closeModal(); }; }
function closeModal() { $('#modal').classList.add('hidden'); }

/* ---------- Render ---------- */
function render() {
  if (!S.user) return renderLogin();
  if (S.admin) return renderAdmin();
  renderMenu();
}

function renderLogin() {
  const L = (title, inner) => ($('#app').innerHTML = `<div class="login"><div class="brandbox"><img src="logo-320.webp" alt="L&M Lanches" class="logo" width="160" height="160"><span class="eyebrow">Cardápio digital</span><h1>${title}</h1><i class="rule"></i></div><div class="form">${inner}</div></div>`);
  if (S.step === 'pin') {
    L('Confirme que é você', `<p>O nome <b>${esc(S.pending.name)}</b> já tem cadastro. Para confirmar que é você, digite os <b>4 últimos números do celular</b> cadastrado.</p>
      <input id="pin" inputmode="numeric" maxlength="4" placeholder="Últimos 4 dígitos" autocomplete="off">
      <div class="stack"><button class="btn" id="entrar">Confirmar</button><button class="btn sec" id="voltar">Não sou eu, usar outro nome</button></div>`);
    $('#entrar').onclick = confirmPin; $('#voltar').onclick = backToName; $('#pin').onkeydown = (e) => { if (e.key === 'Enter') confirmPin(); };
    return $('#pin').focus();
  }
  if (S.step === 'cad') {
    L('Seja bem-vindo', `<p>Olá, <b>${esc(S.pending.name)}</b>! Primeira vez por aqui. Cadastre seu contato uma só vez: ele fica salvo e agiliza o pagamento.</p>
      <input id="cphone" type="tel" inputmode="tel" placeholder="Celular com DDD, ex.: (64) 99999-9999" autocomplete="tel">
      <input id="cemail" type="email" placeholder="E-mail" autocomplete="email">
      <div class="stack"><button class="btn" id="entrar">Cadastrar e entrar</button><button class="btn sec" id="voltar">Voltar</button></div>`);
    $('#entrar').onclick = registerCustomer; $('#voltar').onclick = backToName; $('#cemail').onkeydown = (e) => { if (e.key === 'Enter') registerCustomer(); };
    return $('#cphone').focus();
  }
  L('Bem-vindo', `<p>Digite seu nome para ver o cardápio e fazer o pedido</p><input id="nome" placeholder="Seu nome" autocomplete="off" value="">
    ${S.askPass ? '<input id="senha" type="password" placeholder="Senha do administrador">' : ''}
    <button class="btn" id="entrar">Entrar</button>`);
  const go = async () => {
    if (S.entrando) return; // já está conferindo o nome: ignora toques repetidos
    const nome = $('#nome').value.trim().replace(/\s+/g, ' ');
    if (!nome) return toast('Digite seu nome');
    const key = nameKey(nome);
    if (ADMINS[key]) {
      if (!S.askPass) { S.askPass = true; renderLogin(); $('#nome').value = nome; $('#senha').focus(); return; }
      if ((await sha256($('#senha').value)) !== ADMINS[key].hash) return toast('Senha incorreta');
      S.admin = true; sessionStorage.setItem('lanche-admin', key); S.user = ADMINS[key].name; S.profile = null; S.askPass = false; Store.watchOrders(); return render();
    }
    const bt = $('#entrar'), txt = bt.textContent;
    S.entrando = true; bt.disabled = true; bt.innerHTML = '<span class="spin mini"></span> Entrando…';
    const lento = setTimeout(() => { if (S.entrando && $('#entrar')) $('#entrar').innerHTML = '<span class="spin mini"></span> Internet lenta, aguarde…'; }, 6000);
    try {
      const c = await Store.getCustomer(key);
      if (c && localStorage.getItem('lanche-ok:' + key)) return enterCustomer(c); // este aparelho já foi confirmado
      S.pending = { key, name: nome }; S.step = c ? 'pin' : 'cad'; renderLogin();
    } catch (e) { toast('Sem conexão. Confira a internet e toque em Entrar de novo.'); }
    finally { clearTimeout(lento); S.entrando = false; const b2 = $('#entrar'); if (b2 && b2.disabled) { b2.disabled = false; b2.textContent = txt; } }
  };
  $('#entrar').onclick = go;
  $('#app').querySelectorAll('input').forEach((i) => (i.onkeydown = (e) => { if (e.key === 'Enter') go(); }));
  $('#nome').oninput = () => { if (S.askPass && !ADMINS[nameKey($('#nome').value)]) { S.askPass = false; const v = $('#nome').value; renderLogin(); $('#nome').value = v; $('#nome').focus(); } };
  $('#nome').focus();
}
function backToName() { S.step = 'nome'; S.pending = null; renderLogin(); }
function enterCustomer(c) {
  S.user = c.name; S.profile = c; S.step = 'nome'; S.pending = null;
  localStorage.setItem('lanche-sess', JSON.stringify(c)); localStorage.setItem('lanche-ok:' + c.id, '1'); render(); checkOpen();
}
async function confirmPin() {
  try {
    const c = await Store.getCustomer(S.pending.key);
    if (c && (await sha256(c.id + ':' + $('#pin').value.trim())) === c.pinHash) return enterCustomer(c);
    toast('Número não confere. Se esse nome é de outra pessoa, volte e use outro nome.');
  } catch (e) { toast('Sem conexão. Tente de novo.'); }
}
async function registerCustomer() {
  const phone = $('#cphone').value.trim(), email = $('#cemail').value.trim(), d = soDigitos(phone);
  if (d.length < 10 || d.length > 11) return toast('Celular inválido: use DDD + número');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('E-mail inválido');
  try {
    const { key, name } = S.pending;
    if (await Store.getCustomer(key)) { toast('Esse nome acabou de ser cadastrado por outra pessoa.'); S.step = 'pin'; return renderLogin(); }
    const c = { id: key, name, phone, email, pinHash: await sha256(key + ':' + d.slice(-4)), createdAt: Date.now() };
    await Store.put('customers', c); enterCustomer(c);
  } catch (e) { toast('Não foi possível cadastrar. Tente de novo.'); }
}
function logout() { sessionStorage.removeItem('lanche-promo-visto'); sessionStorage.removeItem('lanche-aval-ok'); S.user = ''; S.profile = null; S.admin = false; S.cart = []; S.openOrders = []; S.step = 'nome'; localStorage.removeItem('lanche-sess'); sessionStorage.removeItem('lanche-admin'); render(); }
/* --- categorias: o cardápio e a lista de produtos ficam separados por tipo, nesta ordem --- */
const CAT_COMBO = 'Combos', CAT_ENC = 'Encomendas';
const CATP = [CAT_COMBO, 'Entradas', 'Refeições', 'Lanches', 'Acompanhamentos', 'Bebidas', 'Sobremesas', 'Cafés', 'Outros', CAT_ENC];
const ENC_MIN_DIAS = 1; // antecedência mínima de uma encomenda (dias)
const ENC_LIMITE_HORA = 21; // pedido para o dia seguinte só até as 21h (depois disso, a 1ª data livre passa para o outro dia)
const isEnc = (p) => (p.cat || '').trim() === CAT_ENC;
const catOf = (p) => (p.cat || '').trim() || 'Outros';
// categorias digitadas pelo gestor entram depois das fixas; "Outros" fica sempre por último
const catOrder = (c) => { if (c === CAT_ENC) return 1e9 + 1; if (c === 'Outros') return 1e9; const i = CATP.indexOf(c); return i < 0 ? CATP.length : i; };
const catId = (c) => 'cat-' + c.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
function groupCats(ps) {
  const by = {}; ps.forEach((p) => (by[catOf(p)] ||= []).push(p));
  return Object.entries(by).sort((a, b) => catOrder(a[0]) - catOrder(b[0]) || a[0].localeCompare(b[0])).map(([c, l]) => [c, l.sort((x, y) => x.name.localeCompare(y.name))]);
}
const allCats = () => [...new Set(CATP.concat(Store.data.products.map(catOf)))];
function irCat(id) { const el = document.getElementById(id); if (el) window.scrollTo({ top: el.offsetTop - 132, behavior: 'smooth' }); }
/* --- cliente --- */
const out = (p) => p.active === false; // só o que a gerência pausar; estoque não limita o cliente
/* Instalar na tela inicial (passo a passo).
   TESTE: só para os usuários de PWA_USERS (chave = nome sem acento, minúsculo). Para liberar a todos, PWA_USERS = null. */
const PWA_USERS = null; // liberado para todos (antes: só ['teuz'] em teste)
const pwaInstalado = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const pwaIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const pwaDispensado = () => { try { return !!localStorage.getItem('lanche-pwa-dispensado-2'); } catch (e) { return false; } };
let pwaEvento = null; // evento do Chrome que permite instalar com um toque (Android)
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); pwaEvento = e; });
function pwaMostrar() { return !S.admin && !!S.profile && (!PWA_USERS || PWA_USERS.includes(S.profile.id)) && !pwaInstalado() && !pwaDispensado(); }
const pwaLink = () => (!S.admin && S.profile && (!PWA_USERS || PWA_USERS.includes(S.profile.id)) && !pwaInstalado() ? '<p class="pwa-foot"><a href="#" onclick="pwaGuia();return false">📲 Como colocar o app na tela do celular</a></p>' : '');
const pwaBanner = () => (pwaMostrar() ? `<div class="aberto pwa"><div><b>📲 Instale o app na sua tela inicial</b><br><small>Abre mais rápido e sem a barra do navegador</small></div><div class="acts"><button class="btn sm" onclick="pwaGuia()">Ver como</button><button class="btn sec sm" onclick="pwaDispensar()" aria-label="Fechar aviso">✕</button></div></div>` : '');
function pwaDispensar() { try { localStorage.setItem('lanche-pwa-dispensado-2', '1'); } catch (e) {} render(); }
/* ---- Ilustrações do passo a passo (desenhos em SVG, sem imagens externas) ---- */
const svgTela = (inner) => `<svg viewBox="0 0 240 320" class="pwa-svg" role="img" aria-label="Ilustração do passo"><rect x="20" y="8" width="200" height="304" rx="32" fill="#0b0b0b" stroke="#5a5a5a" stroke-width="3"/><rect x="29" y="17" width="182" height="286" rx="25" fill="#f5f5f7"/>${inner}</svg>`;
const svgAnel = (x, y, r) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="#e8573f" stroke-width="4"><animate attributeName="stroke-opacity" values="1;.2;1" dur="1.3s" repeatCount="indefinite"/></circle>`;
const svgTxt = (x, y, t, o = '') => `<text x="${x}" y="${y}" font-family="Arial,sans-serif" font-size="9.5" fill="#222" ${o}>${t}</text>`;
const svgPagina = () => `<image href="icon-192.png" x="95" y="70" width="50" height="50"/><rect x="62" y="132" width="116" height="8" rx="4" fill="#d6d6db"/><rect x="74" y="148" width="92" height="8" rx="4" fill="#e1e1e6"/><rect x="50" y="176" width="140" height="34" rx="10" fill="#ececf0"/>`;
const svgCunha = (cx, cy, r, a0, a1, cor) => { const p = (a) => [cx + r * Math.cos((a * Math.PI) / 180), cy + r * Math.sin((a * Math.PI) / 180)].map((n) => n.toFixed(1)); const [x0, y0] = p(a0), [x1, y1] = p(a1); return `<path d="M${cx} ${cy} L${x0} ${y0} A${r} ${r} 0 0 1 ${x1} ${y1} Z" fill="${cor}"/>`; };
const svgInicio = (android) => {
  const cores = ['#5ac8fa', '#ff9f0a', '#34c759', '#af52de', '#ff453a', '#ffd60a', '#0a84ff', '#8e8e93'], r = android ? 18 : 9;
  const slots = [[52, 58], [100, 58], [148, 58], [52, 108], [148, 108], [52, 158], [100, 158], [148, 158]];
  return `<rect x="29" y="17" width="182" height="286" rx="25" fill="#1c3a6b"/>${slots.map(([x, y], i) => `<rect x="${x - (android ? 18 : 20)}" y="${y - 20}" width="40" height="40" rx="${r}" fill="${cores[i]}" opacity=".85"/>`).join('')}
    <image href="icon-192.png" x="80" y="88" width="40" height="40" clip-path="inset(0 round ${android ? 20 : 9}px)"/>${svgAnel(100, 108, 28)}${svgTxt(100, 146, 'L&amp;M Lanches', 'text-anchor="middle" fill="#fff" font-size="8.5"')}
    <rect x="42" y="262" width="156" height="32" rx="${android ? 16 : 12}" fill="#ffffff" opacity=".25"/>`;
};
const PWA_PASSOS = {
  ios: [
    { t: 'Abra no Safari', d: 'Abra este site no <b>Safari</b>, o navegador com o ícone de bússola. Se abriu pelo WhatsApp ou Instagram, toque em <b>⋯</b> e em <b>Abrir no Safari</b>.',
      svg: () => svgTela(`<circle cx="120" cy="130" r="42" fill="#1e90ff"/><circle cx="120" cy="130" r="35" fill="none" stroke="#fff" stroke-width="3"/><polygon points="120,100 128,130 120,160 112,130" fill="#fff" transform="rotate(40 120 130)"/><polygon points="120,100 128,130 112,130" fill="#ff3b30" transform="rotate(40 120 130)"/>${svgTxt(120, 198, 'Safari', 'text-anchor="middle" font-size="12" font-weight="bold"')}<rect x="44" y="236" width="152" height="26" rx="13" fill="#e3e3e8"/>${svgTxt(120, 253, 'matheuszy22.github.io', 'text-anchor="middle" font-size="9"')}${svgAnel(120, 130, 52)}`) },
    { t: 'Toque em Compartilhar', d: 'É o botão com um <b>quadrado e uma seta para cima</b>, na barra de baixo da tela.',
      svg: () => svgTela(`${svgPagina()}<rect x="44" y="226" width="152" height="22" rx="11" fill="#e3e3e8"/>${svgTxt(120, 241, 'matheuszy22.github.io', 'text-anchor="middle" font-size="9"')}<rect x="29" y="256" width="182" height="47" fill="#f9f9fb"/>
        <path d="M60 270 l-8 8 l8 8" fill="none" stroke="#9aa0a6" stroke-width="2.5" stroke-linecap="round"/><path d="M92 270 l8 8 l-8 8" fill="none" stroke="#9aa0a6" stroke-width="2.5" stroke-linecap="round"/>
        <g fill="none" stroke="#007aff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><rect x="113" y="273" width="16" height="15" rx="3"/><path d="M121 279 V262 M115 268 l6 -6 l6 6"/></g>
        <rect x="153" y="271" width="16" height="14" rx="2" fill="none" stroke="#9aa0a6" stroke-width="2"/><rect x="183" y="272" width="12" height="12" rx="2" fill="none" stroke="#9aa0a6" stroke-width="2"/>${svgAnel(121, 277, 20)}`) },
    { t: 'Adicionar à Tela de Início', d: 'Role a lista para cima e toque em <b>Adicionar à Tela de Início</b>.',
      svg: () => svgTela(`<rect x="29" y="17" width="182" height="286" rx="25" fill="#8e8e93" opacity=".55"/><rect x="29" y="96" width="182" height="207" rx="22" fill="#f5f5f7"/>
        <image href="icon-192.png" x="40" y="106" width="28" height="28"/>${svgTxt(76, 118, 'L&amp;M Lanches', 'font-weight="bold"')}${svgTxt(76, 130, 'matheuszy22.github.io', 'font-size="8" fill="#777"')}
        ${[['Copiar', 160], ['Adicionar aos Favoritos', 188], ['Adicionar à Tela de Início', 216], ['Imprimir', 244]].map(([t, y], i) => `<rect x="38" y="${y - 14}" width="164" height="26" rx="8" fill="${i === 2 ? '#fff0ea' : '#fff'}"/>${svgTxt(46, y + 2, t, i === 2 ? 'font-weight="bold"' : '')}<rect x="182" y="${y - 6}" width="12" height="12" rx="3" fill="none" stroke="#555" stroke-width="1.6"/>`).join('')}<rect x="35" y="199" width="170" height="32" rx="10" fill="none" stroke="#e8573f" stroke-width="4"><animate attributeName="stroke-opacity" values="1;.2;1" dur="1.3s" repeatCount="indefinite"/></rect>`) },
    { t: 'Toque em Adicionar', d: 'Fica no <b>canto de cima, à direita</b>. Se quiser, dá para mudar o nome do ícone.',
      svg: () => svgTela(`<rect x="29" y="17" width="182" height="286" rx="25" fill="#f0f0f4"/><rect x="29" y="17" width="182" height="40" rx="25" fill="#fafafa"/>${svgTxt(40, 42, 'Cancelar', 'fill="#007aff" font-size="8.5"')}${svgTxt(108, 42, 'Tela de Início', 'text-anchor="middle" font-size="7.5" font-weight="bold"')}${svgTxt(196, 42, 'Adicionar', 'text-anchor="end" fill="#007aff" font-weight="bold"')}
        <rect x="40" y="78" width="160" height="74" rx="12" fill="#fff"/><image href="icon-192.png" x="50" y="90" width="48" height="48"/>${svgTxt(108, 108, 'L&amp;M Lanches', 'font-weight="bold" font-size="11"')}${svgTxt(108, 124, 'matheuszy22.github.io', 'font-size="8" fill="#777"')}
        <rect x="40" y="166" width="160" height="8" rx="4" fill="#dcdce1"/><rect x="40" y="182" width="120" height="8" rx="4" fill="#e6e6ea"/><rect x="150" y="26" width="52" height="26" rx="10" fill="none" stroke="#e8573f" stroke-width="4"><animate attributeName="stroke-opacity" values="1;.2;1" dur="1.3s" repeatCount="indefinite"/></rect>`) },
    { t: 'Pronto!', d: 'O ícone da <b>L&amp;M Lanches</b> já está na sua tela. É só tocar nele para abrir e pedir.', svg: () => svgTela(svgInicio(false)) },
  ],
  android: [
    { t: 'Abra no Chrome', d: 'Abra este site no <b>Chrome</b>. Se abriu pelo WhatsApp ou Instagram, toque em <b>⋮</b> e em <b>Abrir no navegador</b>.',
      svg: () => svgTela(`${svgCunha(120, 130, 42, -150, -30, '#ea4335')}${svgCunha(120, 130, 42, -30, 90, '#fbbc04')}${svgCunha(120, 130, 42, 90, 210, '#34a853')}<circle cx="120" cy="130" r="19" fill="#fff"/><circle cx="120" cy="130" r="14" fill="#4285f4"/>${svgTxt(120, 198, 'Chrome', 'text-anchor="middle" font-size="12" font-weight="bold"')}<rect x="44" y="236" width="152" height="26" rx="13" fill="#e3e3e8"/>${svgTxt(120, 253, 'matheuszy22.github.io', 'text-anchor="middle" font-size="9"')}${svgAnel(120, 130, 53)}`) },
    { t: 'Toque nos três pontinhos', d: 'Ficam no <b>canto de cima, à direita</b> da tela.',
      svg: () => svgTela(`<rect x="29" y="17" width="182" height="42" rx="25" fill="#fff"/><rect x="38" y="26" width="132" height="24" rx="12" fill="#eceff1"/>${svgTxt(104, 42, 'matheuszy22.github.io', 'text-anchor="middle" font-size="8.5"')}<g fill="#444"><circle cx="190" cy="29" r="2.6"/><circle cx="190" cy="38" r="2.6"/><circle cx="190" cy="47" r="2.6"/></g>${svgPagina().replace(/y="70"/, 'y="92"')}${svgAnel(190, 38, 16)}`) },
    { t: 'Instalar aplicativo', d: 'No menu, toque em <b>Instalar aplicativo</b> (ou <b>Adicionar à tela inicial</b>).',
      svg: () => svgTela(`<rect x="29" y="17" width="182" height="42" rx="25" fill="#fff"/><rect x="38" y="26" width="132" height="24" rx="12" fill="#eceff1"/><g fill="#444"><circle cx="190" cy="29" r="2.6"/><circle cx="190" cy="38" r="2.6"/><circle cx="190" cy="47" r="2.6"/></g>
        <rect x="84" y="56" width="124" height="158" rx="10" fill="#fff" stroke="#d6d6db" stroke-width="2"/>${[['Nova guia', 80], ['Nova guia anônima', 106], ['Histórico', 132], ['Instalar aplicativo', 158], ['Configurações', 184]].map(([t, y], i) => `${i === 3 ? '<rect x="88" y="144" width="116" height="24" rx="6" fill="#fff0ea"/>' : ''}${svgTxt(96, y + 3, t, i === 3 ? 'font-weight="bold"' : '')}`).join('')}<rect x="87" y="143" width="118" height="26" rx="7" fill="none" stroke="#e8573f" stroke-width="4"><animate attributeName="stroke-opacity" values="1;.2;1" dur="1.3s" repeatCount="indefinite"/></rect>`) },
    { t: 'Confirme em Instalar', d: 'Toque em <b>Instalar</b>. Se aparecer outra pergunta para adicionar à tela, confirme também.',
      svg: () => svgTela(`${svgPagina()}<rect x="29" y="17" width="182" height="286" rx="25" fill="#000" opacity=".45"/><rect x="40" y="108" width="160" height="118" rx="18" fill="#fff"/>${svgTxt(54, 132, 'Instalar app?', 'font-weight="bold" font-size="11"')}<image href="icon-192.png" x="54" y="142" width="32" height="32"/>${svgTxt(94, 156, 'L&amp;M Lanches', 'font-weight="bold"')}${svgTxt(94, 168, 'matheuszy22.github.io', 'font-size="8" fill="#777"')}${svgTxt(112, 210, 'Cancelar', 'fill="#1a73e8"')}${svgTxt(160, 210, 'Instalar', 'fill="#1a73e8" font-weight="bold"')}<rect x="152" y="196" width="46" height="22" rx="11" fill="none" stroke="#e8573f" stroke-width="4"><animate attributeName="stroke-opacity" values="1;.2;1" dur="1.3s" repeatCount="indefinite"/></rect>`) },
    { t: 'Pronto!', d: 'O ícone da <b>L&amp;M Lanches</b> já está na sua tela. É só tocar nele para abrir e pedir.', svg: () => svgTela(svgInicio(true)) },
  ],
};
function pwaGuia(os, i = 0) {
  const ios = os ? os === 'ios' : pwaIOS(), id = ios ? 'ios' : 'android', lista = PWA_PASSOS[id], n = lista.length, p = lista[i];
  S.pwa = { os: id, i };
  modal(`<h2>📲 Coloque a L&amp;M na sua tela</h2>
    <p class="lbl">Qual é o seu celular?</p><div class="pwa-sel"><button class="${ios ? 'on' : ''}" onclick="pwaGuia('ios')"><span>🍎</span>iPhone</button><button class="${ios ? '' : 'on'}" onclick="pwaGuia('android')"><span>🤖</span>Android</button></div>
    <div class="pwa-prog">${lista.map((_, k) => `<i class="${k === i ? 'on' : k < i ? 'ok' : ''}"></i>`).join('')}</div><p class="pwa-cont">Passo ${i + 1} de ${n}</p>
    <div class="pwa-fig" id="pwafig">${p.svg()}</div><h3 class="pwa-t">${p.t}</h3><p class="pwa-d">${p.d}</p>
    ${!ios && pwaEvento && i === 2 ? '<button class="btn" onclick="pwaInstalar()">Instalar agora com um toque</button>' : ''}
    <div class="pwa-nav"><button class="btn sec" ${i ? '' : 'disabled'} onclick="pwaGuia('${id}',${i - 1})">← Voltar</button>${i < n - 1 ? `<button class="btn" onclick="pwaGuia('${id}',${i + 1})">Próximo →</button>` : '<button class="btn ok" onclick="pwaDispensar();closeModal()">Pronto, já instalei</button>'}</div>
    <button class="linkbtn" onclick="closeModal()">Fechar</button>`);
  const f = $('#pwafig'); let x0 = null; // deslizar o dedo para passar
  f.ontouchstart = (e) => { x0 = e.touches[0].clientX; };
  f.ontouchend = (e) => { if (x0 === null) return; const d = e.changedTouches[0].clientX - x0; x0 = null; if (d < -50 && i < n - 1) pwaGuia(id, i + 1); else if (d > 50 && i > 0) pwaGuia(id, i - 1); };
}
async function pwaInstalar() { if (!pwaEvento) return; pwaEvento.prompt(); try { await pwaEvento.userChoice; } catch (e) {} pwaEvento = null; closeModal(); render(); }

/* Avaliação do cliente: aparece uma vez por pessoa (depois de responder, nunca mais).
   TESTE: só para os usuários listados em AVAL_USERS (chave = nome sem acento, minúsculo). Para liberar a todos, AVAL_USERS = null. */
const AVAL_USERS = null; // liberado para todos (antes: só ['teuz'] em teste)
const LEGENDA_ESTRELA = ['', 'Ruim', 'Regular', 'Bom', 'Muito bom', 'Excelente'];
async function avalCheck() {
  if (S.admin || !S.user || !S.profile || sessionStorage.getItem('lanche-aval-ok')) return promoPopup();
  if (!$('#modal').classList.contains('hidden') || S.avalBusy) return;
  S.avalBusy = true; let ok = !AVAL_USERS || AVAL_USERS.includes(S.profile.id);
  try { if (ok) { const f = await Store.getCustomer(S.profile.id); if (f?.avaliou) ok = false; } } catch (e) { ok = false; }
  S.avalBusy = false; sessionStorage.setItem('lanche-aval-ok', '1');
  if (ok && $('#modal').classList.contains('hidden')) return avalModal();
  promoPopup();
}
function avalModal() {
  S.aval = { stars: 0 };
  modal(`<h2>Como foi sua experiência?</h2><p class="lead">Olá, ${esc(S.user)}! Sua opinião nos ajuda a melhorar.</p>
    <div class="estrelas" id="estrelas">${[1, 2, 3, 4, 5].map((n) => `<button type="button" aria-label="${n} estrela(s)" onclick="avalStar(${n})">★</button>`).join('')}</div><p class="hint estr-leg" id="estleg">Toque nas estrelas</p>
    <label class="lbl" for="asug">Que lanche você gostaria de ver no cardápio?</label><input id="asug" maxlength="120" placeholder="Ex.: X-bacon, esfiha, açaí...">
    <label class="lbl" for="acom">Comentário (elogio, reclamação ou sugestão)</label><textarea id="acom" rows="4" maxlength="600" style="width:100%;font:inherit" placeholder="Conte o que achou, ou avise se algo estiver ruim"></textarea>
    <div class="stack"><button class="btn" onclick="avalEnviar()">Enviar avaliação</button><button class="btn sec" onclick="avalDepois()">Agora não</button></div>`);
}
function avalStar(n) {
  S.aval.stars = n;
  document.querySelectorAll('#estrelas button').forEach((b, i) => b.classList.toggle('on', i < n));
  $('#estleg').textContent = n + ' de 5 · ' + LEGENDA_ESTRELA[n];
}
function avalDepois() { closeModal(); promoPopup(); } // adia: pergunta de novo no próximo acesso
async function avalEnviar() {
  if (!S.aval?.stars) return toast('Escolha de 1 a 5 estrelas');
  const r = { id: uid(), customerId: S.profile.id, customer: S.user, stars: S.aval.stars, suggestion: $('#asug').value.trim(), comment: $('#acom').value.trim(), createdAt: Date.now() };
  try {
    await Store.put('reviews', r);
    const c = { ...S.profile, avaliou: true, avaliouEm: Date.now() }; await Store.put('customers', c); S.profile = c; localStorage.setItem('lanche-sess', JSON.stringify(c));
  } catch (e) { return toast('Não foi possível enviar agora. Tente de novo.'); }
  modal(`<h2>${ICON.check} Obrigado!</h2><p>Sua avaliação foi enviada. Isso ajuda muito a lanchonete.</p><button class="btn" onclick="closeModal();promoPopup()">Ok</button>`);
}
function tabAval() {
  const rs = Store.data.reviews.slice().sort((a, b) => b.createdAt - a.createdAt), n = rs.length, med = n ? rs.reduce((a, r) => a + r.stars, 0) / n : 0;
  const dist = [5, 4, 3, 2, 1].map((k) => [k, rs.filter((r) => r.stars === k).length]);
  $('#tab').innerHTML = `<div class="cards"><div class="stat"><span>Nota média</span><b>${n ? med.toFixed(1).replace('.', ',') + ' ★' : '—'}</b></div><div class="stat"><span>Avaliações</span><b>${n}</b></div></div>
    <div class="panel"><h3>Notas</h3>${dist.map(([k, q]) => `<div class="tp"><div class="row plain"><span>${k} ★</span><small>${q}</small></div><div class="bar"><i style="width:${n ? (q / n) * 100 : 0}%"></i></div></div>`).join('')}</div>
    <div class="panel"><h3>Sugestões de lanche</h3>${rs.filter((r) => r.suggestion).map((r) => `<div class="row"><span>${esc(r.suggestion)}</span><small>${esc(r.customer)}</small></div>`).join('') || '<p class="empty">Nenhuma sugestão ainda.</p>'}</div>
    <h3 class="cath">Comentários</h3>${rs.map((r) => `<div class="panel${r.stars <= 2 ? ' conf' : ''}"><div class="row plain"><b class="c-gold">${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}</b><small>${esc(r.customer)} · ${new Date(r.createdAt).toLocaleString('pt-BR')}</small></div>${r.comment ? `<p>${esc(r.comment)}</p>` : '<small>Sem comentário</small>'}</div>`).join('') || '<p class="empty">Nenhuma avaliação ainda.</p>'}`;
}

/* Ao entrar no usuário, mostra as promoções uma vez por sessão (espera os produtos carregarem e nenhuma outra janela aberta) */
function promoPopup() {
  if (S.admin || !S.user || sessionStorage.getItem('lanche-promo-visto') || !$('#modal').classList.contains('hidden')) return;
  const ps = Store.data.products.filter((p) => p.promo && !out(p)).sort((a, b) => a.name.localeCompare(b.name));
  if (!ps.length) return;
  sessionStorage.setItem('lanche-promo-visto', '1');
  modal(`<h2>🔥 Promoções de hoje</h2><p class="lead">Aproveite, olá ${esc(S.user)}!</p>${ps.map((p) => `<div class="row"><div><span class="nm">${esc(p.name)}</span>${p.desc ? `<br><small>${esc(p.desc)}</small>` : ''}${p.leve2 ? '<br><small class="l2">Compre 1, o 2º sai pela metade</small>' : ''}<br>${p.oldPrice > p.price ? `<s class="velho">${money(p.oldPrice)}</s> ` : ''}<b class="c-gold">${money(p.price)}</b></div><button class="btn sm" onclick="pick('${p.id}')">${p.flavors?.length ? 'Escolher sabor' : 'Adicionar'}</button></div>`).join('')}<div class="stack"><button class="btn sec" onclick="closeModal()">Ver o cardápio</button></div>`);
}
function renderMenu() {
  const grupos = groupCats(Store.data.products), n = S.cart.reduce((a, i) => a + i.qty, 0), tot = cartTotal();
  const promos = Store.data.products.filter((p) => p.promo && !out(p)).sort((a, b) => a.name.localeCompare(b.name));
  const novos = Store.data.products.filter((p) => p.novo && !out(p)).sort((a, b) => a.name.localeCompare(b.name));
  const card = (p) => `<div class="prod ${out(p) ? 'off' : ''} ${p.novo && !out(p) ? 'novo' : ''} ${p.promo && !out(p) ? 'promo' : ''}" ${out(p) ? '' : `onclick="pick('${p.id}')"`}>${p.novo && !out(p) ? '<span class="selo-novo">Novidade</span>' : ''}${p.promo && !out(p) ? '<span class="selo-promo">Promoção</span>' : ''}${p.photo ? `<img src="${p.photo}" alt="">` : `<div class="ph">${ICON.dish}</div>`}
      <div class="i"><b>${esc(p.name)}</b>${p.desc ? `<small class="desc">${esc(p.desc)}</small>` : ''}${p.leve2 && !out(p) ? '<small class="l2">Compre 1, o 2º sai pela metade</small>' : ''}<span class="pr">${out(p) ? 'Esgotado' : `${p.promo && p.oldPrice > p.price ? `<s class="velho">${money(p.oldPrice)}</s> ` : ''}${money(p.price)}`}</span>${isEnc(p) ? '<small>Sob encomenda</small>' : ''}${!out(p) && p.flavors?.length ? `<small>${p.flavors.length} sabores</small>` : ''}
      ${out(p) ? '' : `<button class="add" onclick="event.stopPropagation();pick('${p.id}')" aria-label="Adicionar ${esc(p.name)}">${p.flavors?.length ? 'Escolher sabor' : '+ Adicionar'}</button>`}</div></div>`;
  $('#app').innerHTML = `<div class="top"><div class="brand"><img src="icon-96.webp" alt="" class="mini" width="40" height="40"><div><span class="eyebrow">L&amp;M Lanches</span><h1>Olá, ${esc(S.user)}</h1></div></div><button class="ghost" onclick="logout()">Sair</button></div>
    ${grupos.length > 1 ? `<div class="cats">${promos.length ? '<button class="cat-promo" onclick="irCat(&quot;cat-promocoes&quot;)">🔥 Promoções</button>' : ''}${novos.length ? '<button class="cat-nov" onclick="irCat(&quot;cat-novidades&quot;)">✨ Novidades</button>' : ''}${grupos.map(([c]) => `<button onclick="irCat('${catId(c)}')">${esc(c)}</button>`).join('')}</div>` : ''}
    <div class="wrap">${pwaBanner()}${openBanner()}${grupos.length ? `<p class="hint enc-info">📅 <b>Qualquer produto pode ser encomendado</b> para outro dia: ao finalizar, marque <b>Encomendar para outra data</b>. Pedidos até as ${ENC_LIMITE_HORA}h do dia anterior.</p>` : ''}${grupos.length ? '' : Store.ready.products ? '<p class="empty">Nenhum produto cadastrado ainda.</p>' : '<div class="carregando"><div class="spin"></div><p>Carregando o cardápio…</p><small>Com internet fraca pode levar alguns segundos.</small></div>'}
    ${promos.length ? `<h2 class="cath promocoes" id="cat-promocoes">🔥 Promoções</h2><div class="grid">${promos.map(card).join('')}</div>` : ''}
    ${novos.length ? `<h2 class="cath novidades" id="cat-novidades">✨ Novidades</h2><div class="grid">${novos.map(card).join('')}</div>` : ''}
    ${grupos.map(([c, ps]) => `<h2 class="cath" id="${catId(c)}">${esc(c)}</h2>${c === CAT_ENC ? '<p class="hint enc-hint">Feitos sob encomenda: escolha a data de retirada ao finalizar.</p>' : ''}<div class="grid">${ps.map(card).join('')}</div>`).join('')}${pwaLink()}<div class="pad"></div></div>
    ${n ? `<div class="cartbar" onclick="openCart()"><span>${ICON.bag} ${n} item(ns)</span><b>${money(tot)} · Ver pedido</b></div>` : ''}`;
  avalCheck();
}
/* Promoção "leve 2": em cada par de unidades do mesmo produto (sabores se somam), a 2ª sai pela metade.
   Retorna as linhas com dq (unidades com desconto) e o total em centavos: tudo em centavos para fechar exato. */
const centavos = (v) => Math.round(Number(v || 0) * 100);
const descUn = (price) => Math.floor(centavos(price) / 2); // desconto por unidade com 50%
function calcPedido(lines) {
  const vistos = {};
  const out = lines.map((l) => {
    const p = Store.data.products.find((x) => x.id === l.productId), ant = vistos[l.productId] || 0;
    vistos[l.productId] = ant + l.qty;
    const dq = p?.leve2 ? Math.floor((ant + l.qty) / 2) - Math.floor(ant / 2) : 0;
    return { ...l, dq };
  });
  const desconto = out.reduce((a, l) => a + l.dq * descUn(l.price), 0);
  const bruto = out.reduce((a, l) => a + centavos(l.price) * l.qty, 0);
  return { lines: out, descontoC: desconto, totalC: bruto - desconto };
}
const lineRev = (i) => i.qty * i.price - ((i.dq || 0) * descUn(i.price)) / 100; // receita real da linha (com desconto)
const cartTotal = () => calcPedido(S.cart).totalC / 100;
const l2Falta = () => { const q = {}; S.cart.forEach((l) => (q[l.productId] = (q[l.productId] || 0) + l.qty)); return Object.entries(q).filter(([id, n]) => n % 2 === 1 && Store.data.products.find((p) => p.id === id)?.leve2).map(([id]) => Store.data.products.find((p) => p.id === id).name); };
function pick(id) {
  const p = Store.data.products.find((x) => x.id === id);
  if (!p.flavors?.length) return addCart(p, '');
  modal(`<h2>${esc(p.name)}</h2><p class="lead">Escolha o sabor:</p><div class="chips">${p.flavors.map((f, i) => `<button class="chip" onclick="pickFlavor('${id}',${i})">${esc(f)}</button>`).join('')}</div>`);
}
function pickFlavor(id, i) { const p = Store.data.products.find((x) => x.id === id); addCart(p, p.flavors[i]); }
function addCart(p, flavor) {
  const l = S.cart.find((i) => i.productId === p.id && i.flavor === flavor);
  if (l) l.qty++; else S.cart.push({ productId: p.id, name: p.name, flavor, price: p.price, cost: p.cost || 0, qty: 1, enc: isEnc(p) });
  closeModal(); toast('Adicionado'); render();
}
const minEncData = () => { const d = new Date(); d.setDate(d.getDate() + ENC_MIN_DIAS + (d.getHours() >= ENC_LIMITE_HORA ? 1 : 0)); return dayKey(d.getTime()); };
// Prazo da encomenda: precisa estar PAGA até as 21h do dia anterior à retirada; sem pagamento ela não vale
const encPrazoTs = (o) => { const [y, m, d] = o.encomenda.data.split('-').map(Number); return new Date(y, m - 1, d - 1, ENC_LIMITE_HORA, 0, 0).getTime(); };
const encVencida = (o) => !!o.encomenda && o.status === 'pending' && Date.now() > encPrazoTs(o);
const encNota = (o) => (o.encomenda ? (encVencida(o) ? `<br><b class="enc-venc">📅 Encomenda para ${dayLabel(o.encomenda.data)}: o prazo de pagamento passou. Sem pagamento ela não vale. Cancele e faça de novo para outra data.</b>` : `<br><b class="enc-nota">📅 Encomenda para ${dayLabel(o.encomenda.data)}: só vale depois de paga (até as ${ENC_LIMITE_HORA}h do dia anterior).</b>`) : '');
const passouLimite = () => new Date().getHours() >= ENC_LIMITE_HORA;
const encAviso = () => (passouLimite() ? `Já passou das ${ENC_LIMITE_HORA}h: as encomendas para amanhã estão encerradas. A primeira data disponível é <b>${dayLabel(minEncData())}</b>.` : `Pedidos para amanhã até as <b>${ENC_LIMITE_HORA}h de hoje</b>. Primeira data disponível: <b>${dayLabel(minEncData())}</b>.`);
const encForcado = () => S.cart.some((i) => i.enc); // item da categoria Encomendas: o pedido inteiro vira encomenda
const cartEnc = () => !!S.cart.length && (!!S.encOn || encForcado());
function setEncOn(v) { S.encOn = !!v; openCart(); }
const encBox = () => {
  if (!S.cart.length) return '';
  if (!cartEnc()) return `<label class="chk encopt"><input type="checkbox" onchange="setEncOn(this.checked)"><span>Encomendar para outra data<small>Retire em outro dia. ${encAviso()}</small></span></label>`;
  return `<div class="encbox"><h3>Dados da encomenda</h3>
  ${encForcado() ? '<p class="hint">Este pedido tem item sob encomenda, então todo o pedido é retirado na data escolhida.</p>' : `<label class="chk"><input type="checkbox" checked onchange="setEncOn(this.checked)"><span>Encomendar para outra data</span></label>`}
  <label class="lbl" for="edata">Data de retirada</label><input id="edata" type="date" min="${minEncData()}" value="${S.enc.data}" onchange="S.enc.data=this.value">
  <label class="lbl" for="eobs">Observações (opcional)</label><input id="eobs" placeholder="Ex.: sem cebola, escrever parabéns" value="${esc(S.enc.obs)}" oninput="S.enc.obs=this.value">
  <p class="hint">${encAviso()} <b>A encomenda só é feita depois que o pagamento for confirmado.</b></p></div>`;
};
const limpaCarrinho = () => { S.cart = []; S.encOn = false; S.enc = { data: '', obs: '' }; };
function openCart() {
  if (!S.cart.length) return closeModal();
  modal(`<h2>Seu pedido</h2>${S.cart.map((i, k) => `<div class="row"><div><span class="nm">${esc(i.name)}</span>${i.flavor ? ` <small>(${esc(i.flavor)})</small>` : ''}<br><small>${money(i.price)}</small></div>
    <div class="qty"><button onclick="qty(${k},-1)" aria-label="Menos">−</button>${i.qty}<button onclick="qty(${k},1)" aria-label="Mais">+</button></div></div>`).join('')}
    ${S.openOrders.filter((o) => !o.clientPaid).map((o) => `<div class="aviso-aberto"><b>Atenção:</b> você tem um pedido anterior em aberto: ${itemsText(o)} · <b>${money(o.total)}</b>. Ele <b>não</b> está neste carrinho. <a href="#" onclick="cancelOpen('${o.id}');return false">Cancelar o anterior</a></div>`).join('')}
    ${l2Falta().map((n) => `<p class="hint l2dica">Adicione mais 1 <b>${esc(n)}</b>: o 2º sai pela metade do preço.</p>`).join('')}
    ${calcPedido(S.cart).descontoC ? `<div class="descrow"><span>Desconto · 2º pela metade</span><b>− ${money(calcPedido(S.cart).descontoC / 100)}</b></div>` : ''}
    ${encBox()}<div class="total"><span>Total</span><b>${money(cartTotal())}</b></div>
    <div class="stack"><button class="btn" onclick="payOnline()">Pagar agora: cartão, Apple Pay, Google Pay ou Pix</button>${contato() ? `<p class="hint">Contato: ${esc(contato().phone)} · ${esc(contato().email)} <a href="#" onclick="editContato();return false">alterar</a></p>` : ''}
    <button class="btn sec" onclick="checkout('pix')">Só Pix copia e cola</button>
    ${cartEnc() ? '' : `<button class="btn sec" onclick="checkout('maquininha')">Pagar no cartão físico (maquininha)</button>`}</div>`);
}
function qty(k, d) {
  S.cart[k].qty += d; if (S.cart[k].qty <= 0) S.cart.splice(k, 1); if (!S.cart.length) S.encOn = false; render(); openCart(); }
const soDigitos = (v) => String(v || '').replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '');
const contato = () => (S.profile ? { phone: S.profile.phone, email: S.profile.email } : null);
function payOnline() { checkout('infinitepay'); }
function editContato() {
  const c = contato() || { phone: '', email: '' };
  modal(`<h2>Meu contato</h2><p class="lead"><small>Esses dados vão preenchidos na tela de pagamento. Se trocar o celular, os 4 últimos dígitos novos passam a ser o seu código de acesso.</small></p>
    <input id="cphone" type="tel" inputmode="tel" placeholder="Celular com DDD" value="${esc(c.phone)}">
    <input id="cemail" type="email" placeholder="E-mail" value="${esc(c.email)}">
    <button class="btn" onclick="saveContato()">Salvar</button>`);
}
async function saveContato() {
  const phone = $('#cphone').value.trim(), email = $('#cemail').value.trim(), d = soDigitos(phone);
  if (d.length < 10 || d.length > 11) return toast('Celular inválido: use DDD + número');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('E-mail inválido');
  try {
    const c = { ...S.profile, phone, email, pinHash: await sha256(S.profile.id + ':' + d.slice(-4)) };
    await Store.put('customers', c); S.profile = c; localStorage.setItem('lanche-sess', JSON.stringify(c)); openCart();
  } catch (e) { toast('Não foi possível salvar. Tente de novo.'); }
}
function stockFail(e) {
  closeModal(); render();
  toast(String(e.message).startsWith('ESTOQUE:') ? e.message.slice(8) + '. Ajuste o pedido.' : 'Não foi possível enviar o pedido. Tente de novo.');
}
const sigItens = (items) => items.map((i) => i.productId + ':' + (i.flavor || '') + ':' + i.qty).sort().join(',');
async function checkout(method) {
  if (S.enviando) return; // já está enviando: ignora toques repetidos
  S.enviando = true;
  const box = $('#modal .box');
  if (box && !$('#modal').classList.contains('hidden')) box.innerHTML = `<div id="enviando" class="enviando"><div class="spin"></div><h2>${method === 'pix' ? 'Gerando seu Pix…' : method === 'infinitepay' ? 'Abrindo o pagamento…' : 'Enviando seu pedido…'}</h2><p class="lead">Aguarde alguns segundos e <b>não toque de novo</b>.</p></div>`;
  try { await checkoutRun(method); }
  finally { S.enviando = false; if ($('#enviando') && !$('#modal').classList.contains('hidden')) { if (S.cart.length) openCart(); else closeModal(); } } // validação falhou: volta para o carrinho
}
async function checkoutRun(method) {
  const st = Store.data.settings;
  if (method === 'pix' && !st.pixKey) return toast('Pix ainda não configurado pelo Matheus');
  const enc = cartEnc() ? { data: S.enc.data, obs: (S.enc.obs || '').trim() } : null;
  if (enc && (!enc.data || enc.data < minEncData())) return toast(passouLimite() && enc.data === dayKey(Date.now() + ENC_MIN_DIAS * 86400000) ? 'Passou das ' + ENC_LIMITE_HORA + 'h: encomenda para amanhã encerrada. Escolha a partir de ' + dayLabel(minEncData()) : 'Escolha a data de retirada (a partir de ' + dayLabel(minEncData()) + ')');
  if (enc && method === 'maquininha') return toast('Encomenda só é feita com pagamento antecipado: pague online ou por Pix.');
  if (method === 'infinitepay' || method === 'pix') { // um pagamento online por vez: não duplica o pedido
    await checkOpen();
    const aberto = pedidoAbertoOnline();
    if (aberto) return avisoDuplicado(aberto, method);
  }
  const paused = S.cart.filter((i) => Store.data.products.find((p) => p.id === i.productId)?.active === false);
  if (paused.length) { S.cart = S.cart.filter((i) => !paused.includes(i)); render(); closeModal(); return toast(paused.map((i) => i.name).join(', ') + ' acabou e saiu do pedido'); }
  const order = { id: uid(), customer: S.user, items: calcPedido(S.cart).lines, total: cartTotal(), status: 'pending', method, createdAt: Date.now(), paidAt: null };
  if (enc) order.encomenda = enc;
  const parecido = S.openOrders.find((x) => sigItens(x.items) === sigItens(order.items) && Math.abs(x.total - order.total) < 0.005 && Date.now() - x.createdAt < 30 * 60000 && (x.clientPaid || x.method === 'maquininha'));
  if (parecido && !await ask('Você já fez um pedido igual (' + money(parecido.total) + ') há poucos minutos. Fazer outro mesmo assim?')) return;
  if (method === 'infinitepay') {
    try {
      const r = await fetch(IP_API + '/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        handle: IP_HANDLE, order_nsu: order.id, redirect_url: location.origin + location.pathname, webhook_url: IP_WEBHOOK,
        items: order.items.flatMap((i) => { const d = i.name + (i.flavor ? ' (' + i.flavor + ')' : ''), dq = i.dq || 0, a = [];
          if (i.qty - dq > 0) a.push({ quantity: i.qty - dq, price: centavos(i.price), description: d });
          if (dq > 0) a.push({ quantity: dq, price: centavos(i.price) - descUn(i.price), description: d + ' (2º com 50%)' });
          return a; }),
        customer: { name: order.customer, email: contato()?.email, phone_number: '+55' + soDigitos(contato()?.phone) } }) });
      const j = await r.json().catch(() => ({}));
      order.payUrl = j.url || j.link || j.checkout_url || j.payment_url || Object.values(j).find((v) => typeof v === 'string' && v.startsWith('https://') && !v.includes('app.infinitepay.io/external')) || '';
      if (!r.ok || !order.payUrl) throw new Error(j.message || 'sem link');
    } catch (e) { closeModal(); return toast('Não foi possível abrir o pagamento. Tente o Pix ou pague depois.'); }
    order.method = 'infinitepay';
    try { await Store.placeOrder(order); } catch (e) { return stockFail(e); }
    limpaCarrinho(); localStorage.setItem('lanche-pagando', order.id);
    saveOpen(openIds().concat(order.id)); // fica em aberto neste aparelho até confirmar: se o pagamento falhar, o cliente retoma sem refazer
    location.href = order.payUrl; return;
  }
  try { await Store.placeOrder(order); } catch (e) { return stockFail(e); }
  limpaCarrinho();
  if (method === 'maquininha') { saveOpen(openIds().concat(order.id)); S.openOrders.push(order); render(); return modal(`<h2>${ICON.check} Pedido registrado</h2><p>Total de <b>${money(order.total)}</b>. Vá ao balcão e pague no <b>cartão físico</b> (maquininha), informando o nome <b>${esc(order.customer)}</b>.</p><button class="btn" onclick="closeModal()">Ok</button>`); }
  // Pix: o pedido fica em aberto neste aparelho até o cliente avisar que pagou
  saveOpen(openIds().concat(order.id)); S.openOrders.push(order); render();
  pixModal(order);
}

/* ---------- Pedido em aberto do cliente (Pix) ----------
   Fica guardado no aparelho até o cliente avisar que pagou. O aviso (clientPaid) não dá baixa: só marca para
   o Matheus ou a Luciana conferirem o comprovante no painel e confirmarem o recebimento. */
const openKey = () => 'lanche-abertos:' + (S.profile?.id || nameKey(S.user));
const openIds = () => { try { return JSON.parse(localStorage.getItem(openKey()) || '[]'); } catch (e) { return []; } };
const saveOpen = (ids) => localStorage.setItem(openKey(), JSON.stringify(ids.filter((x, i) => ids.indexOf(x) === i)));
async function getOrder(id) {
  if (Store.cloud) { const d = await Store.fs.collection('orders').doc(id).get(); return d.exists ? d.data() : null; }
  return Store.data.orders.find((o) => o.id === id) || null;
}
// Relê os pedidos guardados: pago ou cancelado sai da lista; pendente continua (com ou sem aviso de pagamento)
// Pedidos pagos deste cliente (para achar o "gêmeo" pago de um pedido que ficou pendente)
async function pagosDoCliente() {
  if (Store.cloud) { const q = await Store.fs.collection('orders').where('customer', '==', S.user).get(); return q.docs.map((d) => d.data()).filter((o) => o.status === 'paid'); }
  return Store.data.orders.filter((o) => o.customer === S.user && o.status === 'paid');
}
// Pendente com um pedido IGUAL já pago (mesmos itens e valor, feito até 1 hora antes ou depois): é o pagamento que falhou e foi refeito.
const gemeoPago = (o, pagos) => pagos.find((x) => x.id !== o.id && sigItens(x.items) === sigItens(o.items) && Math.abs(x.total - o.total) < 0.005 && Math.abs(x.createdAt - o.createdAt) < 3600000);
async function checkOpen() {
  if (!S.user || S.admin) return;
  const ids = openIds(); let os = [];
  for (const id of ids) {
    try { const o = await getOrder(id); if (o && o.status === 'pending') os.push(o); }
    catch (e) { const o = S.openOrders.find((x) => x.id === id); if (o) os.push(o); } // sem conexão: mantém o que já sabia
  }
  if (os.length) {
    try {
      const pagos = await pagosDoCliente();
      for (const o of os.filter((x) => gemeoPago(x, pagos))) { try { await Store.cancelOrder(o, 'duplicado-de-pago'); } catch (e) {} os = os.filter((x) => x.id !== o.id); }
    } catch (e) {} // sem conexão: tenta de novo na próxima verificação
  }
  saveOpen(os.map((o) => o.id)); S.openOrders = os;
  if (S.user && !S.admin && $('#modal').classList.contains('hidden')) renderMenu();
}
const bannerOrders = () => { const inf = S.openOrders.filter((o) => o.clientPaid).sort((a, b) => (b.clientPaidAt || b.createdAt) - (a.clientPaidAt || a.createdAt)); return S.openOrders.filter((o) => !o.clientPaid || o === inf[0]); };
const openBanner = () => bannerOrders().map((o) => o.method === 'maquininha'
  ? `<div class="aberto"><div><b>Pedido para pagar no balcão · ${money(o.total)}</b><br><small>${new Date(o.createdAt).toLocaleString('pt-BR')} · ${itemsText(o)}${encNota(o)}</small></div><div class="acts"><button class="btn sec sm" onclick="alterarPedido('${o.id}')">Alterar</button><button class="btn sec sm" onclick="cancelOpen('${o.id}')">Cancelar</button></div></div>`
  : o.method === 'infinitepay' && o.clientPaid
  ? `<div class="aberto ok"><div><b>Pagamento informado · ${money(o.total)}</b><br><small>${itemsText(o)}${encNota(o)} · a confirmação do cartão chega sozinha em instantes; se não chegar, o Matheus ou a Luciana conferem e dão a baixa</small></div><div class="acts"><button class="btn sec sm" onclick="desfazerPix('${o.id}')">Não paguei, foi engano</button><button class="btn sec sm" onclick="cancelOpen('${o.id}')">Cancelar pedido</button></div></div>`
  : o.method === 'infinitepay'
  ? `<div class="aberto"><div><b>Pagamento não concluído · ${money(o.total)}</b><br><small>${new Date(o.createdAt).toLocaleString('pt-BR')} · ${itemsText(o)}${encNota(o)}</small></div>
    <div class="acts"><button class="btn sm" onclick="continuar('${o.id}')">Continuar o pagamento</button><button class="btn ok sm" onclick="clientePagou('${o.id}')">Já paguei no cartão</button><button class="btn sec sm" onclick="alterarPedido('${o.id}')">Alterar</button><button class="btn sec sm" onclick="cancelOpen('${o.id}')">Cancelar pedido</button></div></div>`
  : o.clientPaid
  ?`<div class="aberto ok"><div><b>Pix informado · ${money(o.total)}</b><br><small>${itemsText(o)}${encNota(o)} · o Matheus confere o comprovante e dá a baixa</small></div><div class="acts"><button class="btn sec sm" onclick="desfazerPix('${o.id}')">Não paguei, foi engano</button></div></div>`
  : `<div class="aberto"><div><b>Pedido em aberto · ${money(o.total)}</b><br><small>${new Date(o.createdAt).toLocaleString('pt-BR')} · ${itemsText(o)}${encNota(o)}</small></div>
    <div class="acts"><button class="btn sm" onclick="pixModal('${o.id}')">Pagar com Pix</button><button class="btn ok sm" onclick="clientePagou('${o.id}')">Já paguei</button><button class="btn sec sm" onclick="alterarPedido('${o.id}')">Alterar</button><button class="btn sec sm" onclick="cancelOpen('${o.id}')">Cancelar</button></div></div>`).join('');
// Retoma o pagamento de um pedido em aberto (mesmo link da InfinitePay, ou o Pix) em vez de criar outro pedido
async function continuar(id) {
  const o = S.openOrders.find((x) => x.id === id);
  if (!o) return;
  if (!await ask('Você vai pagar o pedido ANTERIOR: ' + o.items.map((i) => i.qty + '× ' + i.name).join(', ') + ' — valor ' + money(o.total) + '. Confirma?')) return;
  if (o.method === 'infinitepay' && o.payUrl) { location.href = o.payUrl; return; }
  closeModal(); pixModal(o);
}
// Alterar: cancela o pedido em aberto (devolve o estoque) e devolve os itens ao carrinho para o cliente ajustar
async function alterarPedido(id) {
  const o = S.openOrders.find((x) => x.id === id);
  if (!o) return;
  if (S.cart.length && !await ask('Seu pedido atual será substituído pelos itens deste. Continuar?')) return;
  if (!await ask('Alterar este pedido? Se você já pagou, não altere: fale com o Matheus.')) return;
  try { await Store.cancelOrder(o, 'alterado'); } catch (e) { return toast(e.message === 'MUDOU' ? 'Esse pedido já foi pago ou alterado.' : 'Não foi possível alterar. Tente de novo.'); }
  saveOpen(openIds().filter((x) => x !== id)); S.openOrders = S.openOrders.filter((x) => x.id !== id);
  S.cart = o.items.map((i) => ({ productId: i.productId, name: i.name, flavor: i.flavor, price: i.price, cost: i.cost || 0, qty: i.qty, enc: isEnc(Store.data.products.find((p) => p.id === i.productId) || {}) }));
  S.encOn = !!o.encomenda;
  if (o.encomenda) S.enc = { data: o.encomenda.data, obs: o.encomenda.obs || '' };
  render(); openCart(); toast('Ajuste as quantidades e finalize de novo');
}
async function desfazerPix(id) {
  let o; try { o = await getOrder(id); } catch (e) { return toast('Sem conexão. Tente de novo.'); }
  if (!o || o.status !== 'pending') { await checkOpen(); return render(); }
  if (!await ask('Desfazer o aviso de pagamento? O pedido volta a ficar em aberto.')) return;
  try { await Store.put('orders', { ...o, clientPaid: false, clientPaidAt: null }); } catch (e) { return toast('Não foi possível desfazer. Tente de novo.'); }
  S.openOrders = S.openOrders.map((x) => (x.id === id ? { ...o, clientPaid: false } : x)); render(); toast('Pedido voltou para em aberto');
}
async function cancelOpen(id, depois) {
  const o = S.openOrders.find((x) => x.id === id);
  if (!o) return;
  if (!depois && !await ask('Cancelar este pedido? Se você já pagou, não cancele: fale com o Matheus.')) return;
  try { await Store.cancelOrder(o, 'cliente'); } catch (e) {
    if (e.message !== 'MUDOU') return toast('Não foi possível cancelar. Tente de novo.');
    await checkOpen(); render(); return toast('Esse pedido já foi pago ou alterado, então não foi cancelado.');
  }
  saveOpen(openIds().filter((x) => x !== id)); S.openOrders = S.openOrders.filter((x) => x.id !== id);
  if (!depois) { render(); toast('Pedido cancelado'); }
}
// Antes de abrir um novo pagamento online, olha se já existe um em aberto: evita pedido duplicado
function pedidoAbertoOnline() { return S.openOrders.find((x) => (x.method === 'infinitepay' || x.method === 'pix') && !x.clientPaid); }
function avisoDuplicado(o, method) {
  const novo = calcPedido(S.cart), ntxt = S.cart.map((i) => i.qty + '× ' + esc(i.name)).join(', ');
  modal(`<h2>Atenção: você já tem um pedido em aberto</h2>
    <div class="cmp"><div class="cmpb velho"><small>PEDIDO ANTERIOR (não pago)</small><div>${itemsText(o)}</div><b>${money(o.total)}</b></div>
    <div class="cmpb novo"><small>PEDIDO NOVO (no carrinho)</small><div>${ntxt}</div><b>${money(novo.totalC / 100)}</b></div></div>
    <p class="hint">Confira os valores: só um deles será cobrado, o que você escolher abaixo.</p>
    <div class="stack"><button class="btn ok" onclick="jaPagueiEContinuar('${o.id}','${method}')">✔ Esse anterior eu JÁ PAGUEI: avisar a loja e fazer o novo</button>
    <button class="btn" onclick="cancelarETrocar('${o.id}','${method}')">Cancelar o anterior e pagar o NOVO (${money(novo.totalC / 100)})</button>
    <button class="btn sec" onclick="continuar('${o.id}')">Pagar só o ANTERIOR (${money(o.total)})</button>
    <button class="btn sec" onclick="closeModal()">Voltar</button></div>`);
}
// O cliente pagou o pedido anterior mas não tocou em "Já paguei": avisa a loja (a gerência confere o comprovante) e libera o novo pedido
async function jaPagueiEContinuar(id, method) {
  let o; try { o = await getOrder(id); } catch (e) { return toast('Sem conexão. Tente de novo.'); }
  if (o && o.status === 'pending' && !o.clientPaid) {
    try { await Store.put('orders', { ...o, clientPaid: true, clientPaidAt: Date.now() }); } catch (e) { return toast('Não foi possível avisar. Tente de novo.'); }
  }
  await checkOpen(); closeModal(); openCart(); checkout(method);
}
async function cancelarETrocar(id, method) {
  if (!await ask('Cancelar o pedido anterior? Se você já pagou, não cancele: fale com o Matheus.')) return;
  await cancelOpen(id, true); openCart(); checkout(method);
}
function pixModal(x) {
  const o = typeof x === 'string' ? S.openOrders.find((y) => y.id === x) : x, st = Store.data.settings;
  if (!o) return;
  const code = pixPayload({ key: st.pixKey, name: st.pixName, city: st.pixCity, amount: o.total, txid: o.id });
  let qr = ''; try { const q = qrcode(0, 'M'); q.addData(code); q.make(); qr = q.createImgTag(5, 8); } catch (e) {}
  modal(`<h2>Pague com Pix</h2><p class="lead">Você está pagando: <b>${itemsText(o)}</b></p><div class="total"><span>Total deste Pix</span><b>${money(o.total)}</b></div><div class="qrwrap">${qr}</div>
    <div class="pix" id="pixcode">${code}</div>
    <button class="btn" onclick="navigator.clipboard.writeText(document.getElementById('pixcode').textContent).then(()=>toast('Pix copiado!'))">Copiar Pix copia e cola</button>
    <div class="ask"><p><b>Deu certo o pagamento?</b></p><div class="stack"><button class="btn ok" onclick="clientePagou('${o.id}')">Sim, já paguei</button><button class="btn sec" onclick="aindaNao()">Ainda não</button></div></div>
    <p class="hint">${o.encomenda ? '<b>Encomenda: só será feita depois da confirmação do pagamento.</b> ' : ''}Se ainda não pagou, o pedido fica em aberto: dá para pagar depois pelo aviso no topo do cardápio${o.encomenda ? '' : ' ou no balcão'}.</p>`);
}
function aindaNao() { closeModal(); render(); toast('Pedido ficou em aberto. Pague quando puder.'); }
async function clientePagou(id) {
  let o; try { o = await getOrder(id); } catch (e) { return toast('Sem conexão. Tente de novo.'); }
  const tira = () => { saveOpen(openIds().filter((x) => x !== id)); S.openOrders = S.openOrders.filter((x) => x.id !== id); };
  if (!o) { tira(); render(); return toast('Pedido não encontrado'); }
  if (o.status === 'cancelled') { tira(); render(); return modal('<h2>Pedido cancelado</h2><p>Esse pedido foi cancelado pelo Matheus. Se você pagou, fale com ele para resolver.</p><button class="btn" onclick="closeModal()">Ok</button>'); }
  if (o.status === 'paid') { tira(); render(); return modal(`<h2>${ICON.check} Já está pago</h2><p>O pedido de <b>${money(o.total)}</b> já foi baixado. Obrigado!</p><button class="btn" onclick="closeModal()">Ok</button>`); }
  if (!o.clientPaid) {
    o = { ...o, clientPaid: true, clientPaidAt: Date.now() };
    try { await Store.put('orders', o); } catch (e) { return toast('Não foi possível avisar. Tente de novo.'); }
  }
  S.openOrders = S.openOrders.map((x) => (x.id === id ? o : x)); render();
  modal(`<h2>${ICON.check} Obrigado!</h2><p>Pedido de <b>${money(o.total)}</b> anotado como <b>pago ${o.method === 'infinitepay' ? 'no cartão' : 'pelo Pix'}</b>. O Matheus ou a Luciana conferem o comprovante e dão a baixa.</p><button class="btn" onclick="closeModal()">Ok</button>`);
}

/* --- administrador --- */
// Abas do painel: no computador quebram em linhas (todas visíveis); no celular rolam para o lado, com sombra na ponta quando tem mais abas
function ajustaAbas() {
  const t = document.getElementById('admtabs'); if (!t) return;
  const on = t.querySelector('.on');
  if (on) t.scrollLeft = Math.max(0, on.offsetLeft - t.clientWidth / 2 + on.clientWidth / 2);
  const upd = () => { t.classList.toggle('mais', t.scrollLeft + t.clientWidth < t.scrollWidth - 6); t.classList.toggle('ini', t.scrollLeft > 6); };
  t.onscroll = upd; upd();
}
function renderAdmin() {
  const tabs = [['dia', 'Fechamento do dia'], ['rel', 'Relatórios'], ['res', 'Resultado'], ['vf', 'Venda por fora'], ['prazo', 'Pendentes'], ['enc', 'Encomendas'], ['anun', 'Anúncio'], ['aval', 'Avaliações'], ['cli', 'Clientes'], ...(ESTOQUE_ATIVO ? [['est', 'Estoque']] : []), ['cmp', 'Compras'], ['prod', 'Produtos'], ['cfg', 'Pix'], ['qr', 'QR do cardápio']];
  $('#app').innerHTML = `<div class="top"><div class="brand"><img src="icon-96.webp" alt="" class="mini" width="40" height="40"><div><span class="eyebrow">Painel de gestão</span><h1>${esc(S.user)}</h1></div></div><button class="ghost" onclick="logout()">Sair</button></div><div class="wrap">
    <div class="tabs adm" id="admtabs">${tabs.map(([k, t]) => `<button class="${S.tab === k ? 'on' : ''}" onclick="S.tab='${k}';render()">${t}</button>`).join('')}</div><div id="tab"></div></div>`;
  ajustaAbas();
  if (!tabs.some(([k]) => k === S.tab)) S.tab = 'dia';
  ({ dia: tabDia, rel: tabRel, res: tabRes, vf: tabVenda, prazo: tabPrazo, enc: tabEnc, anun: tabAnun, aval: tabAval, cli: tabCli, est: tabEst, cmp: tabCmp, prod: tabProd, cfg: tabCfg, qr: tabQr })[S.tab]();
}
function tabRel() {
  const r = S.range, now = Date.now();
  const from = r === 'all' ? 0 : r === '1' ? new Date().setHours(0, 0, 0, 0) : now - Number(r) * 86400000;
  const os = Store.data.orders.filter((o) => o.createdAt >= from && o.status !== 'cancelled');
  const paid = os.filter((o) => o.status === 'paid'), pend = os.filter((o) => o.status !== 'paid'), conf = pend.filter(aConferir);
  const sum = (a) => a.reduce((x, o) => x + o.total, 0);
  const byDay = {}; os.forEach((o) => { const d = byDay[dayKey(o.createdAt)] ||= { n: 0, paid: 0, pend: 0 }; d.n++; o.status === 'paid' ? (d.paid += o.total) : (d.pend += o.total); });
  const prods = {}; os.forEach((o) => o.items.forEach((i) => { const p = prods[i.name] ||= { q: 0, v: 0 }; p.q += i.qty; p.v += lineRev(i); }));
  const top = Object.entries(prods).sort((a, b) => b[1].q - a[1].q), max = top[0]?.[1].q || 1;
  $('#tab').innerHTML = `<div class="toolbar">${rangeSelect()}</div>
    <div class="cards"><div class="stat click" onclick="detail('vendido')"><span>Total vendido</span><b>${money(sum(os))}</b></div><div class="stat click" onclick="detail('recebido')"><span>Recebido</span><b class="c-ok">${money(sum(paid))}</b></div>
    <div class="stat click" onclick="detail('areceber')"><span>A receber</span><b class="c-warn">${money(sum(pend))}</b></div><div class="stat click" onclick="detail('conferir')"><span>Pix informado, a conferir</span><b class="c-info">${money(sum(conf))}</b><span>${conf.length} pedido(s)</span></div><div class="stat click" onclick="detail('pedidos')"><span>Pedidos</span><b>${os.length}</b></div></div>
    <div class="panel"><h3>Vendas por dia</h3><table><tr><th>Dia</th><th class="n">Pedidos</th><th class="n">Recebido</th><th class="n">A receber</th><th class="n">Total</th></tr>
    ${Object.entries(byDay).sort().reverse().map(([k, d]) => `<tr><td>${dayLabel(k)}</td><td class="n">${d.n}</td><td class="n">${money(d.paid)}</td><td class="n">${money(d.pend)}</td><td class="n"><b>${money(d.paid + d.pend)}</b></td></tr>`).join('') || '<tr><td colspan=5>Sem vendas no período</td></tr>'}</table></div>
    <div class="panel"><h3>Produtos mais vendidos</h3>${top.map(([n, p]) => `<div class="tp"><div class="row plain"><span>${esc(n)}</span><small>${p.q} un · ${money(p.v)}</small></div><div class="bar"><i style="width:${(p.q / max) * 100}%"></i></div></div>`).join('') || '<p class="empty">Sem dados</p>'}</div>`;
}
function tabPrazo() {
  const pend = Store.data.orders.filter((o) => o.status !== 'paid' && o.status !== 'cancelled').sort((a, b) => a.createdAt - b.createdAt);
  const conf = pend.filter(aConferir), by = {};
  // mesmo cliente, mesmos itens, em menos de 30 minutos: provável pedido duplicado (pagamento que falhou e foi refeito)
  const sig = (o) => nameKey(o.customer) + '|' + o.items.map((i) => i.productId + ':' + i.flavor + ':' + i.qty).sort().join(',');
  // compara com todos os pedidos não cancelados: o caso mais comum é o pendente que ficou para trás e o refeito que foi pago
  const vivos = Store.data.orders.filter((o) => o.status !== 'cancelled'), dup = new Map();
  pend.forEach((a) => { const b = vivos.find((x) => x.id !== a.id && sig(x) === sig(a) && Math.abs(x.createdAt - a.createdAt) < 30 * 60000); if (b) dup.set(a.id, b.status === 'paid'); });
  // quem já avisou que pagou aparece primeiro: é só conferir o comprovante e dar baixa
  pend.slice().sort((a, b) => Number(aConferir(b)) - Number(aConferir(a)) || a.createdAt - b.createdAt).forEach((o) => (by[o.customer] ||= []).push(o));
  const aviso = conf.length ? `<div class="panel conf"><b>${conf.length} pedido(s) com pagamento informado pelo cliente (Pix ou cartão) · ${money(conf.reduce((a, o) => a + o.total, 0))}</b><br><small>Confira no extrato ou no app da InfinitePay e clique em <b>Confirmar</b> para dar a baixa. Se o Pix não caiu, clique em <b>Não caiu</b>: o pedido volta a ficar em aberto para o cliente.</small></div>` : '';
  $('#tab').innerHTML = (pend.length ? '<div class="toolbar"><button class="btn sec sm" onclick="pendPdf()">📄 Exportar PDF dos pendentes</button></div>' : '') + aviso + (Object.keys(by).length ? Object.entries(by).map(([c, os]) => `<div class="panel"><div class="row plain"><h3>${esc(c)}</h3><b class="c-gold">${money(os.reduce((a, o) => a + o.total, 0))}</b></div>
    ${os.map((o) => `<div class="row ${aConferir(o) ? 'conf' : ''}"><div><small>${new Date(o.createdAt).toLocaleString('pt-BR')} <span class="tag ${aConferir(o) ? 'conf' : ''}">${ordLabel(o)}</span>${encTag(o)}${dup.has(o.id) ? ` <span class="tag dup">${dup.get(o.id) ? 'duplicado: já existe um igual pago' : 'possível duplicado'}</span>` : ''}</small><br>${o.items.map((i) => `${i.qty}× ${esc(i.name)}${i.flavor ? ` (${esc(i.flavor)})` : ''}`).join(', ')}${subConf(o)}</div>
    <div class="r"><b>${money(o.total)}</b><div class="acts col">${aConferir(o) ? `<button class="btn ok sm" onclick="markPaid('${o.id}')">${o.method === 'infinitepay' ? 'Confirmar cartão' : 'Confirmar Pix'}</button><button class="btn sec sm" onclick="naoCaiu('${o.id}')">Não caiu</button>` : `<button class="btn ok sm" onclick="markPaid('${o.id}')">Pago</button><button class="btn del sm" onclick="cancelOrd('${o.id}')">Cancelar</button>`}</div></div></div>`).join('')}
    <div class="pfoot">${temDup(os) ? `<button class="btn sec sm" onclick="limparDup('${esc(c).replace(/'/g, "\'")}')">Cancelar duplicados (manter 1)</button> ` : ''}<button class="btn sec sm" onclick="payAll('${esc(c).replace(/'/g, "\\'")}')">Receber tudo de ${esc(c)}</button></div></div>`).join('') : '<p class="empty">Nenhum pedido pendente.</p>');
}
// PDF dos pedidos pendentes de pagamento (página de impressão: no celular/computador, escolher "Salvar como PDF")
function pendPdf() {
  const pend = Store.data.orders.filter((o) => o.status !== 'paid' && o.status !== 'cancelled').sort((a, b) => a.createdAt - b.createdAt);
  if (!pend.length) return toast('Nenhum pedido pendente para exportar');
  const por = {}; pend.forEach((o) => (por[o.customer] ||= []).push(o));
  const soma = (l) => l.reduce((a, o) => a + o.total, 0), fone = (c) => Store.data.customers.find((x) => x.id === nameKey(c))?.phone || '';
  const conf = pend.filter(aConferir), encs = pend.filter((o) => o.encomenda);
  const ag = new Date(), agora = ag.toLocaleDateString('pt-BR') + ' às ' + ag.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const bloco = (c) => { const os = por[c];
    return `<section><div class="ch"><b>${esc(c)}</b>${fone(c) ? ` <span class="fn">${esc(fone(c))}</span>` : ''}<span class="sb">${os.length} pedido(s) · ${money(soma(os))}</span></div>
      <table><tr><th>Data</th><th>Itens</th><th>Situação</th><th class="n">Valor</th><th class="ck">Conf.</th></tr>
      ${os.map((o) => `<tr><td>${new Date(o.createdAt).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td><td>${itemsText(o)}${o.encomenda ? `<div class="en">Encomenda · retirada ${dayLabel(o.encomenda.data)}${o.encomenda.obs ? ' · ' + esc(o.encomenda.obs) : ''}${encVencida(o) ? ' · PRAZO PASSOU' : ''}</div>` : ''}</td><td>${esc(ordLabel(o))}</td><td class="n">${money(o.total)}</td><td class="ck"><i></i></td></tr>`).join('')}</table></section>`; };
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Pedidos pendentes ${dayKey(Date.now())}</title><style>
    @page{margin:12mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1d1a14;margin:0;font-size:12px}
    header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #b8923a;padding-bottom:10px;margin-bottom:12px}header img{width:64px;height:64px;border-radius:50%}
    h1{margin:0;font-size:20px}header small{display:block;color:#6b5f48;margin-top:3px}
    .res{display:flex;gap:10px;margin:0 0 14px;flex-wrap:wrap}.res div{flex:1;min-width:120px;border:1px solid #d8c9a0;border-radius:8px;padding:8px 10px}.res b{display:block;font-size:16px;margin-top:2px}.res span{color:#6b5f48;font-size:11px}
    section{margin:0 0 14px;break-inside:avoid}.ch{display:flex;align-items:baseline;gap:8px;background:#f4ecd8;border-left:4px solid #b8923a;padding:6px 8px;font-size:13px}.fn{color:#6b5f48;font-size:11px}.sb{margin-left:auto;font-weight:bold}
    table{width:100%;border-collapse:collapse}th,td{padding:5px 6px;border-bottom:1px solid #e3dcc8;text-align:left;vertical-align:top}th{font-size:10px;text-transform:uppercase;color:#6b5f48}
    td.n,th.n{text-align:right;white-space:nowrap}.ck{width:38px;text-align:center}.ck i{display:inline-block;width:13px;height:13px;border:1.5px solid #555;border-radius:3px}
    .en{color:#2b5aa8;font-size:11px;margin-top:2px}.tot{margin-top:6px;border-top:3px solid #b8923a;padding-top:8px;text-align:right;font-size:15px}
    footer{margin-top:10px;color:#6b5f48;font-size:10px}
  </style></head><body><header><img src="${new URL('logo.png', location.href).href}" alt=""><div><h1>Pedidos pendentes de pagamento</h1><small>L&amp;M Lanches · gerado em ${agora}${S.admin ? ' por ' + esc(S.user) : ''}</small></div></header>
    <div class="res"><div><span>Pedidos em aberto</span><b>${pend.length}</b></div><div><span>Valor total a receber</span><b>${money(soma(pend))}</b></div><div><span>Pix informado (conferir)</span><b>${conf.length} · ${money(soma(conf))}</b></div><div><span>Encomendas não pagas</span><b>${encs.length} · ${money(soma(encs))}</b></div></div>
    ${Object.keys(por).sort((a, b) => a.localeCompare(b)).map(bloco).join('')}
    <div class="tot">Total pendente: <b>${money(soma(pend))}</b></div>
    <footer>Pedidos cancelados e já pagos não entram. "Conf." é uma caixinha para marcar à mão o que você conferiu no extrato.</footer></body></html>`;
  const w = window.open('', '_blank');
  if (!w) return toast('O navegador bloqueou a janela. Permita pop-ups e tente de novo.');
  w.document.open(); w.document.write(html); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 700);
}
// Baixa final: registra quem conferiu e por onde o dinheiro entrou
const baixa = (o) => ({ ...o, status: 'paid', paidAt: Date.now(), paidBy: S.user, paidWith: o.paidWith || (o.method === 'pix' ? 'pix' : o.method === 'maquininha' ? 'maquininha' : o.method === 'infinitepay' ? 'infinitepay' : '') });
// Pedidos pendentes idênticos (mesmo cliente, mesmos itens e valor)
const grupoDup = (os) => { const g = {}; os.filter((o) => o.status === 'pending').forEach((o) => (g[sigItens(o.items) + '|' + o.total] ||= []).push(o)); return Object.values(g).filter((l) => l.length > 1); };
const temDup = (os) => grupoDup(os).length > 0;
async function limparDup(c) {
  const grupos = grupoDup(Store.data.orders.filter((o) => o.customer === c)), extra = grupos.reduce((a, l) => a + l.length - 1, 0);
  if (!extra) return toast('Nenhum duplicado');
  if (!await ask('Cancelar ' + extra + ' pedido(s) duplicado(s) de ' + c + '? Em cada grupo fica 1 pedido (o que o cliente avisou que pagou) e as unidades dos outros voltam ao estoque.')) return;
  let n = 0;
  for (const l of grupos) {
    const ord = l.slice().sort((a, b) => Number(!!b.clientPaid) - Number(!!a.clientPaid) || (a.clientPaidAt || 1e15) - (b.clientPaidAt || 1e15) || a.createdAt - b.createdAt);
    for (const o of ord.slice(1)) { try { await Store.cancelOrder(o, 'duplicado'); n++; } catch (e) {} }
  }
  render(); toast(n + ' duplicado(s) cancelado(s)');
}
async function markPaid(id) { const o = Store.data.orders.find((x) => x.id === id); await Store.put('orders', baixa(o)); toast(aConferir(o) ? 'Pix conferido e pedido baixado' : 'Marcado como pago'); }
async function payAll(c) { if (!await ask(`Marcar tudo de ${c} como pago?`)) return; for (const o of Store.data.orders.filter((x) => x.customer === c && x.status !== 'paid' && x.status !== 'cancelled')) await Store.put('orders', baixa(o)); }
async function naoCaiu(id) {
  const o = Store.data.orders.find((x) => x.id === id);
  if (!await ask(`O Pix de ${o.customer} (${money(o.total)}) não apareceu no extrato? O pedido volta a ficar em aberto para o cliente.`)) return;
  await Store.put('orders', { ...o, clientPaid: false, naoCaiuEm: Date.now(), naoCaiuPor: S.user }); toast('Pedido voltou para em aberto');
}

function tabProd() {
  const linha = (p) => `<div class="panel row">
    <div class="pline">${p.photo ? `<img src="${p.photo}" class="thumb" alt="">` : `<div class="thumb ph">${ICON.dish}</div>`}<div><b>${esc(p.name)}</b> ${p.novo ? '<span class="tag nov">Novidade</span>' : ''} ${p.promo ? '<span class="tag promo">Promoção</span>' : ''} ${p.active === false ? '<span class="tag">pausado</span>' : ''}${p.desc ? `<br><small>${esc(p.desc)}</small>` : ''}<br><span class="c-gold">${money(p.price)}</span>${isTracked(p) ? `<small> · estoque ${availableTotal(p)}</small>` : ''}${p.flavors?.length ? `<br><small>${esc(p.flavors.join(', '))}</small>` : ''}</div></div>
    <div class="acts col"><button class="btn sm ${p.active === false ? 'ok' : 'sec'}" onclick="toggleProd('${p.id}')">${p.active === false ? 'Ativar' : 'Pausar'}</button><button class="btn sec sm" onclick="togglePromo('${p.id}')">${p.promo ? 'Tirar promoção' : 'Marcar promoção'}</button><button class="btn sec sm" onclick="toggleNovo('${p.id}')">${p.novo ? 'Tirar destaque' : 'Marcar novidade'}</button><button class="btn sec sm" onclick="editProd('${p.id}')">Editar</button></div></div>`;
  $('#tab').innerHTML = `<div class="toolbar"><button class="btn" onclick="editProd()">+ Novo produto</button></div>${groupCats(Store.data.products).map(([c, ps]) => `<h3 class="cath">${esc(c)} <small>(${ps.length})</small></h3>${ps.map(linha).join('')}`).join('') || '<p class="empty">Nenhum produto ainda.</p>'}`;
}
async function toggleProd(id) {
  const p = Store.data.products.find((x) => x.id === id);
  await Store.put('products', { ...p, active: p.active === false });
  toast(p.active === false ? 'Produto ativado' : 'Produto pausado');
}
async function togglePromo(id) {
  const p = Store.data.products.find((x) => x.id === id);
  await Store.put('products', { ...p, promo: !p.promo, leve2: p.promo ? false : p.leve2 });
  toast(p.promo ? 'Promoção encerrada' : 'Marcado como promoção');
}
async function toggleNovo(id) {
  const p = Store.data.products.find((x) => x.id === id);
  await Store.put('products', { ...p, novo: !p.novo });
  toast(p.novo ? 'Destaque de novidade removido' : 'Marcado como novidade');
}
let editPhoto = '';
function editProd(id) {
  const p = Store.data.products.find((x) => x.id === id) || { name: '', price: '', cost: '', flavors: [], photo: '', active: true, track: true, cat: '', novo: false, promo: false, leve2: false, oldPrice: 0 };
  editPhoto = p.photo || '';
  const cat = (p.cat || '').trim();
  modal(`<h2>${id ? 'Editar' : 'Novo'} produto</h2>
    <label class="lbl" for="pn">Nome</label><input id="pn" placeholder="Ex.: Filé ao molho madeira" value="${esc(p.name)}">
    <label class="lbl" for="pdesc">Descrição (opcional)</label><input id="pdesc" placeholder="Ex.: 1 pizza média + 1 Coca-Cola lata" value="${esc(p.desc || '')}">
    <label class="lbl" for="pcat">Categoria</label>
    <div class="catpick" id="catpick">${allCats().map((c) => `<button type="button" class="${c === cat ? 'on' : ''}" onclick="setCat(this)">${esc(c)}</button>`).join('')}</div>
    <input id="pcat" list="cats" placeholder="Ou digite uma nova categoria" value="${esc(cat)}" autocomplete="off" oninput="syncCat(this.value)"><datalist id="cats">${allCats().map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
    <div class="two"><div><label class="lbl" for="pp">Venda (R$)</label><input id="pp" type="number" step="0.01" min="0" placeholder="0,00" value="${p.price}"></div>
    <div><label class="lbl" for="pc">Custo unitário (R$)</label><input id="pc" type="number" step="0.01" min="0" placeholder="Quanto custa fazer 1" value="${p.cost || ''}"></div></div>
    <label class="lbl" for="pf">Sabores</label><input id="pf" placeholder="Separados por vírgula (deixe vazio se não tiver)" value="${esc((p.flavors || []).join(', '))}">
    <label class="lbl" for="pimg">Foto</label><div class="photo"><input id="pimg" type="file" accept="image/*"><img id="prev" src="${editPhoto}" alt="" style="${editPhoto ? '' : 'display:none'}"></div>
    <label class="chk" ${ESTOQUE_ATIVO ? '' : 'style="display:none"'}><input type="checkbox" id="pt" ${p.track === true ? 'checked' : ''}><span>Controlar estoque<small>Só vende o que foi lançado como produção</small></span></label>
    <label class="chk"><input type="checkbox" id="pprom" ${p.promo ? 'checked' : ''}><span>Promoção<small>Destaca no cardápio e avisa o cliente quando ele entra</small></span></label>
    <label class="chk"><input type="checkbox" id="pl2" ${p.leve2 ? 'checked' : ''}><span>Leve 2: 2ª unidade pela metade<small>A cada 2 unidades, a segunda sai com 50% de desconto, direto no total (sabores se somam)</small></span></label>
    <div class="two"><div><label class="lbl" for="pold">Preço antigo (opcional)</label><input id="pold" type="number" step="0.01" min="0" placeholder="Aparece riscado" value="${p.oldPrice || ''}"></div><div></div></div>
    <label class="chk"><input type="checkbox" id="pnov" ${p.novo ? 'checked' : ''}><span>Novidade<small>Destaca o produto com o selo "Novidade" no cardápio</small></span></label>
    <label class="chk"><input type="checkbox" id="pa" ${p.active !== false ? 'checked' : ''}><span>Ativo<small>Desmarque para pausar no cardápio</small></span></label>
    <div class="stack"><button class="btn" onclick="saveProd('${id || ''}')">Salvar</button>${id ? `<button class="btn del" onclick="delProd('${id}')">Excluir</button>` : ''}</div>`);
  $('#pimg').onchange = async (e) => { const f = e.target.files[0]; if (!f) return; editPhoto = await shrink(f); $('#prev').src = editPhoto; $('#prev').style.display = ''; };
}
// Botões de categoria do formulário: só preenchem o campo #pcat (que continua sendo o que é salvo)
function setCat(b) { $('#pcat').value = b.textContent; syncCat(b.textContent); if ([CAT_COMBO, CAT_ENC].includes(b.textContent)) $('#pt').checked = false; } // combo e encomenda não têm estoque próprio
function syncCat(v) { document.querySelectorAll('#catpick button').forEach((b) => b.classList.toggle('on', b.textContent === String(v).trim())); }
function shrink(file, max = 320) {
  return new Promise((res) => { const img = new Image(); img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)); const c = document.createElement('canvas'); c.width = img.width * k; c.height = img.height * k; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.72)); }; img.src = URL.createObjectURL(file); });
}
async function saveProd(id) {
  const name = $('#pn').value.trim(), price = parseFloat($('#pp').value);
  if (!name || isNaN(price)) return toast('Informe nome e valor');
  await Store.put('products', { id: id || uid(), name, price, flavors: $('#pf').value.split(',').map((s) => s.trim()).filter(Boolean), photo: editPhoto, active: $('#pa').checked, cost: parseFloat($('#pc').value) || 0, desc: $('#pdesc').value.trim(), track: $('#pt').checked, novo: $('#pnov').checked, promo: $('#pprom').checked || $('#pl2').checked, leve2: $('#pl2').checked, oldPrice: parseFloat($('#pold').value) || 0, cat: $('#pcat').value.trim().replace(/\s+/g, ' ') || 'Outros' });
  closeModal(); render(); toast('Produto salvo');
}
async function delProd(id) { if (!await ask('Excluir este produto?')) return; await Store.remove('products', id); closeModal(); render(); }

/* --- Fechamento do dia: produção diária, vendas, recebido, pendências e dicas (cálculo em relatorio.js) --- */
const diaDados = (completo) => ({ orders: completo ? (Store.raw.orders || Store.data.orders) : Store.data.orders, products: Store.data.products, stockLog: Store.data.stockLog, purchases: completo ? (Store.raw.purchases || Store.data.purchases) : Store.data.purchases, reviews: Store.data.reviews, customers: Store.data.customers, resetAt: Store.data.settings.resetAt });
const diaSel = () => S.diaDk || RelDia.hoje();
const diaRel = () => RelDia.calcular(diaDados(), diaSel(), Date.now());
const slugFl = (f) => (f ? String(f).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-') : '_');
function diaMover(n) { S.diaDk = n === 0 ? RelDia.hoje() : RelDia.addDias(diaSel(), n); render(); }
function tabDia() {
  const rel = diaRel(), v = rel.vendas, p = rel.producao, pe = rel.pendencias, rc = rel.recebido, ehHoje = rel.data === RelDia.hoje();
  const card = (t, val, sub, cls) => `<div class="stat"><span>${t}</span><b${cls ? ` class="${cls}"` : ''}>${val}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
  const linhasProd = p.rows.filter((r) => r.produzido || r.vendido);
  $('#tab').innerHTML = `<div class="diaNav"><button class="btn sec sm" onclick="diaMover(-1)">←</button><div><b>${esc(rel.diaSemana)}, ${RelDia.dmy(rel.data)}</b>${ehHoje ? '' : ' <a href="#" onclick="diaMover(0);return false">ir para hoje</a>'}</div><button class="btn sec sm" onclick="diaMover(1)" ${ehHoje ? 'disabled' : ''}>→</button></div>
    <div class="toolbar tbdia"><button class="btn" onclick="prodDiaNova()">+ Lançar produção do dia</button><button class="btn sec sm" onclick="diaPdf()">📄 PDF</button><button class="btn sec sm" onclick="diaCopiar()">📋 Copiar resumo</button><button class="btn sec sm" onclick="histPdf()">📚 Desde o início</button></div>
    <div class="cards">${card('Produzido', p.lancada ? p.unidades + ' un' : 'não lançado', p.lancada ? '' : 'toque em Lançar produção')}${card('Valor se vender tudo', money(p.valorSeVenderTudo), 'produção × preço')}
      ${card('Vendido no dia', money(v.vendido), v.pedidos + ' pedido(s) · ticket ' + money(v.ticketMedio))}${card('Recebido hoje', money(rc.total), rc.pedidos + ' baixa(s)', 'c-ok')}
      ${card('Pendente de pagamento', money(pe.total), pe.pedidos + ' pedido(s) em aberto', 'c-warn')}${card('Lucro estimado', v.lucroEstimado == null ? '—' : money(v.lucroEstimado), v.lucroEstimado == null ? 'cadastre os custos' : v.itensSemCusto ? 'faltam custos de alguns itens' : 'vendas − custo')}</div>
    ${linhasProd.length ? `<div class="panel"><h3>Produção × vendas</h3><table><tr><th>Produto</th><th class="n">Prod.</th><th class="n">Vend.</th><th class="n">Sobra</th><th class="n">Receita</th></tr>${linhasProd.map((r) => `<tr><td>${itemName(r.nome, r.flavor)}</td><td class="n">${r.produzido}</td><td class="n">${r.vendido}</td><td class="n ${r.sobra < 0 ? 'low' : ''}">${r.sobra}</td><td class="n">${money(r.receita)}</td></tr>`).join('')}</table><p class="hint">Sobra = produzido − vendido. Vendas por fora só entram se lançadas em "Venda por fora".</p></div>` : ''}
    ${Object.keys(rc.porForma).length ? `<div class="panel"><h3>Recebido por forma</h3>${Object.entries(rc.porForma).map(([k, x]) => `<div class="row plain"><span>${esc(k)}</span><b>${money(x)}</b></div>`).join('')}</div>` : ''}
    <div class="panel"><h3>Pendentes de pagamento</h3>${pe.pedidos ? `<p class="lead" style="margin:0 0 8px">${money(pe.total)} em ${pe.pedidos} pedido(s)${pe.informados ? ` · <b>${pe.informados}</b> com pagamento informado, esperando conferência` : ''}.</p>${pe.clientes.slice(0, 6).map((c) => `<div class="row plain"><span>${esc(c.cliente)}<br><small>${c.pedidos} pedido(s) · mais antigo ${c.maisAntigoDias} dia(s)</small></span><b>${money(c.total)}</b></div>`).join('')}<button class="btn sec sm" onclick="S.tab='prazo';render()">Abrir Pendentes</button>` : '<p class="empty">Nenhum pedido pendente.</p>'}</div>
    <div class="panel"><h3>Dicas do especialista</h3>${rel.dicas.map((d) => `<div class="dica ${d.nivel}">${{ alerta: '⚠️', dica: '💡', ok: '✅' }[d.nivel]} ${esc(d.texto)}</div>`).join('') || '<p class="empty">Sem dicas por enquanto.</p>'}</div>`;
}
// Produção do dia: um número por produto/sabor (o total do dia). Salvar de novo corrige o valor, não soma.
function prodDiaNova() {
  const dk = diaSel(), rel = diaRel(), atual = {}; rel.producao.rows.forEach((r) => (atual[r.productId + '|' + r.flavor] = r.produzido));
  const itens = Store.data.products.filter((p) => p.active !== false).sort((a, b) => catOrder(catOf(a)) - catOrder(catOf(b)) || a.name.localeCompare(b.name)).flatMap((p) => (p.flavors?.length ? p.flavors : ['']).map((f) => ({ p, f })));
  if (!itens.length) return toast('Cadastre produtos primeiro');
  S.prodItens = itens;
  modal(`<h2>Produção de ${esc(RelDia.dmy(dk))}</h2><p class="lead"><small>Digite o <b>total produzido no dia</b> de cada item. Se produzir mais depois, volte e corrija o total. Deixe em branco o que não produziu.</small></p>
    ${itens.map((it, i) => `<div class="row"><span>${itemName(it.p.name, it.f)}<br><small>${money(it.p.price)}</small></span><input class="pq qin" data-i="${i}" type="number" min="0" step="1" inputmode="numeric" placeholder="0" value="${atual[it.p.id + '|' + it.f] || ''}" style="width:90px;margin:0"></div>`).join('')}
    <div class="stack"><button class="btn" onclick="salvarProdDia()">Salvar produção</button><button class="btn sec" onclick="closeModal()">Cancelar</button></div>`);
}
async function salvarProdDia() {
  const dk = diaSel(), itens = S.prodItens || [], velhos = Store.data.stockLog.filter((l) => l.type === 'producao' && l.date === dk);
  const ins = [...document.querySelectorAll('.pq')], bt = document.querySelector('.modal .btn:not(.sec)');
  if (bt) { bt.disabled = true; bt.textContent = 'Salvando…'; }
  try {
    for (const el of ins) {
      const it = itens[Number(el.dataset.i)], q = Math.max(0, Math.floor(Number(el.value) || 0)), id = `prod-${dk}-${it.p.id}-${slugFl(it.f)}`;
      const antigos = velhos.filter((l) => l.productId === it.p.id && (l.flavor || '') === it.f);
      const soma = antigos.reduce((a, l) => a + Number(l.qty || 0), 0);
      if ((q === 0 && !antigos.length) || (antigos.length === 1 && antigos[0].id === id && Number(antigos[0].qty) === q)) continue; // nada mudou
      for (const l of antigos) if (l.id !== id) await Store.remove('stockLog', l.id); // tira lançamentos antigos do mesmo dia para não somar duas vezes
      if (q > 0) await Store.put('stockLog', { id, date: dk, productId: it.p.id, productName: it.p.name, flavor: it.f, type: 'producao', qty: q, createdAt: antigos.find((l) => l.id === id)?.createdAt || Date.now(), dia: true });
      else if (antigos.some((l) => l.id === id)) await Store.remove('stockLog', id);
    }
  } catch (e) { if (bt) { bt.disabled = false; bt.textContent = 'Salvar produção'; } return toast('Não foi possível salvar. Tente de novo.'); }
  closeModal(); render(); toast('Produção salva');
}
function diaPdf() {
  const rel = diaRel(), html = RelDia.html(rel, { logoUrl: new URL('logo-320.webp', location.href).href });
  const w = window.open('', '_blank');
  if (!w) return toast('O navegador bloqueou a janela. Permita pop-ups e tente de novo.');
  w.document.open(); w.document.write(html); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 700);
}
function histPdf() {
  const rel = RelDia.periodo(diaDados(true), null, null, Date.now()), html = RelDia.htmlPeriodo(rel, { logoUrl: new URL('logo-320.webp', location.href).href });
  const w = window.open('', '_blank');
  if (!w) return toast('O navegador bloqueou a janela. Permita pop-ups e tente de novo.');
  w.document.open(); w.document.write(html); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 700);
}
function diaCopiar() { navigator.clipboard.writeText(RelDia.texto(diaRel())).then(() => toast('Resumo copiado! Cole no WhatsApp.'), () => toast('Não foi possível copiar.')); }

/* --- gestão: estoque, compras e resultado --- */
const rangeFrom = () => (S.range === 'all' ? 0 : S.range === '1' ? new Date().setHours(0, 0, 0, 0) : Date.now() - Number(S.range) * 86400000);
const rangeSelect = () => `<select onchange="S.range=this.value;render()">${[['1', 'Hoje'], ['7', 'Últimos 7 dias'], ['30', 'Últimos 30 dias'], ['all', 'Tudo']].map(([v, t]) => `<option value="${v}" ${S.range === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
const today = () => dayKey(Date.now());
const itemName = (name, flavor) => esc(name) + (flavor ? ` <small>(${esc(flavor)})</small>` : '');
const LOG_TIPO = { producao: 'Produção', perda: 'Perda', contagem: 'Contagem' };
const logEntry = (it, type, qty, date, note) => ({ id: uid(), date, productId: it.p.id, productName: it.p.name, flavor: it.flavor, type, qty, note: note || '', createdAt: Date.now() });
const stockMsg = (e) => String(e.message).replace('ESTOQUE:', '');

function tabEst() {
  if (!ESTOQUE_ATIVO) { $('#tab').innerHTML = '<div class="panel"><h3>Controle de estoque pausado</h3><p class="lead">As vendas não descontam mais o estoque, e o cliente compra mesmo que o produto não esteja lançado. Os dados antigos ficaram guardados.</p><p class="hint">Quando quiserem voltar a controlar (de preferência com todas as vendas passando pelo sistema), é só pedir: faremos um inventário e o controle volta a funcionar.</p></div>'; return; }
  const items = stockItems(), log = Store.data.stockLog.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, 20);
  $('#tab').innerHTML = `<div class="toolbar"><button class="btn" onclick="prodDia()">+ Lançar produção do dia</button><button class="btn sec" onclick="adjStock()">Perda / contagem</button></div>
    ${items.length ? projecao(items) : ''}
    ${items.length ? `<div class="panel"><h3>Estoque atual</h3><table><tr><th>Item</th><th class="n">Qtd</th><th class="n">Custo un.</th><th class="n">Valor</th></tr>
    ${items.map((it) => `<tr><td>${itemName(it.p.name, it.flavor)}</td><td class="n ${it.qty <= 0 ? 'low' : it.qty <= 5 ? 'warn' : ''}"><b>${it.qty}</b>${it.qty < 0 ? `<br><small>faltou ${-it.qty}</small>` : ''}</td><td class="n">${it.p.cost ? money(it.p.cost) : '—'}</td><td class="n">${it.p.cost ? money(Math.max(0, it.qty) * it.p.cost) : '—'}</td></tr>`).join('')}</table></div>`
      : '<div class="panel"><p class="lead" style="margin:0">Nenhum produto com estoque controlado. Em <b>Produtos → Editar</b>, marque "Controlar estoque".</p></div>'}
    <div class="panel"><h3>Últimos lançamentos</h3><table><tr><th>Data</th><th>Item</th><th>Tipo</th><th class="n">Qtd</th></tr>
    ${log.map((l) => `<tr><td>${dayLabel(l.date)}</td><td>${itemName(l.productName, l.flavor)}</td><td>${LOG_TIPO[l.type] || l.type}</td><td class="n">${l.qty > 0 ? '+' : ''}${l.qty}</td></tr>`).join('') || '<tr><td colspan=4>Nenhum lançamento ainda</td></tr>'}</table></div>`;
}
const encTag = (o) => (o.encomenda ? ` <span class="tag enc">Encomenda ${dayLabel(o.encomenda.data)}${o.encomenda.hora ? ' ' + esc(o.encomenda.hora) : ''}</span>` : '');
async function cancelarVencidas() {
  const lista = Store.data.orders.filter((o) => encVencida(o) && !o.clientPaid);
  if (!lista.length) return toast('Nenhuma vencida para cancelar');
  if (!await ask('Cancelar ' + lista.length + ' encomenda(s) vencida(s) sem pagamento? O estoque delas volta. As que o cliente avisou que pagou não são canceladas.')) return;
  let n = 0; for (const o of lista) { try { await Store.cancelOrder(o, 'encomenda-vencida'); n++; } catch (e) {} }
  render(); toast(n + ' encomenda(s) cancelada(s)');
}
function tabEnc() {
  const hoje = today(), os = Store.data.orders.filter((o) => o.encomenda && o.status !== 'cancelled'), chave = (o) => o.encomenda.data + ' ' + String(o.createdAt).padStart(15, '0');
  const pagas = os.filter((o) => o.status === 'paid'), espera = os.filter((o) => o.status !== 'paid').sort((a, b) => chave(a).localeCompare(chave(b)));
  const prox = pagas.filter((o) => o.encomenda.data >= hoje).sort((a, b) => chave(a).localeCompare(chave(b))), pass = pagas.filter((o) => o.encomenda.data < hoje).sort((a, b) => chave(b).localeCompare(chave(a))).slice(0, 15);
  const venc = espera.filter((o) => encVencida(o) && !o.clientPaid); // vencidas e sem aviso de pagamento (as com aviso ficam para conferir o Pix)
  const fone = (o) => Store.data.customers.find((c) => c.id === nameKey(o.customer))?.phone || '';
  const row = (o) => `<div class="panel"><div class="row plain"><div><b class="c-gold">Retirada em ${dayLabel(o.encomenda.data)}${o.encomenda.hora ? ' às ' + esc(o.encomenda.hora) : ''}</b><br><b>${esc(o.customer)}</b>${fone(o) ? ` <small>· ${esc(fone(o))}</small>` : ''}<br>${itemsText(o)}${o.encomenda.obs ? `<br><small>Obs.: ${esc(o.encomenda.obs)}</small>` : ''}<br><span class="tag ${aConferir(o) ? 'conf' : ''}">${ordLabel(o)}</span>${encVencida(o) ? ' <span class="tag dup">Prazo passou: sem pagamento não vale</span>' : ''}</div>
    <div class="r"><b>${money(o.total)}</b>${o.status !== 'paid' ? `<div class="acts col"><button class="btn ok sm" onclick="markPaid('${o.id}')">${aConferir(o) ? (o.method === 'infinitepay' ? 'Confirmar cartão' : 'Confirmar Pix') : 'Pago'}</button><button class="btn del sm" onclick="cancelOrd('${o.id}')">Cancelar</button></div>` : ''}</div></div></div>`;
  $('#tab').innerHTML = `<h3 class="cath">Para fazer · pagas <small>(${prox.length})</small></h3>${prox.map(row).join('') || '<p class="empty">Nenhuma encomenda paga para fazer.</p>'}
    ${espera.length ? `<h3 class="cath">Aguardando pagamento · não fazer ainda <small>(${espera.length})</small></h3><p class="hint">Encomenda só vale depois de paga. Estas ainda não valem.</p>${venc.length ? `<button class="btn sec sm" onclick="cancelarVencidas()">Cancelar ${venc.length} vencida(s) sem pagamento</button>` : ''}${espera.map(row).join('')}` : ''}
    ${pass.length ? `<h3 class="cath">Anteriores</h3>${pass.map(row).join('')}` : ''}`;
}

/* Anúncio do dia: monta a mensagem do cardápio para mandar no grupo (WhatsApp) */
const anunProdutos = () => Store.data.products.filter((p) => p.active !== false);
const anunMarcado = (p) => (S.anun.sel[p.id] === undefined ? !isEnc(p) : S.anun.sel[p.id]); // encomenda não entra por padrão
function anunTexto() {
  const d = S.anun.date || dayKey(Date.now() + 86400000), dt = new Date(d + 'T12:00:00');
  const dia = dt.toLocaleDateString('pt-BR', { weekday: 'long' }), url = location.origin + location.pathname;
  const grupos = groupCats(anunProdutos().filter(anunMarcado));
  const L = ['🍔 *L&M Lanches*', `📅 *Cardápio de ${dia}, ${dayLabel(d)}*`];
  if (S.anun.recado.trim()) L.push('', S.anun.recado.trim());
  grupos.forEach(([c, ps]) => {
    L.push('', `*${c.toUpperCase()}*`);
    ps.forEach((p) => {
      L.push(`${p.promo ? '🔥' : p.novo ? '✨' : '•'} *${p.name}* — ${p.promo && p.oldPrice > p.price ? `~${money(p.oldPrice)}~ ` : ''}${money(p.price)}${p.leve2 ? ' _(o 2º sai pela metade!)_' : p.promo ? ' _(promoção!)_' : p.novo ? ' _(novidade!)_' : ''}`);
      if (p.desc) L.push(`   ${p.desc}`);
      if (p.flavors?.length) L.push(`   Sabores: ${p.flavors.join(', ')}`);
    });
    if (c === CAT_ENC) L.push('_Sob encomenda: peça com antecedência e pague para garantir._');
  });
  L.push('', `📅 Encomendas para outro dia: peça até as ${ENC_LIMITE_HORA}h do dia anterior.`, '', '🛒 Peça pelo link:', url, 'Pagamento por Pix ou cartão.');
  return L.join('\n');
}
function anunAtualiza() { const t = $('#anutxt'); if (t) t.value = anunTexto(); }
function tabAnun() {
  S.anun ||= { date: dayKey(Date.now() + 86400000), recado: '', sel: {} };
  const grupos = groupCats(anunProdutos());
  $('#tab').innerHTML = `<div class="panel"><h3>Anúncio do cardápio</h3>
    <p class="hint">Marque o que vai ter, confira a mensagem e envie no grupo. Você pode editar o texto antes de enviar.</p>
    <label class="lbl" for="adate">Dia do cardápio</label><input id="adate" type="date" value="${S.anun.date}" onchange="S.anun.date=this.value;anunAtualiza()">
    <label class="lbl" for="arec">Recado (opcional)</label><input id="arec" placeholder="Ex.: Pedidos até as 18h de hoje" value="${esc(S.anun.recado)}" oninput="S.anun.recado=this.value;anunAtualiza()">
    ${grupos.map(([c, ps]) => `<h3 class="cath">${esc(c)}</h3>${ps.map((p) => `<label class="chk"><input type="checkbox" ${anunMarcado(p) ? 'checked' : ''} onchange="S.anun.sel['${p.id}']=this.checked;anunAtualiza()"><span>${esc(p.name)}<small>${money(p.price)}</small></span></label>`).join('')}`).join('') || '<p class="empty">Nenhum produto ativo.</p>'}
  </div>
  <div class="panel"><h3>Mensagem</h3><textarea id="anutxt" rows="14" style="width:100%;font:inherit"></textarea>
    <div class="stack"><button class="btn" onclick="anunCopiar()">Copiar mensagem</button><button class="btn sec" onclick="anunZap()">Abrir no WhatsApp</button><button class="btn sec" onclick="anunPdf()">Exportar em PDF</button><button class="btn sec" onclick="flyerPromo()">Flyer das promoções (imagem)</button></div></div>`;
  anunAtualiza();
}
// PDF: abre uma página limpa de cardápio e chama a impressão do aparelho (escolher "Salvar como PDF")
function anunPdf() {
  const d = S.anun.date || dayKey(Date.now() + 86400000), dt = new Date(d + 'T12:00:00');
  const dia = dt.toLocaleDateString('pt-BR', { weekday: 'long' }), base = location.origin + location.pathname;
  const grupos = groupCats(anunProdutos().filter(anunMarcado));
  if (!grupos.length) return toast('Marque ao menos um produto');
  let qr = ''; try { const q = qrcode(0, 'M'); q.addData(base); q.make(); qr = q.createImgTag(4, 0); } catch (e) {}
  const item = (p) => `<div class="it">${p.photo ? `<img src="${p.photo}" alt="">` : ''}<div class="tx"><b>${esc(p.name)}</b>${p.novo ? ' <span class="nv">NOVIDADE</span>' : ''}
    ${p.desc ? `<div class="ds">${esc(p.desc)}</div>` : ''}${p.flavors?.length ? `<div class="ds">Sabores: ${esc(p.flavors.join(', '))}</div>` : ''}</div><div class="pr">${money(p.price)}</div></div>`;
  const html = `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Cardapio ${dayLabel(d).replace(/\//g, '-')}</title><style>
    @page{margin:14mm}*{box-sizing:border-box}body{font-family:Georgia,'Times New Roman',serif;color:#1d1a14;margin:0}
    header{text-align:center;border-bottom:3px solid #b8923a;padding-bottom:12px;margin-bottom:14px}header img{width:110px;height:110px;border-radius:50%}
    h1{margin:6px 0 0;font-size:26px}h1 small{display:block;font-size:15px;font-weight:normal;color:#6b5f48;text-transform:capitalize}
    .rec{text-align:center;font-style:italic;margin:0 0 14px}h2{font-size:17px;letter-spacing:.12em;text-transform:uppercase;color:#8a6a1c;border-bottom:1px solid #d8c9a0;padding-bottom:3px;margin:18px 0 8px}
    .it{display:flex;gap:12px;align-items:center;padding:7px 0;border-bottom:1px dotted #d8d2c2;break-inside:avoid}.it img{width:62px;height:62px;object-fit:cover;border-radius:8px}
    .tx{flex:1}.tx b{font-size:16px}.ds{font-size:12.5px;color:#5a5445;margin-top:1px}.pr{font-weight:bold;font-size:16px;white-space:nowrap}
    .nv{background:#b8923a;color:#fff;font-size:10px;letter-spacing:.08em;padding:2px 7px;border-radius:9px;vertical-align:middle}
    footer{margin-top:22px;text-align:center;border-top:3px solid #b8923a;padding-top:12px;font-size:13px;break-inside:avoid}footer img{width:96px;height:96px}
  </style></head><body><header><img src="${new URL('logo.png', base).href}" alt=""><h1>Cardápio<small>${esc(dia)}, ${dayLabel(d)}</small></h1></header>
    ${S.anun.recado.trim() ? `<p class="rec">${esc(S.anun.recado.trim())}</p>` : ''}
    ${grupos.map(([c, ps]) => `<h2>${esc(c)}</h2>${c === CAT_ENC ? '<div class="ds">Sob encomenda: peça com antecedência e pague para garantir.</div>' : ''}${ps.map(item).join('')}`).join('')}
    <footer>${qr}<div>Peça pelo link: <b>${esc(base)}</b></div><div>Pagamento por Pix ou cartão.</div><div>Encomendas para outro dia: peça até as ${ENC_LIMITE_HORA}h do dia anterior.</div></footer></body></html>`;
  const w = window.open('', '_blank');
  if (!w) return toast('O navegador bloqueou a janela. Permita pop-ups e tente de novo.');
  w.document.open(); w.document.write(html); w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (e) {} }, 700);
}
/* Flyer das promoções: desenha uma imagem (PNG) para mandar no grupo */
const flyerImg = (src) => new Promise((res) => { if (!src) return res(null); const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
function rrect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function fit(c, txt, maxW) { const w = c.measureText(txt).width; if (w <= maxW) return txt; let t = txt; while (t.length > 1 && c.measureText(t + '…').width > maxW) t = t.slice(0, -1); return t + '…'; }
async function flyerPromo() {
  const ps = Store.data.products.filter((p) => p.promo && p.active !== false).sort((a, b) => a.name.localeCompare(b.name));
  if (!ps.length) return toast('Marque ao menos um produto como promoção');
  try { await Promise.all([document.fonts.load('700 60px "Cormorant Garamond"'), document.fonts.load('600 30px Jost')]); } catch (e) {}
  const W = 1080, rowH = 200, gap = 22, headH = 560, footH = 380, H = headH + ps.length * (rowH + gap) + footH;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const c = cv.getContext('2d');
  const SERIF = '"Cormorant Garamond", Georgia, serif', SANS = 'Jost, Arial, sans-serif';
  const g = c.createLinearGradient(0, 0, 0, H); g.addColorStop(0, '#1b140a'); g.addColorStop(1, '#0b0a08'); c.fillStyle = g; c.fillRect(0, 0, W, H);
  const rg = c.createRadialGradient(W / 2, 220, 20, W / 2, 220, 620); rg.addColorStop(0, 'rgba(232,87,63,.35)'); rg.addColorStop(1, 'rgba(232,87,63,0)'); c.fillStyle = rg; c.fillRect(0, 0, W, 760);
  c.strokeStyle = '#d4b36a'; c.lineWidth = 6; rrect(c, 24, 24, W - 48, H - 48, 28); c.stroke();
  c.textAlign = 'center';
  const logo = await flyerImg('logo.png');
  if (logo) { c.save(); c.beginPath(); c.arc(W / 2, 150, 100, 0, 7); c.clip(); c.drawImage(logo, W / 2 - 100, 50, 200, 200); c.restore(); c.strokeStyle = '#d4b36a'; c.lineWidth = 4; c.beginPath(); c.arc(W / 2, 150, 102, 0, 7); c.stroke(); }
  c.fillStyle = '#e9d39a'; c.font = '600 34px ' + SANS; c.fillText('L&M LANCHES', W / 2, 300);
  const bg = c.createLinearGradient(140, 0, W - 140, 0); bg.addColorStop(0, '#ff7a59'); bg.addColorStop(1, '#e8573f'); c.fillStyle = bg; rrect(c, 140, 335, W - 280, 175, 30); c.fill();
  c.fillStyle = '#fff'; c.font = '700 104px ' + SERIF; c.fillText('PROMOÇÃO', W / 2, 432);
  c.font = '600 28px ' + SANS; c.fillText(ps.length > 1 ? 'APROVEITE ESSAS OFERTAS' : 'APROVEITE ESSA OFERTA', W / 2, 482);
  let y = headH;
  for (const p of ps) {
    c.fillStyle = '#241b0e'; rrect(c, 60, y, W - 120, rowH, 24); c.fill(); c.strokeStyle = '#e8573f'; c.lineWidth = 3; c.stroke();
    const ph = await flyerImg(p.photo), px = 80, py = y + 20, ps2 = rowH - 40;
    if (ph) { c.save(); rrect(c, px, py, ps2, ps2, 18); c.clip(); c.drawImage(ph, px, py, ps2, ps2); c.restore(); }
    const tx = ph ? px + ps2 + 30 : px + 10, tw = W - 60 - 30 - tx - 270;
    c.textAlign = 'left'; c.fillStyle = '#f3ebdb'; c.font = '700 48px ' + SERIF; c.fillText(fit(c, p.name, tw), tx, y + 70);
    c.font = '400 26px ' + SANS; c.fillStyle = '#aaa191'; if (p.desc) c.fillText(fit(c, p.desc, tw), tx, y + 108);
    if (p.leve2) { c.fillStyle = '#ff9a86'; c.font = '600 27px ' + SANS; c.fillText('Compre 1, o 2º sai pela metade!', tx, y + (p.desc ? 150 : 120)); }
    c.textAlign = 'right'; const rx = W - 90;
    if (p.oldPrice > p.price) { c.fillStyle = '#aaa191'; c.font = '400 32px ' + SANS; const t = money(p.oldPrice), w = c.measureText(t).width; c.fillText(t, rx, y + 70); c.fillRect(rx - w, y + 58, w, 3); }
    c.fillStyle = '#e9d39a'; c.font = '700 70px ' + SERIF; c.fillText(money(p.price), rx, y + (p.leve2 ? 128 : 140));
    if (p.leve2) { c.fillStyle = '#ff9a86'; c.font = '600 26px ' + SANS; c.fillText('2º por ' + money((centavos(p.price) - descUn(p.price)) / 100), rx, y + 168); }
    c.textAlign = 'center'; y += rowH + gap;
  }
  const base = location.origin + location.pathname;
  try { const q = qrcode(0, 'M'); q.addData(base); q.make(); const qi = await flyerImg(q.createDataURL(8, 2)); if (qi) { c.fillStyle = '#fff'; rrect(c, 60, y + 20, 250, 250, 16); c.fill(); c.drawImage(qi, 66, y + 26, 238, 238); } } catch (e) {}
  c.textAlign = 'left'; c.fillStyle = '#e9d39a'; c.font = '700 44px ' + SERIF; c.fillText('Peça pelo celular', 350, y + 90);
  c.fillStyle = '#f3ebdb'; c.font = '500 28px ' + SANS; c.fillText('Aponte a câmera para o QR code', 350, y + 140); c.fillText('ou acesse o link abaixo:', 350, y + 180);
  c.fillStyle = '#ffb4a2'; c.font = '600 26px ' + SANS; c.fillText(fit(c, base.split('://').pop(), W - 350 - 70), 350, y + 232);
  c.textAlign = 'center'; c.fillStyle = '#aaa191'; c.font = '400 24px ' + SANS; c.fillText('Pagamento por Pix ou cartão · Promoção por tempo limitado', W / 2, H - 60);
  window.__flyer = cv.toDataURL('image/png');
  modal('<h2>Flyer das promoções</h2><p class="lead">Confira a imagem e envie no grupo.</p><img src="' + window.__flyer + '" alt="Flyer" style="width:100%;border-radius:12px"><div class="stack"><button class="btn" onclick="flyerEnviar()">Enviar / compartilhar</button><button class="btn sec" onclick="flyerBaixar()">Baixar imagem</button><button class="btn sec" onclick="closeModal()">Fechar</button></div>');
}
function flyerBaixar() { const a = document.createElement('a'); a.href = window.__flyer; a.download = 'promocao-lm-lanches-' + today() + '.png'; document.body.appendChild(a); a.click(); a.remove(); toast('Imagem baixada'); }
async function flyerEnviar() {
  try {
    const blob = await (await fetch(window.__flyer)).blob(), file = new File([blob], 'promocao-lm-lanches.png', { type: 'image/png' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) return await navigator.share({ files: [file], text: 'Promoção L&M Lanches' });
  } catch (e) { if (e && e.name === 'AbortError') return; }
  flyerBaixar(); toast('Imagem baixada: anexe no grupo');
}
function anunCopiar() { navigator.clipboard.writeText($('#anutxt').value).then(() => toast('Mensagem copiada! Cole no grupo.'), () => { $('#anutxt').select(); toast('Selecione e copie o texto'); }); }
function anunZap() { window.open('https://wa.me/?text=' + encodeURIComponent($('#anutxt').value), '_blank'); }

/* Clientes cadastrados: a gerência vê o contato e o código de acesso (4 últimos dígitos do celular) e pode corrigir */
function cliRows(q) {
  const t = nameKey(q || ''), dig = String(q || '').replace(/\D/g, '');
  const cs = Store.data.customers.slice().sort((a, b) => a.name.localeCompare(b.name)).filter((c) => !t || nameKey(c.name).includes(t) || (dig && soDigitos(c.phone).includes(dig)));
  return cs.map((c) => {
    const os = Store.data.orders.filter((o) => nameKey(o.customer) === c.id && o.status !== 'cancelled'), aberto = os.filter((o) => o.status !== 'paid').reduce((a, o) => a + o.total, 0);
    return `<div class="panel"><div class="row" style="border:0"><div><b>${esc(c.name)}</b><br><small>${esc(c.phone)} · ${esc(c.email)}</small><br><small>Cadastro em ${new Date(c.createdAt).toLocaleDateString('pt-BR')} · ${os.length} pedido(s)${aberto ? ' · <b>em aberto ' + money(aberto) + '</b>' : ''}</small></div>
      <div style="text-align:right"><small>Código de acesso</small><br><b style="font-size:20px;letter-spacing:2px">${esc(soDigitos(c.phone).slice(-4))}</b><br><button class="btn sec sm" onclick="editCli('${c.id.replace(/'/g, "\\'")}')">Editar</button></div></div></div>`;
  }).join('') || '<p>Nenhum cliente encontrado.</p>';
}
function tabCli() {
  $('#tab').innerHTML = `<input id="cq" placeholder="Buscar por nome ou celular" oninput="document.querySelector('#clilist').innerHTML=cliRows(this.value)">
    <p><small>${Store.data.customers.length} cliente(s) cadastrado(s). O código de acesso é o final do celular: se o cliente esquecer, é só informar o número que aparece aqui.</small></p><div id="clilist">${cliRows('')}</div>`;
}
function editCli(id) {
  const c = Store.data.customers.find((x) => x.id === id);
  modal(`<h2>${esc(c.name)}</h2><p><small>Se o cliente trocou de número, corrija aqui: os 4 últimos dígitos do novo celular passam a ser o código dele.</small></p>
    <input id="cphone" type="tel" inputmode="tel" placeholder="Celular com DDD" value="${esc(c.phone)}">
    <input id="cemail" type="email" placeholder="E-mail" value="${esc(c.email)}">
    <button class="btn" onclick="saveCli('${c.id.replace(/'/g, "\\'")}')">Salvar</button>`);
}
async function saveCli(id) {
  const c = Store.data.customers.find((x) => x.id === id), phone = $('#cphone').value.trim(), email = $('#cemail').value.trim(), d = soDigitos(phone);
  if (d.length < 10 || d.length > 11) return toast('Celular inválido: use DDD + número');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('E-mail inválido');
  try { await Store.put('customers', { ...c, phone, email, pinHash: await sha256(c.id + ':' + d.slice(-4)) }); closeModal(); render(); toast('Cliente atualizado'); }
  catch (e) { toast('Não foi possível salvar. Tente de novo.'); }
}

/* Venda por fora: lança no sistema o que foi vendido sem passar pelo cardápio (balcão, WhatsApp...) e baixa o estoque */
const vendaItems = () => Store.data.products.filter((p) => p.active !== false).sort((a, b) => a.name.localeCompare(b.name))
  .flatMap((p) => (p.flavors?.length ? p.flavors : ['']).map((f) => ({ p, flavor: f })));
function tabVenda() {
  const its = vendaItems();
  $('#tab').innerHTML = its.length ? `<div class="panel"><h3>Lançar venda feita por fora</h3>
    <p class="lead"><small>Digite a quantidade vendida de cada item. O estoque é baixado e a venda entra nos relatórios.</small></p>
    ${its.map((it, i) => `<div class="row"><span>${itemName(it.p.name, it.flavor)}<br><small>${money(it.p.price)}${isTracked(it.p) ? ' · estoque ' + stockQty(it.p.id, it.flavor) : ''}</small></span>
      <input class="vq qin" data-i="${i}" type="number" min="0" step="1" inputmode="numeric" placeholder="0" oninput="vTotal()" aria-label="Quantidade"></div>`).join('')}
    <div class="total"><span>Total</span><b id="vtot">${money(0)}</b></div>
    <label class="lbl" for="vcli">Cliente</label><input id="vcli" placeholder="Nome do cliente (opcional)">
    <label class="lbl" for="vpay">Recebimento</label><select id="vpay"><option value="dinheiro">Recebido em dinheiro</option><option value="pix">Recebido por Pix</option><option value="cartao">Recebido no cartão</option><option value="receber">Ainda não recebi (fica em Pendentes)</option></select>
    <label class="lbl" for="vdate">Data</label><input id="vdate" type="date" value="${today()}">
    <button class="btn" onclick="saveVenda()">Registrar venda</button></div>` : '<p class="empty">Cadastre produtos primeiro.</p>';
}
function vTotal() {
  const its = vendaItems();
  const ls = [...document.querySelectorAll('.vq')].map((el) => ({ it: its[Number(el.dataset.i)], q: Math.floor(Number(el.value) || 0) })).filter((x) => x.q > 0).map(({ it, q }) => ({ productId: it.p.id, price: it.p.price, qty: q }));
  $('#vtot').textContent = money(calcPedido(ls).totalC / 100);
}
async function saveVenda() {
  const its = vendaItems(), es = [...document.querySelectorAll('.vq')].map((el) => ({ it: its[Number(el.dataset.i)], q: Math.floor(Number(el.value)) })).filter((x) => x.q > 0);
  if (!es.length) return toast('Digite ao menos uma quantidade');
  const pay = $('#vpay').value, date = $('#vdate').value || today(), now = Date.now();
  const when = date === today() ? now : new Date(date + 'T12:00:00').getTime();
  const items = es.map(({ it, q }) => ({ productId: it.p.id, name: it.p.name, flavor: it.flavor, price: it.p.price, cost: it.p.cost || 0, qty: q }));
  const calc = calcPedido(items);
  const order = { id: uid(), customer: $('#vcli').value.trim() || 'Balcão', items: calc.lines, total: calc.totalC / 100, status: pay === 'receber' ? 'pending' : 'paid',
    method: 'balcao', paidWith: pay === 'receber' ? '' : pay, createdAt: when, paidAt: pay === 'receber' ? null : when };
  try { await Store.placeOrder(order); } catch (e) { return toast(stockMsg(e) + '. Se faltou lançar produção, faça em Estoque.'); }
  toast('Venda registrada: ' + money(order.total)); render();
}

/* Projeção do dia: o que já vendeu hoje + o que o estoque atual renderia se vendesse tudo */
function projecao(items) {
  items = items.map((it) => ({ ...it, qty: Math.max(0, it.qty) })); // saldo negativo (vendeu além do lançado) não conta como estoque
  const h0 = new Date().setHours(0, 0, 0, 0), os = Store.data.orders.filter((o) => o.createdAt >= h0 && o.status !== 'cancelled');
  const recHoje = os.reduce((a, o) => a + o.total, 0);
  const custoHoje = os.reduce((a, o) => a + o.items.reduce((b, i) => b + i.qty * (i.cost || Store.data.products.find((p) => p.id === i.productId)?.cost || 0), 0), 0);
  const recPot = items.reduce((a, it) => a + it.qty * it.p.price, 0), custoPot = items.reduce((a, it) => a + it.qty * (it.p.cost || 0), 0);
  const total = recHoje + recPot, lucro = total - (custoHoje + custoPot), semCusto = items.some((it) => !it.p.cost);
  return `<div class="panel"><h3>Projeção do dia: se vender tudo</h3>
    <div class="cards"><div class="stat"><span>Já vendido hoje</span><b>${money(recHoje)}</b></div><div class="stat"><span>Estoque a preço de venda</span><b>${money(recPot)}</b></div>
    <div class="stat"><span>Faturamento possível do dia</span><b class="c-ok">${money(total)}</b></div>
    <div class="stat"><span>Lucro bruto estimado</span><b>${semCusto ? '—' : money(lucro)}</b><span>${semCusto ? 'faltam custos nos produtos' : total ? ((lucro / total) * 100).toFixed(0) + '% de margem' : ''}</span></div></div>
    <table><tr><th>Item</th><th class="n">Qtd</th><th class="n">Preço</th><th class="n">Rende</th><th class="n">Lucro</th></tr>
    ${items.map((it) => `<tr><td>${itemName(it.p.name, it.flavor)}</td><td class="n">${it.qty}</td><td class="n">${money(it.p.price)}</td><td class="n">${money(it.qty * it.p.price)}</td><td class="n">${it.p.cost ? money(it.qty * (it.p.price - it.p.cost)) : '—'}</td></tr>`).join('')}
    <tr><td><b>Total do estoque</b></td><td class="n"><b>${items.reduce((a, it) => a + it.qty, 0)}</b></td><td></td><td class="n"><b>${money(recPot)}</b></td><td class="n"><b>${semCusto ? '—' : money(recPot - custoPot)}</b></td></tr></table>
    <p class="hint">Considera o estoque de agora vendido por inteiro ao preço do cardápio, mais o que já foi vendido hoje. O lucro usa o custo unitário de cada produto.</p></div>`;
}
function prodDia() {
  const items = stockItems();
  if (!items.length) return toast('Marque "Controlar estoque" nos produtos primeiro');
  modal(`<h2>Produção do dia</h2><label class="lbl" for="pdate">Data</label><input id="pdate" type="date" value="${today()}"><p class="lead"><small>Digite quanto foi produzido de cada item. Deixe em branco o que não produziu.</small></p>
    ${items.map((it, i) => `<div class="row"><span>${itemName(it.p.name, it.flavor)}<br><small>no estoque: ${it.qty}</small></span><input class="pq qin" data-i="${i}" type="number" min="0" step="1" inputmode="numeric" placeholder="0" aria-label="Quantidade"></div>`).join('')}
    <div class="stack"><button class="btn" onclick="saveProdDia()">Salvar produção</button></div>`);
}
async function saveProdDia() {
  const items = stockItems(), date = $('#pdate').value || today();
  const es = [...document.querySelectorAll('.pq')].map((el) => ({ it: items[Number(el.dataset.i)], q: Math.floor(Number(el.value)) })).filter((x) => x.q > 0);
  if (!es.length) return toast('Digite ao menos uma quantidade');
  try {
    await Store.applyStock(es.map(({ it, q }) => ({ id: it.id, productId: it.p.id, flavor: it.flavor, name: it.p.name, delta: q })), es.map(({ it, q }) => ({ col: 'stockLog', obj: logEntry(it, 'producao', q, date) })));
  } catch (e) { return toast(stockMsg(e)); }
  closeModal(); render(); toast('Produção lançada');
}
function adjStock() {
  const items = stockItems();
  if (!items.length) return toast('Marque "Controlar estoque" nos produtos primeiro');
  modal(`<h2>Perda ou contagem</h2>
    <label class="lbl" for="asel">Item</label><select id="asel">${items.map((it, i) => `<option value="${i}">${esc(it.p.name)}${it.flavor ? ' (' + esc(it.flavor) + ')' : ''} — estoque ${it.qty}</option>`).join('')}</select>
    <label class="lbl" for="amode">Tipo</label><select id="amode"><option value="perda">Perda / desperdício (tira do estoque)</option><option value="contagem">Contagem (informo quanto tem agora)</option></select>
    <input id="aqty" type="number" min="0" step="1" inputmode="numeric" placeholder="Quantidade">
    <input id="anote" placeholder="Observação (opcional)"><button class="btn" onclick="saveAdj()">Salvar</button>`);
}
async function saveAdj() {
  const it = stockItems()[Number($('#asel').value)], mode = $('#amode').value, q = Math.floor(Number($('#aqty').value));
  if (!(q >= 0) || $('#aqty').value === '' || (mode === 'perda' && q === 0)) return toast('Informe uma quantidade válida');
  const delta = mode === 'perda' ? -q : q - it.qty;
  if (delta === 0) return toast('O estoque já está com esse valor');
  try {
    await Store.applyStock([{ id: it.id, productId: it.p.id, flavor: it.flavor, name: it.p.name, delta }], [{ col: 'stockLog', obj: logEntry(it, mode, delta, today(), $('#anote').value.trim()) }]);
  } catch (e) { return toast(stockMsg(e)); }
  closeModal(); render(); toast('Estoque atualizado');
}

const CATS = ['Ingredientes', 'Embalagens', 'Gás e energia', 'Equipamentos', 'Outros'];
function tabCmp() {
  const fromD = dayKey(rangeFrom()), cs = Store.data.purchases.filter((c) => c.date >= fromD).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt);
  const total = cs.reduce((a, c) => a + Number(c.value), 0), cat = {};
  cs.forEach((c) => (cat[c.category] = (cat[c.category] || 0) + Number(c.value)));
  $('#tab').innerHTML = `<div class="toolbar">${rangeSelect()}<button class="btn" onclick="editCompra()">+ Lançar compra</button></div>
    <div class="cards"><div class="stat click" onclick="detail('compras')"><span>Total gasto</span><b>${money(total)}</b></div>${Object.entries(cat).map(([k, v]) => `<div class="stat click" onclick="detail('compras','${k}')"><span>${esc(k)}</span><b>${money(v)}</b></div>`).join('')}</div>
    <div class="panel"><h3>Compras</h3><table><tr><th>Data</th><th>Descrição</th><th class="n">Valor</th><th></th></tr>
    ${cs.map((c) => `<tr><td>${dayLabel(c.date)}</td><td>${esc(c.description)}<br><small>${esc(c.category)}${c.supplier ? ' · ' + esc(c.supplier) : ''}</small></td><td class="n">${money(c.value)}</td><td class="n"><button class="btn sec sm" onclick="editCompra('${c.id}')">Editar</button></td></tr>`).join('') || '<tr><td colspan=4>Nenhuma compra no período</td></tr>'}</table></div>`;
}
function editCompra(id) {
  const c = Store.data.purchases.find((x) => x.id === id) || { date: today(), description: '', category: CATS[0], supplier: '', value: '' };
  modal(`<h2>${id ? 'Editar' : 'Lançar'} compra</h2><label class="lbl" for="cdate">Data</label><input id="cdate" type="date" value="${c.date}">
    <label class="lbl" for="cdesc">Compra</label><input id="cdesc" placeholder="O que comprou (ex.: 10 kg de frango)" value="${esc(c.description)}">
    <select id="ccat">${CATS.map((k) => `<option ${k === c.category ? 'selected' : ''}>${k}</option>`).join('')}</select>
    <input id="csup" placeholder="Fornecedor / mercado (opcional)" value="${esc(c.supplier)}">
    <input id="cval" type="number" step="0.01" min="0" inputmode="decimal" placeholder="Valor total gasto (R$)" value="${c.value}">
    <div class="stack"><button class="btn" onclick="saveCompra('${id || ''}')">Salvar</button>${id ? `<button class="btn del" onclick="delCompra('${id}')">Excluir</button>` : ''}</div>`);
}
async function saveCompra(id) {
  const description = $('#cdesc').value.trim(), value = parseFloat($('#cval').value), date = $('#cdate').value;
  if (!description || !(value > 0) || !date) return toast('Informe data, descrição e valor');
  const old = Store.data.purchases.find((x) => x.id === id);
  await Store.put('purchases', { id: id || uid(), date, description, category: $('#ccat').value, supplier: $('#csup').value.trim(), value, createdAt: old?.createdAt || Date.now() });
  closeModal(); render(); toast('Compra salva');
}
async function delCompra(id) { if (!await ask('Excluir esta compra?')) return; await Store.remove('purchases', id); closeModal(); render(); }

function tabRes() {
  const from = rangeFrom(), fromD = dayKey(from);
  const os = Store.data.orders.filter((o) => o.createdAt >= from && o.status !== 'cancelled'), sum = (a) => a.reduce((x, o) => x + o.total, 0);
  const vendas = sum(os), recebido = sum(os.filter((o) => o.status === 'paid')), areceber = vendas - recebido;
  const cps = Store.data.purchases.filter((c) => c.date >= fromD), compras = cps.reduce((a, c) => a + Number(c.value), 0);
  const byProd = {}, byDay = {}; let cmv = 0, semCusto = false;
  os.forEach((o) => {
    (byDay[dayKey(o.createdAt)] ||= { v: 0, c: 0 }).v += o.total;
    o.items.forEach((i) => {
      const cost = i.cost || Store.data.products.find((p) => p.id === i.productId)?.cost || 0; if (!cost) semCusto = true;
      const r = (byProd[i.name] ||= { q: 0, rev: 0, cost: 0 }); r.q += i.qty; r.rev += lineRev(i); r.cost += i.qty * cost; cmv += i.qty * cost;
    });
  });
  cps.forEach((c) => ((byDay[c.date] ||= { v: 0, c: 0 }).c += Number(c.value)));
  const perdas = Store.data.stockLog.filter((l) => l.type === 'perda' && l.date >= fromD).reduce((a, l) => a + Math.abs(l.qty) * (Store.data.products.find((p) => p.id === l.productId)?.cost || 0), 0);
  const parado = stockItems().reduce((a, it) => a + Math.max(0, it.qty) * (it.p.cost || 0), 0);
  const lucro = vendas - cmv, caixa = recebido - compras, pct = vendas ? (lucro / vendas) * 100 : 0;
  const cor = (v) => (v >= 0 ? 'c-ok' : 'c-bad');
  $('#tab').innerHTML = `<div class="toolbar">${rangeSelect()}</div>
    <div class="panel note"><b>${vendas || compras ? (caixa >= 0 ? 'No período entrou mais dinheiro do que saiu.' : 'No período saiu mais dinheiro do que entrou.') : 'Sem movimento no período.'}</b>
    <br><small>Caixa = o que já recebeu − o que gastou em compras. Se você comprou muito insumo que ainda não virou venda, o caixa fica baixo mesmo com lucro.</small></div>
    <div class="cards"><div class="stat click" onclick="detail('vendido')"><span>Vendido</span><b>${money(vendas)}</b></div><div class="stat click" onclick="detail('recebido')"><span>Recebido</span><b>${money(recebido)}</b></div><div class="stat click" onclick="detail('areceber')"><span>A receber</span><b class="c-warn">${money(areceber)}</b></div>
    <div class="stat click" onclick="detail('compras')"><span>Gasto em compras</span><b>${money(compras)}</b></div><div class="stat click" onclick="detail('caixa')"><span>Caixa (recebido − compras)</span><b class="${cor(caixa)}">${money(caixa)}</b></div>
    <div class="stat click" onclick="detail('lucro')"><span>Lucro estimado</span><b class="${cor(lucro)}">${money(lucro)}</b><span>${semCusto ? 'faltam custos nos produtos' : pct.toFixed(0) + '% de margem'}</span></div>
    ${ESTOQUE_ATIVO ? `<div class="stat click" onclick="detail('perdas')"><span>Perdas (a custo)</span><b>${money(perdas)}</b></div><div class="stat click" onclick="detail('parado')"><span>Estoque guardado (a custo)</span><b>${money(parado)}</b></div>` : ''}</div>
    ${semCusto ? '<div class="panel"><small>Para ver o lucro certo, informe o <b>custo unitário</b> (quanto custa fazer 1 unidade) em Produtos → Editar.</small></div>' : ''}
    <div class="panel"><h3>Lucro por produto</h3><table><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Vendido</th><th class="n">Lucro</th><th class="n">Margem</th></tr>
    ${Object.entries(byProd).sort((a, b) => b[1].rev - a[1].rev).map(([n, r]) => `<tr><td>${esc(n)}</td><td class="n">${r.q}</td><td class="n">${money(r.rev)}</td><td class="n">${r.cost ? money(r.rev - r.cost) : '—'}</td><td class="n">${r.cost ? ((1 - r.cost / r.rev) * 100).toFixed(0) + '%' : '—'}</td></tr>`).join('') || '<tr><td colspan=5>Sem vendas</td></tr>'}</table></div>
    <div class="panel"><h3>Dia a dia</h3><table><tr><th>Dia</th><th class="n">Vendas</th><th class="n">Compras</th><th class="n">Saldo</th></tr>
    ${Object.entries(byDay).sort().reverse().map(([k, d]) => `<tr><td>${dayLabel(k)}</td><td class="n">${money(d.v)}</td><td class="n">${money(d.c)}</td><td class="n ${cor(d.v - d.c)}"><b>${money(d.v - d.c)}</b></td></tr>`).join('') || '<tr><td colspan=4>Sem movimento</td></tr>'}</table></div>`;
}
/* Detalhe dos cartões: abre os registros que formam cada valor, no período escolhido */
const ordLabel = (o) => (o.status === 'paid' ? 'Pago' + (o.method === 'balcao' ? ' · balcão' : '') + ({ pix: ' (Pix)', credit_card: ' (cartão)', maquininha: ' (maquininha)', cartao: ' (cartão)', dinheiro: ' (dinheiro)', infinitepay: ' (InfinitePay)' }[o.paidWith] || '') : aConferir(o) ? (o.method === 'infinitepay' ? 'Cartão informado · conferir' : 'Pix informado · conferir') : o.method === 'pix' ? 'Pix aguardando' : o.method === 'infinitepay' ? 'Pagamento online não confirmado' : o.method === 'maquininha' ? 'Cartão físico (maquininha)' : o.method === 'balcao' ? 'A receber (balcão)' : 'A prazo');
// Sub-confirmação: o cliente avisou que pagou o Pix, mas ninguém conferiu o comprovante ainda
const aConferir = (o) => o.status === 'pending' && o.clientPaid === true;
const quando = (t) => new Date(t).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
const subConf = (o) => (o.status === 'paid' && o.paidBy ? `<br><small class="sub">Baixa por ${esc(o.paidBy)} em ${quando(o.paidAt)}${o.clientPaidAt ? ' · cliente avisou em ' + quando(o.clientPaidAt) : ''}</small>`
  : aConferir(o) ? `<br><small class="sub conf">Cliente informou o pagamento em ${quando(o.clientPaidAt)} · conferir o comprovante</small>`
  : o.naoCaiuEm ? `<br><small class="sub">Cliente avisou, mas ${esc(o.naoCaiuPor || '')} não achou o Pix em ${quando(o.naoCaiuEm)}</small>` : '');
const itemsText = (o) => o.items.map((i) => i.qty + '× ' + esc(i.name) + (i.flavor ? ' (' + esc(i.flavor) + ')' : '')).join(', ');
const ordRows = (os) => os.slice().sort((a, b) => b.createdAt - a.createdAt).map((o) => `<div class="row"><div><small>${new Date(o.createdAt).toLocaleString('pt-BR')} · <b>${esc(o.customer)}</b> · <span class="tag ${aConferir(o) ? 'conf' : ''}">${ordLabel(o)}</span>${encTag(o)}</small><br>${itemsText(o)}${subConf(o)}</div><b>${money(o.total)}</b></div>`).join('') || '<p>Nenhum registro no período.</p>';
const cmpRows = (cs) => cs.slice().sort((a, b) => b.date.localeCompare(a.date)).map((c) => `<div class="row"><div><small>${dayLabel(c.date)} · ${esc(c.category)}${c.supplier ? ' · ' + esc(c.supplier) : ''}</small><br>${esc(c.description)}</div><b>${money(c.value)}</b></div>`).join('') || '<p>Nenhuma compra no período.</p>';
function detail(kind, cat) {
  const from = rangeFrom(), fromD = dayKey(from), per = { 1: 'hoje', 7: 'últimos 7 dias', 30: 'últimos 30 dias', all: 'todo o período' }[S.range];
  const os = Store.data.orders.filter((o) => o.createdAt >= from && o.status !== 'cancelled'), sum = (a) => a.reduce((x, o) => x + o.total, 0);
  const allC = Store.data.purchases.filter((c) => c.date >= fromD), cps = allC.filter((c) => !cat || c.category === cat);
  const tot = (cs) => cs.reduce((a, c) => a + Number(c.value), 0);
  const costOf = (i) => i.cost || Store.data.products.find((p) => p.id === i.productId)?.cost || 0;
  const head = (t, v, sub) => `<h2>${t}</h2><p class="lead"><small>${per}${sub ? ' · ' + sub : ''}</small></p><p class="big">${v}</p>`;
  const paid = os.filter((o) => o.status === 'paid'), pend = os.filter((o) => o.status !== 'paid');
  let h = '';
  if (kind === 'vendido') h = head('Total vendido', money(sum(os)), os.length + ' pedido(s)') + ordRows(os);
  else if (kind === 'pedidos') h = head('Pedidos', os.length, money(sum(os))) + ordRows(os);
  else if (kind === 'recebido') h = head('Recebido', money(sum(paid)), paid.length + ' pedido(s) pago(s)') + ordRows(paid);
  else if (kind === 'areceber') h = head('A receber', money(sum(pend)), pend.length + ' pedido(s) em aberto') + ordRows(pend);
  else if (kind === 'conferir') { const conf = pend.filter(aConferir); h = head('Pix informado pelo cliente, a conferir', money(sum(conf)), conf.length + ' pedido(s) · confira o comprovante e dê a baixa em Pendentes') + ordRows(conf); }
  else if (kind === 'compras') h = head('Gasto em compras' + (cat ? ' · ' + esc(cat) : ''), money(tot(cps)), cps.length + ' compra(s)') + cmpRows(cps);
  else if (kind === 'caixa') h = head('Caixa', money(sum(paid) - tot(allC)), 'recebido − compras') + '<h3>Entrou (' + money(sum(paid)) + ')</h3>' + ordRows(paid) + '<h3>Saiu (' + money(tot(allC)) + ')</h3>' + cmpRows(allC);
  else if (kind === 'lucro') {
    const by = {}; let cmv = 0;
    os.forEach((o) => o.items.forEach((i) => { const r = (by[i.name] ||= { q: 0, rev: 0, cost: 0 }); r.q += i.qty; r.rev += lineRev(i); r.cost += i.qty * costOf(i); cmv += i.qty * costOf(i); }));
    h = head('Lucro estimado', money(sum(os) - cmv), 'vendido ' + money(sum(os)) + ' − custo dos produtos ' + money(cmv)) +
      '<table><tr><th>Produto</th><th class="n">Qtd</th><th class="n">Vendido</th><th class="n">Custo</th><th class="n">Lucro</th></tr>' +
      Object.entries(by).sort((a, b) => b[1].rev - a[1].rev).map(([n, r]) => `<tr><td>${esc(n)}</td><td class="n">${r.q}</td><td class="n">${money(r.rev)}</td><td class="n">${r.cost ? money(r.cost) : '—'}</td><td class="n">${r.cost ? money(r.rev - r.cost) : '—'}</td></tr>`).join('') + '</table>';
  } else if (kind === 'perdas') {
    const ls = Store.data.stockLog.filter((l) => l.type === 'perda' && l.date >= fromD).sort((a, b) => b.createdAt - a.createdAt);
    const val = (l) => Math.abs(l.qty) * (Store.data.products.find((p) => p.id === l.productId)?.cost || 0);
    h = head('Perdas (a custo)', money(ls.reduce((a, l) => a + val(l), 0)), ls.length + ' lançamento(s)') +
      (ls.map((l) => `<div class="row"><div><small>${dayLabel(l.date)}${l.note ? ' · ' + esc(l.note) : ''}</small><br>${Math.abs(l.qty)}× ${itemName(l.productName, l.flavor)}</div><b>${money(val(l))}</b></div>`).join('') || '<p>Nenhuma perda no período.</p>');
  } else if (kind === 'parado') {
    const its = stockItems();
    h = head('Estoque guardado (a custo)', money(its.reduce((a, it) => a + Math.max(0, it.qty) * (it.p.cost || 0), 0)), 'agora') +
      (its.map((it) => `<div class="row"><div>${itemName(it.p.name, it.flavor)}<br><small>${it.qty} un × ${it.p.cost ? money(it.p.cost) : 'sem custo'}</small></div><b>${money(it.qty * (it.p.cost || 0))}</b></div>`).join('') || '<p>Nenhum item com estoque controlado.</p>');
  }
  modal(h + '<div class="stack"><button class="btn sec" onclick="closeModal()">Fechar</button></div>');
}
async function cancelOrd(id) {
  const o = Store.data.orders.find((x) => x.id === id);
  if (!await ask('Cancelar este pedido? As unidades voltam para o estoque.')) return;
  try { await Store.cancelOrder(o); toast('Pedido cancelado'); } catch (e) { toast(e.message === 'MUDOU' ? 'Esse pedido já foi alterado. Atualize a tela.' : stockMsg(e)); }
}

function tabQr() {
  const url = location.origin + location.pathname;
  let img = ''; try { const q = qrcode(0, 'M'); q.addData(url); q.make(); img = q.createImgTag(10, 12); } catch (e) {}
  $('#tab').innerHTML = `<div class="panel center"><h3>QR code do cardápio</h3><div class="qrwrap">${img}</div><p><b>${esc(url)}</b></p>
    <p class="hint">Imprima e coloque na mesa. O cliente aponta a câmera do celular, digita o nome e faz o pedido.</p>
    <div class="stack"><button class="btn sm" onclick="window.print()">Imprimir</button></div></div>`;
}
function tabCfg() {
  const s = Store.data.settings;
  $('#tab').innerHTML = `<div class="panel"><h3>Pix para recebimento</h3><p class="lead"><small>O Pix copia e cola é gerado com o valor do pedido. Informe a chave Pix da conta que vai receber (pode ser a conta da InfinitePay).</small></p>
    <label class="lbl" for="k">Chave Pix</label><input id="k" placeholder="CPF/CNPJ, e-mail, celular ou aleatória" value="${esc(s.pixKey)}">
    <label class="lbl" for="n">Nome do recebedor</label><input id="n" placeholder="Nome do recebedor" value="${esc(s.pixName)}">
    <label class="lbl" for="c">Cidade</label><input id="c" placeholder="Cidade" value="${esc(s.pixCity)}">
    <button class="btn" onclick="saveCfg()">Salvar</button></div>`;
}
async function saveCfg() { await Store.setSettings({ pixKey: $('#k').value.trim(), pixName: $('#n').value.trim(), pixCity: $('#c').value.trim() }); toast('Salvo'); }

Store.onChange = () => { if ($('#modal').classList.contains('hidden') && !(document.activeElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement.tagName))) render(); };
/* Volta do checkout da InfinitePay: confere o pagamento e marca o pedido como pago */
async function handleReturn() {
  const q = new URLSearchParams(location.search), id = q.get('order_nsu');
  if (!id || !q.get('transaction_nsu')) return;
  history.replaceState(null, '', location.pathname);
  modal('<h2>Confirmando pagamento…</h2><p>Aguarde um instante.</p>');
  try {
    const r = await fetch(IP_API + '/payment_check', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ handle: IP_HANDLE, order_nsu: id, transaction_nsu: q.get('transaction_nsu'), slug: q.get('slug') }) });
    const j = await r.json();
    let o = Store.data.orders.find((x) => x.id === id);
    if (!o && Store.cloud) { const d = await Store.fs.collection('orders').doc(id).get(); o = d.exists ? d.data() : null; }
    if (!o) throw new Error('pedido não encontrado');
    if (o.status === 'cancelled') { modal('<h2>Pedido cancelado</h2><p>Esse pedido foi cancelado pelo Matheus. Se você pagou, fale com ele para resolver.</p><button class="btn" onclick="closeModal()">Ok</button>'); return; }
    if (j.paid && j.amount === Math.round(o.total * 100)) {
      await Store.put('orders', { ...o, status: 'paid', paidAt: Date.now(), paidWith: q.get('capture_method') || j.capture_method || '', receiptUrl: q.get('receipt_url') || '' });
      localStorage.removeItem('lanche-pagando');
      saveOpen(openIds().filter((x) => x !== id)); S.openOrders = S.openOrders.filter((x) => x.id !== id);
      modal(`<h2>${ICON.check} Pagamento confirmado</h2><p>Pedido de <b>${money(o.total)}</b> pago. Obrigado!</p>${q.get('receipt_url') ? `<p><a href="${esc(q.get('receipt_url'))}" target="_blank" rel="noopener">Ver comprovante</a></p>` : ''}<button class="btn" onclick="closeModal()">Ok</button>`);
    } else modal('<h2>Pagamento ainda não confirmado</h2><p>O pedido ficou anotado como pendente. Se você já pagou, avise o Matheus.</p><button class="btn" onclick="closeModal()">Ok</button>');
  } catch (e) { modal('<h2>Não consegui confirmar agora</h2><p>O pedido ficou anotado como pendente. Se você já pagou, avise o Matheus.</p><button class="btn" onclick="closeModal()">Ok</button>'); }
}
Store.init();
if (S.admin) Store.watchOrders();
render();
handleReturn();
checkOpen();
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkOpen(); });
addEventListener('pageshow', (e) => { if (e.persisted) checkOpen(); }); // voltou com o botão "voltar" do navegador
setInterval(() => { if (S.openOrders.length && document.visibilityState === 'visible') checkOpen(); }, 15000); // some o aviso quando a baixa chega
