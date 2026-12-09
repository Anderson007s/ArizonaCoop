# Multiplayer do Arizona Sunshine Remake

Cada sala comporta de dois a quatro jogadores, contando o anfitrião. Escolha **Arizona Sunshine**, **Dead Man** ou **The Damned** no seletor do mod. Qualquer fase disponível na instalação pode ser selecionada. **Continuar** usa o último save da campanha ou DLC selecionada no aparelho do anfitrião. Para uma nova partida, escolha a fase e uma das quatro dificuldades. Os convidados recebem a fase escolhida quando o servidor inicia.

Para jogar Horda, selecione **Modo Horda**, escolha um mapa e abra a sala. Os convidados entram com o mesmo tipo de código usado na campanha. Quando todos estiverem no lobby, o anfitrião seleciona **Iniciar Horda**. Atualize o mod em todos os aparelhos da sala.

## Quest com Quest

1. Instale o mod uma vez em cada Quest seguindo o [guia de instalação](README.md#instalação-no-quest). O mod abre junto com o jogo.
2. No Quest anfitrião, abra **Iniciar → Campanha** e selecione **Multiplayer mod** no painel à direita. Troque a campanha ou DLC no botão com o nome do conteúdo. Escolha **Continuar** ou uma fase e a dificuldade. Em seguida, escolha o endereço de rede e selecione **Abrir sala**. Use o laser e o gatilho ou navegue com o analógico e confirme com **A**.
3. No outro Quest, selecione **Entrar em uma sala**. Digite os 16 dígitos do código apontando o controle e apertando o gatilho nas teclas do painel e selecione **Entrar**.
4. Quando todos os convidados estiverem na sala, o anfitrião seleciona **Iniciar campanha**. A sala pode começar com um, dois ou três convidados. Todos carregam a fase assim que o servidor estiver pronto.

## PC com Quest

No Windows, execute `pc/Jogar.ps1 -Game <pasta-do-jogo>`. Na janela do jogo, pressione **F8**, escolha o endereço de rede e clique em **Multiplayer mod**. Escolha a fase e a dificuldade ou **Continuar**, que usa a dificuldade do save. Compartilhe o código com o Quest. Quando todos os convidados estiverem na sala, clique em **Iniciar campanha**.

Para entrar no PC em uma sala criada no Quest, abra **Multiplayer mod** com **F8**, digite o código e clique em **Entrar na sala**. Também é possível iniciar pelo PowerShell com `pc/Jogar.ps1 -Game <pasta-do-jogo> -Codigo <código>`. O Quest anfitrião inicia a campanha. Se o PC precisar reiniciar depois que o Quest já iniciou a fase, use `Jogar.ps1 -QuestIP <IPv4-do-Quest> -RetomarPartida` enquanto a partida da Fase 1 continuar aberta. Atualize o mod em todos os aparelhos para outras fases, DLCs e grupos com mais de dois jogadores.

## Redes diferentes

Conecte os dois aparelhos à mesma rede Tailscale e escolha o endereço `100.x.x.x` ao criar a sala. No Quest, use o aplicativo Android do Tailscale. Se o endereço Tailscale do Quest não aparecer, confira se o Tailscale está conectado antes de abrir o jogo. Na mesma LAN, escolha o IPv4 local do anfitrião. [Instalação do Tailscale no Android](https://tailscale.com/docs/install/android)

O lobby usa TCP 12371. A campanha usa TCP e UDP 12370 por padrão. Para redes diferentes, permita essas portas pela política do Tailscale e, se o anfitrião for Windows, pelo firewall do PC. O Tailscale pode encaminhar o tráfego por relay quando a conexão direta entre as redes falhar. [Conexões do Tailscale](https://tailscale.com/docs/reference/connection-types)

`pc/Build.ps1 -Game <pasta-do-jogo>` compila e instala o plugin do PC.

## Tailscale integrado no Quest (experimental)

O APK experimental inclui o Tailscale como um processo separado no Quest. Abra **Tailscale experimental → Abrir login** para cadastrar o aparelho `arizona-quest` no navegador. Quando o painel mostrar **Conectado**, use o endereço `100.x.x.x` ao criar a sala. O PC entra pelo código com o cliente Tailscale do Windows conectado.

Para contas em redes Tailscale diferentes, abra **Convidar amigo** no lobby do Quest. No painel **Máquinas** do navegador, compartilhe `arizona-quest` com o convidado. Ele aceita o convite com a própria conta e entra pelo código de 16 dígitos. [Compartilhamento de dispositivos no Tailscale](https://tailscale.com/docs/features/sharing)

Para montar o APK experimental, compile o executável PIE para Android ARM64 com Go e o Clang do NDK. Defina `CC` como o caminho do compilador `aarch64-linux-android29-clang` do NDK.

```sh
cd experimental/tailscale
GOOS=android GOARCH=arm64 CGO_ENABLED=1 go build -trimpath -buildmode=pie -o /tmp/libaztailscale_helper.so .
cd ../..
python3 quest/installer.py build jogo-original.apk ArizonaCoop-Quest-Tailscale.apk \
  --tailscale-helper /tmp/libaztailscale_helper.so
```

No teste com o Quest no 4G e o PC na rede de casa, um convidado de teste entrou pelo relay de São Paulo, recebeu `01_Base` e abriu a conexão TCP da partida. O cliente real do PC também entrou na sala e recebeu o início da campanha. Nessa tentativa o Quest fechou durante a coleta de memória do Unity na troca de fase. A versão seguinte moveu o Tailscale para um processo separado, foi instalada no Quest por USB e o processo chegou ao login no teste isolado. Falta repetir a partida com dois jogadores reais nessa versão. Para o próximo teste, abra o Steam antes do jogo no PC e mantenha o Quest no 4G com o USB conectado para acompanhar os logs.
