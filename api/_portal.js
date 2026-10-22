/**
 * Pedaços comuns às funções. Nada aqui vira rota: o "_" no nome impede isso.
 */
export const API = 'https://portal-api.lcsistemas.com.br';

/** Nome do cookie que guarda o token do portal. */
export const COOKIE = 'lc_sessao';

/**
 * O token do portal vale cerca de 4 h. O cookie morre um pouco antes para o
 * visitante cair na tela de login em vez de ver erro de rota.
 */
export const DURACAO_SESSAO = 3.5 * 60 * 60;

export function montarCookie(valor, segundos) {
  const partes = [
    `${COOKIE}=${encodeURIComponent(valor)}`,
    `Max-Age=${segundos}`,
    'Path=/',
    'HttpOnly',          // o JavaScript da página nunca enxerga o token
    'Secure',
    'SameSite=Lax'
  ];
  return partes.join('; ');
}

export function lerToken(req) {
  if (req.cookies && req.cookies[COOKIE]) return req.cookies[COOKIE];
  const bruto = req.headers?.cookie;
  if (!bruto) return null;
  for (const parte of bruto.split(';')) {
    const [nome, ...resto] = parte.trim().split('=');
    if (nome === COOKIE) return decodeURIComponent(resto.join('='));
  }
  return null;
}

export function encerrarSessao(res) {
  res.setHeader('Set-Cookie', montarCookie('', 0));
}
