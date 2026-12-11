/**
 * gerar-producao.js — Fase 1 do painel de Produção.
 *
 * Lê a execução REAL do worker (logs em C:\migrador-worker\logs-migracoes +
 * entregues.json) e grava um retrato agregado em producao.json, na raiz do
 * repositório, servido estático pela Vercel em /producao.json.
 *
 * PRIVACIDADE (regra fixa): nada que identifique o cliente entra no arquivo.
 * Sem CNPJ, sem nome do arquivo de origem, sem cidade. O cliente/empresa vira
 * um `baseId` = hash curto de (CNPJ|arquivo), que só serve para contar bases
 * distintas por filtro sem revelar quem é. UF e regime (grossos) ficam.
 *
 * DUAS FONTES, de propósito:
 *  - `jobs`      ← logs de logs-migracoes/ (execução: status, registros, duração, base).
 *  - `entregas`  ← entregues.json, que o operador marca e que SOBREVIVE à faxina dos
 *                  logs. É a verdade do "o que foi enviado ao cliente". Casa com o job
 *                  pela parte estável do nome (sem o _STATUS, que muda PROCESSANDO→CONCLUIDO).
 *
 * Uso:
 *   npm run producao                      (worker em C:\migrador-worker)
 *   node scripts/gerar-producao.js  <pastaDoWorker>
 *
 * O número sequencial da migração (Fase 2, carimbado pelo worker) entra no campo
 * `numero`, que aqui já existe como null — o schema não muda quando a Fase 2 chegar.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const WORKER = process.argv[2] || 'C:\\migrador-worker';
const LOGS = path.join(WORKER, 'logs-migracoes');
const ENTREGUES = path.join(WORKER, 'entregues.json');
const SAIDA = path.join(__dirname, '..', 'producao.json');

// AAAAMMDD_HHMMSS_<sistema>_<id>_<STATUS>.log
// sistema e id não têm "_"; id normalmente é hash de 8 hex, mas pode ser um rótulo
// de teste (ex. "teste-lc") — por isso NÃO exijo hex, só "sem underscore".
const RE_NOME = /^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})_([^_]+)_([^_]+)_([A-Z]+)\.log$/;
const MESES = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
// "Quando:  Wed Sep 02 16:05:23 BRT 2026"  (toString() de java.util.Date)
const RE_QUANDO = /^Quando:\s+\w{3}\s+(\w{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})\s+\S+\s+(\d{4})/m;
const RE_ARQUIVO = /^Arquivo:\s*(.+)$/m;
const RE_CNPJ = /CNPJ Empresa:\s*([0-9.\/-]+)/;
// Fase 2 (worker a partir de 11/12/2026): "Numero:  N" no cabeçalho do log.
const RE_NUMERO = /^Numero:\s+(\d+)/m;
const RE_CONFIG = /\[Config\]\s*UF=([^|]*)\|\s*Cidade=([^|]*)\|\s*Regime=([^|]*)\|/;
const RE_INS = /inseridos=(\d+)/g;

// Chave estável do log = nome sem o sufixo _STATUS.log. É o que liga entrega↔job
// mesmo quando o status do nome mudou depois da marcação.
const semStatus = (nome) => nome.replace(/_[A-Z]+\.log$/, '');

function hash(s) {
  return crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);
}
function pad2(n) { return String(n).padStart(2, '0'); }
function localISO(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function mediana(v) {
  if (!v.length) return 0;
  const s = v.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
}

function lerEntreguesBruto() {
  try { return JSON.parse(fs.readFileSync(ENTREGUES, 'utf8')); }
  catch (e) { return {}; }
}

function main() {
  if (!fs.existsSync(LOGS)) {
    console.error('Pasta de logs não encontrada: ' + LOGS);
    console.error('Passe a pasta do worker: node scripts/gerar-producao.js <pasta>');
    process.exit(1);
  }

  const entreguesBruto = lerEntreguesBruto();
  const entreguesChaves = new Set(Object.keys(entreguesBruto).map(semStatus));

  const nomes = fs.readdirSync(LOGS).filter(n => n.endsWith('.log'));
  const jobs = [];
  const chavesPresentes = new Set();
  let ignorados = 0;

  for (const nome of nomes) {
    const m = RE_NOME.exec(nome);
    if (!m) { ignorados++; continue; }
    const [, aa, mm, dd, HH, MI, SS, sistema, , status] = m;
    const chave = semStatus(nome);
    chavesPresentes.add(chave);
    const inicio = new Date(+aa, +mm - 1, +dd, +HH, +MI, +SS);

    let texto = '';
    try { texto = fs.readFileSync(path.join(LOGS, nome), 'utf8'); } catch (e) { /* lê o que der */ }

    let registros = 0, mi;
    RE_INS.lastIndex = 0;
    while ((mi = RE_INS.exec(texto))) registros += +mi[1];

    let duracaoSeg = null;
    const mq = RE_QUANDO.exec(texto);
    if (mq) {
      const fim = new Date(+mq[6], (MESES[mq[1]] || 0), +mq[2], +mq[3], +mq[4], +mq[5]);
      const s = Math.round((fim - inicio) / 1000);
      if (s >= 0 && s < 7 * 24 * 3600) duracaoSeg = s;
    }

    const arq = (RE_ARQUIVO.exec(texto) || [])[1] || '';
    const cnpj = (RE_CNPJ.exec(texto) || [])[1] || '';
    const baseId = (arq || cnpj) ? hash((cnpj + '|' + arq).toUpperCase()) : null;

    const cfg = RE_CONFIG.exec(texto);
    const uf = cfg ? cfg[1].trim() : '';
    const regime = cfg ? cfg[3].trim() : '';

    jobs.push({
      // Fase 2: número sequencial do worker; null nos logs anteriores a ela.
      numero: (RE_NUMERO.exec(texto) || [])[1] ? +RE_NUMERO.exec(texto)[1] : null,
      dataHora: `${aa}-${mm}-${dd}T${HH}:${MI}:${SS}`,
      sistema, status, registros, duracaoSeg, uf, regime, baseId,
      entregue: entreguesChaves.has(chave),
      log: nome
    });
  }

  jobs.sort((a, b) => (a.dataHora < b.dataHora ? 1 : a.dataHora > b.dataHora ? -1 : 0));

  // entregas: TODA marca do entregues.json (sobrevive à faxina). `presente` diz se o
  // log ainda existe (para o painel saber quando só há a marca, sem métrica de execução).
  // Dedup por chave estável: o mesmo job pode ter sido marcado sob dois nomes
  // (ex. PROCESSANDO e depois CONCLUIDO). É UMA entrega. Prefere a marca cujo
  // log ainda existe no disco.
  const porChave = new Map();
  for (const nome of Object.keys(entreguesBruto)) {
    const v = entreguesBruto[nome] || {};
    const k = semStatus(nome);
    const presente = chavesPresentes.has(k);
    const anterior = porChave.get(k);
    if (!anterior || (presente && !anterior.presente)) {
      porChave.set(k, {
        sistema: v.sistema || '',
        dataHora: v.quando ? localISO(v.quando) : null,
        presente,
        log: nome
      });
    }
  }
  const entregas = Array.from(porChave.values())
    .sort((a, b) => ((a.dataHora || '') < (b.dataHora || '') ? 1 : -1));

  const porStatus = {};
  jobs.forEach(j => { porStatus[j.status] = (porStatus[j.status] || 0) + 1; });
  const bases = new Set(jobs.map(j => j.baseId).filter(Boolean));
  const sistemas = new Set(jobs.map(j => j.sistema));
  const registros = jobs.reduce((s, j) => s + j.registros, 0);
  const datas = jobs.map(j => j.dataHora.slice(0, 10)).sort();
  const durs = jobs.filter(j => j.duracaoSeg !== null).map(j => j.duracaoSeg);

  const snap = {
    geradoEm: new Date().toISOString(),
    fonte: WORKER,
    periodo: { de: datas[0] || null, ate: datas[datas.length - 1] || null },
    totais: {
      execucoes: jobs.length,
      concluidas: porStatus['CONCLUIDO'] || 0,
      erro: porStatus['ERRO'] || 0,
      cancelado: porStatus['CANCELADO'] || 0,
      processando: porStatus['PROCESSANDO'] || 0,
      entregues: entregas.length,
      basesDistintas: bases.size,
      sistemasDistintos: sistemas.size,
      registros,
      segProcessamento: durs.reduce((s, d) => s + d, 0),
      segMediana: mediana(durs)
    },
    jobs,
    entregas
  };

  fs.writeFileSync(SAIDA, JSON.stringify(snap));

  const t = snap.totais;
  const hm = (seg) => Math.floor(seg / 3600) + 'h' + pad2(Math.floor((seg % 3600) / 60)) + 'min';
  console.log('producao.json gerado em ' + SAIDA);
  console.log('  período:  ' + snap.periodo.de + ' → ' + snap.periodo.ate);
  console.log('  execuções: ' + t.execucoes +
    '  (CONCLUIDO ' + t.concluidas + ' · ERRO ' + t.erro +
    ' · CANCELADO ' + t.cancelado + ' · PROCESSANDO ' + t.processando + ')' +
    (ignorados ? '  [' + ignorados + ' logs fora do padrão, ignorados]' : ''));
  console.log('  enviadas (entregues.json): ' + t.entregues +
    '  (' + entregas.filter(e => !e.presente).length + ' com log já apagado)');
  console.log('  bases/empresas distintas: ' + t.basesDistintas + '  ·  sistemas: ' + t.sistemasDistintos);
  console.log('  registros migrados: ' + t.registros.toLocaleString('pt-BR'));
  console.log('  processamento: total ' + hm(t.segProcessamento) + '  ·  mediana ' + t.segMediana + 's');
}

main();
