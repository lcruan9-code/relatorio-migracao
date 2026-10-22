/** Apaga o cookie da sessão. */
import { encerrarSessao } from './_portal.js';

export default async function handler(req, res) {
  encerrarSessao(res);
  return res.status(200).json({ ok: true });
}
