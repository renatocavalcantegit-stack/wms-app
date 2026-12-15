# WMS Beach Bike

App dos operadores (Separação, Conferência, Embarque e Estoque) e painéis de Gestão (Expedição, Montagem e Estoque).
Hoje roda só no navegador, com dados de demonstração guardados no próprio aparelho. Está publicado no GitHub Pages.

## Interface aprovada (referência)

A interface e o layout aprovados são os da **versão 40** (17/11/2026), a última antes do servidor.
Cópia congelada para consultar: https://renatocavalcantegit-stack.github.io/wms-interface-aprovada/
(no Git: a marca `interface-aprovada-v40`). Ajustes técnicos, validações e travas podem entrar;
qualquer mudança visível na interface aprovada precisa ser aprovada antes.

### Mudanças aprovadas depois da v40

Estas decisões valem mais que a v40: **não voltam** ao que era na v40 sem nova aprovação.
Cada mudança de tela aprovada daqui para frente entra nesta lista.

| Versão | Tela | O que foi decidido |
| --- | --- | --- |
| v42 | todas | quantidade quebrada aceita (101,5 UN, 20,935 PR) |
| v43–v47 | coletor | campo de bipe já focado, sem teclado da tela (só sobe ao tocar); modo compacto no C6000 (tela de até 600 px) e faixa vermelha de erro; **sem** atalhos F1/F2; aviso "TECLADO NO MODO Fn · aperte Num" |
| v48–v52 | coletor | trabalha sem esperar a rede (fila de envio); a lista vem do servidor |
| v49 / v53 | Gestão | aba **Ao vivo** (em standby desde a v53) |
| v50 | coletor · lote | a quantidade é pedida **por caixa** (A, B…), não o total da parada; falta por caixa; endereço vazio pergunta pelas outras caixas |
| v51 | etiqueta de volume | endereço em destaque (cidade · UF, bairro, rua e número) e nome da rota na faixa de baixo; sai a linha de itens e o "P PRIOR." |
| v53 | todas | pedido **AGUARDANDO** (o cliente retira): etiqueta no lugar da rota, chip nas caixas de entrada, aba no Acompanhamento, coluna "Aguardando retirada" no Embarque; na conferência, o pedido comum na fila diz "Na fila"; interruptor de **distribuição inteligente** no lugar de "Distribuir automaticamente" |
| v54 | Gestão · Separação | ✓ do pedido marcado para lote; **Ações no alto da gaveta**, antes dos itens; o quadro rola sozinho ao arrastar perto da borda |
| v55–v57 | expedição | **sem a etiqueta PRIORIDADE** (cards, lote, faturamento, gaveta), sem o filtro "Prioridade" e sem o botão de prioridade; só o aguardando é prioridade (coletor e conferência também). Na Montagem (OP) a prioridade continua |
| v58 | Gestão | aviso "Simulação" nas abas que ainda não usam o servidor; **Dispositivos** no menu do usuário; coletor: aviso de login recusado em outro aparelho, Sair não sai sem rede |
| v59–v61 | coletor | toque (uma vez) e vibração quando chega pedido novo na fila |
| v62 | Gestão · Separação | com o servidor, o card abre a **mesma gaveta da demonstração** (o que o servidor ainda não tem aparece "—") |
| v63 | Gestão · gaveta do pedido | a bolinha do item da vez enche pelos passos do coletor: endereço lido 1/3, produto bipado 2/3, quantidade digitada cheia (sem texto novo na tela) |
| v64 | coletor · lista | etiqueta da **rota** (bolinha com a cor e o nome, a mesma da Gestão) no lugar da cidade · UF no card; o aguardando continua com a cidade; no lote, uma etiqueta por rota (quebra a linha quando não cabe) |
| v65 | conferência · fila | clicar no pedido (ou bipar) abre o resumo **"Iniciar conferência"**: quem separou, a doca, itens e unidades, e os itens separados; **Iniciar conferência** (Enter) ou **Voltar** (Esc). O conferente não precisa bipar o pedido. Pedido em conferência abre direto; conferido continua perguntando "Conferir novamente?" |
| v67 | Gestão · Conferência | com o servidor, a aba Conferência é o **quadro de verdade**, igual ao da demonstração: "Separados" + uma coluna por conferente, arrastar para a fila (o posto mostra na mesma ordem), card e gaveta ao vivo com o conferido de cada item. Na Montagem, "Pular conferência" e "Entregues à montagem". O que o servidor ainda não tem (vendedor, embarque, setor de cada conferente) não aparece ou fica "—" |
| v68 | Conferência · posto | **excesso trava o pedido**: contou a mais que o separado, ou bipou produto que não é do pedido → o F10 não finaliza ("Retire o excesso do volume antes de finalizar (F9)"). O F9 liga "retirar": cada bipe tira 1 unidade do que sobra; quando não sobra nada, destrava. Falta continua finalizando com divergência. O servidor também recusa finalizar com excesso |
| v69 | Etiqueta de volume | o **endereço quebra a linha** em vez de cortar com "…" (bairro e rua até 2 linhas; o número sempre aparece à direita). A faixa de baixo (rota, data, conferente) ficou mais estreita e o QR passou para 27 mm, para dar espaço ao endereço |
| v70 | Todas as telas | puxar a tela para baixo no celular/coletor **não recarrega mais o app** (o "arrastar para atualizar" do Chrome ficou desligado). Nada muda na aparência |
| v71 | Coletor e posto · Sair | sem rede, o aviso "Sem rede: o servidor ainda não sabe que você saiu…" aparece **na hora** (antes só aparecia quando a rede voltava). O envio automático da fila também desiste em 15 s e mostra "Sem rede" |
| v72 | Conferência · pedido dividido | o pedido entra na conferência com a **primeira parte que terminar** (qualquer uma). No posto, os itens da parte em separação ficam apagados no fim da lista ("Parte 1/2 · em separação") e não podem ser bipados; o Finalizar fica travado ("⏳ Parte 1/2 em separação · finaliza quando todas as partes chegarem"). O conferente pode voltar à fila e conferir outro pedido; quando a parte termina, os itens entram na mesma tela. Na Gestão, o card mostra só a doca da parte pronta e a faixa amarela "⏳ Parte 1/2 em separação · separador". Uma conferência só, um jogo de volumes e etiquetas |
| v73 | Coletor · separação | o coletor só retoma "do item onde parou" se isso bate com o servidor. Pedido refeito ou banco re-semeado começa do primeiro item, sem endereço e produto já confirmados de uma separação antiga |
| v74 | Conferência · posto | a tela não passa mais da largura do monitor (em 1366 px ela ficava com ~1500 px e aparecia deslocada). As docas de pedido dividido quebram linha na coluna "Doca", uma embaixo da outra |
| v75 | Ocorrências · devolução | **quem está com a mercadoria na mão devolve**, e toda devolução vira **entrada pendente no estoque** ("DEV PV-…" na Recepção, conferida como uma nota, inclusive na doca de devolução). O gestor registra corte ou cancelamento na aba Ocorrências (motivo + referência do Sankhya). Fila: o corte vale na hora. Em separação: o coletor mostra o aviso do gestor ("devolver X ao estoque" / "cortado") e o separador confirma em **Tirei da caixa · vou entregar ao estoque**. Depois da separação, **o conferente sempre devolve bipando (F9)**: separado aguardando conferência aparece na fila com "Item a devolver"; conferido é reaberto na fila de quem conferiu ("Reaberto · item a devolver", sai da carga) para tirar, refazer volumes e reimprimir etiquetas; em conferência, o aviso aparece na hora. O pedido com item a devolver abre direto no F9 e não finaliza antes. **Cancelado: ninguém bipa** — sai do coletor, da conferência, do faturamento e do embarque na hora; o que está na caixa vira devolução "aguardando entrega" e quem está com ela marca **Entregue ao estoque** (separador no coletor, conferente no posto: "Cancelado · entregar ao estoque"); só então a entrada aparece na Recepção, com quem entregou. **Sem a doca de devolução no posto** (sai o QR da doca e o "encerrar cancelado") |
| v76 | Observação do pedido | o **texto do vendedor** que vem do pedido no Sankhya aparece para todos, em destaque amarelo: faixa "📝 Observação do pedido" no card do coletor, marca "📝 Observação" nos quadros da Gestão e na fila do posto, botão para ver no coletor, no posto ("Obs.") e no embarque (junto com a observação dos volumes). **Leitura obrigatória** (tocar fora ou Esc não fecha): **separador** antes do primeiro item ("Li e entendi") e antes de ler a doca ("Li e apliquei" ou "Não era para mim"); **conferente** ao abrir o pedido e antes de finalizar; **embarque** só quando o Sankhya marcar, no 1º e no último volume bipado. Lote e pedido dividido: cada pedido/parte responde. A gaveta da Gestão mostra o texto, para quem é obrigatória, quem respondeu e um aviso quando alguém respondeu "Não era para mim" (não bloqueia). A resposta fica no aparelho (vale sem rede) e vai ao servidor pela fila. Hoje, sem marcação, é obrigatória para separador e conferente; depois o analista de pedidos marca no Sankhya para quem é |
| v77 | Estoque no servidor · entrega A (notas de entrada) | com o servidor, a aba **Entrada** da Gestão de Estoque mostra as notas do banco: lista **filtrada e paginada pelo servidor**, indicadores, detalhe, reimpressão das etiquetas, "Cancelar pendente" (fica registrado quem cancelou) e "Buscar notas do ERP" (**simulada** até o Sankhya ser ligado: traz notas de exemplo). **Produto novo nasce da nota**: se a nota traz um produto que o WMS não tem, ele é cadastrado na hora com os dados do ERP (descrição, unidade, embalagens com código de barras...), com checkout ligado; o produto que já existe não muda. Código de barras que já é de outro produto: a nota entra, o produto novo fica sem esse código e a nota mostra o aviso para corrigir no Sankhya. No detalhe, o produto cadastrado pela nota tem a etiqueta "Produto novo". A **devolução** entregue ao estoque vira nota "DEV PV-…" na hora. Se outra tela muda uma nota, a lista se atualiza sozinha. As outras abas da Gestão de Estoque mostram "Ainda não está no servidor" (vão por etapas). **Coletor com servidor:** a separação **não mexe mais no Estoque guardado no aparelho** (antes, cada item confirmado relia e regravava o estoque inteiro, uns 2,6 milhões de caracteres, e acumulava movimentos até encher a memória). **Memória do aparelho cheia** não trava mais a tela: aparece o aviso e a fila de envio abre espaço apagando a cópia do estoque da demonstração. No servidor: migrações `011` (notas, recebimentos, volumes e o **histórico de movimentos**, que começa com o saldo de hoje como "saldo inicial") e `012` (produto novo pela nota) |
| v78 | Estoque no servidor · entrega B (conferência da nota no coletor) | com o servidor, o estoquista **confere e finaliza a nota no coletor sem esperar a rede**, como na separação. O coletor baixa **só as notas em aberto** (com os produtos, os códigos de barras e as docas) ao abrir, a cada 30 s e depois de cada envio, e guarda numa memória pequena (poucos KB): nunca lê o Estoque inteiro. Cada confirmação e cada "Finalizar nota" vão pela **fila de envio**; a tela soma na hora e as etiquetas saem na hora. O **código do volume** passa a ser o do aparelho + a sequência dele (ex.: `V3FA2C-0001`), único mesmo sem rede (na demonstração continua `V000123`). No servidor, cada confirmação **soma ao conferido, põe o saldo na doca e grava o movimento** na mesma transação. **Dois coletores passaram do pendente** (raro): a confirmação que chega por último é **recusada inteira** (nada entra pela metade) e o coletor mostra o aviso para descartar as etiquetas. O menu do coletor mostra "Tudo enviado / Sem rede há X min"; com servidor, os outros menus mostram "Ainda não está no servidor". Nota de devolução finalizada: a devolução passa a "recebida". Na Gestão, o detalhe da nota mostra **quem conferiu** e as **confirmações recusadas**. No servidor: migração `013` |
| v79 | Conferência da nota: endereçar quando quiser | no coletor, depois da quantidade o estoquista **volta direto para bipar o próximo produto**: o conferido fica na lista **"aguardando doca"** (cada item com o ✕ para tirar). O botão **Endereçar (N)** fica sempre embaixo: a qualquer momento (até a cada produto) ele lê a doca e **tudo o que está na lista entra nela** de uma vez. Sem doca nada vai para o servidor nem vira saldo. A lista fica guardada no aparelho (o app pode fechar) e vale para a nota aberta; com itens nela, Trocar nota e Finalizar ficam bloqueados. A conferência por produto **não pergunta mais os volumes nem abre a impressão** (decisão de 28/11/2026); a conferência por volume (palete), com as etiquetas, vem na próxima entrega |
| v80 | Conferência da nota por volume (palete ou caixa) | no coletor, a nota aberta ganha o seletor **Produto · Volume**. Por volume: **"+ Volume"** cria os volumes (palete ou caixa, quantos quiser) e **as etiquetas saem na hora**; cada volume aparece como **Gerado** (vazio), **Montando** (com produtos) ou **Endereçado**. O volume abre **bipando a etiqueta ou tocando na lista**; dentro dele o estoquista bipa os produtos (cada um com o ✕) e, quando quiser, **Endereçar volume** lê a doca e o **volume inteiro** entra nela; endereçado, ele fecha. **Imprimir** reimprime a etiqueta a qualquer momento (sem controle do que já saiu). Até ser endereçado, o volume existe **só no coletor** (funciona sem rede; outro coletor não continua um volume que este começou). Com servidor, o volume vai pela fila como uma ação só e é **recusado inteiro** se algum produto passar do pendente: ele volta a "montando" no coletor, com o mesmo código, para corrigir. Finalizar a nota fica bloqueado com volume montando; volumes vazios são descartados. Na Gestão, o detalhe da nota mostra os **volumes com os produtos** e reimprime a etiqueta. No servidor: migração `014` |
| v81 | Impressoras de etiqueta da rede (Argox) | na Gestão de Estoque, a aba nova **Impressoras**: o gestor cadastra cada Argox (nome, setor, IP, porta 9100, etiqueta 80 × 60 mm), desativa a que saiu de uso e usa **Imprimir teste**. No coletor, **Imprimir** (ao criar volumes ou no volume aberto) abre **"Imprimir em"** com as impressoras ativas (a **última usada** vem primeiro) e avisa para onde as etiquetas foram. O servidor monta a etiqueta na linguagem da Argox (PPLA: código grande, código de barras Code 128, NF, tipo, fornecedor e dia) e manda direto para a impressora pela porta 9100; só imprime nas impressoras cadastradas. Sem rede ou sem resposta da impressora aparece o erro e fica a opção **Imprimir neste aparelho** (a impressão do navegador). A reimpressão da Gestão usa a mesma escolha. Na demonstração continua a impressão do navegador. **A posição dos campos na etiqueta pode precisar de ajuste depois do primeiro teste na Argox.** No servidor: migração `015` |
| v82 | Produto novo pela nota: só os campos combinados com o ERP | o produto que nasce da nota traz do ERP só **descrição, unidade, fornecedor, grupo, controla validade, controla lote e embalagens**. **Estoque mínimo e máximo** são definidos no próprio WMS (por endereço, em Movimentação › Mínimo e máximo); **subgrupo, controla série, peso bruto, peso líquido e shelflife** saíram. A gaveta do produto na Gestão de Estoque mostra só esses cinco dados do ERP |
| v83 | Armazenamento no coletor com o servidor (entrega C) | com o servidor, o **Armazenamento** e a **Consulta de recebimentos** do coletor funcionam como na demonstração. O armazenamento **não espera a rede**: entra na fila, já sai da lista da doca e mostra "N armazenamento(s) aguardando envio" até enviar; se outro coletor armazenou antes, o servidor recusa e o coletor avisa. Na doca, bipar a **etiqueta do volume** (palete ou caixa) leva **tudo o que falta dele** para um endereço só (qualquer endereço ativo); a tela da doca separa **Volumes nesta doca** e **Produtos avulsos**. O pendente de notas já finalizadas também aparece. O **saldo dos endereços sugeridos** só aparece com Wi-Fi ("—" sem rede); o coletor guarda só a lista enxuta de endereços (id, código, tipo, ativo), nunca o estoque inteiro. A **Consulta de recebimentos** lê as notas no servidor na hora (precisa do Wi-Fi). O palete inteiro também vale na demonstração. Transferência continua fora |
| v84 | Armazenamento começa pelas datas | ao abrir o **Armazenamento**, aparecem **cartões das datas** com algo pendente (o dia da conferência), da mais antiga para a mais nova. Dentro da data: **Volumes** e **Produtos soltos** (um por produto e doca, com a doca escrita na linha). O estoquista **toca** na linha ou **bipa** o produto (unidade ou caixa) ou a etiqueta do volume: se está naquela data, já vai para o passo seguinte. **Só então lê o QR da doca** (tem que ser a doca onde está). Produto: quantidade e destino; volume: destino e vai inteiro. O produto solto usa só o pendente **solto daquela data e daquela doca** (o que está no palete sai bipando o volume: a tela avisa). Bipou um produto de outra data: a tela diz em que data ele está |
| v85 | Transferência no coletor com o servidor | com o servidor, a **Transferência** do coletor funciona como na demonstração (origem → produto → quantidade → destino → confirmar). Ao ler a **origem**, o coletor pergunta ao servidor o que há nela: **precisa de Wi-Fi** nesse passo (sem rede, pede para ler de novo). O destino e a confirmação **não esperam a rede**: a transferência entra na fila e a tela mostra "N transferência(s) aguardando envio"; se outro coletor tirou o saldo antes, o servidor recusa e o coletor avisa. Da doca, só sai o que não espera armazenamento. A tarefa automática de abastecimento e a baixa da separação no servidor ficam para as próximas entregas |
| v86 | Transferência do volume (inteiro ou parcial) | o volume (palete ou caixa) **continua existindo depois de armazenado**, no endereço onde foi guardado, com o que tem dentro. Na **Transferência**, a origem mostra **Volumes neste endereço** e **Produtos soltos**. Bipar (ou tocar) o volume abre o conteúdo: **Volume inteiro** → destino → confirmar (continua sendo volume no destino) ou **Parcial** → produto do volume → quantidade (no máximo o que há nele) → destino → confirmar (entra no destino como produto solto; o resto fica no volume; o volume que esvazia some). O produto que está dentro de um volume **não sai** pela transferência do produto solto: o coletor pede "BIPE O VOLUME". Vale na demonstração e com o servidor (pela fila, com Wi-Fi na leitura da origem). Os volumes armazenados antes da v86 continuam como saldo solto |
| v87 | Montar carga (conferência em lote de várias notas) | na **Gestão de Estoque › Entrada** o gestor **marca as notas** (de compra, aguardando conferência, pelo menos 2) e toca em **Montar carga**: nasce a carga **C-n**, que aparece como uma linha só (com as notas dentro, abrindo na seta) e pode ser **desfeita** enquanto nada foi conferido. No **coletor**, a carga é **um cartão só**: o estoquista confere uma vez, por produto ou por volume, como se fosse uma nota com a soma dos itens (ler a NF de uma das notas abre a carga). Cada quantidade vai **primeiro para a nota mais antiga**, até completar, e depois para a seguinte; acima do pendente da carga é recusado e produto de fora dá "PRODUTO FORA DA CARGA". Um palete ou caixa pode misturar notas (cada produto fica ligado à nota dele). **Finalizar carga** finaliza todas as notas; a divergência e o armazenamento continuam sendo de cada nota. Vale na demonstração e com o servidor (migração 018) |
| v88 | HTTPS e voltar do Android | o servidor passa a atender em **https://wms.doteo.com.br** com certificado do Let's Encrypt validado pelo DNS da Cloudflare (`npm run certificado`), renovado sozinho; o endereço antigo (porta 3000) redireciona para o novo. Com HTTPS o coletor pode **instalar o app** (tela cheia, abre sem rede). No coletor, o **voltar do Android** não sai mais da página: fecha a câmera ou o painel aberto, ou faz o mesmo que a seta "Voltar" do topo; na tela inicial, sai. Detalhes em server/LEIA-ME, seção "HTTPS (v88)" |
| v89 | Consulta de recebimentos só na Gestão | o menu **Recepção** do coletor do estoquista fica só com **Conferência** e **Armazenamento**: a **Consulta de recebimentos** saiu do coletor (não era usada lá); as notas, o conferido e o pendente continuam na **Gestão de Estoque › Entrada**. Com o servidor, ler as notas de entrada (`GET /api/estoque/notas`) volta a ser só do gestor de estoque |
| v90 | Ordem da separação | nova aba **Gestão de Estoque › Ordem da separação**: o gestor põe as **ruas na ordem em que o separador caminha** (setas ou digitando a posição) e diz, em cada rua, se os **prédios vão do 1º ao último ou do último ao 1º** ("Zigue-zague" alterna sozinho). Dentro do prédio: andar de baixo para cima e apartamento crescente; rua fora da lista vai para o fim. O coletor monta a rota de cada pedido (e as paradas do lote) por essa ordem, também sem rede; **pedido já começado continua com a ordem de quando começou**. Vale na demonstração e com o servidor (migração 019) |
| v91 | Baixa do estoque na separação | **com o servidor, o item confirmado pelo separador tira o saldo do endereço** quando a ação chega da fila (o coletor não espera a rede). Sai do endereço do **ID lido no QR** (na base há códigos repetidos, ex.: o mesmo código num picking e num aéreo); sem o ID, do endereço com saldo, o picking na frente. O **produto solto sai primeiro**, depois de dentro do volume. Separou mais do que o sistema tinha: o saldo para em zero e nasce uma **divergência de saldo** (a tela entra com o Abastecimento). Reenvio não baixa duas vezes. **"Separar novamente" e "Conferir novamente" saíram** (refazer é com o gestor). O separador confere o QR pela **lista enxuta de endereços** do servidor (mais leve e com os endereços novos). Migração 020 |
| v92 | todas | **identidade visual Doteo, tema "Papel"** (o mesmo do app de vendas; mockup nas telas reais aprovado em 11/12/2026 com "pode implementar"): só aparência, sem mudar fluxo, posição, texto nem tecla. Fundo branco, cartões sem borda com sombra leve, cantos de 12 px (10 px nos menores), campos e áreas internas em creme, letra e ação em **tinta** (`#12161f`); o **coral** (`#ff5b3a`) é a assinatura e aparece pouco (barra de progresso, anel do endereço a ler, ícones do menu, chip do setor). No painel escuro do posto de conferência, o **Finalizar conferência (F10)** fica em coral (tinta sobre tinta sumiria). O **vermelho forte continua só para erro e problema** (faixa de erro do coletor, bipe errado, sem rota, fora do horário...). **Logo e nome**: ícone "d." da Doteo (app, navegador), a palavra "doteo." com "Beach Bike Atacado" embaixo no lugar da logo Beach Bike; o app passa a se chamar **Doteo WMS** (nome no celular e abas do navegador). Não mudaram: verde, laranja, amarelo da Observação e do aguardando, cores das rotas, do lote e dos tipos de endereço, cores dos separadores, e tudo o que vai para papel (etiqueta de volume com a logo Beach Bike, etiqueta de recebimento e etiqueta da Argox) |
| v93 | Abastecimento e inventário rotativo (servidor) | **com o servidor, o Abastecimento e o Inventário passam a valer de verdade** (plano aprovado com o analista de estoque em 11/12/2026). **Mínimo e máximo** de cada produto no picking pela capacidade física: digitado na lista da **Gestão de Estoque › Movimentação › Mínimo e máximo** ou pela **planilha** (botões **Baixar planilha** e **Importar planilha**: confere antes e mostra o erro de cada linha; grava só as válidas). Quando o saldo do picking chega no mínimo (separação, transferência, ajuste do inventário ou ao salvar o mínimo), **a tarefa de abastecimento nasce sozinha**, com as origens no aéreo (menor saldo primeiro, depois o mais perto). A **tarefa é livre**: qualquer estoquista pega; o coletor lê a lista **com Wi-Fi**, e cada passo vai pela fila (não espera a rede); se outro coletor já retirou aquela origem, o servidor recusa e o coletor avisa. Palete no aéreo: o produto sai solto primeiro, depois de dentro do volume, **sem bipar o volume**. **Divergências de saldo** (v91): **Inventário rotativo** ou **Encerrar**. **Inventário rotativo** no servidor: o gestor escolhe produto + endereço, a contagem no coletor é **cega** (as quantidades ficam no aparelho até o FINALIZAR, que vai pela fila; até o envio o endereço fica "aguardando envio"), aprova/rejeita, finaliza e sincroniza (todos os ajustes de uma vez). Com servidor, **só o rotativo**; o inventário completo (por rua) fica para depois da virada. **No PC do servidor: `npm run migrar` antes de reiniciar** |
| v94 | Cadastro no servidor e seta na etiqueta | **com o servidor, todo o coletor do estoquista vale de verdade.** A **Consulta** (antes "Consulta de produto") tem três botões, **Produto, Endereço e Volume**: por produto mostra onde ele está (o picking padrão primeiro, com mínimo/máximo e o aviso de abastecimento pendente), o solto e o que está dentro de cada volume; por endereço, o que tem solto, os volumes com o conteúdo e os produtos padrão; por volume, onde está, o que tem dentro e a nota de origem. Ler o QR de um endereço ou a etiqueta de um volume troca o botão sozinho. **Cadastro de embalagem** e **Endereçar produto** gravam no servidor (com Wi-Fi, na hora). Na **Gestão de Estoque**, as abas **Endereços**, **Produtos** e **Endereçamento** leem e gravam no servidor, e a gaveta do produto ganhou **Onde está**. **Etiqueta do endereço com seta** (↓ ↑ ← →, decisão de 11/12/2026): escolhida no **Imprimir QR** e gravada no endereço, para a reimpressão sair igual. Corrigido: salvar embalagem no coletor deixava a janela aberta. **No PC do servidor: `npm run migrar` antes de reiniciar** |
| v95 | Integração com o Sankhya (servidor) | **com o servidor e a credencial no `server/.env`, o que nasce no Sankhya entra no WMS em segundos** (plano aprovado em 11/12/2026). Nova aba **Gestão de Estoque › Integração**: Ligar (guarda o marco: só entra o que nascer depois), Desligar, **Sincronizar agora**, o último ciclo, a fila de gravações no Sankhya e o histórico. Entram: **pedidos de venda** liberados (`PV-<NUNOTA>`; todos os itens menos os kits; cliente com endereço por extenso, vendedor, observação, aguardando, DTNEG/DTMOV e a rota do parceiro no Sankhya), **acréscimos** (TOP 1314; etiqueta "ACRÉSCIMO de PV-…" no cartão), **remessas de produção** (as notas 1224 juntam na remessa 1231, `RP-<número>`; "OP" saiu das telas), **notas de compra** (1301 e 1246 com data de recebimento) e **notas de produção** (1901, só a bike pronta; "PROD <número>" na Entrada). Pedido que mudou no Sankhya antes de começar é atualizado sozinho; depois de começado, ganha o alerta "MUDOU NO SANKHYA" e o aviso na gaveta. O WMS grava no Sankhya `AD_DOTEO_IMPORTADO`, a data/hora e a situação inicial, por uma fila que tenta de novo se o Sankhya recusar. **Lixeira** na nota de entrada (gestor de estoque, só sem conferência): exclui e importa de novo. A gaveta do pedido mostra NUNOTA, TOP, datas, endereço do cliente e vendedor. Detalhes em `server/LEIA-ME.md` › Integração com o Sankhya |
| v96 | Equipe: cadastro de usuários | **com o servidor, o gestor cadastra quem usa o WMS** (aprovado em 12/12/2026). No menu do usuário da Gestão de Expedição, **Equipe**: nome, usuário, PIN de 4 a 6 números (o gestor define ou troca, mas não vê), tipo e o **setor padrão** de separador e conferente; desativar em vez de apagar. A Gestão de Estoque cadastra só os estoquistas. Já vêm os 12 separadores e os 6 conferentes da demonstração, **sem PIN** (cada um entra depois que o gestor definir). **O aparelho decide a operação:** no **coletor**, separador e conferente **separam**; no **computador do posto**, os dois **conferem**. Cada um entra direto no seu setor padrão e troca Expedição/Montagem pelo perfil, como antes. A Gestão mostra cada pessoa na coluna em que está agora (marca "conferente" ou "separador" para quem está fora do seu tipo). **No PC do servidor: `npm run migrar` antes de reiniciar** |
| v97 | Nova tela de login | **sem o acesso rápido de demonstração** (aprovado em 14/12/2026): cada pessoa digita o usuário e o PIN. **No coletor**, a tela limpa (logo, Usuário, PIN, Entrar) com um rodapé que diz que é um coletor, se o servidor responde (bolinha verde "Servidor conectado" ou laranja "Sem conexão com o servidor"; "Demonstração" no GitHub Pages) e a versão. **No computador** (tela larga), painel escuro da marca à esquerda, com o mesmo aviso do servidor, e o formulário "Entrar" à direita. Na demonstração, os PINs continuam em `js/sessao.js` |
| v98 | Consulta na aba Produtos | **a Gestão de Estoque consulta como o estoquista** (aprovado em 14/12/2026): na aba **Produtos**, os modos **Produto**, **Endereço** e **Volume**. Produto: a busca filtra a lista como antes, e Enter com código de barras abre o produto. Endereço (código ou ID) e Volume (etiqueta): Enter abre a gaveta com o que o coletor mostra (solto, volumes, produtos padrão e saldo; onde está o volume, o que tem dentro e a nota). O código do endereço e a etiqueta do volume trocam o modo sozinhos, e dá para ir de um para o outro pelos links da gaveta (também no "Onde está" do produto). Só consulta, não movimenta |
| v99 | Ajustes de layout das Gestões | (aprovado em 14/12/2026) **Gestão de Estoque:** o menu passa a ter duas linhas: na primeira, a marca, "Gestão de Estoque" e o usuário; na segunda, as abas com a largura inteira. Assim as abas nunca passam por cima do botão do usuário. **Gestão de Expedição e de Montagem:** sai o aviso "Com o servidor · arraste para a fila…" ao lado dos indicadores, e os indicadores (caixa de entrada, sem rota, em separação…) usam a linha inteira |
| v100 | Ícones do menu do Estoque | os ícones das abas da Gestão de Estoque voltam em qualquer largura (com o menu em linha própria, há espaço; em telas até 1600 px, ícone e espaços um pouco menores para caber em 1366 px) |
| v101 | Editar endereço | na Gestão de Estoque › Endereços, o gestor de estoque corrige a máscara (rua, prédio, andar, apto) e o tipo (picking ↔ aéreo) sem mudar o ID nem o QR; picking com produto, mínimo/máximo ou tarefa não vira aéreo; os pedidos em separação passam para o código novo e o coletor aceita o código anterior |
| v102 | Número sem prefixo | as telas e a etiqueta de volume mostram só o número do pedido (10423 em vez de PV-10423, também para RP- e OP-); o id interno, o banco, o QR da etiqueta e o Sankhya não mudam; a busca e a leitura aceitam o número com ou sem prefixo |
| v103 | Etiqueta do acréscimo | a etiqueta de volume do acréscimo mostra grande o número do pedido original e a faixa "ACRÉSCIMO 1 · nº 10431", com numeração de volumes própria (VOL 1/2) e o QR do próprio acréscimo; no embarque o acréscimo entra no cartão do original (um documento só), com os volumes num grupo separado; a fila do posto e o quadro da conferência dizem de qual pedido ele é |
| v104 | Romaneio do embarque (demonstração) | o embarque deixa de receber a carga pronta do Sankhya: na Gestão › Embarque o coordenador monta o ROMANEIO ("+ Novo romaneio": rota e pedido ou NF bipados na ordem de entrega; só entra pedido faturado; o acréscimo vai junto do original), arrasta para a coluna de um operador de embarque, o operador carrega no coletor (pode ser parcial) e o coordenador fecha com motorista, veículo, Km inicial e horário de saída (com o servidor, isso vira a Ordem de carga do Sankhya); a última coluna mostra os fechados e embarcados hoje. Usuário novo de RETIRADAS (perfil "ret"): abre só os pedidos aguardando e marca "Retirado" |
| v105 | Romaneio do embarque no servidor | com o servidor, a aba Embarque da Gestão, o coletor do embarque e a tela de Retiradas passam a ser de verdade: o integrador vê quais pedidos conferidos já faturaram no Sankhya; o coordenador monta, entrega e fecha o romaneio (motoristas e veículos do Sankhya); o coletor carrega com uma fila no aparelho (não espera a rede); a Ordem de carga no Sankhya fica atrás da chave SANKHYA_ORDEM_DE_CARGA (desligada). Correções: a trava de perfil da gestao.html (v104), quatro arquivos fora do cache offline e uma conexão de tempo real só por tela |
| v106 | Busca da Gestão leva ao encontrado | ao digitar na busca do topo, cada coluna rola até o primeiro card encontrado e o quadro rola até a primeira coluna com resultado; o encontrado ganha um contorno; Enter vai para o próximo (Shift+Enter, o anterior) e o campo mostra "2/5". Vale para todas as abas, com e sem servidor |
| v107 | Inventário: vale a última contagem | o gestor pode finalizar com item ainda pedindo C2/C3: vale a última contagem feita. Ao sincronizar, toda divergência é ajustada (saíram Aprovar/Rejeitar); zero ajuste só quando tudo bate; item sem contagem mantém o saldo; contagem 0 zera. O painel mostra em cada item o que vai acontecer ("Finalizando, vale a C2: 377 → 374") e os avisos de Finalizar e Sincronizar dizem quantos saldos mudam. Próximo: o ajuste vai ao Sankhya (TOP a definir pelo user) |
| v108 | Volta ao Sankhya (entrega 1) | o WMS grava no Sankhya a etapa de cada pedido (AD_DOTEO_SITUACAO: SEPARANDO, SEPARADO, CONFERIND, CONFERIDO, CANCELADO, EMBARQUE, EMBARCADO), os volumes (QTDVOL e o bloco [WMS] na observação, sem apagar o texto do vendedor) e o corte de cada linha (QTDCONFERIDA), na ordem de cada documento. Só com SANKHYA_VOLTA=ligada (desligada por padrão; primeiro teste acompanhado). A Ordem de carga vai no documento que inclui o financeiro: a nota, ou o próprio pedido na 1229; no romaneio, o pedido aparece com a NF, e na 1229 só o número do pedido |
| v109 | Filtros da caixa de entrada no servidor | na Gestão (modo servidor), a caixa de entrada da Separação e a da Conferência voltam a ter os filtros da demonstração (Sem rota só na Separação, Fora do horário, Hoje, Aguardando) e ganham um chip por rota, como no Faturamento (cor e contagem). Fora do horário e Hoje vêm da regra da rota pela hora de chegada; o servidor ainda não guarda a data de embarque escolhida pelo coordenador. Regra pura em `compartilhado/regras/filtros-da-caixa.js`. Montagem não muda |
| v110 | Faturamento no servidor (entrega 2) | a aba Faturamento da Gestão passa a usar o servidor: Conferidos (com os filtros por rota) e uma coluna por faturista, lidas do grupo 5-FATURAMENTO do Sankhya. Arrastar libera (no Sankhya: AD_DOTEO_LIBFAT, AD_DOTEO_FATURISTA, AD_DOTEO_ORDEMFAT, AD_DOTEO_DHLIBFAT e situação LIBFAT, só com SANKHYA_VOLTA=ligada); a ordem da fila é a prioridade; de volta para a caixa desfaz. O acréscimo fatura junto com o original (o original espera, AGACRESC). Sai da aba quando o Sankhya tem a nota. Sem "Faturando agora" (o WMS não sabe quando ela começa) |

## Estrutura

```
compartilhado/regras/    regras de negócio puras (sem tela, sem armazenamento)
  rotas.js               horário de corte e data de embarque de cada rota
  volumes.js             observação dos volumes e texto [WMS] enviado ao Sankhya
  etiqueta-volume.js     conteúdo do QR da etiqueta e leitura no embarque
  produtos.js            busca por EAN/SKU, ordem de separação pelo endereço e conferência por checkout (bipe por unidade) ou granel
  enderecos.js           endereço numérico da prateleira (R3001-P7-A100-AP101), cadastro um a um e em lote, desativar/reativar, endereço padrão
  embalagens.js          embalagens e código de barras único, busca de produto, importação do ERP
  etiqueta-produto.js    etiqueta de produto com QR: rolo 90 × 20 mm, 3 por linha
  recebimento.js         recebimento: status da nota, conferência (soma, bloqueia acima da nota), volumes, armazenamento da doca
  movimentacao.js        mínimo/máximo, origens do abastecimento (menor saldo, mais perto), passos da tarefa, transferência
  inventario.js          contagens C1 a C5, situação do item e do endereço, decisão, sincronização atômica
  separacao.js           doca de expedição, lote (2 a 6 pedidos numa viagem, caixas A–F), pedido dividido entre separadores (2 a 4 partes)
  ocorrencias.js         corte de item e cancelamento do pedido (o que diminui, o que volta pela doca de devolução, o que bloqueia)

js/
  sessao.js              login de demonstração e sessão guardada no aparelho
  demo-dados.js          equipe, catálogo, endereços e pedidos de demonstração
  demo-catalogo.js       produtos mais vendidos (gerado por ferramentas/gerar-dados-demo.py)
  demo-estoque-real.js   endereços, produtos e saldos reais do WMS (gerado por ferramentas/gerar-estoque-real.py)
  demo-clientes.js       clientes do ranking, com cidade, rota e vendedor (gerado pelo mesmo script)
  dados/separacao.js     camada de dados da Separação (único lugar que sabe onde os pedidos ficam)
  dados/conferencia.js   camada de dados da Conferência (e os pedidos que chegam da Separação)
  dados/estoque.js       camada de dados do Estoque: endereços, produtos, embalagens, endereço padrão e saldos
  dados/recebimento.js   camada de dados do Recebimento: notas, conferências, volumes, armazenamento, notas do ERP
  dados/movimentacao.js  camada de dados da Movimentação: tarefas de abastecimento, limites, transferência, baixa da separação
  dados/transferencia.js a Transferência do coletor com o servidor (v85): lê a origem no servidor (Wi-Fi) e confirma pela fila
  dados/inventario.js    camada de dados do Inventário: criar, incluir, finalizar contagem, decidir, finalizar e sincronizar; divergências de saldo
  dados/ocorrencias.js   corte e cancelamento do pedido: mexe na Separação, na Conferência e no Embarque ao mesmo tempo, com histórico
  dados/embarque.js      consulta às cargas do Embarque (pedido em carregamento) e retirada de pedido cancelado
  qr.js                  desenho do QR Code em SVG
  etiqueta-produto.js    desenho da etiqueta de produto (QR em SVG, linhas de 3)
  etiqueta-recebimento.js   etiqueta do volume do recebimento (80 × 60 mm, QR com o código do volume)
  ui-estoque.js          pedaços de tela do coletor do Estoquista (mensagem, confirmação, cartão do produto)
  util.js                atalhos de tela: $, $$ e esc
  ui-coletor.js          aviso, bipe, troca de tela, sheets e câmera do app do coletor

index.html + app.js      app do coletor: login e Separação (pedido, lote "Separar vários", parte de pedido dividido, leitura da doca)
embarque.js              Embarque (também no app do coletor)
conferencia.html + .js   Conferência (notebook com leitor)
etiqueta.js              desenho e impressão da etiqueta de volume
gestao.html, montagem.html + gestao.js   painéis de Gestão (ainda com simulador próprio): lotes, divisão de pedido e doca
estoque.html + .js       coletor do Estoquista: consulta de produto, embalagem, endereçar produto
estoque-recepcao.js      coletor do Estoquista, Recepção: conferência, armazenamento e consulta de recebimentos
gestao-estoque.html + .js   Gestão de Estoque (WEB): endereços, produtos/embalagens, endereçamento
gestao-entrada.js        Gestão de Estoque (WEB), aba Entrada: notas, detalhe, volumes, cancelar pendente
estoque-movimentacao.js  coletor do Estoquista, Movimentação: abastecimento (aéreo → picking) e transferência
gestao-movimentacao.js   Gestão de Estoque (WEB), aba Movimentação: tarefas de abastecimento e mínimo/máximo do picking
estoque-inventario.js    coletor do Estoquista, Auditoria: contagem do inventário (endereço → produto → quantidade → INCLUIR)
gestao-inventario.js     Gestão de Estoque (WEB), aba Inventário: criar, acompanhar, aprovar divergências, finalizar, sincronizar, histórico
gestao-ocorrencias.js    Gestão de Expedição (WEB), aba Ocorrências: corte de item e cancelamento do pedido, com motivo e referência do Sankhya
sw.js                    service worker: guarda os arquivos para abrir sem rede
teste-leitor.html        página de diagnóstico do leitor do coletor (fora dos menus) — ver "Configurar o coletor"

server/                  servidor (Fase 0): API Fastify + PostgreSQL em SQL puro — ver server/LEIA-ME.md

testes/                  testes automatizados das regras e dados (rodam no Node, sem instalar nada)
e2e/                     testes de ponta a ponta: abrem as telas num navegador automático e conferem se uma tela
                         enxerga o que a outra fez (separação → estoque → conferência → embarque, estoque, perfis)
```

## Ordem sugerida para ler o código

1. **`compartilhado/regras/`** e o teste de cada arquivo em `testes/`. Cada teste mostra, com exemplos, o que a regra faz.
2. **`js/dados/separacao.js`** e **`js/dados/conferencia.js`**: por onde os dados entram e saem. É aqui que a Fase 1 (offline com fila de sincronização) vai mexer.
3. **`js/sessao.js`** e **`js/demo-dados.js`**.
4. As telas: **`app.js`** (Separação), **`conferencia.js`** e **`embarque.js`**. O topo de cada uma lista o que ela importa.

## Rodar os testes

Precisa só do Node (versão 22 ou mais nova):

```bash
npm test
```

Testes de ponta a ponta (navegador automático, Playwright). Na primeira vez, instalar:

```bash
npm install
```

```bash
npx playwright install chromium
```

Depois, para rodar (uns 3 minutos; o próprio teste sobe um servidor na porta 5175):

```bash
npm run e2e
```

## Configurar o coletor (Chainway C6000)

O app do coletor coloca o foco sozinho no campo de bipe **sem abrir o teclado da tela** (para não cobrir a tela pequena).
Para o código lido chegar ao campo assim, o leitor precisa "apertar as teclas" — e não escrever pelo teclado do sistema.
Configuração validada em 17/11/2026 (Chainway C6000, Android 10, tela de 4"):

| Onde | Opção | Valor |
|---|---|---|
| app **keyboardemulator** → aba Function | Enable Scanner | ligado · Barcode2D marcado (KeyCode 139) |
| keyboardemulator → **AppSettings** → Process mode | modo de saída | **Keyboard input** (o padrão "Scan content on cursor" NÃO funciona com o foco sem teclado) |
| AppSettings → End mark | fim do código | **Enter** |
| AppSettings → Prefix / Suffix | | vazios |
| AppSettings → Data Format | | default |
| teclado físico | modo | **números**: tecla **Num** até o ícone da barra de status mostrar **"1"** (não "Fn") |

Por que cada detalhe importa:
- **Process mode em "Scan content on cursor"**: o leitor apita, mas o código não entra no campo.
- **Teclado travado em "Fn"**: os números 1 a 6 do código viram F1…F6 (o F1 abre a "Ajuda do Google Chrome").
  O app avisa "TECLADO NO MODO Fn · aperte Num…" e descarta o bipe incompleto; o separador aperta **Num** e bipa de novo.
- O gatilho **SCAN** envia **F9** (KeyCode 139) antes de cada código: é normal, o app ignora.
- O app **não usa teclas F** no coletor (falta e lista de itens são por toque); **Enter** confirma.
- Para digitar (ex.: ID do endereço), basta **tocar no campo**: aí o teclado da tela sobe.

**Coletor novo, ou depois de um reset de fábrica:** aplicar a tabela acima e conferir em
`/teste-leitor.html` (ex.: https://demo.doteo.com.br/teste-leitor.html): tocar em **"Focar sozinho"** do campo 1 e bipar
uma etiqueta de volume — o quadro fica verde com o código inteiro (`PV-…|1/1|CLIENTE|CIDADE-UF`) e o teclado da tela não sobe.
A lista "O que chegou" mostra as teclas que o coletor enviou, para diagnosticar outro modelo.

## Rodar o app no computador

Qualquer servidor de arquivos estáticos na pasta do projeto, por exemplo:

```bash
python -m http.server 5174
```

e abrir http://localhost:5174.

## Publicar uma versão nova

Subir o número da versão (`?v=N`) em todos os `.html`, e `CACHE` / `V` no `sw.js`. Arquivo novo entra na lista `ASSETS` do `sw.js`.
