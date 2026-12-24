#!/usr/bin/env node
// Bundles IronOS releases into public/firmware/{bundle}/{tag}/ so the static deploy can
// serve firmware same-origin. Each language is published as its own file, so a
// visitor downloads about 200 KB instead of a 16 MB archive (release-assets.githubusercontent.com does
// not send CORS headers, so the browser cannot fetch GitHub release downloads
// directly). Generates public/releases.json for the runtime catalog.
//
// Set BUNDLE_RELEASES=skip to bypass network access (useful for offline dev or
// CI failures). The runtime falls back to the sample catalog when the file is
// missing, so demos still work.

import { mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { strFromU8, unzipSync } from "fflate";

const REPO = "Ralim/IronOS";
// GitHub Pages currently caps published sites at 1 GB. Keep a small reserve for
// the exported Next.js app, icons, protocol assets, and releases.json, then fill
// the rest with same-origin IronOS release assets.
export const GITHUB_PAGES_SITE_LIMIT_BYTES = 1_000_000_000;
export const DEFAULT_SITE_RESERVE_BYTES = 25 * 1024 * 1024;
const PER_PAGE = 100;
const DEFAULT_MAX_RELEASE_PAGES = 20;
const ASSET_NAMES = new Set(["Pinecil.zip", "Pinecilv2.zip", "metadata.zip"]);
const FIRMWARE_ASSET_NAMES = new Set(["Pinecil.zip", "Pinecilv2.zip"]);
// The one file format the app flashes for each model.
const FIRMWARE_FILE_PATTERNS = {
  "Pinecil.zip": /^Pinecil_([A-Z_]+)\.dfu$/,
  "Pinecilv2.zip": /^Pinecilv2_([A-Z_]+)\.bin$/
};

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "..");
const publicDir = join(repoRoot, "public");
const firmwareDir = join(publicDir, "firmware");
const catalogPath = join(publicDir, "releases.json");

export async function gh(path, { useToken = true } = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "pinecil-web-flasher-bundler",
      ...(useToken && process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {})
    }
  });
  if (!res.ok) throw new Error(`GitHub API ${path} returned ${res.status} ${res.statusText}`);
  return res.json();
}

function readPositiveIntegerEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer byte count.`);
  }
  return Math.floor(parsed);
}

function readNonNegativeIntegerEnv(name, fallback) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${name} must be a non-negative integer byte count.`);
  }
  return Math.floor(parsed);
}

export function releaseBundleBudgetBytes() {
  const explicitBudget = process.env.BUNDLE_RELEASES_BUDGET_BYTES;
  if (explicitBudget) {
    return readPositiveIntegerEnv("BUNDLE_RELEASES_BUDGET_BYTES", 0);
  }

  const siteLimit = readPositiveIntegerEnv("BUNDLE_RELEASES_SITE_LIMIT_BYTES", GITHUB_PAGES_SITE_LIMIT_BYTES);
  const reserve = readNonNegativeIntegerEnv("BUNDLE_RELEASES_SITE_RESERVE_BYTES", DEFAULT_SITE_RESERVE_BYTES);
  const budget = siteLimit - reserve;
  if (budget <= 0) {
    throw new Error("Release bundle budget must be positive after subtracting the site reserve.");
  }
  return budget;
}

function maxReleasePages() {
  return readPositiveIntegerEnv("BUNDLE_RELEASES_MAX_PAGES", DEFAULT_MAX_RELEASE_PAGES);
}

function expectedBundleAssets(release) {
  return (release.assets ?? []).filter((asset) => ASSET_NAMES.has(asset.name));
}

function hasExpectedFirmwareAsset(release) {
  return (release.assets ?? []).some((asset) => FIRMWARE_ASSET_NAMES.has(asset.name));
}

function releaseTimestamp(release) {
  const rawDate = release.published_at ?? release.created_at ?? "";
  const timestamp = Date.parse(rawDate);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function expectedBundleSize(release) {
  return expectedBundleAssets(release).reduce((total, asset) => total + (Number(asset.size) || 0), 0);
}

export function formatBytes(bytes) {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${bytes} B`;
}

export async function fetchReleasePages({ useToken, maxPages = maxReleasePages() }) {
  const releases = [];
  for (let page = 1; page <= maxPages; page += 1) {
    const batch = await gh(`/repos/${REPO}/releases?per_page=${PER_PAGE}&page=${page}`, { useToken });
    if (!Array.isArray(batch)) throw new Error("GitHub releases API returned an unexpected response.");
    releases.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return releases;
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// A replaced GitHub asset gets a new identity. Cache contents are checked on
// every reuse; an interrupted download never becomes a valid cache entry.
async function cachedAsset(asset, cacheDir, fetchImpl) {
  const key = sha256(JSON.stringify([asset.id, asset.updated_at, asset.size, asset.digest, asset.browser_download_url]));
  const path = join(cacheDir, key);
  const expectedHash = asset.digest?.startsWith("sha256:") ? asset.digest.slice(7).toLowerCase() : undefined;
  try {
    const [bytes, savedHash] = await Promise.all([readFile(path), readFile(`${path}.sha256`, "utf8")]);
    const hash = sha256(bytes);
    if (bytes.length === asset.size && hash === savedHash && (!expectedHash || hash === expectedHash)) {
      return bytes;
    }
  } catch { /* Missing/incomplete cache entries are downloaded again. */ }

  const response = await fetchImpl(asset.browser_download_url, { redirect: "follow" });
  if (!response.ok) throw new Error(`Download ${asset.browser_download_url} returned ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const hash = sha256(bytes);
  if (bytes.length !== asset.size) throw new Error(`Downloaded size mismatch for ${asset.name}.`);
  if (expectedHash && hash !== expectedHash) throw new Error(`Downloaded checksum mismatch for ${asset.name}.`);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
    await writeFile(`${path}.sha256`, hash);
  } finally {
    await rm(temporary, { force: true });
  }
  return bytes;
}

const baseName = (path) => path.split("/").at(-1);

export function extractFirmwareFiles(assetName, archive) {
  const pattern = FIRMWARE_FILE_PATTERNS[assetName];
  const entries = unzipSync(archive, { filter: (file) => pattern.test(baseName(file.name)) });
  return Object.entries(entries).map(([path, bytes]) => {
    const name = baseName(path);
    return { name, language: name.match(pattern)[1], bytes };
  });
}

// Language display names, per model archive, from the release's metadata.zip.
export function readLanguageNames(archive) {
  const names = {};
  const entries = unzipSync(archive, { filter: (file) => /^Pinecil(v2)?\.json$/.test(baseName(file.name)) });
  for (const [path, bytes] of Object.entries(entries)) {
    const { contents = {} } = JSON.parse(strFromU8(bytes));
    names[baseName(path).replace(/json$/, "zip")] = Object.fromEntries(
      Object.values(contents)
        .filter((entry) => entry.language_code && entry.language_name)
        .map((entry) => [entry.language_code, entry.language_name])
    );
  }
  return names;
}

// Publish immutable asset paths first, then atomically replace the catalog.
// Failures before that single rename leave the previous catalog and all of its
// assets intact. Completed downloads remain cached for the next attempt.
export async function bundleReleases({
  releases, outputDir = publicDir, cacheDir = join(repoRoot, ".cache", "firmware-assets"),
  budgetBytes = releaseBundleBudgetBytes(), fetchImpl = fetch, logger = console
}) {
  if (!releases.length) throw new Error("No releases selected for bundling.");
  const root = join(outputDir, "firmware");
  const bundle = `bundle-${randomUUID()}`;
  const destination = join(root, bundle);
  const temporaryCatalog = join(outputDir, `releases.${bundle}.tmp`);
  await mkdir(destination, { recursive: true });
  await mkdir(cacheDir, { recursive: true });
  const catalog = { generatedAt: new Date().toISOString(), releases: [] };
  let totalBytes = 0;
  let published = false;
  try {
    for (const [index, release] of releases.entries()) {
      const safeTag = `${index}-${release.tag_name.replace(/[^A-Za-z0-9._-]/g, "_")}`;
      const downloads = [];
      for (const asset of expectedBundleAssets(release)) {
        logger.log(`[bundle-releases]   ${release.tag_name}/${asset.name}`);
        downloads.push({ asset, bytes: await cachedAsset(asset, cacheDir, fetchImpl) });
      }
      const metadata = downloads.find(({ asset }) => asset.name === "metadata.zip");
      const languageNames = metadata ? readLanguageNames(metadata.bytes) : {};
      const assets = [];
      for (const { asset, bytes } of downloads) {
        if (asset === metadata?.asset) continue;
        const files = [];
        for (const file of extractFirmwareFiles(asset.name, bytes)) {
          totalBytes += file.bytes.length;
          if (totalBytes > budgetBytes) throw new Error("Extracted firmware exceeds the release asset budget.");
          await mkdir(join(destination, safeTag), { recursive: true });
          await writeFile(join(destination, safeTag, file.name), file.bytes);
          files.push({ name: file.name, language: file.language,
            language_name: languageNames[asset.name]?.[file.language], size: file.bytes.length,
            sha256: sha256(file.bytes), url: `firmware/${bundle}/${safeTag}/${file.name}` });
        }
        // Very old releases can have a different layout. Leave those out, but
        // treat it as a failure for the newest one: the format must have changed.
        if (!files.length) {
          const message = `No flashable files found in ${release.tag_name}/${asset.name}`;
          if (index === 0) throw new Error(`${message}.`);
          logger.warn(`[bundle-releases] ${message}; skipping it.`);
          continue;
        }
        assets.push({ id: asset.id, name: asset.name, size: asset.size,
          browser_download_url: asset.browser_download_url, files });
      }
      if (!assets.length) continue;
      catalog.releases.push({ tag_name: release.tag_name, name: release.name ?? release.tag_name,
        prerelease: Boolean(release.prerelease), draft: false, published_at: release.published_at,
        html_url: release.html_url, assets });
    }
    await writeFile(temporaryCatalog, JSON.stringify(catalog));
    await rename(temporaryCatalog, join(outputDir, "releases.json"));
    published = true;
    // Remove obsolete bundles only after the new catalog is usable. This also
    // clears orphaned directories left by a killed previous build.
    for (const entry of await readdir(root)) {
      if (entry !== bundle) await rm(join(root, entry), { recursive: true, force: true });
    }
    logger.log(`[bundle-releases] Wrote ${catalog.releases.length} releases (${formatBytes(totalBytes)}).`);
    return catalog;
  } finally {
    await rm(temporaryCatalog, { force: true });
    if (!published) await rm(destination, { recursive: true, force: true });
  }
}

export async function rehashExistingCatalog({ logger = console } = {}) {
  if (!existsSync(catalogPath)) {
    throw new Error(`Existing release catalog not found at ${catalogPath}.`);
  }

  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  if (!Array.isArray(catalog.releases)) {
    throw new Error("Existing release catalog has an invalid releases array.");
  }

  let assetCount = 0;
  let totalBytes = 0;
  const firmwareRoot = resolve(firmwareDir) + sep;
  for (const release of catalog.releases) {
    for (const file of (release.assets ?? []).flatMap((asset) => asset.files ?? [])) {
      const relativeUrl = String(file.url ?? "").replace(/^\/+/, "");
      const filePath = resolve(publicDir, relativeUrl);
      if (!filePath.startsWith(firmwareRoot)) {
        throw new Error(`Catalog file path is outside public/firmware: ${relativeUrl || "(missing)"}.`);
      }
      const bytes = await readFile(filePath);
      file.size = bytes.length;
      file.sha256 = sha256(bytes);
      assetCount += 1;
      totalBytes += bytes.length;
    }
  }

  catalog.generatedAt = new Date().toISOString();
  await writeFile(catalogPath, JSON.stringify(catalog));
  logger.log(
    `[bundle-releases] Rehashed ${assetCount} existing files in ${catalogPath} (${formatBytes(totalBytes)}).`
  );
  return { assetCount, totalBytes, catalogPath };
}

export function pickReleases(releases, { budgetBytes = releaseBundleBudgetBytes() } = {}) {
  const picked = [];
  let selectedBytes = 0;
  const selectable = releases
    .filter((release) => !release.draft && hasExpectedFirmwareAsset(release))
    .sort((a, b) => releaseTimestamp(b) - releaseTimestamp(a));
  const stable = selectable.filter((release) => !release.prerelease);
  const prerelease = selectable.filter((release) => release.prerelease);

  const addNewestUntilFull = (candidates) => {
    for (const release of candidates) {
      const releaseBytes = expectedBundleSize(release);
      if (releaseBytes <= 0) continue;
      if (releaseBytes > budgetBytes || selectedBytes + releaseBytes > budgetBytes) break;

      picked.push(release);
      selectedBytes += releaseBytes;
    }
  };

  addNewestUntilFull(stable);
  addNewestUntilFull(prerelease);

  return picked;
}

export async function loadSelectableReleases({ logger = console, budgetBytes = releaseBundleBudgetBytes(), maxPages } = {}) {
  let all = await fetchReleasePages({ useToken: true, maxPages });
  let picked = pickReleases(all, { budgetBytes });
  if (!picked.length && process.env.GITHUB_TOKEN) {
    logger.warn("[bundle-releases] Authenticated release lookup found no selectable public releases; retrying without GITHUB_TOKEN.");
    all = await fetchReleasePages({ useToken: false, maxPages });
    picked = pickReleases(all, { budgetBytes });
  }
  return picked;
}

async function main() {
  if (process.env.BUNDLE_RELEASES === "skip") {
    console.log("[bundle-releases] BUNDLE_RELEASES=skip — leaving public/firmware untouched.");
    return;
  }

  console.log(`[bundle-releases] Fetching ${REPO} releases…`);
  const budgetBytes = releaseBundleBudgetBytes();
  console.log(`[bundle-releases] Release asset budget: ${formatBytes(budgetBytes)}.`);
  const picked = await loadSelectableReleases({ budgetBytes });
  if (!picked.length) throw new Error("No releases matched the stable/prerelease filter.");

  await bundleReleases({ releases: picked, budgetBytes });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const task = process.argv.includes("--rehash-existing") ? rehashExistingCatalog() : main();
  task.catch((err) => {
    console.error("[bundle-releases] Failed:", err);
    process.exit(1);
  });
}
