/**
 * Leitura da lista de desenvolvimentos do Portal LC (tela Desenvolvimento > Listar).
 *
 * Mesmo desenho de /api/migracoes: quem chama o portal é o servidor (sem CORS),
 * com o token da sessão de quem está olhando. A função monta o endereço sozinha
 * e só aceita filtros de formato conhecido, para não virar um proxy aberto.
 *
 *   GET /api/desenvolvimentos?subcategoria=RELATÓRIOS&status=NOVO&status=CONCLUIDO&page=0&size=500
 *   GET /api/desenvolvimentos?id=1234     → uma solicitação, com chat, prazo e conclusão
 *   GET /api/desenvolvimentos?arquivo=99  → um anexo do chat (sempre como download)
 */
import { API, encerrarSessao, lerToken } from './_portal.js';

const TAMANHO_MAXIMO = 2000;

// A Vercel corta respostas de função acima de ~4,5 MB. Anexo maior que isso
// recebe um aviso para baixar pelo próprio portal, em vez de chegar cortado.
const ANEXO_MAXIMO = 4 * 1024 * 1024;

// Status que existem na tela do portal. Qualquer outro valor é descartado.
const STATUS_VALIDOS = new Set([
  'NOVO', 'EM ANALISE', 'EM DESENVOLVIMENTO', 'EM TESTE', 'EM FILA',
  'CONCLUIDO', 'EXCLUIDO', 'INDEFERIDO'
]);

// Categoria/subcategoria são texto livre no portal; aceita só letras, espaço e pouca pontuação.
const TEXTO_FILTRO = /^[\p{L}\p{N} ./&-]{1,60}$/u;

function lista(valor) {
  if (valor === undefined) return [];
  return Array.isArray(valor) ? valor : [valor];
}

function montarCaminho(query) {
  const { id, page, size, categoria, subcategoria, arquivo } = query;

  if (arquivo !== undefined) {
    if (!/^\d+$/.test(String(arquivo))) return { erro: 'Anexo inválido.' };
    return { caminho: `/api/desenvolvimentos/mensagens/arquivos/${arquivo}`, binario: true };
  }

  if (id !== undefined) {
    if (!/^\d+$/.test(String(id))) return { erro: 'Identificador inválido.' };
    return { caminho: `/api/desenvolvimentos/${id}` };
  }

  const busca = new URLSearchParams({
    page: String(Math.max(0, Number(page) || 0)),
    size: String(Math.min(TAMANHO_MAXIMO, Math.max(1, Number(size) || 200))),
    sort: 'dataCriacao,desc'
  });
  for (const [nome, valor] of [['categoria', categoria], ['subcategoria', subcategoria]]) {
    if (valor === undefined || valor === '') continue;
    if (!TEXTO_FILTRO.test(String(valor))) return { erro: `Filtro ${nome} inválido.` };
    busca.append(nome, String(valor));
  }
  for (const s of lista(query.status)) {
    if (STATUS_VALIDOS.has(String(s))) busca.append('status', String(s));
  }
  return { caminho: `/api/desenvolvimentos?${busca}` };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ erro: 'Este relatório só lê.' });
  }

  const token = lerToken(req);
  if (!token) {
    return res.status(401).json({ erro: 'Faça login para ver o relatório.' });
  }

  const { caminho, erro, binario } = montarCaminho(req.query || {});
  if (erro) return res.status(400).json({ erro });

  let resposta;
  try {
    resposta = await fetch(API + caminho, {
      // Sem Content-Type o portal responde 415 nesta rota, mesmo sendo GET.
      headers: { Accept: binario ? '*/*' : 'application/json', 'Content-Type': 'application/json', Authorization: token }
    });
  } catch {
    return res.status(502).json({ erro: 'O portal não respondeu.' });
  }

  if (resposta.status === 401 || resposta.status === 403) {
    encerrarSessao(res);
    return res.status(401).json({ erro: 'Sessão do portal expirou. Entre de novo.' });
  }

  if (binario) return enviarAnexo(resposta, res);

  const texto = await resposta.text();
  res.status(resposta.status);
  res.setHeader('Content-Type', resposta.headers.get('content-type') || 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  return res.send(texto);
}

/**
 * O anexo vem de cliente e pode ser qualquer coisa (inclusive HTML). Por isso sai
 * sempre como download genérico, nunca exibido nesta origem: tipo octet-stream,
 * Content-Disposition attachment e nosniff. O nome do arquivo quem põe é a página.
 */
async function enviarAnexo(resposta, res) {
  if (!resposta.ok) {
    return res.status(resposta.status === 404 ? 404 : 502).json({ erro: 'O portal não entregou o anexo (HTTP ' + resposta.status + ').' });
  }
  const tamanho = Number(resposta.headers.get('content-length') || 0);
  if (tamanho > ANEXO_MAXIMO) {
    return res.status(413).json({ erro: 'Anexo grande demais para baixar por aqui. Baixe pelo portal.' });
  }
  const dados = Buffer.from(await resposta.arrayBuffer());
  if (dados.length > ANEXO_MAXIMO) {
    return res.status(413).json({ erro: 'Anexo grande demais para baixar por aqui. Baixe pelo portal.' });
  }
  res.status(200);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(dados);
}
