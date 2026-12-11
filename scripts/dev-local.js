/**
 * Servidor local para testar o relatório com as funções de api/ de verdade,
 * sem depender do `vercel dev`. Serve os arquivos estáticos e roteia /api/<nome>
 * para api/<nome>.js com uma imitação mínima do req/res da Vercel.
 *
 *   npm run dev   →  http://localhost:5173
 *
 * Só para desenvolvimento: não é publicado (a Vercel publica api/ e os estáticos).
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORTA = Number(process.env.PORT) || 5173;
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml'
};

function queryDe(url) {
  const q = {};
  for (const [k, v] of url.searchParams) {
    if (k in q) q[k] = [].concat(q[k], v); else q[k] = v;
  }
  return q;
}

function lerCorpo(req) {
  return new Promise((ok) => {
    let s = '';
    req.on('data', (c) => { s += c; });
    req.on('end', () => ok(s));
  });
}

function embrulharRes(res) {
  res.status = (n) => { res.statusCode = n; return res; };
  res.json = (o) => { res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.end(JSON.stringify(o)); return res; };
  res.send = (t) => { res.end(t); return res; };
  return res;
}

async function rotaApi(req, res, url) {
  const nome = url.pathname.slice('/api/'.length);
  if (!/^[a-z]+$/.test(nome)) return embrulharRes(res).status(404).json({ erro: 'rota' });
  // ?v= força reler o arquivo a cada chamada: editar a função vale sem reiniciar o servidor.
  const mod = await import(pathToFileURL(path.join(RAIZ, 'api', nome + '.js')).href + '?v=' + Date.now()).catch(() => null);
  if (!mod) return embrulharRes(res).status(404).json({ erro: 'rota' });
  req.query = queryDe(url);
  const bruto = await lerCorpo(req);
  try { req.body = bruto ? JSON.parse(bruto) : {}; } catch { req.body = bruto; }
  return mod.default(req, embrulharRes(res));
}

async function estatico(res, url) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const alvo = path.resolve(RAIZ, '.' + rel);
  // Igual ao vercel.json: dados/ só sai pela função com login.
  if (!alvo.startsWith(RAIZ + path.sep) || /[\\/](scripts|dados|\.git|\.vercel)([\\/]|$)/.test(alvo)) {
    res.statusCode = 404; return res.end();
  }
  try {
    const dados = await readFile(alvo);
    res.setHeader('Content-Type', TIPOS[path.extname(alvo)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(dados);
  } catch {
    res.statusCode = 404; res.end();
  }
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (url.pathname.startsWith('/api/')) await rotaApi(req, res, url);
    else await estatico(res, url);
  } catch (e) {
    res.statusCode = 500;
    res.end(String(e && e.message));
  }
}).listen(PORTA, () => process.stdout.write(`relatorio local em http://localhost:${PORTA}\n`));
