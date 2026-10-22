/**
 * Leitura das migrações no Portal LC.
 *
 * Existe por causa do CORS: o portal só aceita chamadas de http://localhost:3000
 * e do próprio portal. Aqui quem chama é o servidor, não o navegador, e CORS só
 * vale entre navegador e servidor — por isso funciona em qualquer domínio.
 *
 * Usa o token da sessão de quem está olhando, então cada pessoa enxerga
 * exatamente o que a conta dela enxerga no portal.
 *
 *   GET /api/migracoes?page=0&size=2000   → a lista paginada
 *   GET /api/migracoes?id=1234            → uma solicitação, com o chat
 *
 * Só essas duas formas. A função monta o endereço do portal por conta própria,
 * em vez de repassar o que vier do navegador, para não virar um proxy aberto.
 */
import { API, encerrarSessao, lerToken } from './_portal.js';

const TAMANHO_MAXIMO = 2000;   // teto do próprio portal: pedir mais devolve 2000

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ erro: 'Este relatório só lê.' });
  }

  const token = lerToken(req);
  if (!token) {
    return res.status(401).json({ erro: 'Faça login para ver o relatório.' });
  }

  const { id, page, size } = req.query;
  let caminho;

  if (id !== undefined) {
    if (!/^\d+$/.test(String(id))) {
      return res.status(400).json({ erro: 'Identificador inválido.' });
    }
    caminho = `/api/migracoes/${id}`;
  } else {
    const busca = new URLSearchParams({
      page: String(Math.max(0, Number(page) || 0)),
      size: String(Math.min(TAMANHO_MAXIMO, Math.max(1, Number(size) || 200)))
    });
    caminho = `/api/migracoes?${busca}`;
  }

  let resposta;
  try {
    resposta = await fetch(API + caminho, {
      headers: { Accept: 'application/json', Authorization: token }
    });
  } catch {
    return res.status(502).json({ erro: 'O portal não respondeu.' });
  }

  // Token vencido no meio da sessão: derruba o cookie para a página pedir login.
  if (resposta.status === 401 || resposta.status === 403) {
    encerrarSessao(res);
    return res.status(401).json({ erro: 'Sessão do portal expirou. Entre de novo.' });
  }

  const texto = await resposta.text();
  res.status(resposta.status);
  res.setHeader('Content-Type', resposta.headers.get('content-type') || 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(texto);
}
