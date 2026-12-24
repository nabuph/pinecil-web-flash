"use client";

import { useEffect, useMemo, useState } from "react";
import { compatibleFirmwareReleases, findFirmwareAsset, languagesFor, normalizeReleases, sampleReleases } from "@/lib/catalog/releases";
import type { FirmwareRelease, PinecilModel, ReleaseChannel } from "@/lib/types";
import type { LogLine } from "@/components/activity-log";

type CatalogStatus = "loading" | "ready" | "error";

export function useReleaseCatalog(model: PinecilModel | undefined, demo: boolean, addLog: (level: LogLine["level"], message: string) => void) {
  const [releases, setReleases] = useState<FirmwareRelease[]>([]);
  const [status, setStatus] = useState<CatalogStatus>("loading");
  const [releaseChannel, setReleaseChannel] = useState<ReleaseChannel>("stable");
  const [requestedTag, setSelectedReleaseTag] = useState("");
  const [requestedLanguage, setLanguage] = useState("EN");

  useEffect(() => {
    const controller = new AbortController();
    const basePath = process.env.NEXT_PUBLIC_BASE_PATH ?? "";
    const apply = (data: Parameters<typeof normalizeReleases>[0]) => {
      const catalog = normalizeReleases(data).map((release) => ({
        ...release, assets: release.assets.map((asset) => ({
          ...asset, files: asset.files.map((file) => ({ ...file, url: `${basePath}/${file.url.replace(/^\//, "")}` }))
        }))
      }));
      if (!controller.signal.aborted) {
        setReleases(catalog);
        setStatus("ready");
        addLog("OK", `Loaded ${catalog.length} IronOS releases.`);
      }
    };
    void (async () => {
      try {
        const response = await fetch(`${basePath}/releases.json`, { cache: "no-cache", signal: controller.signal });
        if (!response.ok) throw new Error("Bundled release catalog unavailable.");
        apply((await response.json()).releases);
        return;
      } catch {
        if (controller.signal.aborted) return;
      }
      try {
        const response = await fetch("https://api.github.com/repos/Ralim/IronOS/releases?per_page=30", {
          headers: { Accept: "application/vnd.github+json" }, signal: controller.signal
        });
        if (!response.ok) throw new Error(`GitHub releases returned ${response.status}.`);
        apply(await response.json());
        if (!controller.signal.aborted) addLog("WARN", "Release information loaded, but firmware downloads are unavailable on this copy of the app.");
      } catch (error) {
        if (controller.signal.aborted) return;
        setStatus("error");
        addLog("WARN", error instanceof Error ? error.message : "Unable to load firmware releases.");
      }
    })();
    return () => controller.abort();
  }, [addLog]);

  const available = useMemo(() => demo && !releases.length ? sampleReleases() : releases, [demo, releases]);
  const channelReleases = useMemo(() => compatibleFirmwareReleases(available, model).filter((release) => release.channel === releaseChannel), [available, model, releaseChannel]);
  const selectedRelease = channelReleases.find((release) => release.tag === requestedTag) ?? channelReleases[0];
  const selectedReleaseTag = selectedRelease?.tag ?? "";
  const firmwareAsset = model ? findFirmwareAsset(selectedRelease, model) : undefined;
  const languages = useMemo(() => languagesFor(firmwareAsset), [firmwareAsset]);
  const language = (languages.find((item) => item.code === requestedLanguage)
    ?? languages.find((item) => item.code === "EN") ?? languages[0]).code;
  const firmwareFile = firmwareAsset?.files.find((file) => file.language === language);

  const unavailableReason = !selectedRelease
    ? status === "loading" && !demo ? "Loading firmware releases…" : status === "error" && !demo ? "Firmware releases could not be loaded. Reload the page to try again." : "No compatible releases in this channel. Choose another channel."
    : !demo && !firmwareFile
      ? "Firmware downloads are unavailable on this copy of the app. Try the published Pinecil Web Flash site."
      : undefined;

  return { releaseChannel, setReleaseChannel, selectedRelease, selectedReleaseTag, setSelectedReleaseTag, channelReleases, firmwareFile, language, setLanguage, languages, unavailableReason };
}
