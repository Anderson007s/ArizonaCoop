param([string]$QuestIP, [string]$Game = 'D:\Games\Arizona Sunshine Remake\Arizona Sunshine Remake', [switch]$ModoDireto, [string]$Codigo, [switch]$RetomarPartida)
$ErrorActionPreference = 'Stop'
$launchArgs = "-enableServer -screen-fullscreen 0"
if ($ModoDireto) { $launchArgs = "-azHost -azCampaign $launchArgs" }
if ($QuestIP) {
    $ip = [Net.IPAddress]::Parse($QuestIP)
    if ($ip.AddressFamily -ne 'InterNetwork') { throw 'Informe um IPv4.' }
    $launchArgs = "-questHost $ip -screen-fullscreen 0"
    if ($RetomarPartida) { $launchArgs = "-azResume $ip -screen-fullscreen 0" }
}
if ($RetomarPartida -and (!$QuestIP -or $ModoDireto)) { throw 'Para retomar, informe -QuestIP.' }
if ($Codigo) {
    if ($QuestIP -or $ModoDireto) { throw 'Escolha entre codigo e modo direto.' }
    $digits = $Codigo -replace '[ -]', ''
    if ($digits -notmatch '^[0-9]{16}$') { throw 'Informe o codigo de 16 digitos.' }
    $launchArgs = "-azRoom $digits -screen-fullscreen 0"
}
if (Get-Process ArizonaSunshine1hd -ErrorAction SilentlyContinue) { throw 'Feche o jogo antes de iniciar uma nova sessao.' }
Start-Process (Join-Path $Game 'ArizonaSunshine1hd.exe') -WorkingDirectory $Game -ArgumentList $launchArgs
