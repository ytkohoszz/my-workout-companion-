import { App, Notice, normalizePath } from "obsidian";
import {
  ExerciseCatalogItem,
  MUSCLE_GROUPS,
  MuscleGroup,
  ProgramStoreData,
  cloneDefaultCatalog,
} from "./types";

import { stripParens } from "./scanner";

const MUSCLE_SET = new Set<string>(MUSCLE_GROUPS);

function sanitizeMuscleList(raw: unknown): MuscleGroup[] {
  if (!Array.isArray(raw)) return [];
  const out: MuscleGroup[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string") continue;
    const clean = v.trim();
    if (MUSCLE_SET.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean as MuscleGroup);
    }
  }
  return out;
}

function sanitizeCatalog(
  raw: unknown,
  includeMissingDefaults = true
): ExerciseCatalogItem[] {
  const defaults = cloneDefaultCatalog();
  if (!Array.isArray(raw)) return defaults;

  const out: ExerciseCatalogItem[] = [];
  const seen = new Set<string>();
  const defaultMap = new Map(
    defaults.map((d) => [d.name.toLowerCase(), d])
  );

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const c = item as Partial<ExerciseCatalogItem>;
    const name = typeof c.name === "string" ? c.name.trim() : "";
    if (!name) continue;
    const low = name.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);

    const defMatch = defaultMap.get(low);
    const isSec = c.field === "секунды" || c.unit === "с";
    const primaryMuscles =
      c.primaryMuscles !== undefined
        ? sanitizeMuscleList(c.primaryMuscles)
        : [...(defMatch?.primaryMuscles ?? [])];
    const primarySet = new Set<MuscleGroup>(primaryMuscles);
    const secondaryRaw =
      c.secondaryMuscles !== undefined
        ? sanitizeMuscleList(c.secondaryMuscles)
        : [...(defMatch?.secondaryMuscles ?? [])];
    const secondaryMuscles = secondaryRaw.filter((m) => !primarySet.has(m));

    out.push({
      name,
      field: isSec ? "секунды" : "повторы",
      unit: isSec ? "с" : "повт.",
      useWeight:
        typeof c.useWeight === "boolean"
          ? c.useWeight
          : defMatch?.useWeight ?? !isSec,
      trackRecords: isSec
        ? false
        : typeof c.trackRecords === "boolean"
          ? c.trackRecords
          : Boolean(defMatch?.trackRecords),
      defaultWeight:
        typeof c.defaultWeight === "number"
          ? c.defaultWeight
          : defMatch?.defaultWeight ?? 0,
      defaultSets:
        typeof c.defaultSets === "number"
          ? c.defaultSets
          : defMatch?.defaultSets ?? 4,
      defaultTarget:
        typeof c.defaultTarget === "string" && c.defaultTarget.trim()
          ? c.defaultTarget.trim()
          : defMatch?.defaultTarget ?? "MAX",
      defaultRest:
        typeof c.defaultRest === "number"
          ? c.defaultRest
          : defMatch?.defaultRest ?? 120,
      isQuickBase:
        typeof c.isQuickBase === "boolean"
          ? c.isQuickBase
          : Boolean(defMatch?.isQuickBase || c.isCustom),
      isCustom: Boolean(c.isCustom),
      primaryMuscles,
      secondaryMuscles,
    });
  }

  if (includeMissingDefaults) {
    for (const def of defaults) {
      if (!seen.has(def.name.toLowerCase())) {
        seen.add(def.name.toLowerCase());
        out.push({
          ...def,
          primaryMuscles: [...(def.primaryMuscles ?? [])],
          secondaryMuscles: [...(def.secondaryMuscles ?? [])],
        });
      }
    }
  }

  return out;
}

export class ProgramStore {
  private app: App;
  private filePath: string;
  private data: ProgramStoreData;
  private saveTimer: number | null = null;

  constructor(app: App, pluginDir: string) {
    this.app = app;
    this.filePath = normalizePath(`${pluginDir}/program.json`);
    this.data = {
      version: 5,
      catalog: cloneDefaultCatalog(),
    };
  }

  async load(legacySettingsRaw?: unknown): Promise<void> {
    const adapter = this.app.vault.adapter;
    let loadedFromDisk = false;
    let corrupted = false;

    try {
      if (await adapter.exists(this.filePath)) {
        const rawText = await adapter.read(this.filePath);
        let parsed: Record<string, unknown> | null = null;
        try {
          parsed = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          corrupted = true;
          try {
            await adapter.write(`${this.filePath}.bak`, rawText);
          } catch {
            // не удалось сохранить копию
          }
        }
        if (parsed && typeof parsed === "object") {
          const prevVersion =
            typeof parsed.version === "number" ? parsed.version : 0;
          const catalog = sanitizeCatalog(parsed.catalog, prevVersion < 4);
          if (prevVersion < 5) {
            const calves = catalog.find(
              (c) => c.name.toLowerCase() === "подъёмы на носки"
            );
            if (
              calves &&
              calves.primaryMuscles?.length === 1 &&
              calves.primaryMuscles[0] === "Ноги" &&
              (calves.secondaryMuscles?.length ?? 0) === 0
            ) {
              calves.primaryMuscles = [];
              calves.secondaryMuscles = ["Ноги"];
            }
          }
          this.data = {
            version: 5,
            catalog,
          };
          loadedFromDisk = true;
          if (prevVersion < 5) {
            await this.saveNow();
          }
        }
      }
    } catch {
      loadedFromDisk = false;
    }

    if (corrupted) {
      new Notice(
        "Не удалось прочитать program.json. Копия сохранена в program.json.bak"
      );
    }

    if (
      !loadedFromDisk &&
      legacySettingsRaw &&
      typeof legacySettingsRaw === "object"
    ) {
      const leg = legacySettingsRaw as Record<string, unknown>;
      this.data = {
        version: 5,
        catalog: sanitizeCatalog(leg.catalog, true),
      };
      await this.saveNow();
    } else if (!loadedFromDisk) {
      await this.saveNow();
    }
  }

  getCatalog(): readonly ExerciseCatalogItem[] {
    return this.data.catalog;
  }

  getQuickExercises(): readonly ExerciseCatalogItem[] {
    return this.data.catalog.filter((c) => c.isQuickBase || c.isCustom);
  }

  findExercise(name: string): ExerciseCatalogItem | undefined {
    const low = name.trim().toLowerCase();
    return this.data.catalog.find((c) => c.name.toLowerCase() === low);
  }

  addCustomExercise(
    name: string,
    field: "повторы" | "секунды",
    useWeight?: boolean,
    primaryMuscles?: MuscleGroup[],
    secondaryMuscles?: MuscleGroup[],
    trackRecords?: boolean
  ): ExerciseCatalogItem | null {
    const clean = stripParens(name);
    if (!clean) return null;
    const resolvedUseWeight =
      typeof useWeight === "boolean" ? useWeight : field !== "секунды";
    const resolvedTrackRecords =
      field === "секунды" ? false : Boolean(trackRecords);
    const cleanPrimary = sanitizeMuscleList(primaryMuscles);
    const primarySet = new Set<MuscleGroup>(cleanPrimary);
    const cleanSecondary = sanitizeMuscleList(secondaryMuscles).filter(
      (m) => !primarySet.has(m)
    );

    const existing = this.findExercise(clean);
    if (existing) {
      existing.isQuickBase = true;
      existing.useWeight = resolvedUseWeight;
      if (typeof trackRecords === "boolean") {
        existing.trackRecords = resolvedTrackRecords;
      }
      if (cleanPrimary.length > 0 || cleanSecondary.length > 0) {
        existing.primaryMuscles = cleanPrimary;
        existing.secondaryMuscles = cleanSecondary;
      }
      this.requestSave();
      return existing;
    }

    const item: ExerciseCatalogItem = {
      name: clean,
      field,
      unit: field === "секунды" ? "с" : "повт.",
      useWeight: resolvedUseWeight,
      trackRecords: resolvedTrackRecords,
      defaultWeight: 0,
      defaultSets: 4,
      defaultTarget: "MAX",
      defaultRest: 120,
      isQuickBase: true,
      isCustom: true,
      primaryMuscles: cleanPrimary,
      secondaryMuscles: cleanSecondary,
    };
    this.data.catalog.push(item);
    this.requestSave();
    return item;
  }

  setExerciseMuscles(
    name: string,
    primaryMuscles: MuscleGroup[],
    secondaryMuscles: MuscleGroup[]
  ): void {
    const item = this.findExercise(name);
    if (!item) return;
    const cleanPrimary = sanitizeMuscleList(primaryMuscles);
    const primarySet = new Set<MuscleGroup>(cleanPrimary);
    item.primaryMuscles = cleanPrimary;
    item.secondaryMuscles = sanitizeMuscleList(secondaryMuscles).filter(
      (m) => !primarySet.has(m)
    );
    this.requestSave();
  }

  toggleQuickButton(name: string, enabled: boolean): void {
    const item = this.findExercise(name);
    if (item) {
      item.isQuickBase = enabled;
      this.requestSave();
    }
  }

  toggleUseWeight(name: string, enabled: boolean): void {
    const item = this.findExercise(name);
    if (item) {
      item.useWeight = enabled;
      if (!enabled) item.defaultWeight = 0;
      this.requestSave();
    }
  }

  toggleTrackRecords(name: string, enabled: boolean): void {
    const item = this.findExercise(name);
    if (item) {
      item.trackRecords = item.field === "секунды" ? false : enabled;
      this.requestSave();
    }
  }

  removeExerciseFromCatalog(name: string): boolean {
    const low = name.trim().toLowerCase();
    const idx = this.data.catalog.findIndex(
      (c) => c.name.toLowerCase() === low
    );
    if (idx === -1) return false;
    this.data.catalog.splice(idx, 1);
    this.requestSave();
    return true;
  }

  resetCatalogToDefaults(): void {
    this.data.catalog = cloneDefaultCatalog();
    this.requestSave();
  }

  requestSave(): void {
    if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => {
      this.saveTimer = null;
      void this.saveNow();
    }, 200);
  }

  async saveNow(): Promise<void> {
    try {
      await this.app.vault.adapter.write(
        this.filePath,
        JSON.stringify(this.data, null, 2)
      );
    } catch {
      // игнорируем ошибки адаптера
    }
  }

  flush(): void {
    if (this.saveTimer !== null) {
      window.clearTimeout(this.saveTimer);
      this.saveTimer = null;
      void this.saveNow();
    }
  }
}
