/* producao.js — aba "Produção" do relatório de migrações.
 *
 * Lê producao.json (gerado por scripts/gerar-producao.js a partir dos logs do worker e
 * do entregues.json) e desenha KPIs, gráficos e tabelas. É estática: não fala com o
 * portal e não precisa de login.
 *
 * Fica num IIFE porque o script da aba Solicitações declara globais (const $, CHARTS…)
 * e scripts clássicos compartilham o mesmo escopo léxico — redeclarar quebraria a página.
 */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const NOMES_MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const STATUS = ['CONCLUIDO', 'ERRO', 'CANCELADO', 'PROCESSANDO'];
  const COR_STATUS = { CONCLUIDO: '#1fa971', ERRO: '#e0574c', CANCELADO: '#9aa0ad', PROCESSANDO: '#2f6fd0' };
  const FAIXAS_DUR = [
    ['até 30 s', 30], ['30 s – 2 min', 120], ['2 – 10 min', 600], ['10 – 60 min', 3600], ['mais de 1 h', Infinity]
  ];
  const CORES_DUR = ['#1fa971', '#4cb98c', '#2f6fd0', '#f6a21e', '#e0574c'];
  const TOP_SISTEMAS = 12;

  let DADOS = null;
  let carregando = null;
  const CHARTS = {};

  /* ── formatação ─────────────────────────────────────────────────────────── */
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function fmtInt(n) { return Number(n || 0).toLocaleString('pt-BR'); }
  function fmtDec(n) { return n === null || n === undefined ? '—' : n.toFixed(1).replace('.', ','); }
  function pct(n, t) { return t ? (100 * n / t).toFixed(1).replace('.', ',') + '%' : '—'; }
  function fmtDur(seg) {
    if (seg === null || seg === undefined || isNaN(seg)) return '—';
    const s = Math.round(seg);
    return String(Math.floor(s / 3600)).padStart(2, '0') + ':' +
           String(Math.floor((s % 3600) / 60)).padStart(2, '0') + ':' +
           String(s % 60).padStart(2, '0');
  }
  function mediana(v) {
    if (!v.length) return null;
    const s = v.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function mesLabel(ym) { return NOMES_MES[+ym.slice(5, 7) - 1] + '/' + ym.slice(0, 4); }
  function dataBR(iso) { return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : '—'; }
  // Chave estável do log (sem o _STATUS, que muda de PROCESSANDO para CONCLUIDO).
  function semStatus(nome) { return String(nome || '').replace(/_[A-Z]+\.log$/, ''); }
  function contar(lista, chave) {
    const m = new Map();
    lista.forEach(x => { const k = chave(x); if (k) m.set(k, (m.get(k) || 0) + 1); });
    return m;
  }
  function soma(lista, fn) { return lista.reduce((s, x) => s + fn(x), 0); }
  function duracoes(jobs) { return jobs.filter(j => j.duracaoSeg !== null).map(j => j.duracaoSeg); }

  /* ── abas ───────────────────────────────────────────────────────────────── */
  // Três abas: sol (Solicitações), prod (Produção, estática) e dev (Desenvolvimentos, ao vivo).
  const ABAS = { sol: { nav: 'navSol', hash: '' }, prod: { nav: 'navProd', hash: '#producao' }, dev: { nav: 'navDev', hash: '#desenvolvimentos' } };
  function mostrar(qual) {
    document.body.classList.toggle('aba-prod', qual === 'prod');
    document.body.classList.toggle('aba-dev', qual === 'dev');
    Object.entries(ABAS).forEach(([k, aba]) => {
      $(aba.nav).classList.toggle('on', k === qual);
      $(aba.nav).setAttribute('aria-pressed', String(k === qual));
    });
    if (history.replaceState) history.replaceState(null, '', ABAS[qual].hash || location.pathname + location.search);
    if (qual === 'prod') ativar();
    if (qual === 'dev' && window.Desenvolvimentos) window.Desenvolvimentos.ativar();
    // Gráfico criado com a aba escondida nasce com 0 px: reajusta todos ao trocar de aba.
    requestAnimationFrame(() => {
      if (!window.Chart || !window.Chart.instances) return;
      Object.values(window.Chart.instances).forEach(c => { try { c.resize(); } catch (e) { /* gráfico já destruído */ } });
    });
  }

  async function ativar() {
    if (!DADOS) {
      if (!carregando) carregando = carregar();
      try { await carregando; } catch (e) { return; }
    }
    render();
  }

  // O retrato fica atrás do mesmo login das outras abas (função /api/producao).
  let esperandoLogin = false;
  document.addEventListener('lc:login', () => {
    if (esperandoLogin) { esperandoLogin = false; if (document.body.classList.contains('aba-prod')) ativar(); }
  });

  async function carregar() {
    try {
      const r = await fetch('/api/producao', { cache: 'no-store', credentials: 'same-origin' });
      if (r.status === 401) {
        carregando = null;
        esperandoLogin = true;
        $('telaLogin').classList.remove('hidden');
        $('inLogin').focus();
        throw Object.assign(new Error('sem sessão'), { sessao: true });
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      DADOS = await r.json();
      DADOS.jobs = DADOS.jobs || [];
      DADOS.entregas = DADOS.entregas || [];
      montarFiltros();
    } catch (e) {
      if (e.sessao) throw e;
      carregando = null; // deixa tentar de novo na próxima vez que abrir a aba
      const el = $('pErro');
      el.textContent = 'Não consegui carregar o retrato de produção (' + e.message +
        '). Gere com "npm run producao" e publique de novo.';
      el.classList.remove('hidden');
      throw e;
    }
  }

  /* ── filtros ────────────────────────────────────────────────────────────── */
  function montarFiltros() {
    $('pFonte').textContent = '· retrato de ' + new Date(DADOS.geradoEm).toLocaleString('pt-BR') +
      ' · logs de ' + dataBR(DADOS.periodo.de) + ' a ' + dataBR(DADOS.periodo.ate);

    const meses = new Set(DADOS.jobs.map(j => j.dataHora.slice(0, 7)));
    DADOS.entregas.forEach(e => { if (e.dataHora) meses.add(e.dataHora.slice(0, 7)); });
    $('pMes').innerHTML = '<option value="">— todo o período —</option>' +
      Array.from(meses).sort().reverse().map(m => `<option value="${m}">${mesLabel(m)}</option>`).join('');

    preencher('pSistema', DADOS.jobs.map(j => j.sistema).concat(DADOS.entregas.map(e => e.sistema)));
    preencher('pStatus', DADOS.jobs.map(j => j.status));

    $('pMes').addEventListener('change', () => { mesParaDatas(); render(); });
    ['pDe', 'pAte'].forEach(id => $(id).addEventListener('change', () => { $('pMes').value = ''; render(); }));
    ['pSistema', 'pStatus', 'pSoEnt'].forEach(id => $(id).addEventListener('change', render));
    $('pCsv').addEventListener('click', exportarCsv);
  }

  function preencher(id, valores) {
    const unicos = Array.from(new Set(valores.filter(Boolean))).sort();
    $(id).innerHTML = $(id).options[0].outerHTML +
      unicos.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  }

  function mesParaDatas() {
    const m = $('pMes').value;
    if (!m) { $('pDe').value = ''; $('pAte').value = ''; return; }
    const ano = +m.slice(0, 4), mes = +m.slice(5, 7);
    $('pDe').value = m + '-01';
    $('pAte').value = m + '-' + String(new Date(ano, mes, 0).getDate()).padStart(2, '0');
  }

  function noPeriodo(iso) {
    const de = $('pDe').value, ate = $('pAte').value;
    if (!iso) return !de && !ate;
    const d = iso.slice(0, 10);
    return !(de && d < de) && !(ate && d > ate);
  }

  /**
   * Recorte atual.
   *  base     = período + sistema (todas as rodadas — usado para contar tentativas).
   *  jobs     = base + status + "só enviadas".
   *  entregas = jobs enviados ao cliente (anexo no portal OU marca no worker), mais as
   *             marcas cujo log a retenção já apagou. Datadas pela execução do job.
   *  anexos   = arquivos anexados às solicitações do portal (Fase 3), datados pelo envio.
   *             Incluem entregas que não saíram do migrador web (sem vínculo com job).
   */
  function filtrar() {
    const fs = $('pSistema').value, ft = $('pStatus').value, soEnt = $('pSoEnt').checked;
    const base = DADOS.jobs.filter(j => noPeriodo(j.dataHora) && (!fs || j.sistema === fs));
    const jobs = base.filter(j => (!ft || j.status === ft) && (!soEnt || j.entregue));
    const semLog = ft ? [] : DADOS.entregas.filter(e =>
      !e.presente && noPeriodo(e.dataHora) && (!fs || e.sistema === fs));
    const entregas = jobs.filter(j => j.entregue)
      .map(j => ({ sistema: j.sistema, dataHora: j.dataHora, log: j.log }))
      .concat(semLog);
    const anexos = DADOS.portal ? DADOS.portal.entregas.filter(a =>
      noPeriodo(a.enviadoEm) && (!fs || a.sistema === fs)) : null;
    return { base, jobs, entregas, anexos };
  }

  /**
   * Rodadas por base que chegou a ser enviada — aproxima "tentativas até entregar".
   * O número exato por solicitação vem com a assinatura do worker (Fases 2 e 3).
   * Mediana, não média: testes do importador Excel usam CNPJ padrão + "planilha.json",
   * caem todos na mesma base (156 rodadas) e puxariam a média para cima.
   */
  function tentativas(base) {
    const porBase = contar(base, j => j.baseId);
    const enviadas = Array.from(new Set(base.filter(j => j.entregue && j.baseId).map(j => j.baseId)));
    if (!enviadas.length) return { mediana: null, dePrimeira: 0, total: 0 };
    const n = enviadas.map(b => porBase.get(b) || 1);
    return { mediana: mediana(n), dePrimeira: n.filter(x => x === 1).length, total: n.length };
  }

  /* ── render ─────────────────────────────────────────────────────────────── */
  function render() {
    if (!DADOS) return;
    const { base, jobs, entregas, anexos } = filtrar();
    renderKpis(base, jobs, entregas, anexos);
    tabelaAnexos(anexos);
    graficoStatus(jobs);
    graficoEnviadas(jobs, entregas);
    graficoSistemas(jobs, entregas);
    graficoRegistros(jobs);
    graficoMeses(jobs);
    graficoDuracao(jobs);
    tabelaSistema(base, jobs, entregas);
    tabelaMes(jobs, entregas);
  }

  function renderKpis(base, jobs, entregas, anexos) {
    const concl = jobs.filter(j => j.status === 'CONCLUIDO').length;
    const erro = jobs.filter(j => j.status === 'ERRO').length;
    const durs = duracoes(jobs);
    const t = tentativas(base);
    const ligados = anexos ? anexos.filter(a => a.log).length : 0;
    const kpis = [
      ['', 'Execuções no worker', fmtInt(jobs.length), 'cada rodada, inclusive testes'],
      ['success', 'Concluídas', fmtInt(concl), 'com erro: ' + fmtInt(erro) + ' (' + pct(erro, jobs.length) + ')'],
      ['info', 'Enviadas ao cliente', fmtInt(entregas.length), pct(entregas.length, concl) + ' das concluídas'],
      anexos
        ? ['info', 'Anexos no portal', fmtInt(anexos.length),
            fmtInt(ligados) + ' saíram deste worker · ' + fmtInt(anexos.length - ligados) + ' sem job']
        : ['info', 'Anexos no portal', '—', 'retrato gerado sem o portal'],
      ['warn', 'Enviadas de primeira', t.total ? pct(t.dePrimeira, t.total) : '—',
        t.total ? fmtInt(t.total) + ' bases enviadas · mediana ' + fmtDec(t.mediana) + ' rodada(s)' : 'sem envio no filtro'],
      ['', 'Bases / empresas', fmtInt(new Set(jobs.map(j => j.baseId).filter(Boolean)).size), 'bancos de cliente distintos'],
      ['', 'Sistemas de origem', fmtInt(new Set(jobs.map(j => j.sistema)).size), 'distintos no filtro'],
      ['', 'Registros migrados', fmtInt(soma(jobs, j => j.registros)), 'soma dos inseridos'],
      ['shift', 'Tempo de processamento', fmtDur(soma(durs, d => d)), 'somado · fila → fim'],
      ['', 'Tempo mediano', fmtDur(mediana(durs)), 'maior ' + fmtDur(durs.length ? Math.max(...durs) : null)]
    ];
    $('pKpis').innerHTML = kpis.map(([c, l, v, s]) =>
      `<div class="kpi ${c}"><div class="label">${l}</div><div class="value">${v}</div><div class="sub">${s}</div></div>`).join('');
  }

  /* ── gráficos ───────────────────────────────────────────────────────────── */
  function eixo(extra) {
    return Object.assign({
      ticks: { color: '#6b7180', font: { size: 10 } }, grid: { color: '#eef0f4' }, border: { color: '#e7e8ee' }
    }, extra || {});
  }
  function legenda(visivel) {
    return { display: visivel, position: 'bottom', labels: { color: '#6b7180', font: { size: 11 } } };
  }
  function grafico(id, config) {
    if (CHARTS[id]) CHARTS[id].destroy();
    config.options = Object.assign({ responsive: true, maintainAspectRatio: false }, config.options || {});
    CHARTS[id] = new window.Chart($(id), config);
  }
  function barras(label, dados, cor) { return { label, data: dados, backgroundColor: cor, borderWidth: 0 }; }

  function graficoStatus(jobs) {
    const st = Array.from(contar(jobs, j => j.status).entries()).sort((a, b) => b[1] - a[1]);
    grafico('pcStatus', {
      type: 'doughnut',
      data: {
        labels: st.map(x => x[0]),
        datasets: [{ data: st.map(x => x[1]), backgroundColor: st.map(x => COR_STATUS[x[0]] || '#d6d8e0'), borderWidth: 0 }]
      },
      options: { plugins: { legend: legenda(true) } }
    });
  }

  function graficoEnviadas(jobs, entregas) {
    const env = contar(entregas, e => e.dataHora && e.dataHora.slice(0, 7));
    const naoEnv = contar(jobs.filter(j => j.status === 'CONCLUIDO' && !j.entregue), j => j.dataHora.slice(0, 7));
    const meses = Array.from(new Set(Array.from(env.keys()).concat(Array.from(naoEnv.keys())))).sort();
    grafico('pcEnt', {
      type: 'bar',
      data: {
        labels: meses.map(mesLabel),
        datasets: [
          barras('Enviadas ao cliente', meses.map(m => env.get(m) || 0), '#1fa971'),
          barras('Concluídas e não enviadas', meses.map(m => naoEnv.get(m) || 0), '#d6d8e0')
        ]
      },
      options: { plugins: { legend: legenda(true) }, scales: { x: eixo(), y: eixo() } }
    });
  }

  function graficoSistemas(jobs, entregas) {
    const exec = contar(jobs, j => j.sistema);
    const env = contar(entregas, e => e.sistema);
    const top = Array.from(exec.entries()).sort((a, b) => b[1] - a[1]).slice(0, TOP_SISTEMAS).map(x => x[0]);
    grafico('pcSistema', {
      type: 'bar',
      data: {
        labels: top,
        datasets: [
          barras('Execuções', top.map(s => exec.get(s) || 0), '#6e3fa6'),
          barras('Enviadas', top.map(s => env.get(s) || 0), '#1fa971')
        ]
      },
      options: { indexAxis: 'y', plugins: { legend: legenda(true) }, scales: { x: eixo(), y: eixo() } }
    });
  }

  function graficoRegistros(jobs) {
    const m = new Map();
    jobs.forEach(j => m.set(j.sistema, (m.get(j.sistema) || 0) + j.registros));
    const top = Array.from(m.entries()).sort((a, b) => b[1] - a[1]).slice(0, TOP_SISTEMAS);
    grafico('pcReg', {
      type: 'bar',
      data: { labels: top.map(x => x[0]), datasets: [barras('Registros', top.map(x => x[1]), '#2f6fd0')] },
      options: { indexAxis: 'y', plugins: { legend: legenda(false) }, scales: { x: eixo(), y: eixo() } }
    });
  }

  function graficoMeses(jobs) {
    const meses = Array.from(new Set(jobs.map(j => j.dataHora.slice(0, 7)))).sort();
    grafico('pcMes', {
      type: 'bar',
      data: {
        labels: meses.map(mesLabel),
        datasets: STATUS.map(s => barras(s,
          meses.map(m => jobs.filter(j => j.status === s && j.dataHora.slice(0, 7) === m).length), COR_STATUS[s]))
      },
      options: {
        plugins: { legend: legenda(true) },
        scales: { x: eixo({ stacked: true }), y: eixo({ stacked: true }) }
      }
    });
  }

  function graficoDuracao(jobs) {
    const cont = FAIXAS_DUR.map(() => 0);
    jobs.filter(j => j.status === 'CONCLUIDO' && j.duracaoSeg !== null).forEach(j => {
      cont[FAIXAS_DUR.findIndex(f => j.duracaoSeg <= f[1])]++;
    });
    grafico('pcDur', {
      type: 'bar',
      data: { labels: FAIXAS_DUR.map(f => f[0]), datasets: [barras('Execuções concluídas', cont, CORES_DUR)] },
      options: { plugins: { legend: legenda(false) }, scales: { x: eixo(), y: eixo() } }
    });
  }

  /* ── tabelas ────────────────────────────────────────────────────────────── */
  function tag(n, classe) {
    return n ? `<span class="tag ${classe}">${fmtInt(n)}</span>` : '<span class="muted">0</span>';
  }

  function tabelaSistema(base, jobs, entregas) {
    const env = contar(entregas, e => e.sistema);
    const grupos = new Map();
    jobs.forEach(j => { if (!grupos.has(j.sistema)) grupos.set(j.sistema, []); grupos.get(j.sistema).push(j); });
    const linhas = Array.from(grupos.entries()).map(([s, L]) => ({
      s, L,
      tent: tentativas(base.filter(j => j.sistema === s)).mediana
    })).sort((a, b) => b.L.length - a.L.length);

    $('pInfoSis').textContent = linhas.length + ' sistema(s) no filtro. "Rodadas até enviar" é a mediana de ' +
      'quantas vezes cada base rodou até sair; o número exato por solicitação vem com a assinatura do worker.';
    $('ptSistema').querySelector('thead').innerHTML = '<tr><th>Sistema</th><th>Execuções</th><th>Concluídas</th>' +
      '<th>Erro</th><th>Enviadas</th><th>Bases</th><th>Registros</th><th>Tempo mediano</th><th>Rodadas até enviar</th></tr>';
    $('ptSistema').querySelector('tbody').innerHTML = linhas.length ? linhas.map(({ s, L, tent }) => `<tr>
      <td><b>${esc(s)}</b></td>
      <td>${fmtInt(L.length)}</td>
      <td>${fmtInt(L.filter(j => j.status === 'CONCLUIDO').length)}</td>
      <td>${tag(L.filter(j => j.status === 'ERRO').length, 'late')}</td>
      <td>${tag(env.get(s) || 0, 'ontime')}</td>
      <td>${fmtInt(new Set(L.map(j => j.baseId).filter(Boolean)).size)}</td>
      <td>${fmtInt(soma(L, j => j.registros))}</td>
      <td>${fmtDur(mediana(duracoes(L)))}</td>
      <td>${fmtDec(tent)}</td></tr>`).join('')
      : '<tr><td colspan="9" class="muted">Nenhuma execução no filtro.</td></tr>';
  }

  function tabelaMes(jobs, entregas) {
    const env = contar(entregas, e => e.dataHora && e.dataHora.slice(0, 7));
    const meses = Array.from(new Set(jobs.map(j => j.dataHora.slice(0, 7)).concat(Array.from(env.keys())))).sort().reverse();
    $('ptMes').querySelector('thead').innerHTML = '<tr><th>Mês</th><th>Execuções</th><th>Concluídas</th><th>Erro</th>' +
      '<th>Enviadas</th><th>Bases</th><th>Sistemas</th><th>Registros</th><th>Processamento</th></tr>';
    $('ptMes').querySelector('tbody').innerHTML = meses.length ? meses.map(m => {
      const L = jobs.filter(j => j.dataHora.slice(0, 7) === m);
      return `<tr><td><b>${mesLabel(m)}</b></td>
        <td>${fmtInt(L.length)}</td>
        <td>${fmtInt(L.filter(j => j.status === 'CONCLUIDO').length)}</td>
        <td>${tag(L.filter(j => j.status === 'ERRO').length, 'late')}</td>
        <td>${tag(env.get(m) || 0, 'ontime')}</td>
        <td>${fmtInt(new Set(L.map(j => j.baseId).filter(Boolean)).size)}</td>
        <td>${fmtInt(new Set(L.map(j => j.sistema)).size)}</td>
        <td>${fmtInt(soma(L, j => j.registros))}</td>
        <td>${fmtDur(soma(duracoes(L), d => d))}</td></tr>`;
    }).join('') : '<tr><td colspan="9" class="muted">Nenhuma execução no filtro.</td></tr>';
  }

  const CLASSE_VINCULO = {
    'assinatura': 'ontime', 'pacote LC WEB': 'ontime', 'horário': 'ontime',
    'sem vínculo': 'muted-tag', 'arquivo sumiu no portal': 'late'
  };
  const MAX_LINHAS_ANEXOS = 300;

  /** Solicitação → job entregue (Fase 3). */
  function tabelaAnexos(anexos) {
    const card = $('pCardAnexos');
    if (!anexos) { card.classList.add('hidden'); return; }
    card.classList.remove('hidden');
    const cont = contar(anexos, a => a.vinculo);
    $('pInfoAnexos').textContent = fmtInt(anexos.length) + ' anexo(s) no filtro, pela data do envio — ' +
      Array.from(cont.entries()).map(([v, n]) => fmtInt(n) + ' ' + v).join(' · ') +
      '. "Sem vínculo" = o arquivo não tem a marca do migrador web (feito por outra ferramenta) ' +
      'ou o job não está mais nos logs.' +
      (anexos.length > MAX_LINHAS_ANEXOS ? ' Mostrando os ' + MAX_LINHAS_ANEXOS + ' mais recentes.' : '');
    $('ptAnexos').querySelector('thead').innerHTML = '<tr><th>Solicitação</th><th>Enviado em</th>' +
      '<th>Sistema</th><th>Job nº</th><th>Execução do job</th><th>Como foi ligado</th></tr>';
    const porLog = new Map(DADOS.jobs.map(j => [j.log, j]));
    $('ptAnexos').querySelector('tbody').innerHTML = anexos.length ? anexos.slice(0, MAX_LINHAS_ANEXOS).map(a => {
      const j = a.log ? porLog.get(a.log) : null;
      return `<tr><td><b>${esc(a.solicitacao)}</b></td>
        <td>${a.enviadoEm ? esc(a.enviadoEm.replace('T', ' ').slice(0, 16)) : '—'}</td>
        <td>${esc(a.sistema || '—')}</td>
        <td>${a.numero ? esc(a.numero) : '<span class="muted">—</span>'}</td>
        <td>${j ? esc(j.dataHora.replace('T', ' ').slice(0, 16)) + ' · ' + fmtDur(j.duracaoSeg) : '<span class="muted">—</span>'}</td>
        <td><span class="tag ${CLASSE_VINCULO[a.vinculo] || ''}">${esc(a.vinculo)}</span></td></tr>`;
    }).join('') : '<tr><td colspan="6" class="muted">Nenhum anexo no filtro.</td></tr>';
  }

  /* ── CSV ────────────────────────────────────────────────────────────────── */
  function exportarCsv() {
    if (!DADOS) return;
    const { jobs } = filtrar();
    const cab = ['data_hora', 'sistema', 'status', 'enviada', 'registros', 'duracao', 'duracao_seg',
                 'uf', 'regime', 'base_id', 'log'];
    const linhas = jobs.map(j => [
      j.dataHora.replace('T', ' '), j.sistema, j.status, j.entregue ? 'SIM' : 'NAO', j.registros,
      fmtDur(j.duracaoSeg), j.duracaoSeg === null ? '' : j.duracaoSeg, j.uf, j.regime, j.baseId || '', j.log
    ]);
    const csv = [cab].concat(linhas)
      .map(l => l.map(c => '"' + String(c === null || c === undefined ? '' : c).replace(/"/g, '""') + '"').join(';'))
      .join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = 'producao_migrador_' + ($('pDe').value || 'inicio') + '_a_' + ($('pAte').value || 'fim') + '.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  /* ── início ─────────────────────────────────────────────────────────────── */
  $('navSol').addEventListener('click', () => mostrar('sol'));
  $('navProd').addEventListener('click', () => mostrar('prod'));
  $('navDev').addEventListener('click', () => mostrar('dev'));
  // Link direto para a aba: relatorio-migracao.vercel.app/#producao ou #desenvolvimentos
  if (location.hash === '#producao') mostrar('prod');
  if (location.hash === '#desenvolvimentos') mostrar('dev');
})();
