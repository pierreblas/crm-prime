package com.driony.app;

import android.os.Bundle;
import android.webkit.CookieManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Antes de arrancar: así la web ya lo encuentra en su primera pregunta.
        registerPlugin(DrionyPlugin.class);
        super.onCreate(savedInstanceState);
    }

    @Override
    public void onPause() {
        super.onPause();
        // La sesión vive en las cookies y Android las guarda en el disco cuando le parece. Driony renueva la
        // sesión cada pocos minutos: si el sistema cierra la app con la última sin guardar, al volver habría
        // que entrar otra vez. Por eso se guardan cada vez que la app deja de estar en pantalla.
        CookieManager.getInstance().flush();
    }
}
