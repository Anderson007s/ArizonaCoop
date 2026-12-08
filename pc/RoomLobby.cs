using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

internal sealed class RoomLobby : IDisposable
{
    public const int Port = 12371;
    public const int Capacity = 4;
    private readonly TcpListener listener;
    private readonly List<Handshake> waiting = new List<Handshake>();
    private readonly string pin = RandomNumberGenerator.GetInt32(1000000).ToString("D6", CultureInfo.InvariantCulture);
    private readonly List<Guest> guests = new List<Guest>();
    public int PlayerCount => 1 + guests.Count;
    public bool CanStart(string scene)
    {
        var minimum = scene.StartsWith("Horde_", StringComparison.Ordinal) ? 3 : scene == RoomLaunch.FirstScene ? 1 : 2;
        return guests.Count != 0 && guests.TrueForAll(guest => guest.Version >= minimum);
    }
    public string Code { get; }

    private sealed class Guest
    {
        public TcpClient Client;
        public int Version;
    }

    private sealed class Handshake
    {
        public TcpClient Client;
        public readonly byte[] Request = new byte[11];
        public int Length;
        public readonly long Deadline = Environment.TickCount64 + 8000;
    }

    public RoomLobby(IPAddress address)
    {
        var bytes = address.GetAddressBytes();
        uint number = ((uint)bytes[0] << 24) | ((uint)bytes[1] << 16) | ((uint)bytes[2] << 8) | bytes[3];
        var code = number.ToString("D10", CultureInfo.InvariantCulture) + pin;
        Code = string.Join("-", code.Substring(0, 4), code.Substring(4, 4), code.Substring(8, 4), code.Substring(12, 4));
        listener = new TcpListener(address, Port);
        listener.Start(8);
    }

    public void Tick()
    {
        for (var i = guests.Count - 1; i >= 0; i--)
        {
            var client = guests[i].Client;
            var socket = client.Client;
            if (!socket.Poll(0, SelectMode.SelectRead) && !socket.Poll(0, SelectMode.SelectError)) continue;
            client.Dispose();
            guests.RemoveAt(i);
        }

        for (var count = 0; count < 4 && listener.Pending(); count++)
        {
            var client = listener.AcceptTcpClient();
            client.NoDelay = true;
            client.Client.Blocking = false;
            if (waiting.Count < 8)
                waiting.Add(new Handshake { Client = client });
            else
                client.Dispose();
        }

        for (int i = waiting.Count - 1; i >= 0; i--)
        {
            var attempt = waiting[i];
            bool accepted = false;
            int version = 0;
            try
            {
                var socket = attempt.Client.Client;
                if (Environment.TickCount64 < attempt.Deadline)
                {
                    if (!socket.Poll(0, SelectMode.SelectRead)) continue;
                    var read = socket.Receive(attempt.Request, attempt.Length, attempt.Request.Length - attempt.Length, SocketFlags.None);
                    if (read > 0)
                    {
                        attempt.Length += read;
                        if (attempt.Length < attempt.Request.Length) continue;
                        var request = Encoding.ASCII.GetString(attempt.Request);
                        var requestedVersion = request[2] - '0';
                        if (requestedVersion >= 1 && requestedVersion <= 3 &&
                            request == "AZ" + requestedVersion + " " + pin + "\n")
                            version = requestedVersion;
                        var reply = version == 0 ? 'I' : PlayerCount < Capacity ? 'W' : 'F';
                        Send(attempt.Client, reply.ToString());
                        accepted = reply == 'W';
                    }
                }
            }
            catch (SocketException) { }
            waiting.RemoveAt(i);
            if (accepted)
            {
                guests.Add(new Guest { Client = attempt.Client, Version = version });
            }
            else attempt.Client.Dispose();
        }
    }

    public int StartGuests(ushort gamePort, string scene)
    {
        if (!CanStart(scene) || !RoomLaunch.ValidSceneToken(scene)) return 0;
        var port = gamePort.ToString("D5", CultureInfo.InvariantCulture);
        var selectedScene = "L" + port + scene.Length.ToString("D2", CultureInfo.InvariantCulture) + scene;
        var delivered = 0;
        foreach (var guest in guests)
        {
            try
            {
                Send(guest.Client, guest.Version >= 2 ? selectedScene : "S" + port);
                delivered++;
                guest.Client.Client.Shutdown(SocketShutdown.Send);
            }
            catch (SocketException) { }
        }
        return delivered;
    }

    private static void Send(TcpClient client, string message)
    {
        var bytes = Encoding.ASCII.GetBytes(message);
        if (client.Client.Send(bytes) != bytes.Length) throw new SocketException((int)SocketError.WouldBlock);
    }

    public void Dispose()
    {
        listener.Stop();
        foreach (var guest in guests) guest.Client.Dispose();
        guests.Clear();
        foreach (var attempt in waiting) attempt.Client.Dispose();
        waiting.Clear();
    }

    public static bool PrivateIPv4(IPAddress address)
    {
        if (address.AddressFamily != AddressFamily.InterNetwork) return false;
        var b = address.GetAddressBytes();
        return b[0] == 10 || (b[0] == 172 && b[1] >= 16 && b[1] <= 31) ||
            (b[0] == 192 && b[1] == 168) || (b[0] == 100 && b[1] >= 64 && b[1] <= 127);
    }

    public static IPAddress[] HostAddresses()
    {
        var vpn = new List<IPAddress>();
        var lan = new List<IPAddress>();
        foreach (var adapter in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (adapter.OperationalStatus != OperationalStatus.Up) continue;
            foreach (var unicast in adapter.GetIPProperties().UnicastAddresses)
            {
                var address = unicast.Address;
                if (!PrivateIPv4(address)) continue;
                if (address.GetAddressBytes()[0] == 100) vpn.Add(address);
                else if (adapter.NetworkInterfaceType == NetworkInterfaceType.Ethernet ||
                         adapter.NetworkInterfaceType == NetworkInterfaceType.Wireless80211)
                    lan.Add(address);
            }
        }
        vpn.AddRange(lan);
        return vpn.ToArray();
    }
}
