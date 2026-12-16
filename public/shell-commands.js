// Curated reference for the ADB shell page. Descriptions are German; commands are examples.
window.SHELL_COMMAND_GUIDE = {
  categories: [
    { id: "system", title: "Geräte & System" },
    { id: "apps", title: "Apps & Pakete" },
    { id: "input", title: "Eingabe & Bildschirm" },
    { id: "diagnostics", title: "Diagnose & Protokoll" },
    { id: "cmd", title: "Systemdienste (cmd)" },
    { id: "files", title: "Dateien & Shell" },
    { id: "root", title: "Root & Sicherheit" },
  ],
  commands: [
    // ----- Geräte & System -----
    {
      category: "system",
      command: "getprop [name]",
      title: "System-Eigenschaften lesen",
      description: "Liest System-Eigenschaften wie Modell, Android-Version oder Build-Nummer. Ohne Namen werden alle Eigenschaften ausgegeben.",
      examples: ["getprop ro.product.model", "getprop ro.build.version.release", "getprop | grep ro.build"],
    },
    {
      category: "system",
      command: "setprop <name> <wert>",
      title: "System-Eigenschaft setzen",
      description: "Setzt eine Eigenschaft. Viele Eigenschaften sind schreibgeschützt. Änderungen gelten oft nur bis zum Neustart.",
      examples: ["setprop log.tag.MeinTag DEBUG"],
    },
    {
      category: "system",
      command: "settings get|put|list <bereich> [schluessel] [wert]",
      title: "Android-Einstellungen lesen und ändern",
      description: "Arbeitet mit den Bereichen global, secure und system. „put“ ändert eine Einstellung, „list“ zeigt alle Schlüssel.",
      examples: [
        "settings get global airplane_mode_on",
        "settings put global window_animation_scale 0",
        "settings list secure",
      ],
    },
    {
      category: "system",
      command: "wm <befehl>",
      title: "Bildschirm und Fenster steuern",
      description: "Liest oder ändert Auflösung, Pixeldichte und weitere Fenstereinstellungen.",
      examples: ["wm size", "wm density", "wm dismiss-keyguard"],
    },
    {
      category: "system",
      command: "svc <bereich> enable|disable",
      title: "WLAN, Daten, Bluetooth und Strom schalten",
      description: "Einfacher Schalter für Funk und Energie. Intern ruft svc oft einen cmd-Dienst auf.",
      examples: ["svc wifi enable", "svc data disable", "svc bluetooth enable", "svc power stayon usb"],
    },
    {
      category: "system",
      command: "reboot [modus]",
      title: "Gerät neu starten",
      description: "Startet das Gerät neu. Mit Modus z. B. in Recovery oder Bootloader. Braucht passende Rechte.",
      examples: ["reboot", "reboot recovery", "reboot bootloader"],
    },
    {
      category: "system",
      command: "locksettings <befehl>",
      title: "Sperrbildschirm-Einstellungen",
      description: "Liest und ändert Einstellungen der Bildschirmsperre. „locksettings help“ zeigt alle Unterbefehle.",
      examples: ["locksettings help"],
    },
    {
      category: "system",
      command: "device_config <befehl>",
      title: "Geräte-Konfiguration und Feature-Flags",
      description: "Liest und setzt Konfigurationswerte und Feature-Flags. Vor allem für Entwicklung und Tests gedacht.",
      examples: ["device_config list activity_manager", "device_config put <namespace> <schluessel> <wert>"],
    },
    {
      category: "system",
      command: "sm <befehl>",
      title: "Speicher-Volumes verwalten",
      description: "Listet Speicher-Volumes oder Datenträger auf, z. B. SD-Karten.",
      examples: ["sm list-volumes", "sm list-disks"],
    },
    {
      category: "system",
      command: "service list|call",
      title: "Systemdienste auflisten oder aufrufen",
      description: "„service list“ zeigt registrierte Systemdienste. „service call“ ruft eine Funktion eines Dienstes auf.",
      examples: ["service list", "service call <dienst> <transaktion>"],
    },

    // ----- Apps & Pakete -----
    {
      category: "apps",
      command: "am start [optionen] <intent>",
      title: "App oder Activity starten",
      description: "Startet eine Activity per Komponente, Aktion oder URL.",
      examples: [
        "am start -n com.android.settings/.Settings",
        "am start -a android.intent.action.VIEW -d https://example.com",
      ],
    },
    {
      category: "apps",
      command: "am force-stop <paket>",
      title: "App beenden",
      description: "Beendet eine App sofort und entfernt sie aus dem Arbeitsspeicher.",
      examples: ["am force-stop com.example.app"],
    },
    {
      category: "apps",
      command: "am broadcast -a <aktion> [extras]",
      title: "Broadcast senden",
      description: "Sendet einen Broadcast an Apps. Mit --es, --ez oder --ei lassen sich Werte mitgeben.",
      examples: ["am broadcast -a com.example.MEINE_AKTION --es schluessel wert"],
    },
    {
      category: "apps",
      command: "am instrument -w <runner>",
      title: "App-Tests ausführen",
      description: "Startet einen Instrumentation-Test auf dem Gerät.",
      examples: ["am instrument -w com.example.test/androidx.test.runner.AndroidJUnitRunner"],
    },
    {
      category: "apps",
      command: "am dumpheap <pid> <datei>",
      title: "Arbeitsspeicher einer App ausgeben",
      description: "Schreibt einen Heap-Dump eines laufenden Prozesses in eine Datei. Meist bei debuggable Apps erlaubt.",
      examples: ["am dumpheap 1234 /sdcard/heap.hprof"],
    },
    {
      category: "apps",
      command: "am help [befehl]",
      title: "Hilfe für activity-Befehle",
      description: "Zeigt die Unterbefehle und Optionen des Activity Managers.",
      examples: ["am help", "am help start"],
    },
    {
      category: "apps",
      command: "pm list packages [option]",
      title: "Installierte Pakete auflisten",
      description: "Listet Pakete. Optionen: -3 nur Drittanbieter-Apps, -s nur System-Apps, -f mit APK-Pfad, -e nur aktivierte.",
      examples: ["pm list packages -3", "pm list packages -f", "pm list packages -e"],
    },
    {
      category: "apps",
      command: "pm path <paket>",
      title: "APK-Pfad eines Pakets finden",
      description: "Zeigt den Speicherort der installierten APK.",
      examples: ["pm path com.android.settings"],
    },
    {
      category: "apps",
      command: "pm install [option] <apk>",
      title: "APK auf dem Gerät installieren",
      description: "Installiert eine APK, die schon auf dem Gerät liegt. Vom PC aus ist „adb install“ einfacher.",
      examples: ["pm install -r /sdcard/app.apk"],
    },
    {
      category: "apps",
      command: "pm uninstall [-k] <paket>",
      title: "App deinstallieren",
      description: "Entfernt ein Paket. Mit -k bleiben Daten und Cache erhalten.",
      examples: ["pm uninstall com.example.app", "pm uninstall -k com.example.app"],
    },
    {
      category: "apps",
      command: "pm clear <paket>",
      title: "App-Daten löschen",
      description: "Löscht alle Daten und Einstellungen einer App. Die App bleibt installiert.",
      examples: ["pm clear com.example.app"],
    },
    {
      category: "apps",
      command: "pm grant|revoke <paket> <berechtigung>",
      title: "Berechtigung erlauben oder entziehen",
      description: "Erteilt oder entzieht einer App eine Android-Berechtigung.",
      examples: [
        "pm grant com.example.app android.permission.CAMERA",
        "pm revoke com.example.app android.permission.CAMERA",
      ],
    },
    {
      category: "apps",
      command: "dpm <befehl>",
      title: "Geräteverwaltung steuern",
      description: "Verwaltet Administratoren, Gerätebesitzer und Profilbesitzer. Ändert die Geräteverwaltung.",
      examples: [
        "dpm set-device-owner com.example/.AdminReceiver",
        "dpm remove-active-admin com.example/.AdminReceiver",
      ],
    },
    {
      category: "apps",
      command: "monkey [optionen] <anzahl>",
      title: "Zufälliger Stresstest für Apps",
      description: "Sendet zufällige Eingaben an eine App oder das System. Gut für kurze Stabilitätstests.",
      examples: ["monkey -p com.example.app -v 500"],
    },
    {
      category: "apps",
      command: "run-as <paket> <befehl>",
      title: "Befehl als App-Benutzer ausführen",
      description: "Führt einen Befehl mit den Rechten einer App aus. Geht nur bei installierten, debuggable Apps.",
      examples: ["run-as com.example.app ls files", "run-as com.example.app cat shared_prefs/settings.xml"],
    },
    {
      category: "apps",
      command: "uiautomator dump [datei]",
      title: "Oberfläche als XML ausgeben",
      description: "Speichert die sichtbare Oberfläche als XML-Baum mit Texten, Grenzen und Ressourcen-IDs.",
      examples: ["uiautomator dump /sdcard/ui.xml"],
    },
    {
      category: "apps",
      command: "appops get|set <paket> [op] [modus]",
      title: "App-Berechtigungen (App-Ops) prüfen",
      description: "Liest oder setzt App-Ops wie Kamera, Standort oder Mikrofon.",
      examples: ["appops get com.example.app", "appops set com.example.app CAMERA allow"],
    },
    {
      category: "apps",
      command: "content query|insert|update|delete|call ...",
      title: "ContentProvider abfragen oder ändern",
      description: "Liest und schreibt Daten über Android-ContentProvider, z. B. Einstellungen oder App-Datenbanken.",
      examples: [
        "content query --uri content://settings/secure --projection name:value",
        "content insert --uri content://settings/secure --bind name:s:mein_schluessel --bind value:s:wert",
        "content call --uri content://com.example.provider --method meineMethode",
      ],
    },
    {
      category: "apps",
      command: "ime list|enable|set ...",
      title: "Tastaturen verwalten",
      description: "Listet Eingabemethoden auf, aktiviert sie oder wählt die aktuelle Tastatur.",
      examples: [
        "ime list -s",
        "ime enable com.example/.MeineTastatur",
        "ime set com.example/.MeineTastatur",
      ],
    },
    {
      category: "apps",
      command: "bmgr <befehl>",
      title: "Backup-Manager steuern",
      description: "Startet oder prüft Sicherungen über Androids Backup-Manager.",
      examples: ["bmgr backup com.example.app", "bmgr run"],
    },

    // ----- Eingabe & Bildschirm -----
    {
      category: "input",
      command: "input tap <x> <y>",
      title: "Auf den Bildschirm tippen",
      description: "Simuliert einen Fingertipp an der Position x, y.",
      examples: ["input tap 540 1200"],
    },
    {
      category: "input",
      command: "input swipe <x1> <y1> <x2> <y2> [ms]",
      title: "Wischen oder ziehen",
      description: "Simuliert eine Wischbewegung. Die Dauer in Millisekunden steuert die Geschwindigkeit.",
      examples: ["input swipe 540 1600 540 600 300"],
    },
    {
      category: "input",
      command: "input text <text>",
      title: "Text eingeben",
      description: "Schreibt Text in das aktive Eingabefeld. Leerzeichen als %s schreiben.",
      examples: ["input text Hallo", "input text Hallo%swelt"],
    },
    {
      category: "input",
      command: "input keyevent <code|name>",
      title: "Taste drücken",
      description: "Simuliert eine Hardware- oder Navigationstaste. Keycodes gehen als Zahl oder Name.",
      examples: ["input keyevent 4", "input keyevent KEYCODE_HOME", "input keyevent KEYCODE_POWER"],
    },
    {
      category: "input",
      command: "getevent [-l] [gerät]",
      title: "Eingabe-Ereignisse anzeigen",
      description: "Zeigt Eingabegeräte und ihre rohen Ereignisse. „-l“ zeigt Namen und Beschriftungen.",
      examples: ["getevent -l"],
    },
    {
      category: "input",
      command: "sendevent <gerät> <typ> <code> <wert>",
      title: "Rohes Eingabe-Ereignis senden",
      description: "Sendet ein Ereignis direkt an ein Eingabegerät. Meist nur mit Root erlaubt. Vorsichtig verwenden.",
      examples: ["sendevent /dev/input/event1 1 116 1"],
    },
    {
      category: "input",
      command: "screencap -p <datei>",
      title: "Screenshot aufnehmen",
      description: "Speichert den Bildschirm als PNG auf dem Gerät. Vom PC geht auch „adb exec-out screencap -p > screen.png“.",
      examples: ["screencap -p /sdcard/screen.png"],
    },
    {
      category: "input",
      command: "screenrecord [optionen] <datei>",
      title: "Bildschirmvideo aufnehmen",
      description: "Nimmt den Bildschirm als MP4 auf. Standard-Limit sind 180 Sekunden.",
      examples: ["screenrecord --time-limit 30 /sdcard/demo.mp4", "screenrecord --size 720x1280 /sdcard/demo.mp4"],
    },

    // ----- Diagnose & Protokoll -----
    {
      category: "diagnostics",
      command: "dumpsys [option] [dienst]",
      title: "Diagnosedaten von Systemdiensten",
      description: "Gibt den Zustand eines Dienstes aus. Ohne Dienst kommt sehr viel Text. „dumpsys -l“ listet alle Dienste.",
      examples: ["dumpsys -l", "dumpsys battery", "dumpsys meminfo com.example.app", "dumpsys gfxinfo com.example.app"],
    },
    {
      category: "diagnostics",
      command: "logcat [optionen] [filter]",
      title: "Systemprotokoll lesen",
      description: "Zeigt Logmeldungen. Filter haben die Form tag:stufe, z. B. ActivityManager:I *:S. Stufen: V, D, I, W, E, F, S.",
      examples: ["logcat -b all", "logcat ActivityManager:I *:S", "logcat -v threadtime"],
    },
    {
      category: "diagnostics",
      command: "bugreport <datei>",
      title: "Fehlerbericht erzeugen",
      description: "Sammelt Logs, Diagnose und Systemzustand. Vom PC aus ist „adb bugreport“ üblich; das dauert oft einige Minuten.",
      examples: ["bugreport /sdcard/bugreport.zip"],
    },
    {
      category: "diagnostics",
      command: "atrace [optionen] [kategorien]",
      title: "System-Trace aufzeichnen",
      description: "Zeichnet Abläufe im System auf, z. B. CPU und Scheduling. Oft nur mit Root oder auf Test-Builds erlaubt.",
      examples: ["atrace -t 5 sched freq"],
    },
    {
      category: "diagnostics",
      command: "top [optionen]",
      title: "Prozesse nach CPU-Auslastung",
      description: "Zeigt laufende Prozesse und ihren CPU- und Speicherverbrauch.",
      examples: ["top -n 1", "top -m 10 -n 1"],
    },
    {
      category: "diagnostics",
      command: "ps [optionen]",
      title: "Laufende Prozesse auflisten",
      description: "Listet Prozesse mit Benutzer und PID. Mit grep findet man einen bestimmten Prozess.",
      examples: ["ps -A", "ps -A | grep com.example"],
    },
    {
      category: "diagnostics",
      command: "pidof <name>",
      title: "Prozess-ID finden",
      description: "Gibt die PID eines laufenden Prozesses aus, z. B. für am dumpheap oder dumpsys.",
      examples: ["pidof com.example.app", "pidof com.android.systemui"],
    },
    {
      category: "diagnostics",
      command: "dmesg",
      title: "Kernel-Protokoll lesen",
      description: "Zeigt Meldungen des Linux-Kernels. Meist nur mit Root erlaubt.",
      examples: ["dmesg | tail -n 50"],
    },

    // ----- Systemdienste (cmd) -----
    {
      category: "cmd",
      command: "cmd -l",
      title: "Alle cmd-Dienste auflisten",
      description: "Zeigt alle laufenden Systemdienste, die „cmd <dienst> ...“ unterstützen. Auf dem Android-16-Emulator sind es etwa 290.",
      examples: ["cmd -l", "cmd <dienst> help"],
    },
    {
      category: "cmd",
      command: "cmd package <befehl>",
      title: "Paketdienst über cmd",
      description: "Moderner Weg zum Paketmanager. „help“ zeigt alle Unterbefehle, z. B. installieren, auflisten oder Profile ausgeben.",
      examples: ["cmd package list packages -3", "cmd package dump-profiles com.example.app", "cmd package help"],
    },
    {
      category: "cmd",
      command: "cmd activity <befehl>",
      title: "Activity-Dienst über cmd",
      description: "Steuert Activities und Prozesse über den Systemdienst.",
      examples: ["cmd activity force-stop com.example.app", "cmd activity help"],
    },
    {
      category: "cmd",
      command: "cmd wifi <befehl>",
      title: "WLAN-Dienst steuern",
      description: "Liest WLAN-Status oder schaltet WLAN ein und aus.",
      examples: ["cmd wifi status", "cmd wifi set-wifi-enabled enabled", "cmd wifi help"],
    },
    {
      category: "cmd",
      command: "cmd connectivity <befehl>",
      title: "Netzwerk und Flugmodus steuern",
      description: "Steuert Netzwerkfunktionen über den Connectivity-Dienst.",
      examples: ["cmd connectivity airplane-mode enable", "cmd connectivity airplane-mode disable"],
    },
    {
      category: "cmd",
      command: "cmd notification <befehl>",
      title: "Benachrichtigungen steuern",
      description: "Listet oder steuert Benachrichtigungen. „help“ zeigt die verfügbaren Unterbefehle der Android-Version.",
      examples: ["cmd notification help"],
    },
    {
      category: "cmd",
      command: "cmd bluetooth_manager <befehl>",
      title: "Bluetooth-Dienst steuern",
      description: "Schaltet Bluetooth oder fragt den Status ab. Die Unterbefehle hängen von der Android-Version ab.",
      examples: ["cmd bluetooth_manager help"],
    },

    // ----- Dateien & Shell -----
    {
      category: "files",
      command: "ls [-la] [pfad]",
      title: "Dateien und Ordner auflisten",
      description: "Zeigt den Inhalt eines Ordners. -l mit Details, -a mit versteckten Dateien.",
      examples: ["ls -la /sdcard/Download", "ls /data/local/tmp"],
    },
    {
      category: "files",
      command: "cat <datei>",
      title: "Datei anzeigen",
      description: "Gibt den Inhalt einer Textdatei aus.",
      examples: ["cat /proc/meminfo", "cat /sdcard/Download/notiz.txt"],
    },
    {
      category: "files",
      command: "grep [option] <muster> [datei]",
      title: "Text in Ausgaben oder Dateien suchen",
      description: "Filtert Zeilen nach einem Muster. -r durchsucht Ordner rekursiv, -i ignoriert Groß- und Kleinschreibung.",
      examples: ["dumpsys battery | grep level", "grep -ri \"fehler\" /sdcard/Download"],
    },
    {
      category: "files",
      command: "find [pfad] [option]",
      title: "Dateien suchen",
      description: "Findet Dateien und Ordner nach Name, Typ oder Größe.",
      examples: ["find /sdcard/Download -name \"*.apk\"", "find /sdcard -type f -name \"*.log\""],
    },
    {
      category: "files",
      command: "cp [option] <quelle> <ziel>",
      title: "Datei oder Ordner kopieren",
      description: "Kopiert eine Datei. Mit -r auch ganze Ordner.",
      examples: ["cp /sdcard/a.txt /sdcard/Download/a.txt", "cp -r /sdcard/Download /sdcard/Backup"],
    },
    {
      category: "files",
      command: "mv <quelle> <ziel>",
      title: "Datei verschieben oder umbenennen",
      description: "Verschiebt eine Datei oder gibt ihr einen neuen Namen.",
      examples: ["mv /sdcard/a.txt /sdcard/b.txt"],
    },
    {
      category: "files",
      command: "rm [-r] <datei>",
      title: "Datei löschen",
      description: "Löscht eine Datei. Mit -r auch Ordner mit Inhalt. Gelöschte Dateien kommen nicht in den Papierkorb.",
      examples: ["rm /sdcard/test.txt", "rm -r /sdcard/alter_ordner"],
    },
    {
      category: "files",
      command: "mkdir [-p] <pfad>",
      title: "Ordner erstellen",
      description: "Erstellt einen Ordner. -p legt auch fehlende Elternordner an.",
      examples: ["mkdir -p /sdcard/Backup"],
    },
    {
      category: "files",
      command: "tar [optionen] <archiv> <dateien>",
      title: "Archiv erstellen oder entpacken",
      description: "Packt Dateien in ein tar-Archiv oder entpackt es.",
      examples: ["tar -cf /sdcard/backup.tar -C /sdcard Download", "tar -xf /sdcard/backup.tar -C /sdcard/Restore"],
    },
    {
      category: "files",
      command: "df [-h] [pfad]",
      title: "Freien Speicherplatz anzeigen",
      description: "Zeigt Größe, Belegung und freien Platz von Dateisystemen.",
      examples: ["df -h /data", "df -h /sdcard"],
    },
    {
      category: "files",
      command: "du [-sh] [pfad]",
      title: "Größe von Ordnern anzeigen",
      description: "Zeigt den Speicherbedarf von Dateien und Ordnern. -s fasst zusammen, -h zeigt lesbare Einheiten.",
      examples: ["du -sh /sdcard/Download", "du -sh /sdcard/*"],
    },
    {
      category: "files",
      command: "stat <datei>",
      title: "Dateidetails anzeigen",
      description: "Zeigt Größe, Rechte und Zeitstempel einer Datei.",
      examples: ["stat /sdcard/test.txt"],
    },
    {
      category: "files",
      command: "chmod <rechte> <datei>",
      title: "Dateirechte ändern",
      description: "Setzt die Zugriffsrechte einer Datei, z. B. 644 oder 755.",
      examples: ["chmod 644 /sdcard/test.txt", "chmod 755 /data/local/tmp/tool"],
    },
    {
      category: "files",
      command: "sha256sum <datei>",
      title: "Prüfsumme einer Datei berechnen",
      description: "Berechnet einen SHA-256-Hash. Praktisch zum Prüfen von APK- oder Download-Dateien.",
      examples: ["sha256sum /sdcard/app.apk"],
    },
    {
      category: "files",
      command: "toybox [applet]",
      title: "Alle Unix-Werkzeuge anzeigen",
      description: "Android bündelt viele Unix-Befehle in toybox. Ohne Argument kommen alle Applets, mit Applet folgt dessen Hilfe.",
      examples: ["toybox", "toybox ls --help"],
    },
    {
      category: "files",
      command: "sqlite3 <datenbank> [befehl]",
      title: "SQLite-Datenbank öffnen",
      description: "Öffnet eine SQLite-Datenbank. App-Datenbanken unter /data/data brauchen Root.",
      examples: ["sqlite3 /data/data/com.example.app/databases/app.db \".tables\""],
    },

    // ----- Root & Sicherheit -----
    {
      category: "root",
      command: "su [-c] <befehl>",
      title: "Befehl als Root ausführen",
      description: "Startet eine Root-Shell oder führt einen Befehl als Root aus. Nur auf gerooteten Geräten oder passenden Emulatoren.",
      examples: ["su -c id", "su"],
    },
    {
      category: "root",
      command: "id",
      title: "Aktuelle Benutzer-ID anzeigen",
      description: "Zeigt Benutzer, Gruppe und UID. In adb shell ist das normalerweise UID 2000 (shell).",
      examples: ["id"],
    },
    {
      category: "root",
      command: "getenforce",
      title: "SELinux-Modus anzeigen",
      description: "Zeigt, ob SELinux im Modus Enforcing oder Permissive läuft.",
      examples: ["getenforce"],
    },
    {
      category: "root",
      command: "setenforce 0|1",
      title: "SELinux-Modus setzen",
      description: "Schaltet SELinux auf Permissive (0) oder Enforcing (1). Nur für Entwicklung und Tests, meist mit Root.",
      examples: ["setenforce 0", "setenforce 1"],
    },
    {
      category: "root",
      command: "mount",
      title: "Eingehängte Dateisysteme anzeigen",
      description: "Listet Dateisysteme und Einbindungspunkte. Mit Root lassen sich Systempartitionen neu einhängen.",
      examples: ["mount | grep /data", "mount -o remount,rw /system"],
    },
  ],
  warnings: {
    // Geräte & System
    "setprop <name> <wert>": {
      level: "device",
      text: "Ändert eine System-Eigenschaft. Viele Eigenschaften brauchen Root und gelten bis zum Neustart.",
    },
    "settings get|put|list <bereich> [schluessel] [wert]": {
      level: "device",
      text: "Kann Android-Einstellungen ändern (put/delete). Das kann Bedienung und Verhalten des Geräts verändern.",
    },
    "wm <befehl>": {
      level: "device",
      text: "Kann Auflösung, Pixeldichte oder Fenstereinstellungen verändern.",
    },
    "svc <bereich> enable|disable": {
      level: "device",
      text: "Schaltet WLAN, mobile Daten, Bluetooth oder Energieeinstellungen um.",
    },
    "reboot [modus]": {
      level: "device",
      text: "Startet das Gerät neu. Nicht gespeicherte Daten können verloren gehen.",
    },
    "locksettings <befehl>": {
      level: "device",
      text: "Kann Einstellungen der Bildschirmsperre ändern.",
    },
    "device_config <befehl>": {
      level: "device",
      text: "Kann Geräte-Konfiguration und Feature-Flags ändern.",
    },
    "service list|call": {
      level: "device",
      text: "„service call“ ruft Systemfunktionen auf und kann den Gerätezustand verändern.",
    },
    // Apps & Pakete
    "am start [optionen] <intent>": {
      level: "device",
      text: "Startet Apps oder öffnet Seiten und ändert den Gerätezustand.",
    },
    "am force-stop <paket>": {
      level: "device",
      text: "Beendet die App sofort. Nicht gespeicherte Daten können verloren gehen.",
    },
    "am broadcast -a <aktion> [extras]": {
      level: "device",
      text: "Sendet einen Broadcast. Apps können darauf reagieren und Einstellungen ändern.",
    },
    "am instrument -w <runner>": {
      level: "device",
      text: "Startet Testcode auf dem Gerät. Tests können Daten und Einstellungen ändern.",
    },
    "am dumpheap <pid> <datei>": {
      level: "device",
      text: "Schreibt eine Datei auf das Gerät. Zugriff nur bei debuggable Apps.",
    },
    "pm install [option] <apk>": {
      level: "device",
      text: "Installiert oder aktualisiert eine App auf dem Gerät.",
    },
    "pm uninstall [-k] <paket>": {
      level: "data",
      text: "Deinstalliert eine App. Ohne -k werden auch alle App-Daten gelöscht.",
    },
    "pm clear <paket>": {
      level: "data",
      text: "Löscht alle Daten und Einstellungen der App. Das lässt sich nicht rückgängig machen.",
    },
    "pm grant|revoke <paket> <berechtigung>": {
      level: "device",
      text: "Ändert App-Berechtigungen.",
    },
    "dpm <befehl>": {
      level: "device",
      text: "Ändert Geräteverwaltung, Gerätebesitzer oder Profilbesitzer. Das kann das Gerät stark einschränken.",
    },
    "monkey [optionen] <anzahl>": {
      level: "device",
      text: "Sendet zufällige Eingaben und kann App- oder Gerätezustand verändern.",
    },
    "run-as <paket> <befehl>": {
      level: "device",
      text: "Führt einen Befehl mit App-Rechten aus. Kann App-Daten ändern oder löschen.",
    },
    "uiautomator dump [datei]": {
      level: "device",
      text: "Schreibt eine XML-Datei auf das Gerät.",
    },
    "appops get|set <paket> [op] [modus]": {
      level: "device",
      text: "Kann App-Ops und App-Berechtigungen ändern (set).",
    },
    "content query|insert|update|delete|call ...": {
      level: "data",
      text: "Kann Daten über ContentProvider ändern oder löschen (insert/update/delete/call).",
    },
    "ime list|enable|set ...": {
      level: "device",
      text: "Kann Tastaturen aktivieren oder umstellen.",
    },
    "bmgr <befehl>": {
      level: "device",
      text: "Kann Sicherungen starten oder Backup-Zustand ändern.",
    },
    // Eingabe & Bildschirm
    "input tap <x> <y>": {
      level: "device",
      text: "Simuliert Eingaben und kann Apps, Einstellungen oder Daten verändern.",
    },
    "input swipe <x1> <y1> <x2> <y2> [ms]": {
      level: "device",
      text: "Simuliert Eingaben und kann Apps, Einstellungen oder Daten verändern.",
    },
    "input text <text>": {
      level: "device",
      text: "Simuliert Eingaben und kann Apps, Einstellungen oder Daten verändern.",
    },
    "input keyevent <code|name>": {
      level: "device",
      text: "Simuliert Tastendrücke und kann Apps oder Einstellungen bedienen.",
    },
    "sendevent <gerät> <typ> <code> <wert>": {
      level: "device",
      text: "Sendet rohe Eingabeereignisse direkt an ein Eingabegerät. Nur mit Vorsicht und meist Root verwenden.",
    },
    "screencap -p <datei>": {
      level: "device",
      text: "Schreibt eine Bilddatei auf das Gerät.",
    },
    "screenrecord [optionen] <datei>": {
      level: "device",
      text: "Schreibt eine Videodatei auf das Gerät.",
    },
    // Diagnose & Protokoll
    "bugreport <datei>": {
      level: "device",
      text: "Erzeugt einen großen Fehlerbericht und schreibt Dateien. Das dauert oft einige Minuten.",
    },
    "atrace [optionen] [kategorien]": {
      level: "device",
      text: "Zeichnet ein System-Trace auf und erzeugt Dateien. Oft nur mit Root oder auf Test-Builds erlaubt.",
    },
    // Systemdienste (cmd)
    "cmd package <befehl>": {
      level: "device",
      text: "Kann Pakete installieren, entfernen, Profile schreiben oder App-Zustand ändern.",
    },
    "cmd activity <befehl>": {
      level: "device",
      text: "Kann Apps starten, beenden oder Activity-Zustand ändern.",
    },
    "cmd wifi <befehl>": {
      level: "device",
      text: "Kann WLAN ein- oder ausschalten und Einstellungen ändern.",
    },
    "cmd connectivity <befehl>": {
      level: "device",
      text: "Kann Flugmodus oder Netzwerkzustand ändern.",
    },
    "cmd notification <befehl>": {
      level: "device",
      text: "Kann Benachrichtigungen steuern oder verändern.",
    },
    "cmd bluetooth_manager <befehl>": {
      level: "device",
      text: "Kann Bluetooth ein- oder ausschalten.",
    },
    // Dateien & Shell
    "cp [option] <quelle> <ziel>": {
      level: "device",
      text: "Schreibt oder überschreibt Dateien auf dem Gerät.",
    },
    "mv <quelle> <ziel>": {
      level: "device",
      text: "Verschiebt oder überschreibt Dateien.",
    },
    "rm [-r] <datei>": {
      level: "data",
      text: "Löscht Dateien oder Ordner endgültig. Es gibt keinen Papierkorb.",
    },
    "mkdir [-p] <pfad>": {
      level: "device",
      text: "Erstellt Ordner auf dem Gerät.",
    },
    "tar [optionen] <archiv> <dateien>": {
      level: "device",
      text: "Erstellt oder entpackt ein Archiv und schreibt Dateien.",
    },
    "chmod <rechte> <datei>": {
      level: "device",
      text: "Ändert Dateirechte. Falsche Rechte können Dateien unbrauchbar machen.",
    },
    "sqlite3 <datenbank> [befehl]": {
      level: "data",
      text: "Kann Daten in einer SQLite-Datenbank ändern oder löschen. App-Datenbanken brauchen Root.",
    },
    // Root & Sicherheit
    "su [-c] <befehl>": {
      level: "data",
      text: "Führt Befehle als Root aus. Damit lassen sich Daten und Systemdateien ändern oder löschen.",
    },
    "setenforce 0|1": {
      level: "device",
      text: "Schaltet den SELinux-Schutz um. Abschalten senkt die Sicherheit.",
    },
    "mount": {
      level: "device",
      text: "Mit Root lassen sich Systempartitionen neu beschreiben; falsche Änderungen können das System beschädigen.",
    },
  },
};

for (const entry of window.SHELL_COMMAND_GUIDE.commands) {
  const warning = window.SHELL_COMMAND_GUIDE.warnings[entry.command];
  if (warning) {
    entry.risk = warning.level;
    entry.warning = warning.text;
  }
}
