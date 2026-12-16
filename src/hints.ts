export interface HintInput {
  ok: boolean;
  timedOut?: boolean;
  stdout?: string;
  stderr?: string;
}

const RULES: Array<{ test: RegExp; hint: string }> = [
  {
    test: /\bunauthorized\b|still authorizing/i,
    hint: "Gerät nicht autorisiert: Bestätige am Gerät den Dialog „USB-Debugging zulassen“ und starte die Aktion danach neu.",
  },
  {
    test: /\boffline\b/i,
    hint: "Gerät ist offline: Stecke das USB-Kabel neu an oder starte adb neu (adb kill-server, dann adb devices).",
  },
  {
    test: /no space left on device|INSTALL_FAILED_INSUFFICIENT_STORAGE|not enough space|insufficient storage/i,
    hint: "Zu wenig Speicher auf dem Gerät: Gib Speicher frei und versuche es erneut.",
  },
  {
    test: /INSTALL_FAILED_UPDATE_INCOMPATIBLE|inconsistent certificates|signatures do not match|INSTALL_PARSE_FAILED_INCONSISTENT_CERTIFICATES/i,
    hint: "Signaturkonflikt: Auf dem Gerät ist eine Version der App mit einem anderen Schlüssel installiert. Deinstalliere die alte App zuerst.",
  },
  {
    test: /INSTALL_FAILED_VERSION_DOWNGRADE/i,
    hint: "Die installierte Version ist neuer als die APK. Deinstalliere die App zuerst oder nutze eine neuere APK.",
  },
  {
    test: /INSTALL_FAILED_ALREADY_EXISTS/i,
    hint: "Die App ist auf dem Gerät schon installiert.",
  },
  {
    test: /only root can delete system app/i,
    hint: "System-Apps lassen sich ohne Root nicht entfernen. Nutze stattdessen „Deaktivieren“.",
  },
  {
    test: /no such device/i,
    hint: "Dieses Gerät ist nicht verbunden. Prüfe Adresse und Verbindung.",
  },
  {
    test: /could not find any adb device/i,
    hint: "scrcpy findet kein Gerät: Prüfe die USB-Verbindung und ob USB-Debugging am Gerät an ist.",
  },
  {
    test: /scrcpy wurde nicht gefunden/i,
    hint: "Installiere scrcpy (z. B. mit „winget install Genymobile.scrcpy“) oder setze die Umgebungsvariable SCRCPY_PATH auf die Datei scrcpy.exe.",
  },
  {
    test: /no devices\/emulators found|device not found|device '[^']*' not found/i,
    hint: "Kein Gerät gefunden: Prüfe die USB-Verbindung und ob USB-Debugging am Gerät aktiv ist.",
  },
  {
    test: /cannot connect to daemon|failed to start daemon|could not install \*smartsocket\*/i,
    hint: "Der adb-Dienst antwortet nicht: Schließe andere adb-Programme und versuche es erneut.",
  },
  {
    test: /(error|adb): closed\b/i,
    hint: "Die Verbindung zum Gerät wurde getrennt. Stecke das USB-Kabel neu an und versuche es erneut.",
  },
  {
    test: /permission denied/i,
    hint: "Keine Berechtigung für diese Aktion auf dem Gerät.",
  },
  {
    test: /failed to connect|unable to connect|cannot connect/i,
    hint: "Verbindung fehlgeschlagen: Prüfe die Adresse und ob Wireless-Debugging am Gerät an ist.",
  },
];

// adb connect and disconnect often exit with 0 even when they fail. Then the error is in stdout.
const CONNECT_FAILED = /^(error:|cannot connect|failed to connect|unable to connect)/im;

/** True when adb connect or disconnect printed a failure, even with exit code 0. */
export function isConnectFailure(stdout: string): boolean {
  return CONNECT_FAILED.test(stdout.trim());
}

/** Give one short German hint for a failed adb result. Returns null when there is nothing to add. */
export function hintFor(result: HintInput): string | null {
  if (result.timedOut) {
    return "Zeitüberschreitung: Das Gerät hat nicht rechtzeitig geantwortet. Prüfe die Verbindung und versuche es erneut.";
  }
  if (result.ok) return null;
  const text = `${result.stderr ?? ""}\n${result.stdout ?? ""}`;
  for (const rule of RULES) {
    if (rule.test.test(text)) return rule.hint;
  }
  return null;
}
