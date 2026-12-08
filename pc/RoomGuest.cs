using System;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

internal readonly struct RoomLaunch
{
    public const string FirstScene = "01_Base";
    public ushort Port { get; }
    public string Scene { get; }

    public RoomLaunch(ushort port, string scene)
    {
        Port = port;
        Scene = scene;
    }

    public static bool ValidSceneToken(string scene)
    {
        if (string.IsNullOrEmpty(scene) || scene.Length > 64) return false;
        foreach (var character in scene)
            if (!(character >= 'A' && character <= 'Z') && !(character >= 'a' && character <= 'z') &&
                !(character >= '0' && character <= '9') && character != '_') return false;
        return true;
    }
}

internal sealed class RoomGuest : IDisposable
{
    private readonly CancellationTokenSource lifetime = new CancellationTokenSource();
    public IPAddress Host { get; }
    public Task<RoomLaunch> StartSignal { get; }
    public volatile bool Admitted;

    public RoomGuest(string code)
    {
        var digits = code.Trim().Replace("-", "").Replace(" ", "");
        if (digits.Length != 16 || !uint.TryParse(digits.Substring(0, 10), NumberStyles.None, CultureInfo.InvariantCulture, out var address) ||
            !uint.TryParse(digits.Substring(10), NumberStyles.None, CultureInfo.InvariantCulture, out _))
            throw new ArgumentException("Informe o codigo de 16 digitos.");
        Host = new IPAddress(new[] { (byte)(address >> 24), (byte)(address >> 16), (byte)(address >> 8), (byte)address });
        if (!RoomLobby.PrivateIPv4(Host)) throw new ArgumentException("Endereco do codigo invalido.");
        StartSignal = WaitForStart(digits.Substring(10));
    }

    private async Task<RoomLaunch> WaitForStart(string pin)
    {
        var cancel = lifetime.Token;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancel);
        deadline.CancelAfter(TimeSpan.FromSeconds(12));
        for (var version = 2; version >= 1; version--)
        {
            using var client = new TcpClient(AddressFamily.InterNetwork);
            await client.ConnectAsync(Host, RoomLobby.Port, deadline.Token).ConfigureAwait(false);
            using var stream = client.GetStream();
            var request = Encoding.ASCII.GetBytes("AZ" + version + " " + pin + "\n");
            await stream.WriteAsync(request, 0, request.Length, deadline.Token).ConfigureAwait(false);
            var reply = (await Read(stream, 1, deadline.Token).ConfigureAwait(false))[0];
            if (reply == 'I' && version == 2) continue;
            if (reply != 'W') throw new IOException(reply == 'F' ? "Sala cheia." : "Codigo recusado.");
            Admitted = true;
            var signal = await Read(stream, 6, cancel).ConfigureAwait(false);
            if (!ushort.TryParse(Encoding.ASCII.GetString(signal, 1, 5), NumberStyles.None, CultureInfo.InvariantCulture, out var port) ||
                port < 1024 || port == RoomLobby.Port)
                throw new IOException("Resposta de partida invalida.");
            if (signal[0] == 'S') return new RoomLaunch(port, RoomLaunch.FirstScene);
            if (signal[0] != 'L' || version != 2) throw new IOException("Resposta de partida invalida.");

            var size = Encoding.ASCII.GetString(await Read(stream, 2, cancel).ConfigureAwait(false));
            if (!int.TryParse(size, NumberStyles.None, CultureInfo.InvariantCulture, out var length) || length < 1 || length > 64)
                throw new IOException("Fase da sala invalida.");
            var scene = Encoding.ASCII.GetString(await Read(stream, length, cancel).ConfigureAwait(false));
            if (!RoomLaunch.ValidSceneToken(scene)) throw new IOException("Fase da sala invalida.");
            return new RoomLaunch(port, scene);
        }
        throw new IOException("Codigo recusado.");
    }

    private static async Task<byte[]> Read(NetworkStream stream, int length, CancellationToken cancel)
    {
        var result = new byte[length];
        var offset = 0;
        while (offset < length)
        {
            var count = await stream.ReadAsync(result, offset, length - offset, cancel).ConfigureAwait(false);
            if (count == 0) throw new IOException("O anfitriao encerrou a sala.");
            offset += count;
        }
        return result;
    }

    public void Dispose()
    {
        lifetime.Cancel();
        lifetime.Dispose();
        if (StartSignal.IsFaulted) _ = StartSignal.Exception;
        else if (!StartSignal.IsCompleted)
            _ = StartSignal.ContinueWith(task => { _ = task.Exception; }, TaskContinuationOptions.OnlyOnFaulted);
    }
}
