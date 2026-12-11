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
(`dados/producao.json`), não uma consulta ao vivo: o worker roda na máquina
local, atrás do túnel, e a Vercel não alcança os logs dele.

Desde 11/12/2026 o retrato fica atrás do **mesmo login** das outras abas: um
login libera Solicitações, Produção e Desenvolvimentos. O arquivo é entregue
pela função `api/producao.js`, que confere o token no portal antes de responder.
Só ter o cookie não basta, e um cookie inventado leva 401. O endereço direto
`/dados/...` (e o antigo `/producao.json`) é desviado para a página inicial no
`vercel.json`.

## Como atualizar

Na máquina do worker:

```
npm run producao
```

O script lê `C:\migrador-worker\logs-migracoes\*.log` e
`C:\migrador-worker\entregues.json` e regrava `dados/producao.json`. Depois: commit +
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

## Enviada = anexo no portal (Fase 3)

A marcação manual no painel do worker parou em 07/10/2026. Desde a Fase 3,
"enviada" vem do **anexo da solicitação**: o gerador varre
`/file/migracao/baseMigrada/{idSolicitacao}` (200 = tem arquivo, 404 = não tem)
e descobre qual job gerou cada arquivo. A marca manual continua valendo, somada.

Como o anexo é ligado ao job, em ordem de confiança:

| Vínculo | Como | Confiança |
|---|---|---|
| **assinatura** | linha `-- MIGRADOR-LC job=N ...` no cabeçalho do `.sql` (worker desde 11/12/2026) | exata |
| **pacote LC WEB** | `MIGRACAO_<data_hora>_lcweb.zip` dentro do `.rar` = mesmo nome no log do job | exata |
| **horário** | `-- Dump completed on <data hora>` no fim do `.sql` cai entre 5 s antes e 120 s depois do fim do job | alta |
| **sem vínculo** | o arquivo não tem a marca do migrador web (outra ferramenta) ou o job não está nos logs | — |
| **arquivo sumiu no portal** | o portal responde 500 `NoSuchKey`: tem o registro, perdeu o arquivo no S3 | — |

Medições que fixaram a janela do horário (11/12/2026):

- Nos 20 anexos com vínculo exato (LC WEB), fim do job − rodapé do dump deu 0 a
  2 s em 18 e 57/109 s nos outros dois. Nunca negativo.
- Dos anexos desde 02/09 com rodapé, 193 têm um job a ±5 s.
- **Não usar a data do arquivo `.sql` dentro do `.rar`.** Quando o operador
  baixa o `.sql` e compacta ele mesmo, essa data vira a hora do download. A
  primeira tentativa usou essa data com ±180 s e ligou 161 anexos, a maioria
  errada.

Retrato de 11/12/2026: 350 anexos desde 02/09 — 194 ligados a um job, 149 sem a
marca do migrador web (feitos por outra ferramenta), 7 com a marca e sem job.

O anexo é o banco do cliente: o gerador baixa para uma pasta temporária, lê só
o começo e o fim do `.sql` e apaga. O nome do anexo pode ter nome e CNPJ do
cliente e **não é guardado** (só a hora do envio, que vem no prefixo, e o
sistema quando o nome é o `MIGRACAO_<SISTEMA>.rar` do worker). O cache fica em
`scripts/.cache/` (fora do git). A varredura leva ~2 min na primeira vez; depois
só baixa anexo novo ou trocado. Sem internet: `node scripts/gerar-producao.js --sem-portal`.

# Aba Desenvolvimentos (pedidos de relatório no portal)

Lê ao vivo a tela **Desenvolvimento > Listar** do Portal LC pela função
`api/desenvolvimentos.js`, com a sessão de quem está olhando (mesmo login das
Solicitações). As métricas vêm do relatório montado antes com o Kiro Crew; o
visual é o tema claro LC das outras abas.

## O que entra

- Categoria `LC SISTEMAS ERP`, subcategoria `RELATÓRIOS`.
- Status `NOVO`, `EM ANALISE`, `EM DESENVOLVIMENTO`, `EM TESTE`, `EM FILA` e
  `CONCLUIDO`. O concluído entra porque é ele que mostra o que foi entregue.
- Os três valores ficam no `CONFIG_DEV` de `desenvolvimentos.js`. A função
  confere de novo no navegador, caso o portal ignore algum filtro.

A lista não traz prazo, conclusão nem chat. Esses dados vêm do detalhe
(`/api/desenvolvimentos/{id}`), lido só para os pedidos do período escolhido.
O detalhe de um pedido concluído fica guardado no `localStorage` e não é
baixado de novo. Um pedido em aberto é relido uma vez a cada carga. Do chat
ficam guardados só o papel de quem escreveu e a hora, nunca o texto.

## Período

O período vale para a **data de abertura** (`dataCriacao`) ou, se escolhido no
filtro, para a **data de conclusão**. O padrão são os últimos 60 dias, a mesma
janela do relatório do Kiro.

## Definições

| Métrica | Regra |
|---|---|
| **Entregue** | primeiro evento `EM TESTE` do histórico. Se o pedido foi concluído sem passar por teste, vale o evento `CONCLUIDO`, e a tabela marca "direto p/ concluído". |
| **Conclusão** | último evento `CONCLUIDO` do histórico. Sem esse evento, usa `dataConclusao` (que vem só com a data). |
| **Dias úteis até a entrega** | dias úteis entre a abertura e a entrega, sem contar o dia da abertura. Entrega no mesmo dia = 0. Fim de semana e feriado (os mesmos da aba Solicitações, inclusive `FERIADOS_EXTRA`) não contam. |
| **1ª resposta da equipe** | horas corridas da abertura até a primeira mensagem de alguém que não é `REVENDA`. O "% em até 24 h" é calculado só sobre os pedidos que tiveram resposta. |
| **Quem deve retorno** | vale só para pedido em aberto. Se a revenda escreveu por último (ou ninguém escreveu ainda), aparece "aguardando equipe LC". Se a equipe escreveu por último, aparece "aguardando revenda". Pedido concluído aparece como "encerrada". Mensagem `INATIVO` (excluída no portal) não conta. |
| **Parada** | aberta sem mensagem nem mudança de status há 7 dias ou mais (`PARADA_DIAS`). |
| **Sem retorno da revenda** | concluída depois de passar por teste, sem nenhuma mensagem da revenda depois da entrega. |
| **Prazo** | o `dataPrazo` do portal. Na amostra de dez/2026, nenhum pedido de relatório tinha esse campo preenchido. Por isso o KPI "Entregues no prazo" aparece vazio. Para usar um prazo padrão, preencha `PRAZO_DIAS_UTEIS` (abertura + N dias úteis); a tabela marca esse prazo com `*`. |
| **No prazo** | entrega até o fim do dia do prazo. Atrasada = em aberto, sem entrega, depois do fim do dia do prazo. |

O calendário de volume mostra até 3 meses, terminando no fim do período. Os
filtros de revenda, status e "quem deve retorno" valem para ele, mas as datas
não, porque o próprio calendário serve para escolher a data. Clicar num dia
filtra a aba inteira para aquele dia.

## Conferência

Em 11/12/2026, com os 45 pedidos do retrato do Kiro (04/12, janela de 60 dias),
a aba deu os mesmos números do relatório do Kiro: 27 abertos, 18 concluídos e
1ª resposta com mediana de 4,3 h e P90 de 30,9 h. O "em até 24 h" deu 80% aqui
e 78% lá, porque lá o pedido sem resposta entra no denominador.

Em 11/12/2026, com o portal ao vivo:

- O portal respeita os filtros de categoria, subcategoria e status (vários
  `status=` na mesma chamada). Sem filtro, a lista tem 3.271 pedidos.
  `RELATÓRIOS` é a única subcategoria que começa com "re".
- Com os 6 status há 1.387 pedidos de relatório, de 2020 até hoje. Em aberto
  (sem `CONCLUIDO`, igual à tela do portal) são 33: 13 em análise, 13 em teste
  e 7 novos.
- Nos 60 dias até 11/12: 42 pedidos, 13 concluídos, 25 entregues para teste,
  1ª resposta com mediana de 4,1 h, entrega com mediana de 1 dia útil.
  Nenhum dos detalhes lidos tinha `dataPrazo`.
- A rota responde **415** se o GET vier sem `Content-Type: application/json`.
  A função manda esse cabeçalho.
- "Tudo" no período lê o detalhe dos ~1.400 pedidos na primeira vez (alguns
  minutos). Os concluídos ficam guardados no navegador, e as cargas seguintes
  são rápidas.

## Privacidade

Cliente, CNPJ e revenda aparecem na tela e no CSV porque vêm ao vivo da sessão
de quem está olhando. Nada disso fica em arquivo versionado.

Clicar numa linha da tabela abre a conversa do pedido (mensagens, anexos e
histórico de status). O texto é buscado no portal na hora e fica só na memória
da página. Não vai para o `localStorage` nem para o CSV, e some ao recarregar.

Os anexos da conversa baixam pelo mesmo caminho do portal
(`/api/desenvolvimentos/mensagens/arquivos/{id}`, com o token de quem está
olhando), passando pela função com `?arquivo=id`. O campo `url` do anexo é a
chave interna do arquivo, não um link. O arquivo sai sempre como download
(`application/octet-stream`, `attachment`, `nosniff`) e nunca é aberto dentro do
site, porque vem de cliente e pode ser qualquer coisa. Anexo acima de 4 MB
recebe aviso para baixar pelo portal, porque a Vercel corta respostas maiores
que ~4,5 MB.
