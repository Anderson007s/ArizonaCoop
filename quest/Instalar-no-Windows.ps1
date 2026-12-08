param([switch]$SomenteDependencias, [string]$Serial, [string]$Original)

$ErrorActionPreference = 'Stop'

function Install-Archive($Name, $Url, $Sha256, $Destination, $RequiredFile, $ArchiveFolder = '') {
    if (Test-Path -LiteralPath (Join-Path $Destination $RequiredFile) -PathType Leaf) { return }

    $parent = Split-Path -Parent $Destination
    [void][IO.Directory]::CreateDirectory($parent)
    $staging = Join-Path $parent ('.download-' + [guid]::NewGuid().ToString('N'))
    [void][IO.Directory]::CreateDirectory($staging)
    try {
        $archive = Join-Path $staging 'pacote.zip'
        $extracted = Join-Path $staging 'extraido'
        Write-Host "Baixando $Name..."
        & curl.exe --fail --location --retry 2 --connect-timeout 20 --proto '=https' --proto-redir '=https' --output $archive $Url
        if ($LASTEXITCODE -ne 0) { throw "Falha ao baixar $Name. Execute o instalador novamente." }
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $Sha256) {
            throw "O SHA-256 de $Name não confere. O pacote foi descartado."
        }
        [IO.Compression.ZipFile]::ExtractToDirectory($archive, $extracted)
        $source = $extracted
        if ($ArchiveFolder) { $source = Join-Path $extracted $ArchiveFolder }
        if (-not (Test-Path -LiteralPath (Join-Path $source $RequiredFile) -PathType Leaf)) {
            throw "O pacote de $Name está incompleto."
        }
        if (Test-Path -LiteralPath $Destination) {
            Remove-Item -LiteralPath $Destination -Recurse -Force
        }
        Move-Item -LiteralPath $source -Destination $Destination
    } finally {
        Remove-Item -LiteralPath $staging -Recurse -Force
    }
}

function Install-QuestDependencies($Tools, $PythonHome) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $javaHome = Join-Path $Tools 'jdk-21.0.13.1'
    $sdk = Join-Path $Tools 'android-sdk'
    $commandLine = Join-Path $sdk 'cmdline-tools\latest'

    Install-Archive 'Python 3.13.17' `
        'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip' `
        '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38' `
        $PythonHome 'python.exe'
    Install-Archive 'JDK 21' `
        'https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jdk_x64_windows_hotspot_21.0.13.1_2.zip' `
        'bbebea1469996b276683c9299c227b294f85c847039c82633218186a4ad4fbf2' `
        $javaHome 'bin\javac.exe' 'jdk-21.0.13.1+2'
    Install-Archive 'Android SDK Command-line Tools' `
        'https://dl.google.com/android/repository/commandlinetools-win-15859902_latest.zip' `
        '90ae805d20434428bffcb699c290860f19bb5f66a67e6b330067e3de801fb04a' `
        $commandLine 'bin\sdkmanager.bat' 'cmdline-tools'

    $env:JAVA_HOME = $javaHome
    $env:ANDROID_HOME = $sdk
    $env:ANDROID_SDK_ROOT = $sdk
    $env:Path = "$(Join-Path $javaHome 'bin');$env:Path"

    $sdkPackages = [ordered]@{
        'platform-tools' = @('platform-tools\adb.exe')
        'platforms;android-35' = @('platforms\android-35\android.jar')
        'build-tools;35.0.0' = @(
            'build-tools\35.0.0\aapt.exe', 'build-tools\35.0.0\zipalign.exe',
            'build-tools\35.0.0\lib\d8.jar', 'build-tools\35.0.0\lib\apksigner.jar'
        )
    }
    $missing = foreach ($package in $sdkPackages.Keys) {
        foreach ($file in $sdkPackages[$package]) {
            if (-not (Test-Path -LiteralPath (Join-Path $sdk $file) -PathType Leaf)) {
                $package
                break
            }
        }
    }
    if ($missing) {
        Write-Host 'O Android SDK pode pedir que você leia e aceite as licenças dos componentes.'
        & (Join-Path $commandLine 'bin\sdkmanager.bat') "--sdk_root=$sdk" --install @missing
        if ($LASTEXITCODE -ne 0) { throw 'O Android SDK não terminou a instalação. Confira a mensagem acima.' }
        foreach ($package in $sdkPackages.Keys) {
            foreach ($file in $sdkPackages[$package]) {
                if (-not (Test-Path -LiteralPath (Join-Path $sdk $file) -PathType Leaf)) {
                    throw "O componente $package ficou incompleto. Confira as licenças e execute o instalador novamente."
                }
            }
        }
    }
}

try {
    if ($env:PROCESSOR_ARCHITECTURE -ne 'AMD64' -and $env:PROCESSOR_ARCHITEW6432 -ne 'AMD64') {
        throw 'A preparação automática requer Windows x64. Consulte o README para a instalação manual.'
    }
    $tools = Join-Path $env:LOCALAPPDATA 'ArizonaCoop\ferramentas'
    $pythonHome = Join-Path $tools 'python-3.13.17'
    [void][IO.Directory]::CreateDirectory($tools)
    $lock = [IO.File]::Open((Join-Path $tools 'instalacao.lock'), 'OpenOrCreate', 'Write', 'None')
    try {
        Install-QuestDependencies $tools $pythonHome
    } finally {
        $lock.Dispose()
    }
    if ($SomenteDependencias) {
        Write-Host "Dependências prontas em $tools."
        exit 0
    }
    $adb = Join-Path $env:ANDROID_HOME 'platform-tools\adb.exe'
    $python = Join-Path $pythonHome 'python.exe'
    $installerArgs = @((Join-Path $PSScriptRoot 'installer.py'), '--sdk', $env:ANDROID_HOME, '--adb', $adb)
    if ($Serial) { $installerArgs += @('--serial', $Serial) }
    $installerArgs += 'auto'
    if ($Original) { $installerArgs += @('--original', $Original) }
    & $python @installerArgs
    exit $LASTEXITCODE
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
