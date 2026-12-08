# ArizonaCoop

Mod cooperativo para **Arizona Sunshine Remake** no Meta Quest e no PC. O menu inclui as 18 fases da campanha, de **Dead Man** e de **The Damned**, opções de dificuldade, **Continuar** e salas para até quatro jogadores.

A edição Quest deste repositório é compatível com a versão **1.2676.85461** do jogo, Android ARM64, em APK único. O instalador verifica a compilação antes de gerar o arquivo. Use a sua própria cópia do jogo. O repositório distribui o código do mod e o instalador. O APK é montado no seu computador.

## Instalação no Quest

Você precisa de Python 3.10+, JDK 17+, Android SDK Platform-Tools, Android SDK Command-line Tools (latest), uma plataforma Android 32 ou mais recente e Build-Tools 35 ou mais recente. O instalador procura o SDK nos locais padrão e em `ANDROID_HOME`. Se necessário, passe `--sdk "caminho do SDK"` antes do comando. [Android Studio e SDK](https://developer.android.com/studio) · [Modo desenvolvedor e depuração USB no Quest](https://developers.meta.com/vr/documentation/android-apps/enable-developer-mode/)

Baixe o código do repositório, abra um terminal na pasta de extração e conecte o Quest autorizado por USB. No Windows, use `py -3`. No Linux ou macOS, troque por `python3`.

```powershell
py -3 quest/installer.py extract jogo-original.apk
py -3 quest/installer.py build jogo-original.apk ArizonaCoop-Quest.apk
py -3 quest/installer.py install ArizonaCoop-Quest.apk
```

Se você já guardou seu APK original, pule `extract` e informe esse arquivo ao comando `build`. O instalador baixa e verifica o Frida Gadget 16.7.13. Em um computador sem internet, você pode passar o arquivo oficial `.so.xz` ao `build` com `--gadget`. [Frida Gadget](https://frida.re/docs/gadget/) · [Download oficial 16.7.13](https://github.com/frida/frida/releases/tag/16.7.13)

### Primeira instalação e saves

O Android exige a mesma assinatura para atualizar um aplicativo instalado. O APK com mod usa uma chave local, diferente da versão da loja. Se o Quest recusar a instalação por assinatura incompatível, o jogo instalado é preservado. Para instalar a cópia modificada, guarde o APK original e verifique se consegue restaurar seus saves antes de remover a versão instalada. A desinstalação pode apagar os saves locais. A restauração do backup em nuvem na cópia assinada pelo instalador ainda não foi confirmada. [Assinatura de aplicativos Android](https://developer.android.com/studio/publish/app-signing#considerations) · [Backup em nuvem do Meta Quest](https://www.meta.com/help/quest/399621398228171/)

Quando a instalação terminar, abra **Arizona Sunshine Remake** no Quest pela biblioteca ou em **Fontes desconhecidas**. O mod inicia junto com o jogo e aparece como **Multiplayer mod** no painel à direita. O computador pode ser desconectado após a instalação.

### Atualização do mod

Guarde o **APK original** e os arquivos `quest-signing.p12` e `quest-signing.pass` da pasta `.arizona-coop` no seu perfil. Em uma nova versão do mod, rode `build` com o APK original e instale normalmente. Usar a mesma chave permite atualizar sem desinstalar sua cópia modificada.

Se houver mais de um headset conectado, use `--serial SERIAL` antes de `extract` ou `install`. Consulte `py -3 quest/installer.py --help` para os parâmetros.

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
