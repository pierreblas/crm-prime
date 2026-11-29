package com.driony.app;

import android.content.Context;
import android.content.pm.PackageManager;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Lo que la web necesita saber de esta app antes de pedirle nada.
 *
 * Sobre todo, si puede recibir avisos: eso depende de que la app se haya
 * compilado con el archivo de Firebase (google-services.json). Sin él, pedir
 * la dirección del celular cierra la app, así que la web pregunta primero.
 */
@CapacitorPlugin(name = "Driony")
public class DrionyPlugin extends Plugin {

    @PluginMethod
    public void info(PluginCall call) {
        JSObject info = new JSObject();
        info.put("push", pushAvailable());
        info.put("version", version());
        call.resolve(info);
    }

    /** Firebase deja este dato en la app al compilarla con su archivo; sin el archivo no existe. */
    private boolean pushAvailable() {
        Context context = getContext();
        return context.getResources().getIdentifier("google_app_id", "string", context.getPackageName()) != 0;
    }

    private String version() {
        try {
            Context context = getContext();
            return context.getPackageManager().getPackageInfo(context.getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }
}
