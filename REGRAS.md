# Regras de cálculo

O que o relatório conta, e por quê. Os exemplos abaixo são genéricos de
propósito: os casos reais que originaram cada regra ficam fora deste
repositório.

## Período

Filtra pela **data de abertura** da solicitação (campo `dataHora`).

## Expediente e início ajustado

Uma solicitação que chega fora do expediente só começa a contar no próximo dia
útil às **08:00**. Conta como fora do expediente:

- sábado ou domingo;
- feriado;
- sexta-feira a partir das **17:30**.

Essas linhas aparecem destacadas, com a etiqueta "fora do expediente", e um KPI
mostra quantas foram deslocadas.

### Feriados

Os **nacionais são calculados sozinhos**, inclusive os móveis (Carnaval,
Sexta-feira Santa e Corpus Christi, derivados da Páscoa): 01/01, carnaval
(segunda e terça), Sexta-feira Santa, 21/04, 01/05, Corpus Christi, 07/09,
12/10, 02/11, 15/11, 20/11 e 25/12.

Os **estaduais e municipais** vão na lista `FERIADOS_EXTRA` do bloco `CONFIG`,
no formato `'AAAA-MM-DD'`.

## Entrega e tempo

- **Entrega** = primeiro evento `PARA TESTE` (ou `CONCLUIDO`) do histórico.
- **Tempo** = entrega − início ajustado − **tempo parado**, exibido como
  `HH:MM:SS` de horas totais (o mesmo formato `[h]:mm:ss` de planilha).
- **Canceladas** e **dados inválidos** aparecem esmaecidas na tabela e ficam
  **fora** dos KPIs de tempo.

### Tempo parado (DADOS INVÁLIDOS)

Quando a solicitação vai para `DADOS INVALIDOS`, ela fica parada esperando a
revenda mandar a informação que falta. Esse intervalo não é tempo de trabalho
de quem executa a migração e sai da conta: o relógio pausa no evento
`DADOS INVALIDOS` e volta a andar no evento seguinte.

A tabela tem a coluna **Parado** mostrando quanto cada uma ficou nesse limbo,
para o desconto ficar visível em vez de escondido.

Isso não é detalhe: numa amostra real, descontar a espera cortou o tempo médio
pela metade e reduziu o pior caso em mais de 80%. Sem o desconto, uma
solicitação que ficou duas semanas aguardando a revenda aparece como duas
semanas de trabalho.

### Prazo

Prazo = início ajustado + **24 horas corridas**. Se o vencimento cair em fim de
semana ou feriado, empurra para o próximo dia útil às 08:00. O prazo também
**anda junto com a pausa**: se ficou parada esperando a revenda, o vencimento é
adiado pelo mesmo tanto.

O campo `dataPrevisao` que vem do portal **não** é esse prazo (numa amostra deu
2 dias), por isso o relatório calcula o prazo por conta própria e ignora o
campo.

## Retrabalho — lido do chat, não do status

O histórico de status **não serve** para medir retrabalho: é comum o analista
alternar `PARA TESTE → EM DESENVOLVIMENTO → PARA TESTE` em segundos, só para
reenviar o arquivo. Isso pareceria retrabalho sem ser — em um mês real, todos
os casos detectados por essa via eram falso positivo, com os três eventos
dentro do mesmo minuto.

Por isso o relatório lê o diálogo. Olhando só as mensagens da **revenda
posteriores à primeira entrega**:

| Faixa | Critério |
|---|---|
| 🔴 **Retrabalho** | a mensagem contém palavra de problema (faltou, errado, não veio, erro, divergência, corrigir, ajustar, zerado, duplicado, não importou…) |
| 🟡 **Possível** | a revenda voltou a falar, mas sem palavra de problema nem de aprovação (pedido novo, reenvio de base) |
| 🟢 **Aprovado** | a revenda confirmou (ok, obrigado, deu certo, testado e aprovado, pode encerrar…) |
| ⚪ **Sem retorno** | ninguém falou depois da entrega |

Palavra de problema tem prioridade sobre palavra de aprovação, para pegar o
caso "ok, mas faltou o estoque".

Para cada 🔴 a tabela mostra **o texto da mensagem**, **quando a revenda
reclamou** e **quando foi ajustado** (primeira resposta do analista depois da
reclamação), com o tempo entre as duas. O texto fica à vista justamente para
quem lê poder auditar a classificação.

As expressões ficam em `RE_PROBLEMA` e `RE_APROVA`, no script.

> ⚠️ **Todo termo novo em `RE_PROBLEMA` precisa começar com `\b`.**
>
> Sem a fronteira de palavra, o padrão casa no meio de outra palavra. O padrão
> `errad\w+` casava dentro de **"encerrada"**, então uma mensagem de conclusão
> (*"migração encerrada, pode fechar este chamado"*) era contada como
> retrabalho — exatamente o oposto do que era.
>
> Depois de mexer no dicionário, confira os dois extremos: uma mensagem só de
> aprovação precisa sair 🟢, e uma que relata divergência precisa sair 🔴.

## Sistema de origem

`nomeSistemaAntigo` é texto livre digitado pela revenda e vem com variação de
grafia e erro de digitação. O relatório normaliza (maiúsculas, sem acento,
espaços colapsados) e aplica os apelidos de `APELIDOS_SISTEMA`. Quando notar
outra grafia repetida, acrescente ali — senão o mesmo sistema aparece como dois.

## O que a API do portal impõe

| O quê | Endpoint | Observação |
|---|---|---|
| Login | `POST /autenticacao/login` | devolve o token já com o prefixo `Bearer` |
| Lista | `GET /api/migracoes?size=N&page=N` | **ignora qualquer filtro de data**, então o período é filtrado no navegador. `size` acima de 2000 é truncado |
| Chat + histórico | `GET /api/migracoes/{id}` | o array `mensagens` só existe no detalhe. Não há endpoint de lista de mensagens |

Consequências práticas:

- A lista inteira é baixada a cada abertura (3 páginas em paralelo).
- Ler o retrabalho de um mês custa uma requisição por solicitação. O resultado
  fica no `localStorage` de quem está olhando, então só a primeira carga de cada
  período é lenta.
- A ordem do retorno é arbitrária (nem por id, nem por data), então não dá para
  parar de paginar mais cedo.

### Armadilhas do campo `historico`

Linhas no formato `STATUS: USUARIO - dd/mm/aaaa HH:MM:SS`, da mais nova para a
mais velha. Três detalhes derrubam um parser ingênuo:

1. Existe variante **sem os dois-pontos**: `PARA TESTE DA REVENDA(ATUALIZADO) FULANO - data`.
2. O login pode vir **em minúsculas e com acento**. Um padrão `[A-Z.]+` perde
   mais de um terço das linhas num mês típico.
3. Há rótulos antigos (`PARA TESTE`, `EM TESTE`, `EM ANDAMENTO`) que precisam
   ser normalizados junto com os atuais.

A data de abertura não precisa do histórico: já vem pronta em `dataHora`.

## Limite conhecido

A classificação do chat é por palavra-chave, não por interpretação. Ela erra
para menos quando a reclamação é escrita de forma incomum — é para isso que
existem a faixa 🟡 e a coluna com o texto cru da mensagem.

---

# Aba Produção (worker do migrador)

A aba **Produção** mostra o que o worker realmente executou. É um **retrato**
(`producao.json`), não uma consulta ao vivo: o worker roda na máquina local,
atrás do túnel, e a Vercel não alcança os logs dele. A aba é estática e **não
exige login** no portal.

## Como atualizar

Na máquina do worker:

```
npm run producao
```

O script lê `C:\migrador-worker\logs-migracoes\*.log` e
`C:\migrador-worker\entregues.json` e regrava `producao.json`. Depois: commit +
push (guarda no GitHub) e `npx vercel --prod` (publica). **O push sozinho não
publica**: o projeto na Vercel não está ligado ao repositório.
Outra pasta de worker: `node scripts/gerar-producao.js <pasta>`.

## O que conta

| Termo | Definição |
|---|---|
| **Execução** | cada log do worker (`AAAAMMDD_HHMMSS_<sistema>_<id>_<STATUS>.log`), inclusive testes e falhas |
| **Enviada** | log marcado como entregue no painel do worker (`entregues.json`). Vale o que o operador marcou |
| **Base / empresa** | hash curto de CNPJ + nome do arquivo de origem |
| **Registros** | soma dos `inseridos=` de todos os steps |
| **Tempo** | fim (`Quando:` no log) − início (nome do log) = fila → fim |
| **Enviadas de primeira** | bases enviadas que só tiveram uma execução |

Detalhes que derrubam a conta se esquecidos:

- O mesmo job pode estar no `entregues.json` duas vezes (marcado ainda como
  `_PROCESSANDO` e depois como `_CONCLUIDO`). Entrega e log se casam pelo nome
  **sem o `_STATUS`**, e a entrega é deduplicada por essa chave.
- O `id` do log nem sempre é hexadecimal (`teste-lc`): o padrão do nome aceita
  qualquer texto sem `_`.
- `entregues.json` sobrevive à limpeza de logs antigos; a entrega conta mesmo
  se o log já foi apagado.
- Testes do importador Excel usam CNPJ padrão + `planilha.json` e caem todos na
  **mesma base** (mais de 150 execuções). Por isso "rodadas até enviar" usa
  mediana, não média, e "bases" fica levemente subcontado.

## Privacidade (regra fixa)

O log traz **CNPJ do cliente** e **nome do arquivo** de origem. Nenhum dos dois
entra no `producao.json`: o gerador guarda só o `baseId` (hash) e UF/regime.
Antes de publicar um retrato novo, confira que o arquivo não tem CNPJ, `.FDB`,
`.GDB` nem "Empresa".

## Limite atual e próximas fases

A marcação de entrega no painel do worker é **manual** e parou de ser feita: a
última é de 07/10/2026. De outubro em diante "enviadas" está subcontado — o
número real de entregas está no portal (aba Solicitações). Por isso:

1. **Fase 1 (feita)** — aba Produção a partir dos logs + `entregues.json`.
2. **Fase 2** — o worker passa a ter um **número sequencial** por job (além do
   UUID interno) e grava esse número como **assinatura** dentro do arquivo
   entregue (`.rar`).
3. **Fase 3** — o relatório baixa o arquivo entregue de cada solicitação
   (`/file/migracao/baseMigrada/{idSolicitacao}`), lê a assinatura e liga
   solicitação ↔ job. Aí "enviada" deixa de depender de marcação manual, e dá
   para saber quantos jobs cada solicitação consumiu até o que foi entregue.
