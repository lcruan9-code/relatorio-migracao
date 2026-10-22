/**
 * Troca usuário e senha do Portal LC por uma sessão.
 *
 * A senha passa por aqui e morre aqui: só é usada para pedir o token ao portal.
 * O token volta num cookie HttpOnly, então o JavaScript da página não o alcança
 * e nenhuma credencial fica guardada no servidor nem no arquivo.
 */
import { API, DURACAO_SESSAO, montarCookie } from './_portal.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ erro: 'Método não permitido.' });
  }

  const corpo = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const login = (corpo.login || '').trim();
  const senha = corpo.senha || '';

  if (!login || !senha) {
    return res.status(400).json({ erro: 'Informe usuário e senha do portal.' });
  }

  let resposta;
  try {
    resposta = await fetch(API + '/autenticacao/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ login, senha })
    });
  } catch {
    return res.status(502).json({ erro: 'Não consegui falar com o portal agora.' });
  }

  // O portal devolve 404 para usuário inexistente e 401 para senha errada;
  // para quem está entrando, os dois são a mesma coisa.
  if (!resposta.ok) {
    return res.status(401).json({ erro: 'Usuário ou senha do portal não conferem.' });
  }

  const dados = await resposta.json();
  if (!dados.token) {
    return res.status(502).json({ erro: 'O portal não devolveu um token.' });
  }

  res.setHeader('Set-Cookie', montarCookie(dados.token, DURACAO_SESSAO));
  return res.status(200).json({ ok: true });
}
