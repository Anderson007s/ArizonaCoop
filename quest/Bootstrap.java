package mod.arizonacoop;

import android.content.Context;
import android.content.Intent;
import android.content.res.AssetManager;
import android.net.Uri;
import android.os.FileObserver;
import android.os.Handler;
import android.os.Looper;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

public final class Bootstrap {
    private static final String TAG = "ArizonaCoop";
    private static final String ASSETS = "arizona_coop/";
    private static final String LIBRARY = "libazhost.so";
    private static final String TAILSCALE = "libaztailscale_helper.so";
    private static final String BROWSER_REQUEST = "tailscale-browser";
    private static final String START_REQUEST = "tailscale-start";
    private static FileObserver browserObserver;
    private static Process tailscale;
    private static boolean loaded;

    private Bootstrap() {}

    public static synchronized void start(Context context) {
        if (loaded) return;
        try {
            AssetManager assets = context.getAssets();
            File helper = new File(context.getApplicationInfo().nativeLibraryDir, TAILSCALE);
            String[] payload = {LIBRARY, "libazhost.config.so", "arizona-coop.js"};
            File directory = context.getDir("arizona_coop", Context.MODE_PRIVATE);
            File installed = new File(directory, "payload.id");
            String version;
            try (BufferedReader reader = new BufferedReader(
                    new InputStreamReader(assets.open(ASSETS + "payload.id"), StandardCharsets.US_ASCII))) {
                version = reader.readLine();
                if (version == null) throw new IOException("Versão do mod ausente.");
            }

            boolean current = installed.isFile() &&
                    version.equals(new String(Files.readAllBytes(installed.toPath()), StandardCharsets.US_ASCII));
            for (String name : payload) current &= new File(directory, name).isFile();
            if (!current) {
                for (String name : payload) copy(assets, directory, name);
                copy(assets, directory, "payload.id");
            }
            if (helper.isFile()) {
                Os.setenv("ARIZONA_COOP_PAYLOAD_DIR", directory.getAbsolutePath(), true);
                observeTailscaleRequests(context.getApplicationContext(), directory, helper);
            }
            System.load(new File(directory, LIBRARY).getAbsolutePath());
            loaded = true;
            Log.i(TAG, "Mod iniciado pelo jogo.");
        } catch (IOException | ErrnoException | RuntimeException | LinkageError error) {
            Log.e(TAG, "Falha no carregamento automático do mod.", error);
        }
    }

    private static void observeTailscaleRequests(Context context, File directory, File helper) throws IOException {
        File request = new File(directory, BROWSER_REQUEST);
        Files.deleteIfExists(request.toPath());
        Files.deleteIfExists(new File(directory, START_REQUEST).toPath());
        Handler main = new Handler(Looper.getMainLooper());
        browserObserver = new FileObserver(directory, FileObserver.CLOSE_WRITE) {
            @Override public void onEvent(int event, String path) {
                if (BROWSER_REQUEST.equals(path)) main.post(() -> openTailscalePage(context, request));
                if (START_REQUEST.equals(path)) main.post(() -> startTailscale(directory, helper));
            }
        };
        browserObserver.startWatching();
    }

    private static void startTailscale(File directory, File helper) {
        if (tailscale != null && tailscale.isAlive()) return;
        try {
            Files.deleteIfExists(new File(directory, "ts.sock").toPath());
            tailscale = new ProcessBuilder(helper.getAbsolutePath(), directory.getAbsolutePath())
                    .redirectErrorStream(true)
                    .redirectOutput(new File(directory, "tailscale-process.log"))
                    .start();
            Log.i(TAG, "Processo Tailscale iniciado separadamente.");
        } catch (IOException | RuntimeException error) {
            Log.e(TAG, "Falha ao iniciar o processo Tailscale.", error);
        }
    }

    private static void openTailscalePage(Context context, File request) {
        try {
            if (!request.isFile()) return;
            Uri url = request.length() <= 4096
                    ? Uri.parse(new String(Files.readAllBytes(request.toPath()), StandardCharsets.US_ASCII))
                    : Uri.EMPTY;
            Files.deleteIfExists(request.toPath());
            if (!"https".equals(url.getScheme()) || !"login.tailscale.com".equals(url.getEncodedAuthority())) return;
            context.startActivity(new Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            Log.i(TAG, "/admin/machines".equals(url.getPath())
                    ? "Painel de máquinas do Tailscale aberto no navegador."
                    : "Login do Tailscale aberto no navegador.");
        } catch (IOException | RuntimeException error) {
            Log.e(TAG, "Não foi possível abrir o navegador para o Tailscale.", error);
        }
    }

    private static void copy(AssetManager assets, File directory, String name) throws IOException {
        File staged = File.createTempFile("az-", ".tmp", directory);
        try {
            try (InputStream input = assets.open(ASSETS + name);
                 FileOutputStream output = new FileOutputStream(staged)) {
                if (!staged.setReadOnly()) throw new IOException("Falha ao proteger " + name);
                byte[] buffer = new byte[65536];
                for (int count; (count = input.read(buffer)) != -1;) output.write(buffer, 0, count);
                output.getFD().sync();
            }
            if (!staged.renameTo(new File(directory, name))) throw new IOException("Falha ao instalar " + name);
        } finally {
            if (staged.exists()) staged.delete();
        }
    }
}
