'use strict';

// ARM64 virtual addresses for each verified libil2cpp.so build.
const GAME_BUILDS = new Map([
    ['26c79fb5536e6ae43d4bb09cd6fa44f9a847bd89', {
        clientSystemSetup: 0x2257acc,
        startServer: 0x34bc984,
        startServerFromPeerToPeer: 0x34bdf4c,
        nextScene: 0x2268534,
        nextSceneFromParty: 0x226bc98,
        createClient: 0x2266ee4,
        createClientFromConnect: 0x226756c,
        clientConfiguration: 0x68,
    }],
    ['1e8c8bd5bb53d902fa6eacda4861b195f50eea80', {
        clientSystemSetup: 0x2273a30,
        startServer: 0x34fd41c,
        startServerFromPeerToPeer: 0x34fee3c,
        nextScene: 0x228292c,
        nextSceneFromParty: 0x22864c8,
        createClient: 0x2280e2c,
        createClientFromConnect: 0x22816c8,
        clientConfiguration: 0x68,
    }],
]);

const FIRST_CAMPAIGN_SCENE = '01_Base';
const ROOM_CAPACITY = 4;
const validSceneToken = scene => /^[A-Za-z0-9_]{1,64}$/.test(scene);
const isHordeScene = scene => scene.startsWith('Horde_');
const listeners = [];
let scheduled;
let clearPending = () => {};
let closeIl2Cpp = () => {};
let active = false;
let log = (message) => console.log('[ArizonaCoop] ' + message);

function readBuildId(module) {
    const base = module.base;
    if (base.readU32() !== 0x464c457f || base.add(4).readU8() !== 2 ||
        base.add(5).readU8() !== 1 || base.add(18).readU16() !== 183) {
        return null;
    }
    const phoff = base.add(32).readU64().toNumber();
    const stride = base.add(54).readU16();
    const count = base.add(56).readU16();
    if (stride !== 56 || phoff + stride * count > module.size) return null;
    for (let i = 0; i < count; i++) {
        const ph = base.add(phoff + i * stride);
        if (ph.readU32() !== 4) continue; // PT_NOTE
        const offset = ph.add(16).readU64().toNumber();
        const size = ph.add(32).readU64().toNumber();
        if (offset + size > module.size) continue;
        const note = base.add(offset);
        for (let j = 0; j + 12 <= size;) {
            const nameLength = note.add(j).readU32();
            const dataLength = note.add(j + 4).readU32();
            const type = note.add(j + 8).readU32();
            const data = j + 12 + Math.ceil(nameLength / 4) * 4;
            const end = data + Math.ceil(dataLength / 4) * 4;
            if (end > size) break;
            if (type === 3 && nameLength === 4 && dataLength === 20 &&
                note.add(j + 12).readU32() === 0x00554e47) {
                return Array.from(new Uint8Array(note.add(data).readByteArray(dataLength)),
                    (byte) => byte.toString(16).padStart(2, '0')).join('');
            }
            j = end;
        }
    }
    return null;
}

function requireCall(module, site, destination) {
    const address = module.base.add(site);
    const instruction = address.readU32();
    const displacement = (instruction << 6) >> 4; // signed imm26 times four
    if (instruction >>> 26 !== 37 ||
        !address.add(displacement).equals(module.base.add(destination))) {
        throw new Error('Unexpected ARM64 call at RVA 0x' + site.toString(16));
    }
    return address.add(4);
}

function managedApi(module) {
    function api(name, returns, args) {
        return new NativeFunction(module.getExportByName('il2cpp_' + name), returns, args);
    }
    const getClass = api('object_get_class', 'pointer', ['pointer']);
    const virtualMethod = api('object_get_virtual_method', 'pointer', ['pointer', 'pointer']);
    const getMethods = api('class_get_methods', 'pointer', ['pointer', 'pointer']);
    const getName = api('method_get_name', 'pointer', ['pointer']);
    const getCount = api('method_get_param_count', 'uint', ['pointer']);
    const getParameter = api('method_get_param', 'pointer', ['pointer', 'uint']);
    const getType = api('type_get_type', 'int', ['pointer']);
    const getTypeClass = api('class_from_type', 'pointer', ['pointer']);
    const getTypeName = api('class_get_name', 'pointer', ['pointer']);
    const domainGet = api('domain_get', 'pointer', []);
    const open = api('domain_assembly_open', 'pointer', ['pointer', 'pointer']);
    const imageOf = api('assembly_get_image', 'pointer', ['pointer']);
    const classFromName = api('class_from_name', 'pointer', ['pointer', 'pointer', 'pointer']);
    const classType = api('class_get_type', 'pointer', ['pointer']);
    const typeObject = api('type_get_object', 'pointer', ['pointer']);
    const unbox = api('object_unbox', 'pointer', ['pointer']);
    const lookupField = api('class_get_field_from_name', 'pointer', ['pointer', 'pointer']);
    const fieldValue = api('field_get_value_object', 'pointer', ['pointer', 'pointer']);
    const writeField = api('field_set_value', 'void', ['pointer', 'pointer', 'pointer']);
    const arrayLength = api('array_length', 'uint64', ['pointer']);
    const elementSize = api('array_element_size', 'int', ['pointer']);
    const isValueType = api('class_is_valuetype', 'uint8', ['pointer']);
    const invoke = api('runtime_invoke', 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
    const allocate = api('object_new', 'pointer', ['pointer']);
    const stringNew = api('string_new', 'pointer', ['pointer']);
    const root = api('gchandle_new', 'uint', ['pointer', 'uint8']);
    const target = api('gchandle_get_target', 'pointer', ['uint']);
    const free = api('gchandle_free', 'void', ['uint']);
    const store = api('gc_wbarrier_set_field', 'void', ['pointer', 'pointer', 'pointer']);
    const nullPointer = ptr(0);

    function method(klass, name, parameterTypes) {
        const iterator = Memory.alloc(Process.pointerSize);
        iterator.writePointer(nullPointer);
        for (;;) {
            const candidate = getMethods(klass, iterator);
            if (candidate.isNull()) throw new Error('Missing IL2CPP method ' + name);
            if (getName(candidate).readCString() === name &&
                getCount(candidate) === parameterTypes.length &&
                parameterTypes.every((kind, index) => {
                    if (kind === null) return true;
                    const type = getParameter(candidate, index);
                    if (typeof kind !== 'string') return getType(type) === kind;
                    const klass = getTypeClass(type);
                    return !klass.isNull() && getTypeName(klass).readCString() === kind;
                })) {
                return candidate;
            }
        }
    }

    function call(methodInfo, object, values) {
        const exception = Memory.alloc(Process.pointerSize);
        exception.writePointer(nullPointer);
        const parameters = values.length ? Memory.alloc(values.length * Process.pointerSize) : nullPointer;
        values.forEach((value, index) => parameters.add(index * Process.pointerSize).writePointer(value));
        const result = invoke(methodInfo, object, parameters, exception);
        if (!exception.readPointer().isNull()) throw new Error('Managed call failed: ' + getName(methodInfo).readCString());
        return result;
    }

    function findClass(assembly, namespace, name) {
        const handle = open(domainGet(), Memory.allocUtf8String(assembly));
        if (handle.isNull()) throw new Error('Assembly indisponivel: ' + assembly);
        const klass = classFromName(imageOf(handle), Memory.allocUtf8String(namespace), Memory.allocUtf8String(name));
        if (klass.isNull()) throw new Error('Tipo indisponivel: ' + namespace + '.' + name);
        return klass;
    }
    return {
        getClass, virtualMethod, method, call, allocate, root, target, free, store, findClass, unbox,
        reflectionType: klass => typeObject(classType(klass)),
        arrayLength, elementSize, isValueType, fieldValue,
        setField: (field, object, value) => writeField(object, field, value),
        field(klass, name) {
            const info = lookupField(klass, Memory.allocUtf8String(name));
            if (info.isNull()) throw new Error('Campo indisponivel: ' + name);
            return info;
        },
        string: (value) => stringNew(Memory.allocUtf8String(value)),
    };
}

function hook(address, select) {
    listeners.push(Interceptor.attach(address, {
        onEnter(args) {
            try {
                select(this.returnAddress, args);
            } catch (error) {
                log('hook error: ' + (error.stack || error.message));
            }
        },
    }));
}

function socketPort(address, size) {
    if (address.isNull() || size < 4) return 0;
    const family = address.readU16();
    if (family !== 2 && family !== 10) return 0; // AF_INET or AF_INET6
    return (address.add(2).readU8() << 8) | address.add(3).readU8();
}

function observeHostSockets(port, ready = () => {}) {
    const libc = Process.getModuleByName('libc.so');
    const addressOf = libc.getExportByName('getsockname');
    const optionOf = libc.getExportByName('getsockopt');
    const bind = libc.getExportByName('bind');
    const listen = libc.getExportByName('listen');
    const getSocketName = new NativeFunction(addressOf, 'int', ['int', 'pointer', 'pointer']);
    const getSocketOption = new NativeFunction(optionOf, 'int', ['int', 'int', 'int', 'pointer', 'pointer']);

    listeners.push(Interceptor.attach(bind, {
        onEnter(args) {
            this.matches = socketPort(args[1], args[2].toInt32()) === port;
            if (this.matches) this.fd = args[0].toInt32();
        },
        onLeave(result) {
            if (!this.matches) return;
            const error = this.errno;
            try {
                const type = Memory.alloc(4);
                const size = Memory.alloc(4);
                size.writeU32(4);
                // Android/Linux SOL_SOCKET, SO_TYPE.
                const rc = getSocketOption(this.fd, 1, 3, type, size);
                const value = rc === 0 ? type.readU32() : 0;
                const protocol = value === 1 ? 'TCP' : value === 2 ? 'UDP' : 'socket';
                if (value === 2 && result.toInt32() === 0) ready('udp');
                log(protocol + ' bind ' + port + (result.toInt32() === 0 ? ' OK' : ' failed; errno=' + error));
            } finally {
                this.errno = error;
            }
        },
    }));

    listeners.push(Interceptor.attach(listen, {
        onEnter(args) {
            this.fd = args[0].toInt32();
        },
        onLeave(result) {
            const error = this.errno;
            try {
                const address = Memory.alloc(128);
                const size = Memory.alloc(4);
                size.writeU32(128);
                if (getSocketName(this.fd, address, size) === 0 &&
                    socketPort(address, size.readU32()) === port) {
                    if (result.toInt32() === 0) ready('tcp');
                    log('TCP listen ' + port + (result.toInt32() === 0 ? ' OK' : ' failed; errno=' + error));
                }
            } finally {
                this.errno = error;
            }
        },
    }));
}

function install(module, game, config) {
    const api = managedApi(module);
    const port = Memory.alloc(2);
    port.writeU16(config.port);
    const ushort = 0x07; // IL2CPP_TYPE_U2
    const string = 0x0e; // IL2CPP_TYPE_STRING
    const capacity = Memory.alloc(4);
    capacity.writeS32(ROOM_CAPACITY);

    if (config.mode === 'host' || config.mode === 'menu') {
        const caller = requireCall(module, game.startServerFromPeerToPeer, game.startServer);
        hook(module.base.add(game.startServer), (returnAddress, args) => {
            if (args[1].isNull()) return;
            if (config.mode === 'menu' ? !config.hosting : !returnAddress.equals(caller)) return;
            const configuration = args[1];
            const klass = api.getClass(configuration);
            const addDirect = api.method(klass, 'AddTCPUDPDirectServerConnector', [ushort]);
            api.call(addDirect, configuration, [port]);
            if (config.mode === 'menu') {
                const getMax = api.method(klass, 'get_MaxConnections', []);
                const previous = api.unbox(api.call(getMax, configuration, [])).readS32();
                if (config.campaignRoom && previous < ROOM_CAPACITY) {
                    const setMax = api.method(klass, 'set_MaxConnections', [0x08]);
                    api.call(setMax, configuration, [capacity]);
                }
                log('Limite de conexões da campanha: ' + api.unbox(api.call(getMax, configuration, [])).readS32());
                installRtt(klass);
            }
            log('host connector added on port ' + config.port + '; stock server starting');
        });
        const hookCount = listeners.length;
        try {
            observeHostSockets(config.gamePort, protocol => {
                if (config.hosting && protocol === 'tcp') config.tcpReady = true;
            });
        } catch (error) {
            while (listeners.length > hookCount) listeners.pop().detach();
            log('socket diagnostics unavailable: ' + error.message);
        }
        if (config.mode === 'host') return;
    }

    let campaignRequested = false;
    if (config.mode === 'menu') {
        // The scene manager is a game service. Capture it at the same fade hook
        // used by the working direct-campaign flow.
        const campaign = campaignService(api);
        const network = api.findClass('Shared', 'Vertigo.AZS2', 'ServerOrientedNetworkSystem');
        const server = api.findClass('Server', 'Vertigo.AZS2.Server', 'ServerNetwork');
        const raiseLimit = (klass, name, parameters) => {
            const query = api.method(klass, name, parameters);
            listeners.push(Interceptor.attach(query.readPointer(), {
                onLeave(result) {
                    if (config.campaignRoom && result.toUInt32() < ROOM_CAPACITY)
                        result.replace(ptr(ROOM_CAPACITY));
                },
            }));
        };
        for (const kind of ['HumanPlayers', 'PlayingPlayers', 'Connections']) {
            raiseLimit(network, 'GetMax' + kind + 'ForLevel', [string]);
            raiseLimit(network, 'GetMax' + kind + 'ForCurrentLevel', []);
        }
        raiseLimit(server, 'GetMaxHumanPlayersForLevel', [string]);
        const baseManager = api.findClass('Shared', 'Vertigo.AZS2', 'AZS2SceneManager');
        const manager = api.findClass('Client', 'Vertigo.AZS2.Client', 'ClientSceneManager');
        const fade = api.method(manager, 'HideOverlayAndFadeIn', []).readPointer();
        const load = api.method(baseManager, 'LoadScene', [0x0e, 0x02]);
        const fast = Memory.alloc(1);
        fast.writeU8(0);
        let captureScene;
        let menuFailed = false;
        listeners.push(Interceptor.attach(fade, {
            onEnter(args) { this.manager = args[0]; },
            onLeave() {
                if (menuFailed) return;
                try {
                    if (!captureScene) {
                        captureScene = installRoomMenu(api, config, campaign, (scene, endpoint) => {
                            config.hosting = endpoint.hosting === true;
                            config.campaignRoom = true;
                            config.tcpReady = false;
                            config.host = endpoint.host;
                            config.port = config.hosting ? config.gamePort : endpoint.port;
                            port.writeU16(config.port);
                            fd = -1;
                            lastCheck = 0;
                            lastMs = 0;
                            if (config.hosting) campaign.start(endpoint.selection);
                            else {
                                if (endpoint.level !== FIRST_CAMPAIGN_SCENE &&
                                    !campaign.hasScene(endpoint.level))
                                    throw new Error('A fase solicitada não existe nesta versão do jogo.');
                                api.call(load, scene, [api.string(endpoint.level), fast]);
                            }
                            log('Lobby iniciado: ' + (config.hosting ? 'anfitriao' : config.host) + ':' + config.port +
                                ' fase=' + endpoint.level + (config.hosting ? ' dificuldade=' + endpoint.selection.difficulty : ''));
                        });
                        log('Menu VR do multiplayer ativo');
                    }
                    captureScene(this.manager);
                } catch (error) {
                    menuFailed = true;
                    log('Falha ao carregar o menu: ' + (error.stack || error.message));
                }
            },
        }));
    } else if (config.campaign) {
        const domainGet = new NativeFunction(module.getExportByName('il2cpp_domain_get'), 'pointer', []);
        const attach = new NativeFunction(module.getExportByName('il2cpp_thread_attach'), 'pointer', ['pointer']);
        const open = new NativeFunction(module.getExportByName('il2cpp_domain_assembly_open'), 'pointer', ['pointer', 'pointer']);
        const imageOf = new NativeFunction(module.getExportByName('il2cpp_assembly_get_image'), 'pointer', ['pointer']);
        const findClass = new NativeFunction(module.getExportByName('il2cpp_class_from_name'), 'pointer', ['pointer', 'pointer', 'pointer']);
        const domain = domainGet();
        if (domain.isNull() || attach(domain).isNull()) throw new Error('Dominio de campanha indisponivel');
        const assembly = open(domain, Memory.allocUtf8String('Shared'));
        if (assembly.isNull()) throw new Error('Assembly Shared indisponivel');
        const baseManager = findClass(imageOf(assembly), Memory.allocUtf8String('Vertigo.AZS2'), Memory.allocUtf8String('AZS2SceneManager'));
        const clientAssembly = open(domain, Memory.allocUtf8String('Client'));
        if (clientAssembly.isNull() || baseManager.isNull()) throw new Error('Scene manager indisponivel');
        const manager = findClass(imageOf(clientAssembly), Memory.allocUtf8String('Vertigo.AZS2.Client'), Memory.allocUtf8String('ClientSceneManager'));
        if (manager.isNull()) throw new Error('ClientSceneManager indisponivel');
        const fade = api.method(manager, 'HideOverlayAndFadeIn', []).readPointer();
        const menuInfo = api.method(baseManager, 'get_IsActiveSceneMenu', []);
        const isMenu = new NativeFunction(menuInfo.readPointer(), 'uint8', ['pointer','pointer']);
        const load = api.method(baseManager, 'LoadScene', [0x0e, 0x02]);
        const fast = Memory.alloc(1);
        fast.writeU8(0);
        listeners.push(Interceptor.attach(fade, {
            onEnter(args) { this.manager = args[0]; },
            onLeave() {
                if (campaignRequested || !isMenu(this.manager, menuInfo)) return;
                campaignRequested = true;
                try {
                    log('Carregando a campanha 01_Base');
                    api.call(load, this.manager, [api.string('01_Base'), fast]);
                } catch (e) { log('Falha ao carregar 01_Base: ' + e.message); }
            }
        }));
    }

    // The direct connector in this verified build throws from GetRoundTripTime.
    // Read the smoothed RTT of the actual gameplay TCP socket (Linux TCP_INFO).
    const libc = Process.getModuleByName('libc.so');
    const localName = new NativeFunction(libc.getExportByName('getsockname'), 'int', ['int','pointer','pointer']);
    const peerName = new NativeFunction(libc.getExportByName('getpeername'), 'int', ['int','pointer','pointer']);
    const sockOpt = new NativeFunction(libc.getExportByName('getsockopt'), 'int', ['int','int','int','pointer','pointer']);
    const address = Memory.alloc(128), info = Memory.alloc(104), size = Memory.alloc(4);
    const matchesHost = address => config.host && config.host.split('.').map(Number)
        .every((value, i) => address.add(4 + i).readU8() === value);
    let fd = -1, lastCheck = 0, lastMs = 0, rttCallback;
    listeners.push(Interceptor.attach(libc.getExportByName('connect'), {
        onEnter(args) {
            const sa = args[1];
            if (sa.isNull() || args[2].toInt32() < 16 || sa.readU16() !== 2 ||
                socketPort(sa, 16) !== config.port) return;
            if (matchesHost(sa)) fd = args[0].toInt32();
        }
    }));
    if (config.mode === 'menu') {
        const local = Memory.alloc(128), localSize = Memory.alloc(4);
        for (const name of ['accept', 'accept4']) {
            const accept = libc.findExportByName(name);
            if (!accept) continue;
            listeners.push(Interceptor.attach(accept, {
                onLeave(result) {
                    const candidate = result.toInt32();
                    if (!config.hosting || candidate < 0) return;
                    localSize.writeU32(128);
                    if (localName(candidate, local, localSize) === 0 &&
                        socketPort(local, localSize.readU32()) === config.gamePort) fd = candidate;
                },
            }));
        }
    }
    function installRtt(configurationClass) {
        if (rttCallback) return;
        const imageOf = new NativeFunction(module.getExportByName('il2cpp_class_get_image'), 'pointer', ['pointer']);
        const lookup = new NativeFunction(module.getExportByName('il2cpp_class_from_name'), 'pointer', ['pointer','pointer','pointer']);
        const klass = lookup(imageOf(configurationClass), Memory.allocUtf8String('Vertigo.Networking'), Memory.allocUtf8String('TCPUDPConnection'));
        if (klass.isNull()) throw new Error('TCPUDPConnection not found');
        const method = api.method(klass, 'GetRoundTripTime', []).readPointer();
        rttCallback = new NativeCallback(() => {
            const now = Date.now();
            if (fd < 0 || now - lastCheck < 500) return lastMs;
            lastCheck = now;
            size.writeU32(128);
            const name = config.hosting ? localName : peerName;
            if (name(fd, address, size) !== 0 || socketPort(address, size.readU32()) !== config.port ||
                (!config.hosting && !matchesHost(address))) return lastMs;
            size.writeU32(104);
            if (sockOpt(fd, 6, 11, info, size) === 0 && size.readU32() >= 72) {
                const sample = Math.max(1, Math.round(info.add(68).readU32() / 1000));
                if (!lastMs) log('TCP_INFO RTT ' + sample + ' ms');
                lastMs = sample;
            }
            return lastMs;
        }, 'int', ['pointer','pointer']);
        Interceptor.replace(method, rttCallback);
        listeners.push({detach() { Interceptor.revert(method); rttCallback = undefined; }});
    }

    const partyCaller = requireCall(module, game.nextSceneFromParty, game.nextScene);
    const connectCaller = requireCall(module, game.createClientFromConnect, game.createClient);
    let pending = 0;
    let expires = 0;
    clearPending = () => {
        if (pending) api.free(pending);
        pending = 0;
        expires = 0;
    };

    hook(module.base.add(game.nextScene), (returnAddress, args) => {
        if (!returnAddress.equals(partyCaller) || args[0].isNull()) return;
        clearPending();
        pending = api.root(args[0], 0);
        if (!pending) throw new Error('Could not retain party scene transition');
        expires = Date.now() + 120000;
        log('party scene transition received; waiting for gameplay client');
    });

    hook(module.base.add(game.createClient), (returnAddress, args) => {
        if (!config.host || (config.campaign && !campaignRequested)) return;
        if (pending && Date.now() > expires) clearPending();
        if (!config.directSession && (!pending || !returnAddress.equals(connectCaller) ||
            !args[0].equals(api.target(pending)))) return;
        clearPending();
        const helper = args[1];
        if (helper.isNull()) throw new Error('Missing gameplay connection helper');
        const slot = helper.add(game.clientConfiguration);
        const original = slot.readPointer();
        if (original.isNull()) throw new Error('Missing gameplay client configuration');
        const klass = api.getClass(original);
        installRtt(klass);
        const ctor = api.method(klass, '.ctor', []);
        const addDirect = api.method(klass, 'AddTCPUDPDirectClientConnector', [string, ushort]);
        const replacement = api.allocate(klass);
        if (replacement.isNull()) throw new Error('Could not allocate client configuration');
        const replacementRoot = api.root(replacement, 0);
        if (!replacementRoot) throw new Error('Could not retain client configuration');
        let ipRoot = 0;
        try {
            api.call(ctor, api.target(replacementRoot), []);
            const ip = api.string(config.host);
            if (ip.isNull()) throw new Error('Could not allocate host address');
            ipRoot = api.root(ip, 0);
            if (!ipRoot) throw new Error('Could not retain host address');
            api.call(addDirect, api.target(replacementRoot), [api.target(ipRoot), port]);
            api.store(helper, slot, api.target(replacementRoot));
        } finally {
            if (ipRoot) api.free(ipRoot);
            api.free(replacementRoot);
        }
        log('client configured for ' + config.host + ':' + config.port + '; waiting for stock handshake');
    });
}

function privateIPv4(host) {
    const parts = typeof host === 'string' ? host.split('.') : [];
    if (parts.length !== 4 || parts.some(part => !/^(0|[1-9][0-9]{0,2})$/.test(part) || Number(part) > 255))
        return false;
    const [a, b] = parts.map(Number);
    return a === 10 || (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

function tailscaleIPv4(host) {
    const [first, second] = host.split('.').map(Number);
    return first === 100 && second >= 64 && second <= 127;
}

function embeddedTransport() {
    const libc = Process.getModuleByName('libc.so');
    const getenv = new NativeFunction(libc.getExportByName('getenv'), 'pointer', ['pointer']);
    const path = getenv(Memory.allocUtf8String('ARIZONA_COOP_PAYLOAD_DIR'));
    if (path.isNull()) throw new Error('O processo do Tailscale não está disponível.');
    const directory = path.readUtf8String();
    function requestFile(name, value) {
        const request = new File(directory + '/' + name, 'w');
        try { request.write(value); }
        finally { request.close(); }
    }
    async function exchange(data) {
        const connection = await Socket.connect({ family: 'unix', path: directory + '/ts.sock' });
        try {
            await connection.output.writeAll(toBytes(JSON.stringify(data)));
            const length = new DataView(await connection.input.readAll(4)).getUint32(0);
            if (length > 4096) throw new Error('Resposta do Tailscale excedeu o limite.');
            const result = JSON.parse(fromBytes(await connection.input.readAll(length)));
            if (result.error) throw new Error(result.error);
            return result;
        } finally {
            await connection.close();
        }
    }
    let queue = Promise.resolve();
    function call(action, fields = {}) {
        const pending = queue.then(() => exchange({ action, ...fields }));
        queue = pending.catch(() => {});
        return pending;
    }
    requestFile('tailscale-start', 'start');
    return {
        status: () => call('status'),
        host: port => call('host', { port }),
        join: peer => call('join', { peer }),
        stop: () => call('stop'),
        openPage(url) {
            if (!url.startsWith('https://login.tailscale.com/') || url.length > 4096)
                throw new Error('Endereço do Tailscale inválido.');
            requestFile('tailscale-browser', url);
        },
    };
}

function decodeRoom(code) {
    if (!/^\d{16}$/.test(code)) throw new Error('Digite os 16 digitos do codigo.');
    const ip = Number(code.slice(0, 10));
    if (ip > 0xffffffff) throw new Error('Codigo invalido.');
    const host = [ip >>> 24, (ip >>> 16) & 255, (ip >>> 8) & 255, ip & 255].join('.');
    if (!privateIPv4(host)) throw new Error('Codigo invalido.');
    return { host, pin: code.slice(10) };
}

function localRoomAddresses() {
    const libc = Process.getModuleByName('libc.so');
    const addressesOf = new NativeFunction(libc.getExportByName('getifaddrs'), 'int', ['pointer']);
    const freeAddresses = new NativeFunction(libc.getExportByName('freeifaddrs'), 'void', ['pointer']);
    const head = Memory.alloc(Process.pointerSize);
    if (addressesOf(head) !== 0) return [];
    const addresses = [];
    try {
        // Android arm64 struct ifaddrs: next, name, flags, then ifa_addr.
        for (let item = head.readPointer(); !item.isNull(); item = item.readPointer()) {
            if (!(item.add(16).readU32() & 1)) continue;
            const address = item.add(24).readPointer();
            if (address.isNull() || address.readU16() !== 2) continue;
            const ip = [4, 5, 6, 7].map(offset => address.add(offset).readU8()).join('.');
            if (privateIPv4(ip) && !addresses.includes(ip)) addresses.push(ip);
        }
    } finally {
        freeAddresses(head.readPointer());
    }
    return addresses.sort((a, b) => Number(b.startsWith('100.')) - Number(a.startsWith('100.')));
}

function newRoomPin() {
    const libc = Process.getModuleByName('libc.so');
    const random = new NativeFunction(libc.getExportByName('getrandom'), 'int64', ['pointer', 'uint64', 'uint']);
    const bytes = Memory.alloc(4);
    for (;;) {
        if (random(bytes, 4, 0).toNumber() !== 4) throw new Error('Nao foi possivel gerar o codigo.');
        const value = bytes.readU32();
        if (value < 4294000000) return String(value % 1000000).padStart(6, '0');
    }
}

function encodeRoom(host, pin) {
    const number = host.split('.').reduce((ip, part) => ip * 256 + Number(part), 0);
    return (String(number).padStart(10, '0') + pin).match(/.{4}/g).join('-');
}

const toBytes = value => Array.from(value, character => character.charCodeAt(0));
const fromBytes = value => String.fromCharCode(...new Uint8Array(value));

async function listenForRoom(host, pin, changed, advertised = host) {
    const listener = await Socket.listen({ family: 'ipv4', host, port: 12371, backlog: 8 });
    const pending = new Set();
    const guests = new Map();
    let closed = false, starting = false;
    const closeConnection = connection => connection.close().catch(() => {});
    const admitted = () => [...guests.values()].filter(guest => guest.ready);
    const room = {
        code: encodeRoom(advertised, pin),
        get playerCount() { return 1 + admitted().length; },
        canStart(scene) {
            const players = admitted();
            const minimum = isHordeScene(scene) ? 3 : scene === FIRST_CAMPAIGN_SCENE ? 1 : 2;
            return players.length > 0 && players.every(guest => guest.version >= minimum);
        },
        close() {
            if (closed) return;
            closed = true;
            listener.close().catch(() => {});
            for (const connection of pending) closeConnection(connection);
            for (const guest of guests.values()) closeConnection(guest.connection);
            guests.clear();
        },
        async start(port, scene) {
            if (closed || starting || !room.canStart(scene) || !validSceneToken(scene)) {
                room.close();
                return 0;
            }
            starting = true;
            try {
                const portCode = String(port).padStart(5, '0');
                const results = await Promise.all(admitted().map(async guest => {
                    const signal = guest.version >= 2
                        ? 'L' + portCode + String(scene.length).padStart(2, '0') + scene
                        : 'S' + portCode;
                    try {
                        await guest.connection.output.writeAll(toBytes(signal));
                        return 1;
                    } catch (_) { return 0; }
                }));
                return results.reduce((count, delivered) => count + delivered, 0);
            } finally { room.close(); }
        },
    };
    async function admit(connection) {
        const timeout = setTimeout(() => closeConnection(connection), 8000);
        try {
            const request = fromBytes(await connection.input.readAll(11));
            clearTimeout(timeout);
            if (closed) return;
            const match = /^AZ([1-3]) (\d{6})\n$/.exec(request);
            const valid = match && match[2] === pin;
            if (!valid || guests.size >= ROOM_CAPACITY - 1 || starting) {
                await connection.output.writeAll(toBytes(valid ? 'F' : 'I'));
                return;
            }
            const guest = { connection, version: Number(match[1]), ready: false };
            guests.set(connection, guest);
            pending.delete(connection);
            await connection.output.writeAll(toBytes('W'));
            if (closed || starting) return;
            guest.ready = true;
            changed();
            await connection.input.read(1);
        } catch (_) {
        } finally {
            clearTimeout(timeout);
            pending.delete(connection);
            // start() owns all admitted sockets until their launch signals finish writing.
            if (!starting || !guests.get(connection)?.ready) {
                const removed = guests.delete(connection);
                closeConnection(connection);
                if (removed && !closed) changed();
            }
        }
    }
    (async () => {
        try {
            while (!closed) {
                const connection = await listener.accept();
                if (closed || starting || pending.size >= 8) closeConnection(connection);
                else {
                    pending.add(connection);
                    admit(connection);
                }
            }
        } catch (error) {
            if (!closed) {
                room.close();
                changed('Falha no lobby: ' + error.message);
            }
        }
    })();
    return room;
}

const campaignDifficulties = ['Fácil', 'Normal', 'Difícil', 'Muito difícil'];
const campaignModes = [
    { id: 2, title: 'Arizona Sunshine' },
    { id: 201, title: 'Dead Man' },
    { id: 202, title: 'The Damned' },
];
const hordeMode = { id: 1000, title: 'Modo Horda' };
const playableModes = [...campaignModes, hordeMode];
const hordeMaps = new Map([
    ['Horde_Canyon', 'Canyon'],
    ['Horde_TrailerPark', 'Trailer Park'],
    ['Horde_Undeadvalley', 'Undead Valley'],
    ['Horde_OldMine', 'Old Mine'],
]);
const levelName = level => level.mode === hordeMode.id
    ? hordeMaps.get(level.level) || level.level
    : 'Fase ' + level.chapter;

function campaignService(api) {
    const nil = ptr(0);
    const get = (klass, name) => api.method(klass, name, []);
    const managedString = value => value.isNull() ? '' : value.add(20).readUtf16String(value.add(16).readS32());
    const integer = value => { const p = Memory.alloc(4); p.writeS32(value); return p; };
    const gameplay = api.findClass('Shared', '', 'GameplayLevels');
    const getScenes = api.method(gameplay, 'GetVertigoScenesForGameMode', ['EGameplayGameModes']);
    const sceneClass = api.findClass('Vertigo.Core', 'Vertigo', 'VertigoScene');
    const sceneName = get(sceneClass, 'get_SceneName');
    const inlineScene = api.isValueType(sceneClass);
    const settings = api.findClass('SerializableTO', 'Vertigo.AZS2', 'LevelSettingsTO');
    const getLevel = api.method(settings, 'TryGetLevelSettings', [0x0e, null]);
    const cellID = get(api.findClass('Vertigo.Core', '', 'TableCellTO'), 'get_ID');
    const type = api.findClass('SerializableTO', 'Vertigo.AZS2', 'SaveTypeTO');
    const getSaveType = api.method(type, 'TryGetSaveTypeForGameMode', ['EGameplayGameModes', null]);
    const saveSystem = api.findClass('Client', 'Vertigo.AZS2.Client', 'ClientSaveGameSystem');
    const sceneSwitcher = api.field(saveSystem, 'sceneSwitcherSystem');
    const switcher = api.findClass('Client', 'Vertigo.AZS2.Client', 'ClientSceneSwitcherGameSystem');
    const switchScene = api.method(switcher, 'TrySwitchScene', [0x0e, 0x02, 0x02]);
    const gameState = api.findClass('Client', 'Vertigo.AZS2.Client', 'GameStateTO');
    const saves = get(saveSystem, 'get_Savegames');
    const addSave = api.method(saveSystem, 'Add', ['SaveTypeTO']);
    const findSaveForSlot = api.method(saveSystem, 'TryGetSaveGameForSlot', [0x08, 0x08, null]);
    const loadSave = api.method(saveSystem, 'LoadAsync', ['GameStateTO']);
    const levelField = api.field(gameState, 'levelCellID');
    const difficultyField = api.field(gameState, 'difficulty');
    const typeField = api.field(gameState, 'saveTypeID');
    const slotField = api.field(gameState, 'slot');
    const dateField = api.field(gameState, 'lastPlayedDate');
    const ticks = get(api.findClass('mscorlib', 'System', 'DateTime'), 'get_Ticks');
    const result = Memory.alloc(Process.pointerSize);
    let systemRoot = 0;
    const levelsByMode = new Map();
    const clearSystem = () => {
        if (systemRoot) api.free(systemRoot);
        systemRoot = 0;
    };

    for (const [name, params] of [['.ctor', Array(9).fill(null)], ['OnLoadingSavegamesCompleted', [0x02, 0x02]]]) {
        listeners.push(Interceptor.attach(api.method(saveSystem, name, params).readPointer(), {
            onEnter(args) { this.service = args[0]; },
            onLeave() {
                if (systemRoot && api.target(systemRoot).equals(this.service)) return;
                clearSystem();
                systemRoot = api.root(this.service, 0);
            },
        }));
    }
    hook(get(saveSystem, 'Dispose').readPointer(), (_, args) => {
        if (systemRoot && api.target(systemRoot).equals(args[0])) clearSystem();
    });
    listeners.push({ detach: clearSystem });

    function catalog(mode) {
        if (levelsByMode.has(mode)) return levelsByMode.get(mode);
        const array = api.call(getScenes, nil, [integer(mode)]);
        if (array.isNull()) return [];
        const available = [];
        const count = api.arrayLength(array).toNumber();
        const stride = api.elementSize(api.getClass(array));
        for (let i = 0; i < count; i++) {
            const entry = array.add(32 + i * stride);
            const scene = inlineScene ? entry : entry.readPointer();
            if (scene.isNull()) continue;
            const name = api.call(sceneName, scene, []);
            const level = managedString(name);
            if (!validSceneToken(level)) continue;
            result.writePointer(nil);
            if (!api.unbox(api.call(getLevel, nil, [name, result])).readU8() || result.readPointer().isNull()) continue;
            const id = api.unbox(api.call(cellID, result.readPointer(), [])).readU32();
            available.push({ level, id, chapter: i + 1, mode });
        }
        if (available.length) {
            levelsByMode.set(mode, available);
            log('Fases de ' + playableModes.find(entry => entry.id === mode).title + ': ' +
                available.map(level => level.level).join(', '));
        }
        return available;
    }

    function campaignSaveType(mode) {
        result.writePointer(nil);
        if (!api.unbox(api.call(getSaveType, nil, [integer(mode), result])).readU8() || result.readPointer().isNull())
            throw new Error('O jogo ainda não carregou o tipo de save da campanha.');
        return result.readPointer();
    }

    function describeSave(save, chapters) {
        const id = api.unbox(api.fieldValue(levelField, save)).readU32();
        const entry = chapters.find(level => level.id === id);
        if (!entry) return;
        return {
            ...entry,
            difficulty: api.unbox(api.fieldValue(difficultyField, save)).readU8(),
            slot: api.unbox(api.fieldValue(slotField, save)).readS32(),
        };
    }

    function recentSave(service, mode, chapters) {
        const typeId = api.unbox(api.call(cellID, campaignSaveType(mode), [])).readU32();
        const list = api.call(saves, service, []);
        if (list.isNull()) return;
        const klass = api.getClass(list);
        const count = api.unbox(api.call(get(klass, 'get_Count'), list, [])).readS32();
        const getItem = api.method(klass, 'get_Item', [0x08]);
        let latest = nil;
        let latestTicks;
        for (let i = 0; i < count; i++) {
            const save = api.call(getItem, list, [integer(i)]);
            if (save.isNull() || api.unbox(api.fieldValue(typeField, save)).readU32() !== typeId || !describeSave(save, chapters)) continue;
            const date = api.unbox(api.fieldValue(dateField, save));
            const timestamp = api.unbox(api.call(ticks, date, [])).readU64();
            if (!latestTicks || timestamp.compare(latestTicks) > 0) {
                latest = save;
                latestTicks = timestamp;
            }
        }
        return latest.isNull() ? undefined : latest;
    }

    function options(mode) {
        const chapters = catalog(mode);
        const service = systemRoot ? api.target(systemRoot) : nil;
        if (mode === hordeMode.id) return { chapters, ready: !service.isNull() && chapters.length > 0 };
        if (service.isNull() || !chapters.length) return { chapters, ready: false };
        const recent = recentSave(service, mode, chapters);
        return { chapters, ready: true, resume: recent ? describeSave(recent, chapters) : undefined };
    }

    function start(selection) {
        const chapter = catalog(selection.mode).find(entry => entry.level === selection.level);
        if (!chapter) throw new Error('A fase não está disponível nesta instalação.');
        const service = systemRoot ? api.target(systemRoot) : nil;
        if (selection.mode === hordeMode.id) {
            const system = service.isNull() ? nil : api.fieldValue(sceneSwitcher, service);
            const no = Memory.alloc(1).writeU8(0);
            if (system.isNull() ||
                !api.unbox(api.call(switchScene, system, [api.string(chapter.level), no, no])).readU8()) {
                throw new Error('O jogo recusou o carregamento do mapa de Horda.');
            }
            return;
        }

        if (service.isNull()) throw new Error('Os saves ainda não carregaram.');
        const type = campaignSaveType(selection.mode);
        let save;
        if (selection.slot !== undefined) {
            const typeId = api.unbox(api.call(cellID, type, [])).readS32();
            result.writePointer(nil);
            const found = api.unbox(api.call(findSaveForSlot, service, [integer(selection.slot), integer(typeId), result])).readU8();
            save = result.readPointer();
            if (!found || save.isNull() || describeSave(save, [chapter])?.level !== chapter.level)
                throw new Error('O save mudou. Selecione a fase novamente.');
        } else {
            save = api.call(addSave, service, [type]);
            if (save.isNull()) throw new Error('O jogo não criou o save da campanha.');
            const difficulty = Memory.alloc(1);
            difficulty.writeU8(selection.difficulty);
            api.setField(levelField, save, integer(chapter.id));
            api.setField(difficultyField, save, difficulty);
            selection.slot = api.unbox(api.fieldValue(slotField, save)).readS32();
        }
        if (!api.unbox(api.call(loadSave, service, [save])).readU8())
            throw new Error('O jogo recusou o carregamento do save.');
    }

    return {
        options, start,
        discover: () => playableModes.forEach(mode => catalog(mode.id)),
        hasScene: name => playableModes.some(mode => catalog(mode.id).some(level => level.level === name)),
    };
}


function createTouchReader(api) {
    const nil = ptr(0);
    const input = api.findClass('ThirdParty.OVR', '', 'OVRInput');
    const getStick = api.method(input, 'Get', ['Axis2D', 'Controller']);
    const getTrigger = api.method(input, 'Get', ['Axis1D', 'Controller']);
    const getButton = api.method(input, 'Get', ['Button', 'Controller']);
    const enumValue = value => {
        const buffer = Memory.alloc(4);
        buffer.writeS32(value);
        return buffer;
    };
    const primary = enumValue(1); // PrimaryThumbstick / A on the right Touch controller.
    const leftTouch = enumValue(1), rightTouch = enumValue(2);
    let wasPressed = false;
    return () => {
        const thumb = api.unbox(api.call(getStick, nil, [primary, rightTouch]));
        const stick = [thumb.readFloat(), thumb.add(4).readFloat()];
        const pressed = api.unbox(api.call(getButton, nil, [primary, rightTouch])).readU8() !== 0;
        const clicked = pressed && !wasPressed;
        wasPressed = pressed;
        const trigger = [leftTouch, rightTouch].map(hand =>
            api.unbox(api.call(getTrigger, nil, [primary, hand])).readFloat());
        return { stick, clicked, trigger };
    };
}

function installRoomMenu(api, config, campaign, startCampaign) {
    const nil = ptr(0);
    const unity = (name) => api.findClass('UnityEngine.CoreModule', 'UnityEngine', name);
    const camera = unity('Camera');
    const transform = unity('Transform');
    const component = unity('Component');
    const gameObject = unity('GameObject');
    const object = unity('Object');
    const rect = unity('RectTransform');
    const ui = name => api.findClass('UnityEngine.UI', 'UnityEngine.UI', name);
    const tmp = name => api.findClass('Unity.TextMeshPro', 'TMPro', name);
    const canvas = api.findClass('UnityEngine.UIModule', 'UnityEngine', 'Canvas');
    const shared = api.findClass('Shared', 'Vertigo.AZS2', 'AZS2SceneManager');
    const get = (klass, name) => api.method(klass, name, []);
    const menu = get(shared, 'get_IsActiveSceneMenu');
    const find = api.method(object, 'FindObjectsOfType', [0x12, 0x02]);
    const alive = api.method(object, 'op_Implicit', [0x12]);
    const destroy = api.method(object, 'Destroy', [0x12]);
    const getName = get(object, 'get_name');
    const parent = get(transform, 'get_parent');
    const toLocal = api.method(transform, 'InverseTransformPoint', [0x11]);
    const localDirection = api.method(transform, 'InverseTransformVector', [0x11]);
    const getRect = get(rect, 'get_rect');
    const getWorldScale = get(transform, 'get_lossyScale');
    const getMode = get(canvas, 'get_renderMode');
    const getTransform = get(component, 'get_transform');
    const getGameObjectTransform = get(gameObject, 'get_transform');
    const getObject = get(component, 'get_gameObject');
    const layer = api.method(gameObject, 'set_layer', [0x08]);
    const getLayer = get(gameObject, 'get_layer');
    const construct = api.method(gameObject, '.ctor', [0x0e]);
    const add = api.method(gameObject, 'AddComponent', [0x12]);
    const visible = api.method(gameObject, 'SetActive', [0x02]);
    const setParent = api.method(transform, 'SetParent', [0x12, 0x02]);
    const setPosition = api.method(rect, 'set_anchoredPosition3D', [0x11]);
    const setLocalRotation = api.method(transform, 'set_localRotation', [0x11]);
    const setAnchorMin = api.method(rect, 'set_anchorMin', [0x11]);
    const setAnchorMax = api.method(rect, 'set_anchorMax', [0x11]);
    const setRectSize = api.method(rect, 'set_sizeDelta', [0x11]);
    const text = tmp('TMP_Text');
    const setText = api.method(text, 'set_text', [0x0e]);
    const setFontSize = api.method(text, 'set_fontSize', [0x0c]);
    const setTextColor = api.method(text, 'set_color', [0x11]);
    const setAlignment = api.method(text, 'set_alignment', [0x11]);
    const setWrap = api.method(text, 'set_enableWordWrapping', [0x02]);
    const graphic = ui('Graphic');
    const setColor = api.method(graphic, 'set_color', [0x11]);
    const setRaycast = api.method(graphic, 'set_raycastTarget', [0x02]);
    const selectable = ui('Selectable');
    const setTarget = api.method(selectable, 'set_targetGraphic', [0x12]);
    const setTransition = api.method(selectable, 'set_transition', [0x11]);
    const setInteractable = api.method(selectable, 'set_interactable', [0x02]);
    const render = get(unity('Application'), 'InvokeOnBeforeRender').readPointer();
    const preCull = api.method(camera, 'FireOnPreCull', [0x12]).readPointer();
    const types = Object.fromEntries(Object.entries({
        rect, canvas, image: ui('Image'), text: tmp('TextMeshProUGUI'), button: ui('Button'),
    }).map(([name, klass]) => {
        const handle = api.root(api.reflectionType(klass), 0);
        listeners.push({ detach() { api.free(handle); } });
        return [name, handle];
    }));

    const integer = n => { const p = Memory.alloc(4); p.writeS32(n); return p; };
    const floats = values => {
        const p = Memory.alloc(values.length * 4);
        values.forEach((value, i) => p.add(i * 4).writeFloat(value));
        return p;
    };
    const yes = Memory.alloc(1), no = Memory.alloc(1);
    yes.writeU8(1);
    no.writeU8(0);
    const center = floats([0.5, 0.5]);
    const noTransition = integer(0);
    const alignment = integer(0x202); // TMPro TextAlignmentOptions.Center
    const colors = {
        panel: floats([0.06, 0.07, 0.08, 1]),
        accent: floats([0.94, 0.61, 0.24, 1]),
        text: floats([0.97, 0.94, 0.88, 1]),
        secondary: floats([0.75, 0.77, 0.78, 1]),
        button: floats([0.21, 0.24, 0.27, 1]),
        focus: floats([0.44, 0.32, 0.17, 1]),
    };
    const width = 480, height = 580, gap = 22;
    const yaw = 15 * Math.PI / 180;
    const panelRotation = floats([0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)]);
    let sceneRoot = 0, nextTick = 0, nextSearch = 0, panelRoot = 0, dirty = true, failed = false;
    let items = [], panelLayer, pendingClick, pointerFocus, highlighted;
    let readTouch, readLaser, stickHeld = false, stickIndex = -1;
    let triggerPress, lastFallback = 0;
    try { readTouch = createTouchReader(api); }
    catch (error) { log('Controle Touch indisponivel: ' + error.message); }
    try { readLaser = gameLaserReader(); }
    catch (error) { log('Leitura do laser indisponivel: ' + error.message); }
    let page = 'home', digits = '', status = '', job = null, target = null, launched = false;
    let hostRoom = null, hostRequest = null, addresses = [], addressIndex = 0;
    let campaignChoices, campaignIndex = 0, chapterPage = 0, selection, launchedScene, selectingHorde;
    let catalogDiscovered = false;
    let tunnel, tunnelState, tunnelRole, tunnelPoll, tunnelStart;
    let tunnelStatusPending = false, tunnelStatusRetries = 0;
    const chaptersPerPage = 4;
    function stopTunnel(role) {
        if (tunnelRole === role) {
            tunnelRole = undefined;
            tunnel.stop().catch(error => log('Falha ao encerrar sala Tailscale: ' + error.message));
        }
    }
    async function refreshTunnel() {
        if (!tunnel || tunnelStatusPending) return;
        tunnelStatusPending = true;
        const current = tunnel;
        const previous = tunnelState;
        let next;
        try {
            next = await current.status();
            tunnelStatusRetries = 0;
        } catch (error) {
            if (!previous && ++tunnelStatusRetries <= 5) return;
            next = { error: error.message };
        } finally {
            tunnelStatusPending = false;
        }
        if (tunnel !== current) return;
        tunnelState = next;
        if (tunnelState.state !== previous?.state && tunnelState.state)
            log('Tailscale integrado: ' + tunnelState.state);
        if (tunnelState.error && tunnelState.error !== previous?.error)
            log('Falha no Tailscale: ' + tunnelState.error);
        if (page === 'tailscale' && (tunnelState.state !== previous?.state || tunnelState.ip !== previous?.ip ||
            tunnelState.authUrl !== previous?.authUrl || tunnelState.error !== previous?.error)) dirty = true;
    }
    function closeTunnel() {
        if (tunnelStart !== undefined) clearImmediate(tunnelStart);
        tunnelStart = undefined;
        if (!tunnel) return;
        clearInterval(tunnelPoll);
        if (tunnelRole) stopTunnel(tunnelRole);
        tunnel = undefined;
        tunnelRole = undefined;
    }
    function tailscalePage() {
        change('tailscale');
        if ((tunnel && !tunnelState?.error) || tunnelStart !== undefined) return;
        if (tunnel) closeTunnel();
        tunnelState = undefined;
        tunnelStatusRetries = 0;
        tunnelStart = setImmediate(() => {
            tunnelStart = undefined;
            try {
                tunnel = embeddedTransport();
                refreshTunnel();
                tunnelPoll = setInterval(refreshTunnel, 1200);
            } catch (error) {
                tunnelState = { error: error.message };
                if (page === 'tailscale') dirty = true;
                log('Falha no Tailscale: ' + error.message);
            }
        });
    }
    const tailIP = () => tunnelState?.state === 'Running' ? tunnelState.ip : undefined;
    function chooseCampaign(resetPage = true) {
        try {
            campaignChoices = campaign.options(selectingHorde ? hordeMode.id : campaignModes[campaignIndex].id);
            if (resetPage) chapterPage = 0;
            change('campaign');
        } catch (error) {
            change('home', 'Campanha indisponível. Tente novamente.');
            log('Seleção de campanha: ' + error.message);
        }
    }

    function chooseLevel(chapter) {
        selection = { ...chapter, resume: false };
        if (chapter.mode === hordeMode.id) hostSetup();
        else change('difficulty');
    }

    function resumeCampaign() {
        selection = { ...campaignChoices.resume, resume: true };
        hostSetup();
    }
    const stopHosting = () => {
        hostRequest = null;
        if (hostRoom) hostRoom.close();
        hostRoom = null;
        stopTunnel('host');
    };
    const change = (view, message = '') => {
        if (view !== page) stickIndex = -1;
        page = view;
        status = message;
        dirty = true;
    };
    const clearJob = (keepTunnel = false) => {
        if (!job) return;
        clearTimeout(job.timeout);
        if (job.connection) job.connection.close().catch(() => {});
        job = null;
        if (!keepTunnel) stopTunnel('guest');
    };

    async function join() {
        let room;
        try { room = decodeRoom(digits); }
        catch (error) { change('code', error.message); return; }
        change('waiting', 'Conectando à sala...');
        const request = {};
        job = request;
        request.timeout = setTimeout(() => {
            if (job !== request) return;
            clearJob();
            change('code', 'Sem resposta. Confira o codigo e a VPN.');
        }, 10000);
        try {
            let proxy;
            if (tailIP() && tailscaleIPv4(room.host)) {
                tunnelRole = 'guest';
                proxy = await tunnel.join(room.host);
                if (job !== request) return;
            }
            const host = proxy ? '127.0.0.1' : room.host;
            let connection, version, reply;
            for (version = 3; version >= 1; version--) {
                connection = await Socket.connect({ family: 'ipv4', host, port: proxy ? proxy.lobbyPort : 12371 });
                if (job !== request) { await connection.close(); return; }
                request.connection = connection;
                await connection.output.writeAll(toBytes('AZ' + version + ' ' + room.pin + '\n'));
                reply = fromBytes(await connection.input.readAll(1));
                if (job !== request) return;
                if (reply !== 'I' || version === 1) break;
                request.connection = null;
                await connection.close();
                if (job !== request) return;
            }
            if (reply !== 'W') throw new Error(reply === 'F' ? 'Sala cheia.' : 'Código recusado.');
            clearTimeout(request.timeout);
            change('waiting', 'Na sala · Aguardando o anfitrião');
            const message = fromBytes(await connection.input.readAll(6));
            const port = Number(message.slice(1));
            if (!/^[LS]\d{5}$/.test(message) || port < 1024 || port > 65535 || port === 12371)
                throw new Error('Resposta de partida inválida.');
            if (proxy && port !== 12370) throw new Error('O Tailscale integrado requer a porta padrão da partida.');
            let level = FIRST_CAMPAIGN_SCENE;
            if (message[0] === 'L') {
                if (version < 2) throw new Error('Resposta de partida inválida.');
                const size = fromBytes(await connection.input.readAll(2));
                const length = Number(size);
                if (!/^\d{2}$/.test(size) || length < 1 || length > 64) throw new Error('Fase da sala inválida.');
                level = fromBytes(await connection.input.readAll(length));
                if (!validSceneToken(level)) throw new Error('Fase da sala inválida.');
            }
            if (job !== request) return;
            target = { host, port: proxy ? proxy.gamePort : port, level };
            change('waiting', 'Carregando partida...');
        } catch (error) {
            if (job === request) change('code', request.connection ? (error.partialData ? 'Sala encerrada.' : error.message) : 'Anfitrião inacessível. Confira a rede.');
        } finally {
            if (job === request) clearJob(Boolean(target));
        }
    }

    function hostSetup() {
        try {
            addresses = config.advertise ? [config.advertise] : localRoomAddresses();
            if (tailIP() && !addresses.includes(tailIP())) addresses.unshift(tailIP());
            addressIndex = 0;
            change('hostSetup', addresses.length ? '' : 'Conecte a VPN ou o Wi-Fi.');
        } catch (error) {
            change('hostSetup', 'Nao foi possivel listar os enderecos.');
            log(error.message);
        }
    }

    async function createRoom() {
        if (!addresses.length || hostRequest) return;
        const request = {};
        hostRequest = request;
        change('hostLobby', 'Abrindo sala...');
        try {
            const advertised = addresses[addressIndex];
            const embedded = advertised === tailIP();
            if (embedded) {
                tunnelRole = 'host';
                await tunnel.host(config.gamePort);
                if (hostRequest !== request) return;
            }
            const room = await listenForRoom(embedded ? '127.0.0.1' : advertised, newRoomPin(), error => {
                if (error && hostRequest === request) {
                    stopHosting();
                    if (!launched) change('hostSetup', error);
                }
                dirty = true;
            }, advertised);
            if (hostRequest !== request) { room.close(); return; }
            hostRoom = room;
            change('hostLobby');
        } catch (error) {
            if (hostRequest === request) {
                stopHosting();
                change('hostSetup', 'Falha ao abrir sala. Confira o endereco.');
                log(error.message);
            }
        }
    }

    function menuItems() {
        const label = (text, y, size = 25) => ({ text, y, size, width: 390, height: 56 });
        const button = (text, y, select, x = 0, width = 400, height = 66) =>
            ({ text, x, y, select, width, height, button: true, size: 26 });
        const title = label('MULTIPLAYER', 239, 42);
        if (page === 'home') {
            return [title, button('Multiplayer mod', 112, () => { selectingHorde = false; chooseCampaign(); }),
                button(hordeMode.title, 32, () => { selectingHorde = true; chooseCampaign(); }),
                button('Entrar em uma sala', -48, () => change('code')),
                ...(config.embeddedTailscale ? [button('Tailscale experimental', -128, tailscalePage),
                    label(status || 'Aponte e aperte o gatilho', -211, 22)] :
                    [label(status || 'Aponte e aperte o gatilho', -136),
                        label('Analógico e A também funcionam', -184, 22)])];
        }
        if (page === 'tailscale') {
            const message = tunnelState?.error || (tailIP() ? 'Conectado · ' + tailIP() :
                tunnelState?.authUrl ? 'Entre na sua rede Tailscale.' :
                tunnelState?.state === 'NeedsMachineAuth' ? 'Aguarde a aprovação do dispositivo.' : 'Conectando ao Tailscale...');
            return [label('TAILSCALE', 239, 34), label(message, 110, 22),
                ...(tunnelState?.authUrl ? [button('Abrir login', 0, () => {
                    try { tunnel.openPage(tunnelState.authUrl); }
                    catch (error) { tunnelState.error = error.message; dirty = true; }
                })] : []), button('Voltar', -220, () => change('home'))];
        }
        if (page === 'campaign') {
            const offset = chapterPage * chaptersPerPage;
            const resume = campaignChoices.resume;
            const chapters = campaignChoices.chapters.slice(offset, offset + chaptersPerPage);
            return [label(selectingHorde ? 'MODO HORDA' : 'CAMPANHA COOPERATIVA', 245, 29),
                ...(!selectingHorde ? [button(campaignModes[campaignIndex].title + '   ›', 175, () => {
                    campaignIndex = (campaignIndex + 1) % campaignModes.length;
                    chooseCampaign();
                }, 0, 410, 55),
                button(resume ? 'Continuar · Fase ' + resume.chapter : 'Continuar · Sem save', 106,
                    resume ? resumeCampaign : null, 0, 410, 55)] : []),
                ...(chapters.length ? chapters.map((chapter, index) => button(
                    levelName(chapter), (selectingHorde ? 139 : 32) - index * 61,
                    campaignChoices.ready ? () => chooseLevel(chapter) : null,
                    0, 400, 55)) : [label('Conteúdo indisponível nesta instalação.', -22)]),
                button('Anteriores', -233, chapterPage > 0 ? () => {
                    chapterPage--;
                    change('campaign');
                } : null, -139, 130),
                button('Voltar', -233, () => change('home'), 0, 130),
                button(selectingHorde ? 'Mais mapas' : 'Mais fases', -233, offset + chaptersPerPage < campaignChoices.chapters.length ? () => {
                    chapterPage++;
                    change('campaign');
                } : null, 139, 130)];
        }
        if (page === 'difficulty') {
            return [label('DIFICULDADE', 239, 37), label(campaignModes.find(mode => mode.id === selection.mode).title + ' · Fase ' + selection.chapter, 171),
                ...campaignDifficulties.map((name, index) => button(name, 98 - index * 72, () => {
                    selection = { ...selection, difficulty: index };
                    hostSetup();
                })),
                button('Voltar', -223, () => chooseCampaign(false))];
        }
        if (page === 'hostSetup') {
            const chapter = (selection.resume ? 'Continuar · ' : '') + levelName(selection);
            const details = selection.mode === hordeMode.id ? chapter : chapter + ' · ' + campaignDifficulties[selection.difficulty];
            return [title, label(details, 174),
                label('Endereço da sala', 120, 23),
                ...(addresses.length ? [
                    button(addresses[addressIndex] + '   ›', 60, () => {
                        addressIndex = (addressIndex + 1) % addresses.length;
                        change('hostSetup');
                    }),
                    button('Abrir sala', -18, createRoom),
                ] : []),
                label(status, -86, 23), button('Atualizar endereços', -150, hostSetup),
                button('Voltar', -226, () => selection.resume || selectingHorde ? chooseCampaign(false) : change('difficulty'))];
        }
        if (page === 'hostLobby') {
            const horde = selection.mode === hordeMode.id;
            const canInvite = hostRoom && tunnelRole === 'host';
            const details = playableModes.find(mode => mode.id === selection.mode).title + ' · ' + levelName(selection) +
                (horde ? '' : ' · ' + campaignDifficulties[selection.difficulty]);
            const endRoom = () => { stopHosting(); chooseCampaign(false); };
            return [title, ...(hostRoom ? [
                label('Código da sala', 161),
                label(hostRoom.code.replace(/-/g, '').match(/.{1,4}/g).join('  '), 105, 34),
                label(hostRoom.playerCount + ' / ' + ROOM_CAPACITY + (hostRoom.playerCount > 1 ? '   Jogadores no lobby' : '   Aguardando convidados'), 45),
                label(details, -3, 21),
                button(horde ? 'Iniciar Horda' : 'Iniciar campanha', -82, hostRoom.canStart(selection.level) ? () => {
                    if (hostRoom?.canStart(selection.level)) target = { hosting: true, level: selection.level, selection };
                } : null),
                label(status || (hostRoom.playerCount > 1 && !hostRoom.canStart(selection.level)
                    ? 'O convidado precisa atualizar o mod.' : ''), -139, 22),
            ] : [label(status, 100)]),
                ...(canInvite ? [button('Convidar amigo', -228, () => {
                    try {
                        tunnel.openPage('https://login.tailscale.com/admin/machines');
                        change('hostLobby', 'No navegador, compartilhe arizona-quest.');
                    } catch (error) {
                        change('hostLobby', error.message);
                    }
                }, -102, 194), button('Encerrar sala', -228, endRoom, 102, 194)] :
                    [button('Encerrar sala', -228, endRoom)])];
        }
        if (page === 'code') {
            const code = digits.padEnd(16, '_').match(/.{4}/g).join('  ');
            const keys = Array.from('123456789<0*', (key, i) => {
                const action = key === '*' ? (digits.length === 16 ? join : null) : () => {
                    digits = key === '<' ? digits.slice(0, -1) : (digits + key).slice(0, 16);
                    change('code');
                };
                return button(key === '<' ? 'Apagar' : key === '*' ? 'Entrar' : key,
                    63 - Math.floor(i / 3) * 68, action, (i % 3 - 1) * 127, 122, 64);
            });
            return [title, label(code, 164, 34), label(status || 'Digite o código da sala', 117, 22),
                ...keys, button('Voltar', -228, () => change('home'))];
        }
        return [title, label(status, 95),
            button('Sair da sala', -50, () => { clearJob(); change('code'); })];
    }

    function makeRect(name, owner, x, y, w, h, z = 0) {
        const go = api.allocate(gameObject);
        api.call(construct, go, [api.string(name)]);
        api.call(layer, go, [panelLayer]);
        const layout = api.call(add, go, [api.target(types.rect)]);
        api.call(setParent, layout, [owner, no]);
        for (const setAnchor of [setAnchorMin, setAnchorMax]) api.call(setAnchor, layout, [center]);
        api.call(setPosition, layout, [floats([x, y, z])]);
        api.call(setRectSize, layout, [floats([w, h])]);
        return { go, layout };
    }

    function addGraphic(go, type, tint, raycast) {
        const element = api.call(add, go, [api.target(types[type])]);
        api.call(setColor, element, [tint]);
        api.call(setRaycast, element, [raycast ? yes : no]);
        return element;
    }

    function nativeMenuCanvas() {
        const canvases = api.call(find, nil, [api.target(types.canvas), no]);
        if (canvases.isNull()) return nil;
        const count = api.arrayLength(canvases).toNumber();
        const nameOf = object => {
            const name = api.call(getName, object, []);
            return name.add(20).readUtf16String(name.add(16).readS32());
        };
        for (let i = 0; i < count; i++) {
            const candidate = canvases.add(32 + i * Process.pointerSize).readPointer();
            if (api.unbox(api.call(getMode, candidate, [])).readS32() !== 2 ||
                nameOf(candidate) !== 'Canvas') continue;
            const layout = api.call(getTransform, candidate, []);
            const owner = api.call(parent, layout, []);
            if (!owner.isNull() && nameOf(owner) === 'MainMenuScreen') return layout;
        }
        return nil;
    }

    function mountPanel(now) {
        if (panelRoot && api.unbox(api.call(alive, nil, [api.target(panelRoot)])).readU8()) return true;
        if (panelRoot) removePanel();
        if (now < nextSearch) return false;
        nextSearch = now + 750;
        const layout = nativeMenuCanvas();
        if (layout.isNull()) return false;
        const nativeRect = api.unbox(api.call(getRect, layout, []));
        const nativeWidth = nativeRect.add(8).readFloat();
        if (nativeWidth <= 0) return false;
        panelLayer = integer(api.unbox(api.call(getLayer, api.call(getObject, layout, []), [])).readS32());
        const scale = api.unbox(api.call(getWorldScale, layout, []));
        const depthScale = Math.abs(scale.add(8).readFloat());
        if (!Number.isFinite(depthScale) || depthScale <= 0) return false;

        // Leave the far edge of the angled panel 2 cm in front of the native menu plane.
        const x = nativeWidth / 2 + gap + width / 2;
        const depth = -(width / 2 * Math.sin(yaw) + 0.02 / depthScale);
        const panel = makeRect('Arizona Multiplayer', layout, x, 0, width, height, depth);
        api.call(setLocalRotation, panel.layout, [panelRotation]);
        panelRoot = api.root(panel.go, 0);
        addGraphic(panel.go, 'image', colors.panel, false);
        const stripe = makeRect('Multiplayer accent', panel.layout, 0, (height - 6) / 2, width, 6);
        addGraphic(stripe.go, 'image', colors.accent, false);
        dirty = true;
        log('Painel multiplayer fixado a direita e a frente do menu nativo.');
        return true;
    }

    function removePanel() {
        pendingClick = pointerFocus = highlighted = triggerPress = undefined;
        if (!panelRoot) return;
        const panel = api.target(panelRoot);
        if (api.unbox(api.call(alive, nil, [panel])).readU8()) {
            api.call(visible, panel, [no]);
            api.call(destroy, nil, [panel]);
        }
        api.free(panelRoot);
        panelRoot = 0;
        items = [];
    }

    function drawPanel() {
        const panel = api.call(getGameObjectTransform, api.target(panelRoot), []);
        const rows = menuItems();
        for (let index = Math.max(items.length, rows.length) - 1; index >= 0; index--) {
            const row = rows[index];
            const item = items[index];
            const sameLayout = item && row && item.button === row.button && item.x === row.x &&
                item.y === row.y && item.width === row.width && item.height === row.height;
            if (item && !sameLayout) {
                if (item === pointerFocus) pointerFocus = undefined;
                if (item === highlighted) highlighted = undefined;
                api.call(visible, item.go, [no]);
                api.call(destroy, nil, [item.go]);
                items[index] = undefined;
            }
        }
        items.length = rows.length;
        rows.forEach((row, index) => {
            let item = items[index];
            if (!item) {
                const view = makeRect(row.button ? 'Multiplayer button' : 'Multiplayer label',
                    panel, row.x || 0, row.y, row.width, row.height);
                item = { ...row, go: view.go };
                let label = view;
                if (row.button) {
                    item.background = addGraphic(view.go, 'image', colors.button, false);
                    item.control = api.call(add, view.go, [api.target(types.button)]);
                    api.call(setTarget, item.control, [item.background]);
                    api.call(setTransition, item.control, [noTransition]);
                    label = makeRect('Label', view.layout, 0, 0, row.width - 16, row.height);
                }
                item.caption = api.call(add, label.go, [api.target(types.text)]);
                api.call(setRaycast, item.caption, [no]);
                api.call(setWrap, item.caption, [row.button ? no : yes]);
                api.call(setAlignment, item.caption, [alignment]);
                items[index] = item;
            }
            item.select = row.select;
            item.text = row.text;
            api.call(setText, item.caption, [api.string(row.text)]);
            api.call(setFontSize, item.caption, [floats([row.size])]);
            api.call(setTextColor, item.caption, [row.button || index === 0 ? colors.text : colors.secondary]);
            if (item.control) {
                const enabled = row.select ? yes : no;
                api.call(setRaycast, item.background, [enabled]);
                api.call(setInteractable, item.control, [enabled]);
                api.call(setColor, item.background, [colors.button]);
            }
        });
        pendingClick = undefined;
        dirty = false;
    }

    function gameLaserReader() {
        const ugui = name => api.findClass('Vertigo.UI.UGUI', '', name);
        const eventSystem = api.findClass('UnityEngine.UI', 'UnityEngine.EventSystems', 'EventSystem');
        const current = get(eventSystem, 'get_current');
        const inputModule = get(eventSystem, 'get_currentInputModule');
        const moduleClass = ugui('VRInputModule');
        const activeRay = get(moduleClass, 'GetActiveUIRayCaster');
        const handRay = ugui('HandUIRayCasterBehaviour');
        const handSide = get(handRay, 'get_Hand');
        const getPose = get(handRay, 'get_RaycasterPositionRotation');
        const poseType = api.findClass('Vertigo.Core', '', 'IPositionRotation');
        const poseMethod = api.method(poseType, 'GetPositionAndRotation', [null, null]);
        const origin = Memory.alloc(12), rotation = Memory.alloc(16);
        const vector = p => [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat()];

        return () => {
            const events = api.call(current, nil, []);
            if (events.isNull()) return;
            const module = api.call(inputModule, events, []);
            if (module.isNull() || !api.getClass(module).equals(moduleClass)) return;
            const ray = api.call(activeRay, module, []);
            if (ray.isNull() || !api.getClass(ray).equals(handRay)) return;
            const hand = api.unbox(api.call(handSide, ray, [])).readS32() - 1;
            const pose = api.call(getPose, ray, []);
            if (pose.isNull() || hand < 0 || hand > 1) return;
            const method = api.virtualMethod(pose, poseMethod);
            if (method.isNull()) return;
            api.call(method, pose, [origin, rotation]);
            const [x, y, z] = vector(rotation);
            const w = rotation.add(12).readFloat();
            const direction = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
            const panel = api.call(getGameObjectTransform, api.target(panelRoot), []);
            const point = vector(api.unbox(api.call(toLocal, panel, [origin])));
            const rayVector = vector(api.unbox(api.call(localDirection, panel, [floats(direction)])));
            if (rayVector[2] <= 0) return { hand };
            const distance = -point[2] / rayVector[2];
            if (distance <= 0 || distance > 5) return { hand };
            const hitX = point[0] + distance * rayVector[0];
            const hitY = point[1] + distance * rayVector[1];
            const item = items.find(item => item.select &&
                Math.abs(hitX - (item.x || 0)) <= item.width / 2 + 2 &&
                Math.abs(hitY - item.y) <= item.height / 2 + 1);
            return { hand, item };
        };
    }

    function buttonAt(control) {
        return items.find(item => item?.select && item.control.equals(control));
    }
    const events = [
        [ui('Button'), 'OnPointerClick', item => {
            if (!dirty && !launched && Date.now() - lastFallback > 100) pendingClick = item;
        }],
        [selectable, 'OnPointerEnter', item => { pointerFocus = item; }],
        [selectable, 'OnPointerExit', item => {
            if (pointerFocus === item) pointerFocus = undefined;
        }],
    ];
    for (const [klass, name, handle] of events) {
        const method = api.method(klass, name, [0x12]).readPointer();
        listeners.push(Interceptor.attach(method, {
            onEnter(args) {
                const item = buttonAt(args[0]);
                if (item) handle(item);
            },
        }));
    }

    function frame(now) {
        if (!sceneRoot) return;
        const scene = api.target(sceneRoot);
        if (!api.unbox(api.call(menu, scene, [])).readU8()) {
            if (panelRoot) {
                removePanel();
                clearJob();
                target = null;
                if (!launched) change('home');
            }
            if (launched) {
                config.leftMenu = true;
                if (config.hosting && hostRoom && config.tcpReady) {
                    const room = hostRoom;
                    hostRoom = null;
                    hostRequest = null;
                    const level = launchedScene;
                    room.start(config.gamePort, level).then(sent =>
                        log(sent + ' convidado(s) liberado(s) para ' + level + '.'));
                }
                if (hostRoom && now > config.launchDeadline) stopHosting();
            } else if (hostRoom || hostRequest) {
                stopHosting();
                change('home');
            }
            return;
        }
        if (launched) {
            if (!config.leftMenu && now < config.launchDeadline) return;
            launched = false;
            stopHosting();
            stopTunnel('guest');
            config.host = undefined;
            config.hosting = false;
            config.campaignRoom = false;
            config.leftMenu = false;
            change('home', '');
        }
        if (target) {
            const endpoint = target;
            target = null;
            if (endpoint.hosting && !hostRoom?.canStart(endpoint.level)) return;
            try {
                removePanel();
                startCampaign(scene, endpoint);
                launchedScene = endpoint.level;
                launched = true;
                config.launchDeadline = now + 120000;
            } catch (error) {
                if (!endpoint.hosting) stopTunnel('guest');
                config.host = undefined;
                config.hosting = false;
                config.campaignRoom = false;
                change(endpoint.hosting ? 'hostLobby' : 'code', error.message);
                log('Falha ao iniciar campanha: ' + error.message);
            }
            return;
        }
        if (!mountPanel(now)) return;
        if (!catalogDiscovered) {
            catalogDiscovered = true;
            try { campaign.discover(); }
            catch (error) { log('Catálogo de campanha: ' + error.message); }
        }
        const redrawn = dirty;
        if (redrawn) drawPanel();

        const buttons = items.filter(item => item.select);
        let pointerClick = pendingClick;
        let buttonClick, hit;
        pendingClick = undefined;
        if (readLaser) {
            try { hit = readLaser(); }
            catch (error) {
                readLaser = undefined;
                log('Falha na leitura do laser: ' + error.message);
            }
        }
        if (readTouch) {
            try {
                const input = readTouch();
                const axis = Math.abs(input.stick[0]) > Math.abs(input.stick[1]) ?
                    input.stick[0] : -input.stick[1];
                const moved = Math.abs(axis) > 0.68;
                if (moved && !stickHeld && buttons.length) {
                    stickIndex = stickIndex < 0 ? (axis > 0 ? 0 : buttons.length - 1) :
                        (stickIndex + Math.sign(axis) + buttons.length) % buttons.length;
                }
                stickHeld = moved;
                if (input.clicked) buttonClick = buttons[stickIndex];

                if (pointerClick) triggerPress = undefined;
                else if (triggerPress) {
                    const sameHand = hit?.hand === triggerPress.hand;
                    if (sameHand && hit.item === triggerPress.item) triggerPress.lastHitAt = now;
                    // Keep the press through a brief tracking miss, but cancel when another button is targeted.
                    if (sameHand && hit.item && hit.item !== triggerPress.item) triggerPress.lastHitAt = 0;
                    if (input.trigger[triggerPress.hand] < 0.25) {
                        if (now - triggerPress.lastHitAt <= 75 && triggerPress.item.select &&
                            items.includes(triggerPress.item)) {
                            pointerClick = triggerPress.item;
                            lastFallback = now;
                        }
                        triggerPress = undefined;
                    }
                } else if (hit?.item && input.trigger[hit.hand] > 0.65) {
                    triggerPress = { ...hit, lastHitAt: now };
                }
            } catch (error) {
                readTouch = undefined;
                log('Falha na leitura do controle Touch: ' + error.message);
            }
        }
        const focused = hit?.item || (pointerFocus?.select ? pointerFocus : buttons[stickIndex]);
        if (highlighted && highlighted !== focused) api.call(setColor, highlighted.background, [colors.button]);
        if (focused && (focused !== highlighted || redrawn)) api.call(setColor, focused.background, [colors.focus]);
        highlighted = focused;
        const clicked = pointerClick || buttonClick;
        if (clicked) {
            log((pointerClick ? 'Ponteiro do jogo' : 'Botão A') + ': ' + clicked.text);
            clicked.select();
        }
    }

    function update() {
        const now = Date.now();
        if (failed || now < nextTick) return;
        nextTick = now + 16;
        try { frame(now); }
        catch (error) {
            failed = true;
            log('Menu indisponivel: ' + (error.stack || error.message));
            try { removePanel(); } catch (_) {}
            clearJob();
            stopHosting();
            closeTunnel();
        }
    }
    listeners.push(Interceptor.attach(render, { onLeave: update }));
    listeners.push(Interceptor.attach(preCull, { onLeave: update }));
    listeners.push({ detach() {
        clearJob();
        stopHosting();
        closeTunnel();
        if (sceneRoot) api.free(sceneRoot);
        removePanel();
    } });
    return scene => {
        if (sceneRoot && api.target(sceneRoot).equals(scene)) return;
        if (sceneRoot) api.free(sceneRoot);
        sceneRoot = api.root(scene, 0);
    };
}

function options(parameters) {
    const { mode, host, port = 12370 } = parameters || {};
    if (!['host', 'client', 'menu'].includes(mode)) throw new Error('Expected mode host, client or menu');
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port');
    if (mode === 'menu' && (port === 12371 || (parameters.advertise && !privateIPv4(parameters.advertise))))
        throw new Error('Endereco ou porta da sala invalidos');
    if (mode === 'client' && !privateIPv4(host)) throw new Error('Use a private LAN or VPN IPv4 address');
    return {
        mode, host: mode === 'menu' ? undefined : host, port, gamePort: port, advertise: parameters.advertise,
        embeddedTailscale: mode === 'menu' && parameters.embeddedTailscale === true,
        campaign: mode !== 'menu' && parameters.campaign === true,
        directSession: mode === 'menu' || parameters.directSession === true,
    };
}

function findAndroidIl2Cpp() {
    const libc = Process.getModuleByName('libc.so');
    const libdl = Process.getModuleByName('libdl.so');
    const iterate = new NativeFunction(libc.getExportByName('dl_iterate_phdr'), 'int', ['pointer', 'pointer']);
    const open = new NativeFunction(libdl.getExportByName('dlopen'), 'pointer', ['pointer', 'int']);
    const symbol = new NativeFunction(libdl.getExportByName('dlsym'), 'pointer', ['pointer', 'pointer']);
    const close = new NativeFunction(libdl.getExportByName('dlclose'), 'int', ['pointer']);
    let module;
    const visitor = new NativeCallback(info => {
        const name = info.add(8).readPointer();
        const path = name.isNull() ? '' : name.readCString();
        if (!path.endsWith('/libil2cpp.so')) return 0;
        // dl_phdr_info and ELF64 program headers on Android ARM64.
        const headers = info.add(16).readPointer();
        const count = info.add(24).readU16();
        let size = 0;
        for (let index = 0; index < count; index++) {
            const header = headers.add(index * 56);
            if (header.readU32() === 1) {
                size = Math.max(size, header.add(16).readU64().toNumber() + header.add(40).readU64().toNumber());
            }
        }
        module = { base: info.readPointer(), path, size };
        return 1;
    }, 'int', ['pointer', 'ulong', 'pointer']);
    iterate(visitor, ptr(0));
    if (!module) return null;
    const handle = open(Memory.allocUtf8String(module.path), 0x6); // RTLD_NOLOAD | RTLD_NOW
    if (handle.isNull()) return null;
    closeIl2Cpp = () => close(handle);
    module.getExportByName = name => {
        const address = symbol(handle, Memory.allocUtf8String(name));
        if (address.isNull()) throw new Error('Missing IL2CPP export ' + name);
        return address;
    };
    return module;
}

function unload() {
    if (scheduled !== undefined) clearTimeout(scheduled);
    scheduled = undefined;
    while (listeners.length) listeners.pop().detach();
    clearPending();
    clearPending = () => {};
    closeIl2Cpp();
    closeIl2Cpp = () => {};
    active = false;
}

rpc.exports = {
    init(stage, parameters) {
        if (active) return;
        const config = options(parameters);
        if (Process.platform !== 'linux' || Process.arch !== 'arm64') {
            throw new Error('Expected Android arm64');
        }
        const androidLog = Process.findModuleByName('liblog.so');
        const write = androidLog && androidLog.findExportByName('__android_log_write');
        if (write) {
            const androidWrite = new NativeFunction(write, 'int', ['int', 'pointer', 'pointer']);
            const tag = Memory.allocUtf8String('ArizonaCoop');
            log = (message) => androidWrite(4, tag, Memory.allocUtf8String(message));
        }
        active = true;
        log('Gadget script ' + stage + ' / ' + config.mode + '; waiting for IL2CPP');
        const deadline = Date.now() + 120000;
        function installHooks(module, game) {
            try {
                install(module, game, config);
                log('Build ID verified; ' + config.mode + ' hooks installed');
            } catch (error) {
                while (listeners.length) listeners.pop().detach();
                log('mod inactive: ' + (error.stack || error.message));
            }
        }
        function attempt() {
            scheduled = undefined;
            if (!active) return;
            try {
                const module = Process.findModuleByName('libil2cpp.so') || findAndroidIl2Cpp();
                if (!module) {
                    if (Date.now() < deadline) scheduled = setTimeout(attempt, 150);
                    else log('mod inactive: libil2cpp.so not found');
                    return;
                }
                log('IL2CPP detected: ' + module.path);
                const buildId = readBuildId(module);
                const game = GAME_BUILDS.get(buildId);
                if (!game) {
                    throw new Error('Unsupported libil2cpp.so Build ID: ' + buildId);
                }
                if (config.mode === 'menu') {
                    // ClientGame.PreGameSystemsSetup runs on a managed thread before the save and scene systems are created.
                    let started = false;
                    listeners.push(Interceptor.attach(module.base.add(game.clientSystemSetup), {
                        onEnter() {
                            if (started) return;
                            started = true;
                            installHooks(module, game);
                        },
                    }));
                } else installHooks(module, game);
            } catch (error) {
                log('mod inactive: ' + (error.stack || error.message));
            }
        }
        // The game loads its libraries after the Gadget starts.
        scheduled = setTimeout(attempt, 0);
    },
    dispose: unload,
};
