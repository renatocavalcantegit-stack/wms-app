# Servidor do WMS (Fase 1e)

API em Node.js (Fastify) com banco PostgreSQL, em SQL puro. O servidor também entrega as telas do app.
- Fase 1a: o servidor APLICA as ações da Separação que chegam pelo `/api/sincronizar`.
- Fase 1b: o coletor da Separação entra pelo servidor e manda as ações por uma fila de envio,
  que funciona sem rede (`js/dados/fila.js` e `js/sincronizacao.js`).
- Fase 1c: a Gestão ganha a aba **Ao vivo** (`gestao-ao-vivo.js`), com a separação de verdade:
  andamento dos pedidos, último contato de cada separador e as ações não aplicadas (conflitos).
  O coletor dá sinal de vida a cada 30 s (o "batimento"), mesmo sem ação nova.
- Fase 1d: a **lista do coletor vem do servidor** (`GET /api/separacao`).
  O coletor guarda uma cópia para trabalhar sem rede, e o que está na fila de envio nunca é apagado
  (regra em `compartilhado/regras/juntar-pedidos.js`).
- Fase 1e (esta, v58): o **quadro da Separação da Gestão vale de verdade** (`gestao-separacao-real.js`).
  O coordenador arrasta o pedido para a fila de um separador e o coletor dele mostra **só a fila dele**, na ordem do quadro.
  E o **login único**: separador, conferente e embarque ficam em um aparelho de cada vez; o coordenador desconecta
  o coletor perdido pela tela **Dispositivos** (menu do usuário, na Gestão).

As outras telas (Conferência, Estoque...) e os outros quadros da Gestão continuam com os dados só no aparelho,
como na demonstração; com o servidor, essas abas mostram o aviso **Simulação**.

## Estrutura

```
db/migracoes/001_base.sql   todas as tabelas, comentadas (comece por aqui)
db/migracoes/002_...sql     mudanças depois da 001: 002 quantidade quebrada · 003 resultado de cada ação
                            · 004 último contato do aparelho e "visto" das ações não aplicadas
                            · 005 fila do separador, rota e aguardando no pedido; aparelho e fim da sessão (login único)
                            · 006 passo do item da vez (a bolinha do item na gaveta da Gestão)
                            · 007 conferência: um registro por pedido (fila do conferente, volumes, observação) e o que foi contado
                            · 008 ocorrências do pedido (corte e cancelamento) e devoluções ao estoque (entradas pendentes)
                            · 009 entrega da devolução do pedido cancelado (a_entregar → pendente; quem e quando entregou)
                            · 010 observação do pedido (o texto do vendedor no Sankhya e quem leu: observacao_ciencias)
                            · 011 notas de entrada (notas, recebimentos, volumes e o histórico de movimentos do estoque)
                            · 012 produto novo pela nota (de qual nota o produto veio, avisos da nota, número das embalagens)
                            · 013 conferência da nota no coletor (a ação da fila de cada recebimento, índices)
                            · 014 conferência por volume (volumes_entrada; de qual volume veio cada recebimento)
                            · 015 impressoras de etiqueta da rede (não é apagada pelo semear)
                            · 016 transferência (o movimento do tipo transferencia)
                            · 017 o volume continua no endereço depois de armazenado (volumes_conteudo)
                            · 018 carga (conferência em lote de várias notas) · 019 ordem da separação (ruas na ordem)
                            · 020 baixa do estoque na separação (divergências de saldo)
                            · 021 abastecimento (mínimo/máximo, tarefas e origens) e inventário rotativo (v93)
                            · 022 cadastro: seta da etiqueta do endereço, número automático do endereço, quem mudou o checkout (v94)
                            · 023 integração com o Sankhya: dados do Sankhya no pedido, linhas de origem, estado, fila e histórico (v95)
                            · 024 equipe: setor padrão e usuário sem PIN; operação da sessão (coletor separa, posto confere) (v96)
db/migrar.js                cria o banco e aplica os .sql de db/migracoes/ que ainda não rodaram
db/semear.js                apaga e carrega a demonstração (os mesmos js/demo-*.js do app). Pelo terminal, sem pedidos
                            na conferência (o teste operacional começa na Separação); os testes carregam também os já separados

src/banco.js                conexão com o PostgreSQL e transação
src/senha.js                PIN guardado com hash (scrypt), nunca o PIN
src/consultas/              TODO o SQL, separado por assunto
  sessoes.js                usuário, criar e encerrar sessão de turno, quem é o dono do token, Dispositivos
  produtos.js               produto pelo código de barras ou código interno
  pedidos.js                lista e detalhe dos pedidos da separação; a lista do coletor (com os itens)
  acoes.js                  grava as ações sincronizadas sem repetir e aplica cada uma
  aplicar-acoes.js          lê o pedido, pergunta à regra o que muda e grava
  aplicar-conferencia.js    o mesmo para as ações da Conferência; o pedido separado entrando na conferência
  conferencia.js            a lista do posto do conferente (pedido inteiro, com as partes e os itens separados)
  quadro-conferencia.js     o quadro da Conferência: caixa, filas dos conferentes, mover e pular conferência (Montagem)
  painel.js                 o painel Ao vivo da Gestão: pedidos, separadores e ações não aplicadas (em standby)
  quadro.js                 o quadro da Separação: caixa de entrada, fila de cada separador, rota e lotes
  ocorrencias.js            corte de item e cancelamento do pedido (aba Ocorrências da Gestão)
  devolucoes.js             a devolução ao estoque: entrada pendente "DEV PV-…" com o que saiu da caixa
  abastecimento.js          (v93) mínimo/máximo, tarefa automática, passos do coletor e a planilha
  inventario.js             (v93) inventário rotativo (criar, contar, finalizar, sincronizar) e as divergências de saldo
  cadastro.js               (v94) consulta (produto, endereço, volume), embalagens, endereço padrão, endereços e checkout
src/rotas-api/              os endereços da API (validam a entrada e chamam as consultas)
src/tempo-real.js           canal SSE: avisa as telas conectadas na hora
src/telas.js                entrega as telas do app (só a lista do que é do app: nunca server/, .env, .git...)
src/servidor.js             junta tudo e faz o controle de login
src/iniciar.js              liga o servidor

testes/                     testes contra um banco SÓ de teste (wms_teste), recriado a cada execução
```

## Ordem sugerida para ler

1. `db/migracoes/001_base.sql`: o que o sistema guarda. Depois, a `002` e a `003`, que mudam o que veio depois.
2. `src/consultas/`: como lê e grava (cada função é um ou dois SQL comentados).
3. `src/rotas-api/`: o que a API recebe e devolve.
4. `src/servidor.js`: como o login protege as rotas.
5. `testes/api.test.js`: exemplos de uso de cada rota.
6. `../compartilhado/regras/acoes-separacao.js` e `testes/separacao.test.js`: o que cada ação da Separação faz.

## Primeira vez

1. Copie `.env.example` para `.env` e preencha a senha do usuário `postgres` (o `.env` não vai para o git).
2. Instale as dependências:

```bash
npm install
```

3. Crie o banco e as tabelas:

```bash
npm run migrar
```

4. Carregue a demonstração:

```bash
npm run semear
```

## Rodar

```bash
npm run dev
```

O servidor atende em http://localhost:3000 (porta `PORTA` do `.env`). Para conferir: http://localhost:3000/api/saude

Abra http://localhost:3000 no navegador para usar o app **com o servidor**: o login do separador é conferido
no servidor e cada ação da separação vai para o banco. A linha embaixo do nome mostra o envio
("Tudo enviado", "Enviando…", "Sem rede há X min · N a enviar").

### HTTPS (v88): https://wms.doteo.com.br

Sem HTTPS (em `http://192.168.1.50:3000`) o Chrome **não** trata o WMS como app seguro: não oferece "Instalar app",
não abre em tela cheia e o **service worker não funciona** (recarregar sem Wi-Fi mostra o "sem internet" do Chrome).

Como ficou:
- **Endereço:** `wms.doteo.com.br`, registro A na **Cloudflare** apontando para `192.168.1.199` (o PC servidor; antes da virada de 21/12/2026 era `192.168.1.50`), "DNS only"
  (nuvem cinza). O roteador resolve esse nome normalmente (conferido: não bloqueia nome público com IP interno).
- **Certificado:** gratuito do **Let's Encrypt**, validado pelo DNS (`src/certificado.js`): o servidor escreve um
  registro TXT temporário (`_acme-challenge.wms...`) na Cloudflare, o Let's Encrypt confere e o registro é apagado.
  O servidor **não** fica aberto para a internet. Vale 90 dias.
- **Token:** `CLOUDFLARE_TOKEN` no `.env`, um token que **só edita o DNS** de `doteo.com.br`
  (nunca no chat nem no GitHub).
- **Arquivos:** `server/certificado/` (fora do git: tem a chave secreta do servidor).
- **Mudou o `manifest.json`** (nome, ícone, orientação da tela; ex.: v156): o Android guarda essas informações na hora
  de instalar. Para valer logo, desinstalar o app do coletor e instalar de novo, com a fila de envio vazia.
- **Troca de domínio (dez/2026):** o WMS passou a usar só o `doteo.com.br` (`wms.doteo.com.br` e `demo.doteo.com.br`).
  Ao ligar, se o certificado guardado for de outro nome, o servidor pede um novo na hora (`serveParaODominio`).
  O app instalado no coletor pertence ao endereço: antes de trocar, a fila de cada coletor precisa estar vazia;
  depois, instalar o app de novo no endereço novo. O banco não muda.

Pedir o certificado (uma vez; depois o servidor renova sozinho):

```bash
npm run certificado -- --teste   # ambiente de TESTE do Let's Encrypt: confere que tudo funciona
npm run certificado              # o de verdade
```

Com o certificado na pasta, o `npm run iniciar` liga:
- **porta 443** (`PORTA_HTTPS`): o app em `https://wms.doteo.com.br`;
- **porta 3000** (`PORTA`): só redireciona quem abrir o endereço antigo para o novo;
- **renovação automática:** ao ligar e a cada 24 h confere a validade; faltando menos de 30 dias, pede outro e troca
  sem desligar. Se falhar, registra o erro no log e tenta no dia seguinte.

Sem certificado, nada muda: HTTP na porta 3000. No **Firewall do Windows** é preciso liberar a porta **443**
(perfil Privada). O IP `192.168.1.199` deve ser **reservado** no roteador (DHCP), senão o nome aponta para o lugar errado.

Trocar de endereço muda a "origem" do app: os dados guardados no coletor (sessão, fila) ficam no endereço antigo.
Por isso a troca é feita com a fila de todos os coletores vazia (combinado: recomeçar os testes do zero).

Como o app sabe que tem servidor? Ele lê o `modo.json`. No GitHub Pages é o arquivo do repositório
(`{ "servidor": false }`, modo demonstração); este servidor responde `{ "servidor": true }`.

## Onde o servidor roda (desde 21/12/2026)

No PC servidor **SERVIDORNET** (`192.168.1.199`), como serviço do Windows **`WMS-Doteo`** (NSSM), não mais no
VS Code deste PC de desenvolvimento.

| O quê | Onde |
|---|---|
| Código | `C:\Apps\wms-app` (clone do GitHub, branch `main`) |
| Banco | PostgreSQL 18, serviço `postgresql-x64-18`, dados em `E:\WMS\postgres-dados`, só escuta `localhost` |
| Registro do servidor | `E:\WMS\logs\servidor.log` (troca de arquivo a cada 10 MB) |
| Cópias do banco | `E:\WMS\backups`, feitas pela tarefa agendada **WMS-Doteo backup** (ver "3. Backup") |
| `.env` e `certificado/` | em `C:\Apps\wms-app\server`, acesso só para administradores |

O serviço liga sozinho com o PC (depois do PostgreSQL) e é religado 5 s depois se o processo cair.

**Publicar uma versão nova no servidor** (depois de publicar no GitHub), no PC servidor, dentro de `C:\Apps\wms-app`:

```powershell
git pull
cd server; npm.cmd ci; npm.cmd run migrar
Restart-Service WMS-Doteo
```

Rodar o `migrar` **antes** de reiniciar: o servidor novo espera as tabelas novas. Use `npm.cmd` (não `npm`): o
PowerShell desse PC bloqueia o `npm.ps1` ("a execução de scripts foi desabilitada"), e o comando não roda.

**Nunca** ligue de novo o `npm run iniciar` no PC de desenvolvimento apontando para o banco de lá: seriam dois
servidores conversando com o Sankhya ao mesmo tempo. O banco `wms` desse PC ficou parado em 21/12/2026 como cópia
para voltar atrás.

## Colocar em produção (PC dedicado da empresa)

Checklist para o dia em que o servidor sai do `npm run dev` e passa a rodar o tempo todo em um PC da empresa.
Cada item diz **o que fazer** e **por quê**. Marque `[x]` conforme for fazendo.

O que torna tudo isso menos tenso: os coletores trabalham **sem rede** (fila de envio). Se o servidor reiniciar
por alguns segundos ou cair por alguns minutos, a separação e a conferência continuam, e as ações chegam quando
ele voltar. Ainda assim, o objetivo é que ele **volte sozinho**, sem ninguém precisar lembrar de ligar.

### 1. O PC

- [ ] **SSD** (não HD). Banco de dados vive de ler e gravar no disco; HD é o gargalo mais comum depois do Wi-Fi.
- [ ] **16 GB de memória** (8 GB funciona). O PostgreSQL usa a memória livre como cache.
- [ ] Processador: qualquer i5/Ryzen 5 dos últimos anos sobra para dezenas de coletores.
- [ ] **Nobreak**. Queda de energia é a causa nº 1 de servidor fora do ar em empresa pequena.
- [ ] Na BIOS, **ligar sozinho quando a energia voltar** (opção com nome parecido com "Restore on AC Power Loss" → *Power On*).
- [ ] No Windows, **nunca suspender nem hibernar** (Configurações → Sistema → Energia: "Nunca").
- [ ] **Windows Update fora do expediente** ("Horário ativo" cobrindo o turno do galpão), para não reiniciar no meio do dia.
- [ ] **Cabo de rede** no servidor (não Wi-Fi) e **IP fixo** (os coletores procuram sempre o mesmo endereço).
  O ideal é reservar o IP no roteador (reserva DHCP), para não haver dois aparelhos com o mesmo número.
- [ ] PC **dedicado de verdade**: ninguém usa para navegar, e-mail ou planilha; fica em lugar com acesso restrito.

### 2. O servidor liga sozinho (serviço do Windows)

Hoje o servidor depende de uma janela aberta com `npm run dev`. Se alguém fechar a janela, fizer logoff ou o PC
reiniciar, ele cai. Um **serviço do Windows** liga junto com o PC (antes de qualquer login) e é religado se o
processo morrer. O PostgreSQL já roda assim; o Node precisa ser igual.

- [ ] Instalar o **NSSM** (nssm.cc), uma ferramenta que transforma um comando em serviço.
- [ ] Criar o serviço `wms` rodando `npm run iniciar` dentro de `server/` (o `iniciar`, não o `dev`: o `dev`
  reinicia a cada arquivo salvo, o que só serve para programar).
- [ ] Em *Exit actions*, **Restart** (religar se o processo cair). Em *I/O*, mandar a saída para um arquivo de log
  (ex.: `C:\wms-logs\servidor.log`) com rotação ligada, para o arquivo não crescer para sempre.
- [ ] Tipo de inicialização: **Automático**. Testar: reiniciar o PC sem fazer login e abrir `/api/saude` em outro aparelho.
- [ ] Testar a queda: no Gerenciador de Tarefas, encerrar o processo `node.exe` e conferir que ele volta em segundos.

Ao parar o serviço, o NSSM manda um Ctrl+C para o Node; o `src/iniciar.js` já trata isso e fecha as conexões
com o banco antes de sair.

**Quando reiniciar o Node?** Só para publicar uma versão nova. Um servidor Node não "cansa": ele roda meses sem
parar. Se for preciso reiniciar com frequência para ele voltar ao normal (memória subindo sem parar, por exemplo),
isso é um bug a investigar no log, não uma rotina.

### 3. Backup (o item mais importante desta lista)

Disco morre, Windows corrompe, vírus criptografa. Sem backup, o estoque e o histórico somem junto.

**Como ficou (21/12/2026):** tarefa **WMS-Doteo backup** no Agendador de Tarefas do PC servidor, como SISTEMA,
às **12:30 e 23:00** (se o PC estiver desligado no horário, roda quando ligar). Ela executa
`E:\WMS\scripts\backup-wms.ps1` (a cópia de leitura está em [`scripts/backup-wms.ps1`](scripts/backup-wms.ps1)):
`pg_dump -Fc` para `E:\WMS\backups\wms-AAAA-MM-DD_HHmm.dump`, confere que o arquivo abre, apaga os de mais de
30 dias (guardando sempre os 10 mais novos) e escreve uma linha em `E:\WMS\logs\backup.log` ("OK …" ou "ERRO …").
Cada arquivo tem cerca de 750 KB. A senha é lida de `E:\WMS\pgsenha.txt`, que só administradores e SISTEMA leem.
Se mudar o script no git, copiar de novo para `E:\WMS\scripts` (o `git pull` não mexe lá de propósito).

- [x] Um `pg_dump` **todo dia**, fora do expediente, pelo **Agendador de Tarefas** do Windows. Exemplo:

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_dump.exe" -U postgres -Fc -f "D:\backup-wms\wms-$(Get-Date -Format yyyy-MM-dd).dump" wms
```

  (`-Fc` é o formato compacto do próprio PostgreSQL. A senha fica no arquivo `pgpass.conf` do usuário que roda
  a tarefa, nunca escrita no comando.)
- [ ] **Cópia fora daquele PC**: outro computador, nuvem ou HD externo que não fica sempre conectado.
  Backup no mesmo disco não protege contra disco queimado nem contra vírus.
- [x] Apagar os backups mais antigos que N dias (ex.: guardar 30), para o disco não encher.
- [x] **Testar a restauração** pelo menos uma vez (feito em 21/12/2026: restaurado num banco provisório, 49 tabelas com as mesmas contagens), e depois de tempos em tempos: restaurar o arquivo no banco
  `wms_teste` e abrir o app apontando para ele. Backup que nunca foi restaurado não é backup, é esperança.

```powershell
& "C:\Program Files\PostgreSQL\18\bin\pg_restore.exe" -U postgres --clean --if-exists -d wms_teste "D:\backup-wms\wms-AAAA-MM-DD.dump"
```

### 4. Segurança

- [ ] **HTTPS** (seção acima, "HTTPS (v88)"): certificado pedido, porta 443 liberada, IP reservado no roteador.
- [ ] **Nada aberto para a internet.** O servidor só é alcançado pela rede interna. Não criar redirecionamento
  de porta no roteador. (O `host: "0.0.0.0"` do `src/iniciar.js` quer dizer "toda a rede local", o que é certo
  para os coletores; quem fecha a porta para fora é o roteador.)
- [ ] **Firewall do Windows**: liberar só a porta do WMS, e só no perfil de rede "Privada"/do domínio.
- [ ] **PostgreSQL só para o próprio PC**: no `postgresql.conf`, `listen_addresses = 'localhost'`. Só o Node conversa
  com o banco, e ele está na mesma máquina. (Mudanças no `postgresql.conf` e no `pg_hba.conf`: fazer passo a passo,
  com backup do arquivo antes.)
- [ ] **Usuário do banco só para o WMS**: o `.env` de produção usa um usuário que lê e grava as tabelas do `wms`,
  e não o `postgres` (que pode tudo, inclusive apagar bancos). Se um dia houver uma falha no app, o estrago fica limitado.
  As migrações continuam rodando com o `postgres`.
- [ ] **`.env` com senha forte**, fora do git (já está no `.gitignore`), e só no PC do servidor.
- [ ] Atualizações do Windows e do Node em dia (versão LTS do Node), aplicadas fora do expediente.

### 5. Se ficar lento: medir antes de mexer

Para o volume de um galpão (dezenas de coletores, algumas dezenas de pedidos por segundo nos picos), o Fastify
e o PostgreSQL têm folga de sobra. O Node atende vários coletores ao mesmo tempo porque, enquanto espera o banco
responder a um, atende o próximo (o "event loop"); o banco recebe até 10 consultas ao mesmo tempo pelo pool
(`src/banco.js`) e as outras esperam milissegundos na fila.

Quando alguém disser "está lento", investigar nesta ordem:

1. **Wi-Fi do galpão.** O log do servidor mostra o tempo de cada resposta (`responseTime`). Se o log diz 20 ms e
   o coletor sente 3 segundos, o problema está no caminho (rádio, access point longe), não no servidor.
2. **Uma consulta específica lenta.** Achar no log qual rota demora e rodar o SQL dela com `EXPLAIN ANALYZE` no
   PostgreSQL. Se aparecer "Seq Scan" em tabela grande, falta um índice (que entra por uma migração nova).
3. **O PC.** Gerenciador de Tarefas: disco em 100% (HD em vez de SSD?), memória cheia, outro programa pesado rodando.

Problemas de **duas pessoas mexendo na mesma coisa ao mesmo tempo** não são de velocidade, são de correção, e quem
resolve é o banco: as transações (`emTransacao` em `src/banco.js`) e as regras gravadas nas tabelas (`CHECK`,
`UNIQUE`, `FOR UPDATE`). Regra de negócio que não pode ser quebrada mora no banco, não só no JavaScript.

## Testes

```bash
npm test
```

## API

| Método e endereço | Login? | O que faz |
|---|---|---|
| `GET /api/saude` | não | servidor e banco no ar |
| `POST /api/login` | não | `{ login, pin, aparelho? }` → `{ token, expiraEm, login, nome, perfil }`. **409** se a pessoa (separador, conferente, embarque) já está conectada em outro aparelho |
| `POST /api/logout` | sim | encerra a sessão deste aparelho (o Sair do app) |
| `GET /api/produtos/:codigo` | sim | produto pelo código de barras ou código interno, com embalagens e endereços com saldo |
| `GET /api/pedidos?setor=exp` | sim | pedidos do setor (`exp` ou `mont`), opcional `&status=pendente` |
| `GET /api/pedidos/:id` | sim | pedido com os itens na ordem de separação e os códigos de barras |
| `GET /api/separacao?setor=exp` | sim | a lista do coletor: `{ agora, pedidos, ordem }` (v90: `ordem` = a ordem da caminhada, ver "Ordem da separação"), **só a fila de quem pediu** (na ordem do quadro), o que ele está separando e o que concluiu hoje, cada um com os itens, `separador_nome`, `doca_id` e `ordem_fila` |
| `GET /api/conferencia?setor=exp` | sim | a lista do posto: `{ agora, pedidos }`, **só a fila do conferente** (na ordem do quadro), o que ele está conferindo e o que conferiu hoje; cada pedido com cliente, rota, separador, doca (ou as partes, cada uma com a doca), os itens separados e as contagens |
| `POST /api/sincronizar` | sim | `{ acoes: [{ id, tipo, dados, feitaEm }], pendentes? }` → `{ novas, repetidas, recusadas }`. Com `acoes: []` é o batimento: só grava o último contato. `pendentes`: quanto o aparelho tem na fila (a tela de Dispositivos mostra). `passo?` = `{ passo: 1 ou 2, itens: [{ pedido, sequencia }] }`: o item da vez com o endereço lido (1) ou o produto bipado (2); só para a Gestão acompanhar, não é ação |
| `GET /api/tempo-real?token=...` | sim | canal SSE; eventos `acoes` (chegaram ações), `contato` (batimento de um coletor), `painel` (uma ação foi marcada como vista), `quadro` (o quadro mudou), `estoque` (uma nota de entrada mudou) e `dispositivos` (um aparelho entrou ou saiu) |
| `GET /api/quadro/separacao?setor=exp` | coordenador do setor | `{ agora, pedidos, separadores }`: o que ainda não foi separado (caixa de entrada e filas, com o andamento) e todos os separadores, com o contato e quantos separaram hoje |
| `POST /api/quadro/mover` | coordenador do setor | `{ setor, unidade, para, ordem }`: muda o pedido (ou o lote inteiro) de fila. `para` = login, `null` = caixa de entrada; `ordem` = a coluna de destino depois de soltar. **409** em separação ou sem rota |
| `POST /api/quadro/rota` | coordenador do setor | `{ setor, pedido, rota }`: define a rota do pedido que chegou sem rota |
| `POST /api/quadro/lotes` | coordenador do setor | `{ setor, pedidos }` → `{ id, posicoes }`: agrupa pedidos da caixa num lote |
| `POST /api/quadro/lotes/:id/desfazer` | coordenador do setor | `{ setor }`: desfaz o lote que ainda não começou |
| `GET /api/quadro/conferencia?setor=exp` | coordenador do setor | `{ agora, pedidos, conferentes }`: o que ainda não foi conferido (caixa e filas, com o `andamento`: itens e unidades conferidos) e todos os conferentes, com o contato e quantos conferiram hoje. Na Montagem, também os entregues à montagem hoje |
| `POST /api/quadro/conferencia/mover` | coordenador do setor | `{ setor, pedido, para, ordem }`: muda o pedido de fila (`para` = login do conferente, `null` = caixa). **409** em conferência |
| `POST /api/quadro/conferencia/pular` | coordenador da Montagem | `{ setor: "mont", pedidos }` → `{ feitos, erros }`: dispensa a conferência (status `dispensada`); o pedido vai direto para a montagem |
| `GET /api/ocorrencias?setor=exp` | coordenador do setor | `{ ocorrencias }`: o histórico do setor, mais novas primeiro (até 200) |
| `GET /api/ocorrencias/pedido?setor=exp&pedido=PV-…` | coordenador do setor | `{ pedido }`: etapa, itens (pedido, na caixa, a devolver) e quem está com ele. **404** não existe |
| `POST /api/ocorrencias` | coordenador do setor | `{ setor, pedido, tipo: "corte" ou "cancelamento", cortes: { produto: novaQtd }, motivo, referencia }` → `{ ocorrencia, pedido }`. **409** quando a etapa não deixa (ex.: já embarcado), **400** sem motivo/referência ou corte inválido |
| `GET /api/dispositivos` | coordenador | `{ agora, esta, dispositivos }`: os aparelhos conectados (o token nunca sai do servidor) |
| `POST /api/dispositivos/:id/desconectar` | coordenador | encerra a sessão do aparelho (coletor perdido ou quebrado) |
| `GET /api/painel/separacao?setor=exp` | coordenador | `{ agora, pedidos, separadores, naoAplicadas }` para a aba Ao vivo |
| `POST /api/painel/nao-aplicadas/:id/vista` | coordenador | marca a ação não aplicada como vista (sai da lista); 404 se não existe ou já foi vista |
| `GET /api/estoque/notas` | gestor de estoque (v89: o estoquista não lê mais; a Consulta de recebimentos saiu do coletor) | `?nf=&fornecedor=&de=&ate=&conferencia=&divergencia=&armazenamento=&pagina=1&porPagina=20` → `{ notas, total, pagina, porPagina, contagens }`: a lista da aba Entrada, **filtrada e paginada no banco** (`porPagina` = 10, 20, 30 ou 50); `contagens` são os indicadores do topo |
| `GET /api/estoque/notas/:id` | gestor de estoque, estoquista (só lê, v83) | `{ nota, conferencias, volumes, produtos, docas, recusas }`: o detalhe da nota (para a tela e a reimpressão das etiquetas). Cada conferência traz `usuario` (quem conferiu); `recusas` = o que o coletor mandou e o servidor não aplicou (v78). **404** não existe |
| `POST /api/estoque/notas/:id/cancelar-pendente` | gestor de estoque | `{ produto }` → `{ status }`: o pendente de armazenar vira cancelado (o saldo continua na doca); grava quem e quando. **409** se não havia pendente |
| `DELETE /api/estoque/notas/:id` | gestor de estoque | (v95) **Lixeira**: exclui a nota do Sankhya ainda sem conferência e fora de carga; ela entra de novo no próximo ciclo |
| `GET /api/integracao` | gestor de estoque, coordenadores | (v95) a situação da integração: ligada, marco, último ciclo, contagens, fila de gravações e os 200 registros mais recentes (`?tipo=`) |
| `POST /api/integracao/ligar` · `/desligar` · `/sincronizar` | gestor de estoque, coordenadores | (v95) ligar (guarda o marco), desligar e "Sincronizar agora" (roda um ciclo e devolve o resumo) |
| `GET /api/equipe` | gestor de expedição e gestor de estoque (todos os tipos; v117) | (v96) `{ perfis, usuarios }`: o cadastro, com `temPin` (o PIN nunca sai) e onde cada um está agora (`operacao`, `setor`) |
| `POST /api/equipe` · `PUT /api/equipe/:login` | os mesmos | (v96) cadastra `{ login, nome, perfil, setorPadrao, pin? }` · altera `{ nome, perfil, setorPadrao, ativo }` (desativar ou mudar o tipo encerra as sessões) |
| `POST /api/equipe/:login/pin` | os mesmos | (v96) `{ pin }` (4 a 6 números): define ou troca o PIN; só o hash fica guardado |
| `POST /api/estoque/notas/importar` | gestor de estoque | "Buscar notas do ERP" → `{ importadas, bloqueadas }`. **Simulado** até o Sankhya ser ligado (as notas de exemplo da demonstração); a nota repetida é bloqueada. Cada importada traz `produtosNovos` (cadastrados pela nota) e `avisos` |
| `GET /api/impressoras` | estoquista, gestor de estoque | v81: o gestor recebe todas (com IP, porta, tamanho e se está ativa); o estoquista só as **ativas**, sem o IP (`[{ id, nome, setor }]`) |
| `POST /api/impressoras` · `PUT /api/impressoras/:id` | gestor de estoque | `{ nome, setor, ip, porta, modelo, larguraMm, alturaMm, ativa }` → a impressora gravada. **400** dado inválido, **409** nome repetido |
| `POST /api/impressoras/:id/teste` | gestor de estoque | imprime uma etiqueta de exemplo. **502** a impressora não respondeu |
| `POST /api/imprimir` | estoquista, gestor de estoque | `{ impressora, etiquetas: [{ codigo, tipo, nota, fornecedor, dia }] }` (até 20) → `{ enviadas, impressora }`. O servidor monta as etiquetas em PPLA (Argox) e manda pela porta 9100 numa conexão só. **404** impressora desativada ou inexistente, **502** não respondeu (espera até 4 s e, se não conectou, tenta mais uma vez; o motivo vai para o registro do servidor) |
| `GET /api/recepcao/notas` | estoquista | (v78) `{ notas, conferencias, produtos, embalagens, docas, volumes }` (v80: `volumes` = os volumes já endereçados, com `acaoId` e os produtos): o que o coletor baixa para conferir sem rede. Só as notas **em aberto** (até 300, as mais recentes), os produtos e as embalagens dos itens delas e as docas (de recebimento e de devolução). Cada conferência traz `acaoId` (a ação da fila que a criou). v83: mais `armazenar: { conferencias, volumes, notas, associacoes, aplicadas }` — o pendente das docas de **qualquer** nota (até 3.000 linhas), os volumes com pendente, o número das notas, os endereços padrão desses produtos e os armazenamentos deste estoquista que o servidor já aplicou (últimos 2 dias) |
| `GET /api/recepcao/enderecos` | estoquista | (v83) a lista enxuta de **todos** os endereços: `[[id, código, tipo, ativo (1/0)], ...]` (uns 150 KB). O coletor baixa uma vez e de novo a cada 12 horas |
| `GET /api/recepcao/sugeridos?produto=` | estoquista | (v83) `[{ enderecoId, qtd }]`: o saldo do produto nos endereços padrão dele (o coletor só mostra com Wi-Fi) |
| `GET /api/movimentacao/origem?endereco=` | estoquista | (v85) a Transferência: `{ endereco, itens: [{ produto, saldo, transferivel }], produtos, embalagens }` — o que há na origem (só com Wi-Fi). `transferivel` = o produto **solto** (saldo − o que está em volume; na doca, também − o que espera armazenamento). v86: `volumes: [{ codigo, tipo, enderecoId, conteudo: [{ produto, qtd }] }]` = os volumes armazenados nele. **404** endereço não existe |
| `GET /api/abastecimento/tarefas` · `POST …/tarefas` · `POST …/tarefas/:id/prioridade` · `POST …/tarefas/:id/cancelar` | gestor de estoque | (v93) lista (filtros `status`, `prioridade`, `busca`, paginada, com os números do topo), gerar, prioridade e cancelar |
| `GET /api/abastecimento/limites` · `PUT …/limites` · `GET …/limites/planilha` · `POST …/limites/importar` | gestor de estoque | (v93) o mínimo e máximo: lista, salvar um, as linhas da planilha e importar (`gravar: false` só confere) |
| `GET /api/estoque/divergencias` · `POST …/:id/encerrar` · `POST …/:id/inventario` | gestor de estoque | (v93) as divergências de saldo da separação e o que fazer com elas |
| `GET /api/inventario` · `GET …/pares` · `GET …/:id` · `POST /api/inventario` · `POST …/:id/finalizar` · `…/sincronizar` | gestor de estoque | (v93) o inventário rotativo: lista, pares para escolher, painel, criar, finalizar e sincronizar (v107: o `…/decidir` saiu) |
| `GET /api/abastecimento/produto?lido=` | gestor ou estoquista | (v93) o produto (código ou código de barras) e os pickings dele, com saldo e mínimo/máximo |
| `GET /api/abastecimento/coletor` · `POST /api/abastecimento/solicitar` · `GET /api/inventario/coletor` | estoquista | (v93) com Wi-Fi: as tarefas pendentes, "Solicitar abastecimento" e os inventários em aberto (contagem cega) |
| `GET /api/cadastro/produto?lido=` · `GET /api/cadastro/consulta/produto?codigo=` · `…/consulta/endereco?lido=` · `…/consulta/volume?codigo=` | gestor ou estoquista | (v94) achar o produto lido (ou a lista da busca) e a CONSULTA: o pedaço do estoque do produto, do endereço ou do volume, no formato da demonstração |
| `GET /api/cadastro/embalagens?produto=` · `POST /api/cadastro/embalagens` · `PUT …/:id` · `DELETE …/:id` | gestor ou estoquista | (v94) as embalagens do produto; criar, editar, excluir (código de barras único no WMS) |
| `GET /api/cadastro/enderecar?lido=` · `POST /api/cadastro/associacoes` · `DELETE /api/cadastro/associacoes?produto=&endereco=` | gestor ou estoquista | (v94) Endereçar produto: o endereço lido e os produtos dele; associar e remover |
| `GET /api/cadastro/gestao` | gestor de estoque | (v94) o cadastro inteiro (endereços, produtos, embalagens, associações) em listas compactas, para as abas da Gestão |
| `POST /api/cadastro/enderecos` · `…/enderecos/lote` · `…/enderecos/:id/desativar` · `…/enderecos/:id/reativar` · `…/enderecos/direcao` | gestor de estoque | (v94) novo endereço, criar em lote, desativar (vazio e sem tarefa), reativar (ID e QR novos) e a seta da etiqueta |
| `POST /api/cadastro/produtos/:codigo/checkout` | gestor de estoque | (v94) liga/desliga a conferência por checkout (grava quem e quando) |
| `GET /modo.json` | não | `{ servidor: true }`: diz ao app que ele está sendo servido pelo servidor |
| `GET /` e os arquivos do app | não | as telas (index.html, js/, compartilhado/, assets/, vendor/...) |

Login: mande o token no cabeçalho `Authorization: Bearer <token>`.
A sessão vale 14 horas (um turno), até a pessoa sair ou o coordenador desconectar. Sessão encerrada responde
**401** com o motivo: `{ erro, motivo }`, onde `motivo` é `coordenador` (desconectado pela Gestão), `saiu` ou `novo-login`.

## Sincronização: o que acontece com cada ação

Cada ação tem um ID criado no aparelho. Se o aparelho reenviar o lote porque a rede caiu antes da resposta,
a ação não é gravada nem aplicada de novo, e a resposta repete o resultado da primeira vez.

As ações são aplicadas na ordem em que foram **feitas** no aparelho (`feitaEm`), não na ordem em que chegaram.

| Tipo | `dados` | O que muda |
|---|---|---|
| `separacao.iniciar` | `{ pedido, lote?, posicao? }` | pedido fica `andamento`, com o login de quem começou e a hora |
| `separacao.item` | `{ pedido, sequencia, qtdSeparada, status, motivo? }` | `status` = `ok` (completo) ou `falta` (com motivo); a quantidade pode ser quebrada |
| `separacao.concluir` | `{ pedido, doca }` | pedido fica `concluido`, com a doca e a hora do fim |
| `separacao.reabrir` | `{ pedido }` | separar novamente: volta para `andamento` com os itens zerados. **Recusada** se a conferência já começou ("SENDO CONFERIDO"); se ninguém começou, o pedido sai da conferência |
| `conferencia.iniciar` | `{ pedido }` | "Iniciar conferência" no posto: fica `andamento`, com o conferente e a hora. Só da fila de quem iniciou |
| `conferencia.contagem` | `{ pedido, produto, qtd }` | quanto foi contado do produto (o valor atual, não a soma). Produto que não é do pedido fica marcado como "fora" |
| `conferencia.finalizar` | `{ pedido, volumes, observacao, posto, contagens }` | `contagens` = tudo o que foi contado. O **servidor** decide: `conferido` ou `divergente` (falta, excesso ou produto fora). Expedição precisa de volumes (1 ou mais) e da observação; Montagem não |
| `conferencia.volumes` | `{ pedido, volumes, observacao }` | corrigir os volumes de um pedido conferido |
| `conferencia.reabrir` | `{ pedido }` | "Conferir novamente": volta para `andamento` com as contagens zeradas |
| `recepcao.conferir` | `{ nota, rotulo, produto, qtd, doca, volumes, dia }` | (v78) uma confirmação da conferência da nota no coletor do estoquista. `volumes` = os códigos que o coletor já imprimiu; **vazio** na conferência por produto (v79). Soma ao conferido, grava o recebimento e os volumes, **põe o saldo na doca e grava o movimento `recebimento`** na mesma transação e recalcula os status da nota. **Recusada** (inteira) se a nota não existe ou foi finalizada, o produto não é da nota, o endereço não é doca, a quantidade passa do pendente (outro coletor conferiu antes) ou um código de volume já existe |
| `recepcao.enderecarVolume` | `{ nota, rotulo, volume, tipo, doca, itens: [{ produto, qtd }], dia }` | (v80) o volume inteiro (palete ou caixa) da conferência por volume entra na doca: grava o volume (`volumes_entrada`) e **um recebimento por produto** ligado a ele, com o saldo na doca e o movimento, na mesma transação. **Recusada inteira** se algum produto passar do pendente ou não for da nota, se o código já existir, se o tipo for inválido, se o volume estiver vazio ou se o endereço não for doca |
| `estoque.transferirVolume` | `{ origem, destino, volume, itens, rotulo }` | (v86) o volume inteiro vai para o destino e continua sendo volume lá; `itens` = o conteúdo que o coletor viu. **Recusada inteira** se o volume não está na origem ou mudou (`MSG_VOLUME_TRANSFERENCIA_MUDOU`), ou se o destino não serve |
| `estoque.transferir` | `{ origem, destino, produto, qtd, rotulo, volume? }` | (v85) a Transferência do coletor: tira da origem, põe no destino e grava o movimento `transferencia`, na mesma transação. v86: com `volume`, a quantidade sai **de dentro do volume** e entra no destino como produto solto (o volume que esvazia deixa o endereço); sem `volume`, só o produto solto sai. **Recusada inteira** se o saldo transferível da origem não der (outro coletor tirou antes; na doca, o que espera armazenamento não sai), se o destino for a origem ou estiver inativo, ou se o perfil não for estoquista |
| `abastecimento.passo` | `{ tarefa, origem, produto, qtd, destino, rotulo }` | (v93) tirou da origem (aéreo) e pôs no picking da tarefa: saldo, movimento `abastecimento` (com `tarefa_id` e o volume, se saiu de dentro de um) e o feito da origem; todas feitas = `concluida`. **Recusada** se a tarefa não está pendente, a origem não é dela, passa do planejado (outro coletor já retirou), o destino é outro, falta saldo, ou o perfil não é estoquista |
| `abastecimento.parcial` / `abastecimento.cancelar` | `{ tarefa, rotulo }` | (v93) encerra a tarefa como parcial (precisa ter abastecido algo) ou cancelada |
| `inventario.contagem` | `{ inventario, endereco, incluidos: [{ produto, qtd }], rotulo }` | (v93) FINALIZAR CONTAGEM do endereço: cada item aberto ganha a contagem da vez (o previsto não bipado conta 0). **Recusada** se o inventário foi finalizado, o endereço não é dele ou já foi concluído, ou o produto não é previsto |
| `recepcao.finalizar` | `{ nota, rotulo }` | (v78) "Finalizar nota": não recebe mais conferências e não reabre; grava quem e quando. Repetida, não muda nada. Nota de devolução: a devolução passa a `recebida` |
| `observacao.ciente` | `{ pedido, momento, resposta }` | (v76) quem leu a observação do pedido: `momento` = `inicio` (resposta `li`) ou `fim` (`apliquei` ou `nao_era`). O papel vem do perfil (separador, conferente, embarque). Grava em `observacao_ciencias` no pedido original (a parte do dividido fica na coluna `parte`); respondeu de novo, vale a última. **Recusada** se o pedido não tem observação ou a resposta não combina com o momento |

Resultado de cada ação (coluna `resultado` em `acoes_recebidas`):
- `aplicada`: mudou o pedido.
- `conflito`: o pedido já está com outro separador. Nada é aplicado; o coordenador vê na aba Ao vivo,
  resolve com o separador e marca como visto (fica gravado quem viu e quando).
- `recusada`: ação inválida (item que não existe, quantidade errada, perfil que não é separador...).
  Desde a Fase 1e, também quando o pedido **não está mais na fila** de quem mandou: o coordenador passou para outra
  pessoa ("O COORDENADOR PASSOU O PV-xxxx PARA OUTRA PESSOA.") ou devolveu para a caixa de entrada
  ("O COORDENADOR TIROU O PV-xxxx DA SUA FILA."), enquanto o coletor estava sem rede. O coletor avisa e volta para a lista.
- `desconhecida`: tipo que o servidor ainda não aplica. Fica guardada, sem mexer em nada.

As três últimas voltam em `recusadas: [{ id, resultado, motivo }]`. Todas as ações, mesmo as recusadas,
saem da fila do aparelho: elas já estão no servidor.

Ainda não faz parte: baixar o saldo do picking no servidor (entra quando o Estoque passar pelo servidor).

## Aba Ao vivo da Gestão (Fase 1c) · em standby

**Em standby desde a v53 (18/11/2026).** As abas da demonstração (Separação, Conferência…) vão passar a funcionar
com o servidor e substituem esta aba. Ela fica escondida e só aparece com `?aovivo` no endereço
(http://localhost:3000/gestao.html?aovivo), para algum teste específico.
**Retirar no fim do projeto:** `gestao-ao-vivo.js`, `js/dados/painel.js`, `compartilhado/regras/painel.js`, o botão
`#tabVivo` (gestao.html e montagem.html), os estilos `vivo-*` do gestao.css e os testes dela. A rota `/api/painel`
e o canal de tempo real podem continuar, se as abas reais usarem.

Abra http://localhost:3000/gestao.html?aovivo, entre como coordenador e clique em **Ao vivo**. A aba relê o painel sempre que
o canal de tempo real avisa (e, por garantia, a cada minuto). O "há X min" é calculado com a hora do servidor.

Situação de cada separador (regra em `compartilhado/regras/painel.js`):

| Situação | Quando |
|---|---|
| Separando | tem pedido em andamento e o coletor deu sinal nos últimos 90 s |
| Livre | sem pedido em andamento, com sinal nos últimos 90 s |
| Sem contato | o coletor não dá sinal há mais de 90 s (três batimentos perdidos): sem rede, desligado ou com o app fechado |
| Não entrou no turno | nunca entrou com o servidor, ou o último contato tem mais de 14 h |

Com o coletor sem rede, as ações continuam na fila do aparelho: a Gestão só vê o andamento quando a rede volta.

## Lista do coletor (Fase 1d)

O coletor baixa a lista ao entrar no setor, a cada 30 s com a lista na tela, quando a rede volta e logo depois
de enviar ações. Nunca enquanto o separador está dentro de um pedido. No menu, com servidor,
"Atualizar a lista do servidor" baixa na hora.

Pedido por pedido, o que vale (`compartilhado/regras/juntar-pedidos.js`):

| Situação | Fica |
|---|---|
| tem ação na fila do aparelho (ainda não chegou ao servidor) | a versão do aparelho |
| sem ação na fila | a do servidor, com o andamento de tela do aparelho (item em que parou, endereço e produto confirmados) |
| existe só no aparelho, sem ação na fila | sai da lista |

Os lotes saem dos próprios pedidos (`lote` e `posicao_lote`). O código do lote montado no coletor é único entre
aparelhos (ex.: `L-K3F9`), porque o servidor junta os pedidos pelo código.
Continuam só no aparelho: baixa de estoque e Ocorrências (corte e cancelamento). A Conferência passa pelo servidor desde a v65.

## Conferência (Fase 2)

Quando a separação termina (`separacao.concluir`), o pedido entra sozinho na **caixa de entrada da conferência**
(tabela `conferencias`, sem conferente). Pedido dividido entre separadores (v72) entra **uma vez só**, já com a
**primeira parte que terminar** (qualquer uma: a 2/2 pode chegar antes da 1/2): o pedido original (ex.: PV-10426).
A lista manda cada parte com `pronta` e os itens da parte ainda em separação com `em_separacao: true` (o posto mostra
apagado e não deixa bipar). O conferente confere o que chegou e pode voltar à fila; quando a outra parte termina, os
itens dela aparecem na mesma conferência. **Finalizar com parte em separação é recusado**
("A PARTE 1/2 DO PV-10426 AINDA ESTÁ EM SEPARAÇÃO."). Separar de novo uma parte tira o pedido da conferência só se
ninguém começou a conferir e nenhuma outra parte continua pronta.

O posto (`conferencia.html`) mostra só a **fila do conferente** (o que o coordenador mandou para ele, na ordem do quadro).
Clicar no pedido (ou bipar) abre o resumo "Iniciar conferência"; Enter começa. Cada leitura conta na hora no posto e vai
pela mesma fila de envio da Separação, ~1 s depois (o valor contado de cada produto). Sem rede, o posto segue conferindo
e manda tudo quando a rede volta. A lista é baixada ao voltar para a fila, a cada 30 s e quando a rede volta
(`juntarConferencia` em `compartilhado/regras/juntar-pedidos.js`: pedido com ação na fila fica como está no posto).
O que muda com cada ação é decidido por `compartilhado/regras/acoes-conferencia.js`.

Ainda só no posto: o envio da observação dos volumes ao Sankhya.
Na Gestão (v67), a aba **Conferência** é o quadro de verdade (`gestao-conferencia-real.js`, regras em
`compartilhado/regras/fila-do-conferente.js`): arrastar para a fila do conferente, ao vivo o que ele já conferiu,
e na Montagem "Pular conferência" (status `dispensada`). Travas no servidor: em conferência não muda de fila;
conferido ou dispensado não volta. O posto que estava com um pedido dispensado é avisado
("O COORDENADOR DISPENSOU A CONFERÊNCIA DO …") e volta para a fila.
O coletor que mandou "separar novamente" de um pedido que já está sendo conferido recebe a recusa e volta para a lista.
Para testar dois postos, a demonstração tem um segundo conferente (`conferente2`, PIN em `js/sessao.js`).

## Estoque no servidor · entrega A: notas de entrada (v77)

Plano aprovado em 25/11/2026, por etapas: **A** notas de entrada (esta), **B** conferência no coletor pela fila,
**C** armazenamento e consulta de saldo (com Wi-Fi). Movimentação, inventário e cadastro de endereços ainda não estão
no servidor: na Gestão de Estoque, essas abas mostram o aviso "Ainda não está no servidor".

- **Tabelas (migração `011`)**: `notas_entrada` e `notas_entrada_itens` (Compra do ERP ou Devolução), `recebimentos`
  (cada confirmação do coletor: soma ao conferido e põe o saldo na doca), `volumes_recebimento` (as etiquetas) e
  `movimentos` (o extrato do estoque).
- **Devolução vira nota**: quando a devolução fica `pendente` (entregue ao estoque), `consultas/devolucoes.js` cria a
  nota do tipo Devolução na mesma transação. Entregar duas vezes não duplica (`devolucao_id` é único).
- **Lista rápida com muitas notas**: os três status da nota (conferência, divergência, armazenamento) ficam gravados
  em `notas_entrada` e são recalculados pela regra `statusDaNota` (`compartilhado/regras/recebimento.js`) a cada
  mudança. Assim a lista filtra e pagina no banco, sem ler todas as notas.
- **Histórico de movimentos (guardado para sempre)**: toda mudança de saldo grava um movimento **na mesma
  transação**. O saldo que existia quando o histórico começou entra como `saldo_inicial` (a migração `011` e o
  `npm run semear` fazem isso). `saldosForaDoHistorico(pool)` (`consultas/notas-entrada.js`) confere se cada saldo é
  igual à soma dos movimentos e devolve as diferenças; os testes rodam essa conferência.
- **Produto novo nasce da nota (migração `012`)**: a nota do ERP traz, em cada item, o cadastro do produto
  (`cadastro`: descrição, unidade, embalagens com código de barras, grupo, pesos...). Na importação, o produto que o
  WMS não tem é cadastrado na mesma transação (`produtos.cadastrado_por_nota` e `cadastrado_em`), com **checkout
  ligado**; o que já existe **não muda**. Código de barras que já é de outro produto: a nota entra, o produto fica sem
  esse código e o aviso vai para `notas_entrada.avisos` (aparece no detalhe). Produto novo sem descrição ou unidade
  bloqueia a nota. Regra `cadastrosDasNotas` em `compartilhado/regras/recebimento.js`.
- **Coletor**: com servidor, a separação não faz mais a baixa no estoque guardado no aparelho (a baixa no servidor
  fica para depois, decisão de 25/11/2026). A recepção no coletor passou para o servidor na entrega B (abaixo).

## Estoque no servidor · entrega B: conferência da nota no coletor (v78)

- **v80 (28/11/2026), por volume**: o coletor cria e monta os volumes só no aparelho (`js/dados/recepcao-volumes.js`)
  e manda `recepcao.enderecarVolume` com o volume pronto. O detalhe da nota (`GET /api/estoque/notas/:id`) traz
  `volumesEntrada` (cada volume com quem montou e os produtos). Volume recusado volta a "montando" no coletor.
- **v79 (28/11/2026)**: o coletor junta os produtos conferidos numa lista "aguardando doca" (`js/dados/recepcao-lista.js`,
  só no aparelho) e, no "Endereçar", manda **uma `recepcao.conferir` por produto**, todas com a doca lida e
  `volumes: []`. O servidor não mudou: só a regra passou a aceitar a conferência sem volume.

- **Sem esperar a rede**: o coletor baixa as notas em aberto (`GET /api/recepcao/notas`) para a chave
  `wms-bb-recepcao-v1` (poucos KB) ao abrir, a cada 30 s e depois de cada envio. Cada confirmação vira a ação
  `recepcao.conferir` e o "Finalizar nota" vira `recepcao.finalizar`, pela fila de sempre (`/api/sincronizar`).
  Quem aplica é `consultas/recepcao.js`, com as regras de `compartilhado/regras/recebimento.js`.
- **Cópia local**: até o servidor mostrar a confirmação, ela fica numa lista local que soma ao conferido da tela
  (`js/dados/recepcao.js`). Sai quando aparece no que o coletor baixa (`recebimentos.acao_id`, migração `013`) ou
  quando o servidor recusa.
- **Código do volume**: o coletor gera — os 6 primeiros caracteres do código do aparelho + a sequência dele
  (`V3FA2C-0001`, regra `codigoDoVolumeDoAparelho`). O servidor ainda recusa um código repetido, por garantia.
- **Dois coletores passaram do pendente** (decisão de 25/11/2026): a confirmação que chega por último é recusada
  **inteira**. O coletor mostra o aviso ("descarte as etiquetas") e o detalhe da nota na Gestão mostra a recusa.
- **Saldo e histórico**: o saldo da doca e o movimento `recebimento` são gravados na mesma transação;
  `saldosForaDoHistorico` continua devolvendo `[]` nos testes.
- Com servidor, os outros menus do coletor do estoquista (Cadastro, Movimentação, Inventário) mostram "Ainda não
  está no servidor". O Armazenamento e a Consulta de recebimentos entraram na entrega C (v83, abaixo).

## Estoque no servidor · entrega C: armazenamento no coletor (v83)

Plano aprovado em 02/12/2026. Sem migração: usa `recebimentos.armazenado`, `saldos`, `movimentos` (tipo
`armazenamento`) e `associacoes` (endereço padrão), que já existiam.

- **Sem esperar a rede**: o coletor baixa junto com as notas o que está **pendente nas docas** (de qualquer nota,
  aberta ou finalizada) e, uma vez a cada 12 horas, a **lista enxuta de endereços** (`js/dados/enderecos-coletor.js`,
  chave `wms-bb-enderecos-v1`). Cada armazenamento vira `recepcao.armazenar` (`{ produto, doca, destino, qtd, dia }`)
  ou `recepcao.armazenarVolume` (`{ volume, doca, destino, itens, dia }`) na fila de sempre. Quem aplica é
  `consultas/armazenamento.js`, com as regras de `compartilhado/regras/recebimento.js`.
- **Cópia local**: o armazenamento feito no coletor já abate o pendente da tela (`armazenados`, em
  `js/dados/recepcao.js`). Sai quando o servidor conta que aplicou (`armazenar.aplicadas`, lido de
  `acoes_recebidas`) ou quando foi recusado (o pendente volta).
- **Conflito** (decisão 1): se outro coletor armazenou antes e não sobrou pendente ou saldo na doca, a ação é
  **recusada inteira** e o coletor avisa. Nada sai pela metade.
- **Palete inteiro** (decisões 2 e 3): bipar a etiqueta do volume na doca leva **tudo o que falta armazenar dele**
  para **qualquer endereço ativo**. O coletor manda o que viu (`itens`); se mudou, recusa (`MSG_VOLUME_MUDOU`).
  Armazenar o produto solto tira primeiro das linhas sem volume, para não desmontar o palete à toa.
- **Saldo dos sugeridos** (decisão 4): só com Wi-Fi (`GET /api/recepcao/sugeridos`); sem rede a tela mostra "—".
  O coletor nunca baixa o estoque inteiro. Sem o saldo da doca, o coletor limita pelo pendente; o servidor confere
  o saldo de verdade.
- **Consulta de recebimentos** (decisão 5): lê `GET /api/estoque/notas` e `/:id` na hora (só com Wi-Fi), que o
  estoquista passou a poder ler. Mexer na nota continua sendo só do gestor.
- **v84, por data**: o coletor abre pelos cartões das datas e manda `data` (AAAA-MM-DD) em `recepcao.armazenar`:
  com ela, o servidor usa só as linhas **soltas** (sem volume) daquela data e daquela doca. Sem `data` (v83), vale
  o pendente da doca inteiro, como antes.
- **Saldo e histórico**: doca, destino, `recebimentos.armazenado` e o movimento (um por nota envolvida) na mesma
  transação; `saldosForaDoHistorico` continua devolvendo `[]` nos testes (`testes/armazenamento.test.js`).

## Transferência no coletor (v85)

Plano aprovado em 07/12/2026. Migração 016: o movimento ganha o tipo `transferencia`.

- **A origem precisa de Wi-Fi** (decisão do user, como a consulta de saldo): ao ler a origem, o coletor pede
  `GET /api/movimentacao/origem` e recebe só o daquele endereço (produtos com saldo, quanto dá para transferir,
  os códigos de barras). Sem rede, a tela fica no passo 1 e pede para ler de novo. O coletor nunca baixa o estoque.
- **O resto não espera a rede**: o destino é conferido na lista enxuta de endereços e a confirmação vira
  `estoque.transferir` na fila (`js/dados/transferencia.js`). Enquanto não foi enviada, o que ela tira já sai do
  saldo mostrado na origem; a tela mostra "N transferência(s) aguardando envio".
- **Conflito**: se outro coletor tirou o saldo antes, a transferência é **recusada inteira** e o coletor avisa.
- **Doca**: só sai o que não espera armazenamento (o pendente é da Recepção › Armazenamento).
- **Ainda não**: a tarefa automática de abastecimento (picking no mínimo) entra com o Abastecimento no servidor; e a
  separação ainda não baixa o saldo do picking no servidor (entrega própria, a seguir).
- **Saldo e histórico**: origem, destino e movimento na mesma transação; `saldosForaDoHistorico` continua `[]`
  (`testes/transferencia.test.js`).
- **v86, o volume no endereço** (plano aprovado em 07/12/2026, migração 017): ao armazenar o volume, ele continua
  existindo no destino (`volumes_entrada.endereco_id` + `volumes_conteudo`). O saldo do endereço continua sendo o total;
  o conteúdo do volume é a parte "dentro do volume". Na Transferência, bipar (ou tocar) o volume abre o conteúdo:
  **Volume inteiro** (`estoque.transferirVolume`, continua volume no destino) ou **Parcial** (`estoque.transferir` com
  `volume`, entra no destino como produto solto). O produto que está em volume não sai pela transferência do produto
  solto: o coletor pede "BIPE O VOLUME". Os movimentos guardam `volume_codigo`. Decisões: os volumes armazenados antes
  da v86 continuam como saldo solto; o que fazer quando a separação tirar de um endereço com volume fica para a
  entrega da baixa da separação no servidor.

## Abastecimento e inventário rotativo (v93)

Plano aprovado em 11/12/2026 com o analista de estoque ("pode implementar"). Regras puras (as mesmas da demonstração):
`compartilhado/regras/movimentacao.js` e `compartilhado/regras/inventario.js`. No banco: `src/consultas/abastecimento.js` e
`src/consultas/inventario.js`; rotas em `src/rotas-api/movimentacao.js`. Migração `021`.

- **Mínimo e máximo** por produto em cada picking padrão (`limites_picking`), pela **capacidade física**. Na Gestão:
  digitar na lista ou **importar a planilha** (CSV `produto;endereco;id;descricao;minimo;maximo`, baixada pela própria tela).
  A importação **confere antes** (erro por linha: produto ou picking que não existe, picking que não é padrão do produto,
  código repetido na base = use o ID, mínimo ≥ máximo, linha repetida) e grava só as válidas. Linha sem mínimo e sem máximo fica de fora.
- **Tarefa automática:** quando o saldo do picking chega no mínimo (`saldo <= minimo`), na mesma transação de quem tirou:
  baixa da separação, transferência para fora do picking, ajuste negativo do inventário, ou ao salvar/importar o mínimo.
  Precisa (re)abastecer até o máximo e ter saldo no aéreo; uma tarefa pendente por produto + picking (índice único).
- **Origens:** os aéreos com saldo do produto, **o que entrou primeiro** (v152, FIFO; ver a seção própria); empate: menor saldo
  (esvazia posição), depois o mais perto; desconta o que outras tarefas pendentes já reservaram.
- **Tarefa livre:** não fica presa a um estoquista. O coletor lê a lista **com Wi-Fi**; cada passo vai pela **fila**
  (`abastecimento.passo`) e o servidor confere de novo: se outro coletor já retirou aquela origem, recusa.
- **Palete no aéreo:** o produto sai **solto primeiro, depois de dentro do volume**, sem bipar o volume.
- **Parcial / cancelar** pelo coletor (fila) ou cancelar e mudar a prioridade pela Gestão. O que já foi abastecido fica no picking.
- **Divergência de saldo** (v91) na sub-aba Divergências: **Inventário rotativo** (cria o inventário daquele produto no
  endereço) ou **Encerrar** (fica gravado quem e quando).
- **Inventário rotativo:** o gestor escolhe os pares produto + endereço. Contagem **cega** no coletor (não vê saldo nem
  contagens): as inclusões ficam no aparelho; **FINALIZAR CONTAGEM** vai pela fila (`inventario.contagem`). C1 = C2 encerra;
  diferente, volta para a próxima (até C5); o previsto não bipado conta zero. O gestor finaliza e **sincroniza**.
  **v107 (15/12/2026): vale a última contagem** (também a do item que ainda pedia C2/C3 quando o gestor finalizou) e
  toda divergência é ajustada, sem aprovar/rejeitar; item sem nenhuma contagem mantém o saldo; contagem 0 zera. Os ajustes
  entram de uma vez (tudo ou nada), movimento `inventario` em cada um; ajuste negativo
  tira o solto primeiro, depois dos volumes. O inventário **completo** (por rua) fica para depois da virada.
- **Tempo real:** evento `movimentacao` (tarefas, limites, divergências, inventários e saldos mexidos pela fila).
- **No PC do servidor:** depois de atualizar o código, rodar `npm run migrar` antes de reiniciar.

## Baixa do estoque na separação (v91)

Plano aprovado em 09/12/2026. Regra pura: `compartilhado/regras/baixa-separacao.js`; no banco: `src/consultas/baixa-separacao.js`,
chamada por `aplicar-acoes.js` na **mesma transação** da ação `separacao.item`.

- **Quanto:** só a diferença entre o `qtd_separada` que o item tinha e o novo (reenvio não baixa duas vezes). Falta com 0 não tira nada.
- **De qual endereço:** o coletor manda `endereco` (o ID lido no QR) na ação. Vale esse ID. Sem ele, o endereço ativo com o
  código do pedido que tem saldo do produto, o picking na frente (a base vinda do Sankhya tem 16 códigos repetidos).
- **Dentro do endereço:** o produto solto sai primeiro; se faltar, de dentro dos volumes (`volumes_conteudo`); volume vazio sai do endereço.
- **Movimento** `separacao` (origem = o endereço, `pedido`, `volume_codigo` quando tirou de volume), com a hora do bipe.
- **Saldo menor que o separado:** o saldo para em zero e nasce uma linha em `divergencias_saldo` (migração 020). Endereço que
  não existe no WMS também vira divergência (`endereco_id` vazio). A tela entra com o Abastecimento (aba Movimentação).
- **Pedido cancelado:** o que o separador pegou sem rede saiu da prateleira, então baixa (e volta pela devolução de sempre).
- **"Separar novamente" e "Conferir novamente" saíram:** as ações `separacao.reabrir` e `conferencia.reabrir` são sempre recusadas
  (coletor antigo na fila recebe o aviso "fale com o gestor").
- **Lista enxuta de endereços:** `GET /api/recepcao/enderecos` agora também para o separador (confere o QR do endereço e da doca).
- A tarefa automática quando o picking chega no mínimo entrou na v93 (Abastecimento).
- **No PC do servidor:** depois de atualizar o código, rodar `npm run migrar` antes de reiniciar.

## Ordem da separação (v90)

O gestor de estoque define a **caminhada real** do separador em **Gestão de Estoque › Ordem da separação**:
- a **ordem das ruas** (setas ou digitando a posição);
- em cada rua, o **sentido dos prédios**: do 1º ao último ou do último ao 1º. "Zigue-zague" alterna sozinho.

Dentro do prédio vale sempre andar de baixo para cima e apartamento crescente. Rua fora da lista vai para o fim,
pelo número. Lista vazia = a ordem antiga, só pelos números. A regra é `compartilhado/regras/ordem-separacao.js`.

- **Banco:** tabela `ordem_ruas` (migração 019), uma linha por rua: `posicao`, `decrescente`, quem alterou.
  Salvar troca a lista inteira.
- **API:** `GET /api/estoque/ordem-separacao` (qualquer pessoa logada) → `{ ordem, ruasComPicking }`;
  `PUT /api/estoque/ordem-separacao` (gestor de estoque) com `{ ordem: [{ rua, decrescente }] }`.
- **Coletor:** recebe a ordem junto com a lista (`GET /api/separacao`) e guarda uma cópia: separa sem rede.
  Os itens do pedido **não mudam de lugar** (o índice é o que vai para o servidor); só a ordem de visita muda.
- **Pedido ou lote já começado** guarda a ordem do momento em que começou: mudar a ordem não embaralha quem
  está no meio. Vale para os próximos pedidos.
- Também seguem a ordem: as paradas do lote e a sugestão de divisão do pedido grande (na Gestão).
- **No PC do servidor:** depois de atualizar o código, rodar `npm run migrar` antes de reiniciar.
- `SEM_HTTPS=1` (v90): liga o servidor sem o certificado, para um segundo servidor de teste no mesmo PC.

## Carga: conferência em lote de várias notas (v87)

Desenho aprovado em 08/12/2026. Migração 018: tabela `cargas_entrada`, `notas_entrada.carga_id` e `volumes_entrada.carga_id`.

- **Montar e desfazer** (só o gestor de estoque): `POST /api/estoque/cargas` `{ notas: [ids] }` e
  `DELETE /api/estoque/cargas/:id`. Regra `validarCarga`: pelo menos 2 notas de compra, em aberto, sem nada conferido
  e fora de outra carga; tudo ou nada. Desfazer só enquanto nenhuma nota da carga tem conferência.
- **Lista da Entrada**: as notas da carga vêm juntas (`carga`, `notasNaCarga`); a tela desenha a linha da carga.
- **Coletor**: `GET /api/recepcao/notas` traz `cargas: [{ id, notas }]`. A carga é conferida como uma nota só
  (`notaDaCarga`: a soma dos itens). As ações são as mesmas da nota, com `{ carga: 12 }` no lugar de `{ nota }`:
  `recepcao.conferir`, `recepcao.enderecarVolume` e `recepcao.finalizar`.
- **Repartição** (`distribuirNaCarga`): a nota mais antiga primeiro (data, depois id), até o pendente de cada uma.
  Cada parte é um recebimento comum da nota dela; o `acao_id` fica só na primeira parte (basta para o coletor saber
  que o servidor já tem). Acima do pendente da carga inteira: recusada inteira.
- **Volume da carga**: pode misturar notas. `volumes_entrada.nota_id` = a primeira nota que recebeu produto dele;
  cada recebimento continua ligado à nota dele. No detalhe de cada nota o volume aparece só com os produtos dela.
- **Finalizar carga** = finalizar cada nota; a divergência e o armazenamento continuam por nota.
- Testes: `testes/carga.test.js` (servidor) e `../testes/carga.test.js` (regras).

## Observação do pedido (v76)

O texto que o vendedor escreve no pedido do Sankhya chega em `pedidos.observacao_pedido` (migração `010`).
`pedidos.observacao_para` diz para quem a leitura é obrigatória (`separador`, `conferente`, `embarque`): **vazio
(NULL) = separador e conferente**, que é o que vale hoje; quando o analista de pedidos passar a marcar no Sankhya,
o valor vem de lá. Quem decide é `compartilhado/regras/observacao.js`, a mesma regra da demonstração.

- O coletor e o posto mostram a observação e pedem a resposta (início e fim). A resposta fica no aparelho e vai pela
  fila (`observacao.ciente`), então funciona sem rede.
- `GET /api/separacao`, `GET /api/conferencia` e `GET /api/pedidos/:id` devolvem `observacao_pedido`,
  `observacao_para` e `ciencias` (quem respondeu, o quê e quando). O quadro da Separação traz `tem_observacao`; o
  da Conferência, o texto e as respostas, para a gaveta do gestor.
- "Não era para mim" não bloqueia nada: aparece como aviso na gaveta da Gestão.
- O texto não muda depois que o pedido chega (não há edição no WMS).

## Ocorrências e devoluções (v75)

O gestor registra na aba **Ocorrências** da Gestão o corte de item ou o cancelamento do pedido, com motivo e a
referência do Sankhya (`POST /api/ocorrencias`). Quem decide o que muda é `compartilhado/regras/ocorrencias.js`
(`planejarOcorrencia`), a mesma regra da demonstração. **Quem está com a mercadoria na mão devolve**:

| Etapa | Quem devolve | Como |
|---|---|---|
| Na fila (não começou) | ninguém | o corte vale na hora; nada saiu da prateleira |
| Em separação | separador | `pedidos.ocorrencia_pendente` e `itens_pedido.qtd_devolver`; o coletor percebe (a cada 15 s), mostra o aviso e manda `separacao.ocorrencia` |
| Separado aguardando conferência | conferente | `itens_pedido.qtd_devolver`; a fila do posto mostra "Item a devolver" e o pedido abre direto no F9 |
| Em conferência | conferente | o posto mostra o item a devolver; o F9 tira bipando e manda `conferencia.devolver`. Finalizar com algo a devolver é recusado |
| Conferido | conferente | a conferência volta para `aguardando` (`reaberto`) na fila de quem conferiu ("Reaberto · item a devolver"): tira no F9, refaz volumes e etiquetas |
| Cancelamento em separação | separador | **ninguém bipa**: a devolução nasce `a_entregar` com o que está na caixa; o coletor mostra "Cancelado · entregar ao estoque" e manda `separacao.entregar` |
| Cancelamento separado, em conferência ou conferido | conferente | **ninguém bipa**: a devolução nasce `a_entregar`; o posto mostra "Cancelado · entregar ao estoque" e manda `conferencia.entregar`. Na caixa de entrada sem conferente, o gestor arrasta o pedido para um conferente no quadro |
| Montagem com a conferência dispensada | gestor | a devolução nasce no registro |

Cada devolução é uma linha em `devolucoes` (+ `devolucao_itens`) com número "PV-10421" (a segunda do mesmo pedido,
"PV-10421-2"), origem, quem entregou e status `pendente`: é a **entrada pendente** que o Estoque vai conferir quando
o Estoque vier para o servidor. A do cancelamento nasce `a_entregar`, com o `responsavel` (quem está com a caixa), e
só vira `pendente` quando ele marca "Entregue ao estoque" (`entregue_por`, `entregue_em`): até lá o estoque não vê.
O histórico da aba Ocorrências mostra "DEV PV-… · aguardando entrega (nome)" enquanto isso.
No corte, quem tira da caixa (separador no coletor, conferente no F9) cria a devolução depois: ela é anotada na
ocorrência do corte (`anotarNaOcorrencia`) e o histórico troca "Conferente confirma" por "DEV PV-… · entregue por (nome)". É uma devolução **por pessoa**:
dois separadores com partes do mesmo pedido entregam cada um a sua. Na caixa de entrada da conferência ainda não há
responsável; quando o gestor arrasta o pedido para um conferente no quadro, ele passa a ser o responsável. `itens_pedido.qtd_separada` é o que está fisicamente na caixa; `qtd_devolver` é o que
ainda tem que sair; a conferência espera `qtd_separada − qtd_devolver`. `qtd_pedida` guarda a quantidade antes do
primeiro corte. **Físico vence**: o separador sem rede que separou a quantidade antiga tem a separação aceita (até a
quantidade original) e o que passou vira "a devolver". Devolução de pedido já embarcado (o cliente devolveu) fica para
a fase do Estoque.

## Quadro da Separação e fila do separador (Fase 1e)

Com o app aberto pelo servidor, a aba **Separação** da Gestão é o quadro de verdade (`gestao-separacao-real.js`,
dados em `js/dados/quadro.js`, regras em `compartilhado/regras/fila-do-separador.js`). É o mesmo quadro da demonstração:

- arrastar da caixa de entrada para um separador, de um para outro, de volta para a caixa, ou mudar a ordem da fila;
- pedido **sem rota**: o quadro pede a rota antes de mandar para um separador (o aguardando não tem rota e vai direto);
- marcar pedidos da caixa e **agrupar em lote**; o lote anda inteiro; "Desfazer lote" antes de começar;
- clicar no card abre a mesma gaveta lateral da demonstração: andamento ao vivo, itens, rota, histórico e
  "Mover para…" (outro separador ou a caixa de entrada); no lote, os pedidos, as paradas e "Desfazer lote".
  O que o servidor ainda não tem (vendedor, embarque, carga, volumes, nota fiscal) aparece com "—" até a integração;
- cada coluna mostra a situação do separador: Separando, Aguardando início, Livre, **Sem contato** (o coletor não dá sinal
  há mais de 90 s) ou Não conectado.

Travas (no servidor, `src/consultas/quadro.js`): pedido em separação não muda de fila; sem rota não vai para separador;
só pedido da caixa entra em lote. Cada mudança avisa as outras Gestões abertas pelo canal de tempo real.
O coletor do separador baixa a fila nova a cada 30 s, ao voltar para a lista ou em "Atualizar a lista do servidor".

Ainda só na demonstração: dividir pedido, sugerir lotes e a distribuição inteligente (pós-MVP, rodando no servidor).

## Login único e Dispositivos (Fase 1e)

O separador, o conferente e o embarque ficam conectados em **um aparelho de cada vez** (regra em
`compartilhado/regras/login-unico.js`). Cada aparelho cria o seu código na primeira vez (`wms-bb-aparelho`, no
navegador) e manda no login. No mesmo aparelho a pessoa pode entrar de novo; em outro, o login é recusado:
"Você já está conectado em outro aparelho (desde 07:42, último contato há 3 min). Saia por lá ou peça ao coordenador
para desconectar." O coletor que já estava conectado **não cai**. Coordenadores e estoque podem estar em vários aparelhos.

**Sair** (`js/sair.js`) avisa o servidor. Antes, manda o que estiver na fila; se ainda sobrar, pergunta (as ações ficam
no aparelho e vão quando alguém entrar de novo nele). Sem rede, não sai: o servidor continuaria achando que a pessoa
está ali.

Coletor perdido, quebrado ou sem bateria: o coordenador abre o menu do usuário (o círculo com as iniciais) →
**Dispositivos** → **Desconectar**. A lista mostra quem está conectado, desde quando, o último contato e quantas ações
o aparelho ainda não tinha enviado. O aparelho desconectado volta para o login no próximo contato, com o aviso
"O coordenador desconectou este aparelho", e guarda a fila dele.

Para testar dois coletores, a demonstração tem um segundo separador (`separador2`, PIN em `js/sessao.js`).

## Equipe: cadastro de usuários e operação pelo aparelho (v96)

Aprovado em 12/12/2026. Regras puras em `compartilhado/regras/equipe.js`; SQL em `src/consultas/equipe.js`; rotas em
`src/rotas-api/equipe.js`; tela `gestao-equipe.js` (menu do usuário → **Equipe**). Migração `024`.

- **Cadastro:** nome, usuário (o ID do login, minúsculo, não muda), PIN de 4 a 6 números (só o hash), tipo e, para
  separador e conferente, o **setor padrão**. Ninguém é apagado: **desativa** (as sessões terminam na hora).
  O gestor de expedição e o gestor de estoque cadastram todos os tipos (v117; antes o de estoque cadastrava só estoquistas). Ninguém desativa nem muda o tipo
  de si mesmo. Usuário sem PIN existe mas não entra (o login responde igual a PIN errado).
- **Equipe inicial:** a migração `024` cria os 12 separadores e os 6 conferentes da demonstração **sem PIN**; o gestor
  define o PIN de cada um na tela. (No banco de teste o `semear` apaga os usuários e põe só os de `js/sessao.js`.)
- **Operação pelo aparelho:** a conferência é só no computador do posto. No login o app diz se é coletor (tela de toque,
  `pointer: coarse`): no **coletor**, separador e conferente **separam**; no **computador**, os dois **conferem**. A
  sessão guarda `operacao` (`sep`/`conf`) e `setor` (começa no setor padrão). App antigo, que não manda `coletor`:
  a operação fica a do perfil, como antes. As ações da separação e da conferência e a observação valem pela operação.
- **Troca de setor:** a pessoa troca pelo perfil (Expedição/Montagem) como antes; o próximo contato do aparelho
  (`POST /api/sincronizar` com `setor`) grava na sessão e avisa o quadro.
- **Gestão:** as colunas da Separação e da Conferência mostram quem está naquela operação e naquele setor
  (`naOperacao` em `consultas/equipe.js`). Sem sessão, aparece pela operação do próprio perfil, nos dois setores.
  Quem foi para a outra operação com pedido ainda na fila continua na coluna, com a marca "na conferência" ou
  "na separação", para o coordenador tirar os pedidos. Separador conferindo tem a marca "separador"; conferente
  separando, "conferente".
- **Tempo real:** login e troca de setor avisam `quadro`; a Equipe avisa `quadro` e `dispositivos`.

## Integração com o Sankhya (v95)

Aprovada em 11/12/2026 ("pode implementar"). Regras puras: `compartilhado/regras/integracao.js`. No servidor:
`src/integracao/` (`cliente-sankhya.js` fala com a API, `fonte-sankhya.js` tem as consultas, `importar.js` grava no banco,
`integrador.js` repete o ciclo). Rotas em `src/rotas-api/integracao.js`. Migração `023`. Tela: **Gestão de Estoque › Integração**.

- **Credencial só no `.env`** (`SANKHYA_CLIENT_ID`, `SANKHYA_CLIENT_SECRET`, `SANKHYA_X_TOKEN`; veja `.env.example`). Nunca no
  chat nem no GitHub. Sem ela, o servidor sobe normal e a aba mostra "não configurado".
- **A cada poucos segundos** (`INTEGRACAO_INTERVALO_S`, padrão 5): um ciclo por vez; "Sincronizar agora" entra na mesma fila.
  Cada busca traz até 200 documentos; o resto vem no ciclo seguinte.
- **Ligar** guarda o **marco**: o maior NUNOTA do Sankhya naquela hora e os pedidos de compra que já tinham data de
  recebimento. Só entra o que nascer depois. Desligar e religar continua do mesmo marco.
- **O que entra:**
  - **Pedido de venda**: TIPMOV P, liberado (STATUSNOTA L), TOP do grupo "Pedido de Venda" que não é orçamento e está
    ativa (a última versão da TOP), centro de resultado começando com 1. Todos os itens menos o grupo KIT (7000000),
    quantidade = negociada − o que já está em QTDCONFERIDA. Vira `PV-<NUNOTA>` na Expedição, com cliente, endereço
    (nomes das tabelas de endereço), cidade, vendedor, observação, aguardando (`AD_PEDAGUARDANDO`), DTNEG e DTMOV.
    A **rota** vem da TGFRTP (rota do parceiro) pelo nome; sem par no WMS, o coordenador escolhe, como hoje.
  - **Acréscimo**: TOP 1314, com o pedido original em `AD_PEDIDOORIGINAL` (ou no orçamento 1303 de origem). Entra como
    pedido, com a etiqueta "ACRÉSCIMO de …". As telas e a regra de liberar o faturamento vêm na v97.
    v103: a conferência recebe `acrescimo_de` e `acrescimo_numero` (1º, 2º... do mesmo original, pela ordem do NUNOTA,
    contando os cancelados para o número nunca mudar). A etiqueta sai com o número do original e a faixa "ACRÉSCIMO N".
  - **Remessa de produção**: as notas 1224 (uma por OP) juntam no pedido da remessa 1231 (`RP-<1231>`) na Montagem.
    Se a remessa já começou, a nota nova vira uma parte nova (`RP-<1231>-2`).
  - **Produção avulsa** (exceção): a OP que o coordenador de produção lança sem remessa cai como nota 1224 sem 1231.
    É um documento único (`RP-<NUNOTA da 1224>`, "Produção avulsa" na Montagem) e nunca junta com nada.
  - **Nota de compra**: TOPs 1301 e 1246 com data de recebimento (`AD_DTREC`, inclusive futura) → aba Entrada.
  - **Nota de produção**: TOP 1901, só os itens com USOPROD V (a bike pronta) → aba Entrada ("PROD <número>").
  - Produto que o WMS não tem nasce do cadastro do Sankhya (com códigos de barras e checkout ligado).
  - O item do pedido vai para o picking associado ao produto; sem picking, "SEM PICKING". A ordem é a da separação.
- **Cada linha de origem** (NUNOTA + SEQUENCIA) fica em `itens_origem`, para devolver o corte ao Sankhya (v98).
- **Pedido que mudou no Sankhya:** antes de alguém começar, o WMS atualiza sozinho (ou tira, se deixou de valer).
  Depois de começado, só avisa: alerta "MUDOU NO SANKHYA" no cartão e o aviso na gaveta.
- **Gravações no Sankhya** (só pelo integrador, depois de ligado): `AD_DOTEO_IMPORTADO` = S, `AD_DOTEO_DHIMPORT` e a
  situação inicial em `AD_DOTEO_SITUACAO` (AGSEP ou AGCONF). Ficam numa fila no banco (`integracao_escritas`), na mesma
  transação da importação; se o Sankhya recusar, tenta de novo a cada ciclo, esperando mais a cada falha. O WMS nunca traz
  o mesmo documento duas vezes (`integracao_documentos`), mesmo que a marca no Sankhya falhe.
  **Não usar** `AD_IMPORTADOWMS` nem `AD_CONFERIDOWMS`: são de outra integração.
- **Lixeira** na nota de entrada (só o gestor de estoque, só nota do Sankhya sem conferência e fora de carga): a nota sai
  do WMS, o Sankhya volta a `AD_DOTEO_IMPORTADO` = N e ela entra de novo no ciclo seguinte.
- **Histórico** (`integracao_registros`): importados, atualizados, removidos, avisos, erros (o mesmo erro só uma vez), lixeira.
- **Ainda vêm do user:** mais particularidades da saída e outras TOPs de saída. A volta ao Sankhya (corte em QTDCONFERIDA,
  observação dos volumes, situação de cada etapa, liberação para faturar, troca de rota do parceiro) é a v98.
- **Tempo real:** eventos `integracao`, `quadro` e `estoque` quando um ciclo traz algo.
- **No PC do servidor:** `npm run migrar`, pôr a credencial no `.env`, reiniciar e, na aba Integração, **Ligar**.
- **Recomeçar do zero (fase de teste, v97):** desligue na aba Integração e rode `npm run recomecar-integracao`
  (`db/recomecar-integracao.js`). Ele recusa se a integração estiver ligada, mostra o que vai sair, pede para digitar o nome
  do banco, faz um backup com o `pg_dump` em `C:\Apps\backups-wms` (outra pasta: `BACKUP_PASTA`) e, numa transação só, apaga
  pedidos, remessas, notas de entrada, recebimentos, separação, conferência, embarque e romaneios (o próximo volta a ser o R-0001), ocorrências, devoluções, inventários,
  abastecimento, os movimentos de estoque (menos o saldo inicial), as sessões e o histórico, a fila e o **marco** da integração.
  Ficam usuários e PINs, endereços, produtos, embalagens, associações, rotas, impressoras e o saldo inicial; os saldos são
  refeitos a partir dele. Ao **Ligar** de novo, a integração anota um marco novo. No Sankhya nada muda: os documentos do teste
  continuam marcados e ficam abaixo do marco novo, então não voltam (para testar de novo, use pedidos novos).
  Para desfazer: `pg_restore --clean -d wms <arquivo do backup>`.

## Rotas (v111)

Aprovado em 15/12/2026 (entrega 3 da volta ao Sankhya). Regras puras em `compartilhado/regras/rotas.js`; SQL em
`src/consultas/rotas.js`; rotas da API em `src/rotas-api/rotas.js`; tela em `gestao-rotas.js`; dados da tela em
`js/dados/rotas.js`. Migração `029`.

- **O Sankhya é a fonte da verdade da LISTA:** o integrador lê o `TGFROT` (código, nome, ativa) a cada 10 minutos.
  - Rota nova lá aparece no WMS (id `sk<código>`) sem horário e sem dias: os pedidos dela ficam sem data de embarque
    até o coordenador configurar, e a aba Integração avisa.
  - Rota desativada ou ausente lá fica inativa no WMS: some das listas e dos filtros; o pedido ainda não separado que
    estava nela volta para "sem rota".
  - Na primeira leitura, as rotas que o WMS já tinha são ligadas às do Sankhya pelo nome ("CEARA TRANSPORTES" =
    Ceará Transporte); depois, sempre pelo código. Maracanaú, Maranguape, Mega Frete e Horizonte não existem no
    Sankhya (15/12/2026): saem do WMS na primeira leitura.
- **No WMS fica o que é da operação:** horário de corte, dias de saída e cor. Gestão de Expedição › menu do usuário ›
  **Rotas** (só o coordenador; `PUT /api/rotas/:id`). Valores iniciais = os que o WMS já tinha.
- **A rota escolhida vale para o cliente:** quando o coordenador escolhe ou troca a rota de um pedido (janela "Defina a
  rota" ou gaveta), os outros pedidos do mesmo cliente ainda não separados vão junto, e o cadastro do cliente no Sankhya
  (`TGFRTP`, entidade `ParceirosRota`) é atualizado pela fila de gravações (tipo `rota`, só com `SANKHYA_VOLTA=ligada`).
  O Sankhya só aceita uma rota por cliente: a troca muda o `CODROTA` da linha que existe (conferido na sandbox em
  15/12/2026); cliente sem rota ganha a linha. O pedido novo acha a rota do cliente pelo código.
- **Coletor sem rede:** a última lista recebida fica no aparelho (`localStorage`). A demonstração continua com a lista
  fixa de `compartilhado/regras/rotas.js`.
- **Servidor de teste (`wms_teste`) e o Sankhya:** o `.claude/launch.json` aponta os endereços do Sankhya para uma porta
  morta. Os testes do servidor deixam a integração ligada no `wms_teste`, e um servidor de teste com a credencial real
  tentaria gravar no Sankhya de produção as gravações de teste que ficaram na fila.
- **No PC do servidor:** `npm run migrar` (029) e reiniciar. Depois, Rotas › "Ler do Sankhya agora" e configurar a
  Serv Luz.

## Distribuição inteligente (v112)

Aprovada em 16/12/2026 (entrega 4). A decisão é a da demonstração (`compartilhado/regras/distribuicao.js`); quem roda é
o servidor (`src/distribuidor.js`), com o SQL em `src/consultas/distribuicao.js`. Migração `030`.

- **Onde:** Separação e Conferência da Expedição, um interruptor por quadro (botão "Distribuição inteligente" no topo
  do quadro; só o coordenador da expedição; `PUT /api/quadro/distribuicao`). Fica ligada até alguém desligar, mesmo
  com a tela fechada; o botão mostra quem ligou e quando. A Montagem não tem; o Faturamento passou a
  ter na v155 (ver a seção Faturamento).
- **O que vai sozinho:** aguardando (o cliente retira) e pedido com embarque HOJE chegado dentro do horário de corte
  da rota. Ficam na caixa: sem rota, rota sem configuração, fora do horário e embarque em outro dia. Lote: vai só se
  todos os pedidos dele podem ir. Ordem: aguardando, rota com o corte mais cedo, prioridade, chegada.
- **Para quem:** quem está atuando, com a menor fila contada em **pedidos**. Atuando = sessão aberta na operação
  (separação ou conferência) e no setor da expedição, com contato do aparelho nos últimos 15 minutos. Ninguém atuando:
  o pedido espera na caixa.
- **Quando roda:** ao ligar o interruptor; 2 s depois de qualquer aviso das telas (pedido novo, alguém entrou, ações
  do coletor, o coordenador mexeu); e a cada minuto (o que muda só com o relógio).
- **O coordenador manda:** o pedido que ele arrastar de volta para a caixa fica com ele (a distribuição não pega de
  novo). O que a distribuição mandou aparece no histórico como "(distribuição inteligente)" (`designado_auto`).

## Dividir a separação (v114)

A mesma ação da demonstração (botão "Dividir separação entre separadores" na gaveta do pedido, só o coordenador),
agora no servidor: `src/consultas/divisao.js`, `POST /api/quadro/dividir` e `POST /api/quadro/dividir/desfazer`.
As regras são as de `compartilhado/regras/separacao.js` (2 a 4 partes, todo item numa parte só). Sem migração.

- **Quando pode:** pedido ainda não começado, fora de lote, com rota (ou aguardando) e com 2 itens ou mais.
- **No banco:** cada parte é um pedido (`PV-x/1`, `PV-x/2`…) com `pedido_pai` = o original, os dados dele
  (cliente, rota, observação…) e os itens dela, com a mesma sequência. O ORIGINAL fica no banco, sem itens, com
  status `dividido`: é nele que continuam o NUNOTA, as linhas de origem do corte, a conferência e o faturamento.
  Ele some do quadro, do painel e do coletor. As partes entram na caixa de entrada.
- **Desfazer:** na gaveta de qualquer parte, enquanto nenhuma começou. Os itens voltam, as partes somem e o pedido
  volta inteiro para a caixa de entrada (com o coordenador: a distribuição inteligente não pega de novo).
- **Fim:** a conferência recebe o pedido inteiro já com a primeira parte pronta (como antes). Quando a última parte
  termina de separar, o original vira `concluido` (`concluirOriginalSeFaltaNada`, chamada em `aplicar-acoes.js`).

## Dias sem operação: feriados e recessos (v115)

Migração `031` (tabela `dias_sem_operacao`). O integrador lê do Sankhya junto com as rotas, a cada 10 minutos
(`fonte.diasSemOperacao` → `gravarDiasSemOperacao`, que troca a lista inteira; "Ler do Sankhya agora" na tela Rotas
também lê). A regra é a dos guias do comercial (`sqlFeriados` no força-vendas): `AD_FERIADOCOM` com `ATIVO = 'S'`,
`DESCONTAUTIL = 'S'` e `ABRANGENCIA = 'N'` (ou `'I'` sem UF e sem cidade), de uma semana atrás até um ano à frente.

- Nesses dias **nenhuma rota embarca** (`embarca` em `compartilhado/regras/rotas.js`). O recesso comercial vale para a
  expedição também (decisão do user em 16/12/2026).
- `GET /api/rotas` devolve `diasSemOperacao`; as telas chamam `usarDiasSemOperacao` (js/dados/rotas.js guarda no
  aparelho) e a distribuição inteligente também.
- Para o WMS pular um feriado, o comercial cadastra no Sankhya (em 16/12/2026 ainda não havia nenhum dia de 2027).

## Carga das planilhas e endereço do item (v116)

- **Endereço do item do pedido** (`enderecoDeSeparacao` em `compartilhado/regras/integracao.js`, decisão de 16/12/2026):
  entre os endereços ativos associados ao produto, o primeiro **picking** na ordem da separação; sem picking, o primeiro
  **aéreo** na ordem; nenhum, `SEM PICKING`. Antes era o picking de maior saldo e nunca o aéreo.
- **Embalagem quebrada:** migração `032` (`embalagens.qtd` numeric com 3 casas; ex.: um código que vale 0,25 da unidade).
- **Carga das planilhas** (`db/importar-planilhas.js`, leitura em `ferramentas/ler-planilhas-carga.py`):
  1. `python ferramentas/ler-planilhas-carga.py "<endereços.xlsx>" "<estoque.xlsx>" "<embalagens.xlsx>" "<carga.json>"`
  2. `npm run importar-planilhas -- "<carga.json>"`: mostra a prévia, faz o backup e pede para digitar o nome do banco.
     Com `--previa`, só mostra. Recusa com a integração ligada.
  Regras no começo do script: a planilha é a fonte da verdade; todo endereço do estoque é padrão do produto (inclusive
  saldo 0); o que só está no estoque entra como picking; Blocado = aéreo; GALPÃO 01 = rua + 1000 (depósito "Galpão 01");
  as planilhas discordando, vale a de endereços; embalagens da planilha trocam as dos produtos dela; código em 2 produtos
  fica de fora.

- **No PC do servidor:** `npm run migrar` (030) e reiniciar.

## Faturamento (v110)

Aprovado em 15/12/2026 (entrega 2 da volta ao Sankhya). Regras puras em `compartilhado/regras/faturamento.js`; SQL em
`src/consultas/faturamento.js`; rotas em `src/rotas-api/faturamento.js`; tela em `gestao-faturamento-real.js`. Migração `028`.

- **Faturistas:** os usuários do Sankhya do grupo **5-FATURAMENTO** (`TSIUSU.CODGRUPO = 5`, menos quem passou da data
  limite de acesso). O integrador lê a cada 10 minutos (tabela `faturistas`); quem sai do grupo fica inativa e some do
  quadro (os pedidos dela voltam a aparecer em Conferidos). "Ler de novo": `POST /api/faturamento/faturistas`.
- **Quadro** (Gestão › Faturamento, só o coordenador de expedição): "Conferidos" (os pedidos da Expedição conferidos e
  sem nota, com os filtros por rota, Hoje, Aguardando e Fora do horário) e uma coluna por faturista. Arrastar para a
  faturista libera; a ordem da fila é a prioridade; de volta para a caixa desfaz. Marcar vários e "Liberar para …".
- **Distribuição inteligente (v155, migração `048`):** no lugar do "Liberar automaticamente". O mesmo interruptor da
  Separação e da Conferência (`PUT /api/quadro/distribuicao`, quadro `fat`), rodando no `src/distribuidor.js`. As
  faturistas não entram no WMS, então o coordenador marca **quem recebe**, além das rotas. Vai para a menor fila (em
  pedidos; empate: a primeira por nome) o grupo pronto que embarca **hoje ou está atrasado**, o mais antigo primeiro. Fica na
  caixa: outra rota, outro dia, sem rota, acréscimo sem conferir e o que o coordenador devolveu (`pedidos.fat_na_caixa_por`).
  O aguardando vai para a escolhida em "Aguardando vai para"; sem escolhida, para o topo da menor fila. Regra pura:
  `planejarFaturamento`; testes: `testes/faturamento-distribuicao.test.js` e `e2e/faturamento-servidor.spec.js`.
- **No Sankhya** (só com `SANKHYA_VOLTA=ligada`), pela fila de gravações:
  - liberado: `AD_DOTEO_LIBFAT = S`, `AD_DOTEO_FATURISTA` (CODUSU), `AD_DOTEO_ORDEMFAT` (1, 2, 3…),
    `AD_DOTEO_DHLIBFAT` e a situação `LIBFAT`;
  - de volta para a caixa: `LIBFAT = N`, os outros três vazios e a situação `CONFERIDO`;
  - a ordem de quem ficou mudou (reordenou, alguém saiu, faturou): só a `ORDEMFAT` dele.
- **Acréscimo:** fatura junto com o original. O original conferido com acréscimo ainda sem conferir fica em Conferidos
  com "aguarda acréscimo" (não arrasta) e, no Sankhya, situação `AGACRESC`; com tudo conferido (ou o acréscimo
  cancelado) volta a `CONFERIDO`. Os dois vão para a mesma faturista, em posições seguidas. Acréscimo cujo original já
  faturou vai sozinho.
- **Saída:** quando o integrador vê a nota de venda, o pedido sai do quadro (vai para os faturados do Embarque) e a fila
  da faturista fecha o buraco. Uma ocorrência que reabre a conferência de um pedido liberado tira ele da fila.
- **Diferença da demonstração:** o WMS não sabe quando a faturista começa a faturar no Sankhya: não há "Faturando agora".
- **No PC do servidor:** `npm run migrar` (028) e reiniciar.

## Volta ao Sankhya (v108)

Aprovado em 15/12/2026 (entrega 1 da volta ao Sankhya). Regras puras em `compartilhado/regras/integracao.js`
(`cortesDoPedido`, `observacaoComBloco`, `financeiroNoPedido`); o pedido de gravação em `src/consultas/volta-sankhya.js`;
quem grava é o integrador (`gravarEscritas` em `src/integracao/importar.js`). Migração `027`.

- **Só com `SANKHYA_VOLTA=ligada` no `.env`** (**desligada por padrão**). Desligada, nada entra na fila (e nada fica para
  gravar depois). O primeiro teste é acompanhado pelo user, junto com o primeiro da Ordem de carga.
- **Situação** (`AD_DOTEO_SITUACAO` no pedido do Sankhya), pedida na mesma transação da etapa e sem repetir a mesma:

  | No WMS | Situação |
  |---|---|
  | o separador começa | SEPARANDO |
  | todas as partes separadas | SEPARADO (também quando uma ocorrência reabre a conferência) |
  | o conferente começa | CONFERIND |
  | conferência finalizada | CONFERIDO |
  | cancelado pelo gestor | CANCELADO |
  | o romaneio começa a carregar | EMBARQUE |
  | romaneio fechado | EMBARCADO |

- **v120: a situação também na nota.** Depois de faturado, cada situação nova vai para o pedido **e para a nota de
  venda** (`pedidos.nota_nunota`): a nota nasce com uma cópia da situação do pedido e não acompanhava EMBARQUE/EMBARCADO.
  Na **1229** (`financeiro_no_pedido`) só o pedido: as notas 1230 são várias (2 a 24 por pedido em 90 dias) e saem ao
  longo de dias. Decisão do user em 17/12/2026.
- **Volumes** (Expedição, ao finalizar e ao corrigir): `QTDVOL` e o bloco `[WMS] VOLUMES: ...` na `OBSERVACAO`. Na hora de
  gravar, o integrador lê a observação atual e troca só a linha que começa com `[WMS] VOLUMES:`: o texto do vendedor fica.
- **Corte** (ao finalizar a conferência): o que foi pedido menos o que foi conferido, por produto, distribuído pelas
  linhas do Sankhya a partir da última sequência (`distribuirCorte`). Vai em `TGFITE.QTDCONFERIDA` (entidade `ItemNota`)
  somado ao corte que a linha já tinha quando entrou no WMS (`itens_origem.corte_anterior`). Só vai a linha que mudou
  (`itens_origem.corte_enviado`); conferir de novo acerta o valor. Na remessa de produção vai para as linhas das 1224.
- **Ordem na fila:** cada documento grava na ordem em que as gravações foram pedidas; uma gravação que falhou segura as
  seguintes DO MESMO documento (os outros seguem). Erro: tenta de novo, até 50 vezes, esperando mais a cada vez.
- **Ordem de carga no documento do financeiro:** ao ver o faturamento, o integrador lê a última versão da TOP do pedido e
  da nota. O número da Ordem de carga vai no documento que **inclui** o financeiro (`ATUALFIN = 1` e `TIPATUALFIN = 'I'`):
  normalmente a nota (1226 → 1218); no faturamento parcial (pedido 1229 → nota 1230) vai no **pedido**
  (`pedidos.financeiro_no_pedido`). Nenhum dos dois: na nota, como antes.
- **Romaneio:** ao lado do pedido aparece a NF ("PV-260838 · NF 4798"); no formato da 1229 só o número do pedido. A 1229
  sai do armazém uma vez só: é um pedido do WMS, faturado quando aparece a primeira nota 1230.
- **No PC do servidor:** `npm run migrar` antes de reiniciar. Para ligar, acrescentar `SANKHYA_VOLTA=ligada` no `.env` e
  reiniciar, com o primeiro teste acompanhado.

## Conexão com o Sankhya (v119)

- Quando a conexão cai ("sem conexão": o Sankhya fecha uma conexão parada e a próxima chamada falha; ~4 por hora em
  17/12/2026), o **login e as consultas** tentam de novo na hora, uma vez (`src/integracao/cliente-sankhya.js`).
- **Gravações não repetem** aqui (`DatasetSP.save`): a fila de escritas e a Ordem de carga já tentam de novo, sem risco
  de gravar duas vezes. Demora ("tempo esgotado", 30 s) também não repete.
- Caiu de novo: a mensagem leva a causa técnica (ex.: `sem conexão: UND_ERR_SOCKET`). Teste: `testes/cliente-sankhya.test.js`.

## Transferências para o Sankhya (v134, etapa A; v135, etapa B; v136, etapa C)

Plano aprovado pelo user em 21/12/2026: cada armazenagem confirmada vira uma transferência **TOP 1950** da **DOCA DE ENTRADA
(5000000)** para o **ESTOQUE (1010000)**, na **empresa da nota**, criada e confirmada pelo próprio WMS (um lançador como o
do força de vendas: `CACSP.incluirNota` + `CACSP.confirmarNota`). **Não** usa o botão/rotina antiga do Sankhya
(STP_GERARTRANSF_BIKE). Etapas: **A** (esta) fila + tela, só lendo o Sankhya · **B** o lançador, no sandbox · **C** ligar em
produção por um interruptor.

- **Fila:** `transferencias_sankhya` (migração 035). O armazenamento (`consultas/armazenamento.js`) põe uma linha por
  movimento de armazenagem de nota de **compra** com NUNOTA (pedido 1301/1246), na mesma transação.
- **Conferência:** `consultas/transferencias-sankhya.js` roda no ciclo da integração (cada linha no máximo uma vez por
  minuto) e em `POST /api/transferencias/conferir`. Lê no Sankhya (`fonte.situacaoParaTransferencias`, só SELECT): a
  empresa do pedido (TGFCAB), a nota de compra nascida dele (TGFVAR, TIPMOV C, STATUSNOTA L), o saldo próprio da doca
  (TGFEST, local 5000000, por empresa) e as 1950 confirmadas com o pedido em AD_NUNOTAPC que não são do WMS (a observação
  das do WMS começa com "WMS"). A regra (`compartilhado/regras/transferencia-sankhya.js`) gasta o saldo na ordem das
  linhas, para duas linhas não contarem o mesmo saldo.
- **Tela:** Gestão de Estoque › Transferências (só o gestor de estoque): `GET /api/transferencias?filtro=`,
  `POST /api/transferencias/:id/encerrar { motivo }`. O Gestor Logístico vê as abertas em `GET /api/painel/estoque`.
- **Fatos lidos no Sankhya em 18/12/2026:** cada pedido de compra vira **uma** nota 1401 na mesma empresa (60 dias);
  a produção (1901) entra direto no 1010000 (não precisa transferência); o lote (CONTROLE) não é usado na doca.
- Depois de ligar a etapa C, o estoque para de usar o botão antigo nas compras que passam pelo WMS.

### Etapa B (v135): o lançador

- **Lançador:** `src/integracao/lancador-transferencias.js` (`lancarParte`), pelo `fonte.lancarTransferencia`. Igual ao
  do força de vendas: **procura antes de criar** (pela marca na observação), `CACSP.incluirNota` no módulo `mgecom`
  (`cliente.chamarComercial`, espera até 2 min), `CACSP.confirmarNota` e confere o que ficou gravado (confirmada, uma
  saída do 5000000 e uma entrada no 1010000 na quantidade). Nunca lança erro: devolve `lancada`, `recusada` (o Sankhya
  disse que não) ou `falhou` (sem resposta: tenta de novo em 1 min, procurando antes).
- **O documento** (`montarTransferencia`, nas regras): TOP 1950, TIPMOV T, empresa do pedido, parceiro/vendedor/natureza/
  tipo de venda 0, centro de resultado 102001, `AD_NUNOTAPC` = pedido de compra, data de hoje, um item com
  `CODLOCALORIG` 5000000 e `CODLOCALDEST` 1010000 e a unidade do produto. **Sem preço:** o Sankhya põe o custo e cria a
  linha de entrada (SEQUENCIA −1) sozinho. Observação: `WMS armazenagem <id>/<parte> - NF … - pedido … - produto …`
  (só ASCII: é por ela que o lançador acha a sua com `LIKE`).
- **Partes:** `transferencias_sankhya_partes` (**migração 036**). Parte 1: o ciclo cria e lança sozinho quando a linha fica
  Pronta (tudo) ou Parcial (o que a doca tem). As seguintes: o gestor, em **Transferir o que falta**
  (`POST /api/transferencias/:id/transferir-falta`, confere no Sankhya antes). No máximo uma parte aberta por linha.
  Recusada: **Tentar de novo** (`POST /api/transferencias/partes/:id/tentar-de-novo`) ou **Cancelar a parte**
  (`…/cancelar`; se a transferência ficou criada sem confirmar, o gestor exclui no Sankhya). Encerrar a linha não vale
  com uma parte sendo lançada e cancela a recusada.
- **Interruptor (etapa C, v136):** só lança com `integracao_estado.dados.gravarTransferencias = true`. Quem liga e desliga
  é o gestor de estoque, na aba Transferências (**Ligar a gravação no Sankhya** / **Desligar**, com confirmação):
  `POST /api/transferencias/gravacao { ligada }` (`gravarTransferenciasNoSankhya`, em `integracao/importar.js`). Guarda
  quem e quando (`gravarTransferenciasPor/Em`) e escreve no histórico da Integração ("ligada"/"desligada"). Só liga onde
  o Sankhya está configurado. Desligar não apaga nada: a parte que estiver na fila espera até religar. Sem a integração
  ligada o ciclo não roda (a tela avisa). Vem **desligado**: ligar em produção é decisão do gestor.
- **Sandbox (21/12/2026):** criou e confirmou (257064, 257065: doca −2/−3, estoque +2/+3, custo do Sankhya); a mesma parte de
  novo **não duplicou**; o `incluirNota` passou dos 30 s e **gravou depois** da resposta perdida (por isso a busca antes de
  criar e os 2 min); pedir mais que a doca tem: a confirmação foi recusada ("Estoque insuficiente … Validação do estoque:
  Pelo Grupo de Empresas") e a 257066 ficou criada sem confirmar. Testes: `testes/lancador-transferencias.test.js`
  (Sankhya falso) e `testes/transferencias-lancamento.test.js` (fila, ciclo e rotas).

## Cancelar um pedido dividido (v154)

O original de um pedido dividido fica no banco sem itens, com o status `dividido`. O cancelamento (`consultas/ocorrencias.js`)
muda o original e todas as partes juntos, para o Acompanhamento e a divisão não o verem mais como aberto. Teste: `testes/divisao.test.js`.

## FIFO no abastecimento (v152)

O aéreo que entrou primeiro sai primeiro. A data e a hora ficam junto do saldo (`saldos.entrada`, migração 047); **vazia =
sem data** (carga inicial ou sobra de inventário) e conta como a mais antiga.

- **Quem decide:** `escolherOrigens` (`compartilhado/regras/movimentacao.js`): sem data, depois a entrada mais antiga; empate:
  menor saldo, depois o mais perto do picking. Vale para toda tarefa (automática, do gestor, do coletor e do pedido). Quando a
  tarefa do pedido tira de **outro picking**, a data não conta: o picking recebe e perde mercadoria o tempo todo.
- **Quem grava:** `src/consultas/saldo.js` (`tirarSaldo` e `porSaldo`), usado por recebimento, armazenamento, transferência,
  abastecimento e baixa da separação. Recebimento na doca = hora da conferência; armazenamento = hora em que o estoquista
  guardou (`feitaEm`, mesmo sem rede); transferência e abastecimento levam a data da origem.
- **Mercadorias juntas** no mesmo endereço: fica a data mais antiga (sem data ganha) até o saldo zerar. Limite conhecido: o
  saldo é um número só por endereço e produto; guardar por lote exigiria separar o saldo por entrada.
- **Inventário** corrige a quantidade e não mexe na data; a sobra num endereço vazio entra sem data.
- **Na tarefa:** `tarefas_origens.entrada` guarda a data que decidiu a ordem, mesmo depois que a origem zera. As tarefas já
  abertas na publicação continuam com as origens que tinham.
- Testes: `testes/fifo.test.js` (servidor) e, na raiz, `testes/movimentacao.test.js` e `testes/fifo-dados.test.js` (demonstração).

## Corte total (v151)

Todos os itens resolvidos e nada na caixa: o pedido encerra sozinho. A decisão é de `compartilhado/regras/corte-total.js`
(o coletor usa a mesma, sem rede); a gravação, de `src/consultas/corte-total.js` (`encerrarSeCorteTotal`), na transação de
quem chamou: a falta do separador, a confirmação do corte do gestor e o próprio corte do gestor.

- **Status:** `cancelado`, com `pedidos.cancelado = { corteTotal: true, motivo, quando, usuario }`. As filas já ignoram esse
  status; as telas usam `corteTotal` para não dizer que o gestor cancelou. Não nasce linha em `conferencias`.
- **Cortes:** ficam `confirmado` (não há conferência para mudar). **Sankhya** (com `SANKHYA_VOLTA=ligada`): situação
  `CANCELADO` e `QTDCONFERIDA` de cada linha com a quantidade inteira.
- **Dividido:** a parte vazia vira `concluido` sem doca. O original só é corte total se todas as partes forem vazias.
- **Já parados:** ao ligar, `iniciar.js` chama `encerrarCortesTotaisParados` e escreve no log quais fechou.
- O coletor na versão antiga ainda manda a doca desse pedido: a ação é aceita e não muda nada.

## Busca por palavras (v150)

A regra está em `compartilhado/regras/busca.js` e vale para a demonstração e para o servidor. Cada palavra digitada é
procurada sozinha no código e na descrição (`casaComBusca`). `procurarProdutos` também devolve os **parecidos** quando
nenhum produto tem todas as palavras: aí a resposta de `/api/cadastro/produto` é sempre uma lista com `parecidos: true`.

- Um produto (`buscarProduto`, em cadastro.js): lê código e descrição dos produtos e aplica a regra em JavaScript.
- Listas paginadas (tarefas, mínimo e máximo, divergências, pares do inventário): a mesma regra em SQL, em
  `src/consultas/busca.js` (`filtroDaBusca`), sem os parecidos.

O ID embaixo da máscara é `enderecoComId` (js/util.js).

## Excluir usuário (v149)

`DELETE /api/equipe/:login` (perfis `coord`, `gest` e `glog`). O servidor tenta apagar a linha de `usuarios`; se outra
tabela aponta para a pessoa (erro 23503 do banco), ela fica guardada com `excluido_em` e `excluido_por`, desativada e
sem PIN, e as sessões abertas terminam (migração 046). Quem já entrou uma vez tem sessão guardada, então nunca é apagado.
Os excluídos não aparecem na Equipe, não entram e não podem ser editados; as consultas do histórico continuam achando o nome.

O usuário de entrada do excluído fica livre. Se o login interno antigo ficou no histórico, a pessoa nova ganha outro por
dentro ("zeca-2") e entra com "zeca". As travas estão em `travaDaExclusao` (compartilhado/regras/equipe.js).
O Gestor Logístico continua só leitura: `PODE_GRAVAR` (src/servidor.js) agora confere método e rota.

## Usuário de entrada (v148)

`usuarios.login` é a chave interna e não muda nunca (o histórico aponta para ela). O que a pessoa digita é
`usuarios.entra_com` (vazio = o próprio login; migração 045). O gestor troca em Equipe › Editar:
`PUT /api/equipe/:login` com `entraCom`. Ninguém repete o usuário de entrada nem o login interno de outra pessoa.
Só o login (`buscarUsuario`) procura por `entra_com`; o resto do sistema continua usando o login interno.

O **posto** da conferência também saiu na v148: a coluna `conferencias.posto` fica só pelo histórico (o servidor
ainda aceita o campo de um computador com o app antigo; o app novo não manda).

## Falta sem motivo e divergência "achou a menos" (v147)

Decisão do user (23/12/2026). O coletor não pergunta mais o motivo: confirmou menos que o pedido (ou "Endereço vazio",
que confirma 0), o coletor decide pela marca `abastecivel` (v146): **aguardando** o abastecimento ou **falta** (corte),
com o motivo "Endereço vazio" (0) ou "Quantidade insuficiente".

- **Divergência "falta"** (`divergencias_saldo.tipo`, migração 044; a de sempre é `acima`): em `aplicar-acoes.js`,
  depois da baixa de um `separacao.item` com status `falta` ou `aguardando`, `registrarFaltaNoEndereco`
  (`baixa-separacao.js`) olha o saldo que **sobrou** no endereço. Sobrou saldo → ele não existe na prateleira (o
  separador pega tudo o que tem): divergência com `sistema` = o saldo antes, `separado` = o que ele achou, `diferenca`
  = o que sobrou. O saldo não muda: quem corrige é a contagem (inventário rotativo pela tela, como a de sempre).
- Uma só aberta por endereço e produto (no lote, cada caixa da parada manda a sua falta).
- Não registra quando o sistema não tinha mais do que ele achou (ex.: sistema 8, pedido 10, achou 8: a falta é real
  e o sistema já sabia).

## Abastecimento pelo pedido (v146)

Decisão do user (23/12/2026): o pedido pede 10, o picking tem 8 e outro endereço tem 1000 → o item **não é cortado**:
espera uma tarefa de abastecimento **urgente**. Regras puras em `compartilhado/regras/abastecimento-do-pedido.js`.

- **Na importação** (`prepararAbastecimentoDoPedido`, chamada em `gravarItens`): para cada item no picking, marca
  `itens_pedido.abastecivel` (há saldo do produto em outro endereço) e, se o picking não cobre o pedido com o que outros
  pedidos ainda vão tirar dele, cria a tarefa (`quem = 'pedido'`, `pedido` = o pedido) e o item nasce
  `abastecimento = 'aguardando'`. Se já há tarefa aberta para o produto e o picking, o item espera essa (que fica urgente).
- **Quanto traz:** até o máximo do picking, nunca menos que o que falta (`quantoAbastecer`). Sem mínimo/máximo, o que falta.
- **De onde:** o aéreo primeiro (a regra de sempre) e, o que faltar, **outro picking** do produto (descontando o reservado
  por outras tarefas e o que a separação ainda vai tirar dele). A tarefa automática (mínimo/máximo) continua só do aéreo.
- **Na separação:** achou menos num item abastecível → o coletor manda `separacao.item` com `status: "aguardando"` e a
  quantidade que pegou (sai do saldo na hora). O servidor cria a tarefa (traz pelo menos o que faltou, mesmo com o saldo
  do WMS errado). Sem saldo em outro endereço, vira **falta** com o motivo "Sem saldo para abastecer" (corte).
  Sem rede, o coletor decide pela marca `abastecivel` que veio com o pedido.
- **Aguardando:** o separador **pula** o item e segue; **não finaliza** (`separacao.concluir` recusa com
  "AINDA HÁ ITEM AGUARDANDO ABASTECIMENTO."). Só restando item aguardando, o coletor volta à lista com o aviso.
- **A tarefa terminou** (concluída, parcial ou cancelada, pelo coletor ou pelo gestor): `liberarItensDaTarefa` →
  `abastecimento = 'liberado'`. O coletor vê em até 15 s (pedido aberto) ou 30 s (lista). Ele pega o que falta (o que já
  estava na caixa conta) e, se ainda faltar, a falta é de verdade (corte, como sempre).
- **Telas:** cartão do coletor e da Gestão com "N item(ns) aguardando abastecimento"; a gaveta da Separação e o
  Acompanhamento marcam o item; o Abastecimento mostra "Pedido PV-…" em quem pediu.
- **Mínimo 10 / máximo 100** em todo picking sem limite: `npm run limites-padrao` (prévia) e
  `npm run limites-padrao -- --gravar <banco>`. Não cria tarefas na hora: elas nascem na próxima baixa do picking.
- **Migração 043.** No PC do servidor: `npm run migrar` antes de reiniciar.

## Inventário no Sankhya (v145)

O inventário rotativo trabalha com **quanto ficou** (decisão do user em 23/12/2026): o Sankhya passa a ter o que o WMS
tem nos produtos contados. Ex.: o WMS ficou com 10 e o Sankhya tem 2 → entrada de 8 (não uma baixa de 10).

- **Interruptor:** `integracao_estado.dados.gravarInventario`, vem **desligado**; o gestor de estoque liga na aba
  Inventário (`POST /api/inventario/gravacao`, fica no histórico da Integração). Desligado, a sincronização ajusta só o WMS
  (`inventarios.sankhya = 'desligada'`).
- **Sincronizar** (ligado): `inventarios.sankhya = 'a_conciliar'`. Nada vai ao Sankhya na transação da sincronização.
- **Conciliar** (ciclo, `consultas/inventario-sankhya.js` → `conciliarInventarios`): para cada produto contado,
  `alvo = prateleira + separado − calendário − compra` e `ajuste = alvo − estoque do Sankhya`. Regra pura:
  `conciliarInventario` em `compartilhado/regras/inventario-sankhya.js`.

  | Parte | De onde vem |
  |---|---|
  | prateleira | `saldos` do produto em todos os endereços do WMS |
  | separado | `movimentos` de separação de pedidos sem nota no WMS (menos a devolução do mesmo pedido), só os itens que ainda reservam no Sankhya (`TGFITE PENDENTE = 'S' e RESERVA = 'S'`) |
  | calendário | itens pendentes de pedidos que baixam no próprio pedido (`pedidos.baixa_no_pedido`, a TOP 1299) |
  | compra | recebimentos de compra ainda na doca do WMS + a fila de transferência 1950 ainda não transferida |
  | estoque, reservado | `TGFEST` do local 1010000, estoque próprio, **empresas somadas** (`fonte.estoqueParaConciliar`) |

  A conta fica em `inventarios.conciliacao` (jsonb) com `conciliado_em`. Tudo zero → `sem_ajuste`. Sankhya fora do ar →
  continua `a_conciliar`, com a mensagem em `conciliacao_erro`, e o próximo ciclo tenta de novo.
- **Lançar** (`lancarInventarios` → `src/integracao/lancador-inventario.js`): no máximo uma **TOP 1811** (o que o
  Sankhya tem a mais, saída) e uma **TOP 1821** (o que tem a menos, entrada) por inventário (`inventario_sankhya`),
  empresa 1, local 1010000, parceiro 0, natureza 0, centro de resultado 102002, confirmadas. O preço é o custo (o
  Sankhya põe; conferido no sandbox). A marca `WMS inventario <id> <saida|entrada> -` na observação: procura antes de
  criar, nunca duplica. Recusa → o gestor tenta de novo ou cancela no painel do inventário.
- **Migração 041.** No PC do servidor: `npm run migrar` antes de reiniciar.

## Bonificação: brinde e calendário (v145)

- **Entram no WMS** os pedidos do grupo **Bonificação** do Sankhya, com as mesmas condições do pedido de venda
  (`EH_PEDIDO` em `fonte-sankhya.js`). Hoje: brinde **1051** (reserva e fatura pela nota 1151) e calendário **1299**
  (baixa o estoque no próprio pedido, `ATUALEST = 'B'`, nunca vira nota).
- `pedidos.etiqueta` (o nome da TOP: "Brinde", "Calendário"): aparece nos cards da Separação, Conferência, Faturamento,
  Acompanhamento e Embarque.
- `pedidos.baixa_no_pedido`: o calendário não passa pela faturista. Conferido, o ciclo marca como faturado com o próprio
  pedido como documento (`financeiro_no_pedido`, como a 1229) e ele já pode entrar no romaneio.
- **Romaneio impresso:** a TOP do documento sem financeiro (`ATUALFIN = 0`) sai como **Sem cobrança**, valor zero e
  fora do resumo (o brinde tem valor e "à vista" no Sankhya, mas não se cobra).
- **Migração 042.** No PC do servidor: `npm run migrar` antes de reiniciar.

## Relatórios do Gestor Logístico (v123)

Aprovado em 17/12/2026. Perfil `glog` (Gestor Logístico): só vê. Tela `painel.html` / `painel.js`; tabelas e contas em
`compartilhado/regras/relatorios.js`; Excel em `js/excel.js` (zip sem compressão + XML do .xlsx, sem biblioteca);
SQL em `src/consultas/relatorios.js`; rotas em `src/rotas-api/relatorios.js` (todas GET, só `glog`). Sem migração.

- `GET /api/painel/hoje`: indicadores do dia, um cartão por setor e a produtividade do dia de todos os setores.
- `GET /api/relatorios/setores` e `GET /api/relatorios/produtividade?setor=&de=&ate=` (até 92 dias): por pessoa
  (SKUs, unidades, pedidos/notas/romaneios, tempo médio, SKUs por hora) e SKUs por hora da equipe.
- `GET /api/relatorios/indicadores?de=&ate=`: por dia (chegaram, embarcados, retirados, no prazo, ciclo, itens com
  corte, conferidos, divergentes), por rota e ocorrências por motivo.
- SKU = a linha feita, não a unidade. De onde vem: separação = ações `separacao.item` com status ok (hora do coletor);
  conferência = 1ª `conferencia.contagem` de cada produto; embarque = `romaneio_leituras`; recebimento = `recebimentos`;
  armazenagem/transferência/abastecimento = `movimentos` do tipo. Tempo médio: início→fim do pedido (separação,
  conferência), do romaneio (embarque); nos outros, do 1º ao último SKU de cada nota/volume/tarefa.
- Horas de Fortaleza (`America/Fortaleza`). No prazo = saiu (romaneio fechado ou retirado) até a data de embarque
  prevista (`embarqueDoPedido`: regra da rota, feriados, data definida no Acompanhamento); retirada não entra no prazo.

## Quadros do Gestor Logístico (v127)

- **v129, Estoque:** `GET /api/painel/estoque` (`estoqueDoPainel`, em `consultas/relatorios.js`, só `glog`): as notas com
  algo pendente (a receber, em conferência, ou conferidas com SKU a armazenar), os abastecimentos abertos ou em andamento,
  as divergências de saldo abertas e quantas notas foram finalizadas hoje (Fortaleza).

- **Só leitura de verdade:** um gancho `preValidation` em `src/servidor.js` recusa (403, "O Gestor Logístico só visualiza.")
  qualquer método que não seja GET/HEAD/OPTIONS vindo de uma sessão `glog`, antes da validação e de qualquer rota; sair
  (`/api/logout`) é a exceção. `exigirLogin` faz a mesma checagem de reserva. O teste `testes/gestor-logistico.test.js`
  percorre **todas** as rotas de gravação cadastradas (`app.rotasDoServidor`) e confere o 403 em cada uma.
- **Leitura liberada** para `glog`: `GET /api/quadro/separacao` e `/api/quadro/conferencia` (exp e mont),
  `/api/faturamento/quadro`, `/api/embarque/quadro` e `/api/acompanhamento`. A tela é `painel-quadros.js`.

## Remessa excluída no Sankhya (v126)

A cada ciclo, `conferirRemessas` (em `integracao/importar.js`) pergunta ao Sankhya (`fonte.notasQueExistem`) se as notas
1224 de cada remessa aberta e sem aviso ainda existem (até 50 remessas por ciclo). Se alguma sumiu, grava
`pedidos.aviso_sankhya` (o card mostra MUDOU NO SANKHYA) e registra no histórico da integração. Não apaga nem cancela.

## Montador e item sem picking (v125)

- **Montador:** `fonte.remessas` traz o `NOMEPARC` do parceiro da nota 1224 (o mesmo da remessa 1231), e a remessa entra
  com ele em `pedidos.cliente`. As que entraram antes ficaram com "Remessa de produção"/"Produção avulsa": o ciclo da
  integração (`completarMontadores`, em `integracao/importar.js`) busca o parceiro delas por `fonte.parceirosDasNotas`
  enquanto houver alguma assim.
- **Item SEM PICKING:** `src/consultas/sem-picking.js` (`enderecarItensSemPicking`). Roda ao associar um produto a um
  endereço (`associar`, em `consultas/cadastro.js`, devolve `itensEnderecados`) e a cada ciclo da integração. Só item
  pendente, em pedido `pendente` ou em `andamento` fora de lote. Mesma regra da chegada (`enderecoDeSeparacao`).

## Acompanhamento (v122)

Aprovado em 17/12/2026. A demonstração (gestao.js, `renderRota`/`statusOf`) é a especificação. Regra pura em
`compartilhado/regras/acompanhamento.js` (situação do pedido, abas, filtros, ordem, validação da data); SQL em
`src/consultas/acompanhamento.js`; rotas em `src/rotas-api/acompanhamento.js`; tela em `gestao-acompanhamento-real.js`.
Migração `034`.

- `GET /api/acompanhamento` (só `coord`): os pedidos da Expedição (sem as partes soltas) em andamento e os que saíram
  **hoje** (romaneio fechado hoje, retirado hoje, cancelado hoje), com separação (e partes), conferência, liberação
  para faturamento, nota, romaneio e a data definida.
- `POST /api/acompanhamento/:pedido/embarque` `{ data: "AAAA-MM-DD" | null }`: a data de embarque que o coordenador
  define (de hoje em diante; com rota; não aguardando; não embarcado nem cancelado). Grava `pedidos.embarque_definido`,
  `_por` e `_em` (e nas partes de um dividido). `null` volta para a regra da rota. Fica só no WMS.
- A regra `embarqueDoPedido` (`compartilhado/regras/filtros-da-caixa.js`) usa a data definida antes do horário de
  corte: os filtros Fora do horário/Hoje e a etiqueta de embarque da Separação, Conferência e Faturamento seguem a data.
- A gaveta (clique na linha) usa o próprio `GET /api/acompanhamento` (horas de cada etapa, observação) e os itens de
  `GET /api/pedidos/:id` (de cada parte, num dividido). O histórico sai de `historicoDoPedido` (regra).
- `pedidos.bairro_cliente`: gravado pela importação. Pedidos que já estavam no banco ficam sem; a tela mostra o endereço.

## Romaneio do embarque (v105)

Aprovado em 14/12/2026 (entrega 4 do plano do romaneio). A demonstração (v104) é a especificação. Regras puras em
`compartilhado/regras/romaneio.js`; SQL em `src/consultas/romaneios.js`; rotas em `src/rotas-api/embarque.js`.
Migração `026`.

- **Faturado:** a cada ciclo, o integrador procura a nota de venda (TGFVAR → destino com `TIPMOV = 'V'`) dos pedidos já
  conferidos e grava `pedidos.nota_nunota`, `nota_numero` e `faturado_em`. Só pedido faturado entra em romaneio.
  **v118:** só vale a nota **confirmada** (`STATUSNOTA = 'L'`, já com número); a nota em aberto espera. A migração `033`
  devolve para "sem nota" quem tinha nota sem número e ainda não entrou em romaneio.
- **Gestão › Embarque** (`gestao-embarque-real.js`): coluna Romaneios ("+ Novo romaneio": rota e pedido ou NF na ordem
  de entrega; o acréscimo vai junto do original), uma coluna por operador de embarque (perfil `emb`) e os fechados hoje.
  Arrastar entrega ao operador; romaneio que começou a carregar não muda nem é desfeito.
- **Coletor do embarque:** baixa os romaneios do operador (`GET /api/embarque/meus`). Cada bipe, estorno e "Finalizar"
  entra numa fila no aparelho (`js/dados/romaneio.js`) e vai para o servidor em ordem: o carregamento não espera a
  rede. O que o servidor recusar (pedido de outro romaneio, etiqueta velha) volta como aviso no coletor.
- **Fechar:** motorista (parceiro com `MOTORISTA = 'S'`) e veículo (TGFVEI) vêm do Sankhya (`GET /api/embarque/cadastros`,
  guardados 10 min), Km inicial e horário de saída. Pedido sem nenhum volume no veículo sai do romaneio e volta para os
  faturados.
- **Ordem de carga no Sankhya:** só com `SANKHYA_ORDEM_DE_CARGA=ligada` no `.env` (**desligada por padrão**). O
  integrador cria a TGFORD do Atacado (CODEMP 1, Tipo de carga R, Situação A, transportadora da última ordem, região pela
  rota) e grava `ORDEMCARGA` em cada nota pela fila de escritas. A marca `Romaneio WMS R-0007 de 22-12-2026` vai na observação do
  motorista: se a resposta se perder, a ordem é achada por ela e nunca é criada duas vezes. O dia do fechamento (v144)
  evita achar a ordem de um romaneio antigo com o mesmo número, se a numeração do WMS recomeçar. Erro: tenta de novo
  (até 50 vezes, esperando mais a cada vez); o card mostra "OC pendente" ou "OC com erro".
  Fechado com a chave desligada fica "desligada" (não cria depois).
- **Retiradas** (perfil `ret`): lista dos pedidos aguardando (`GET /api/retiradas`) e "Retirado"
  (`POST /api/retiradas/:pedido`, só depois de faturado).
- **No PC do servidor:** `npm run migrar` antes de reiniciar. Para ligar a Ordem de carga, acrescentar a linha no `.env`
  e reiniciar, de preferência com o primeiro fechamento acompanhado.
- **v121: romaneio impresso** (aprovado em 17/12/2026; substitui o relatório da Ordem de carga do Sankhya). Botão
  "Imprimir romaneio" no romaneio fechado → `romaneio.html?id=N` (folha A4, `romaneio-impresso.js` e `.css`) →
  `GET /api/embarque/romaneios/:id/impressao` (só coordenador, só romaneio fechado). A ordem, os volumes (da
  conferência), o motorista e o veículo são do WMS; o cliente, o endereço, o vendedor, o valor do documento do
  financeiro (a nota; na 1229, o pedido), o tipo de venda e o crédito do cliente (título 7, CREDITO CLIENTE) são lidos
  no Sankhya na hora, só leitura (`fonte.dadosDoRomaneio`). As contas ficam em `compartilhado/regras/romaneio-impresso.js`:
  o acréscimo soma volumes e valor no principal (o mesmo documento conta uma vez só) e o resumo agrupa pela forma de
  pagamento do pedido: "Receber na entrega" = tipo de venda com "NA ENTREGA" no nome, à vista, cartão e cheque; o resto
  é "A prazo". Sem o Sankhya, a rota responde erro e a folha não sai.

## Editar endereço (v101)

Aprovado em 14/12/2026 (entrega 1 do plano do romaneio). Só o gestor de estoque, na aba Endereços (botão **Editar**).
Regra pura: `validarEdicao` em `compartilhado/regras/enderecos.js`. Migração `025`.

- Muda a **máscara** (rua, prédio, andar, apto → código) e o **tipo** (picking ↔ aéreo). Doca muda só a máscara.
- **O ID não muda:** o QR já impresso continua valendo; o texto da etiqueta muda (botão "Salvar e imprimir QR").
- **Travas:** código igual ao de outro endereço ativo; endereço inativo (usar Reativar); picking com produto associado,
  mínimo/máximo ou tarefa de abastecimento pendente não vira aéreo.
- **Pedidos em separação** (`pendente`/`andamento`): na mesma transação, os itens passam para o código novo. Pedido já
  separado guarda o código antigo (histórico). A janela avisa quantos itens mudam (`GET /api/cadastro/enderecos/:id/edicao`).
- **Coletor:** o código antigo vai para `enderecos.codigos_anteriores` e segue na lista enxuta do coletor; a separação
  aceita o QR também pelo código anterior (pedido baixado antes da edição). A lista da separação traz
  `enderecosAlteradosEm` e o coletor baixa a lista de endereços de novo quando ela muda.
- **Histórico:** tabela `enderecos_alteracoes` (antes/depois do código e do tipo, quantos itens, quem e quando).
- **API:** `PUT /api/cadastro/enderecos/:id` `{ rua, predio, andar, apto, tipo }`.
- **No PC do servidor:** depois de atualizar o código, rodar `npm run migrar` antes de reiniciar.

## Cadastro no servidor (v94)

Aprovado em 11/12/2026 ("pode implementar"). Regras puras (as mesmas da demonstração): `compartilhado/regras/consulta.js`,
`enderecos.js` e `embalagens.js`. No banco: `src/consultas/cadastro.js`; rotas em `src/rotas-api/cadastro.js`. Migração `022`.

- **Consulta** no coletor (Produto | Endereço | Volume): o servidor manda só o pedaço do estoque consultado, no formato da
  demonstração, e a tela monta a resposta com `consulta.js`. O código do endereço (R…-P…-A…-AP…) e a etiqueta do volume
  (V000123, V3FA2C-0001) trocam o botão sozinhos; número puro fica com o botão escolhido.
  Por produto: onde está (o padrão primeiro, também sem saldo), solto e em volume, mínimo/máximo e tarefa pendente.
  Por endereço: o solto, os volumes com o conteúdo e os produtos padrão. Por volume: onde está, o conteúdo e a nota.
- **Cadastro de embalagem** e **Endereçar produto** no coletor: os mesmos fluxos da demonstração, gravando no servidor.
- **Com Wi-Fi e na hora, sem fila:** a resposta precisa vir no momento (código repetido, produto já associado). A operação
  que não pode parar (separação, conferência, recepção) continua sem esperar a rede.
- **Gestão:** Endereços, Produtos e Endereçamento recebem o cadastro inteiro de uma vez (`GET /api/cadastro/gestao`,
  ~1 MB) e filtram/paginam na tela; pedem de novo depois de cada mudança e quando chega o evento `cadastro`. A gaveta do
  produto ganhou **Onde está** (a mesma consulta do coletor). "Importar do ERP" some com servidor (vem com o Sankhya).
- **Seta da etiqueta do endereço** (`enderecos.direcao`: baixo, cima, esquerda, direita ou vazio): escolhida na janela do
  **Imprimir QR** e gravada nos endereços (a reimpressão sai igual; reativar leva a seta junto). O QR continua só com o ID.
- **Tempo real:** evento `cadastro`.
- **No PC do servidor:** depois de atualizar o código, rodar `npm run migrar` antes de reiniciar.
