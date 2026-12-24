import type { FirmwareAsset, FirmwareRelease, LanguageOption, PinecilModel, ReleaseChannel } from "@/lib/types";

interface GitHubReleaseAsset {
  id: number;
  name: string;
  files?: Array<{ language: string; language_name?: string; size: number; sha256: string; url: string }>;
}

interface GitHubRelease {
  tag_name: string;
  name: string | null;
  prerelease: boolean;
  draft: boolean;
  published_at: string;
  html_url: string;
  assets: GitHubReleaseAsset[];
}

const MODEL_BY_ARCHIVE: Record<string, PinecilModel> = { "Pinecil.zip": "v1", "Pinecilv2.zip": "v2" };

export const DEFAULT_LANGUAGES: LanguageOption[] = [
  { code: "EN", name: "English" },
  { code: "DE", name: "Deutsch" },
  { code: "ES", name: "Español" },
  { code: "FR", name: "Français" },
  { code: "IT", name: "Italiano" },
  { code: "JA", name: "日本語" },
  { code: "NL", name: "Nederlands" },
  { code: "PL", name: "Polski" },
  { code: "PT", name: "Português" },
  { code: "RU", name: "Русский" },
  { code: "ZH_TW", name: "繁體中文" }
];

export function classifyAsset(asset: GitHubReleaseAsset): FirmwareAsset | null {
  const model = MODEL_BY_ARCHIVE[asset.name];
  if (!model) return null;
  return {
    assetId: asset.id,
    fileName: asset.name,
    model,
    files: (asset.files ?? []).map(({ language, language_name, size, sha256, url }) => ({
      language, languageName: language_name, size, sha256, url
    }))
  };
}

export function languagesFor(asset: FirmwareAsset | undefined): LanguageOption[] {
  if (!asset?.files.length) return DEFAULT_LANGUAGES;
  return asset.files
    .map(({ language, languageName }) => ({
      code: language,
      name: languageName ?? DEFAULT_LANGUAGES.find((item) => item.code === language)?.name ?? language
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function normalizeReleases(releases: GitHubRelease[]): FirmwareRelease[] {
  return releases
    .filter((release) => !release.draft)
    .map((release): FirmwareRelease => {
      const channel: ReleaseChannel = release.prerelease ? "prerelease" : "stable";
      return {
        tag: release.tag_name,
        name: release.name ?? release.tag_name,
        channel,
        publishedAt: release.published_at,
        htmlUrl: release.html_url,
        assets: release.assets.flatMap((asset) => {
          const normalized = classifyAsset(asset);
          return normalized ? [normalized] : [];
        })
      };
    })
    .filter((release) => release.assets.length > 0);
}

export function findFirmwareAsset(
  release: FirmwareRelease | undefined,
  model: PinecilModel
): FirmwareAsset | undefined {
  return release?.assets.find((asset) => asset.model === model);
}

export function hasFirmwareForModel(release: FirmwareRelease, model: PinecilModel): boolean {
  return Boolean(findFirmwareAsset(release, model));
}

export function compatibleFirmwareReleases(
  releases: FirmwareRelease[],
  model?: PinecilModel
): FirmwareRelease[] {
  if (!model) return releases;
  return releases.filter((release) => hasFirmwareForModel(release, model));
}

export function firmwareFileName(model: PinecilModel, language: string): string {
  return `${model === "v1" ? "Pinecil" : "Pinecilv2"}_${language}.${model === "v1" ? "dfu" : "bin"}`;
}

export function sampleReleases(): FirmwareRelease[] {
  return [
    {
      tag: "v2.23.0",
      name: "IronOS v2.23.0",
      channel: "stable",
      publishedAt: "2026-03-14T00:00:00Z",
      htmlUrl: "https://github.com/Ralim/IronOS/releases",
      assets: [
        { assetId: 101, fileName: "Pinecil.zip", model: "v1", files: [] },
        { assetId: 102, fileName: "Pinecilv2.zip", model: "v2", files: [] }
      ]
    },
    {
      tag: "v2.24.0-rc1",
      name: "IronOS v2.24.0 RC1",
      channel: "prerelease",
      publishedAt: "2026-04-05T00:00:00Z",
      htmlUrl: "https://github.com/Ralim/IronOS/releases",
      assets: [
        { assetId: 201, fileName: "Pinecil.zip", model: "v1", files: [] },
        { assetId: 202, fileName: "Pinecilv2.zip", model: "v2", files: [] }
      ]
    }
  ];
}
