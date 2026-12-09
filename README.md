# ArizonaCoop

Mod cooperativo para **Arizona Sunshine Remake** no Meta Quest e no PC. O menu inclui as 18 fases da campanha e dos DLCs **Dead Man** e **The Damned**, os mapas do **Modo Horda** e salas para até quatro jogadores. Na campanha, é possível escolher a dificuldade ou continuar um save.

A edição Quest deste repositório suporta as versões **1.2676.85461** e **1.1.87484** do jogo, Android ARM64, em APK único. O instalador verifica a compilação antes de gerar o arquivo. Use a sua própria cópia do jogo. O repositório distribui o código do mod e o instalador. O APK é montado no seu computador.

## Instalação no Quest

### Windows x64

Baixe e extraia o código do repositório. Conecte o Quest por USB, autorize a depuração no visor e abra `Instalar-no-Quest.cmd`. Na primeira execução, o instalador baixa e configura Python, JDK e o Android SDK em `%LOCALAPPDATA%\ArizonaCoop\ferramentas`, sem precisar de administrador. Quando o Android SDK pedir, leia e aceite as licenças dos componentes para continuar. As ferramentas ficam disponíveis para as próximas execuções do instalador. [Modo desenvolvedor e depuração USB no Quest](https://developers.meta.com/vr/documentation/android-apps/enable-developer-mode/)

Para preparar apenas as ferramentas e instalar o mod mais tarde, rode `Instalar-no-Quest.cmd -SomenteDependencias` no Prompt de Comando. Se houver mais de um Quest conectado, informe `-Serial SERIAL`. Se já tiver o APK original, use `-Original "caminho do APK"`.

### Linux, macOS e instalação manual

Instale Python 3.10+, JDK 17+, Android SDK Platform-Tools, Android SDK Command-line Tools (latest), uma plataforma Android 32 ou mais recente e Build-Tools 35 ou mais recente. O instalador procura o SDK nos locais padrão e em `ANDROID_HOME`. Se necessário, passe `--sdk "caminho do SDK"` antes do comando. [Android Studio e SDK](https://developer.android.com/studio)

```sh
python3 quest/installer.py auto
```

Na instalação manual pelo Windows, use `py -3` no lugar de `python3`.

### O que o instalador faz

O instalador extrai e verifica o APK original, guarda uma cópia no seu perfil, monta a versão com o mod e instala pelo ADB. Se você já guardou o APK original, informe `auto --original jogo-original.apk`. O instalador baixa e verifica o Frida Gadget 16.7.13. Em um computador sem internet, passe o arquivo oficial `.so.xz` com `--gadget`. [Frida Gadget](https://frida.re/docs/gadget/) · [Download oficial 16.7.13](https://github.com/frida/frida/releases/tag/16.7.13)

### Primeira instalação e saves

O Android exige a mesma assinatura para atualizar um aplicativo instalado. Na primeira instalação, o APK com mod tem uma assinatura diferente da versão da loja. O instalador confere se o jogo instalado é idêntico ao APK original guardado e pede que você digite `REMOVER` antes de desinstalá-lo. A desinstalação pode apagar os saves locais. Verifique se consegue restaurá-los antes de confirmar. A restauração do backup em nuvem na cópia assinada pelo instalador ainda não foi confirmada. [Assinatura de aplicativos Android](https://developer.android.com/studio/publish/app-signing#considerations) · [Backup em nuvem do Meta Quest](https://www.meta.com/help/quest/399621398228171/)

O instalador renomeia temporariamente a pasta OBB, quando presente, antes de desinstalar o APK original. Ele restaura o nome da pasta depois de instalar o APK com o mod ou de tentar reinstalar o original em caso de falha.

O instalador guarda uma cópia original para cada versão suportada. Se você indicar um APK original com `versionCode` menor que o do jogo instalado, o instalador informa as duas versões antes de montar o mod.

Quando o terminal mostrar **Instalação concluída**, abra **Arizona Sunshine Remake** no Quest pela biblioteca ou em **Fontes desconhecidas**. O mod inicia junto com o jogo e aparece como **Multiplayer mod** no painel à direita. O computador pode ser desconectado após a instalação.

### Atualização do mod

Guarde a pasta `.arizona-coop` no seu perfil. Ela contém a chave local e os APKs originais salvos por dispositivo. Para atualizar, execute o instalador da nova versão no mesmo computador. Usar a mesma chave permite atualizar sem desinstalar sua cópia modificada. Se você estiver usando o APK original de outro local, passe `--original` novamente.

Se houver mais de um dispositivo conectado, use `py -3 quest/installer.py --serial SERIAL auto`, com o serial listado por `adb devices`. Os comandos `extract`, `build` e `install` continuam disponíveis para executar as etapas separadamente.

## Jogar com Quest ou PC

Abra **Multiplayer mod** para escolher a campanha ou DLC e continuar um save ou selecionar a fase e a dificuldade. Para jogar Horda, selecione **Modo Horda** e escolha um mapa. Compartilhe o código da sala com até três convidados. [Tutorial para jogar online em duas redes com Tailscale](MULTIPLAYER.md#jogar-online-em-duas-redes-com-tailscale)

No PC, o plugin usa BepInEx para Unity IL2CPP. Com o jogo já preparado com BepInEx e o SDK .NET instalado, compile a partir dos arquivos locais do jogo.

```powershell
.\pc\Build.ps1 -Game "D:\Jogos\Arizona Sunshine Remake"
.\pc\Jogar.ps1 -Game "D:\Jogos\Arizona Sunshine Remake"
```

Pressione **F8** para abrir o menu do mod no PC. Clique com o mouse ou navegue com **Tab**, **Shift+Tab** e **↑/↓**. Use **Enter** para selecionar e **Esc** para fechar.

## Estado dos testes

O teste entre PC e Quest 2 confirmou a entrada dos dois jogadores na campanha. O lobby de quatro vagas recebeu três convidados simulados e enviou a fase selecionada. Ainda falta validar uma partida com quatro pessoas e uma partida Quest com Quest entre redes diferentes.

No **Modo Horda**, um Quest 2 com o jogo **1.1.87484** criou a sala e iniciou **Canyon**. Um convidado de teste entrou pelo código, recebeu o mapa e abriu uma conexão TCP com o servidor da partida. Uma partida de Horda com dois jogadores reais segue pendente.
