/* Relatório do dia (L&M Lanches): cálculo ÚNICO usado pelo painel, pelo PDF e pelo agente das 19:30.
   Funciona no navegador (window.RelDia) e no Node (require). Não grava nada: só lê e calcula.
   Dia = fuso de Brasília (UTC-3, sem horário de verão). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelDia = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const BRT = -3 * 3600000, DIA = 86400000;
  const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
  const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const money = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  const dkOf = (t) => new Date(Number(t) + BRT).toISOString().slice(0, 10);
  const horaOf = (t) => new Date(Number(t) + BRT).getUTCHours();
  const addDias = (dk, n) => new Date(new Date(dk + 'T12:00:00Z').getTime() + n * DIA).toISOString().slice(0, 10);
  const dowOf = (dk) => new Date(dk + 'T12:00:00Z').getUTCDay();
  const dmy = (dk) => dk.split('-').reverse().join('/');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  const hoje = () => dkOf(Date.now());

  const descUn = (price) => Math.floor(Math.round(Number(price || 0) * 100) / 2) / 100;
  const receitaItem = (i) => Number(i.qty || 0) * Number(i.price || 0) - Number(i.dq || 0) * descUn(i.price);

  function forma(o) {
    const w = o.paidWith || '';
    if (w === 'pix' || (!w && o.method === 'pix')) return 'Pix';
    if (w === 'credit_card' || w === 'cartao') return 'Cartão online';
    if (w === 'maquininha' || o.method === 'maquininha') return 'Maquininha';
    if (w === 'dinheiro') return 'Dinheiro';
    if (w === 'infinitepay' || o.method === 'infinitepay') return 'Online (InfinitePay)';
    return 'Outros';
  }

  /* dados: { orders, products, stockLog, purchases, reviews, customers, resetAt }  ·  dk: 'AAAA-MM-DD'  ·  agora: ms */
  function calcular(dados, dk, agora) {
    dk = dk || hoje(); agora = agora || Date.now();
    const corte = Number(dados.resetAt || 0);
    const dentro = (x) => !corte || Number(x.createdAt || 0) >= corte;
    const orders = (dados.orders || []).filter(dentro);
    const purchases = (dados.purchases || []).filter(dentro);
    const logs = (dados.stockLog || []).filter(dentro);
    const products = dados.products || [];
    const customers = dados.customers || [], reviews = dados.reviews || [];
    const prod = {}; products.forEach((p) => (prod[p.id] = p));
    const custo = (i) => Number(i.cost || prod[i.productId]?.cost || 0);
    const vivos = orders.filter((o) => o.status !== 'cancelled');

    // ---------- vendas do dia (pedidos criados no dia) ----------
    const doDia = vivos.filter((o) => dkOf(o.createdAt) === dk);
    const soma = (l, f) => r2(l.reduce((a, x) => a + f(x), 0));
    const vendido = soma(doDia, (o) => o.total);
    const pagosDia = doDia.filter((o) => o.status === 'paid'), pendDia = doDia.filter((o) => o.status !== 'paid');
    let lucro = 0, semCusto = 0, unidVend = 0;
    doDia.forEach((o) => (o.items || []).forEach((i) => { const c = custo(i); unidVend += Number(i.qty || 0); if (!c) semCusto += Number(i.qty || 0); lucro += receitaItem(i) - c * Number(i.qty || 0); }));
    const horas = Array(24).fill(0); doDia.forEach((o) => { horas[horaOf(o.createdAt)]++; });
    const pico = Math.max(...horas), horaPico = pico > 0 ? horas.indexOf(pico) : null;

    // ---------- recebido no dia (baixas com paidAt no dia, de qualquer pedido) ----------
    const recebidos = vivos.filter((o) => o.status === 'paid' && o.paidAt && dkOf(o.paidAt) === dk);
    const porForma = {}; recebidos.forEach((o) => { const f = forma(o); porForma[f] = r2((porForma[f] || 0) + Number(o.total)); });

    // ---------- produção do dia × vendas ----------
    const linhas = {}; const chave = (pid, fl) => pid + '|' + (fl || '');
    const linha = (pid, fl, nome) => (linhas[chave(pid, fl)] ||= { productId: pid, flavor: fl || '', nome: nome || prod[pid]?.name || '?', preco: Number(prod[pid]?.price || 0), custo: Number(prod[pid]?.cost || 0), produzido: 0, vendido: 0, receita: 0 });
    logs.filter((l) => l.type === 'producao' && l.date === dk).forEach((l) => { linha(l.productId, l.flavor, l.productName).produzido += Number(l.qty || 0); });
    doDia.forEach((o) => (o.items || []).forEach((i) => { const L = linha(i.productId, i.flavor, i.name); L.vendido += Number(i.qty || 0); L.receita = r2(L.receita + receitaItem(i)); }));
    const rows = Object.values(linhas).map((L) => ({ ...L, sobra: L.produzido - L.vendido, potencial: r2(L.produzido * L.preco), restante: r2(Math.max(0, L.produzido - L.vendido) * L.preco) }))
      .sort((a, b) => b.receita - a.receita || a.nome.localeCompare(b.nome));
    const unidProd = rows.reduce((a, L) => a + L.produzido, 0);
    const producao = { lancada: unidProd > 0, unidades: unidProd, valorSeVenderTudo: soma(rows, (L) => L.potencial), unidadesVendidasDaProducao: rows.reduce((a, L) => a + Math.min(L.vendido, L.produzido), 0), valorSobra: soma(rows, (L) => L.restante), rows };

    // ---------- pendências (todas, em aberto agora) ----------
    const abertos = vivos.filter((o) => o.status !== 'paid');
    const idade = (o) => Math.floor((agora - Number(o.createdAt)) / DIA);
    const porCli = {}; abertos.forEach((o) => { const c = (porCli[o.customer] ||= { cliente: o.customer, total: 0, pedidos: 0, maisAntigoDias: 0 }); c.total = r2(c.total + o.total); c.pedidos++; c.maisAntigoDias = Math.max(c.maisAntigoDias, idade(o)); });
    const idades = { hoje: 0, d1a3: 0, d4a7: 0, mais7: 0 }; abertos.forEach((o) => { const d = idade(o), v = Number(o.total); if (d < 1) idades.hoje += v; else if (d <= 3) idades.d1a3 += v; else if (d <= 7) idades.d4a7 += v; else idades.mais7 += v; });
    Object.keys(idades).forEach((k) => (idades[k] = r2(idades[k])));
    const informados = abertos.filter((o) => o.clientPaid);
    const pendencias = { total: soma(abertos, (o) => o.total), pedidos: abertos.length, informados: informados.length, valorInformados: soma(informados, (o) => o.total), idades,
      clientes: Object.values(porCli).sort((a, b) => b.total - a.total), encomendasNaoPagas: abertos.filter((o) => o.encomenda).length };

    // ---------- comparativos ----------
    const vendidoDe = (d) => soma(vivos.filter((o) => dkOf(o.createdAt) === d), (o) => o.total);
    const mesmos = [1, 2, 3, 4].map((k) => addDias(dk, -7 * k)).map((d) => ({ d, v: vendidoDe(d) })).filter((x) => x.v > 0);
    const media4 = mesmos.length ? r2(mesmos.reduce((a, x) => a + x.v, 0) / mesmos.length) : null;
    const ult7 = Array.from({ length: 7 }, (_, k) => addDias(dk, -k));
    const sem = { vendido: r2(ult7.reduce((a, d) => a + vendidoDe(d), 0)), recebido: soma(vivos.filter((o) => o.status === 'paid' && o.paidAt && ult7.includes(dkOf(o.paidAt))), (o) => o.total),
      despesas: soma(purchases.filter((c) => ult7.includes(c.date)), (c) => c.value), pedidos: vivos.filter((o) => ult7.includes(dkOf(o.createdAt))).length };
    const ontem = vendidoDe(addDias(dk, -1));
    const despesasDia = soma(purchases.filter((c) => c.date === dk), (c) => c.value);

    // ---------- clientes, encomendas, avaliações ----------
    const clientesDia = new Set(doDia.map((o) => norm(o.customer)));
    const novos = customers.filter((c) => c.createdAt && dkOf(c.createdAt) === dk).length;
    const encProx = vivos.filter((o) => o.encomenda && o.encomenda.data >= dk && o.encomenda.data <= addDias(dk, 3)).map((o) => ({ cliente: o.customer, data: o.encomenda.data, total: o.total, pago: o.status === 'paid', itens: (o.items || []).map((i) => i.qty + '× ' + i.name + (i.flavor ? ' (' + i.flavor + ')' : '')).join(', '), obs: o.encomenda.obs || '' })).sort((a, b) => a.data.localeCompare(b.data));
    const avDia = reviews.filter((r) => r.createdAt && dkOf(r.createdAt) === dk);
    const avaliacoes = { novas: avDia.length, media: avDia.length ? r2(avDia.reduce((a, r) => a + r.stars, 0) / avDia.length) : null, baixas: avDia.filter((r) => r.stars <= 2).map((r) => ({ cliente: r.customer, estrelas: r.stars, comentario: r.comment || '' })), sugestoes: avDia.filter((r) => r.suggestion).map((r) => r.suggestion) };

    const rel = {
      data: dk, diaSemana: SEMANA[dowOf(dk)], geradoEm: agora,
      vendas: { pedidos: doDia.length, vendido, ticketMedio: doDia.length ? r2(vendido / doDia.length) : 0, pagos: pagosDia.length, valorPagos: soma(pagosDia, (o) => o.total), pendentes: pendDia.length, valorPendentes: soma(pendDia, (o) => o.total),
        cancelados: orders.filter((o) => o.status === 'cancelled' && dkOf(o.createdAt) === dk).length, lucroEstimado: unidVend > 0 && semCusto >= unidVend ? null : r2(lucro), itensSemCusto: semCusto, horaPico, pedidosPorHora: horas, clientes: clientesDia.size, clientesNovos: novos },
      recebido: { total: soma(recebidos, (o) => o.total), pedidos: recebidos.length, porForma },
      producao, pendencias, despesasDia, comparativo: { ontem, media4MesmoDia: media4, semana: sem }, encomendas: encProx, avaliacoes,
      topProdutos: rows.filter((L) => L.vendido > 0).slice(0, 5).map((L) => ({ nome: L.nome + (L.flavor ? ' (' + L.flavor + ')' : ''), un: L.vendido, receita: L.receita })),
    };
    rel.dicas = dicas(rel, { prod, products, vivos, dk });
    return rel;
  }

  function dicas(rel, ctx) {
    const D = [], add = (nivel, texto) => D.push({ nivel, texto });
    const v = rel.vendas, p = rel.producao, pe = rel.pendencias, c = rel.comparativo;
    if (!p.lancada) add('alerta', 'A produção de hoje não foi lançada. Lance de manhã (Fechamento do dia → Lançar produção) para o sistema mostrar sobra e valor potencial.');
    else {
      const faltou = p.rows.filter((L) => L.produzido > 0 && L.vendido >= L.produzido);
      if (faltou.length) add('dica', 'Esgotou: ' + faltou.map((L) => L.nome + (L.flavor ? ' (' + L.flavor + ')' : '') + ' (produzido ' + L.produzido + ', vendido ' + L.vendido + ')').join('; ') + '. Se houve procura depois de acabar, vale produzir mais amanhã.');
      const sobrou = p.rows.filter((L) => L.produzido >= 4 && L.vendido / L.produzido < 0.5).sort((a, b) => b.restante - a.restante);
      if (sobrou.length) add('alerta', 'Sobrou muito: ' + sobrou.slice(0, 4).map((L) => L.nome + (L.flavor ? ' (' + L.flavor + ')' : '') + ' (sobra ' + L.sobra + ' de ' + L.produzido + ', ' + money(L.restante) + ' parados)').join('; ') + '. Reduza a produção ou faça uma promoção no fim do dia.');
      if (p.valorSeVenderTudo > 0) add('ok', 'Você produziu ' + money(p.valorSeVenderTudo) + ' em vendas potenciais e vendeu ' + money(v.vendido) + (v.vendido >= p.valorSeVenderTudo ? ' (acima do potencial: parte vem de venda de produção anterior).' : ' (' + Math.round((v.vendido / p.valorSeVenderTudo) * 100) + '% do potencial).'));
      add('dica', 'Atenção: vendas feitas por fora do sistema não entram na conta. Lance-as em "Venda por fora" para a sobra ficar certa.');
    }
    if (pe.pedidos) {
      const pct = v.vendido ? Math.round((v.valorPendentes / v.vendido) * 100) : 0;
      add(pe.total >= 100 || pe.idades.d4a7 + pe.idades.mais7 > 0 ? 'alerta' : 'dica', money(pe.total) + ' pendentes em ' + pe.pedidos + ' pedido(s)' + (v.pedidos ? ' (hoje ' + pct + '% do vendido está sem pagamento)' : '') + '.' + (pe.idades.d4a7 + pe.idades.mais7 > 0 ? ' ' + money(pe.idades.d4a7 + pe.idades.mais7) + ' estão há mais de 3 dias: cobre, dê baixa se já caiu ou cancele.' : '') + (pe.clientes[0] ? ' Maior valor: ' + pe.clientes[0].cliente + ' (' + money(pe.clientes[0].total) + ').' : ''));
      if (pe.informados) add('dica', pe.informados + ' pedido(s) (' + money(pe.valorInformados) + ') em que o cliente avisou que pagou. Confira no extrato e dê a baixa em Pendentes.');
    } else add('ok', 'Nenhum pedido pendente de pagamento.');
    if (c.media4MesmoDia && v.pedidos) {
      const d = Math.round(((v.vendido - c.media4MesmoDia) / c.media4MesmoDia) * 100);
      add(d <= -15 ? 'alerta' : d >= 15 ? 'ok' : 'dica', 'Vendas ' + (d >= 0 ? d + '% acima' : Math.abs(d) + '% abaixo') + ' da média dos últimos 4 ' + rel.diaSemana.replace('-feira', '') + 's (' + money(c.media4MesmoDia) + ').' + (d <= -15 ? ' Vale divulgar o cardápio do dia no grupo mais cedo.' : ''));
    }
    if (v.pedidos >= 3) add('dica', 'Ticket médio de ' + money(v.ticketMedio) + (v.horaPico != null ? '; maior movimento às ' + v.horaPico + 'h (' + v.pedidosPorHora[v.horaPico] + ' pedidos). Deixe a produção pronta antes desse horário' : '') + '. Combos e a promoção "leve 2" ajudam a subir o ticket.');
    const margens = (p.rows.length ? p.rows : []).filter((L) => L.vendido > 0 && L.custo > 0 && L.preco > 0).map((L) => ({ L, m: (L.preco - L.custo) / L.preco })).filter((x) => x.m < 0.35);
    if (margens.length) add('alerta', 'Margem baixa (abaixo de 35%): ' + margens.slice(0, 3).map((x) => x.L.nome + ' (' + Math.round(x.m * 100) + '%)').join('; ') + '. Revise preço ou custo.');
    if (v.itensSemCusto > 0) add('dica', 'Há itens vendidos sem custo cadastrado (' + v.itensSemCusto + ' un): o lucro de hoje está subestimado. Cadastre o custo em Produtos.');
    const dinheiro = rel.recebido.total;
    if (rel.despesasDia > 0 || c.semana.despesas > 0) {
      const pct = c.semana.recebido > 0 ? Math.round((c.semana.despesas / c.semana.recebido) * 100) : null;
      add(pct != null && pct > 60 ? 'alerta' : 'dica', 'Compras da semana: ' + money(c.semana.despesas) + (pct != null ? ' (' + pct + '% do recebido na semana, ' + money(c.semana.recebido) + ')' : '') + (pct != null && pct > 60 ? '. Está alto: confira desperdício e preços dos fornecedores.' : '.'));
    } else if (v.pedidos) add('dica', 'Nenhuma compra lançada na semana. Lance as despesas em Compras para o resultado mostrar o lucro real.');
    const cartao = rel.recebido.porForma['Cartão online'] || 0;
    if (dinheiro > 0 && cartao / dinheiro > 0.5) add('dica', 'Mais da metade do recebido foi no cartão online (' + money(cartao) + '). Confira no app da InfinitePay as taxas e incentive o Pix quando fizer sentido.');
    const amanha = rel.encomendas.filter((e) => e.data === addDias(rel.data, 1));
    if (amanha.length) add('dica', 'Encomendas para amanhã: ' + amanha.map((e) => e.cliente + ' (' + (e.pago ? 'paga' : 'NÃO paga: não fazer ainda') + ')').join('; ') + '.');
    if (rel.avaliacoes.baixas.length) add('alerta', 'Avaliação baixa hoje: ' + rel.avaliacoes.baixas.map((b) => b.cliente + ' (' + b.estrelas + '★' + (b.comentario ? ': "' + b.comentario.slice(0, 80) + '"' : '') + ')').join('; ') + '. Vale responder ao cliente.');
    if (rel.avaliacoes.sugestoes.length) add('dica', 'Sugestões de lanche dos clientes hoje: ' + rel.avaliacoes.sugestoes.slice(0, 5).join(', ') + '.');
    if (v.clientesNovos) add('ok', v.clientesNovos + ' cliente(s) novo(s) hoje.');
    if (!v.pedidos) add('alerta', 'Nenhum pedido no sistema hoje. Se houve venda por fora, lance em "Venda por fora".');
    const ordem = { alerta: 0, dica: 1, ok: 2 };
    return D.sort((a, b) => ordem[a.nivel] - ordem[b.nivel]);
  }

  /* ---------- saídas ---------- */
  const ico = { alerta: '⚠️', dica: '💡', ok: '✅' };
  function texto(rel) {
    const v = rel.vendas, p = rel.producao, pe = rel.pendencias, rc = rel.recebido, L = [];
    L.push('📊 *Fechamento do dia · ' + rel.diaSemana + ', ' + dmy(rel.data) + '*', '', '*PRODUÇÃO*');
    L.push(p.lancada ? 'Produzido: ' + p.unidades + ' un · valor se vender tudo: *' + money(p.valorSeVenderTudo) + '*' : 'Produção não lançada hoje.');
    L.push('', '*VENDAS DO DIA*', 'Pedidos: ' + v.pedidos + ' · vendido: *' + money(v.vendido) + '* · ticket médio ' + money(v.ticketMedio));
    L.push('Pagos: ' + money(v.valorPagos) + ' (' + v.pagos + ') · sem pagamento: ' + money(v.valorPendentes) + ' (' + v.pendentes + ')');
    L.push('Lucro estimado: ' + (v.lucroEstimado == null ? '— (cadastre o custo dos produtos)' : money(v.lucroEstimado) + (v.itensSemCusto ? ' (faltam custos de alguns itens)' : '')));
    L.push('', '*RECEBIDO HOJE*', 'Total: *' + money(rc.total) + '* (' + rc.pedidos + ' baixas)' + (Object.keys(rc.porForma).length ? ' · ' + Object.entries(rc.porForma).map(([k, x]) => k + ' ' + money(x)).join(' · ') : ''));
    L.push('', '*PENDENTE DE PAGAMENTO (total em aberto)*', money(pe.total) + ' em ' + pe.pedidos + ' pedido(s)' + (pe.informados ? ' · ' + pe.informados + ' com pagamento informado (conferir)' : ''));
    pe.clientes.slice(0, 5).forEach((c) => L.push('• ' + c.cliente + ': ' + money(c.total) + ' (' + c.pedidos + ' ped., ' + c.maisAntigoDias + ' dia(s))'));
    if (p.rows.some((r) => r.produzido || r.vendido)) { L.push('', '*PRODUZIDO × VENDIDO*'); p.rows.filter((r) => r.produzido || r.vendido).forEach((r) => L.push('• ' + r.nome + (r.flavor ? ' (' + r.flavor + ')' : '') + ': prod ' + r.produzido + ' · vend ' + r.vendido + ' · sobra ' + r.sobra)); }
    if (rel.dicas.length) { L.push('', '*DICAS DO ESPECIALISTA*'); rel.dicas.forEach((d) => L.push(ico[d.nivel] + ' ' + d.texto)); }
    return L.join('\n');
  }

  function html(rel, o) {
    o = o || {}; const v = rel.vendas, p = rel.producao, pe = rel.pendencias, rc = rel.recebido;
    const card = (t, val, sub) => '<div class="c"><span>' + esc(t) + '</span><b>' + esc(val) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</div>';
    const tabProd = p.rows.filter((r) => r.produzido || r.vendido).map((r) => '<tr><td>' + esc(r.nome + (r.flavor ? ' (' + r.flavor + ')' : '')) + '</td><td class="n">' + r.produzido + '</td><td class="n">' + r.vendido + '</td><td class="n ' + (r.sobra < 0 ? 'neg' : '') + '">' + r.sobra + '</td><td class="n">' + money(r.potencial) + '</td><td class="n">' + money(r.receita) + '</td></tr>').join('');
    const tabPend = pe.clientes.slice(0, 12).map((c) => '<tr><td>' + esc(c.cliente) + '</td><td class="n">' + c.pedidos + '</td><td class="n">' + c.maisAntigoDias + ' dia(s)</td><td class="n">' + money(c.total) + '</td></tr>').join('');
    return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Fechamento ' + dmy(rel.data) + '</title><style>@page{margin:12mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1d1a14;margin:0;font-size:12px}' +
      'header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #b8923a;padding-bottom:10px;margin-bottom:12px}header img{width:60px;height:60px;border-radius:50%}h1{margin:0;font-size:20px}header small{color:#6b5f48;display:block;margin-top:3px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#8a6a1c;border-bottom:1px solid #d8c9a0;padding-bottom:3px;margin:16px 0 8px}' +
      '.g{display:flex;gap:8px;flex-wrap:wrap}.c{flex:1;min-width:130px;border:1px solid #d8c9a0;border-radius:8px;padding:8px 10px}.c span{color:#6b5f48;font-size:11px;display:block}.c b{font-size:16px;display:block;margin-top:2px}.c small{color:#6b5f48;font-size:10px}' +
      'table{width:100%;border-collapse:collapse}th,td{padding:5px 6px;border-bottom:1px solid #e3dcc8;text-align:left}th{font-size:10px;text-transform:uppercase;color:#6b5f48}td.n,th.n{text-align:right;white-space:nowrap}.neg{color:#b02a2a}' +
      '.d{padding:7px 10px;border-left:4px solid #b8923a;background:#f9f4e6;margin:0 0 6px;break-inside:avoid}.d.alerta{border-color:#c0392b;background:#fdecea}.d.ok{border-color:#2e8b57;background:#eaf6ef}footer{margin-top:14px;color:#6b5f48;font-size:10px}</style></head><body>' +
      '<header>' + (o.logoUrl ? '<img src="' + esc(o.logoUrl) + '" alt="">' : '') + '<div><h1>Fechamento do dia</h1><small>L&amp;M Lanches · ' + esc(rel.diaSemana) + ', ' + dmy(rel.data) + '</small></div></header>' +
      '<h2>Resumo</h2><div class="g">' + card('Produzido', p.lancada ? p.unidades + ' un' : 'não lançado') + card('Valor se vender tudo', money(p.valorSeVenderTudo), 'produção × preço') + card('Vendido no dia', money(v.vendido), v.pedidos + ' pedidos · ticket ' + money(v.ticketMedio)) + card('Recebido hoje', money(rc.total), rc.pedidos + ' baixa(s)') + card('Pendente (total)', money(pe.total), pe.pedidos + ' pedido(s)') + card('Lucro estimado', v.lucroEstimado == null ? '—' : money(v.lucroEstimado), v.lucroEstimado == null ? 'cadastre o custo dos produtos' : v.itensSemCusto ? 'faltam custos de alguns itens' : 'vendas − custo') + '</div>' +
      (tabProd ? '<h2>Produção × vendas</h2><table><tr><th>Produto</th><th class="n">Produzido</th><th class="n">Vendido</th><th class="n">Sobra</th><th class="n">Potencial</th><th class="n">Receita</th></tr>' + tabProd + '</table>' : '') +
      '<h2>Recebido por forma de pagamento</h2>' + (Object.keys(rc.porForma).length ? '<div class="g">' + Object.entries(rc.porForma).map(([k, x]) => card(k, money(x))).join('') + '</div>' : '<p>Nenhuma baixa hoje.</p>') +
      '<h2>Pendentes de pagamento</h2>' + (tabPend ? '<table><tr><th>Cliente</th><th class="n">Pedidos</th><th class="n">Mais antigo</th><th class="n">Valor</th></tr>' + tabPend + '</table>' : '<p>Nenhum pedido pendente.</p>') +
      (rel.dicas.length ? '<h2>Dicas do especialista</h2>' + rel.dicas.map((d) => '<div class="d ' + d.nivel + '">' + ico[d.nivel] + ' ' + esc(d.texto) + '</div>').join('') : '') +
      '<footer>Gerado em ' + new Date(rel.geradoEm + BRT).toISOString().replace('T', ' ').slice(0, 16) + ' (horário de Brasília). Pedidos cancelados não entram. Vendas por fora do sistema só entram se lançadas.</footer></body></html>';
  }

  return { calcular, texto, html, dkOf, addDias, hoje, money, dmy };
});
