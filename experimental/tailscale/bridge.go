package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/netip"
	"sync"
	"time"

	"tailscale.com/tsnet"
)

const (
	lobbyPort       = 12371
	gamePort        = 12370
	udpIdle         = 45 * time.Second
	maxUDPClients   = 64
	maxDatagramSize = 65535
)

var (
	loopback = netip.MustParseAddr("127.0.0.1")
	tailnet  = netip.MustParsePrefix("100.64.0.0/10")
)

type roomBridge struct {
	ctx       context.Context
	cancel    context.CancelFunc
	workers   sync.WaitGroup
	closeOnce sync.Once
	endpoints []io.Closer

	localLobby uint16
	localGame  uint16
}

func newBridge() *roomBridge {
	ctx, cancel := context.WithCancel(context.Background())
	return &roomBridge{ctx: ctx, cancel: cancel}
}

func (b *roomBridge) Close() {
	b.closeOnce.Do(func() {
		b.cancel()
		for _, endpoint := range b.endpoints {
			_ = endpoint.Close()
		}
		b.workers.Wait()
	})
}

type dialPeer func(context.Context, string, string) (net.Conn, error)

func hostRoom(node *tsnet.Server, host netip.Addr, localLobby, localGame uint16) (*roomBridge, error) {
	return startBridge(host, lobbyPort, gamePort, loopback, localLobby, localGame,
		node.Listen, node.ListenPacket, (&net.Dialer{}).DialContext)
}

func joinRoom(node *tsnet.Server, peer netip.Addr, localLobby, localGame uint16) (*roomBridge, error) {
	if !tailnet.Contains(peer) {
		return nil, fmt.Errorf("invalid peer IPv4 for a Tailscale room")
	}
	return startBridge(loopback, localLobby, localGame, peer, lobbyPort, gamePort,
		net.Listen, net.ListenPacket, node.Dial)
}

func startBridge(
	listenIP netip.Addr, listenLobby, listenGame uint16, peer netip.Addr, peerLobby, peerGame uint16,
	listenTCP func(string, string) (net.Listener, error),
	listenUDP func(string, string) (net.PacketConn, error),
	dial dialPeer,
) (*roomBridge, error) {
	b := newBridge()
	lobby, err := listenTCP("tcp4", netip.AddrPortFrom(listenIP, listenLobby).String())
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("lobby TCP: %w", err)
	}
	b.endpoints = append(b.endpoints, lobby)
	lobbyAddress, err := netip.ParseAddrPort(lobby.Addr().String())
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("lobby listen address: %w", err)
	}
	b.localLobby = lobbyAddress.Port()

	game, err := listenTCP("tcp4", netip.AddrPortFrom(listenIP, listenGame).String())
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("game TCP: %w", err)
	}
	b.endpoints = append(b.endpoints, game)
	gameAddress, err := netip.ParseAddrPort(game.Addr().String())
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("game listen address: %w", err)
	}
	b.localGame = gameAddress.Port()

	packets, err := listenUDP("udp4", netip.AddrPortFrom(listenIP, b.localGame).String())
	if err != nil {
		b.Close()
		return nil, fmt.Errorf("game UDP: %w", err)
	}
	b.endpoints = append(b.endpoints, packets)

	b.workers.Go(func() { b.forwardTCP(lobby, dial, netip.AddrPortFrom(peer, peerLobby).String()) })
	b.workers.Go(func() { b.forwardTCP(game, dial, netip.AddrPortFrom(peer, peerGame).String()) })
	b.workers.Go(func() { b.forwardUDP(packets, dial, netip.AddrPortFrom(peer, peerGame).String()) })
	return b, nil
}

func (b *roomBridge) connect(dial dialPeer, network, peer string) (net.Conn, error) {
	ctx, cancel := context.WithTimeout(b.ctx, 8*time.Second)
	defer cancel()
	return dial(ctx, network, peer)
}

func (b *roomBridge) forwardTCP(listener net.Listener, dial dialPeer, peer string) {
	for {
		in, err := listener.Accept()
		if err != nil {
			return
		}
		b.workers.Go(func() {
			defer in.Close()
			stopIn := context.AfterFunc(b.ctx, func() { _ = in.Close() })
			defer stopIn()

			out, err := b.connect(dial, "tcp4", peer)
			if err != nil {
				return
			}
			defer out.Close()
			stopOut := context.AfterFunc(b.ctx, func() { _ = out.Close() })
			defer stopOut()

			var copies sync.WaitGroup
			copies.Go(func() { copyTCP(out, in) })
			copyTCP(in, out)
			copies.Wait()
		})
	}
}

func copyTCP(to, from net.Conn) {
	_, _ = io.Copy(to, from)
	if halfClose, ok := to.(interface{ CloseWrite() error }); ok {
		_ = halfClose.CloseWrite()
		return
	}
	_ = to.Close()
}

func (b *roomBridge) forwardUDP(listener net.PacketConn, dial dialPeer, peer string) {
	var mu sync.Mutex
	clients := make(map[string]net.Conn)
	buffer := make([]byte, maxDatagramSize)

	for {
		size, source, err := listener.ReadFrom(buffer)
		if err != nil {
			return
		}
		key := source.String()
		mu.Lock()
		conn, exists := clients[key]
		full := len(clients) >= maxUDPClients
		mu.Unlock()

		if !exists {
			if full {
				continue
			}
			conn, err = b.connect(dial, "udp4", peer)
			if err != nil {
				continue
			}
			mu.Lock()
			clients[key] = conn
			mu.Unlock()
			b.workers.Go(func() {
				defer conn.Close()
				defer func() {
					mu.Lock()
					delete(clients, key)
					mu.Unlock()
				}()
				stop := context.AfterFunc(b.ctx, func() { _ = conn.Close() })
				defer stop()
				reply := make([]byte, maxDatagramSize)
				for {
					_ = conn.SetReadDeadline(time.Now().Add(udpIdle))
					read, err := conn.Read(reply)
					if err != nil {
						return
					}
					if _, err := listener.WriteTo(reply[:read], source); err != nil {
						return
					}
				}
			})
		}
		_ = conn.SetReadDeadline(time.Now().Add(udpIdle))
		_ = conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
		if _, err := conn.Write(buffer[:size]); err != nil {
			_ = conn.Close()
		}
	}
}
