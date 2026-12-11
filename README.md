# Relatório de Migrações — LC Sistemas

Relatório interno que lê o Portal LC ao vivo e responde, para um período:
quantas migrações, quantas tiveram retrabalho, quanto tempo cada uma levou,
quais bancos e sistemas de origem, quais revendas mais pedem e quais repetem o
mesmo sistema.

As regras de cálculo (expediente, feriados, prazo de 24 h, tempo parado e como
o retrabalho é lido do chat) estão em [`REGRAS.md`](REGRAS.md).

## Como funciona

```
navegador  ──►  /api/login       ──►  POST /autenticacao/login   (Portal LC)
                     │
                     └─ devolve o token num cookie HttpOnly
navegador  ──►  /api/migracoes   ──►  GET /api/migracoes[/{id}]  (Portal LC)
```

**Não há credencial neste repositório nem em variável de ambiente.** Quem abre
entra com o próprio usuário do Portal LC; a senha só atravessa a função de
login e é usada uma vez para pedir o token. O token volta num cookie
`HttpOnly; Secure; SameSite=Lax` de 3,5 h, então o JavaScript da página nunca
o alcança. Cada pessoa enxerga exatamente o que a conta dela enxerga no portal.

### Por que existem funções no servidor

Por causa do CORS. O portal só aceita chamadas de `http://localhost:3000` e de
`https://portal.lcsistemas.com.br` — qualquer outra origem leva 403 no
preflight. Como aqui quem fala com o portal é a função (servidor para
servidor), o CORS não se aplica e o relatório roda em qualquer domínio.

### A função `api/migracoes.js`

Aceita só duas formas, e monta o endereço do portal por conta própria em vez de
repassar o que vier do navegador — assim não vira um proxy aberto:

| Chamada | Vai para o portal como |
|---|---|
| `GET /api/migracoes?page=0&size=2000` | `/api/migracoes?page=0&size=2000` (teto de 2000) |
| `GET /api/migracoes?id=1234` | `/api/migracoes/1234` |

Qualquer outra coisa é recusada: `id` não numérico dá 400, método diferente de
GET dá 405 e falta de sessão dá 401.

### A função `api/desenvolvimentos.js`

Lê a lista Desenvolvimento > Listar para a aba Desenvolvimentos. Segue o mesmo desenho:
aceita só `categoria` e `subcategoria` (texto curto, só letras e pouca pontuação),
`status` de uma lista fixa, `page`, `size` (teto de 2000), `id` numérico e
`arquivo` numérico (anexo do chat, sempre devolvido como download). Regras da
aba em [`REGRAS.md`](REGRAS.md#aba-desenvolvimentos-pedidos-de-relatório-no-portal).

### A função `api/producao.js`

Entrega o retrato `dados/producao.json` da aba Produção só para quem tem sessão
válida (confere o token no portal). Assim um login só libera as três abas.
`vercel.json` inclui `dados/` na função e desvia o acesso direto a `/dados/`.

## Desenvolvimento

```bash
npm run dev
```

Sobe em `http://localhost:5173` com as funções de `api/` rodando de verdade
(`scripts/dev-local.js`, sem depender do `vercel dev`). `vercel dev` também serve.

## Publicação

```bash
vercel --prod
```

## Sobre este repositório

Código aberto para revisão. Não há credencial, chave ou dado de cliente aqui:
a autenticação é feita contra o portal em tempo de execução, e os exemplos da
documentação são genéricos de propósito. O relatório só é útil para quem tem
uma conta no Portal LC — sem ela, a aplicação sobe mas não mostra nada.

Revisão é bem-vinda, em especial nas funções de `api/` (tratamento de sessão e
superfície exposta) e no cálculo de tempo em `index.html`.

## Limites conhecidos

- A API do portal **ignora filtro de data**, então a página baixa a lista
  inteira (3 páginas de 2000 em paralelo) e filtra o período no navegador.
- O chat só existe no detalhe de cada solicitação, então ler o retrabalho de um
  mês custa uma requisição por solicitação. O resultado fica no `localStorage`
  de quem está olhando, e só a primeira carga de cada período é lenta.
- A classificação do retrabalho é por palavra-chave, não por interpretação —
  por isso existe a faixa "possível" e a coluna com o texto cru da mensagem.
