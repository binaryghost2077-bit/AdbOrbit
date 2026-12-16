# <img src="public/icons/app-icon-192.png" alt="AdbOrbit Logo" width="36" align="center" /> AdbOrbit

Lokale Web-Oberfläche und MCP-Server für ADB, Android-Geräte und Android-Emulatoren (AVDs) auf dem PC.

Local web interface and MCP server for ADB, Android devices and Android emulators (AVDs) on the PC.

**[Deutsch](#deutsch) · [English](#english)**

---

# Deutsch

## Überblick

**AdbOrbit** ist ein lokales Werkzeug für Windows-PCs. Es verbindet mehrere Android-Geräte gleichzeitig über ADB (USB, Emulatoren und Wireless-ADB) und steuert sie über eine Weboberfläche in deutscher Sprache. Die Oberfläche läuft nur auf `127.0.0.1` und ist nicht für das Internet gedacht.

* Ein Server, eine Weboberfläche und eine MCP-Schnittstelle für KI-Programme.
* Mehrere Geräte gleichzeitig auswählen und dieselbe Aktion auf allen ausführen.
* Kein Frontend-Framework, keine zusätzlichen Laufzeit-Bibliotheken. Der Server nutzt Bun und die eingebauten Module.
* Alle Geräte-, Paket-, Emulator- und Messdaten bleiben auf dem PC. Nur Downloads für das Android-SDK kommen von Google; APK- und Pushed-Dateien gehen an das gewählte Gerät.
* Beim ersten Start zeigt die Oberfläche einen Haftungshinweis (Disclaimer) an. Du musst ihn bestätigen.

## Funktionen und Seiten

Die Weboberfläche hat 16 Seiten:

| Seite | Zweck |
| --- | --- |
| **Geräte** | Verbundene Geräte anzeigen (USB, Emulator, Wireless-ADB), Status sehen, Geräte für Aktionen auswählen. Aktionen gelten für alle gewählten Geräte. |
| **Info** | Geräteinformationen lesen, zum Beispiel Modell, Android-Version und weitere Gerätedaten. |
| **ADB-Shell** | Freie ADB-Shell-Befehle ausführen. Dazu gibt es eine durchsuchbare Befehlsübersicht mit 74 Befehlen in 7 Kategorien, Beispielen und Risikohinweisen. Befehle mit Datenverlust- oder Geräterisiko verlangen eine Bestätigung. |
| **APK installieren** | APK-Datei auf die gewählten Geräte installieren. |
| **Pakete verwalten** | Installierte Pakete laden, durchsuchen, anhaken und deaktivieren, aktivieren oder deinstallieren. Standardquelle ist die optionale SamFwTool-Liste (`C:\SamFwTool\packages.txt`). Eine eigene Textliste kann hochgeladen werden und ersetzt die Standardliste, bis du auf „Standardliste“ klickst. |
| **Paketprofile** | Ausgehakte Pakete als Profil speichern und ein Profil später auf alle gewählten Geräte anwenden (deaktivieren oder deinstallieren). |
| **Neustart** | Neustart in den Modus System, Recovery, Download oder Bootloader. |
| **Screenshot** | Screenshot von jedem gewählten Gerät holen und als PNG anzeigen oder speichern. |
| **Push** | Datei vom PC auf die gewählten Geräte senden. |
| **Pull** | Datei vom Gerät holen. Sie wird unter `downloads\<Seriennummer>\` gespeichert. |
| **Logcat** | Die letzten Logcat-Zeilen (Standard: 200, höchstens 5000) von den gewählten Geräten holen. |
| **scrcpy** | Bildschirmspiegelung für gewählte Geräte oder alle verbundenen Geräte starten und stoppen. AdbOrbit beendet nur Fenster, die es selbst gestartet hat. |
| **Wireless-ADB** | TCP-Modus (`adb tcpip`) starten, per `IP:Port` verbinden oder trennen und ab Android 11 per QR-Code koppeln. |
| **Emulatoren** | Android-Emulatoren (AVDs) verwalten: auflisten, erstellen, starten, stoppen, löschen, Kerne/RAM/Speicher setzen. Dazu: fehlende SDK-Werkzeuge herunterladen, Systemabbilder laden, Benchmark, Empfehlung für eine Gruppe eingerichteter Emulatoren und kurzer Lasttest. |
| **MCP** | Verbindungsdaten und Status des MCP-Servers sehen. Die Seite zeigt auch die 26 MCP-Werkzeuge. |
| **Ergebnisse exportieren** | Ergebnisse der letzten Aktionen als Text, JSON oder CSV exportieren. |

Weitere Funktionen:

* **Fortschritt und Konsolenprotokoll:** Laufende Aktionen zeigen Fortschritt und Meldungen. Fehler enthalten, wenn möglich, einen kurzen Hinweis zur Ursache.
* **Emulator-Einstellungen:** Kerne (Threads), RAM und Datenpartition werden pro AVD gespeichert. Neue AVDs werden auf dem gewählten Laufwerk unter `Android/avd` angelegt. Vor dem Start prüft AdbOrbit den freien Speicherplatz.
* **Benchmark:** Schätzt anhand der PC-Ressourcen (Kerne, RAM, freier Speicher) und der AVD-Werte, wie viele Emulatoren gleichzeitig sinnvoll laufen können. Zeigt auch, welche eingerichteten Emulatoren mit ihren eigenen Werten zusammenpassen.
* **Kurzer Lasttest:** Startet einen gestoppten Emulator, misst Baseline und Last (CPU und freier RAM), stoppt den Emulator wieder und speichert das Ergebnis. Der Test misst die Last für den ganzen PC, also auch den Basisverbrauch vor dem Start. Nur erfolgreich beendete und gestoppte Tests werden gespeichert. Die letzten 50 Ergebnisse stehen in `loadtests.json` (neueste zuerst) und erscheinen in der Benchmark-Übersicht. Fehlerhafte, abgebrochene oder nicht gestoppte Tests werden nicht gespeichert.
* **MCP-Server:** 26 Werkzeuge über HTTP oder stdio. Ein KI-Programm kann damit Geräte lesen und steuern.

## Voraussetzungen

* **Windows 10 oder 11** (Hauptziel; die Befehle unten nutzen PowerShell).
* **Bun** (getestet mit 1.4.5). Der Server und die Tests laufen mit Bun.
* **adb** aus den Android Platform-Tools, erreichbar über `PATH` oder `ADB_PATH`.
* Ein Android-Gerät mit aktiviertem USB-Debugging, ein Emulator oder eine Wireless-ADB-Verbindung.
* Optional: **scrcpy** für die Bildschirmspiegelung.
* Optional für Emulatoren: **Android SDK** mit `emulator`-Paket, Systemabbild und **Java 17 oder neuer** (Android Studio bringt Java und den Emulator mit).
* Internet nur für `bun install`, optionale SDK-Downloads in der App und optionale manuelle Downloads.

## Installation (Windows)

Öffne **PowerShell** und führe die Schritte der Reihe nach aus.

### 1. Bun installieren

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"
```

Schließe das Terminal, öffne ein neues Terminal und prüfe:

```powershell
bun --version
```

Wenn Bun schon installiert ist, überspringe diesen Schritt.

### 2. Projekt holen und Abhängigkeiten installieren

Lege den Projektordner an oder klone das Repository und gehe hinein. Beispiel:

```powershell
cd E:\AdbOrbit
bun install
```

`bun install` liest `package.json` und `bun.lock` und installiert nur die Entwicklungsabhängigkeiten (`typescript`, `@types/bun`). Zusätzliche Laufzeit-Pakete gibt es nicht.

### 3. adb (Android Platform-Tools) installieren

```powershell
winget install -e --id Google.PlatformTools
```

Schließe das Terminal, öffne ein neues Terminal und prüfe:

```powershell
adb version
```

**Alternative:** Lade die Platform-Tools von der Android-Entwicklerseite herunter, entpacke sie und füge den Ordner zu `PATH` hinzu. Oder setze `ADB_PATH` auf die `adb.exe`, zum Beispiel:

```powershell
$env:ADB_PATH = "C:\platform-tools\adb.exe"
```

Dauerhaft für den Benutzer:

```powershell
[Environment]::SetEnvironmentVariable("ADB_PATH", "C:\platform-tools\adb.exe", "User")
```

Danach ein neues Terminal öffnen.

### 4. scrcpy installieren (optional)

```powershell
winget install -e --id Genymobile.scrcpy
```

Neues Terminal öffnen und prüfen:

```powershell
scrcpy --version
```

Alternativ `SCRCPY_PATH` auf die `scrcpy.exe` setzen:

```powershell
$env:SCRCPY_PATH = "C:\Tools\scrcpy\scrcpy.exe"
```

Dauerhaft:

```powershell
[Environment]::SetEnvironmentVariable("SCRCPY_PATH", "C:\Tools\scrcpy\scrcpy.exe", "User")
```

### 5. Android-Emulatoren vorbereiten (optional)

Für Emulatoren braucht AdbOrbit ein Android-SDK mit `emulator`, `avdmanager` und `sdkmanager`. Der einfachste Weg ist **Android Studio**: Es bringt den Emulator und ein passendes Java mit. Stelle sicher, dass `ANDROID_HOME` auf deinen SDK-Ordner zeigt (Standard: `%LOCALAPPDATA%\Android\Sdk`), und installiere den Emulator bei Bedarf im SDK Manager von Android Studio.

Wenn du kein Android Studio nutzt:

1. Lege einen SDK-Ordner an und setze `ANDROID_HOME` (oder `ADBORBIT_SDK_ROOT`):

```powershell
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
New-Item -ItemType Directory -Force $sdk | Out-Null
$env:ANDROID_HOME = $sdk
[Environment]::SetEnvironmentVariable("ANDROID_HOME", $sdk, "User")
```

2. Installiere **Java 17 oder neuer** und setze `JAVA_HOME`, falls AdbOrbit Java nicht selbst findet (Android Studio hat `C:\Program Files\Android\Android Studio\jbr`):

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
[Environment]::SetEnvironmentVariable("JAVA_HOME", $env:JAVA_HOME, "User")
```

3. Starte AdbOrbit (Schritt 6). Öffne die Seite **Emulatoren**. Wenn „SDK-Werkzeuge laden“ erscheint, klicke den Knopf. AdbOrbit lädt die Android Command-line Tools von Google und prüft die Prüfsumme.
4. Installiere danach das Emulator-Paket. Öffne ein neues Terminal (damit `ANDROID_HOME` gilt) und führe aus:

```powershell
& "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="$env:ANDROID_HOME" "emulator" "platform-tools"
```

Systemabbilder kannst du danach in AdbOrbit herunterladen: Wähle beim Erstellen eines Emulators eine Android-Version; fehlt das Abbild, lädt AdbOrbit es herunter. Das dauert mehrere Minuten.

### 6. AdbOrbit starten

Im Projektordner:

```powershell
bun run start
```

Erwartete Ausgabe:

```text
AdbOrbit läuft auf http://127.0.0.1:8787
```

Öffne im Browser:

```text
http://127.0.0.1:8787
```

Bestätige den Haftungshinweis. Danach erscheint die Geräteliste.

**Schnellstart per Doppelklick:** Doppelklicke im Projektordner auf `start.bat`. Das Skript prüft Bun, adb, scrcpy, die Abhängigkeiten (`node_modules`) und das Android-SDK. Fehlende Teile installiert es automatisch: Bun über das offizielle Installationsskript, adb und scrcpy über `winget`, die Abhängigkeiten mit `bun install`. Das Android-SDK installiert es nicht; dazu zeigt es nur einen Hinweis, weil Emulatoren optional sind. Danach startet es den Server und öffnet `http://127.0.0.1:8787` im Browser.

**Anderen Port verwenden:**

```powershell
$env:PORT = "8788"
$env:ADBORBIT_URL = "http://127.0.0.1:8788"
bun run start
```

Öffne dann `http://127.0.0.1:8788`. Der Server hört immer nur auf `127.0.0.1`, nie auf alle Netzwerkschnittstellen. Beenden mit `Strg+C`.

**Hinweis für Entwicklung:** Änderungen an Dateien in `public/` sind nach einem Neuladen der Seite aktiv. Änderungen an `src/*.ts` brauchen einen Neustart des Servers.

## Android-Gerät vorbereiten

1. Öffne auf dem Gerät **Einstellungen → Über das Telefon** und tippe 7-mal auf **Build-Nummer**, bis die Entwickleroptionen aktiv sind.
2. Aktiviere in den **Entwickleroptionen** das **USB-Debugging**.
3. Verbinde das Gerät per USB mit dem PC.
4. Bestätige am Gerät den Dialog **„USB-Debugging zulassen“**. Aktiviere „Dieses Gerät immer zulassen“, wenn du das Gerät oft nutzt.
5. Prüfe auf dem PC:

```powershell
adb devices
```

Der Status muss `device` sein.

* `unauthorized`: Bestätige den Dialog am Gerät und lade die Geräteliste neu.
* `offline`: Stecke das USB-Kabel neu an oder starte ADB neu mit `adb kill-server` und danach `adb devices`.
* Kein Gerät sichtbar: Prüfe das USB-Kabel, den USB-Modus und installiere bei Bedarf den USB-Treiber des Geräteherstellers.

Einige Befehle und Aktionen brauchen Root. Ohne Root meldet AdbOrbit einen Fehler oder einen passenden Hinweis.

## Wireless-ADB

* **Ab Android 11:** Öffne auf dem Gerät **Entwickleroptionen → Kabelloses Debugging** und aktiviere es. Öffne in AdbOrbit die Seite **Wireless-ADB**, klicke auf **„QR-Code anzeigen“** und scanne den Code mit dem Gerät. AdbOrbit koppelt sich dann selbst und verbindet sich mit dem Gerät.
* **TCP-Modus:** Wähle ein per USB verbundenes Gerät aus, starte auf der Seite **Wireless-ADB** den TCP-Modus und verbinde dich danach mit `IP-Adresse:Port` (Standardport 5555). Danach kann das USB-Kabel getrennt werden.
* **Verbinden/Trennen:** Gib eine Adresse wie `192.168.1.50:5555` ein und klicke **Verbinden** oder **Trennen**.

Das Gerät und der PC müssen im selben Netzwerk sein. Die Verbindung ist unverschlüsselt; nutze sie nur in einem vertrauenswürdigen Netzwerk.

## Konfiguration über Umgebungsvariablen

| Variable | Standard | Bedeutung |
| --- | --- | --- |
| `ADB_PATH` | `adb` aus `PATH` | Pfad zur `adb.exe`. Wird auch an scrcpy als `ADB` übergeben. |
| `SCRCPY_PATH` | `scrcpy` aus `PATH` | Pfad zur `scrcpy.exe`. |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | `%LOCALAPPDATA%\Android\Sdk` | Android-SDK-Ordner. |
| `ADBORBIT_SDK_ROOT` | – | Hat Vorrang vor `ANDROID_HOME` und `ANDROID_SDK_ROOT`. |
| `JAVA_HOME` | Automatische Suche, auch Android-Studio-JBR | Java 17 oder neuer für `sdkmanager` und `avdmanager`. |
| `ADBORBIT_JAVA_HOME` | – | Alternative zu `JAVA_HOME`. |
| `ANDROID_AVD_HOME` | `%USERPROFILE%\.android\avd` | Ordner für AVD-Konfigurationsdateien. |
| `PORT` | `8787` | Port des lokalen Servers. |
| `ADBORBIT_URL` | `http://127.0.0.1:<PORT>` | Server-Adresse für den MCP-Server und die MCP-Anzeige. Setzen, wenn du `PORT` änderst. |
| `ADBORBIT_PACKAGES_FILE` | `C:\SamFwTool\packages.txt` | Andere Standard-Paketliste. |
| `ADBORBIT_CUSTOM_PACKAGES_FILE` | `<Projektordner>\custom-packages.txt` | Speicherort der hochgeladenen eigenen Paketliste. |
| `ADBORBIT_PROFILES_FILE` | `<Projektordner>\profiles.json` | Speicherort der Paketprofile. |
| `ADBORBIT_LOADTESTS_FILE` | `<Projektordner>\loadtests.json` | Speicherort der gespeicherten Lasttestergebnisse. |

Dauerhaft setzen (Beispiel):

```powershell
[Environment]::SetEnvironmentVariable("ADBORBIT_LOADTESTS_FILE", "D:\AdbOrbit\loadtests.json", "User")
```

Danach ein neues Terminal öffnen.

## Dateien und Daten

| Datei / Ordner | Inhalt |
| --- | --- |
| `profiles.json` | Gespeicherte Paketprofile. |
| `loadtests.json` | Gespeicherte Lasttestergebnisse, neueste zuerst, höchstens 50 Einträge. |
| `custom-packages.txt` | Eigene hochgeladene Paketliste, solange sie aktiv ist. |
| `downloads/<Seriennummer>/` | Per Pull geholte Dateien. |
| `downloads/exports/` | Exporte über den MCP-Server. Exporte über die Weboberfläche werden im Browser heruntergeladen. |
| `%USERPROFILE%\.android\avd` | AVDs und deren `config.ini`; mit `ANDROID_AVD_HOME` änderbar. |

Lösche diese Dateien, wenn du die zugehörigen Daten zurücksetzen willst. Die Dateien sind Laufzeitdaten und gehören nicht in ein Quellcode-Repository.

Die optionale SamFwTool-Liste unter `C:\SamFwTool\packages.txt` wird nur gelesen, nicht geändert. AdbOrbit ändert nichts außerhalb seines Projektordners, außer den von dir gestarteten Geräte- und SDK-Aktionen.

## MCP-Server

AdbOrbit bietet einen MCP-Server mit 26 Werkzeugen. Der MCP-Server arbeitet gegen den laufenden AdbOrbit-HTTP-Server. **Starte zuerst `bun run start`.**

### Verbindung über HTTP

Gib in deinem MCP-Client diese Adresse an:

```text
http://127.0.0.1:8787/mcp
```

Der Endpunkt nutzt HTTP-POST mit JSON-RPC (Streamable HTTP, JSON-Antworten). Der Server ist nur lokal erreichbar.

### Verbindung über stdio

Der Befehl im Projektordner ist:

```powershell
bun run mcp
```

Oder mit absolutem Pfad:

```powershell
bun run E:/AdbOrbit/src/mcp.ts
```

Beispiel für eine MCP-Client-Konfiguration (Claude Desktop, Cursor oder anderer MCP-Client):

```json
{
  "mcpServers": {
    "adborbit": {
      "command": "bun",
      "args": ["run", "E:/AdbOrbit/src/mcp.ts"],
      "env": {
        "ADBORBIT_URL": "http://127.0.0.1:8787"
      }
    }
  }
}
```

Findet der Client `bun` nicht, nutze den vollen Pfad aus:

```powershell
where.exe bun
```

Beispiel: `"command": "C:\\Users\\DeinName\\.bun\\bin\\bun.exe"`. In JSON müssen Windows-Pfade doppelt maskiert werden (`\\`).

### Die 26 MCP-Werkzeuge

| Gruppe | Werkzeuge |
| --- | --- |
| Geräte | `list_devices`, `device_info` |
| Shell und Pakete | `shell`, `list_packages`, `package_action` |
| Apps | `app_start`, `app_stop`, `app_clear_data`, `app_details` |
| Dateien | `install_apk`, `push_file`, `pull_file` |
| Diagnose | `screenshot`, `logcat`, `battery_info`, `storage_info`, `process_list`, `network_info` |
| Verbindung | `reboot`, `wireless_adb`, `wireless_pair`, `scrcpy` |
| Emulatoren und Vorlagen | `emulators`, `profiles` |
| Weitere | `export_results`, `run_sequence` |

Auf der Seite **MCP** in AdbOrbit siehst du Status, HTTP-Adresse, stdio-Befehl und die Werkzeugliste. „Aktiv“ bedeutet: Es kam kürzlich eine MCP-Anfrage an. Die Oberfläche zeigt keine Zugangsdaten an, weil es keine gibt.

**Sicherheit:** MCP-Clients können Aktionen auslösen, die Geräte verändern, zum Beispiel Apps deinstallieren, Daten löschen oder Geräte neu starten. Erlaube nur MCP-Clients, denen du vertraust.

## HTTP-API (Übersicht)

Alle Endpunkte sind nur auf `127.0.0.1` erreichbar. Es gibt keine Anmeldung.

| Methode und Pfad | Zweck |
| --- | --- |
| `GET /api/devices` | Geräte, gefundene adb-Datei, aktive Paketliste und laufende scrcpy-Fenster. |
| `GET /api/packages?serial=…` | Pakete eines Geräts. |
| `GET /api/profiles` | Gespeicherte Profile. |
| `POST /api/profiles` | Profil speichern. |
| `DELETE /api/profiles/<id>` | Profil löschen. |
| `POST /api/action` | Aktionen wie `info`, `shell`, `package`, `reboot`, `screenshot`, `pull`, `logcat`, `tcpip`, `connect`, `disconnect`, `scrcpy-start`, `scrcpy-stop`, `profile` und weitere für gewählte Geräte. |
| `POST /api/install` | APK installieren. |
| `POST /api/push` | Datei auf Geräte senden. |
| `POST /api/packages/upload` | Eigene Paketliste hochladen. |
| `POST /api/packages/reset` | Zur Standard-Paketliste zurückkehren. |
| `POST /api/pair/start`, `/api/pair/cancel`, `GET /api/pair/status` | QR-Kopplung. |
| `GET /api/profiles`, `GET /api/emulators`, `GET /api/mcp/status` | Profile, Emulatordaten und MCP-Status. |
| `GET /api/emulators` | AVDs, SDK-Status, Systemabbilder, Laufwerke, Benchmark-Grunddaten. |
| `POST /api/emulators/benchmark` | Benchmark und Empfehlung berechnen; Antwort enthält `loadTests`. |
| `POST /api/emulators/loadtest` | Kurzen Lasttest starten und speichern. |
| `POST /api/emulators/tools` | SDK-Werkzeuge herunterladen. |
| `POST /api/emulators/install-image` | Systemabbild herunterladen. |
| `POST /api/emulators/create`, `update`, `start`, `stop`, `delete` | AVD verwalten. |
| `POST /api/export` | Ergebnisse als Text, JSON oder CSV exportieren. |
| `/api/progress`, `/api/progress/ops`, `/api/progress/start`, `/api/progress/finish` | Fortschritt und Konsolenprotokoll. |
| `POST /mcp` | MCP über HTTP (JSON-RPC). |

## Projektstruktur

```text
AdbOrbit/
├─ package.json              Bun-Skripte und Entwicklungsabhängigkeiten
├─ tsconfig.json             TypeScript-Konfiguration (strict)
├─ bun.lock                  Lockdatei
├─ README.md                 Diese Anleitung
├─ public/                   Weboberfläche (ohne Framework)
│  ├─ index.html             16 Seiten, Formulare und Dialoge
│  ├─ app.js                 Seitenlogik, API-Aufrufe, Fortschritt, Benchmark, Shell-Hilfe
│  ├─ style.css              Gestaltung
│  ├─ shell-commands.js      74 kuratierte Shell-Befehle mit Risikohinweisen
│  └─ icons/, *.svg, manifest.webmanifest  Symbole und PWA-Manifest
├─ src/
│  ├─ server.ts              HTTP-Server, API, statische Dateien, Fortschritt
│  ├─ adb.ts                 ADB-Aufrufe und Geräteliste
│  ├─ device.ts              Geräteinformationen
│  ├─ packages.ts            Paketlisten und SamFwTool-Format
│  ├─ profiles.ts            Paketprofile
│  ├─ emulator.ts            AVDs, SDK, Benchmark, Lasttest
│  ├─ loadtests.ts           Speicherung der Lasttestergebnisse
│  ├─ wireless.ts, qr.ts     Wireless-ADB und QR-Kopplung
│  ├─ scrcpy.ts              scrcpy starten und stoppen
│  ├─ export.ts              Text-, JSON- und CSV-Export
│  ├─ hints.ts               Kurze Fehlerhinweise
│  ├─ progress.ts            Fortschrittsereignisse
│  └─ mcp.ts                 MCP-Server (HTTP und stdio)
├─ scripts/generate-icons.ts Symbole erzeugen
└─ tests/                    Tests mit `bun test`
```

## Entwicklung und Tests

```powershell
bun run test        # alle Tests
bun run typecheck   # TypeScript prüfen (tsc --noEmit)
bun run icons       # Symbole neu erzeugen
bun run mcp         # MCP über stdio starten
bun run start       # lokalen Server starten
```

Die Tests für ADB, Emulatoren und scrcpy nutzen Attrappen und ändern keine echten Geräte. Nach Änderungen an `src/*.ts` den Server neu starten. Für `public/app.js` reicht ein Neuladen der Seite.

## Fehlerbehebung

| Problem | Lösung |
| --- | --- |
| `adb` nicht gefunden | Platform-Tools installieren, neues Terminal öffnen oder `ADB_PATH` setzen. |
| Gerät `unauthorized` | Dialog „USB-Debugging zulassen“ am Gerät bestätigen und neu laden. |
| Gerät `offline` | USB-Kabel neu anstecken, `adb kill-server` ausführen und `adb devices` prüfen. |
| Kein Gerät sichtbar | USB-Debugging und USB-Modus prüfen; passenden USB-Treiber installieren. |
| `scrcpy wurde nicht gefunden` | scrcpy installieren oder `SCRCPY_PATH` auf `scrcpy.exe` setzen. |
| Android-SDK nicht gefunden | SDK-Ordner anlegen und `ANDROID_HOME` oder `ADBORBIT_SDK_ROOT` setzen. |
| Kein Java 17 oder neuer | Android Studio installieren oder JDK 17+ installieren und `JAVA_HOME` setzen. |
| `emulator.exe` fehlt | Emulator-Paket im SDK installieren (`sdkmanager "emulator"`) oder Android Studio nutzen. |
| Systemabbild fehlt | In AdbOrbit beim Erstellen herunterladen lassen oder mit `sdkmanager` installieren. |
| Emulator startet nicht: Speicher voll | Auf dem Laufwerk Platz schaffen oder bei vorhandenen AVDs ein anderes Laufwerk nutzen. AdbOrbit prüft den freien Platz vor dem Start. |
| Port 8787 ist belegt | `PORT` auf einen freien Port setzen, zum Beispiel `8788`, und `ADBORBIT_URL` anpassen. |
| MCP zeigt „nicht aktiv“ | Läuft `bun run start`? Der MCP-Server braucht den laufenden AdbOrbit-Server. |
| Lasttest nicht gespeichert | Nur Tests, die vollständig liefen und den Emulator wieder gestoppt haben, werden gespeichert. Die Meldung nennt den Grund. |
| `loadtests.json` zurücksetzen | Datei bei beendetem Server löschen oder `ADBORBIT_LOADTESTS_FILE` auf eine andere Datei setzen. |

## Sicherheit und Hinweise

* Der Server bindet nur an `127.0.0.1`. Gib ihn nicht im Netzwerk frei und richte keine Portweiterleitung ein. Es gibt keine Anmeldung und keine Verschlüsselung.
* Aktionen wie Deinstallieren, Daten löschen, Neustart, `adb shell` mit riskanten Befehlen, Löschen von AVDs und Formatieren/Ändern von AVD-Einstellungen können Daten unwiederbringlich verlieren. Prüfe die Auswahl und die Bestätigung.
* Die Shell-Übersicht markiert riskante Befehle. Die Warnung ist eine Hilfe, keine Garantie. MCP-Aufrufe und freie Shell-Befehle können weiterhin schädlich sein.
* Der Lasttest startet und stoppt einen Emulator. Der Benchmark rechnet nur und startet nichts.
* Die App ist ein lokales Hilfswerkzeug ohne Gewährleistung. Nutze sie auf eigenes Risiko und sichere wichtige Gerätedaten vorher.

## Lizenz

Dieses Projekt steht unter der [MIT-Lizenz](LICENSE). Copyright (c) 2026 binaryghost2077-bit.

---

# English

## Overview

**AdbOrbit** is a local tool for Windows PCs. It connects several Android devices at the same time over ADB (USB, emulators and wireless ADB) and controls them through a web interface in German. The interface listens on `127.0.0.1` only and is not meant for the internet.

* One server, one web interface and one MCP interface for AI programs.
* Select several devices at once and run the same action on all of them.
* No frontend framework and no extra runtime libraries. The server uses Bun and its built-in modules.
* All device, package, emulator and measurement data stays on the PC. Only Android SDK downloads come from Google; APK and pushed files go to the selected device.
* The first start shows a liability notice (disclaimer). You must accept it.

## Features and pages

The web interface has 16 pages:

| Page | Purpose |
| --- | --- |
| **Geräte** (Devices) | Show connected devices (USB, emulator, wireless ADB), view their state and select devices for actions. Actions run on all selected devices. |
| **Info** | Read device information, for example model, Android version and other device data. |
| **ADB-Shell** | Run free ADB shell commands. A searchable guide lists 74 curated commands in 7 categories with examples and risk notes. Commands with data-loss or device risk require confirmation. |
| **APK installieren** (Install APK) | Install an APK file on the selected devices. |
| **Pakete verwalten** (Manage packages) | Load, search, select and disable, enable or uninstall installed packages. The default source is the optional SamFwTool list (`C:\SamFwTool\packages.txt`). You can upload your own text list; it replaces the default list until you click „Standardliste“. |
| **Paketprofile** (Package profiles) | Save selected packages as a profile and apply a profile later to all selected devices (disable or uninstall). |
| **Neustart** (Reboot) | Reboot into system, recovery, download or bootloader mode. |
| **Screenshot** | Take a screenshot from each selected device and show or save it as PNG. |
| **Push** | Send a file from the PC to the selected devices. |
| **Pull** | Get a file from the device. It is saved under `downloads\<serial>\`. |
| **Logcat** | Get the latest logcat lines (default: 200, maximum 5000) from the selected devices. |
| **scrcpy** | Start and stop screen mirroring for selected devices or all connected devices. AdbOrbit closes only windows it started itself. |
| **Wireless-ADB** | Start TCP mode (`adb tcpip`), connect or disconnect by `IP:port`, and pair by QR code on Android 11 and newer. |
| **Emulatoren** (Emulators) | Manage Android emulators (AVDs): list, create, start, stop, delete, set cores/RAM/storage. Also: download missing SDK tools, load system images, benchmark, recommend a group of configured emulators and run a short load test. |
| **MCP** | Show MCP connection data and status. The page also lists the 26 MCP tools. |
| **Ergebnisse exportieren** (Export results) | Export results of recent actions as text, JSON or CSV. |

More features:

* **Progress and console log:** Running actions show progress and messages. Errors include a short hint when possible.
* **Emulator settings:** Cores (threads), RAM and data partition are stored per AVD. New AVDs are created on the selected drive under `Android/avd`. AdbOrbit checks free disk space before a start.
* **Benchmark:** Estimates from PC resources (cores, RAM, free disk space) and AVD values how many emulators can run at the same time. It also shows which configured emulators fit together with their own values.
* **Short load test:** Starts a stopped emulator, measures baseline and load (CPU and free RAM), stops the emulator again and saves the result. The test measures load for the whole PC, so it includes the baseline usage before the start. Only tests that finished and stopped the emulator are saved. The latest 50 results are stored in `loadtests.json` (newest first) and shown in the benchmark overview. Failed, refused or not stopped tests are not saved.
* **MCP server:** 26 tools over HTTP or stdio. An AI program can read and control devices with them.

## Requirements

* **Windows 10 or 11** (primary target; the commands below use PowerShell).
* **Bun** (tested with 1.4.5). The server and tests run on Bun.
* **adb** from Android Platform-Tools, available through `PATH` or `ADB_PATH`.
* An Android device with USB debugging enabled, an emulator, or a wireless ADB connection.
* Optional: **scrcpy** for screen mirroring.
* Optional for emulators: **Android SDK** with the `emulator` package, a system image and **Java 17 or newer** (Android Studio includes Java and the emulator).
* Internet only for `bun install`, optional SDK downloads inside the app and optional manual downloads.

## Installation (Windows)

Open **PowerShell** and run the steps in order.

### 1. Install Bun

```powershell
powershell -c "irm bun.sh/install.ps1 | iex"
```

Close the terminal, open a new terminal and check:

```powershell
bun --version
```

Skip this step if Bun is already installed.

### 2. Get the project and install dependencies

Create the project folder or clone the repository and change into it. Example:

```powershell
cd E:\AdbOrbit
bun install
```

`bun install` reads `package.json` and `bun.lock` and installs only the development dependencies (`typescript`, `@types/bun`). There are no extra runtime packages.

### 3. Install adb (Android Platform-Tools)

```powershell
winget install -e --id Google.PlatformTools
```

Close the terminal, open a new terminal and check:

```powershell
adb version
```

**Alternative:** Download Platform-Tools from the Android developer site, unzip them and add the folder to `PATH`. Or set `ADB_PATH` to the `adb.exe` file, for example:

```powershell
$env:ADB_PATH = "C:\platform-tools\adb.exe"
```

Persistent for your user:

```powershell
[Environment]::SetEnvironmentVariable("ADB_PATH", "C:\platform-tools\adb.exe", "User")
```

Then open a new terminal.

### 4. Install scrcpy (optional)

```powershell
winget install -e --id Genymobile.scrcpy
```

Open a new terminal and check:

```powershell
scrcpy --version
```

Alternatively, set `SCRCPY_PATH` to `scrcpy.exe`:

```powershell
$env:SCRCPY_PATH = "C:\Tools\scrcpy\scrcpy.exe"
```

Persistent:

```powershell
[Environment]::SetEnvironmentVariable("SCRCPY_PATH", "C:\Tools\scrcpy\scrcpy.exe", "User")
```

### 5. Prepare Android emulators (optional)

For emulators, AdbOrbit needs an Android SDK with `emulator`, `avdmanager` and `sdkmanager`. The easiest way is **Android Studio**: it includes the emulator and a matching Java. Make sure `ANDROID_HOME` points to your SDK folder (default: `%LOCALAPPDATA%\Android\Sdk`) and install the emulator in Android Studio's SDK Manager if needed.

If you do not use Android Studio:

1. Create an SDK folder and set `ANDROID_HOME` (or `ADBORBIT_SDK_ROOT`):

```powershell
$sdk = "$env:LOCALAPPDATA\Android\Sdk"
New-Item -ItemType Directory -Force $sdk | Out-Null
$env:ANDROID_HOME = $sdk
[Environment]::SetEnvironmentVariable("ANDROID_HOME", $sdk, "User")
```

2. Install **Java 17 or newer** and set `JAVA_HOME` if AdbOrbit does not find Java itself (Android Studio has `C:\Program Files\Android\Android Studio\jbr`):

```powershell
$env:JAVA_HOME = "C:\Program Files\Android\Android Studio\jbr"
[Environment]::SetEnvironmentVariable("JAVA_HOME", $env:JAVA_HOME, "User")
```

3. Start AdbOrbit (step 6). Open the **Emulatoren** page. If „SDK-Werkzeuge laden“ (Load SDK tools) appears, click it. AdbOrbit downloads the Android command-line tools from Google and checks the checksum.
4. Then install the emulator package. Open a new terminal so `ANDROID_HOME` applies, and run:

```powershell
& "$env:ANDROID_HOME\cmdline-tools\latest\bin\sdkmanager.bat" --sdk_root="$env:ANDROID_HOME" "emulator" "platform-tools"
```

You can download system images in AdbOrbit afterwards: choose an Android version when you create an emulator. If the image is missing, AdbOrbit downloads it. This takes several minutes.

### 6. Start AdbOrbit

In the project folder:

```powershell
bun run start
```

Expected output:

```text
AdbOrbit läuft auf http://127.0.0.1:8787
```

Open in your browser:

```text
http://127.0.0.1:8787
```

Accept the disclaimer. The device list appears after that.

**Quick start by double-click:** Double-click `start.bat` in the project folder. The script checks Bun, adb, scrcpy, the dependencies (`node_modules`) and the Android SDK. It installs missing parts automatically: Bun with the official install script, adb and scrcpy with `winget`, and the dependencies with `bun install`. It does not install the Android SDK; it only shows a note, because emulators are optional. Then it starts the server and opens `http://127.0.0.1:8787` in the browser.

**Use another port:**

```powershell
$env:PORT = "8788"
$env:ADBORBIT_URL = "http://127.0.0.1:8788"
bun run start
```

Then open `http://127.0.0.1:8788`. The server always listens on `127.0.0.1` only, never on all network interfaces. Stop it with `Ctrl+C`.

**Development note:** Changes in `public/` are active after a page reload. Changes in `src/*.ts` need a server restart.

## Prepare an Android device

1. On the device, open **Settings → About phone** and tap **Build number** 7 times until developer options are enabled.
2. Enable **USB debugging** in **Developer options**.
3. Connect the device to the PC with a USB cable.
4. Confirm the **“Allow USB debugging”** dialog on the device. Enable “Always allow from this computer” if you use the device often.
5. Check on the PC:

```powershell
adb devices
```

The state must be `device`.

* `unauthorized`: Confirm the dialog on the device and reload the device list.
* `offline`: Reconnect the USB cable or restart ADB with `adb kill-server` and then `adb devices`.
* No device shown: Check the USB cable and USB mode, and install the device maker's USB driver if needed.

Some commands and actions need root. Without root, AdbOrbit reports an error or a matching hint.

## Wireless ADB

* **Android 11 and newer:** On the device, open **Developer options → Wireless debugging** and enable it. In AdbOrbit, open **Wireless-ADB**, click **„QR-Code anzeigen“** (Show QR code) and scan the code with the device. AdbOrbit then pairs and connects to the device automatically.
* **TCP mode:** Select a device connected by USB, start TCP mode on the **Wireless-ADB** page and connect with `IP address:port` (default port 5555). You can disconnect the USB cable afterwards.
* **Connect/disconnect:** Enter an address like `192.168.1.50:5555` and click **Verbinden** or **Trennen**.

The device and the PC must be on the same network. The connection is not encrypted; use it only in a trusted network.

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `ADB_PATH` | `adb` from `PATH` | Path to `adb.exe`. Also passed to scrcpy as `ADB`. |
| `SCRCPY_PATH` | `scrcpy` from `PATH` | Path to `scrcpy.exe`. |
| `ANDROID_HOME` / `ANDROID_SDK_ROOT` | `%LOCALAPPDATA%\Android\Sdk` | Android SDK folder. |
| `ADBORBIT_SDK_ROOT` | – | Takes priority over `ANDROID_HOME` and `ANDROID_SDK_ROOT`. |
| `JAVA_HOME` | Automatic search, including Android Studio JBR | Java 17 or newer for `sdkmanager` and `avdmanager`. |
| `ADBORBIT_JAVA_HOME` | – | Alternative to `JAVA_HOME`. |
| `ANDROID_AVD_HOME` | `%USERPROFILE%\.android\avd` | Folder for AVD configuration files. |
| `PORT` | `8787` | Port of the local server. |
| `ADBORBIT_URL` | `http://127.0.0.1:<PORT>` | Server address for the MCP server and MCP display. Set it when you change `PORT`. |
| `ADBORBIT_PACKAGES_FILE` | `C:\SamFwTool\packages.txt` | Alternative default package list. |
| `ADBORBIT_CUSTOM_PACKAGES_FILE` | `<project folder>\custom-packages.txt` | Location of the uploaded custom package list. |
| `ADBORBIT_PROFILES_FILE` | `<project folder>\profiles.json` | Location of package profiles. |
| `ADBORBIT_LOADTESTS_FILE` | `<project folder>\loadtests.json` | Location of saved load test results. |

Set persistently (example):

```powershell
[Environment]::SetEnvironmentVariable("ADBORBIT_LOADTESTS_FILE", "D:\AdbOrbit\loadtests.json", "User")
```

Then open a new terminal.

## Files and data

| File / folder | Content |
| --- | --- |
| `profiles.json` | Saved package profiles. |
| `loadtests.json` | Saved load test results, newest first, at most 50 entries. |
| `custom-packages.txt` | Your uploaded package list while it is active. |
| `downloads/<serial>/` | Files pulled from devices. |
| `downloads/exports/` | Exports made through the MCP server. Exports from the web interface are downloaded by the browser. |
| `%USERPROFILE%\.android\avd` | AVDs and their `config.ini`; can be changed with `ANDROID_AVD_HOME`. |

Delete these files to reset the related data. They are runtime data and do not belong in a source repository.

The optional SamFwTool list at `C:\SamFwTool\packages.txt` is only read, never changed. AdbOrbit changes nothing outside its project folder except the device and SDK actions you start.

## MCP server

AdbOrbit provides an MCP server with 26 tools. The MCP server talks to the running AdbOrbit HTTP server. **Start `bun run start` first.**

### Connection over HTTP

Enter this address in your MCP client:

```text
http://127.0.0.1:8787/mcp
```

The endpoint uses HTTP POST with JSON-RPC (Streamable HTTP, JSON answers). The server is reachable on the local PC only.

### Connection over stdio

The command in the project folder is:

```powershell
bun run mcp
```

Or with an absolute path:

```powershell
bun run E:/AdbOrbit/src/mcp.ts
```

Example configuration for an MCP client (Claude Desktop, Cursor or another MCP client):

```json
{
  "mcpServers": {
    "adborbit": {
      "command": "bun",
      "args": ["run", "E:/AdbOrbit/src/mcp.ts"],
      "env": {
        "ADBORBIT_URL": "http://127.0.0.1:8787"
      }
    }
  }
}
```

If the client cannot find `bun`, use the full path from:

```powershell
where.exe bun
```

Example: `"command": "C:\\Users\\YourName\\.bun\\bin\\bun.exe"`. JSON requires double backslashes in Windows paths (`\\`).

### The 26 MCP tools

| Group | Tools |
| --- | --- |
| Devices | `list_devices`, `device_info` |
| Shell and packages | `shell`, `list_packages`, `package_action` |
| Apps | `app_start`, `app_stop`, `app_clear_data`, `app_details` |
| Files | `install_apk`, `push_file`, `pull_file` |
| Diagnostics | `screenshot`, `logcat`, `battery_info`, `storage_info`, `process_list`, `network_info` |
| Connection | `reboot`, `wireless_adb`, `wireless_pair`, `scrcpy` |
| Emulators and profiles | `emulators`, `profiles` |
| Other | `export_results`, `run_sequence` |

The **MCP** page in AdbOrbit shows status, the HTTP address, the stdio command and the tool list. “Active” means an MCP request arrived recently. The interface shows no credentials because there are none.

**Security:** MCP clients can trigger actions that change devices, for example uninstalling apps, clearing data or rebooting devices. Allow only MCP clients you trust.

## HTTP API (overview)

All endpoints are reachable on `127.0.0.1` only. There is no login.

| Method and path | Purpose |
| --- | --- |
| `GET /api/devices` | Devices, found adb file, active package list and running scrcpy windows. |
| `GET /api/packages?serial=…` | Packages on one device. |
| `GET /api/profiles` | Saved profiles. |
| `POST /api/profiles` | Save a profile. |
| `DELETE /api/profiles/<id>` | Delete a profile. |
| `POST /api/action` | Actions such as `info`, `shell`, `package`, `reboot`, `screenshot`, `pull`, `logcat`, `tcpip`, `connect`, `disconnect`, `scrcpy-start`, `scrcpy-stop`, `profile` and more on selected devices. |
| `POST /api/install` | Install an APK. |
| `POST /api/push` | Send a file to devices. |
| `POST /api/packages/upload` | Upload a custom package list. |
| `POST /api/packages/reset` | Return to the default package list. |
| `POST /api/pair/start`, `/api/pair/cancel`, `GET /api/pair/status` | QR pairing. |
| `GET /api/profiles`, `GET /api/emulators`, `GET /api/mcp/status` | Profiles, emulator data and MCP status. |
| `GET /api/emulators` | AVDs, SDK status, system images, drives, benchmark base data. |
| `POST /api/emulators/benchmark` | Calculate benchmark and recommendation; the response includes `loadTests`. |
| `POST /api/emulators/loadtest` | Run and save a short load test. |
| `POST /api/emulators/tools` | Download SDK tools. |
| `POST /api/emulators/install-image` | Download a system image. |
| `POST /api/emulators/create`, `update`, `start`, `stop`, `delete` | Manage an AVD. |
| `POST /api/export` | Export results as text, JSON or CSV. |
| `/api/progress`, `/api/progress/ops`, `/api/progress/start`, `/api/progress/finish` | Progress and console log. |
| `POST /mcp` | MCP over HTTP (JSON-RPC). |

## Project structure

```text
AdbOrbit/
├─ package.json              Bun scripts and development dependencies
├─ tsconfig.json             TypeScript configuration (strict)
├─ bun.lock                  Lock file
├─ README.md                 This guide
├─ public/                   Web interface (no framework)
│  ├─ index.html             16 pages, forms and dialogs
│  ├─ app.js                 Page logic, API calls, progress, benchmark, shell guide
│  ├─ style.css              Styling
│  ├─ shell-commands.js      74 curated shell commands with risk notes
│  └─ icons/, *.svg, manifest.webmanifest  Icons and PWA manifest
├─ src/
│  ├─ server.ts              HTTP server, API, static files, progress
│  ├─ adb.ts                 ADB calls and device list
│  ├─ device.ts              Device information
│  ├─ packages.ts            Package lists and SamFwTool format
│  ├─ profiles.ts            Package profiles
│  ├─ emulator.ts            AVDs, SDK, benchmark, load test
│  ├─ loadtests.ts           Storage for load test results
│  ├─ wireless.ts, qr.ts     Wireless ADB and QR pairing
│  ├─ scrcpy.ts              Start and stop scrcpy
│  ├─ export.ts              Text, JSON and CSV export
│  ├─ hints.ts               Short error hints
│  ├─ progress.ts            Progress events
│  └─ mcp.ts                 MCP server (HTTP and stdio)
├─ scripts/generate-icons.ts Icon generation
└─ tests/                    Tests with `bun test`
```

## Development and tests

```powershell
bun run test        # all tests
bun run typecheck   # check TypeScript (tsc --noEmit)
bun run icons       # regenerate icons
bun run mcp         # start MCP over stdio
bun run start       # start the local server
```

The tests for ADB, emulators and scrcpy use stand-ins and do not change real devices. Restart the server after changes in `src/*.ts`. A page reload is enough for `public/app.js`.

## Troubleshooting

| Problem | Solution |
| --- | --- |
| `adb` not found | Install Platform-Tools, open a new terminal or set `ADB_PATH`. |
| Device `unauthorized` | Confirm the “Allow USB debugging” dialog on the device and reload. |
| Device `offline` | Reconnect the USB cable, run `adb kill-server` and check `adb devices`. |
| No device shown | Check USB debugging and USB mode; install the matching USB driver. |
| `scrcpy wurde nicht gefunden` (scrcpy not found) | Install scrcpy or set `SCRCPY_PATH` to `scrcpy.exe`. |
| Android SDK not found | Create the SDK folder and set `ANDROID_HOME` or `ADBORBIT_SDK_ROOT`. |
| No Java 17 or newer | Install Android Studio or JDK 17+ and set `JAVA_HOME`. |
| `emulator.exe` missing | Install the emulator package in the SDK (`sdkmanager "emulator"`) or use Android Studio. |
| System image missing | Let AdbOrbit download it when creating an emulator or install it with `sdkmanager`. |
| Emulator does not start: disk full | Free space on the drive or use another drive for new AVDs. AdbOrbit checks free space before a start. |
| Port 8787 is in use | Set `PORT` to a free port, for example `8788`, and update `ADBORBIT_URL`. |
| MCP shows “not active” | Is `bun run start` running? The MCP server needs the running AdbOrbit server. |
| Load test not saved | Only tests that finished and stopped the emulator are saved. The message states the reason. |
| Reset `loadtests.json` | Delete the file while the server is stopped or set `ADBORBIT_LOADTESTS_FILE` to another file. |

## Security and notes

* The server binds to `127.0.0.1` only. Do not expose it to the network and do not set up port forwarding. There is no login and no encryption.
* Actions such as uninstalling, clearing data, rebooting, `adb shell` with risky commands, deleting AVDs and changing AVD settings can lose data without recovery. Check the selection and the confirmation.
* The shell guide marks risky commands. The warning is a help, not a guarantee. MCP calls and free shell commands can still be harmful.
* The load test starts and stops an emulator. The benchmark only calculates and starts nothing.
* This app is a local helper without warranty. Use it at your own risk and back up important device data first.

## License

This project is licensed under the [MIT License](LICENSE). Copyright (c) 2026 binaryghost2077-bit.