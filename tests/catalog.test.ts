import { describe, expect, it } from "vitest";
import { classifyAsset, compatibleFirmwareReleases, firmwareFileName, languagesFor, normalizeReleases } from "@/lib/catalog/releases";

describe("release catalog", () => {
  it("maps bundled archives to a model and its language files", () => {
    const files = [
      { language: "PL", language_name: "Polski", size: 2, sha256: "b", url: "firmware/Pinecilv2_PL.bin" },
      { language: "EN", size: 1, sha256: "a", url: "firmware/Pinecilv2_EN.bin" }
    ];
    const asset = classifyAsset({ id: 1, name: "Pinecilv2.zip", files })!;
    expect(asset).toMatchObject({ model: "v2", files: [{ language: "PL", languageName: "Polski", sha256: "b" }, { language: "EN" }] });
    expect(languagesFor(asset)).toEqual([{ code: "EN", name: "English" }, { code: "PL", name: "Polski" }]);
    expect(classifyAsset({ id: 2, name: "Pinecil.zip" })).toMatchObject({ model: "v1", files: [] });
    expect(classifyAsset({ id: 3, name: "metadata.zip" })).toBeNull();
  });

  it("normalizes stable and prerelease data", () => {
    const releases = normalizeReleases([
      {
        tag_name: "v2.23.0",
        name: "IronOS v2.23.0",
        prerelease: false,
        draft: false,
        published_at: "2026-01-01T00:00:00Z",
        html_url: "https://example.test/release",
        assets: [
          { id: 1, name: "Pinecil.zip" },
          { id: 2, name: "Pinecilv2.zip" }
        ]
      }
    ]);
    expect(releases).toHaveLength(1);
    expect(releases[0].channel).toBe("stable");
    expect(releases[0].assets).toHaveLength(2);
  });

  it("constructs model-specific firmware file names", () => {
    expect(firmwareFileName("v1", "EN")).toBe("Pinecil_EN.dfu");
    expect(firmwareFileName("v2", "EN")).toBe("Pinecilv2_EN.bin");
  });

  it("filters firmware releases by connected model", () => {
    const releases = normalizeReleases([
      {
        tag_name: "v2.19",
        name: "IronOS v2.19",
        prerelease: false,
        draft: false,
        published_at: "2022-07-13T00:00:00Z",
        html_url: "https://example.test/v2.19",
        assets: [
          { id: 1, name: "Pinecil.zip" }
        ]
      },
      {
        tag_name: "v2.21",
        name: "IronOS v2.21",
        prerelease: false,
        draft: false,
        published_at: "2023-01-01T00:00:00Z",
        html_url: "https://example.test/v2.21",
        assets: [
          { id: 2, name: "Pinecil.zip" },
          { id: 3, name: "Pinecilv2.zip" }
        ]
      }
    ]);

    expect(compatibleFirmwareReleases(releases, "v1").map((release) => release.tag)).toEqual(["v2.19", "v2.21"]);
    expect(compatibleFirmwareReleases(releases, "v2").map((release) => release.tag)).toEqual(["v2.21"]);
  });
});
