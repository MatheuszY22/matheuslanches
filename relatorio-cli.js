#!/usr/bin/env node
/* Lê o banco da L&M Lanches (somente leitura) e imprime o fechamento do dia.
   Uso:  node relatorio-cli.js [AAAA-MM-DD] [--json | --texto | --html arquivo.html]
        node relatorio-cli.js --periodo [DE] [ATE] [--json | --html arquivo.html]   (padrão: do início do sistema até hoje)
   Só usa dados que já são públicos no site (projeto Firebase e chave do app web). Não grava nada. */
const fs = require('fs'), path = require('path');
const RelDia = require('./relatorio.js');
const BASE = 'https://firestore.googleapis.com/v1/projects/matheuslanches/databases/(default)/documents';

function dec(v) {
  if (v == null) return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return Date.parse(v.timestampValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(dec);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, dec(x)]));
  return null;
}
async function colecao(nome) {
  const out = []; let tok = '';
  do {
    const r = await fetch(`${BASE}/${nome}?pageSize=300${tok ? '&pageToken=' + encodeURIComponent(tok) : ''}`);
    const j = await r.json();
    if (j.error) throw new Error(nome + ': ' + j.error.message);
    (j.documents || []).forEach((d) => out.push(Object.fromEntries(Object.entries(d.fields || {}).map(([k, x]) => [k, dec(x)]))));
    tok = j.nextPageToken || '';
  } while (tok);
  return out;
}

async function carregar() {
  const [orders, products, stockLog, purchases, reviews, customers] = await Promise.all(['orders', 'products', 'stockLog', 'purchases', 'reviews', 'customers'].map(colecao));
  const cfg = await (await fetch(BASE + '/config/main')).json();
  return { orders, products, stockLog, purchases, reviews, customers, resetAt: Number(dec(cfg.fields?.resetAt) || 0) };
}

module.exports = { carregar };

if (require.main === module) {
  (async () => {
    const args = process.argv.slice(2), dk = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) || RelDia.hoje();
    const dados = await carregar();
    if (args.includes('--periodo')) { const ds = args.filter((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)), rp = RelDia.periodo(dados, ds[0], ds[1], Date.now()); const ih = args.indexOf('--html'); if (ih >= 0) { const f = path.resolve(args[ih + 1] || 'historico.html'); fs.writeFileSync(f, RelDia.htmlPeriodo(rp, { logoUrl: 'https://matheuszy22.github.io/matheuslanches/logo-320.webp' })); console.log('HTML salvo em', f); } else console.log(args.includes('--json') ? JSON.stringify(rp, null, 1) : RelDia.textoPeriodo(rp)); return; }
    const rel = RelDia.calcular(dados, dk, Date.now());
    const i = args.indexOf('--html');
    if (i >= 0) { const f = path.resolve(args[i + 1] || 'relatorio.html'); fs.writeFileSync(f, RelDia.html(rel, { logoUrl: 'https://matheuszy22.github.io/matheuslanches/logo-320.webp' })); console.log('HTML salvo em', f); }
    else if (args.includes('--json')) console.log(JSON.stringify(rel, null, 1));
    else console.log(RelDia.texto(rel));
  })().catch((e) => { console.error('ERRO:', e.message); process.exit(1); });
}
