"""Build and install the Quest mod using a locally supplied game APK."""

import argparse
import hashlib
import json
import lzma
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
PACKAGE = "com.vertigogames.azs1hd"
OBB_ROOT = "/sdcard/Android/obb"
OBB_BACKUP = PACKAGE + ".arizona-coop-backup"
GAME_BUILDS = {
    6619: ("1.2676.85461", "26c79fb5536e6ae43d4bb09cd6fa44f9a847bd89"),
    112989: ("1.1.87484", "1e8c8bd5bb53d902fa6eacda4861b195f50eea80"),
}
NATIVE_GAME = "lib/arm64-v8a/libil2cpp.so"
NATIVE_TAILSCALE = "lib/arm64-v8a/libaztailscale_helper.so"
ASSETS = "assets/arizona_coop/"
FRIDA = "16.7.13"
GADGET_NAME = f"frida-gadget-{FRIDA}-android-arm64.so.xz"
GADGET_URL = f"https://github.com/frida/frida/releases/download/{FRIDA}/{GADGET_NAME}"
GADGET_SHA = "7e10026834fd5b9a9edacbd60bebed626c2bb9a106fda7d89527fc7a6fd29081"
BOOTSTRAP = ROOT / "Bootstrap.java"
LOCAL = Path.home() / ".arizona-coop"
DEX_NAME = re.compile(r"classes(?:[2-9]|[1-9][0-9]+)?\.dex")
SIGNATURE = re.compile(r"META-INF/(?:MANIFEST\.MF|[^/]+\.(?:SF|RSA|DSA|EC))", re.IGNORECASE)


def execute(*args, capture=False):
    result = subprocess.run(
        [os.fspath(arg) for arg in args],
        check=False,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.STDOUT if capture else None,
    )
    if result.returncode:
        detail = f"\n{result.stdout.strip()}" if result.stdout else ""
        raise RuntimeError(f"{Path(args[0]).name} saiu com código {result.returncode}.{detail}")
    return result.stdout if capture else None


def require(path):
    if not path.is_file():
        raise RuntimeError(f"Arquivo necessário não encontrado: {path}")
    return path


def tool(directory, name):
    return require(directory / (name + (".exe" if os.name == "nt" else "")))


def sdk_root(explicit):
    candidates = [
        explicit, os.environ.get("ANDROID_HOME"), os.environ.get("ANDROID_SDK_ROOT"),
        Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Android" / "Sdk",
        Path.home() / "Android" / "Sdk",
        Path.home() / "Library" / "Android" / "sdk",
    ]
    for candidate in candidates:
        if candidate and (Path(candidate) / "build-tools").is_dir():
            return Path(candidate).resolve()
    raise RuntimeError("Informe --sdk ou configure ANDROID_HOME com o caminho do Android SDK.")


def newest(directory, prefix=""):
    def version(path):
        return tuple(map(int, re.findall(r"\d+", path.name)))

    candidates = [path for path in directory.glob(prefix + "*") if path.is_dir() and version(path)]
    if not candidates:
        raise RuntimeError(f"Instale o componente do Android SDK em {directory}.")
    return max(candidates, key=version)


def java_tool(name):
    found = shutil.which(name)
    if found:
        return found
    if os.environ.get("JAVA_HOME"):
        return tool(Path(os.environ["JAVA_HOME"]) / "bin", name)
    raise RuntimeError(f"Instale um JDK 17 ou mais recente e disponibilize {name} no PATH.")


def game_build_id(stream):
    header = stream.read(64)
    if len(header) != 64 or header[:6] != b"\x7fELF\x02\x01" or struct.unpack_from("<H", header, 18)[0] != 183:
        raise RuntimeError("O jogo precisa conter a biblioteca Android ARM64 esperada.")
    offset = struct.unpack_from("<Q", header, 32)[0]
    size, count = struct.unpack_from("<HH", header, 54)
    if size != 56 or count > 256:
        raise RuntimeError("Cabeçalho ELF inválido.")
    stream.seek(offset)
    table = stream.read(size * count)
    for kind, _, file_offset, _, _, length, _, _ in struct.iter_unpack("<II6Q", table):
        if kind != 4 or length > 65536:
            continue
        stream.seek(file_offset)
        notes = stream.read(length)
        pos = 0
        while pos + 12 <= len(notes):
            name_len, value_len, note_type = struct.unpack_from("<III", notes, pos)
            name_pos = pos + 12
            value_pos = name_pos + ((name_len + 3) & ~3)
            end = value_pos + value_len
            if end > len(notes):
                break
            if note_type == 3 and notes[name_pos:name_pos + name_len].rstrip(b"\0") == b"GNU":
                return notes[value_pos:end].hex()
            pos = value_pos + ((value_len + 3) & ~3)
    raise RuntimeError("Build ID do jogo não encontrado.")


def apk_version(apk, aapt):
    metadata = execute(aapt, "dump", "badging", apk, capture=True)
    package = re.search(r"^package: name='([^']+)'\s+versionCode='(\d+)'\s+versionName='([^']*)'",
                        metadata, re.MULTILINE)
    if not package or package[1] != PACKAGE:
        raise RuntimeError(f"Selecione o APK de {PACKAGE}.")
    return int(package[2]), package[3]


def supported_versions():
    return ", ".join(version for version, _ in GAME_BUILDS.values())


def check_game(apk, aapt):
    code, version = apk_version(apk, aapt)
    with zipfile.ZipFile(apk) as archive:
        if any(name.startswith(ASSETS) for name in archive.namelist()):
            raise RuntimeError("Use o APK original guardado antes da instalação do mod.")
        if NATIVE_GAME not in archive.namelist():
            raise RuntimeError("O pacote não inclui o jogo ARM64 neste APK. A instalação dividida não é suportada.")
        with archive.open(NATIVE_GAME) as stream:
            build = game_build_id(stream)
    if GAME_BUILDS.get(code) != (version, build):
        raise RuntimeError(f"Versões do jogo suportadas: {supported_versions()}. "
                           f"APK encontrado: {version} (versionCode {code}, Build ID {build}).")
    return code


def frida_gadget(override):
    if override:
        compressed = require(override).read_bytes()
    else:
        cache = LOCAL / GADGET_NAME
        if cache.is_file():
            compressed = cache.read_bytes()
        else:
            print("Baixando o Frida Gadget da distribuição oficial.", flush=True)
            with urllib.request.urlopen(GADGET_URL, timeout=45) as response:
                compressed = response.read(16 * 1024 * 1024)
            if hashlib.sha256(compressed).hexdigest() != GADGET_SHA:
                raise RuntimeError("O checksum do download do Frida Gadget não confere.")
            LOCAL.mkdir(parents=True, exist_ok=True)
            cache.write_bytes(compressed)
    if hashlib.sha256(compressed).hexdigest() != GADGET_SHA:
        raise RuntimeError(f"O checksum de {GADGET_NAME} não confere.")
    return lzma.decompress(compressed)


def dex_tools(sdk, build_tools, temp):
    sdk_lib = sdk / "cmdline-tools" / "latest" / "lib"
    if not sdk_lib.is_dir():
        raise RuntimeError("Instale Android SDK Command-line Tools (latest).")
    jars = []
    for prefix in ("smali-dexlib2-", "guava-", "failureaccess-"):
        matches = sorted(sdk_lib.rglob(prefix + "*.jar"))
        if prefix != "failureaccess-" and not matches:
            raise RuntimeError(f"Android SDK Command-line Tools não inclui {prefix.rstrip('-')}.")
        if matches:
            jars.append(str(matches[-1]))
    classpath = os.pathsep.join(jars)
    patch_classes = temp / "patch-classes"
    patch_classes.mkdir()
    execute(java_tool("javac"), "-encoding", "UTF-8", "-cp", classpath, "-d", patch_classes, ROOT / "PatchActivity.java")

    android_jar = require(newest(sdk / "platforms", "android-") / "android.jar")
    bootstrap_classes = temp / "bootstrap-classes"
    bootstrap_classes.mkdir()
    execute(java_tool("javac"), "-encoding", "UTF-8", "--release", "8", "-Xlint:-options",
            "-cp", android_jar, "-d", bootstrap_classes, BOOTSTRAP)
    bootstrap_dex = temp / "bootstrap"
    bootstrap_dex.mkdir()
    compiled = sorted((bootstrap_classes / "mod/arizonacoop").glob("Bootstrap*.class"))
    execute(java_tool("java"), "-cp", require(build_tools / "lib/d8.jar"), "com.android.tools.r8.D8",
            "--min-api", "32", "--lib", android_jar, "--output", bootstrap_dex, *compiled)
    return os.pathsep.join((str(patch_classes), classpath)), require(bootstrap_dex / "classes.dex")


def copy_zip_entry(source, target, entry):
    copied = zipfile.ZipInfo(entry.filename, entry.date_time)
    copied.compress_type = entry.compress_type
    copied.external_attr = entry.external_attr
    with source.open(entry) as reader, target.open(copied, "w") as writer:
        shutil.copyfileobj(reader, writer, 1024 * 1024)


def patch_apk(source, unsigned, classpath, bootstrap, payload, temp, helper=None):
    with zipfile.ZipFile(source) as original, zipfile.ZipFile(unsigned, "w", compresslevel=1) as output:
        entries = [info for info in original.infolist() if DEX_NAME.fullmatch(info.filename)]
        if not entries:
            raise RuntimeError("O APK não contém classes Android.")
        patched = {}
        for index, entry in enumerate(entries, start=1):
            dex = temp / f"original-{index}.dex"
            contents = original.read(entry)
            is_v40 = contents.startswith(b"dex\n040\0")
            # The SDK's dexlib parser accepts 039. Format 040 expands the identifier alphabet only.
            dex.write_bytes(b"dex\n039\0" + contents[8:] if is_v40 else contents)
            replacement = temp / f"patched-{index}.dex"
            execute(java_tool("java"), "-cp", classpath, "PatchActivity", dex, replacement)
            if replacement.exists():
                if is_v40:
                    # The DEX checksum and signature exclude the magic bytes.
                    with replacement.open("r+b") as stream:
                        stream.write(b"dex\n040\0")
                patched[entry.filename] = replacement
        if len(patched) != 1:
            raise RuntimeError("Não foi encontrado exatamente um ponto de início do jogo.")
        indices = [1 if entry.filename == "classes.dex" else int(entry.filename[7:-4]) for entry in entries]
        if set(indices) != set(range(1, len(indices) + 1)):
            raise RuntimeError("Sequência de arquivos DEX incompatível.")
        for entry in original.infolist():
            if SIGNATURE.fullmatch(entry.filename):
                continue
            if entry.filename in patched:
                output.write(patched[entry.filename], entry.filename, compress_type=entry.compress_type)
            else:
                copy_zip_entry(original, output, entry)
        output.write(bootstrap, f"classes{len(entries) + 1}.dex", compress_type=zipfile.ZIP_DEFLATED)
        for name, data in payload.items():
            output.writestr(ASSETS + name, data, compress_type=zipfile.ZIP_DEFLATED)
        if helper is not None:
            output.write(helper, NATIVE_TAILSCALE, compress_type=zipfile.ZIP_STORED)


def signing_key(args):
    if args.keystore:
        if not args.password_file:
            raise RuntimeError("Informe --password-file para usar uma chave existente.")
        return require(args.keystore), require(args.password_file), args.alias
    if args.password_file or args.alias != "arizona-coop":
        raise RuntimeError("Use --keystore junto com --password-file ou --alias.")
    LOCAL.mkdir(parents=True, exist_ok=True)
    key = LOCAL / "quest-signing.p12"
    password = LOCAL / "quest-signing.pass"
    if key.exists() != password.exists():
        raise RuntimeError(f"Restaure a chave e a senha juntas em {LOCAL}; uma nova chave impediria atualizações.")
    if not key.exists():
        print("Criando uma chave local para esta e futuras versões do mod.", flush=True)
        with os.fdopen(os.open(password, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w", encoding="ascii") as stream:
            stream.write(secrets.token_urlsafe(32) + "\n")
        try:
            execute(java_tool("keytool"), "-genkeypair", "-storetype", "PKCS12", "-keystore", key,
                    "-storepass:file", password, "-alias", args.alias, "-keyalg", "RSA", "-keysize", "2048",
                    "-validity", "10000", "-dname", "CN=Arizona Coop Local")
            key.chmod(0o600)
        except (OSError, RuntimeError):
            if not key.exists():
                password.unlink()
            raise
    return key, password, args.alias


def build(args):
    sdk = sdk_root(args.sdk)
    build_tools = newest(sdk / "build-tools")
    source = require(args.apk.resolve())
    destination = args.output.resolve()
    if destination.exists() or destination == source:
        raise RuntimeError("Escolha um arquivo de saída novo. O instalador preserva o APK fornecido.")
    if not destination.parent.is_dir():
        raise RuntimeError("O diretório de saída precisa existir.")
    check_game(source, tool(build_tools, "aapt"))
    config = {"interaction": {"type": "script", "path": "arizona-coop.js",
                              "parameters": {"mode": "menu", "port": 12370}}}
    payload = {
        "libazhost.so": frida_gadget(args.gadget),
        "arizona-coop.js": (ROOT / "arizona-coop.js").read_bytes(),
    }
    helper = None
    if args.tailscale_helper:
        helper = require(args.tailscale_helper)
        with helper.open("rb") as stream:
            header = stream.read(64)
        if (len(header) != 64 or header[:6] != b"\x7fELF\x02\x01" or
                struct.unpack_from("<HH", header, 16) != (3, 183) or
                struct.unpack_from("<Q", header, 24)[0] == 0):
            raise RuntimeError("O processo Tailscale precisa ser um executável PIE Android ARM64.")
        config["interaction"]["parameters"]["embeddedTailscale"] = True
    payload["libazhost.config.so"] = json.dumps(config).encode("utf-8")
    digest = hashlib.sha256()
    for name, data in payload.items():
        digest.update(hashlib.sha256(name.encode("ascii") + b"\0" + data).digest())
    payload["payload.id"] = digest.hexdigest().encode("ascii")

    signer = require(build_tools / "lib/apksigner.jar")
    align = tool(build_tools, "zipalign")
    with tempfile.TemporaryDirectory(prefix="arizona-coop-", dir=destination.parent) as directory:
        temp = Path(directory)
        unsigned = temp / "unaligned.apk"
        aligned = temp / "aligned.apk"
        signed = temp / "signed.apk"
        classpath, bootstrap = dex_tools(sdk, build_tools, temp)
        print("Montando o APK local. Isso pode demorar alguns minutos.", flush=True)
        patch_apk(source, unsigned, classpath, bootstrap, payload, temp, helper)
        execute(align, "-P", "16", "-f", "4", unsigned, aligned)
        unsigned.unlink()
        key, password, alias = signing_key(args)
        execute(java_tool("java"), "-jar", signer, "sign", "--ks", key, "--ks-key-alias", alias,
                "--ks-pass", "file:" + str(password.resolve()), "--out", signed, aligned)
        execute(java_tool("java"), "-jar", signer, "verify", signed)
        execute(align, "-c", "-P", "16", "4", signed)
        if destination.exists():
            raise RuntimeError("Já existe um arquivo no caminho de saída.")
        signed.replace(destination)
    print(f"APK local verificado: {destination}")


def adb_args(args):
    if args.adb:
        executable = require(args.adb)
    else:
        executable = shutil.which("adb") or tool(sdk_root(args.sdk) / "platform-tools", "adb")
    return [executable, "-s", args.serial] if args.serial else [executable]


def installed_apk(adb):
    response = execute(*adb, "shell", "pm", "path", PACKAGE, capture=True)
    paths = [line.removeprefix("package:").strip() for line in response.splitlines() if line.startswith("package:")]
    if len(paths) != 1 or not paths[0].endswith("/base.apk"):
        raise RuntimeError("A extração requer o jogo instalado como um APK único.")
    return paths[0]


def extract_apk(adb, destination):
    if destination.exists():
        raise RuntimeError("Escolha um arquivo de saída novo para a cópia do jogo.")
    path = installed_apk(adb)
    with tempfile.TemporaryDirectory(prefix="arizona-coop-", dir=destination.parent) as directory:
        pulled = Path(directory) / "base.apk"
        execute(*adb, "pull", path, pulled)
        if destination.exists():
            raise RuntimeError("Já existe um arquivo no caminho de saída.")
        pulled.replace(destination)


def extract(args):
    destination = args.output.resolve()
    extract_apk(adb_args(args), destination)
    print(f"Cópia local guardada em {destination}.")


def install(args):
    apk = require(args.apk.resolve())
    with zipfile.ZipFile(apk) as archive:
        if ASSETS + "payload.id" not in archive.namelist() or NATIVE_GAME not in archive.namelist():
            raise RuntimeError("Selecione o APK gerado pelo comando build.")
    adb = adb_args(args)
    try:
        message = execute(*adb, "install", "-r", apk, capture=True)
        print(message.strip())
    except RuntimeError as error:
        if "INSTALL_FAILED_UPDATE_INCOMPATIBLE" in str(error):
            raise RuntimeError("A cópia instalada usa outra assinatura. Nada foi desinstalado. "
                               "Consulte a seção Primeira instalação no README.") from error
        raise


def connected_quest(args):
    adb = adb_args(args)[:1]
    response = execute(*adb, "devices", capture=True)
    devices = dict(line.split()[:2] for line in response.splitlines()[1:] if len(line.split()) >= 2)
    if args.serial:
        if devices.get(args.serial) == "device":
            return args.serial
    else:
        online = [serial for serial, status in devices.items() if status == "device"]
        if len(online) == 1:
            return online[0]
        if len(online) > 1:
            raise RuntimeError("Há mais de um dispositivo conectado. Use --serial antes de auto.")
    raise RuntimeError("Conecte o Quest e autorize a depuração no visor. Confira o dispositivo com adb devices.")


def obb_entries(adb):
    try:
        entries = execute(*adb, "shell", f"ls -1a {OBB_ROOT}", capture=True)
    except RuntimeError:
        parent = execute(*adb, "shell", "ls -1a /sdcard/Android", capture=True)
        if "obb" in parent.splitlines():
            raise
        return []
    return entries.splitlines()


def restore_obb(adb, protected=False):
    backup = f"{OBB_ROOT}/{OBB_BACKUP}"
    original = f"{OBB_ROOT}/{PACKAGE}"
    try:
        entries = obb_entries(adb)
        if OBB_BACKUP not in entries:
            if protected:
                raise RuntimeError("A pasta OBB protegida não foi encontrada.")
            return
        print("Restaurando a pasta OBB do jogo.", flush=True)
        # A instalação pode ter criado uma pasta vazia para o pacote.
        command = (f"test -d {backup} || exit 1; "
                   f"if [ -e {original} ]; then rmdir {original} || exit 1; fi; "
                   f"mv {backup} {original}")
        execute(*adb, "shell", command, capture=True)
        entries = obb_entries(adb)
        if PACKAGE not in entries or OBB_BACKUP in entries:
            raise RuntimeError("A pasta OBB não voltou ao caminho original.")
    except (OSError, RuntimeError) as error:
        raise RuntimeError(f"Falha ao restaurar o OBB. Confira {original} e {backup} no Quest.\n{error}") from error


def replace_store_copy(adb, original, patched):
    print("A assinatura é diferente. Verificando o APK que está no Quest.", flush=True)
    path = installed_apk(adb)
    result = execute(*adb, "shell", "sha256sum " + shlex.quote(path), capture=True)
    remote_digest = result.split(maxsplit=1)[0] if result.strip() else ""
    digest = hashlib.sha256()
    with original.open("rb") as backup:
        for block in iter(lambda: backup.read(1024 * 1024), b""):
            digest.update(block)
    if remote_digest != digest.hexdigest():
        raise RuntimeError("O APK instalado difere do original guardado. Se já usa o mod, use a chave da instalação anterior.")
    print(f"APK guardado em {original}. A remoção do jogo pode apagar os saves locais.", flush=True)
    if not sys.stdin.isatty() or input("Digite REMOVER para instalar o mod: ").strip() != "REMOVER":
        raise RuntimeError("Instalação cancelada. A cópia instalada foi preservada.")
    if installed_apk(adb) != path:
        raise RuntimeError("O jogo instalado mudou durante a confirmação. Execute o instalador novamente.")

    entries = obb_entries(adb)
    if OBB_BACKUP in entries:
        raise RuntimeError("Já existe uma pasta OBB de backup no Quest. Execute o instalador novamente para restaurá-la.")
    has_obb = PACKAGE in entries
    protected = False
    failure = None
    try:
        if has_obb:
            print("Protegendo a pasta OBB do jogo.", flush=True)
            source = f"{OBB_ROOT}/{PACKAGE}"
            destination = f"{OBB_ROOT}/{OBB_BACKUP}"
            command = f"test -d {source} && test ! -e {destination} && mv {source} {destination}"
            execute(*adb, "shell", command, capture=True)
            entries = obb_entries(adb)
            if PACKAGE in entries or OBB_BACKUP not in entries:
                raise RuntimeError("Não foi possível confirmar a proteção da pasta OBB.")
            protected = True

        print("Removendo o APK original.", flush=True)
        execute(*adb, "uninstall", PACKAGE, capture=True)
        print("Instalando o APK com o mod.", flush=True)
        try:
            execute(*adb, "install", "-r", patched, capture=True)
        except (OSError, RuntimeError, KeyboardInterrupt) as error:
            print("Falha ao instalar o mod. Tentando reinstalar o APK guardado.", file=sys.stderr, flush=True)
            try:
                execute(*adb, "install", "-r", original, capture=True)
            except (OSError, RuntimeError) as restore_error:
                raise RuntimeError(f"Falha ao reinstalar o original. A cópia está em {original}.\n{restore_error}") from error
            raise RuntimeError("A instalação do mod falhou. O APK original foi reinstalado.") from error
    except (OSError, RuntimeError, KeyboardInterrupt) as error:
        failure = error
        raise
    finally:
        if has_obb:
            try:
                restore_obb(adb, protected=protected)
            except RuntimeError as restore_error:
                if failure is not None and str(failure):
                    raise RuntimeError(f"{failure}\n{restore_error}") from restore_error
                raise


def lock_installation(lock):
    try:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        raise RuntimeError("Já existe uma instalação em andamento para este Quest.") from error


def auto_install(args):
    args.serial = connected_quest(args)
    adb = adb_args(args)
    sdk = sdk_root(args.sdk)
    aapt = tool(newest(sdk / "build-tools"), "aapt")
    device_id = hashlib.sha256(args.serial.encode()).hexdigest()[:24]
    backup_dir = LOCAL / "originais" / device_id
    backup_dir.mkdir(parents=True, exist_ok=True)
    with (backup_dir / "instalacao.lock").open("a+b") as lock:
        lock_installation(lock)
        restore_obb(adb)
        install_on_quest(args, adb, aapt, backup_dir)
    print("Instalação concluída. Abra Arizona Sunshine Remake no Quest.")


def installed_version_code(adb):
    packages = execute(*adb, "shell", "pm", "list", "packages", "--show-versioncode", PACKAGE, capture=True)
    installed = re.search(rf"^package:{re.escape(PACKAGE)}\s+versionCode:(\d+)\s*$", packages, re.MULTILINE)
    return int(installed[1]) if installed else None


def installed_version_label(adb, code):
    details = execute(*adb, "shell", "dumpsys", "package", PACKAGE, capture=True)
    version = re.search(r"^\s*versionName=(.+)$", details, re.MULTILINE)
    prefix = f"{version[1].strip()} " if version else ""
    return f"{prefix}(versionCode {code})"


def original_backup(backup_dir, code):
    name = "jogo-original.apk" if code == 6619 else f"jogo-original-{code}.apk"
    return backup_dir / name


def select_original(args, adb, aapt, backup_dir, directory):
    installed = installed_version_code(adb)
    if args.original:
        original = require(args.original)
        code, version = apk_version(original, aapt)
        if installed is not None and code < installed:
            raise RuntimeError(
                f"O Quest tem a versão {installed_version_label(adb, installed)}. "
                f"O APK original selecionado é da versão {version} (versionCode {code}). "
                "O Android bloqueia a instalação de um APK com versionCode menor."
            )
        return original

    if installed is None:
        originals = [original_backup(backup_dir, code) for code in GAME_BUILDS]
        available = [original for original in originals if original.is_file()]
        if len(available) == 1:
            return available[0]
        if available:
            choices = "\n".join(str(original) for original in available)
            raise RuntimeError("O jogo não está instalado e há cópias de mais de uma versão. "
                               f"Informe o APK original correto com --original.\n{choices}")
        raise RuntimeError("Instale o jogo original no Quest ou informe um APK original com --original.")

    if installed not in GAME_BUILDS:
        raise RuntimeError(f"O Quest tem a versão {installed_version_label(adb, installed)}. "
                           f"Versões do jogo suportadas: {supported_versions()}.")

    original = original_backup(backup_dir, installed)
    if not original.exists():
        pulled = directory / "jogo-original.apk"
        print(f"Guardando o APK original da versão {GAME_BUILDS[installed][0]}.", flush=True)
        extract_apk(adb, pulled)
        if check_game(pulled, aapt) != installed:
            raise RuntimeError("O jogo instalado mudou durante a extração. Execute o instalador novamente.")
        pulled.rename(original)
        print(f"Cópia local guardada em {original}.", flush=True)
    return original


def install_on_quest(args, adb, aapt, backup_dir):
    with tempfile.TemporaryDirectory(prefix="instalacao-", dir=backup_dir) as temp:
        directory = Path(temp)
        original = select_original(args, adb, aapt, backup_dir, directory)
        patched = directory / "ArizonaCoop-Quest.apk"
        args.apk, args.output = original, patched
        build(args)
        print("Instalando o mod no Quest.", flush=True)
        try:
            execute(*adb, "install", "-r", patched, capture=True)
        except RuntimeError as error:
            if "INSTALL_FAILED_UPDATE_INCOMPATIBLE" not in str(error):
                raise
            replace_store_copy(adb, original, patched)


def add_build_options(parser):
    parser.add_argument("--gadget", type=Path, help="usar o arquivo .xz oficial já baixado")
    parser.add_argument("--tailscale-helper", type=Path, help="incluir o executável experimental do Tailscale")
    parser.add_argument("--keystore", type=Path, help="usar a chave local de uma instalação anterior")
    parser.add_argument("--password-file", type=Path)
    parser.add_argument("--alias", default="arizona-coop")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sdk", type=Path, help="pasta do Android SDK")
    parser.add_argument("--adb", type=Path, help="caminho alternativo para o adb")
    parser.add_argument("--serial", help="serial exibido por adb devices")
    sub = parser.add_subparsers(dest="command", required=True)

    auto = sub.add_parser("auto", help="guardar o original, montar e instalar o mod em um passo")
    auto.add_argument("--original", type=Path, help="usar um APK original já salvo")
    add_build_options(auto)
    auto.set_defaults(action=auto_install)
    pull = sub.add_parser("extract", help="copiar o APK do Quest para o computador")
    pull.add_argument("output", type=Path)
    pull.set_defaults(action=extract)
    make = sub.add_parser("build", help="gerar e assinar o APK modificado localmente")
    make.add_argument("apk", type=Path)
    make.add_argument("output", type=Path)
    add_build_options(make)
    make.set_defaults(action=build)
    push = sub.add_parser("install", help="instalar o APK ou atualizar com a mesma assinatura")
    push.add_argument("apk", type=Path)
    push.set_defaults(action=install)

    args = parser.parse_args()
    try:
        args.action(args)
    except (OSError, RuntimeError, ValueError, EOFError, struct.error, zipfile.BadZipFile) as error:
        print(f"Erro: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
