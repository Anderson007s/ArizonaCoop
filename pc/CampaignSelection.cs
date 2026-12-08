using System;
using System.Collections.Generic;
using Vertigo;
using Vertigo.AZS2;
using Vertigo.AZS2.Client;

internal sealed class CampaignChapter
{
    internal int Number { get; }
    internal string Scene { get; }
    internal int LevelId { get; }
    internal EGameplayGameModes Mode { get; }
    internal bool IsHorde => Mode == EGameplayGameModes.Horde;
    internal string Label => IsHorde ? Scene switch
    {
        "Horde_Canyon" => "Canyon",
        "Horde_TrailerPark" => "Trailer Park",
        "Horde_Undeadvalley" => "Undead Valley",
        "Horde_OldMine" => "Old Mine",
        _ => Scene,
    } : "Fase " + Number;

    internal CampaignChapter(int number, string scene, int levelId, EGameplayGameModes mode)
    {
        Number = number;
        Scene = scene;
        LevelId = levelId;
        Mode = mode;
    }
}

internal sealed class CampaignSelection
{
    internal static ClientSaveGameSystem SaveSystem;
    internal static readonly EGameplayGameModes[] Modes =
        { EGameplayGameModes.CampaignAS1, EGameplayGameModes.DeadmanDLC, EGameplayGameModes.DamnedDLC };
    internal static readonly string[] CampaignNames = { "Arizona Sunshine", "Dead Man", "The Damned" };
    internal static readonly string[] Difficulties = { "Fácil", "Normal", "Difícil", "Muito difícil" };

    internal CampaignChapter Chapter { get; }
    internal EGameplayDifficulty Difficulty { get; }
    internal int? ResumeSlot { get; private set; }

    internal CampaignSelection(CampaignChapter chapter, EGameplayDifficulty difficulty, int? resumeSlot = null)
    {
        Chapter = chapter;
        Difficulty = difficulty;
        ResumeSlot = resumeSlot;
    }

    internal static IReadOnlyList<CampaignChapter> Chapters(EGameplayGameModes mode)
    {
        var scenes = GameplayLevels.GetVertigoScenesForGameMode(mode);
        var chapters = new List<CampaignChapter>();
        if (scenes == null) return chapters;
        for (var index = 0; index < scenes.Length; index++)
        {
            var scene = scenes[index].SceneName;
            if (!RoomLaunch.ValidSceneToken(scene) || !LevelSettingsTO.TryGetLevelSettings(scene, out var settings))
                continue;
            var id = unchecked((int)settings.ID);
            chapters.Add(new CampaignChapter(index + 1, scene, id, mode));
        }
        return chapters;
    }

    internal static bool HasScene(string scene)
    {
        if (scene == RoomLaunch.FirstScene) return true;
        foreach (var mode in Modes)
            foreach (var chapter in Chapters(mode))
                if (chapter.Scene == scene) return true;
        foreach (var map in Chapters(EGameplayGameModes.Horde))
            if (map.Scene == scene) return true;
        return false;
    }

    private static SaveTypeTO SaveType(EGameplayGameModes mode)
    {
        if (!SaveTypeTO.TryGetSaveTypeForGameMode(mode, out var type))
            throw new InvalidOperationException("O tipo de save da campanha ainda não carregou.");
        return type;
    }

    internal static CampaignSelection LatestSave(IReadOnlyList<CampaignChapter> chapters)
    {
        if (SaveSystem == null || chapters.Count == 0) return null;
        var saveType = unchecked((int)SaveType(chapters[0].Mode).ID);
        CampaignSelection latest = null;
        long latestTicks = long.MinValue;
        var saves = SaveSystem.Savegames.TryCast<Il2CppSystem.Collections.Generic.List<GameStateTO>>();
        if (saves == null) return null;
        for (var i = 0; i < saves.Count; i++)
        {
            var save = saves[i];
            if (save == null || save.saveTypeID != saveType || save.lastPlayedDate.Ticks <= latestTicks) continue;
            foreach (var chapter in chapters)
            {
                if (chapter.LevelId != save.levelCellID) continue;
                latest = new CampaignSelection(chapter, save.difficulty, save.slot);
                latestTicks = save.lastPlayedDate.Ticks;
                break;
            }
        }
        return latest;
    }

    internal void Start()
    {
        if (Chapter.IsHorde)
        {
            var switcher = SaveSystem?.sceneSwitcherSystem;
            if (switcher == null || !switcher.TrySwitchScene(Chapter.Scene, false, false))
                throw new InvalidOperationException("O jogo recusou o carregamento do mapa de Horda.");
            return;
        }
        var service = SaveSystem ?? throw new InvalidOperationException("Os saves da campanha ainda não carregaram.");
        var saveType = SaveType(Chapter.Mode);
        GameStateTO save;
        if (ResumeSlot.HasValue)
        {
            if (!service.TryGetSaveGameForSlot(ResumeSlot.Value, unchecked((int)saveType.ID), out save) ||
                save == null || save.levelCellID != Chapter.LevelId)
                throw new InvalidOperationException("O save mudou. Selecione Continuar novamente.");
        }
        else
        {
            save = service.Add(saveType) ?? throw new InvalidOperationException("O jogo não criou o save da campanha.");
            save.levelCellID = Chapter.LevelId;
            save.difficulty = Difficulty;
            ResumeSlot = save.slot;
        }
        if (!service.LoadAsync(save)) throw new InvalidOperationException("O jogo recusou o carregamento do save.");
    }
}
