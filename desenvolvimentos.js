/* desenvolvimentos.js — aba "Desenvolvimentos" do relatório.
 *
 * Lê ao vivo a lista Desenvolvimento > Listar do Portal LC (via /api/desenvolvimentos,
 * com a sessão de quem está olhando) e mede os pedidos de RELATÓRIO: entregues,
 * tempo até a entrega, primeira resposta da equipe, quem deve retorno e prazo.
 *
 * As regras estão em REGRAS.md, seção "Desenvolvimentos". As métricas vêm do relatório
 * que foi montado com o Kiro Crew; o visual é o tema claro LC das outras abas.
 *
 * Fica num IIFE para não colidir com os globais da aba Solicitações. Daquela aba usa
 * só o calendário de dias úteis (ehDiaUtil), que é função global do index.html.
 */
(function () {
  'use strict';

  const CONFIG_DEV = {
    API: '/api/desenvolvimentos',
    CATEGORIA: 'LC SISTEMAS ERP',
    SUBCATEGORIA: 'RELATÓRIOS',
    STATUS: ['NOVO', 'EM ANALISE', 'EM DESENVOLVIMENTO', 'EM TESTE', 'EM FILA', 'CONCLUIDO'],

    // O portal hoje não preenche dataPrazo nos relatórios. Com um número aqui, o prazo
    // passa a ser abertura + N dias úteis sempre que o portal vier sem prazo.
    // null = só vale o prazo do portal.
    PRAZO_DIAS_UTEIS: null,

    PARADA_DIAS: 7,       // aberta sem movimento há N dias ou mais = parada
    TAMANHO_PAGINA: 500,
    CONCORRENCIA: 6
  };

  const ROTULO_STATUS = {
    'NOVO': 'Novo', 'EM ANALISE': 'Em análise', 'EM DESENVOLVIMENTO': 'Em desenvolvimento',
    'EM TESTE': 'Em teste', 'EM FILA': 'Em fila', 'CONCLUIDO': 'Concluído',
    'EXCLUIDO': 'Excluído', 'INDEFERIDO': 'Indeferido'
  };
  const COR_STATUS = {
    'NOVO': '#9aa0ad', 'EM ANALISE': '#f6a21e', 'EM DESENVOLVIMENTO': '#6e3fa6',
    'EM TESTE': '#2f6fd0', 'EM FILA': '#b7791f', 'CONCLUIDO': '#1fa971'
  };
  const QUEM = {
    equipe: { rotulo: 'Aguardando equipe LC', classe: 'late' },
    revenda: { rotulo: 'Aguardando revenda', classe: 'parado' },
    encerrada: { rotulo: 'Encerrada', classe: 'ontime' }
  };
  const FAIXAS_RESPOSTA = [['até 2 h', 2], ['2–8 h', 8], ['8–24 h', 24], ['1–3 dias', 72], ['mais de 3 dias', Infinity]];
  const FAIXAS_ENTREGA = [['mesmo dia', 0], ['1 dia útil', 1], ['2–3', 3], ['4–5', 5], ['6–10', 10], ['mais de 10', Infinity]];
  const NOMES_MES = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
  const CACHE_KEY = 'bi_dev_detalhes_v1';
  const DIA = 86400000;

  let LISTA = null;          // itens da lista do portal (já filtrados por subcategoria/status)
  let DET = {};              // id → detalhe enxuto (histórico, prazo, conclusão, papéis do chat)
  let ANALISE = [];          // análise do recorte atual
  let carregando = null;
  let precisaLogin = false;
  let filtrosMontados = false;
  let ordenacao = { col: 'abertura', dir: -1 };
  const CHARTS = {};

  const $ = (id) => document.getElementById(id);

  /* ── formatação ─────────────────────────────────────────────────────────── */
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
  function pct(n, t) { return t ? Math.round(100 * n / t) + '%' : '—'; }
  function dec(n) { return n === null || n === undefined ? '—' : n.toFixed(1).replace('.', ','); }
  function dataBR(d) {
    return d ? String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + d.getFullYear() : '—';
  }
  function chave(d) {
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function horas(h) {
    if (h === null || h === undefined) return '—';
    return h < 48 ? dec(h) + ' h' : dec(h / 24) + ' d';
  }
  function mediana(v) {
    if (!v.length) return null;
    const s = v.slice().sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function percentil(v, p) {
    if (!v.length) return null;
    const s = v.slice().sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
  }

  /* ── datas ──────────────────────────────────────────────────────────────── */
  // "2026-12-04T10:09:42.000-0300": o fuso sem dois-pontos não é garantido em todo navegador.
  function lerData(s) {
    if (!s) return null;
    const t = String(s);
    if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return new Date(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10));
    const d = new Date(t.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
    return isNaN(d) ? null : d;
  }
  function fimDoDia(d) { const x = new Date(d); x.setHours(23, 59, 59, 999); return x; }
  function diaUtil(d) { return typeof window.ehDiaUtil === 'function' ? window.ehDiaUtil(d) : (d.getDay() % 6 !== 0); }
  // Dias úteis entre duas datas, sem contar o dia de início (mesmo dia = 0).
  function diasUteis(de, ate) {
    if (!de || !ate || ate < de) return null;
    let n = 0;
    const x = new Date(de.getFullYear(), de.getMonth(), de.getDate());
    const fim = new Date(ate.getFullYear(), ate.getMonth(), ate.getDate());
    while (x < fim) { x.setDate(x.getDate() + 1); if (diaUtil(x)) n++; }
    return n;
  }
  function somaDiasUteis(d, n) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    let falta = n;
    while (falta > 0) { x.setDate(x.getDate() + 1); if (diaUtil(x)) falta--; }
    return x;
  }

  /* ── portal ─────────────────────────────────────────────────────────────── */
  class SemSessao extends Error { constructor() { super('Faça login para ver o relatório.'); this.sessao = true; } }

  async function api(qs) {
    const r = await fetch(CONFIG_DEV.API + '?' + qs, { headers: { Accept: 'application/json' }, credentials: 'same-origin' });
    if (r.status === 401) throw new SemSessao();
    if (!r.ok) throw new Error('Portal respondeu HTTP ' + r.status + ' ao listar desenvolvimentos.');
    return r.json();
  }

  async function carregarLista(onProgress) {
    const base = new URLSearchParams({ categoria: CONFIG_DEV.CATEGORIA, subcategoria: CONFIG_DEV.SUBCATEGORIA, size: String(CONFIG_DEV.TAMANHO_PAGINA) });
    CONFIG_DEV.STATUS.forEach(s => base.append('status', s));
    let itens = [];
    for (let p = 0; p < 200; p++) {
      base.set('page', String(p));
      const d = await api(base.toString());
      const pagina = Array.isArray(d) ? d : (d.content || []);
      itens = itens.concat(pagina);
      onProgress(p + 1, d.totalPages || p + 1);
      if (Array.isArray(d) || d.last !== false || pagina.length === 0) break;
    }
    // O portal pode ignorar algum filtro: confere aqui do mesmo jeito.
    const sub = CONFIG_DEV.SUBCATEGORIA.toUpperCase();
    const st = new Set(CONFIG_DEV.STATUS);
    return itens.filter(i => (i.subcategoria || '').toUpperCase() === sub && st.has(i.status));
  }

  function lerCache() { try { return JSON.parse(localStorage.getItem(CACHE_KEY)) || {}; } catch (e) { return {}; } }
  function gravarCache(c) { try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)); } catch (e) { /* cota cheia: segue sem cache */ } }

  // Do chat guarda só quem escreveu e quando: o texto não é usado e não precisa ficar no navegador.
  function enxuga(d) {
    return {
      status: d.status || '',
      historico: d.historico || '',
      dataPrazo: d.dataPrazo || null,
      dataConclusao: d.dataConclusao || null,
      msgs: (d.mensagens || [])
        .filter(m => m.status !== 'INATIVO')
        .map(m => ({ equipe: m.tipoRevendaUsuario !== 'REVENDA', login: m.loginRevendaUsuario || '', data: m.dataCriacao || m.dataAtualizacao || '' }))
    };
  }

  // Concluída e já em cache não muda mais; aberta é relida uma vez por carga da lista
  // (trocar filtro não relê o que já veio nesta carga).
  async function carregarDetalhes(itens, onProgress) {
    const cache = lerCache();
    const estavel = i => cache[i.id] && !cache[i.id].erro && i.status === 'CONCLUIDO' && cache[i.id].status === 'CONCLUIDO';
    const faltam = itens.filter(i => !estavel(i) && !DET[i.id]);
    let feitas = 0;
    onProgress(0, faltam.length);
    const fila = faltam.map(i => i.id);
    async function trabalhador() {
      while (fila.length) {
        const id = fila.shift();
        try { cache[id] = enxuga(await api('id=' + id)); }
        catch (e) {
          if (e.sessao) throw e;
          cache[id] = cache[id] || { status: '', historico: '', msgs: [], erro: true };
        }
        onProgress(++feitas, faltam.length);
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONFIG_DEV.CONCORRENCIA, fila.length || 1) }, trabalhador));
    gravarCache(cache);
    itens.forEach(i => { if (cache[i.id]) DET[i.id] = cache[i.id]; });
  }

  /* ── análise ────────────────────────────────────────────────────────────── */
  const RE_HIST = /^([A-ZÇÃÁÉÍÓÚÊÔ ]+):\s*(\S+)\s*-\s*(\d{2})\/(\d{2})\/(\d{4})\s+(\d{2}):(\d{2}):(\d{2})\s*$/i;
  function eventos(historico) {
    const out = [];
    String(historico || '').split('\n').forEach(l => {
      const m = RE_HIST.exec(l.trim());
      if (m) out.push({ evento: m[1].trim().toUpperCase(), data: new Date(+m[5], +m[4] - 1, +m[3], +m[6], +m[7], +m[8]) });
    });
    return out.sort((a, b) => a.data - b.data);
  }

  function analisa(item, det, agora) {
    const abertura = lerData(item.dataCriacao);
    const ev = eventos(det && det.historico);
    const teste = ev.find(e => e.evento === 'EM TESTE');
    const concl = ev.filter(e => e.evento === 'CONCLUIDO').pop();
    const concluida = item.status === 'CONCLUIDO';
    const conclusao = concluida ? (concl ? concl.data : lerData(det && det.dataConclusao)) : null;
    const entrega = teste ? teste.data : conclusao;

    let prazo = lerData(det && det.dataPrazo);
    let prazoOrigem = prazo ? 'portal' : null;
    if (!prazo && CONFIG_DEV.PRAZO_DIAS_UTEIS && abertura) { prazo = somaDiasUteis(abertura, CONFIG_DEV.PRAZO_DIAS_UTEIS); prazoOrigem = 'padrao'; }
    const noPrazo = prazo && entrega ? entrega <= fimDoDia(prazo) : null;
    const atrasada = !entrega && prazo ? agora > fimDoDia(prazo) : false;

    const msgs = ((det && det.msgs) || []).map(m => ({ ...m, d: lerData(m.data) })).filter(m => m.d).sort((a, b) => a.d - b.d);
    const resp = msgs.find(m => m.equipe && (!abertura || m.d >= abertura));
    const primeiraRespostaH = resp && abertura ? (resp.d - abertura) / 3600000 : null;
    const ultima = msgs[msgs.length - 1] || null;
    const quem = concluida ? 'encerrada' : (ultima && ultima.equipe ? 'revenda' : 'equipe');
    const ultimoMov = [ultima && ultima.d, ev.length ? ev[ev.length - 1].data : null, abertura].filter(Boolean).sort((a, b) => b - a)[0];
    const paradoDias = !concluida && ultimoMov ? Math.floor((agora - ultimoMov) / DIA) : null;
    const semRetorno = concluida && !!teste && !msgs.some(m => !m.equipe && m.d > teste.data);

    const autores = msgs.filter(m => m.equipe && m.login).map(m => m.login);
    const agente = autores.length ? autores.sort((a, b) => autores.filter(x => x === b).length - autores.filter(x => x === a).length)[0] : '';

    return {
      id: item.id, revenda: item.nomeRevenda || '', cliente: item.nomeCliente || '', cnpj: item.cnpjCliente || '',
      titulo: item.titulo || '', status: item.status, abertura, entrega, entregaTeste: !!teste, conclusao,
      diasEntrega: diasUteis(abertura, entrega), diasConclusao: diasUteis(abertura, conclusao),
      prazo, prazoOrigem, noPrazo, atrasada, primeiraRespostaH, quem, paradoDias,
      parada: paradoDias !== null && paradoDias >= CONFIG_DEV.PARADA_DIAS,
      semRetorno, mensagens: msgs.length, agente, detalheFalhou: !det || !!det.erro
    };
  }

  /* ── filtros ────────────────────────────────────────────────────────────── */
  function periodo() {
    return { de: $('dDe').value ? new Date($('dDe').value + 'T00:00:00') : null, ate: $('dAte').value ? fimDoDia(new Date($('dAte').value + 'T00:00:00')) : null };
  }
  function dentro(d, p) { return !!d && (!p.de || d >= p.de) && (!p.ate || d <= p.ate); }

  // Itens cujo detalhe é preciso para o recorte: abertos no período, ou (por conclusão)
  // concluídos que podem ter fechado nele.
  function candidatos() {
    const p = periodo();
    const porConclusao = $('dRef').value === 'conclusao';
    return LISTA.filter(i => {
      const a = lerData(i.dataCriacao);
      if (!a) return false;
      if (!porConclusao) return dentro(a, p);
      return i.status === 'CONCLUIDO' && (!p.ate || a <= p.ate);
    });
  }

  function recorte() {
    const p = periodo();
    const porConclusao = $('dRef').value === 'conclusao';
    const busca = $('dBusca').value.trim().toLowerCase();
    const soAtraso = $('dSoAtraso').checked, soParadas = $('dSoParadas').checked;
    return ANALISE.filter(a => {
      if (!dentro(porConclusao ? a.conclusao : a.abertura, p)) return false;
      if (!passaEscolhas(a)) return false;
      if (soAtraso && !(a.atrasada || a.noPrazo === false)) return false;
      if (soParadas && !a.parada) return false;
      if (busca && !(String(a.id) + ' ' + a.titulo + ' ' + a.cliente + ' ' + a.revenda).toLowerCase().includes(busca)) return false;
      return true;
    });
  }

  /* ── filtro de múltipla escolha ──────────────────────────────────────────
     Botão que abre uma lista com caixas de marcar. Nada marcado = todos. */
  const ESCOLHAS = { dRevenda: new Set(), dStatus: new Set(), dQuem: new Set() };

  function passaEscolhas(a) {
    if (ESCOLHAS.dRevenda.size && !ESCOLHAS.dRevenda.has(a.revenda)) return false;
    if (ESCOLHAS.dStatus.size && !ESCOLHAS.dStatus.has(a.status)) return false;
    if (ESCOLHAS.dQuem.size && !ESCOLHAS.dQuem.has(a.quem)) return false;
    return true;
  }

  function multiEscolha(id, opcoes, rotuloTodos, comBusca) {
    const alvo = $(id);
    const marcadas = ESCOLHAS[id];
    alvo.innerHTML = `<button type="button" class="ms-botao" aria-haspopup="listbox" aria-expanded="false"></button>
      <div class="ms-painel hidden">
        ${comBusca ? '<input class="ms-busca" placeholder="Filtrar a lista…" aria-label="Filtrar a lista">' : ''}
        <div class="ms-lista">${opcoes.map(([v, t]) =>
          `<label class="ms-item"><input type="checkbox" value="${esc(v)}"${marcadas.has(v) ? ' checked' : ''}><span>${esc(t)}</span></label>`).join('')}</div>
        <div class="ms-rodape"><button type="button" class="secondary ms-limpar">Limpar</button></div>
      </div>`;
    const botao = alvo.querySelector('.ms-botao');
    const painel = alvo.querySelector('.ms-painel');
    const rotulos = new Map(opcoes.map(([v, t]) => [v, t.replace(/ \(\d+\)$/, '')]));
    function atualizarBotao() {
      const n = marcadas.size;
      botao.textContent = n === 0 ? rotuloTodos : n === 1 ? rotulos.get([...marcadas][0]) : n + ' selecionados';
      botao.classList.toggle('ativo', n > 0);
      botao.title = n ? [...marcadas].map(v => rotulos.get(v)).join(', ') : '';
    }
    function abrir(sim) {
      painel.classList.toggle('hidden', !sim);
      botao.setAttribute('aria-expanded', String(sim));
      if (sim && comBusca) alvo.querySelector('.ms-busca').focus();
    }
    botao.addEventListener('click', () => abrir(painel.classList.contains('hidden')));
    // O componente é redesenhado quando o período muda: os ouvintes de fora ficam só um.
    if (!alvo.dataset.ms) {
      alvo.dataset.ms = '1';
      document.addEventListener('click', e => {
        if (!alvo.contains(e.target)) alvo.querySelector('.ms-painel')?.classList.add('hidden');
      });
      alvo.addEventListener('keydown', e => {
        if (e.key === 'Escape') { alvo.querySelector('.ms-painel')?.classList.add('hidden'); alvo.querySelector('.ms-botao')?.focus(); }
      });
    }
    alvo.querySelectorAll('.ms-item input').forEach(cb => cb.addEventListener('change', () => {
      if (cb.checked) marcadas.add(cb.value); else marcadas.delete(cb.value);
      atualizarBotao();
      render();
    }));
    alvo.querySelector('.ms-limpar').addEventListener('click', () => {
      marcadas.clear();
      alvo.querySelectorAll('.ms-item input').forEach(cb => { cb.checked = false; });
      atualizarBotao();
      render();
    });
    if (comBusca) {
      alvo.querySelector('.ms-busca').addEventListener('input', e => {
        const t = e.target.value.trim().toLowerCase();
        alvo.querySelectorAll('.ms-item').forEach(l => l.classList.toggle('hidden', !!t && !l.textContent.toLowerCase().includes(t)));
      });
    }
    atualizarBotao();
  }

  // Só as revendas com pedido no período, com a contagem; as já marcadas ficam na lista.
  function opcoesRevenda() {
    const conta = new Map();
    ANALISE.forEach(a => { if (a.revenda) conta.set(a.revenda, (conta.get(a.revenda) || 0) + 1); });
    ESCOLHAS.dRevenda.forEach(r => { if (!conta.has(r)) conta.set(r, 0); });
    const ops = Array.from(conta.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([r, n]) => [r, r + ' (' + n + ')']);
    multiEscolha('dRevenda', ops, '— todas —', true);
  }

  function montarFiltros() {
    const meses = Array.from(new Set(LISTA.map(i => (i.dataCriacao || '').slice(0, 7)).filter(Boolean))).sort().reverse();
    $('dMes').innerHTML = '<option value="d30">Últimos 30 dias</option><option value="d60">Últimos 60 dias</option>' +
      '<option value="d90">Últimos 90 dias</option><option value="tudo">Tudo</option>' +
      meses.map(m => `<option value="${m}">${NOMES_MES[+m.slice(5, 7) - 1]}/${m.slice(0, 4)}</option>`).join('') +
      '<option value="">— período manual —</option>';
    $('dMes').value = 'd60';
    mesParaDatas();
    multiEscolha('dRevenda', [], '— todas —', true);
    multiEscolha('dStatus', CONFIG_DEV.STATUS.map(x => [x, ROTULO_STATUS[x]]), '— todos —', false);
    multiEscolha('dQuem', Object.keys(QUEM).map(k => [k, QUEM[k].rotulo]), '— todos —', false);

    $('dMes').addEventListener('change', () => { mesParaDatas(); aplicar(); });
    ['dDe', 'dAte'].forEach(id => $(id).addEventListener('change', () => { $('dMes').value = ''; aplicar(); }));
    $('dRef').addEventListener('change', aplicar);
    ['dSoAtraso', 'dSoParadas'].forEach(id => $(id).addEventListener('change', render));
    $('dBusca').addEventListener('input', render);
    $('dCalMetrica').addEventListener('change', render);
    $('dCsv').addEventListener('click', exportarCsv);
    $('dRecarregar').addEventListener('click', () => { LISTA = null; carregando = null; ativar(); });
  }

  function mesParaDatas() {
    const v = $('dMes').value;
    if (!v) return;
    const hoje = new Date();
    if (v === 'tudo') { $('dDe').value = ''; $('dAte').value = ''; return; }
    if (v[0] === 'd') {
      $('dDe').value = chave(new Date(hoje.getTime() - (+v.slice(1) - 1) * DIA));
      $('dAte').value = chave(hoje);
      return;
    }
    const ano = +v.slice(0, 4), mes = +v.slice(5, 7);
    $('dDe').value = v + '-01';
    $('dAte').value = v + '-' + String(new Date(ano, mes, 0).getDate()).padStart(2, '0');
  }

  /* ── carga ──────────────────────────────────────────────────────────────── */
  function situacao(txt, pctBarra) {
    $('dStatusTxt').textContent = txt;
    $('dBarra').style.width = (pctBarra || 0) + '%';
  }
  function mostrarErro(msg) {
    $('dErro').textContent = msg;
    $('dErro').classList.toggle('hidden', !msg);
  }

  async function carregarTudo() {
    mostrarErro('');
    DET = {};
    situacao('Baixando a lista de desenvolvimentos…', 5);
    LISTA = await carregarLista((f, t) => situacao('Baixando a lista… página ' + f + '/' + t, 5 + 30 * f / t));
    if (!filtrosMontados) { montarFiltros(); filtrosMontados = true; }
    await aplicar();
  }

  async function aplicar() {
    if (!LISTA) return;
    try {
      const itens = candidatos();
      await carregarDetalhes(itens, (f, t) => situacao(t ? 'Lendo histórico e chat… ' + f + '/' + t : 'Histórico em cache', 35 + 60 * (t ? f / t : 1)));
      const agora = new Date();
      ANALISE = itens.map(i => analisa(i, DET[i.id], agora));
      opcoesRevenda();
      situacao(LISTA.length + ' pedidos de relatório no portal · ' + itens.length + ' no período', 100);
      render();
    } catch (e) {
      tratarErro(e);
    }
  }

  function tratarErro(e) {
    if (e && e.sessao) {
      precisaLogin = true;
      situacao('Aguardando login', 0);
      $('telaLogin').classList.remove('hidden');
      $('inLogin').focus();
      return;
    }
    mostrarErro(e && e.message ? e.message : String(e));
    situacao('Parou com erro', 0);
  }

  async function ativar() {
    if (LISTA) return;
    if (!carregando) carregando = carregarTudo().catch(e => { carregando = null; tratarErro(e); });
    await carregando;
  }

  // Login feito na tela compartilhada: se esta aba estava esperando, recarrega.
  document.addEventListener('lc:login', () => {
    if (precisaLogin) { precisaLogin = false; LISTA = null; carregando = null; ativar(); }
  });

  /* ── desenho ────────────────────────────────────────────────────────────── */
  function render() {
    const A = recorte();
    renderKpis(A);
    renderCharts(A);
    renderCalendario();
    renderTabela(A);
  }

  function kpi(classe, rotulo, valor, sub) {
    return `<div class="kpi ${classe}"><div class="label">${rotulo}</div><div class="value">${valor}</div><div class="sub">${sub}</div></div>`;
  }

  function renderKpis(A) {
    const conc = A.filter(a => a.status === 'CONCLUIDO');
    const entregues = A.filter(a => a.entrega);
    const abertas = A.filter(a => a.status !== 'CONCLUIDO');
    const comPrazo = entregues.filter(a => a.noPrazo !== null);
    const noPrazo = comPrazo.filter(a => a.noPrazo).length;
    const resp = A.map(a => a.primeiraRespostaH).filter(h => h !== null);
    const ate24 = resp.filter(h => h <= 24).length;
    const dEnt = entregues.map(a => a.diasEntrega).filter(n => n !== null);
    const dConc = conc.map(a => a.diasConclusao).filter(n => n !== null);
    const aguardEquipe = abertas.filter(a => a.quem === 'equipe').length;
    const aguardRev = abertas.filter(a => a.quem === 'revenda').length;
    const atrasadas = abertas.filter(a => a.atrasada).length;
    const paradas = abertas.filter(a => a.parada).length;
    const semRet = conc.filter(a => a.semRetorno).length;

    $('dKpis').innerHTML = [
      kpi('', 'Pedidos no recorte', A.length, abertas.length + ' em aberto'),
      kpi('success', 'Concluídos', conc.length, pct(conc.length, A.length) + ' do recorte · ' + semRet + ' sem retorno da revenda'),
      kpi('info', 'Entregues para teste', entregues.length, 'passaram por EM TESTE ou foram concluídos'),
      kpi('', 'Tempo até a entrega', mediana(dEnt) === null ? '—' : dec(mediana(dEnt)) + ' d', 'mediana em dias úteis · conclusão: ' + (mediana(dConc) === null ? '—' : dec(mediana(dConc)) + ' d')),
      kpi('', '1ª resposta da equipe', horas(mediana(resp)), 'mediana · P90 ' + horas(percentil(resp, 0.9)) + ' · ' + pct(ate24, resp.length) + ' em até 24 h'),
      kpi(comPrazo.length ? (noPrazo === comPrazo.length ? 'success' : 'warn') : 'shift', 'Entregues no prazo',
        comPrazo.length ? pct(noPrazo, comPrazo.length) : '—',
        comPrazo.length ? noPrazo + ' de ' + comPrazo.length + ' com prazo' : 'o portal não trouxe prazo nestes pedidos'),
      kpi(aguardEquipe ? 'danger' : 'success', 'Aguardando equipe LC', aguardEquipe, 'a revenda escreveu por último'),
      kpi('warn', 'Aguardando revenda', aguardRev, 'a equipe escreveu por último'),
      kpi(paradas || atrasadas ? 'danger' : 'success', 'Paradas / atrasadas', paradas + ' / ' + atrasadas, 'abertas sem movimento há ' + CONFIG_DEV.PARADA_DIAS + '+ dias / prazo vencido')
    ].join('');
  }

  function grafico(id, tipo, labels, datasets, opts) {
    if (CHARTS[id]) CHARTS[id].destroy();
    CHARTS[id] = new Chart($(id), {
      type: tipo,
      data: { labels, datasets },
      options: Object.assign({
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: datasets.length > 1 || tipo === 'doughnut', position: 'bottom' } },
        scales: tipo === 'doughnut' ? {} : { y: { beginAtZero: true, ticks: { precision: 0 } } }
      }, opts || {})
    });
  }

  function faixa(v, faixas) { return faixas.findIndex(f => v <= f[1]); }

  function serieTemporal(A) {
    const p = periodo();
    const de = p.de || A.reduce((m, a) => (!m || a.abertura < m ? a.abertura : m), null);
    const ate = p.ate || new Date();
    const porMes = de && (ate - de) / DIA > 100;
    const rotulo = d => porMes ? NOMES_MES[d.getMonth()] + '/' + String(d.getFullYear()).slice(2)
      : (() => { const s = new Date(d); s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); return dataBR(s).slice(0, 5); })();
    const chaves = [];
    if (de) {
      const x = new Date(de);
      while (x <= ate) { const k = rotulo(x); if (!chaves.includes(k)) chaves.push(k); x.setDate(x.getDate() + (porMes ? 7 : 1)); }
    }
    const conta = (fn) => chaves.map(k => A.filter(a => fn(a) && rotulo(fn(a)) === k).length);
    return { chaves, abertas: conta(a => a.abertura), entregues: conta(a => a.entrega), porMes };
  }

  function renderCharts(A) {
    const s = serieTemporal(A);
    $('dTituloSerie').textContent = 'Abertos × entregues por ' + (s.porMes ? 'mês' : 'semana');
    grafico('dcSerie', 'bar', s.chaves, [
      { label: 'Abertos', data: s.abertas, backgroundColor: '#6e3fa6' },
      { label: 'Entregues', data: s.entregues, backgroundColor: '#1fa971' }
    ]);

    const st = CONFIG_DEV.STATUS.filter(x => A.some(a => a.status === x));
    grafico('dcStatus', 'doughnut', st.map(x => ROTULO_STATUS[x]), [{ data: st.map(x => A.filter(a => a.status === x).length), backgroundColor: st.map(x => COR_STATUS[x]) }]);

    const rev = new Map();
    A.forEach(a => rev.set(a.revenda || '(sem revenda)', (rev.get(a.revenda || '(sem revenda)') || 0) + 1));
    const top = Array.from(rev.entries()).sort((a, b) => b[1] - a[1]).slice(0, 10);
    grafico('dcRevenda', 'bar', top.map(t => t[0].length > 28 ? t[0].slice(0, 27) + '…' : t[0]), [{ label: 'Pedidos', data: top.map(t => t[1]), backgroundColor: '#6e3fa6' }], { indexAxis: 'y', scales: { x: { beginAtZero: true, ticks: { precision: 0 } } } });

    const resp = new Array(FAIXAS_RESPOSTA.length + 1).fill(0);
    A.forEach(a => { resp[a.primeiraRespostaH === null ? FAIXAS_RESPOSTA.length : faixa(a.primeiraRespostaH, FAIXAS_RESPOSTA)]++; });
    grafico('dcResposta', 'bar', FAIXAS_RESPOSTA.map(f => f[0]).concat('sem resposta'), [{ label: 'Pedidos', data: resp, backgroundColor: ['#1fa971', '#4cb98c', '#2f6fd0', '#f6a21e', '#e0574c', '#9aa0ad'] }]);

    const ent = new Array(FAIXAS_ENTREGA.length).fill(0);
    A.filter(a => a.diasEntrega !== null).forEach(a => { ent[faixa(a.diasEntrega, FAIXAS_ENTREGA)]++; });
    grafico('dcEntrega', 'bar', FAIXAS_ENTREGA.map(f => f[0]), [{ label: 'Pedidos', data: ent, backgroundColor: ['#1fa971', '#1fa971', '#4cb98c', '#2f6fd0', '#f6a21e', '#e0574c'] }]);

    const q = ['equipe', 'revenda'];
    const abertas = A.filter(a => a.status !== 'CONCLUIDO');
    grafico('dcQuem', 'doughnut', q.map(k => QUEM[k].rotulo), [{ data: q.map(k => abertas.filter(a => a.quem === k).length), backgroundColor: ['#e0574c', '#f6a21e'] }]);
  }

  /* Calendário de volume: até 3 meses do período, intensidade pela métrica escolhida.
     Os filtros de revenda/status/quem valem; as datas não (o calendário é o próprio seletor de data). */
  function renderCalendario() {
    const metrica = $('dCalMetrica').value;
    const p = periodo();
    const fim = p.ate || new Date();
    const base = ANALISE.filter(passaEscolhas);
    const conta = new Map();
    base.forEach(a => { const d = metrica === 'entregues' ? a.entrega : a.abertura; if (d) conta.set(chave(d), (conta.get(chave(d)) || 0) + 1); });
    const max = Math.max(1, ...conta.values());
    const meses = [];
    for (let i = 2; i >= 0; i--) meses.push(new Date(fim.getFullYear(), fim.getMonth() - i, 1));
    const sel = $('dDe').value && $('dDe').value === $('dAte').value ? $('dDe').value : '';
    $('dCal').innerHTML = meses.map(m => {
      const dias = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate();
      const vazio = (m.getDay() + 6) % 7;
      let cel = '';
      for (let i = 0; i < vazio; i++) cel += '<span class="cal-d vazio"></span>';
      for (let d = 1; d <= dias; d++) {
        const dt = new Date(m.getFullYear(), m.getMonth(), d);
        const k = chave(dt);
        const n = conta.get(k) || 0;
        const nivel = n ? Math.ceil(4 * n / max) : 0;
        cel += `<button type="button" class="cal-d n${nivel}${diaUtil(dt) ? '' : ' fds'}${k === sel ? ' sel' : ''}" data-dia="${k}" title="${dataBR(dt)}: ${n}">${d}</button>`;
      }
      return `<div class="cal-mes"><div class="cal-tit">${NOMES_MES[m.getMonth()]}/${m.getFullYear()}</div>
        <div class="cal-grade"><i>S</i><i>T</i><i>Q</i><i>Q</i><i>S</i><i>S</i><i>D</i>${cel}</div></div>`;
    }).join('');
    $('dCal').querySelectorAll('button[data-dia]').forEach(b => b.addEventListener('click', () => {
      $('dMes').value = '';
      $('dDe').value = b.dataset.dia;
      $('dAte').value = b.dataset.dia;
      aplicar();
    }));
  }

  const COLS = [
    { k: 'id', t: 'ID', v: a => a.id },
    { k: 'revenda', t: 'Revenda', v: a => a.revenda },
    { k: 'cliente', t: 'Cliente', v: a => a.cliente },
    { k: 'titulo', t: 'Título', v: a => a.titulo },
    { k: 'status', t: 'Status', v: a => a.status },
    { k: 'abertura', t: 'Abertura', v: a => a.abertura },
    { k: 'resposta', t: '1ª resposta', v: a => a.primeiraRespostaH },
    { k: 'entrega', t: 'Entrega p/ teste', v: a => a.entrega },
    { k: 'conclusao', t: 'Conclusão', v: a => a.conclusao },
    { k: 'dias', t: 'Dias úteis até entrega', v: a => a.diasEntrega },
    { k: 'prazo', t: 'Prazo', v: a => a.prazo },
    { k: 'quem', t: 'Quem deve retorno', v: a => a.quem },
    { k: 'parado', t: 'Parado há', v: a => a.paradoDias }
  ];

  function celula(a, c) {
    switch (c.k) {
      case 'revenda': return `<td class="quebra-curta">${esc(a.revenda)}</td>`;
      case 'cliente': return `<td class="quebra-curta" title="${esc(a.cnpj)}">${esc(a.cliente)}</td>`;
      case 'titulo': return `<td class="quebra">${esc(a.titulo)}${a.semRetorno ? '<span class="tag muted-tag">sem retorno da revenda</span>' : ''}${a.detalheFalhou ? '<span class="tag late">chat não lido</span>' : ''}</td>`;
      case 'status': return `<td><span class="badge ${a.status === 'CONCLUIDO' ? 'CONCLUIDO' : a.status === 'EM TESTE' ? 'PARA-TESTE-DA-REVENDA' : 'ABERTO'}">${ROTULO_STATUS[a.status] || a.status}</span></td>`;
      case 'abertura': return `<td>${dataBR(a.abertura)}</td>`;
      case 'resposta': return `<td>${horas(a.primeiraRespostaH)}</td>`;
      case 'entrega': return `<td>${dataBR(a.entrega)}${a.entrega && !a.entregaTeste ? '<span class="tag muted-tag">direto p/ concluído</span>' : ''}</td>`;
      case 'conclusao': return `<td>${dataBR(a.conclusao)}</td>`;
      case 'dias': return `<td>${a.diasEntrega === null ? '—' : a.diasEntrega}</td>`;
      case 'prazo': {
        if (!a.prazo) return '<td class="muted">—</td>';
        const tag = a.noPrazo === true ? '<span class="tag ontime">no prazo</span>' : (a.noPrazo === false || a.atrasada) ? '<span class="tag late">atrasado</span>' : '';
        return `<td>${dataBR(a.prazo)}${a.prazoOrigem === 'padrao' ? '*' : ''}${tag}</td>`;
      }
      case 'quem': return `<td><span class="tag ${QUEM[a.quem].classe}" style="margin-left:0">${QUEM[a.quem].rotulo}</span></td>`;
      case 'parado': return `<td>${a.paradoDias === null ? '—' : a.paradoDias + ' d'}${a.parada ? '<span class="tag late">parada</span>' : ''}</td>`;
      default: return `<td>${esc(c.v(a))}</td>`;
    }
  }

  function renderTabela(A) {
    const col = COLS.find(c => c.k === ordenacao.col) || COLS[5];
    const val = x => { const v = col.v(x); return v instanceof Date ? v.getTime() : v; };
    const linhas = A.slice().sort((x, y) => {
      const a = val(x), b = val(y);
      if (a === b) return 0;
      if (a === null || a === undefined || a === '') return 1;
      if (b === null || b === undefined || b === '') return -1;
      return (a > b ? 1 : -1) * ordenacao.dir;
    });
    const thead = $('dtMain').querySelector('thead');
    thead.innerHTML = '<tr>' + COLS.map(c => `<th data-k="${c.k}">${c.t}${c.k === ordenacao.col ? (ordenacao.dir > 0 ? ' ▲' : ' ▼') : ''}</th>`).join('') + '</tr>';
    thead.querySelectorAll('th').forEach(th => th.addEventListener('click', () => {
      ordenacao = { col: th.dataset.k, dir: ordenacao.col === th.dataset.k ? -ordenacao.dir : -1 };
      renderTabela(recorte());
    }));
    const tbody = $('dtMain').querySelector('tbody');
    tbody.innerHTML = linhas.map(a =>
      `<tr class="linha-pedido${a.quem === 'equipe' && a.parada ? ' shifted' : ''}${ABERTOS.has(a.id) ? ' aberto' : ''}" data-id="${a.id}" tabindex="0" aria-expanded="${ABERTOS.has(a.id)}">` +
      COLS.map(c => celula(a, c)).join('') + '</tr>' +
      (ABERTOS.has(a.id) ? linhaConversa(a.id) : '')).join('');
    if (!tbody.dataset.ok) {
      tbody.dataset.ok = '1';
      const alternar = tr => { if (tr) alternarConversa(+tr.dataset.id); };
      tbody.addEventListener('click', e => {
        const anexo = e.target.closest('a.conv-anexo');
        if (anexo) { e.preventDefault(); baixarAnexo(anexo); return; }
        if (e.target.closest('a')) return;
        alternar(e.target.closest('tr.linha-pedido'));
      });
      tbody.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); alternar(e.target.closest('tr.linha-pedido')); }
      });
    }
    $('dInfo').textContent = linhas.length + (linhas.length === 1 ? ' pedido' : ' pedidos') + ' no recorte' + (CONFIG_DEV.PRAZO_DIAS_UTEIS ? ' · * prazo padrão de ' + CONFIG_DEV.PRAZO_DIAS_UTEIS + ' dias úteis' : '');
  }

  /* ── conversa do pedido (abre ao clicar na linha) ─────────────────────────
     O texto do chat é buscado na hora e fica só na memória desta página:
     não vai para o localStorage nem para o CSV. */
  const ABERTOS = new Set();
  const CONVERSAS = new Map();   // id → { estado: 'carregando' | 'ok' | 'erro', d }

  function alternarConversa(id) {
    if (ABERTOS.has(id)) ABERTOS.delete(id); else ABERTOS.add(id);
    if (ABERTOS.has(id) && (!CONVERSAS.has(id) || CONVERSAS.get(id).estado === 'erro')) {
      CONVERSAS.set(id, { estado: 'carregando' });
      api('id=' + id)
        .then(d => CONVERSAS.set(id, { estado: 'ok', d }))
        .catch(e => { if (e.sessao) { tratarErro(e); } CONVERSAS.set(id, { estado: 'erro', msg: e.message }); })
        .finally(() => renderTabela(recorte()));
    }
    renderTabela(recorte());
  }

  function textoComQuebras(t) { return esc(t).replace(/\r?\n/g, '<br>'); }

  /* O campo url do anexo é a chave interna do arquivo no portal, não um link.
     O portal baixa por /api/desenvolvimentos/mensagens/arquivos/{id} com o token;
     aqui é o mesmo caminho, passando pela função (?arquivo=id). */
  async function baixarAnexo(link) {
    if (link.dataset.baixando) return;
    const nome = link.dataset.nome || 'anexo';
    const original = link.textContent;
    link.dataset.baixando = '1';
    link.textContent = '⏳ ' + nome;
    try {
      const r = await fetch(CONFIG_DEV.API + '?arquivo=' + encodeURIComponent(link.dataset.arquivo), { credentials: 'same-origin' });
      if (r.status === 401) throw new SemSessao();
      if (!r.ok) {
        const d = await r.json().catch(() => ({}));
        throw new Error(d.erro || 'HTTP ' + r.status);
      }
      const url = URL.createObjectURL(await r.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = nome;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      link.textContent = original;
    } catch (e) {
      if (e.sessao) { tratarErro(e); link.textContent = original; }
      else { link.textContent = '⚠ ' + nome + ' — ' + e.message; link.classList.add('falhou'); }
    } finally {
      delete link.dataset.baixando;
    }
  }
  function dataHora(d) { return d ? dataBR(d) + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : '—'; }

  function linhaConversa(id) {
    const c = CONVERSAS.get(id);
    let corpo;
    if (!c || c.estado === 'carregando') corpo = '<div class="conv-vazio">Carregando a conversa…</div>';
    else if (c.estado === 'erro') corpo = `<div class="err" style="margin:0">Não consegui ler a conversa: ${esc(c.msg)}. Clique na linha de novo para tentar.</div>`;
    else {
      const msgs = (c.d.mensagens || []).filter(m => m.status !== 'INATIVO')
        .map(m => ({ ...m, d: lerData(m.dataCriacao || m.dataAtualizacao) }))
        .sort((a, b) => (a.d || 0) - (b.d || 0));
      const hist = eventos(c.d.historico);
      const baloes = msgs.length ? msgs.map(m => {
        const equipe = m.tipoRevendaUsuario !== 'REVENDA';
        const anexos = (m.arquivos || []).filter(f => f.status !== 'INATIVO').map(f => {
          const nome = (f.nome || 'anexo') + (f.extencao && !String(f.nome || '').includes('.') ? '.' + f.extencao : '');
          if (!/^\d+$/.test(String(f.id))) return `<span>📎 ${esc(nome)}</span>`;
          return `<a href="#" class="conv-anexo" data-arquivo="${f.id}" data-nome="${esc(nome)}" title="Baixar ${esc(nome)}">📎 ${esc(nome)}</a>`;
        }).join('');
        return `<div class="conv-msg ${equipe ? 'equipe' : 'revenda'}">
          <div class="conv-cab"><b>${esc(m.loginRevendaUsuario || '—')}</b>
            <span class="tag ${equipe ? 'shift' : 'muted-tag'}">${equipe ? 'Equipe LC' : 'Revenda'}</span>
            <span class="muted">${dataHora(m.d)}</span></div>
          <div class="conv-texto">${textoComQuebras(m.texto || '')}</div>
          ${anexos ? '<div class="conv-anexos">' + anexos + '</div>' : ''}
        </div>`;
      }).join('') : '<div class="conv-vazio">Nenhuma mensagem neste pedido.</div>';
      const linhaTempo = hist.map(e => `<li><b>${esc(ROTULO_STATUS[e.evento] || e.evento)}</b><span class="muted">${dataHora(e.data)}</span></li>`).join('');
      corpo = `<div class="conv">
        <div class="conv-chat">${baloes}</div>
        <aside class="conv-hist"><h4>Histórico de status</h4><ol>${linhaTempo || '<li class="muted">sem histórico</li>'}</ol></aside>
      </div>`;
    }
    return `<tr class="linha-conversa"><td colspan="${COLS.length}">${corpo}</td></tr>`;
  }

  function exportarCsv() {
    const cab = ['ID', 'Revenda', 'CNPJ', 'Cliente', 'Título', 'Status', 'Abertura', '1ª resposta (h)', 'Entrega p/ teste', 'Conclusão',
      'Dias úteis até entrega', 'Dias úteis até conclusão', 'Prazo', 'No prazo', 'Quem deve retorno', 'Parado há (dias)', 'Sem retorno da revenda', 'Mensagens', 'Agente'];
    const linhas = recorte().map(a => [a.id, a.revenda, a.cnpj, a.cliente, a.titulo, ROTULO_STATUS[a.status] || a.status, dataBR(a.abertura),
      a.primeiraRespostaH === null ? '' : a.primeiraRespostaH.toFixed(1).replace('.', ','), a.entrega ? dataBR(a.entrega) : '', a.conclusao ? dataBR(a.conclusao) : '',
      a.diasEntrega, a.diasConclusao, a.prazo ? dataBR(a.prazo) : '', a.noPrazo === null ? '' : (a.noPrazo ? 'sim' : 'não'),
      QUEM[a.quem].rotulo, a.paradoDias, a.semRetorno ? 'sim' : '', a.mensagens, a.agente]);
    const csv = [cab].concat(linhas)
      .map(l => l.map(c => '"' + String(c === null || c === undefined ? '' : c).replace(/"/g, '""') + '"').join(';')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' }));
    a.download = 'desenvolvimentos_relatorios_' + ($('dDe').value || 'inicio') + '_a_' + ($('dAte').value || 'fim') + '.csv';
    a.click();
  }

  window.Desenvolvimentos = { ativar };
})();
