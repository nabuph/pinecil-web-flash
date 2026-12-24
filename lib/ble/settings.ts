import type { BleSetting, BleSettingDraft, BleSettingOption } from "@/lib/types";

// Limits and value meanings come from IronOS source/Core/Src/Settings.cpp and
// settingsGUI.cpp, releases v2.21 to v2.23. IronOS silently clamps out-of-range
// writes, and accepts up to 850 as a temperature even while it is set to Celsius,
// so the app has to enforce the limits for the current unit itself.
export const SETTING = {
  solderingTemp: 0, sleepTemp: 1, sleepTime: 2, temperatureUnit: 15, boostTemp: 22, powerLimit: 24,
  oledInversion: 33, oledBrightness: 34, logoTime: 35, bluetooth: 37, usbPd: 38
} as const;

export type TemperatureUnit = "°C" | "°F";
type Limits = { min: number; max: number };

const TEMPERATURE_LIMITS: Record<number, Record<TemperatureUnit, Limits>> = {
  [SETTING.solderingTemp]: { "°C": { min: 10, max: 450 }, "°F": { min: 50, max: 850 } },
  [SETTING.sleepTemp]: { "°C": { min: 10, max: 300 }, "°F": { min: 50, max: 580 } },
  [SETTING.boostTemp]: { "°C": { min: 250, max: 450 }, "°F": { min: 480, max: 850 } }
};

export const isTemperatureSetting = (id: number) => id in TEMPERATURE_LIMITS;
export const unitFromValue = (value: number | undefined): TemperatureUnit | undefined =>
  value === 0 ? "°C" : value === 1 ? "°F" : undefined;

// Whole degrees Celsius survive a trip through Fahrenheit and back unchanged.
export function convertTemperature(id: number, value: number, from: TemperatureUnit, to: TemperatureUnit): number {
  // Zero turns boost off; it is not a temperature.
  if (from === to || (id === SETTING.boostTemp && value === 0)) return value;
  const { min, max } = TEMPERATURE_LIMITS[id][to];
  const converted = Math.round(to === "°F" ? value * 9 / 5 + 32 : (value - 32) * 5 / 9);
  return Math.min(max, Math.max(min, converted));
}

const sleepTimeOptions: BleSettingOption[] = Array.from({ length: 16 }, (_, value) => ({
  value, label: value === 0 ? "Off" : value < 6 ? `${value * 10} sec` : `${value - 5} min`
}));

type Definition = Omit<BleSetting, "value">;

function definitions(unit: TemperatureUnit, atLeast223: boolean): Definition[] {
  return [
    { id: SETTING.solderingTemp, name: "Soldering temperature", ...TEMPERATURE_LIMITS[SETTING.solderingTemp][unit], writable: true, unit, description: "Main set point used while soldering" },
    { id: SETTING.sleepTemp, name: "Sleep temperature", ...TEMPERATURE_LIMITS[SETTING.sleepTemp][unit], writable: true, unit, description: "Reduced set point while the iron is idle" },
    { id: SETTING.sleepTime, name: "Sleep timeout", min: 0, max: 15, writable: true, description: "Idle time before the iron enters sleep", options: sleepTimeOptions },
    {
      id: SETTING.temperatureUnit, name: "Temperature units", min: 0, max: 1, writable: true,
      description: "Display scale used for all temperatures. Changing it also converts the soldering, sleep and boost temperatures.",
      options: [{ value: 0, label: "°C" }, { value: 1, label: "°F" }]
    },
    { id: SETTING.powerLimit, name: "Power limit", min: 0, max: 120, writable: true, unit: "W", description: "Maximum power the iron will draw. 0 means no limit" },
    {
      id: SETTING.oledInversion, name: "OLED inversion", min: 0, max: 1, writable: true,
      description: "Swap light and dark pixels on the display",
      options: [{ value: 0, label: "Normal" }, { value: 1, label: "Inverted" }]
    },
    { id: SETTING.oledBrightness, name: "OLED brightness", min: 1, max: 101, writable: true, description: "Display brightness, from 1 (dimmest) to 101 (brightest)" },
    {
      id: SETTING.logoTime, name: "Logo duration", min: 0, max: atLeast223 ? 6 : 5, writable: true,
      description: "How long the boot logo is shown at startup",
      options: [
        { value: 0, label: "Off" },
        ...[1, 2, 3, 4].map((value) => ({ value, label: `${value} sec` })),
        { value: 5, label: atLeast223 ? "Play once and wait" : "Until button" },
        ...(atLeast223 ? [{ value: 6, label: "Loop until button" }] : [])
      ]
    },
    {
      id: SETTING.bluetooth, name: "Bluetooth mode", min: 0, max: 2, writable: false,
      description: "Bluetooth advertising mode (changed on the iron)",
      options: [{ value: 0, label: "Off" }, { value: 1, label: "Full" }, { value: 2, label: "Read-only" }]
    },
    {
      id: SETTING.usbPd, name: "USB-PD mode", min: 0, max: atLeast223 ? 2 : 1, writable: true,
      description: atLeast223
        ? "Default and Safe both allow PPS and EPR; Default also requests extra power to make up for cable losses. Off uses fixed voltages only"
        : "Allow PPS and EPR USB Power Delivery. Off uses fixed voltages only",
      options: atLeast223
        ? [{ value: 0, label: "Off" }, { value: 1, label: "Default" }, { value: 2, label: "Safe" }]
        : [{ value: 0, label: "Off" }, { value: 1, label: "On" }]
    }
  ];
}

export const BLE_SETTING_IDS = definitions("°C", false).map((definition) => definition.id);

const READ_ERROR = "Could not read this setting. Refresh to try again.";

// An unrecognised build gets the older, narrower choices, which every supported
// release accepts.
export function buildBleSettings(values: ReadonlyMap<number, number>, buildId?: string): BleSetting[] {
  const version = buildId?.match(/v?(\d+)\.(\d+)/i);
  const atLeast223 = Boolean(version && (Number(version[1]) > 2 || (Number(version[1]) === 2 && Number(version[2]) >= 23)));
  const unit = unitFromValue(values.get(SETTING.temperatureUnit));
  return definitions(unit ?? "°C", atLeast223).map((definition): BleSetting => {
    const value = values.get(definition.id);
    if (value === undefined) return { ...definition, value, writable: false, readError: READ_ERROR };
    if (isTemperatureSetting(definition.id) && !unit) {
      return { ...definition, value: undefined, writable: false, readError: "The temperature unit could not be read. Refresh to try again." };
    }
    const options = definition.options?.some((option) => option.value === value)
      ? definition.options
      : definition.options && [...definition.options, { value, label: `Current (${value})` }];
    return { ...definition, value, options };
  });
}

export function bleSettingError(setting: BleSetting, value: number | undefined): string | undefined {
  if (value === undefined || !Number.isInteger(value) || value < 0 || value > 0xffff) return `${setting.name} must be a whole number.`;
  const suffix = setting.unit ? ` ${setting.unit}` : "";
  if (setting.min !== undefined && value < setting.min) return `${setting.name} must be at least ${setting.min}${suffix}.`;
  if (setting.max !== undefined && value > setting.max) return `${setting.name} must be at most ${setting.max}${suffix}.`;
  if (setting.options && !setting.options.some((option) => option.value === value)) return `${setting.name} has an invalid option.`;
  return undefined;
}

export function validateBleSettingValue(setting: BleSetting, value: number | undefined): asserts value is number {
  if (setting.readError || setting.value === undefined) throw new Error(`${setting.name} is unavailable. Refresh settings before editing it.`);
  if (!setting.writable) throw new Error(`${setting.name} is read-only.`);
  const error = bleSettingError(setting, value);
  if (error) throw new Error(error);
}

export function makeBleDrafts(settings: BleSetting[]): BleSettingDraft[] {
  return settings.map((setting) => ({ ...setting, originalValue: setting.value, draftValue: setting.value, dirty: false }));
}

const findUnit = (drafts: BleSettingDraft[]) => drafts.find((draft) => draft.id === SETTING.temperatureUnit);

function withTemperatureUnit(drafts: BleSettingDraft[], to: TemperatureUnit): BleSettingDraft[] {
  const deviceUnit = unitFromValue(findUnit(drafts)?.originalValue);
  return drafts.map((draft) => {
    const from = draft.unit;
    if (!isTemperatureSetting(draft.id) || (from !== "°C" && from !== "°F") || from === to) return draft;
    const next = { ...draft, unit: to, ...TEMPERATURE_LIMITS[draft.id][to] };
    if (draft.draftValue === undefined || draft.originalValue === undefined || !deviceUnit) return next;
    // Going back to the iron's own unit restores its exact value unless it was edited.
    const untouched = to === deviceUnit && draft.draftValue === convertTemperature(draft.id, draft.originalValue, deviceUnit, from);
    const draftValue = untouched ? draft.originalValue : convertTemperature(draft.id, draft.draftValue, from, to);
    return { ...next, draftValue, dirty: to !== deviceUnit || draftValue !== draft.originalValue };
  });
}

// The only way a draft changes. Values the iron could not use are refused, so a
// staged batch is always valid for the unit it is staged in.
export function stageBleDraft(drafts: BleSettingDraft[], id: number, value: number): BleSettingDraft[] {
  const setting = drafts.find((draft) => draft.id === id);
  if (!setting || !setting.writable || bleSettingError(setting, value)) return drafts;
  const unit = id === SETTING.temperatureUnit ? unitFromValue(value) : undefined;
  if (unit && drafts.some((draft) => isTemperatureSetting(draft.id) && draft.value === undefined)) return drafts;
  const next = drafts.map((draft) => draft.id === id ? { ...draft, draftValue: value, dirty: value !== draft.originalValue || (isTemperatureSetting(id) && Boolean(findUnit(drafts)?.dirty)) } : draft);
  return unit ? withTemperatureUnit(next, unit) : next;
}

// Keep staged edits across a re-read. The unit may have been changed on the iron
// in the meantime, so temperatures are carried over by meaning, not by number.
export function rebaseBleDrafts(settings: BleSetting[], previous: BleSettingDraft[]): BleSettingDraft[] {
  const fresh = makeBleDrafts(settings);
  const previousUnit = findUnit(previous);
  let drafts = fresh;
  if (previousUnit?.dirty && previousUnit.draftValue !== undefined) drafts = stageBleDraft(drafts, SETTING.temperatureUnit, previousUnit.draftValue);
  for (const old of previous) {
    // After an interrupted unit change, temperatures already written in the new
    // unit are no longer dirty but still have to be kept.
    const keep = old.dirty || (isTemperatureSetting(old.id) && previousUnit?.dirty);
    if (!keep || old.id === SETTING.temperatureUnit || old.draftValue === undefined) continue;
    const now = drafts.find((draft) => draft.id === old.id);
    if (!now) continue;
    const value = isTemperatureSetting(old.id)
      ? convertTemperature(old.id, old.draftValue, old.unit as TemperatureUnit, now.unit as TemperatureUnit)
      : old.draftValue;
    drafts = stageBleDraft(drafts, old.id, value);
  }
  return drafts;
}
