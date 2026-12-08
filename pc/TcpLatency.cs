using System;
using System.Runtime.InteropServices;
using System.Threading;
using HarmonyLib;
using Vertigo.Networking;

[HarmonyPatch(typeof(TCPUDPConnection), "GetRoundTripTime")]
internal static class TcpLatency
{
    private const uint SioTcpInfo = 0xD8000027;
    private static int logged;

    [StructLayout(LayoutKind.Explicit, Size = 88)]
    private struct TcpInfoV0
    {
        [FieldOffset(20)] public uint RttUs;
    }

    [DllImport("Ws2_32.dll", SetLastError = true)]
    private static extern int WSAIoctl(IntPtr socket, uint code,
        ref uint version, uint versionSize, out TcpInfoV0 info, uint infoSize,
        out uint received, IntPtr overlapped, IntPtr completion);

    internal static int ReadMilliseconds(IntPtr socket)
    {
        uint version = 0;
        if (socket == IntPtr.Zero || socket == new IntPtr(-1) ||
            WSAIoctl(socket, SioTcpInfo, ref version, 4, out var info, 88, out var received, IntPtr.Zero, IntPtr.Zero) != 0 ||
            received < 24 || info.RttUs == 0)
            return 0;
        return (int)Math.Max(1, (info.RttUs + 500UL) / 1000);
    }

    [HarmonyPrefix]
    private static bool ReadSocket(TCPUDPConnection __instance, ref int __result)
    {
        if (!RoomMenu.Hosting && RoomMenu.JoinHost == null) return true;
        var socket = __instance.tcpClient?.Client;
        __result = socket == null ? 0 : ReadMilliseconds(socket.Handle);
        if (__result > 0 && Interlocked.Exchange(ref logged, 1) == 0)
            ArizonaCoop.Report($"Latencia do TCP da campanha: {__result} ms.");
        return false;
    }
}
