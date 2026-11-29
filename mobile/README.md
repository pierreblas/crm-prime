# Driony en el celular

La app de Driony para Android: la misma web, envuelta en una app de tienda con [Capacitor](https://capacitorjs.com). No lleva Driony dentro; lo abre desde su dirección. Lo que añade:

- **Avisos al celular** cuando entra un chat, un cliente responde o la IA pasa un chat. Tocar el aviso abre ese chat.
- **Abre donde te quedaste**: recuerda en qué empresa entraste (cada una vive en su dirección) y la próxima vez va directo ahí.
- El botón «atrás» de Android, la pantalla de arranque con la marca y un aviso propio cuando no hay conexión.

Qué avisos recibe cada persona se elige en **Mi cuenta › Avisos en el celular**. El envío lo hace la API (`apps/api/src/modules/push`).

## Qué hay aquí

| | |
|---|---|
| `www/` | La pantalla de arranque: decide a qué dirección ir y dice cuándo no hay conexión. |
| `scripts/configure.mjs` | Escribe `capacitor.config.json` y `www/config.js` según dónde vive tu Driony. |
| `android/` | El proyecto de Android (se abre con Android Studio). |

Esta carpeta no forma parte de los *workspaces* del repositorio: tiene sus propias dependencias y no entra en las imágenes de Docker.

## Compilar para probar

Hace falta Node 22, Android Studio (trae Java 21) y el SDK de Android.

```bash
cd mobile
npm install
npm run sync                      # configura para https://driony.com y copia todo a android/
cd android
./gradlew assembleDebug           # deja la app en app/build/outputs/apk/debug/app-debug.apk
```

Para probar contra una web en tu máquina con el emulador:

```bash
DRIONY_APP_URL=http://localhost:3012/login npm run sync
adb reverse tcp:3012 tcp:3012     # la web
adb reverse tcp:3011 tcp:3011     # la API (tiempo real)
```

## Una instalación propia

La app publicada es la de driony.com. Si alojas tu propio Driony y quieres tu app:

```bash
DRIONY_APP_URL=https://crm.tu-empresa.com/login DRIONY_APP_ID=com.tuempresa.crm DRIONY_APP_NAME="Tu CRM" npm run sync
```

`DRIONY_APP_ID` es la identidad de la app en la tienda y no se puede cambiar después de publicarla (cámbialo también en `android/app/build.gradle`).

## Avisos: Firebase

Los avisos viajan por Firebase Cloud Messaging, que es gratis. Hacen falta dos archivos del mismo proyecto de Firebase; ninguno va al repositorio.

1. En [Firebase](https://console.firebase.google.com) crea un proyecto y añade una **app de Android** con el nombre de paquete `com.driony.app`.
2. Descarga **`google-services.json`** y ponlo en `mobile/android/app/`. Sin él la app compila y funciona, pero sin avisos.
3. En **Configuración del proyecto › Cuentas de servicio › Generar nueva clave privada** descarga la cuenta de servicio. Va en el servidor, en `FCM_SERVICE_ACCOUNT` (en base64, una sola línea: `base64 -w0 cuenta.json`).
4. Comprueba el servidor: `node dist/scripts/push.js check` dentro del contenedor de la API. Y en un celular: **Mi cuenta › Avisos en el celular › Probar aviso**.

## Publicar en Play Store

1. Crea la firma una sola vez y guárdala bien: si se pierde, no se puede actualizar la app.

   ```bash
   keytool -genkey -v -keystore driony.jks -keyalg RSA -keysize 2048 -validity 10000 -alias driony
   ```

2. Escribe `mobile/android/keystore.properties` (no va al repositorio):

   ```properties
   storeFile=../driony.jks
   storePassword=...
   keyAlias=driony
   keyPassword=...
   ```

3. Sube el número de versión en `android/app/build.gradle` (`versionCode` siempre uno más) y compila:

   ```bash
   ./gradlew bundleRelease       # app/build/outputs/bundle/release/app-release.aab
   ```

4. Sube ese `.aab` en Play Console.

## Lo que todavía no hace

- **iPhone.** Apple suele rechazar las webs envueltas; está previsto con la app nativa.
- **Tomar una foto desde la app** al adjuntar (sí deja elegir una de la galería) y **descargar archivos** del chat.
- **Funcionar sin conexión**: sin internet enseña el aviso y un botón para reintentar.
