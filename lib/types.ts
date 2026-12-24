export type PinecilModel = "v1" | "v2";
export type InstallKind = "firmware" | "bootLogo";
export type TransportKind = "webusb-dfu" | "webserial-blisp" | "webbluetooth-ble" | "demo";
export type ReleaseChannel = "stable" | "prerelease";
export type FlashPhase = "connect" | "detect" | "select" | "validate" | "flash" | "verify" | "done" | "fail";

export interface FirmwareRelease {
  tag: string;
  name: string;
  channel: ReleaseChannel;
  publishedAt: string;
  htmlUrl: string;
  assets: FirmwareAsset[];
}

export interface FirmwareFile {
  language: string;
  languageName?: string;
  size: number;
  sha256: string;
  url: string;
}

export interface FirmwareAsset {
  assetId: number;
  fileName: string;
  model: PinecilModel;
  // One flashable file per language. Empty when the releases came straight from
  // GitHub, whose downloads a browser is not allowed to fetch.
  files: FirmwareFile[];
}

export interface LanguageOption {
  code: string;
  name: string;
}

export interface FlashTarget {
  model: PinecilModel;
  transport: TransportKind;
  label: string;
  portName?: string;
  serial?: string;
  bootloader?: string;
  // Boot ROM version reported by the chip during connect, formatted as a
  // dotted string (e.g. "1.0.0.0"). For Pinecil V2 this is the BL70x ROM
  // version, not the IronOS firmware version — IronOS is not running while
  // the chip is in bootloader mode.
  bootRomVersion?: string;
  // IronOS version string read from flash via the eflash_loader (e.g. "v2.23").
  // Lets the user compare the version they're about to flash against the one
  // currently installed. Undefined if the read has not run, failed, or found no
  // recognizable version string.
  installedFirmwareVersion?: string;
  connectedAt: string;
}

export interface FlashInput {
  model: PinecilModel;
  kind: InstallKind;
  fileName: string;
  bytes: Uint8Array;
  releaseTag?: string;
  language?: string;
  sha256?: string;
}

export interface FlashProgress {
  phase: FlashPhase;
  message: string;
  current: number;
  total: number;
  level?: "info" | "warn" | "error" | "success";
  log?: boolean;
  trace?: boolean;
}

export interface FlashResult {
  ok: boolean;
  message: string;
  installedFirmwareVersion?: string;
  verifySummary?: string;
}

export interface FlasherBackend {
  connect(): Promise<FlashTarget>;
  readInstalledFirmwareVersion?(onProgress: (event: FlashProgress) => void): Promise<{ version?: string; bytesScanned: number; bootRomVersion?: string }>;
  flash(input: FlashInput, onProgress: (event: FlashProgress) => void): Promise<FlashResult>;
  close(): Promise<void>;
}

export interface LogoGenerationInput {
  model: PinecilModel;
  image?: File;
  imagePan?: LogoPanOffset;
  threshold: number;
  invert: boolean;
  erase?: boolean;
  animationMode: "static" | "animated";
}

export interface LogoPanOffset {
  x: number;
  y: number;
  zoom?: number;
}

export interface GeneratedLogo {
  fileName: string;
  bytes: Uint8Array;
  pixels: Uint8Array;
  width: number;
  height: number;
  previewUrl: string;
  formatNote: string;
  isErase: boolean;
}

export interface BleSettingOption {
  value: number;
  label: string;
}

export interface BleSetting {
  id: number;
  name: string;
  value: number | undefined;
  readError?: string;
  writable: boolean;
  min?: number;
  max?: number;
  description?: string;
  unit?: string;
  options?: BleSettingOption[];
}

export interface BleSnapshot {
  deviceName: string;
  buildId?: string;
  serial?: string;
  uniqueId?: string;
  readOnly: boolean;
  accessUnknown?: boolean;
  telemetry: Record<string, number>;
  settings: BleSetting[];
}

export interface BleSettingDraft extends BleSetting {
  originalValue: number | undefined;
  draftValue: number | undefined;
  dirty: boolean;
}
