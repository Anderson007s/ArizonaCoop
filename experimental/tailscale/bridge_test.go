package main

import (
	"context"
	"io"
	"net"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"tailscale.com/tailcfg"
	"tailscale.com/tsnet"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

func TestBridge(t *testing.T) {
	control := &testcontrol.Server{
		DERPMap:        integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1"),
		DNSConfig:      &tailcfg.DNSConfig{Proxied: true},
		MagicDNSDomain: "tail-scale.ts.net",
	}
	control.HTTPTestServer = httptest.NewServer(control)
	t.Cleanup(control.HTTPTestServer.Close)
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()

	startNode := func(name string) (*tsnet.Server, netip.Addr) {
		node := &tsnet.Server{
			Dir: t.TempDir(), Hostname: name, ControlURL: control.HTTPTestServer.URL,
			Ephemeral: true, Logf: logger.Discard, UserLogf: logger.Discard,
		}
		t.Cleanup(func() { _ = node.Close() })
		if _, err := node.Up(ctx); err != nil {
			t.Fatal(err)
		}
		ip, _ := node.TailscaleIPs()
		return node, ip
	}
	host, hostIP := startNode("arizona-host")
	guest, _ := startNode("arizona-guest")

	lobby := echoTCP(t, "lobby:")
	game := echoTCP(t, "game:")
	udp := echoUDP(t, game)
	defer udp.Close()
	hostBridge, err := hostRoom(host, hostIP, port(lobby), port(game))
	if err != nil {
		t.Fatal(err)
	}
	defer hostBridge.Close()
	guestBridge, err := joinRoom(guest, hostIP, 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer guestBridge.Close()

	testEcho(t, "tcp4", guestBridge.localLobby, "AZ3 example\n", "lobby:AZ3 example\n")
	testEcho(t, "tcp4", guestBridge.localGame, "game handshake", "game:game handshake")
	testEcho(t, "udp4", guestBridge.localGame, "first guest datagram", "udp:first guest datagram")
	testEcho(t, "udp4", guestBridge.localGame, "second guest datagram", "udp:second guest datagram")
	t.Log("lobby TCP, game TCP and independent UDP flows reached their local destination over Tailscale")
}

func port(listener net.Listener) uint16 {
	return uint16(listener.Addr().(*net.TCPAddr).Port)
}

func echoTCP(t *testing.T, prefix string) net.Listener {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = listener.Close() })
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				_ = conn.SetDeadline(time.Now().Add(15 * time.Second))
				req, err := io.ReadAll(conn)
				if err == nil {
					_, _ = conn.Write(append([]byte(prefix), req...))
				}
			}()
		}
	}()
	return listener
}

func echoUDP(t *testing.T, game net.Listener) net.PacketConn {
	t.Helper()
	packets, err := net.ListenPacket("udp4", game.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	go func() {
		buffer := make([]byte, 2048)
		for {
			size, addr, err := packets.ReadFrom(buffer)
			if err != nil {
				return
			}
			if _, err := packets.WriteTo(append([]byte("udp:"), buffer[:size]...), addr); err != nil {
				return
			}
		}
	}()
	return packets
}

func testEcho(t *testing.T, network string, endpoint uint16, request, want string) {
	t.Helper()
	conn, err := net.DialTimeout(network, netip.AddrPortFrom(loopback, endpoint).String(), 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(12 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, err := conn.Write([]byte(request)); err != nil {
		t.Fatal(err)
	}
	if tcp, ok := conn.(*net.TCPConn); ok {
		if err := tcp.CloseWrite(); err != nil {
			t.Fatal(err)
		}
	}
	result := make([]byte, len(want))
	if _, err := io.ReadFull(conn, result); err != nil {
		t.Fatalf("%s %q: %v", network, request, err)
	}
	if string(result) != want {
		t.Fatalf("%s: got %q, want %q", network, result, want)
	}
}
