/**
 * vinculo-portal.js — Fase 3: liga a solicitação do portal ao job do worker que foi
 * realmente entregue.
 *
 * O operador anexa o arquivo final na solicitação, e o portal o serve em
 *   https://portal-api.lcsistemas.com.br/file/migracao/baseMigrada/{idSolicitacao}
 * (200 com o arquivo, 404 se a solicitação não tem anexo). Para cada anexo:
 *
 *  1. ASSINATURA (exata) — o worker grava no cabeçalho do .sql, desde 11/12/2026:
 *       -- MIGRADOR-LC job=N id=<uuid> sistema=X gerado=...
 *  2. PACOTE LC WEB (exata) — o .rar leva MIGRACAO_<AAAAMMDD_HHMMSS>_lcweb.zip, nome que
 *     também está no log do job.
 *  3. HORÁRIO (aproximada) — o .sql termina com "-- Dump completed on <data hora>",
 *     escrito pelo worker segundos antes do fim do job no log. Casa com o job CONCLUIDO
 *     cujo fim cai na janela JANELA_MIN/MAX_SEG; se houver mais de um, o mais próximo.
 *
 * PRIVACIDADE: o anexo é o banco do cliente. Baixa para uma pasta temporária, lê só o
 * cabeçalho do .sql e a data das entradas, e APAGA. O nome do anexo pode trazer nome e
 * CNPJ do cliente: nunca é guardado — só o prefixo numérico (hora do envio, em epoch ms).
 *
 * Cache em scripts/.cache/portal-anexos.json (fora do git): um anexo só é baixado de novo
 * se mudar de tamanho ou de hora de envio.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const URL_ANEXO = 'https://portal-api.lcsistemas.com.br/file/migracao/baseMigrada/';
const CACHE = path.join(__dirname, '.cache', 'portal-anexos.json');
const SETE_ZIP = process.env.SETE_ZIP || 'C:\\Program Files\\7-Zip\\7z.exe';

/** Primeira solicitação varrida (a de id 5000 foi anexada em 10/08/2026, antes dos logs). */
const DESDE_PADRAO = 5000;
/** Para de varrer depois de tantos 404 seguidos acima do maior anexo encontrado. */
const FOLGA_404 = 80;
const PARALELO = 6;
/**
 * Janela do casamento por horário: fim do job (log) − "Dump completed on" do .sql, em s.
 * Medida em 11/12/2026 contra os 20 anexos com chave exata (pacote LC WEB): 18 deram 0 a
 * 2 s, 2 deram 57 e 109 s (o empacotamento LC WEB vem depois do dump). Dos anexos desde
 * 02/09 com rodapé, 193 têm um job a ±5 s. Negativo além de arredondamento não existe: o
 * dump é escrito ANTES do fim do job.
 *
 * NÃO usar a data do arquivo .sql dentro do pacote: quando o operador baixa o .sql e
 * compacta ele mesmo, ela vira a hora do download (minutos ou horas depois) — a primeira
 * versão usava essa data com ±180 s e ligava 161 anexos, a maioria errada.
 */
const JANELA_MIN_SEG = -5;
const JANELA_MAX_SEG = 120;
const BYTES_CABECALHO = 8192;
const BYTES_RODAPE = 16384;
/** Sobe quando o que se lê do anexo muda: força reler o que está no cache. */
const VERSAO_CACHE = 3;

const RE_ASSINATURA = /^-- MIGRADOR-LC job=(\d+) id=(\S+) sistema=(\S+) gerado=(\S+)/m;

/* ── portal ──────────────────────────────────────────────────────────────── */

async function cabecalhoAnexo(id) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    try {
      const r = await fetch(URL_ANEXO + id, { method: 'HEAD' });
      if (r.status === 404) return null;
      // 500 com NoSuchKey (medido em 11/12/2026, solicitação 5088): o portal tem o registro
      // do anexo, mas o arquivo sumiu do S3. HEAD não traz corpo; confirma com GET.
      if (r.status === 500) {
        const corpo = await (await fetch(URL_ANEXO + id)).text().catch(() => '');
        if (/NoSuchKey/.test(corpo)) return { quebrado: true, tamanho: 0, enviadoMs: null, ext: '' };
      }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const disp = r.headers.get('content-disposition') || '';
      const prefixo = /filename="?(\d{12,14})-/.exec(disp);
      const nome = /filename="?([^";]+)/.exec(disp);
      // O worker batiza o pacote de MIGRACAO_<SISTEMA>.rar. Quando o operador não renomeou,
      // isso diz o sistema — que não identifica o cliente e reforça o casamento por horário.
      const doWorker = nome && /-MIGRACAO_([A-Z0-9-]+)\.(rar|zip)$/i.exec(nome[1]);
      return {
        tamanho: +(r.headers.get('content-length') || 0),
        enviadoMs: prefixo ? +prefixo[1] : null,
        // Fora isso, só a extensão: o resto do nome pode identificar o cliente.
        ext: nome ? path.extname(nome[1]).toLowerCase() : '',
        sistemaArquivo: doWorker ? doWorker[1].toLowerCase() : null,
      };
    } catch (e) {
      // Falha passageira não pode derrubar a varredura inteira: vira anexo ilegível.
      if (tentativa === 2) return { falha: e.message, tamanho: 0, enviadoMs: null, ext: '' };
      await new Promise(res => setTimeout(res, 1000 * (tentativa + 1)));
    }
  }
  return null;
}

async function baixar(id, destino) {
  const r = await fetch(URL_ANEXO + id);
  if (!r.ok) throw new Error(`download ${id}: HTTP ${r.status}`);
  fs.writeFileSync(destino, Buffer.from(await r.arrayBuffer()));
}

/* ── leitura do pacote ───────────────────────────────────────────────────── */

/** Entradas do pacote com a data de modificação (7z -slt). */
function entradas(arquivo) {
  const r = spawnSync(SETE_ZIP, ['l', '-slt', '-ba', arquivo], { encoding: 'utf8', maxBuffer: 32 << 20 });
  if (r.status !== 0) return [];
  return r.stdout.split(/\r?\n\r?\n/)
    .map(bloco => ({
      nome: (/^Path = (.+)$/m.exec(bloco) || [])[1] || '',
      modificado: (/^Modified = (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})/m.exec(bloco) || [])[1] || null,
    }))
    .filter(e => e.nome);
}

/**
 * Pacote LC WEB: o worker grava MIGRACAO_<AAAAMMDD_HHMMSS>_lcweb.zip dentro do .rar e
 * escreve o mesmo nome no log ("[LC WEB] ... gerados em ..."). É chave exata.
 */
const RE_LCWEB = /MIGRACAO_(\d{8}_\d{6})_lcweb\.zip$/i;

/**
 * Começo e fim de um arquivo de dentro do pacote, lido em streaming (o meio é descartado:
 * nada do conteúdo do cliente fica em memória além dessas duas pontas).
 */
function pontasDeEntrada(arquivo, entrada) {
  return new Promise((resolve) => {
    const p = spawn(SETE_ZIP, ['e', '-so', arquivo, entrada]);
    let cabeca = Buffer.alloc(0), cauda = Buffer.alloc(0);
    p.stdout.on('data', (b) => {
      if (cabeca.length < BYTES_CABECALHO) cabeca = Buffer.concat([cabeca, b]).subarray(0, BYTES_CABECALHO);
      cauda = Buffer.concat([cauda, b]);
      if (cauda.length > BYTES_RODAPE) cauda = cauda.subarray(cauda.length - BYTES_RODAPE);
    });
    p.on('close', () => resolve({ cabeca: cabeca.toString('utf8'), cauda: cauda.toString('utf8') }));
    p.on('error', () => resolve({ cabeca: '', cauda: '' }));
  });
}

function pontasDeArquivo(arquivo) {
  const fd = fs.openSync(arquivo, 'r');
  try {
    const tam = fs.fstatSync(fd).size;
    const cab = Buffer.alloc(Math.min(BYTES_CABECALHO, tam));
    fs.readSync(fd, cab, 0, cab.length, 0);
    const cau = Buffer.alloc(Math.min(BYTES_RODAPE, tam));
    fs.readSync(fd, cau, 0, cau.length, tam - cau.length);
    return { cabeca: cab.toString('utf8'), cauda: cau.toString('utf8') };
  } finally { fs.closeSync(fd); }
}

function lerAssinatura(texto) {
  const m = RE_ASSINATURA.exec(texto);
  return m ? { numero: +m[1], jobId: m[2], sistema: m[3] } : null;
}

/**
 * Hora em que o worker terminou de escrever o dump ("-- Dump completed on ..."). Não muda
 * quando o operador baixa e recompacta o .sql — a data do ARQUIVO muda (vira a hora do
 * download), e por isso não serve para casar. Depois desta linha o worker ainda acrescenta
 * o UPDATE com o CNPJ do cliente: só a data é extraída.
 */
function lerDump(texto) {
  const m = /-- Dump completed on (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/.exec(texto);
  return m ? m[1] + 'T' + m[2] : null;
}

/** Lê o anexo: assinatura e hora do .sql. Nunca lança — anexo ilegível volta vazio. */
async function examinar(id, ext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anexo-'));
  const arq = path.join(dir, 'anexo' + (ext || '.bin'));
  try {
    await baixar(id, arq);
    if (ext === '.sql') {
      const p = pontasDeArquivo(arq);
      return { assinatura: lerAssinatura(p.cabeca), dumpEm: lerDump(p.cauda), sqlEm: null, lcweb: null, legivel: true };
    }
    const todas = entradas(arq);
    const lcweb = todas.map(e => (RE_LCWEB.exec(e.nome) || [])[1]).find(Boolean) || null;
    const sqls = todas.filter(e => /\.sql$/i.test(e.nome));
    if (!sqls.length) return { assinatura: null, dumpEm: null, sqlEm: null, lcweb, legivel: false };
    // Pacote do worker tem um .sql; se o operador juntou outros, prefere o assinado.
    let primeiro = null;
    for (const e of sqls) {
      const p = await pontasDeEntrada(arq, e.nome);
      const r = {
        assinatura: lerAssinatura(p.cabeca), dumpEm: lerDump(p.cauda),
        sqlEm: e.modificado && e.modificado.replace(' ', 'T'), lcweb, legivel: true,
      };
      if (r.assinatura) return r;
      if (!primeiro) primeiro = r;
    }
    return primeiro;
  } catch (e) {
    return { assinatura: null, sqlEm: null, legivel: false, erro: e.message };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/* ── varredura ───────────────────────────────────────────────────────────── */

function lerCache() {
  try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch (e) { return {}; }
}
function gravarCache(c) {
  fs.mkdirSync(path.dirname(CACHE), { recursive: true });
  fs.writeFileSync(CACHE, JSON.stringify(c));
}

/**
 * Varre as solicitações a partir de `desde` até FOLGA_404 ids seguidos sem anexo acima
 * do maior encontrado. Devolve um anexo por solicitação que tem arquivo.
 */
export async function varrerAnexos({ desde = DESDE_PADRAO, log = console.log } = {}) {
  if (!fs.existsSync(SETE_ZIP)) throw new Error('7-Zip não encontrado em ' + SETE_ZIP + ' (defina SETE_ZIP).');
  const cache = lerCache();
  const anexos = [];
  let proximo = desde, maior = desde - 1, baixados = 0;

  while (proximo <= maior + FOLGA_404) {
    const lote = [];
    for (let i = 0; i < PARALELO && proximo <= maior + FOLGA_404; i++) lote.push(proximo++);
    const cabs = await Promise.all(lote.map(id => cabecalhoAnexo(id).then(c => [id, c])));
    for (const [id, cab] of cabs) {
      if (!cab) continue;
      maior = Math.max(maior, id);
      if (cab.quebrado || cab.falha) {   // não vai para o cache: pode voltar a funcionar
        anexos.push({ solicitacao: id, legivel: false, quebrado: !!cab.quebrado, assinatura: null, sqlEm: null });
        continue;
      }
      const antes = cache[id];
      let info = antes;
      if (!antes || antes.versao !== VERSAO_CACHE
          || antes.tamanho !== cab.tamanho || antes.enviadoMs !== cab.enviadoMs) {
        info = { ...cab, ...(await examinar(id, cab.ext)), versao: VERSAO_CACHE };
        delete info.ext;
        delete info.sistemaArquivo;
        cache[id] = info;
        baixados++;
        if (baixados % 20 === 0) { gravarCache(cache); log(`  … ${baixados} anexos lidos (solicitação ${id})`); }
      }
      anexos.push({ solicitacao: id, ...info, sistemaArquivo: cab.sistemaArquivo });
    }
  }
  gravarCache(cache);
  log(`  portal: solicitações ${desde}–${maior}, ${anexos.length} com anexo, ${baixados} baixados agora`);
  return anexos;
}

/* ── casamento com os jobs ───────────────────────────────────────────────── */

const ms = (iso) => new Date(iso).getTime();

/**
 * Marca nos jobs qual solicitação recebeu cada um. Muda os objetos de `jobs` no lugar
 * (campos `solicitacao` e `vinculo`) e devolve a lista de entregas do portal.
 */
export function vincular(jobs, anexos) {
  const porNumero = new Map(jobs.filter(j => j.numero).map(j => [j.numero, j]));
  const porLcweb = new Map(jobs.filter(j => j.lcweb).map(j => [j.lcweb, j]));
  const concluidos = jobs.filter(j => j.status === 'CONCLUIDO' && j.duracaoSeg !== null)
    .map(j => ({ j, fim: ms(j.dataHora) + j.duracaoSeg * 1000 }));
  const usados = new Set();

  // Chaves exatas primeiro: não podem perder o job para um casamento por horário.
  const exata = (a) => (a.assinatura || (a.lcweb && porLcweb.has(a.lcweb))) ? 1 : 0;
  const ordenados = anexos.slice().sort((a, b) => exata(b) - exata(a));
  const entregas = [];
  for (const a of ordenados) {
    let job = null, vinculo = 'sem vínculo';
    if (a.assinatura && porNumero.has(a.assinatura.numero)) {
      job = porNumero.get(a.assinatura.numero); vinculo = 'assinatura';
    } else if (a.lcweb && porLcweb.has(a.lcweb) && !usados.has(porLcweb.get(a.lcweb))) {
      job = porLcweb.get(a.lcweb); vinculo = 'pacote LC WEB';
    } else if (a.dumpEm) {
      const alvo = ms(a.dumpEm);
      let melhor = null;
      for (const c of concluidos) {
        if (usados.has(c.j)) continue;
        if (a.sistemaArquivo && c.j.sistema.toLowerCase() !== a.sistemaArquivo) continue;
        const dif = (c.fim - alvo) / 1000;
        if (dif < JANELA_MIN_SEG || dif > JANELA_MAX_SEG) continue;
        const d = Math.abs(dif);
        if (!melhor || d < melhor.d) melhor = { j: c.j, d };
      }
      if (melhor) { job = melhor.j; vinculo = 'horário'; }
    }
    if (job) { usados.add(job); job.solicitacao = a.solicitacao; job.vinculo = vinculo; }
    entregas.push({
      solicitacao: a.solicitacao,
      enviadoEm: a.enviadoMs ? localISO(a.enviadoMs) : null,
      numero: a.assinatura ? a.assinatura.numero : (job && job.numero) || null,
      sistema: job ? job.sistema : (a.assinatura ? a.assinatura.sistema : null),
      vinculo: a.quebrado ? 'arquivo sumiu no portal' : vinculo,
      legivel: a.legivel !== false,
      log: job ? job.log : null,
    });
  }
  return entregas.sort((a, b) => b.solicitacao - a.solicitacao);
}

function localISO(t) {
  const d = new Date(t), p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
