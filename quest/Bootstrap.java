package mod.arizonacoop;

import android.content.Context;
import android.content.res.AssetManager;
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
    private static final String[] PAYLOAD = {LIBRARY, "libazhost.config.so", "arizona-coop.js"};
    private static boolean loaded;

    private Bootstrap() {}

    public static synchronized void start(Context context) {
        if (loaded) return;
        try {
            AssetManager assets = context.getAssets();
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
            for (String name : PAYLOAD) current &= new File(directory, name).isFile();
            if (!current) {
                for (String name : PAYLOAD) copy(assets, directory, name);
                copy(assets, directory, "payload.id");
            }
            System.load(new File(directory, LIBRARY).getAbsolutePath());
            loaded = true;
            Log.i(TAG, "Mod iniciado pelo jogo.");
        } catch (IOException | RuntimeException | LinkageError error) {
            Log.e(TAG, "Falha no carregamento automático do mod.", error);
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
