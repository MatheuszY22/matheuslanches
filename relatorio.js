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

  /* ---------- relatório de um PERÍODO (por padrão: do início do sistema até hoje; ignora o corte de 20/10) ---------- */
  function periodo(dados, de, ate, agora) {
    agora = agora || Date.now();
    const orders = dados.orders || [], compras = dados.purchases || [], products = dados.products || [], customers = dados.customers || [], reviews = dados.reviews || [];
    const prod = {}; products.forEach((p) => (prod[p.id] = p));
    const custo = (i) => Number(i.cost || prod[i.productId]?.cost || 0);
    const primeira = orders.length ? dkOf(Math.min(...orders.map((o) => Number(o.createdAt)))) : hoje();
    de = de || primeira; ate = ate || dkOf(agora);
    const emP = (t) => { const d = dkOf(t); return d >= de && d <= ate; };
    const ped = orders.filter((o) => emP(o.createdAt)), vivos = ped.filter((o) => o.status !== 'cancelled'), canc = ped.filter((o) => o.status === 'cancelled');
    const pagos = vivos.filter((o) => o.status === 'paid'), abertos = vivos.filter((o) => o.status !== 'paid');
    const S = (l, f) => r2(l.reduce((a, x) => a + f(x), 0));
    const vendido = S(vivos, (o) => o.total), recebido = S(pagos, (o) => o.total), pendente = S(abertos, (o) => o.total);

    // por mês
    const meses = {}; const mes = (k) => (meses[k] ||= { mes: k, pedidos: 0, vendido: 0, recebido: 0, pendente: 0, despesas: 0, dias: new Set() });
    vivos.forEach((o) => { const m = mes(dkOf(o.createdAt).slice(0, 7)); m.pedidos++; m.vendido = r2(m.vendido + o.total); m.dias.add(dkOf(o.createdAt)); if (o.status === 'paid') m.recebido = r2(m.recebido + o.total); else m.pendente = r2(m.pendente + o.total); });
    const cp = compras.filter((c) => c.date >= de && c.date <= ate); cp.forEach((c) => { const m = mes(String(c.date).slice(0, 7)); m.despesas = r2(m.despesas + Number(c.value)); });
    const porMes = Object.values(meses).sort((a, b) => a.mes.localeCompare(b.mes)).map((m) => ({ ...m, diasComVenda: m.dias.size, dias: undefined }));

    // produtos
    const pr = {}; let lucro = 0, semCusto = 0, unidades = 0;
    vivos.forEach((o) => (o.items || []).forEach((i) => { const L = (pr[i.name] ||= { nome: i.name, un: 0, receita: 0, custo: 0, semCusto: false }); const q = Number(i.qty || 0), c = custo(i); L.un += q; L.receita = r2(L.receita + receitaItem(i)); L.custo = r2(L.custo + c * q); if (!c) { L.semCusto = true; semCusto += q; } unidades += q; lucro += receitaItem(i) - c * q; }));
    const produtos = Object.values(pr).sort((a, b) => b.receita - a.receita);
    const nuncaVendidos = products.filter((p) => p.active !== false && !pr[p.name]).map((p) => p.name);

    // clientes
    const cl = {}; vivos.forEach((o) => { const k = norm(o.customer); const c = (cl[k] ||= { cliente: o.customer, pedidos: 0, vendido: 0, pendente: 0, ultima: '' }); c.pedidos++; c.vendido = r2(c.vendido + o.total); if (o.status !== 'paid') c.pendente = r2(c.pendente + o.total); const d = dkOf(o.createdAt); if (d > c.ultima) c.ultima = d; });
    const clientes = Object.values(cl).sort((a, b) => b.vendido - a.vendido);
    const recorrentes = clientes.filter((c) => c.pedidos >= 2).length;
    const inativos = clientes.filter((c) => c.ultima && Math.floor((new Date(ate + 'T12:00:00Z') - new Date(c.ultima + 'T12:00:00Z')) / DIA) > 14 && c.pedidos >= 2).length;

    // dias, semana, horas, formas
    const porDia = {}; vivos.forEach((o) => { const d = dkOf(o.createdAt); porDia[d] = r2((porDia[d] || 0) + o.total); });
    const dias = Object.entries(porDia).map(([d, v]) => ({ data: d, vendido: v })).sort((a, b) => b.vendido - a.vendido);
    const sem = Array.from({ length: 7 }, (_, d) => ({ dia: SEMANA[d], total: 0, dias: 0 })); dias.forEach((x) => { const s = sem[dowOf(x.data)]; s.total = r2(s.total + x.vendido); s.dias++; });
    const semanaMedia = sem.map((s) => ({ dia: s.dia, media: s.dias ? r2(s.total / s.dias) : 0, dias: s.dias }));
    const horas = Array(24).fill(0); vivos.forEach((o) => { horas[horaOf(o.createdAt)]++; });
    const formas = {}; pagos.forEach((o) => { const f = forma(o); formas[f] = r2((formas[f] || 0) + Number(o.total)); });
    const idades = { ate3: 0, d4a7: 0, d8a30: 0, mais30: 0 }; abertos.forEach((o) => { const d = Math.floor((agora - Number(o.createdAt)) / DIA), v = Number(o.total); if (d <= 3) idades.ate3 += v; else if (d <= 7) idades.d4a7 += v; else if (d <= 30) idades.d8a30 += v; else idades.mais30 += v; });
    Object.keys(idades).forEach((k) => (idades[k] = r2(idades[k])));
    const devedores = clientes.filter((c) => c.pendente > 0).sort((a, b) => b.pendente - a.pendente);

    // despesas
    const cat = {}; cp.forEach((c) => { cat[c.category || 'Outros'] = r2((cat[c.category || 'Outros'] || 0) + Number(c.value)); });
    const despesas = { total: S(cp, (c) => c.value), lancamentos: cp.length, porCategoria: cat };

    // semanas (tendência)
    const ult = (n) => { const ini = addDias(ate, -(7 * n - 1)); return S(vivos.filter((o) => { const d = dkOf(o.createdAt); return d >= ini && d <= ate; }), (o) => o.total); };
    const q4 = ult(4), q8 = ult(8) - q4;
    const av = { total: reviews.length, media: reviews.length ? r2(reviews.reduce((a, r) => a + r.stars, 0) / reviews.length) : null, baixas: reviews.filter((r) => r.stars <= 2).length, sugestoes: reviews.filter((r) => r.suggestion).map((r) => r.suggestion) };
    const corte = Number(dados.resetAt || 0), antes = corte ? vivos.filter((o) => Number(o.createdAt) < corte) : [];
    const pendenteAntesCorte = r2(antes.filter((o) => o.status !== 'paid').reduce((a, o) => a + o.total, 0));

    const rel = { de, ate, geradoEm: agora, diasNoPeriodo: Math.round((new Date(ate + 'T12:00:00Z') - new Date(de + 'T12:00:00Z')) / DIA) + 1, diasComVenda: dias.length, corte: corte ? dkOf(corte) : null,
      vendas: { pedidos: vivos.length, vendido, recebido, pendente, cancelados: canc.length, valorCancelados: S(canc, (o) => o.total), ticketMedio: vivos.length ? r2(vendido / vivos.length) : 0, mediaPorDiaComVenda: dias.length ? r2(vendido / dias.length) : 0, unidades,
        lucroEstimado: unidades > 0 && semCusto >= unidades ? null : r2(lucro), unidadesSemCusto: semCusto, pctRecebido: vendido ? Math.round((recebido / vendido) * 100) : 0 },
      porMes, produtos, nuncaVendidos, clientes: { distintos: clientes.length, recorrentes, inativos, novosCadastros: customers.filter((c) => c.createdAt && emP(c.createdAt)).length, top: clientes.slice(0, 10) }, formas, semana: semanaMedia, melhoresDias: dias.slice(0, 5), pisoDias: dias.slice(-3).reverse(),
      horas, horaPico: Math.max(...horas) > 0 ? horas.indexOf(Math.max(...horas)) : null, pendencias: { total: pendente, pedidos: abertos.length, idades, devedores: devedores.slice(0, 10), antesDoCorte: pendenteAntesCorte, informados: abertos.filter((o) => o.clientPaid).length, valorInformados: S(abertos.filter((o) => o.clientPaid), (o) => o.total) },
      despesas, avaliacoes: av, tendencia: { ultimas4: q4, anteriores4: r2(q8) } };
    rel.dicas = dicasPeriodo(rel);
    return rel;
  }

  function dicasPeriodo(rel) {
    const D = [], add = (n, t) => D.push({ nivel: n, texto: t }), v = rel.vendas, pe = rel.pendencias, c = rel.clientes;
    const inad = v.vendido ? Math.round((pe.total / v.vendido) * 100) : 0;
    add(inad > 15 ? 'alerta' : 'dica', 'Inadimplência: ' + money(pe.total) + ' (' + inad + '% de tudo que foi vendido) está sem pagamento, em ' + pe.pedidos + ' pedido(s). ' + (pe.idades.mais30 + pe.idades.d8a30 > 0 ? money(pe.idades.mais30 + pe.idades.d8a30) + ' têm mais de 7 dias. ' : '') + (pe.informados ? pe.informados + ' pedidos (' + money(pe.valorInformados) + ') são de clientes que avisaram que pagaram: confira o extrato e dê baixa, pois parte disso já pode ter sido recebida.' : 'Cobre ou cancele os antigos.'));
    if (pe.devedores.length) add('dica', 'Maiores valores em aberto: ' + pe.devedores.slice(0, 5).map((d) => d.cliente + ' ' + money(d.pendente)).join('; ') + '.');
    const tx = v.pedidos + v.cancelados ? Math.round((v.cancelados / (v.pedidos + v.cancelados)) * 100) : 0;
    if (tx >= 8) add('alerta', tx + '% dos pedidos foram cancelados (' + v.cancelados + '). Costuma ser pagamento que não concluiu ou pedido refeito: vale simplificar o pagamento.');
    if (rel.tendencia.anteriores4 > 0) { const d = Math.round(((rel.tendencia.ultimas4 - rel.tendencia.anteriores4) / rel.tendencia.anteriores4) * 100); add(d <= -10 ? 'alerta' : d >= 10 ? 'ok' : 'dica', 'Últimas 4 semanas: ' + money(rel.tendencia.ultimas4) + ' vendidos, ' + (d >= 0 ? d + '% a mais' : Math.abs(d) + '% a menos') + ' que as 4 semanas anteriores (' + money(rel.tendencia.anteriores4) + ').'); }
    const dd = rel.semana.filter((s) => s.dias >= 2).sort((a, b) => b.media - a.media);
    if (dd.length >= 3) add('dica', 'Melhor dia da semana: ' + dd[0].dia + ' (média ' + money(dd[0].media) + '). Mais fraco: ' + dd[dd.length - 1].dia + ' (média ' + money(dd[dd.length - 1].media) + '). Capriche na produção no forte e faça promoção no fraco.');
    if (rel.horaPico != null) add('dica', 'Maior movimento de pedidos às ' + rel.horaPico + 'h. Deixe a produção pronta antes e divulgue o cardápio no grupo mais cedo.');
    if (rel.produtos.length >= 3) { const t = rel.produtos.slice(0, 3); add('ok', 'Campeões de receita: ' + t.map((p) => p.nome + ' (' + money(p.receita) + ', ' + p.un + ' un)').join('; ') + '. Garanta estoque e destaque no cardápio.'); }
    if (rel.nuncaVendidos.length) add('dica', 'Produtos ativos que nunca venderam: ' + rel.nuncaVendidos.slice(0, 8).join(', ') + '. Reveja foto/preço ou retire do cardápio.');
    const top5 = c.top.slice(0, 5).reduce((a, x) => a + x.vendido, 0), conc = v.vendido ? Math.round((top5 / v.vendido) * 100) : 0;
    if (conc >= 35) add('dica', 'Seus 5 maiores clientes respondem por ' + conc + '% das vendas. Cuide bem deles (recompensa, avisos) e traga novos.');
    if (c.inativos > 0) add('dica', c.inativos + ' cliente(s) que compravam repetido não voltam há mais de 14 dias. Mande uma mensagem com a promoção do dia.');
    if (rel.despesas.lancamentos === 0) add('alerta', 'Nenhuma despesa lançada no período, então o lucro real é desconhecido. Lance as compras em Compras (ingredientes, embalagens, gás).');
    else { const res = v.recebido - rel.despesas.total; add(res < 0 ? 'alerta' : 'dica', 'Despesas lançadas: ' + money(rel.despesas.total) + ' contra ' + money(v.recebido) + ' recebidos: resultado de caixa ' + money(res) + '. Só vale se todas as compras estiverem lançadas.'); }
    if (v.lucroEstimado == null) add('alerta', 'Cadastre o custo unitário dos produtos (Produtos → Editar). Sem isso não dá para saber a margem de cada item nem o lucro.');
    else if (v.unidadesSemCusto) add('dica', v.unidadesSemCusto + ' unidades vendidas sem custo cadastrado: o lucro estimado está superestimado.');
    if (pe.antesDoCorte > 0) add('dica', 'Dos pendentes, ' + money(pe.antesDoCorte) + ' são de antes do corte de 20/10 (quando vendas e estoque foram zerados). Esses pedidos antigos não aparecem na aba Pendentes: decida se ainda vale cobrar.');
    if (rel.avaliacoes.media != null) add(rel.avaliacoes.media < 4 ? 'alerta' : 'ok', 'Avaliação média dos clientes: ' + rel.avaliacoes.media + ' estrelas (' + rel.avaliacoes.total + ' avaliações' + (rel.avaliacoes.baixas ? ', ' + rel.avaliacoes.baixas + ' baixas' : '') + ').');
    if (rel.avaliacoes.sugestoes.length) add('dica', 'Lanches que os clientes pediram: ' + [...new Set(rel.avaliacoes.sugestoes.map((s) => s.trim()).filter(Boolean))].slice(0, 10).join(', ') + '.');
    const ordem = { alerta: 0, dica: 1, ok: 2 };
    return D.sort((a, b) => ordem[a.nivel] - ordem[b.nivel]);
  }

  function textoPeriodo(rel) {
    const v = rel.vendas, pe = rel.pendencias, L = [];
    L.push('📚 *Relatório desde o início · ' + dmy(rel.de) + ' a ' + dmy(rel.ate) + '*', '(' + rel.diasNoPeriodo + ' dias, ' + rel.diasComVenda + ' com vendas)', '', '*RESUMO*');
    L.push('Pedidos: ' + v.pedidos + ' · vendido: *' + money(v.vendido) + '* · ticket médio ' + money(v.ticketMedio));
    L.push('Recebido: *' + money(v.recebido) + '* (' + v.pctRecebido + '%) · pendente: *' + money(v.pendente) + '*');
    L.push('Média por dia com venda: ' + money(v.mediaPorDiaComVenda) + ' · cancelados: ' + v.cancelados + ' · unidades: ' + v.unidades);
    L.push('Despesas lançadas: ' + money(rel.despesas.total) + ' · lucro estimado: ' + (v.lucroEstimado == null ? '— (faltam custos)' : money(v.lucroEstimado)));
    L.push('', '*POR MÊS*'); rel.porMes.forEach((m) => L.push('• ' + m.mes.split('-').reverse().join('/') + ': ' + m.pedidos + ' ped. · vendido ' + money(m.vendido) + ' · recebido ' + money(m.recebido) + ' · pendente ' + money(m.pendente) + ' · desp. ' + money(m.despesas)));
    L.push('', '*TOP PRODUTOS (receita)*'); rel.produtos.slice(0, 8).forEach((p) => L.push('• ' + p.nome + ': ' + p.un + ' un · ' + money(p.receita)));
    L.push('', '*TOP CLIENTES*'); rel.clientes.top.slice(0, 5).forEach((c) => L.push('• ' + c.cliente + ': ' + c.pedidos + ' ped. · ' + money(c.vendido) + (c.pendente ? ' (pendente ' + money(c.pendente) + ')' : '')));
    L.push('', '*PENDENTES*', money(pe.total) + ' em ' + pe.pedidos + ' pedidos · ' + pe.informados + ' com pagamento informado (' + money(pe.valorInformados) + ')');
    if (rel.dicas.length) { L.push('', '*DICAS DO ESPECIALISTA*'); rel.dicas.forEach((d) => L.push(ico[d.nivel] + ' ' + d.texto)); }
    return L.join('\n');
  }

  function htmlPeriodo(rel, o) {
    o = o || {}; const v = rel.vendas, pe = rel.pendencias;
    const card = (t, val, sub) => '<div class="c"><span>' + esc(t) + '</span><b>' + esc(val) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</div>';
    const maxMes = Math.max(...rel.porMes.map((m) => m.vendido), 1);
    const linhasMes = rel.porMes.map((m) => '<tr><td>' + esc(m.mes.split('-').reverse().join('/')) + '</td><td class="n">' + m.pedidos + '</td><td class="n">' + money(m.vendido) + '</td><td class="n">' + money(m.recebido) + '</td><td class="n">' + money(m.pendente) + '</td><td class="n">' + money(m.despesas) + '</td><td><i class="b" style="width:' + Math.round((m.vendido / maxMes) * 100) + '%"></i></td></tr>').join('');
    const prods = rel.produtos.slice(0, 12).map((p) => '<tr><td>' + esc(p.nome) + '</td><td class="n">' + p.un + '</td><td class="n">' + money(p.receita) + '</td><td class="n">' + (p.custo ? Math.round(((p.receita - p.custo) / p.receita) * 100) + '%' : '—') + '</td></tr>').join('');
    const cls = rel.clientes.top.map((c) => '<tr><td>' + esc(c.cliente) + '</td><td class="n">' + c.pedidos + '</td><td class="n">' + money(c.vendido) + '</td><td class="n">' + (c.pendente ? money(c.pendente) : '—') + '</td></tr>').join('');
    const dev = pe.devedores.map((c) => '<tr><td>' + esc(c.cliente) + '</td><td class="n">' + c.pedidos + '</td><td class="n">' + money(c.pendente) + '</td></tr>').join('');
    const sem = rel.semana.map((s) => '<tr><td>' + esc(s.dia) + '</td><td class="n">' + s.dias + '</td><td class="n">' + money(s.media) + '</td></tr>').join('');
    const forma2 = Object.entries(rel.formas).map(([k, x]) => card(k, money(x))).join('');
    const cat = Object.entries(rel.despesas.porCategoria).map(([k, x]) => card(k, money(x))).join('');
    return '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>Relatório desde o início</title><style>@page{margin:12mm}*{box-sizing:border-box}body{font-family:Arial,Helvetica,sans-serif;color:#1d1a14;margin:0;font-size:12px}' +
      'header{display:flex;align-items:center;gap:14px;border-bottom:3px solid #b8923a;padding-bottom:10px;margin-bottom:12px}header img{width:60px;height:60px;border-radius:50%}h1{margin:0;font-size:20px}header small{color:#6b5f48;display:block;margin-top:3px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.08em;color:#8a6a1c;border-bottom:1px solid #d8c9a0;padding-bottom:3px;margin:16px 0 8px;break-after:avoid}' +
      '.g{display:flex;gap:8px;flex-wrap:wrap}.c{flex:1;min-width:130px;border:1px solid #d8c9a0;border-radius:8px;padding:8px 10px}.c span{color:#6b5f48;font-size:11px;display:block}.c b{font-size:16px;display:block;margin-top:2px}.c small{color:#6b5f48;font-size:10px}' +
      'table{width:100%;border-collapse:collapse}th,td{padding:5px 6px;border-bottom:1px solid #e3dcc8;text-align:left}th{font-size:10px;text-transform:uppercase;color:#6b5f48}td.n,th.n{text-align:right;white-space:nowrap}.b{display:block;height:8px;background:#b8923a;border-radius:4px}' +
      '.d{padding:7px 10px;border-left:4px solid #b8923a;background:#f9f4e6;margin:0 0 6px;break-inside:avoid}.d.alerta{border-color:#c0392b;background:#fdecea}.d.ok{border-color:#2e8b57;background:#eaf6ef}.two{display:flex;gap:16px}.two>div{flex:1}footer{margin-top:14px;color:#6b5f48;font-size:10px}</style></head><body>' +
      '<header>' + (o.logoUrl ? '<img src="' + esc(o.logoUrl) + '" alt="">' : '') + '<div><h1>Relatório desde o início do sistema</h1><small>L&amp;M Lanches · ' + dmy(rel.de) + ' a ' + dmy(rel.ate) + ' · ' + rel.diasNoPeriodo + ' dias (' + rel.diasComVenda + ' com vendas)</small></div></header>' +
      '<h2>Resumo geral</h2><div class="g">' + card('Vendido', money(v.vendido), v.pedidos + ' pedidos · ticket ' + money(v.ticketMedio)) + card('Recebido', money(v.recebido), v.pctRecebido + '% do vendido') + card('Pendente', money(v.pendente), pe.pedidos + ' pedido(s)') + card('Despesas lançadas', money(rel.despesas.total), rel.despesas.lancamentos + ' lançamentos') + card('Lucro estimado', v.lucroEstimado == null ? '—' : money(v.lucroEstimado), v.lucroEstimado == null ? 'faltam custos' : v.unidadesSemCusto ? 'faltam custos de alguns itens' : 'vendas − custo') + card('Média por dia com venda', money(v.mediaPorDiaComVenda), v.unidades + ' unidades · ' + v.cancelados + ' cancelados') + '</div>' +
      '<h2>Mês a mês</h2><table><tr><th>Mês</th><th class="n">Pedidos</th><th class="n">Vendido</th><th class="n">Recebido</th><th class="n">Pendente</th><th class="n">Despesas</th><th style="width:22%"></th></tr>' + linhasMes + '</table>' +
      '<h2>Produtos que mais rendem</h2><table><tr><th>Produto</th><th class="n">Unid.</th><th class="n">Receita</th><th class="n">Margem</th></tr>' + prods + '</table>' +
      '<div class="two"><div><h2>Melhores clientes</h2><table><tr><th>Cliente</th><th class="n">Ped.</th><th class="n">Vendido</th><th class="n">Pendente</th></tr>' + cls + '</table></div><div><h2>Média por dia da semana</h2><table><tr><th>Dia</th><th class="n">Dias</th><th class="n">Média</th></tr>' + sem + '</table></div></div>' +
      '<h2>Recebido por forma de pagamento</h2><div class="g">' + (forma2 || '<p>Sem baixas.</p>') + '</div>' +
      '<h2>Pendentes de pagamento · ' + money(pe.total) + '</h2><div class="g">' + card('Até 3 dias', money(pe.idades.ate3)) + card('4 a 7 dias', money(pe.idades.d4a7)) + card('8 a 30 dias', money(pe.idades.d8a30)) + card('Mais de 30 dias', money(pe.idades.mais30)) + card('Cliente avisou que pagou', money(pe.valorInformados), pe.informados + ' pedido(s)') + '</div><table style="margin-top:8px"><tr><th>Cliente</th><th class="n">Pedidos</th><th class="n">Em aberto</th></tr>' + dev + '</table>' +
      (cat ? '<h2>Despesas por categoria</h2><div class="g">' + cat + '</div>' : '') +
      (rel.dicas.length ? '<h2>Dicas do especialista</h2>' + rel.dicas.map((d) => '<div class="d ' + d.nivel + '">' + ico[d.nivel] + ' ' + esc(d.texto) + '</div>').join('') : '') +
      '<footer>Inclui todos os pedidos desde o início do sistema' + (rel.corte ? ', inclusive os anteriores ao corte de ' + dmy(rel.corte) + ' (quando o estoque e os relatórios foram zerados)' : '') + '. Pedidos cancelados não entram nos valores. Vendas por fora do sistema só entram se lançadas. Gerado em ' + new Date(rel.geradoEm + BRT).toISOString().replace('T', ' ').slice(0, 16) + '.</footer></body></html>';
  }

  return { calcular, texto, html, periodo, textoPeriodo, htmlPeriodo, dkOf, addDias, hoje, money, dmy };
});
