import { t } from "./i18n";
export function downloadClientName(type: string) {
  return t(
    (
      {
        sabnzbd: "SABnzbd",
        nzbget: "NZBGet",
        nzbvortex: "NZBVortex",
        file: "servermap",
        command: "serverprogramma",
      } as Record<string, string>
    )[type] ?? "downloadclient",
  );
}
