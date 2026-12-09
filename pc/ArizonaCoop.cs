using System;
using System.Collections.Generic;
using System.Reflection;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using BepInEx;
using BepInEx.Unity.IL2CPP;
using HarmonyLib;
using Vertigo.AZS2.Client;
using Vertigo.Networking;

[BepInPlugin("local.arizona.questcoop", "Arizona Quest Coop", "0.4.0")]
public class ArizonaCoop : BasePlugin
{
    private static string host;
    private static ushort port;
    private static ClientNetwork pending;
    private static readonly Stopwatch transition = new Stopwatch();
    private static BepInEx.Logging.ManualLogSource logger;

    public override void Load()
    {
        logger = Log;
        var address = Config.Bind("Quest", "Host", "", "IPv4 do Quest anfitriao. Vazio desativa a conexao direta.");
        port = Config.Bind("Quest", "Port", (ushort)12370, "Porta do anfitriao.").Value;
        RoomMenu.GamePort = port;
        var args = Environment.GetCommandLineArgs();
        if (Array.Exists(args, arg => arg.Equals("-azHost", StringComparison.OrdinalIgnoreCase))) {
            var patches = new Harmony("local.arizona.questcoop.host");
            patches.PatchAll(typeof(PcHost));
            RoomMenu.Hosting = true;
            if (Array.IndexOf(args, "-azCampaign") >= 0)
                patches.PatchAll(typeof(CampaignStart));
            Log.LogInfo($"Modo anfitriao ativo, porta {port}.");
            return;
        }
        int roomIndex = Array.IndexOf(args, "-azRoom");
        int resumeIndex = Array.IndexOf(args, "-azResume");
        if (resumeIndex >= 0 && resumeIndex + 1 < args.Length &&
            IPAddress.TryParse(args[resumeIndex + 1], out var resume) && RoomLobby.PrivateIPv4(resume))
            RoomMenu.InitialHost = resume;
        if (roomIndex >= 0 && roomIndex + 1 < args.Length) RoomMenu.InitialCode = args[roomIndex + 1];
        int index = Array.FindIndex(args, arg => arg.Equals("-questHost", StringComparison.OrdinalIgnoreCase));
        string selected = index < 0 ? address.Value : index + 1 < args.Length ? args[index + 1] : "";
        if (roomIndex >= 0 || RoomMenu.InitialHost != null || string.IsNullOrWhiteSpace(selected)) {
            if (port < 1024 || port == RoomLobby.Port) {
                Log.LogError("A porta da partida deve ser >= 1024 e diferente de 12371.");
                return;
            }
            AddComponent<RoomMenu>();
            var patches = new Harmony("local.arizona.questcoop.menu");
            patches.PatchAll(typeof(PcHost));
            patches.PatchAll(typeof(MenuScene));
            patches.PatchAll(typeof(CaptureCampaignSaves));
            patches.PatchAll(typeof(CampaignPlayerLimits));
            patches.PatchAll(typeof(TcpLatency));
            FlatscreenInput.Install(patches);
            patches.PatchAll(typeof(ArizonaCoop));
            Log.LogInfo("Multiplayer mod ativo. F8 abre o menu de salas.");
            return;
        }
        if (!IPAddress.TryParse(selected, out var ip) || ip.AddressFamily != AddressFamily.InterNetwork || port == 0) {
            Log.LogError("Endereco ou porta invalida.");
            return;
        }
        host = ip.ToString();
        new Harmony("local.arizona.questcoop").PatchAll(typeof(ArizonaCoop));
        Log.LogInfo($"Cliente direto preparado para {host}:{port}.");
    }

    [HarmonyPostfix, HarmonyPatch(typeof(ClientNetwork), "SetNextSceneConnectionData")]
    private static void OnNextScene(ClientNetwork __instance)
    {
        if (host == null) return;
        pending = __instance;
        transition.Restart();
    }

    [HarmonyPrefix, HarmonyPatch(typeof(ClientNetwork), "CreateClient")]
    private static void ConfigureGameplayClient(ClientNetwork __instance, ClientConnectionHelper __0)
    {
        if (RoomMenu.JoinHost != null && __0 != null) {
            var direct = new ClientConfiguration();
            direct.AddTCPUDPDirectClientConnector(RoomMenu.JoinHost, RoomMenu.JoinPort);
            __0.clientConfig = direct;
            logger.LogInfo($"Conector do lobby configurado para {RoomMenu.JoinHost}:{RoomMenu.JoinPort}.");
            return;
        }
        if (pending == null || pending.Pointer != __instance.Pointer) return;
        pending = null;
        transition.Stop();
        if (transition.Elapsed > TimeSpan.FromMinutes(2) || __0 == null) return;
        var config = new ClientConfiguration();
        config.AddTCPUDPDirectClientConnector(host, port);
        __0.clientConfig = config;
        logger.LogInfo($"Conector de jogo configurado para {host}:{port}.");
    }
    internal static void Report(string message) => logger.LogInfo(message);

    private static class FlatscreenInput
    {
        private static bool restoreCapture;

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        private static extern int ShowCursor(bool show);

        internal static void Install(Harmony patches)
        {
            var assembly = Array.Find(AppDomain.CurrentDomain.GetAssemblies(),
                candidate => candidate.GetName().Name == "ASRemakeFlat");
            var flatscreen = assembly?.GetType("ASRemakeFlat.FlatScreen");
            if (flatscreen == null || AccessTools.Field(flatscreen, "_captured")?.FieldType != typeof(bool)) return;
            var update = AccessTools.Method(flatscreen, "Update");
            if (update == null) return;
            var synchronize = new HarmonyMethod(typeof(FlatscreenInput), nameof(SynchronizeCapture));
            patches.Patch(update, prefix: synchronize, postfix: synchronize);
            var menuKey = AccessTools.Method(flatscreen, "UpdateMenuKey");
            if (menuKey != null)
                patches.Patch(menuKey, prefix: new HarmonyMethod(typeof(FlatscreenInput), nameof(AllowMenuKey)));
        }

        // Flatscreen moves the native pointer to the center whenever its capture flag is set.
        private static void SynchronizeCapture(ref bool ____captured)
        {
            if (RoomMenu.HasInput && ____captured)
            {
                ____captured = false;
                restoreCapture = true;
                ShowCursor(true);
            }
            else if (!RoomMenu.HasInput && restoreCapture)
            {
                if (!____captured)
                {
                    ____captured = true;
                    ShowCursor(false);
                }
                restoreCapture = false;
            }
        }

        private static bool AllowMenuKey() => !RoomMenu.HasInput;
    }


    [HarmonyPatch(typeof(ClientSceneManager), "HideOverlayAndFadeIn")]
    private static class MenuScene
    {
        [HarmonyPostfix]
        private static void Capture(ClientSceneManager __instance) => RoomMenu.Scene = __instance;
    }

    [HarmonyPatch(typeof(ClientSaveGameSystem), "OnLoadingSavegamesCompleted")]
    private static class CaptureCampaignSaves
    {
        [HarmonyPostfix]
        private static void Capture(ClientSaveGameSystem __instance) => CampaignSelection.SaveSystem = __instance;
    }

    [HarmonyPatch(typeof(ClientSceneManager), "HideOverlayAndFadeIn")]
    private static class CampaignStart
    {
        private static bool requested;
        [HarmonyPostfix]
        private static void StartCampaign(ClientSceneManager __instance)
        {
            if (requested || !__instance.IsActiveSceneMenu) return;
            requested = true;
            logger.LogInfo("Carregando a campanha 01_Base.");
            __instance.LoadScene("01_Base", false);
        }
    }

    [HarmonyPatch]
    private static class CampaignPlayerLimits
    {
        [HarmonyTargetMethods]
        private static IEnumerable<MethodBase> Targets()
        {
            var network = typeof(Vertigo.AZS2.ServerOrientedNetworkSystem);
            foreach (var kind in new[] { "HumanPlayers", "PlayingPlayers", "Connections" })
            {
                yield return AccessTools.Method(network, "GetMax" + kind + "ForLevel", new[] { typeof(string) });
                yield return AccessTools.Method(network, "GetMax" + kind + "ForCurrentLevel", Type.EmptyTypes);
            }
            yield return AccessTools.DeclaredMethod(typeof(Vertigo.AZS2.Server.ServerNetwork),
                "GetMaxHumanPlayersForLevel", new[] { typeof(string) });
        }

        [HarmonyPostfix]
        private static void RaiseLimit(ref uint __result)
        {
            if (RoomMenu.CampaignRoom) __result = Math.Max(__result, (uint)RoomLobby.Capacity);
        }
    }

    [HarmonyPatch(typeof(Vertigo.AZS2.ServerOrientedNetworkSystem), "StartServer")]
    private static class PcHost
    {
        [HarmonyPrefix]
        private static void ActivateConnector(ServerConfiguration __0)
        {
            if (!RoomMenu.Hosting || __0 == null) return;
            __0.AddTCPUDPDirectServerConnector(port);
            if (RoomMenu.CampaignRoom)
            {
                __0.MaxConnections = Math.Max(__0.MaxConnections, RoomLobby.Capacity);
                logger.LogInfo("Limite de conexões da campanha: " + __0.MaxConnections);
            }
            logger.LogInfo($"Conector TCP/UDP adicionado na porta {port}.");
        }
    }
}
