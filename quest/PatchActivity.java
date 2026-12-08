import java.io.File;
import java.util.ArrayList;
import java.util.List;

import com.android.tools.smali.dexlib2.AccessFlags;
import com.android.tools.smali.dexlib2.DexFileFactory;
import com.android.tools.smali.dexlib2.Opcode;
import com.android.tools.smali.dexlib2.Opcodes;
import com.android.tools.smali.dexlib2.builder.MutableMethodImplementation;
import com.android.tools.smali.dexlib2.builder.instruction.BuilderInstruction3rc;
import com.android.tools.smali.dexlib2.iface.ClassDef;
import com.android.tools.smali.dexlib2.iface.Method;
import com.android.tools.smali.dexlib2.immutable.ImmutableClassDef;
import com.android.tools.smali.dexlib2.immutable.ImmutableDexFile;
import com.android.tools.smali.dexlib2.immutable.ImmutableMethod;
import com.android.tools.smali.dexlib2.immutable.reference.ImmutableMethodReference;
import com.android.tools.smali.dexlib2.writer.pool.DexPool;

public final class PatchActivity {
    private static final String ACTIVITY = "Lcom/unity3d/player/UnityPlayerActivity;";
    private static final String BOOTSTRAP = "Lmod/arizonacoop/Bootstrap;";

    public static void main(String[] args) throws Exception {
        var dex = DexFileFactory.loadDexFile(new File(args[0]), Opcodes.forApi(32));
        List<ClassDef> classes = new ArrayList<>();
        boolean patched = false;
        for (ClassDef type : dex.getClasses()) {
            if (type.getType().equals(BOOTSTRAP)) throw new IllegalArgumentException("O APK já contém o mod.");
            if (type.getType().equals(ACTIVITY)) {
                classes.add(patch(type));
                patched = true;
            } else {
                classes.add(type);
            }
        }
        if (patched) DexPool.writeTo(args[1], new ImmutableDexFile(dex.getOpcodes(), classes));
    }

    private static ClassDef patch(ClassDef type) {
        List<Method> methods = new ArrayList<>();
        int patched = 0;
        for (Method method : type.getMethods()) {
            if (method.getName().equals("onCreate") && method.getReturnType().equals("V") &&
                    method.getParameters().size() == 1 &&
                    method.getParameters().get(0).getType().equals("Landroid/os/Bundle;")) {
                if (method.getImplementation() == null || AccessFlags.STATIC.isSet(method.getAccessFlags())) {
                    throw new IllegalArgumentException("UnityPlayerActivity.onCreate incompatível.");
                }
                var implementation = new MutableMethodImplementation(method.getImplementation());
                var bootstrap = new ImmutableMethodReference(BOOTSTRAP, "start",
                        List.of("Landroid/content/Context;"), "V");
                int activity = implementation.getRegisterCount() - 2; // p0, followed by Bundle p1.
                implementation.addInstruction(0,
                        new BuilderInstruction3rc(Opcode.INVOKE_STATIC_RANGE, activity, 1, bootstrap));
                methods.add(new ImmutableMethod(method.getDefiningClass(), method.getName(), method.getParameters(),
                        method.getReturnType(), method.getAccessFlags(), method.getAnnotations(),
                        method.getHiddenApiRestrictions(), implementation));
                patched++;
            } else {
                methods.add(method);
            }
        }
        if (patched != 1) throw new IllegalArgumentException("UnityPlayerActivity.onCreate não encontrada.");
        return new ImmutableClassDef(type.getType(), type.getAccessFlags(), type.getSuperclass(),
                type.getInterfaces(), type.getSourceFile(), type.getAnnotations(), type.getFields(), methods);
    }
}
