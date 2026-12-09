package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"runtime"
	"time"

	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
)

type workerRequest struct {
	Action string `json:"action"`
	Peer   string `json:"peer"`
	Port   uint16 `json:"port"`
}

type response struct {
	IP        string `json:"ip,omitempty"`
	State     string `json:"state,omitempty"`
	AuthURL   string `json:"authUrl,omitempty"`
	LobbyPort uint16 `json:"lobbyPort,omitempty"`
	GamePort  uint16 `json:"gamePort,omitempty"`
	Error     string `json:"error,omitempty"`
}

func startNode(node *tsnet.Server) (err error) {
	defer func() {
		if failure := recover(); failure != nil {
			err = fmt.Errorf("Tailscale startup failed: %v", failure)
		}
	}()
	if runtime.GOOS == "android" {
		if err := os.Setenv("TS_LOGS_DIR", node.Dir); err != nil {
			return err
		}
	}
	return node.Start()
}

func main() {
	if len(os.Args) != 2 || !filepath.IsAbs(os.Args[1]) {
		fmt.Fprintln(os.Stderr, "expected the private application directory")
		os.Exit(2)
	}
	if err := runWorker(os.Args[1]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func runWorker(directory string) error {
	listener, err := net.Listen("unix", filepath.Join(directory, "ts.sock"))
	if err != nil {
		return err
	}
	defer listener.Close()
	go func() {
		// The parent's pipe closes if the game exits or crashes.
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = listener.Close()
	}()
	state := filepath.Join(directory, "tailscale")
	if err := os.MkdirAll(state, 0700); err != nil {
		return err
	}
	node := &tsnet.Server{Dir: state, Hostname: "arizona-quest", Logf: logger.Discard, UserLogf: logger.Discard}
	defer node.Close()
	startupError := startNode(node)
	var room *roomBridge
	defer func() {
		if room != nil {
			room.Close()
		}
	}()
	handle := func(request workerRequest) (response, error) {
		if startupError != nil {
			return response{}, startupError
		}
		ip, _ := node.TailscaleIPs()
		switch request.Action {
		case "status":
			local, err := node.LocalClient()
			if err != nil {
				return response{}, err
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			status, err := local.StatusWithoutPeers(ctx)
			if err != nil {
				return response{}, err
			}
			result := response{State: status.BackendState, AuthURL: status.AuthURL}
			if ip.Is4() {
				result.IP = ip.String()
			}
			return result, nil
		case "stop":
			if room != nil {
				room.Close()
				room = nil
			}
			return response{}, nil
		case "host", "join":
			if room != nil || !ip.Is4() {
				return response{}, errors.New("connect Tailscale and close the previous room first")
			}
			var err error
			if request.Action == "host" {
				if request.Port < 1024 || request.Port == lobbyPort {
					return response{}, errors.New("invalid game port")
				}
				room, err = hostRoom(node, ip, lobbyPort, request.Port)
			} else {
				peer, parseErr := netip.ParseAddr(request.Peer)
				if parseErr != nil {
					return response{}, parseErr
				}
				room, err = joinRoom(node, peer, 0, 0)
			}
			if err != nil {
				return response{}, err
			}
			return response{IP: ip.String(), LobbyPort: room.localLobby, GamePort: room.localGame}, nil
		default:
			return response{}, errors.New("unknown Tailscale operation")
		}
	}
	for {
		conn, err := listener.Accept()
		if errors.Is(err, net.ErrClosed) {
			return nil
		}
		if err != nil {
			return err
		}
		serveRequest(conn, handle)
	}
}

func serveRequest(conn net.Conn, handle func(workerRequest) (response, error)) {
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(6 * time.Second))
	var request workerRequest
	err := json.NewDecoder(io.LimitReader(conn, 4096)).Decode(&request)
	var result response
	if err == nil {
		result, err = handle(request)
	}
	if err != nil {
		result.Error = err.Error()
	}
	data, _ := json.Marshal(result)
	if len(data) > 4096 {
		data = []byte(`{"error":"Tailscale response too long"}`)
	}
	frame := binary.BigEndian.AppendUint32(nil, uint32(len(data)))
	_, _ = conn.Write(append(frame, data...))
}
