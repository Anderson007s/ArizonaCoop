# Multiplayer do Arizona Sunshine Remake

Cada sala comporta de dois a quatro jogadores, contando o anfitrião. Escolha **Arizona Sunshine**, **Dead Man** ou **The Damned** no seletor do mod. Qualquer fase disponível na instalação pode ser selecionada. **Continuar** usa o último save da campanha ou DLC selecionada no aparelho do anfitrião. Para uma nova partida, escolha a fase e uma das quatro dificuldades. Os convidados recebem a fase escolhida quando o servidor inicia.

Para jogar Horda, selecione **Modo Horda**, escolha um mapa e abra a sala. Os convidados entram com o mesmo tipo de código usado na campanha. Quando todos estiverem no lobby, o anfitrião seleciona **Iniciar Horda**. Atualize o mod em todos os aparelhos da sala.

## Quest com Quest

1. Instale o mod uma vez em cada Quest seguindo o [guia de instalação](README.md#instalação-no-quest). O mod abre junto com o jogo.
2. No Quest anfitrião, abra **Iniciar → Campanha** e selecione **Multiplayer mod** no painel à direita. Troque a campanha ou DLC no botão com o nome do conteúdo. Escolha **Continuar** ou uma fase e a dificuldade. Em seguida, escolha o endereço de rede e selecione **Abrir sala**. Use o laser e o gatilho ou navegue com o analógico e confirme com **A**.
3. No outro Quest, selecione **Entrar em uma sala**. Digite os 16 dígitos do código apontando o controle e apertando o gatilho nas teclas do painel e selecione **Entrar**.
4. Quando todos os convidados estiverem na sala, o anfitrião seleciona **Iniciar campanha**. A sala pode começar com um, dois ou três convidados. Todos carregam a fase assim que o servidor estiver pronto.

## PC com Quest

No Windows, execute `pc/Jogar.ps1 -Game <pasta-do-jogo>`. Na janela do jogo, pressione **F8**. Use o mouse para clicar ou navegue com **Tab**, **Shift+Tab** e **↑/↓**. Pressione **Enter** para selecionar e **Esc** para fechar. Para hospedar, escolha o endereço de rede e selecione **Multiplayer mod**. Escolha a fase e a dificuldade ou **Continuar**, que usa a dificuldade do save. Compartilhe o código com o Quest. Quando todos os convidados estiverem na sala, clique em **Iniciar campanha**.

Para entrar no PC em uma sala criada no Quest, abra **Multiplayer mod** com **F8**, digite o código e clique em **Entrar na sala**. Também é possível iniciar pelo PowerShell com `pc/Jogar.ps1 -Game <pasta-do-jogo> -Codigo <código>`. O Quest anfitrião inicia a campanha. Se o PC precisar reiniciar depois que o Quest já iniciou a fase, use `Jogar.ps1 -QuestIP <IPv4-do-Quest> -RetomarPartida` enquanto a partida da Fase 1 continuar aberta. Atualize o mod em todos os aparelhos para outras fases, DLCs e grupos com mais de dois jogadores.

## Jogar online em duas redes com Tailscale

Use duas conexões de internet independentes. Por exemplo, deixe o PC na internet de casa e conecte o Quest ao Wi-Fi da casa de um amigo ou ao ponto de acesso 4G/5G do celular. Qualquer um dos aparelhos pode hospedar.

### 1. Preparar os aparelhos

1. Atualize o ArizonaCoop nos dois aparelhos. Para jogar juntos, os jogos também precisam usar a mesma versão do protocolo de rede. Confira `Networkversion` no log do Unity quando houver dúvida.
2. No PC, instale o Tailscale para Windows, entre na sua conta e mantenha o cliente conectado ao jogar. [Instalação no Windows](https://tailscale.com/docs/install/windows)
3. No Quest, use o cliente Android do Tailscale ou a opção **Tailscale experimental** do mod. Se usar o cliente Android, conecte-o antes de abrir o Arizona Sunshine. Se usar a versão experimental, siga a seção [Tailscale integrado no Quest](#tailscale-integrado-no-quest-experimental). [Instalação no Android](https://tailscale.com/docs/install/android)
4. Coloque os aparelhos na mesma rede do Tailscale (*tailnet*) ou compartilhe o aparelho do anfitrião com a conta do convidado. Para compartilhar, abra **Máquinas** no painel do Tailscale, selecione o aparelho anfitrião e use **Compartilhar**. O convidado aceita o convite com a conta que está usando no Tailscale. Faça isso uma vez por convidado. [Compartilhamento de dispositivos](https://tailscale.com/docs/features/sharing)

### 2. Criar a sala e jogar

1. **Anfitrião no Quest.** Abra o painel do mod, escolha **Multiplayer mod** para campanha ou **Modo Horda**, e selecione a fase ou o mapa. Em **Endereço da sala**, selecione o IPv4 do Tailscale do Quest, que começa com `100.`, e escolha **Abrir sala**.
2. **Anfitrião no PC.** Pressione **F8**, clique em **Endereço** até aparecer o IPv4 do Tailscale do PC, que começa com `100.`, e selecione **Multiplayer mod** ou **Modo Horda**. Escolha a fase ou o mapa para abrir a sala.
3. O anfitrião envia o **código de 16 dígitos** do lobby. No PC convidado, abra **F8**, digite o código e selecione **Entrar na sala**. No Quest convidado, use **Entrar em uma sala** e confirme o código no teclado do painel.
4. Quando todos aparecerem no lobby, o anfitrião seleciona **Iniciar campanha** ou **Iniciar Horda**. Mantenham o Tailscale conectado durante a partida.

### Se a conexão falhar

- **O anfitrião não aparece no Tailscale.** Confira se ambos estão conectados e se o convidado aceitou o compartilhamento com a conta que está ativa no aparelho. No PC, use `tailscale status` para conferir se o anfitrião aparece.
- **O código não conecta.** Confira se a sala continua aberta e foi criada com o endereço `100.x.x.x` do anfitrião. No PC, rode `tailscale ping IP_DO_ANFITRIAO` para verificar o caminho. O Tailscale pode usar conexão direta ou encaminhar o tráfego por um relay DERP. [Tipos de conexão no Tailscale](https://tailscale.com/docs/reference/connection-types)
- **A rede tem regras de acesso próprias.** Permita ao convidado alcançar o anfitrião na **TCP 12371** para o lobby e, por padrão, nas portas **TCP e UDP 12370** para a partida. Se o PC hospedar, confira também o Firewall do Windows. Essas portas são usadas dentro da rede Tailscale.
- **O convidado precisa atualizar o mod.** Atualize o ArizonaCoop nos aparelhos. Se o lobby funcionar mas o jogo exibir **O anfitrião nos recusou**, confira os logs. A mensagem `Invalid network version` indica versões de rede diferentes entre os jogos. No teste com o PC em `1.1.0` e o Quest em `1.2.0`, o PC recebeu o mapa da Horda, mas o Quest recusou a entrada na partida.

## Tailscale integrado no Quest (experimental)

No Quest com a edição experimental instalada, abra **Tailscale experimental → Abrir login** e entre na conta do Tailscale no navegador. Aprove o dispositivo `arizona-quest` no painel do Tailscale se a rede pedir. Volte ao jogo e aguarde **Conectado** com o IP `100.x.x.x`. Use esse endereço para hospedar.

Se o convidado usa outra rede Tailscale, o botão **Convidar amigo** do lobby abre a página **Máquinas** no navegador. Compartilhe `arizona-quest` e, depois que o convidado aceitar, envie o código da sala. [Compartilhamento de dispositivos](https://tailscale.com/docs/features/sharing)

Para incluir o Tailscale integrado, compile o executável Android ARM64 com Go e o Clang do NDK. Aponte `CC` para o compilador `aarch64-linux-android29-clang` do NDK e execute, a partir da raiz do repositório:

```sh
cd experimental/tailscale
GOOS=android GOARCH=arm64 CGO_ENABLED=1 go build -trimpath -buildmode=pie -o /tmp/libaztailscale_helper.so .
cd ../..
python3 quest/installer.py auto --tailscale-helper /tmp/libaztailscale_helper.so
```

O instalador monta e assina o APK usando a cópia do jogo no seu Quest ou o APK original informado com `--original`. Consulte o [guia de instalação](README.md#instalação-no-quest) para os requisitos e a primeira instalação.

Com o Quest no 4G e o PC na internet de casa, o teste confirmou o acesso ao lobby, o envio da fase `01_Base` e a abertura de uma conexão TCP da partida pelo relay do Tailscale. A validação de uma partida completa entre dois jogadores reais em redes diferentes segue pendente.
