param([string]$Game = 'D:\Games\Arizona Sunshine Remake\Arizona Sunshine Remake')
$ErrorActionPreference = 'Stop'
$sdk = (& dotnet --list-sdks | Select-Object -Last 1)
if ($sdk -notmatch '^([\d.]+) \[(.+)\]') { throw 'SDK .NET ausente' }
$csc = Join-Path $Matches[2] "$($Matches[1])\Roslyn\bincore\csc.dll"
$refs = @('dotnet\System.Private.CoreLib.dll','dotnet\System.Runtime.dll','dotnet\System.Collections.dll','dotnet\System.Net.Primitives.dll','dotnet\netstandard.dll','BepInEx\core\BepInEx.Core.dll','BepInEx\core\BepInEx.Unity.IL2CPP.dll','BepInEx\core\0Harmony.dll','BepInEx\core\Il2CppInterop.Runtime.dll','BepInEx\interop\Client.dll','BepInEx\interop\Vertigo.Networking.dll','BepInEx\interop\Il2Cppmscorlib.dll','BepInEx\interop\Il2CppSystem.dll')
$refs += @('BepInEx/interop/Shared.dll','BepInEx/interop/Server.dll','BepInEx/interop/Vertigo.Core.dll')
$refs += 'BepInEx/interop/SerializableTO.dll'
$refs += @('dotnet/System.Net.Sockets.dll','dotnet/System.Runtime.InteropServices.dll','dotnet/Microsoft.Win32.Primitives.dll','dotnet/System.Net.NetworkInformation.dll','dotnet/System.Security.Cryptography.Algorithms.dll','BepInEx/interop/UnityEngine.CoreModule.dll','BepInEx/interop/UnityEngine.IMGUIModule.dll','BepInEx/interop/UnityEngine.InputLegacyModule.dll')
$argsRef = $refs | ForEach-Object { '/reference:' + (Join-Path $Game $_) }
& dotnet $csc /nologo /nostdlib /target:library "/out:$PSScriptRoot\ArizonaCoop.dll" @argsRef "$PSScriptRoot\ArizonaCoop.cs" "$PSScriptRoot\RoomLobby.cs" "$PSScriptRoot\RoomGuest.cs" "$PSScriptRoot\RoomMenu.cs" "$PSScriptRoot\CampaignSelection.cs" "$PSScriptRoot\TcpLatency.cs"
if ($LASTEXITCODE -ne 0) { throw 'Falha de compilacao' }
Copy-Item "$PSScriptRoot\ArizonaCoop.dll" "$Game\BepInEx\plugins\ArizonaCoop.dll" -Force
