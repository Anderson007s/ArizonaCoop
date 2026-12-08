# ArizonaCoop

Mod cooperativo para **Arizona Sunshine Remake** no Meta Quest e no PC. O menu inclui as 18 fases da campanha, de **Dead Man** e de **The Damned**, opções de dificuldade, **Continuar** e salas para até quatro jogadores.

A edição Quest deste repositório é compatível com a versão **1.2676.85461** do jogo, Android ARM64, em APK único. O instalador verifica a compilação antes de gerar o arquivo. Use a sua própria cópia do jogo. O repositório distribui o código do mod e o instalador. O APK é montado no seu computador.

## Instalação no Quest

Você precisa de Python 3.10+, JDK 17+, Android SDK Platform-Tools, Android SDK Command-line Tools (latest), uma plataforma Android 32 ou mais recente e Build-Tools 35 ou mais recente. O instalador procura o SDK nos locais padrão e em `ANDROID_HOME`. Se necessário, passe `--sdk "caminho do SDK"` antes do comando. [Android Studio e SDK](https://developer.android.com/studio) · [Modo desenvolvedor e depuração USB no Quest](https://developers.meta.com/vr/documentation/android-apps/enable-developer-mode/)

Baixe e extraia o código do repositório. Conecte o Quest por USB e autorize a depuração no visor. No Windows, abra `Instalar-no-Quest.cmd`. Você também pode abrir um terminal na pasta extraída e rodar o comando abaixo. No Linux ou macOS, troque `py -3` por `python3`.

```powershell
py -3 quest/installer.py auto
```

O instalador extrai e verifica o APK original, guarda uma cópia no seu perfil, monta a versão com o mod e instala pelo ADB. Se você já guardou o APK original, informe `auto --original jogo-original.apk`. O instalador baixa e verifica o Frida Gadget 16.7.13. Em um computador sem internet, passe o arquivo oficial `.so.xz` com `--gadget`. [Frida Gadget](https://frida.re/docs/gadget/) · [Download oficial 16.7.13](https://github.com/frida/frida/releases/tag/16.7.13)

### Primeira instalação e saves

O Android exige a mesma assinatura para atualizar um aplicativo instalado. Na primeira instalação, o APK com mod tem uma assinatura diferente da versão da loja. O instalador confere se o jogo instalado é idêntico ao APK original guardado e pede que você digite `REMOVER` antes de desinstalá-lo. A desinstalação pode apagar os saves locais. Verifique se consegue restaurá-los antes de confirmar. A restauração do backup em nuvem na cópia assinada pelo instalador ainda não foi confirmada. [Assinatura de aplicativos Android](https://developer.android.com/studio/publish/app-signing#considerations) · [Backup em nuvem do Meta Quest](https://www.meta.com/help/quest/399621398228171/)

Quando a instalação terminar, abra **Arizona Sunshine Remake** no Quest pela biblioteca ou em **Fontes desconhecidas**. O mod inicia junto com o jogo e aparece como **Multiplayer mod** no painel à direita. O computador pode ser desconectado após a instalação.

### Atualização do mod

Guarde a pasta `.arizona-coop` no seu perfil. Ela contém a chave local e os APKs originais salvos por dispositivo. Para atualizar, execute o instalador da nova versão no mesmo computador. Usar a mesma chave permite atualizar sem desinstalar sua cópia modificada. Se você estiver usando o APK original de outro local, passe `--original` novamente.

Se houver mais de um dispositivo conectado, use `py -3 quest/installer.py --serial SERIAL auto`, com o serial listado por `adb devices`. Os comandos `extract`, `build` e `install` continuam disponíveis para executar as etapas separadamente.

## Jogar com Quest ou PC

Abra **Multiplayer mod**, escolha a campanha ou DLC e use **Continuar** ou escolha uma fase e a dificuldade. Compartilhe o código da sala. O lobby comporta o anfitrião e até três convidados. [Guia de multiplayer e redes diferentes](MULTIPLAYER.md)

No PC, o plugin usa BepInEx para Unity IL2CPP. Com o jogo já preparado com BepInEx e o SDK .NET instalado, compile a partir dos arquivos locais do jogo.

```powershell
.\pc\Build.ps1 -Game "D:\Jogos\Arizona Sunshine Remake"
.\pc\Jogar.ps1 -Game "D:\Jogos\Arizona Sunshine Remake"
```

Pressione **F8** para abrir o menu do mod no PC.

## Estado dos testes

O teste entre PC e Quest 2 confirmou a entrada dos dois jogadores na campanha. O lobby de quatro vagas recebeu três convidados simulados e enviou a fase selecionada. Ainda falta validar uma partida com quatro pessoas e uma partida Quest com Quest entre redes diferentes.
