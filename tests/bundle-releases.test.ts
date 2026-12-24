import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { zipSync } from "fflate";

const envNames = [
  "GITHUB_TOKEN",
  "BUNDLE_RELEASES_BUDGET_BYTES",
  "BUNDLE_RELEASES_SITE_LIMIT_BYTES",
  "BUNDLE_RELEASES_SITE_RESERVE_BYTES",
  "BUNDLE_RELEASES_MAX_PAGES"
] as const;
const originalEnv = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));

interface ReleaseAssetFixture {
  id: number;
  name: string;
  size: number;
  browser_download_url: string;
  digest?: string;
}

interface ReleaseFixture {
  tag_name: string;
  prerelease: boolean;
  draft: boolean;
  published_at?: string;
  assets: ReleaseAssetFixture[];
}

function firmwareAsset(name: string, size: number): ReleaseAssetFixture {
  return {
    id: size,
    name,
    size,
    browser_download_url: `https://example.test/${name}`
  };
}

function release(tag: string, size: number, options: Partial<ReleaseFixture> = {}): ReleaseFixture {
  return {
    tag_name: tag,
    prerelease: false,
    draft: false,
    assets: [firmwareAsset("Pinecil.zip", size)],
    ...options
  };
}

async function loadBundler() {
  // @ts-expect-error The release bundler is a Node ESM script, not part of the TS app bundle.
  return import("../scripts/bundle-releases.mjs") as Promise<{
    expectedBundleSize: (release: ReleaseFixture) => number;
    loadSelectableReleases: (options?: { logger?: Pick<Console, "warn">; budgetBytes?: number; maxPages?: number }) => Promise<ReleaseFixture[]>;
    pickReleases: (releases: ReleaseFixture[], options?: { budgetBytes?: number }) => ReleaseFixture[];
    bundleReleases: (options: { releases: ReleaseFixture[]; outputDir: string; cacheDir: string; budgetBytes: number; fetchImpl: typeof fetch; logger: Pick<Console, "log" | "warn"> }) => Promise<{ releases: Array<{ tag_name: string; assets: Array<{ name: string; files: Array<{ name: string; language: string; language_name?: string; size: number; sha256: string; url: string }> }> }> }>;
  }>;
}

const text = (value: string) => Uint8Array.from(Buffer.from(value));
const zip = (files: Record<string, Uint8Array>) => new Uint8Array(zipSync(files));
const v1Archive = zip({ "Pinecil_EN.dfu": Uint8Array.of(1, 2, 3), "Pinecil_DE.dfu": Uint8Array.of(4, 5), "Pinecil_EN.hex": new Uint8Array(500), LICENSE: text("text") });
const v2Archive = zip({ "Pinecilv2/Pinecilv2_ZH_TW.bin": Uint8Array.of(6), "Pinecilv2/Pinecilv2_ZH_TW.dfu": Uint8Array.of(7) });
const metadataArchive = zip({ "Pinecil.json": text(JSON.stringify({ contents: {
  "Pinecil_EN.dfu": { language_code: "EN", language_name: "English" }, "Pinecil_DE.dfu": { language_code: "DE", language_name: "Deutsch" }
} })) });
const archives: Record<string, Uint8Array<ArrayBuffer>> = { "Pinecil.zip": v1Archive, "Pinecilv2.zip": v2Archive, "metadata.zip": metadataArchive };

describe("release bundler", () => {
  const temporaryDirectories: string[] = [];
  afterEach(async () => {
    for (const name of envNames) {
      const value = originalEnv[name];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  async function bundleFixture() {
    const root = await mkdtemp(join(tmpdir(), "pinecil-bundle-test-"));
    temporaryDirectories.push(root);
    const outputDir = join(root, "public");
    const cacheDir = join(root, "cache");
    await mkdir(join(outputDir, "firmware", "old"), { recursive: true });
    await writeFile(join(outputDir, "firmware", "old", "Pinecil.zip"), "old firmware");
    await writeFile(join(outputDir, "releases.json"), "old catalog");
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async (url) => new Response(archives[String(url).split("/").at(-1)!]));
    return { outputDir, cacheDir, budgetBytes: 100, fetchImpl, logger: { log: vi.fn(), warn: vi.fn() }, releases: [release("v1", v1Archive.length)] };
  }

  it("reuses verified cached downloads and publishes usable immutable paths", async () => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    await bundleReleases(fixture);
    const catalog = await bundleReleases(fixture);
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(1);
    const file = catalog.releases[0].assets[0].files.find((item) => item.language === "EN")!;
    expect(await readFile(join(fixture.outputDir, file.url))).toEqual(Buffer.from([1, 2, 3]));
    expect(await readdir(join(fixture.outputDir, "firmware"))).toHaveLength(1);
    expect(JSON.parse(await readFile(join(fixture.outputDir, "releases.json"), "utf8"))).toEqual(catalog);
  });

  it("publishes one verified file per language and nothing else", async () => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    fixture.releases[0].assets.push(firmwareAsset("Pinecilv2.zip", v2Archive.length), firmwareAsset("metadata.zip", metadataArchive.length));
    const [published] = (await bundleReleases(fixture)).releases;
    expect(published.assets.map((asset) => [asset.name, asset.files.map((file) => [file.name, file.language, file.language_name])])).toEqual([
      ["Pinecil.zip", [["Pinecil_EN.dfu", "EN", "English"], ["Pinecil_DE.dfu", "DE", "Deutsch"]]],
      ["Pinecilv2.zip", [["Pinecilv2_ZH_TW.bin", "ZH_TW", undefined]]]
    ]);
    const files = published.assets.flatMap((asset) => asset.files);
    for (const file of files) {
      const bytes = await readFile(join(fixture.outputDir, file.url));
      expect(file).toMatchObject({ size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
    }
    const [bundle] = await readdir(join(fixture.outputDir, "firmware"));
    expect(await readdir(join(fixture.outputDir, "firmware", bundle, "0-v1"))).toHaveLength(files.length);
  });

  it("skips an old release with an unknown layout but rejects the newest one", async () => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    const odd = zip({ "firmware.hex": Uint8Array.of(1) });
    const oddRelease = release("v0", odd.length);
    oddRelease.assets[0].browser_download_url = "https://example.test/odd.zip";
    archives["odd.zip"] = odd;
    const catalog = await bundleReleases({ ...fixture, releases: [...fixture.releases, oddRelease] });
    expect(catalog.releases.map((item) => item.tag_name)).toEqual(["v1"]);
    expect(fixture.logger.warn).toHaveBeenCalledWith(expect.stringContaining("v0/Pinecil.zip"));
    await expect(bundleReleases({ ...fixture, releases: [oddRelease] })).rejects.toThrow(/No flashable files/);
  });

  it("preserves the previous site on failure and resumes completed downloads", async () => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    fixture.releases[0].assets.push(firmwareAsset("Pinecilv2.zip", v2Archive.length));
    fixture.fetchImpl.mockResolvedValueOnce(new Response(v1Archive)).mockRejectedValueOnce(new Error("offline"));
    await expect(bundleReleases(fixture)).rejects.toThrow("offline");
    expect(await readFile(join(fixture.outputDir, "releases.json"), "utf8")).toBe("old catalog");
    expect(await readFile(join(fixture.outputDir, "firmware", "old", "Pinecil.zip"), "utf8")).toBe("old firmware");
    await bundleReleases(fixture);
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("downloads again when cached bytes are corrupted", async () => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    await bundleReleases(fixture);
    const cached = (await readdir(fixture.cacheDir)).find((name) => !name.endsWith(".sha256"))!;
    await writeFile(join(fixture.cacheDir, cached), new Uint8Array([9, 9, 9]));
    await bundleReleases(fixture);
    expect(fixture.fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each(["size", "checksum", "budget"])("keeps the previous catalog on a %s mismatch", async (failure) => {
    const { bundleReleases } = await loadBundler();
    const fixture = await bundleFixture();
    if (failure === "size") fixture.releases[0].assets[0].size += 1;
    if (failure === "checksum") fixture.releases[0].assets[0].digest = `sha256:${"0".repeat(64)}`;
    if (failure === "budget") fixture.budgetBytes = 2;
    await expect(bundleReleases(fixture)).rejects.toThrow();
    expect(await readFile(join(fixture.outputDir, "releases.json"), "utf8")).toBe("old catalog");
  });

  it("fills the release list from the Pages byte budget instead of a fixed count", async () => {
    const { pickReleases } = await loadBundler();
    const releases = [
      release("v2.27", 100),
      release("v2.26", 100),
      release("v2.25", 100),
      release("v2.24", 100),
      release("v2.23", 100),
      release("v2.22", 100)
    ];

    const picked = pickReleases(releases, { budgetBytes: 1_000 });

    expect(picked.map((item) => item.tag_name)).toEqual(["v2.27", "v2.26", "v2.25", "v2.24", "v2.23", "v2.22"]);
  });

  it("drops older releases when the release asset budget is full", async () => {
    const { pickReleases } = await loadBundler();
    const releases = [
      release("v2.27", 120),
      release("v2.26", 120),
      release("v2.25", 120),
      release("v2.24", 40)
    ];

    const picked = pickReleases(releases, { budgetBytes: 280 });

    expect(picked.map((item) => item.tag_name)).toEqual(["v2.27", "v2.26"]);
  });

  it("fills stable releases first, then prereleases with remaining room", async () => {
    const { pickReleases } = await loadBundler();
    const releases = [
      release("v2.26-rc1", 100, { prerelease: true, published_at: "2026-03-15T00:00:00Z" }),
      release("v2.25", 100, { published_at: "2026-01-15T00:00:00Z" }),
      release("v2.27-rc1", 100, { prerelease: true, published_at: "2026-04-15T00:00:00Z" }),
      release("v2.26", 100, { published_at: "2026-02-15T00:00:00Z" })
    ];

    const picked = pickReleases(releases, { budgetBytes: 300 });

    expect(picked.map((item) => item.tag_name)).toEqual(["v2.26", "v2.25", "v2.27-rc1"]);
  });

  it("counts only bundled Pinecil assets toward release size", async () => {
    const { expectedBundleSize } = await loadBundler();
    const fixture = release("v2.27", 120, {
      assets: [
        firmwareAsset("Pinecil.zip", 120),
        firmwareAsset("Pinecilv2.zip", 240),
        firmwareAsset("metadata.zip", 10),
        firmwareAsset("Source code.zip", 1_000)
      ]
    });

    expect(expectedBundleSize(fixture)).toBe(370);
  });

  it("falls back to unauthenticated release lookup when a repo-scoped token sees no public releases", async () => {
    process.env.GITHUB_TOKEN = "repo-scoped-token";
    const releases = [
      release("v2.23", 100),
      release("v2.23-rc4", 100, { prerelease: true })
    ];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      json: async () => (init?.headers && "Authorization" in init.headers ? [] : releases)
    }));
    vi.stubGlobal("fetch", fetchMock);

    const { loadSelectableReleases } = await loadBundler();
    const warn = vi.fn();
    const picked = await loadSelectableReleases({ logger: { warn } });

    expect(picked.map((release) => release.tag_name)).toEqual(["v2.23", "v2.23-rc4"]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("retrying without GITHUB_TOKEN"));
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer repo-scoped-token"
    });
    expect(fetchMock.mock.calls[1]?.[1]?.headers).not.toHaveProperty("Authorization");
  });
});
