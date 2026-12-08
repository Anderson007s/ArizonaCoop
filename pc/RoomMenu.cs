using System;
using System.Collections.Generic;
using Vertigo.AZS2;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using UnityEngine;
using Vertigo.AZS2.Client;

public sealed class RoomMenu : MonoBehaviour
{
    internal static ClientSceneManager Scene;
    internal static ushort GamePort;
    internal static bool Hosting;
    internal static bool CampaignRoom;
    internal static string InitialCode;
    internal static IPAddress InitialHost;
    internal static string JoinHost;
    internal static ushort JoinPort;
    private RoomGuest guest;
    private string invite = "";
    private bool admittedReported, startReported;
    private RoomLobby room;
    private IPAddress[] addresses = Array.Empty<IPAddress>();
    private int addressIndex;
    private string status = "";
    private IReadOnlyList<CampaignChapter> chapters;
    private CampaignSelection resume, selection;
    private CampaignChapter pendingChapter;
    private int chapterPage, campaignIndex;
    private const int ChaptersPerPage = 4;
    private bool open, starting, seenGameplay, selectingHorde;
    private long deadline;
    private CursorLockMode previousLock;
    private bool previousCursor;
    private bool ownsCursor;

    public RoomMenu(IntPtr pointer) : base(pointer) { }

    private bool AtMenu => Scene != null && Scene.IsActiveSceneMenu;

    public void Update()
    {
        if (!string.IsNullOrEmpty(InitialCode))
        {
            invite = InitialCode;
            InitialCode = null;
            open = true;
            RefreshAddresses();
            Join();
        }
        CheckGuest();
        if (InitialHost != null && AtMenu)
        {
            var address = InitialHost;
            InitialHost = null;
            LoadGuestCampaign(address, GamePort);
        }
        if ((Scene == null || AtMenu) && !starting && Input.GetKeyDown(KeyCode.F8))
        {
            open = !open;
            SetCursor(open);
            if (open) RefreshAddresses();
        }

        if (room != null)
        {
            try { room.Tick(); }
            catch (SocketException error) { CloseRoom("Lobby indisponivel: " + error.SocketErrorCode); }
        }

        if (starting)
        {
            if (!AtMenu) seenGameplay = true;
            if (seenGameplay && AtMenu)
            {
                starting = false;
                Hosting = false;
                CampaignRoom = false;
                JoinHost = null;
                CloseRoom("Sessao encerrada.");
            }
            else if (room != null && seenGameplay && GameListening())
            {
                var delivered = room.StartGuests(GamePort, selection.Chapter.Scene);
                ArizonaCoop.Report(delivered + " convidado(s) liberado(s) para " + selection.Chapter.Scene + ".");
                CloseRoom(delivered > 0 ? "" : "Os convidados saíram antes de iniciar.");
            }
            else if (Environment.TickCount64 > deadline && room != null)
            {
                CloseRoom("O servidor da partida nao abriu a porta.");
                if (!seenGameplay)
                {
                    starting = false;
                    Hosting = false;
                    CampaignRoom = false;
                }
            }
        }

        if (!starting && Scene != null && !AtMenu)
        {
            if (room != null) CloseRoom("Sala encerrada ao sair do menu.");
            if (ownsCursor) SetCursor(false);
            open = false;
        }
    }

    public void OnGUI()
    {
        if (starting)
        {
            if (room != null) GUI.Label(new Rect(20, 20, 410, 42), "Preparando o servidor da partida...");
            return;
        }
        if (Scene != null && !AtMenu) return;
        if (!open)
        {
            if (GUI.Button(new Rect(20, 20, 240, 42), "Multiplayer mod  [F8]")) Open();
            return;
        }
        float width = Math.Min(470, Screen.width - 24);
        GUILayout.BeginArea(new Rect(12, 12, width, Math.Min(410, Screen.height - 24)), GUI.skin.box);
        GUILayout.Label("Arizona Sunshine  /  Multiplayer");
        if (guest != null)
        {
            GUILayout.Label(guest.StartSignal.IsCompletedSuccessfully ? "Anfitriao iniciou. Aguardando o jogo do PC." :
                guest.Admitted ? "Na sala  |  Aguardando o anfitriao" : "Entrando na sala...");
            if (GUILayout.Button("Sair da sala")) LeaveGuest();
        }
        else if (room == null && chapters != null)
        {
            DrawCampaign();
        }
        else if (room == null)
        {
            GUILayout.Label("Entrar com codigo");
            invite = GUILayout.TextField(invite, 24);
            if (GUILayout.Button("Entrar na sala", GUILayout.Height(38))) Join();

            if (addresses.Length > 0)
            {
                if (GUILayout.Button("Endereco: " + addresses[addressIndex], GUILayout.Height(38)))
                    addressIndex = (addressIndex + 1) % addresses.Length;
                if (GUILayout.Button("Multiplayer mod", GUILayout.Height(42)))
                {
                    selectingHorde = false;
                    OpenCampaign();
                }
                if (GUILayout.Button("Modo Horda", GUILayout.Height(42)))
                {
                    selectingHorde = true;
                    OpenCampaign();
                }
            }
            else
            {
                GUILayout.Label("Conecte o PC a LAN ou ao Tailscale.");
                if (GUILayout.Button("Atualizar enderecos")) RefreshAddresses();
            }
        }
        else
        {
            GUILayout.Label("Codigo da sala");
            GUILayout.TextField(room.Code);
            GUILayout.Label($"{room.PlayerCount} / {RoomLobby.Capacity}  |  " +
                (room.PlayerCount > 1 ? "Jogadores no lobby" : "Esperando convidados"));
            var chapter = selection.Chapter;
            GUILayout.Label(chapter.IsHorde ? $"Modo Horda | {chapter.Label}" :
                $"{chapter.Label} | {CampaignSelection.Difficulties[(int)selection.Difficulty]}");
            if (room.PlayerCount > 1 && !room.CanStart(selection.Chapter.Scene))
                GUILayout.Label("O convidado precisa atualizar o mod.");
            if (!AtMenu) GUILayout.Label("Aguardando o menu principal do jogo.");
            GUI.enabled = room.CanStart(selection.Chapter.Scene) && AtMenu;
            if (GUILayout.Button(chapter.IsHorde ? "Iniciar Horda" : "Iniciar campanha", GUILayout.Height(42))) StartCampaign();
            GUI.enabled = true;
            if (GUILayout.Button("Encerrar sala"))
            {
                CloseRoom("");
                OpenCampaign();
            }
        }
        if (status.Length > 0) GUILayout.Label(status);
        if (GUILayout.Button("Fechar painel"))
        {
            open = false;
            SetCursor(false);
        }
        GUILayout.EndArea();
    }

    private void Open()
    {
        open = true;
        RefreshAddresses();
        SetCursor(true);
    }

    private void RefreshAddresses()
    {
        addresses = RoomLobby.HostAddresses();
        addressIndex = 0;
    }

    private void OpenCampaign()
    {
        try
        {
            var mode = selectingHorde ? EGameplayGameModes.Horde : CampaignSelection.Modes[campaignIndex];
            var catalog = CampaignSelection.Chapters(mode);
            resume = selectingHorde ? null : CampaignSelection.LatestSave(catalog);
            chapterPage = 0;
            chapters = catalog;
            pendingChapter = null;
            status = "";
        }
        catch (Exception error) { status = "Campanha indisponível: " + error.Message; }
    }

    private void DrawCampaign()
    {
        if (pendingChapter != null)
        {
            GUILayout.Label("Dificuldade — Fase " + pendingChapter.Number);
            for (var difficulty = 0; difficulty < CampaignSelection.Difficulties.Length; difficulty++)
            {
                if (!GUILayout.Button(CampaignSelection.Difficulties[difficulty], GUILayout.Height(34))) continue;
                selection = new CampaignSelection(pendingChapter, (EGameplayDifficulty)difficulty);
                Create();
                return;
            }
            if (GUILayout.Button("Voltar")) pendingChapter = null;
            return;
        }

        GUILayout.Label(selectingHorde ? "Modo Horda" : "Campanha cooperativa");
        if (!selectingHorde)
        {
            if (GUILayout.Button(CampaignSelection.CampaignNames[campaignIndex] + "  ›", GUILayout.Height(34)))
            {
                campaignIndex = (campaignIndex + 1) % CampaignSelection.Modes.Length;
                OpenCampaign();
                return;
            }
            GUI.enabled = resume != null;
            if (GUILayout.Button(resume == null ? "Continuar · Sem save" : "Continuar · Fase " + resume.Chapter.Number,
                GUILayout.Height(35)))
            {
                selection = resume;
                Create();
                GUI.enabled = true;
                return;
            }
            GUI.enabled = true;
        }
        var offset = chapterPage * ChaptersPerPage;
        if (chapters.Count == 0) GUILayout.Label("Conteúdo indisponível nesta instalação.");
        for (var i = offset; i < Math.Min(offset + ChaptersPerPage, chapters.Count); i++)
        {
            var chapter = chapters[i];
            GUI.enabled = CampaignSelection.SaveSystem != null;
            if (!GUILayout.Button(chapter.Label, GUILayout.Height(32))) continue;
            GUI.enabled = true;
            if (chapter.IsHorde)
            {
                selection = new CampaignSelection(chapter, default);
                Create();
                return;
            }
            pendingChapter = chapter;
        }
        GUILayout.BeginHorizontal();
        GUI.enabled = chapterPage > 0;
        if (GUILayout.Button("Anteriores")) chapterPage--;
        GUI.enabled = true;
        if (GUILayout.Button("Voltar")) chapters = null;
        else
        {
            GUI.enabled = offset + ChaptersPerPage < chapters.Count;
            if (GUILayout.Button(selectingHorde ? "Mais mapas" : "Mais fases")) chapterPage++;
        }
        GUI.enabled = true;
        GUILayout.EndHorizontal();
    }

    private void Create()
    {
        try
        {
            room = new RoomLobby(addresses[addressIndex]);
            chapters = null;
            pendingChapter = null;
            status = "Compartilhe o codigo com o convidado.";
        }
        catch (SocketException error) { status = "Falha ao abrir o lobby: " + error.SocketErrorCode; }
    }

    private void Join()
    {
        if (guest != null || room != null) return;
        try
        {
            guest = new RoomGuest(invite);
            admittedReported = false;
            startReported = false;
            status = "";
        }
        catch (ArgumentException error) { status = error.Message; }
    }

    private void CheckGuest()
    {
        if (guest == null) return;
        if (guest.Admitted && !admittedReported)
        {
            admittedReported = true;
            ArizonaCoop.Report("PC entrou no lobby. Aguardando o anfitriao.");
        }
        var signal = guest.StartSignal;
        if (!signal.IsCompleted) return;
        if (!signal.IsCompletedSuccessfully)
        {
            status = signal.Exception?.GetBaseException().Message ?? "O anfitriao nao respondeu.";
            ArizonaCoop.Report("Lobby: " + status);
            LeaveGuest();
            return;
        }
        if (!startReported)
        {
            startReported = true;
            ArizonaCoop.Report("Anfitriao iniciou a partida. Aguardando o jogo do PC ficar pronto.");
        }
        if (!AtMenu) return;
        var address = guest.Host;
        var launch = signal.Result;
        LeaveGuest();
        LoadGuestCampaign(address, launch.Port, launch.Scene);
    }

    private void LoadGuestCampaign(IPAddress address, ushort gamePort, string level = RoomLaunch.FirstScene)
    {
        JoinHost = address.ToString();
        CampaignRoom = true;
        JoinPort = gamePort;
        starting = true;
        seenGameplay = false;
        deadline = Environment.TickCount64 + 120000;
        SetCursor(false);
        try
        {
            if (!CampaignSelection.HasScene(level))
                throw new InvalidOperationException("A fase solicitada não existe nesta versão do jogo.");
            ArizonaCoop.Report("Lobby liberado. Carregando " + level + " no PC.");
            Scene.LoadScene(level, false);
        }
        catch (Exception error)
        {
            starting = false;
            CampaignRoom = false;
            JoinHost = null;
            status = "Falha ao carregar a partida: " + error.Message;
            ArizonaCoop.Report(status);
        }
    }

    private void LeaveGuest()
    {
        guest?.Dispose();
        guest = null;
    }

    private void StartCampaign()
    {
        if (room == null || !room.CanStart(selection.Chapter.Scene) || !AtMenu) return;
        seenGameplay = false;
        starting = true;
        Hosting = true;
        CampaignRoom = true;
        deadline = Environment.TickCount64 + 120000;
        SetCursor(false);
        try { selection.Start(); }
        catch (Exception error)
        {
            starting = false;
            Hosting = false;
            CampaignRoom = false;
            status = "Falha ao carregar campanha: " + error.Message;
        }
    }

    private static bool GameListening()
    {
        foreach (var listener in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners())
            if (listener.Port == GamePort) return true;
        return false;
    }

    private void CloseRoom(string message)
    {
        room?.Dispose();
        room = null;
        status = message;
    }

    private void SetCursor(bool show)
    {
        if (show && !ownsCursor)
        {
            previousLock = Cursor.lockState;
            previousCursor = Cursor.visible;
        }
        if (show || ownsCursor)
        {
            Cursor.lockState = show ? CursorLockMode.None : previousLock;
            Cursor.visible = show || previousCursor;
        }
        ownsCursor = show;
    }

    public void OnDestroy()
    {
        SetCursor(false);
        CloseRoom("");
        LeaveGuest();
        Hosting = false;
        CampaignRoom = false;
        JoinHost = null;
    }
}
