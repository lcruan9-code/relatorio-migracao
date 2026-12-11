/**
 * Retrato da aba Produção (dados/producao.json), servido só para quem tem sessão.
 *
 * O arquivo não tem dado de cliente, mas o relatório inteiro fica atrás de um login
 * só: entrou uma vez, as três abas abrem. Só ter o cookie não basta (qualquer um
 * inventa um): o token é conferido no portal com uma leitura mínima antes de
 * entregar o arquivo. O acesso direto a /dados/ é bloqueado no vercel.json.
 */
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { API, encerrarSessao, lerToken } from './_portal.js';

// Relativo a este arquivo: vale no servidor local e na Vercel (includeFiles no vercel.json).
const ARQUIVO = fileURLToPath(new URL('../dados/producao.json', import.meta.url));

async function tokenValido(token) {
  const r = await fetch(API + '/api/migracoes?page=0&size=1', {
    headers: { Accept: 'application/json', Authorization: token }
  });
  if (r.status === 401 || r.status === 403) return false;
  if (!r.ok) throw new Error('portal ' + r.status);
  return true;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ erro: 'Este relatório só lê.' });
  }

  const token = lerToken(req);
  if (!token) {
    return res.status(401).json({ erro: 'Faça login para ver o relatório.' });
  }

  try {
    if (!(await tokenValido(token))) {
      encerrarSessao(res);
      return res.status(401).json({ erro: 'Sessão do portal expirou. Entre de novo.' });
    }
  } catch {
    return res.status(502).json({ erro: 'O portal não respondeu para conferir a sessão.' });
  }

  let texto;
  try {
    texto = await readFile(ARQUIVO, 'utf8');
  } catch {
    return res.status(404).json({ erro: 'Retrato de produção ainda não gerado (npm run producao).' });
  }
  res.status(200);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(texto);
}
