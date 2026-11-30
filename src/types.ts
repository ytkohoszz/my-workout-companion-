import type { TFile } from "obsidian";

export const WORKOUT_KEYS = {
  type: "тип",
  date: "дата",
  start: "начало",
  title: "название_тренировки",
  programDay: "день_программы",
  durationMin: "длительность_мин",
  difficulty: "сложность_тренировки",
  difficultyLabel: "сложность_метка",
  totalSets: "подходов_всего",
  recordsCount: "рекордов_за_тренировку",
  diaryWorkoutFlag: "тренировка",
  diaryDurationMin: "тренировка_мин",
  diaryTotalSets: "подходов_тренировки",
  diaryRecordFlag: "рекорд_тренировки",
  diaryRecordsList: "рекорды_упражнений",
} as const;

export type WorkoutDifficultyLevel = 1 | 2 | 3 | 4 | 5;

export const WORKOUT_DIFFICULTY_LABELS: Record<WorkoutDifficultyLevel, string> = {
  1: "Восстановительная",
  2: "Лёгкая",
  3: "Рабочая",
  4: "Тяжёлая",
  5: "Предельная",
};

export const WORKOUT_TYPE_VALUE = "Тренировка";
export const MANUAL_HABITS_PREFIX = "dh_today_manual_habits_v1:";

export const DAYS_SHORT: readonly string[] = [
  "Пн",
  "Вт",
  "Ср",
  "Чт",
  "Пт",
  "Сб",
  "Вс",
];

export const DAYS_FULL: readonly string[] = [
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье",
];

export const REST_PRESETS: readonly number[] = [60, 120, 150, 180];

export type ExerciseFieldKind = "повторы" | "секунды";

export const MUSCLE_GROUPS = [
  "Спина",
  "Грудь",
  "Плечи",
  "Бицепс",
  "Трицепс",
  "Хват",
  "Кор",
  "Ноги",
] as const;

export type MuscleGroup = (typeof MUSCLE_GROUPS)[number];

export interface ExerciseCatalogItem {
  name: string;
  unit: "повт." | "с";
  field: ExerciseFieldKind;
  useWeight?: boolean;
  trackRecords?: boolean;
  defaultWeight?: number;
  defaultSets?: number;
  defaultTarget?: string;
  defaultRest?: number;
  isQuickBase?: boolean;
  isCustom?: boolean;
  primaryMuscles?: MuscleGroup[];
  secondaryMuscles?: MuscleGroup[];
}

export interface PlannedExerciseItem {
  id: string;
  name: string;
  variant?: string;
  weight: number;
  sets: number;
  target: string;
  rest: number;
}

export interface ProgramStoreData {
  version: number;
  catalog: ExerciseCatalogItem[];
}

/**
 * Базовый каталог упражнений. Первые 6 с `isQuickBase: true` выводятся как быстрые кнопки
 * добавления в список сегодняшней тренировки, остальные также доступны в каталоге и для совместимости с health.js.
 */
export const EXERCISES_CATALOG: readonly ExerciseCatalogItem[] = [
  {
    name: "Выходы силой",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultWeight: 0,
    defaultSets: 4,
    defaultTarget: "MAX",
    defaultRest: 150,
    isQuickBase: true,
    primaryMuscles: ["Спина", "Грудь", "Трицепс"],
    secondaryMuscles: ["Плечи", "Хват"],
  },
  {
    name: "Подтягивания",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultWeight: 16,
    defaultSets: 4,
    defaultTarget: "MAX",
    defaultRest: 180,
    isQuickBase: true,
    primaryMuscles: ["Спина"],
    secondaryMuscles: ["Бицепс", "Хват"],
  },
  {
    name: "Брусья",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultWeight: 16,
    defaultSets: 4,
    defaultTarget: "MAX",
    defaultRest: 180,
    isQuickBase: true,
    primaryMuscles: ["Грудь", "Трицепс"],
    secondaryMuscles: ["Плечи"],
  },
  {
    name: "Брусья на кольцах",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultWeight: 0,
    defaultSets: 4,
    defaultTarget: "MAX",
    defaultRest: 150,
    isQuickBase: true,
    primaryMuscles: ["Грудь", "Трицепс"],
    secondaryMuscles: ["Плечи", "Кор"],
  },
  {
    name: "Приседания",
    unit: "повт.",
    field: "повторы",
    trackRecords: false,
    defaultWeight: 16,
    defaultSets: 4,
    defaultTarget: "12–15",
    defaultRest: 150,
    isQuickBase: true,
    primaryMuscles: ["Ноги"],
    secondaryMuscles: ["Кор"],
  },
  {
    name: "Выпады",
    unit: "повт.",
    field: "повторы",
    trackRecords: false,
    defaultWeight: 36,
    defaultSets: 4,
    defaultTarget: "10–12",
    defaultRest: 120,
    isQuickBase: true,
    primaryMuscles: ["Ноги"],
    secondaryMuscles: ["Кор"],
  },
  {
    name: "Высокие подтягивания",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Спина"],
    secondaryMuscles: ["Бицепс", "Хват", "Плечи"],
  },
  {
    name: "Жим на брусьях",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Грудь", "Трицепс"],
    secondaryMuscles: ["Плечи"],
  },
  {
    name: "Жим на кольцах",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Грудь", "Трицепс"],
    secondaryMuscles: ["Плечи", "Кор"],
  },
  {
    name: "Подтягивания на кольцах",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Спина"],
    secondaryMuscles: ["Бицепс", "Хват"],
  },
  {
    name: "Подводящие к выходу на кольцах",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Спина", "Хват"],
    secondaryMuscles: ["Бицепс", "Грудь", "Трицепс"],
  },
  {
    name: "Отжимания на кольцах",
    unit: "повт.",
    field: "повторы",
    trackRecords: true,
    defaultRest: 150,
    primaryMuscles: ["Грудь"],
    secondaryMuscles: ["Трицепс", "Плечи", "Кор"],
  },
  {
    name: "Отжимания от пола",
    unit: "повт.",
    field: "повторы",
    trackRecords: false,
    defaultRest: 120,
    primaryMuscles: ["Грудь"],
    secondaryMuscles: ["Трицепс", "Плечи", "Кор"],
  },
  {
    name: "Подъёмы на носки",
    unit: "повт.",
    field: "повторы",
    defaultTarget: "15–20",
    defaultRest: 75,
    primaryMuscles: [],
    secondaryMuscles: ["Ноги"],
  },
  {
    name: "Вис на турнике",
    unit: "с",
    field: "секунды",
    useWeight: false,
    defaultRest: 120,
    primaryMuscles: ["Хват"],
    secondaryMuscles: ["Спина", "Плечи"],
  },
  {
    name: "Передний вис",
    unit: "с",
    field: "секунды",
    useWeight: false,
    defaultRest: 120,
    primaryMuscles: ["Спина", "Кор"],
    secondaryMuscles: ["Хват", "Плечи"],
  },
  {
    name: "Уголок на турнике",
    unit: "с",
    field: "секунды",
    useWeight: false,
    defaultRest: 120,
    primaryMuscles: ["Кор"],
    secondaryMuscles: ["Хват", "Плечи"],
  },
  {
    name: "Уголок на паралетсах",
    unit: "с",
    field: "секунды",
    useWeight: false,
    defaultRest: 120,
    primaryMuscles: ["Кор"],
    secondaryMuscles: ["Трицепс", "Плечи"],
  },
];

export function makePlanItemId(): string {
  return (
    "ex_" +
    Date.now().toString(36) +
    "_" +
    Math.random().toString(36).slice(2, 7)
  );
}

export function cloneDefaultCatalog(): ExerciseCatalogItem[] {
  return EXERCISES_CATALOG.map((e) => ({
    ...e,
    primaryMuscles: e.primaryMuscles ? [...e.primaryMuscles] : [],
    secondaryMuscles: e.secondaryMuscles ? [...e.secondaryMuscles] : [],
  }));
}

export interface LoggedWorkoutSet {
  lineIndex: number;
  name: string;
  field: ExerciseFieldKind;
  reps: number;
  weight: number;
  variant: string;
}

export interface WorkoutSessionSummary {
  file: TFile;
  path: string;
  dateISO: string;
  programDay: number | null;
  durationMin: number | null;
  difficulty: WorkoutDifficultyLevel | null;
  difficultyLabel: string;
  startStr: string;
  title: string;
}

export interface WorkoutIntensityAnalysis {
  suggestedLevel: WorkoutDifficultyLevel;
  suggestedLabel: string;
  score: number;
  durationMin: number;
  totalSets: number;
  avgHistoricalSets: number | null;
  densitySetsPerMin: number;
  avgHistoricalDensity: number | null;
  comparedExercises: number;
  progressedExercises: number;
  regressedExercises: number;
  records: string[];
  reasons: string[];
}

export interface HydratedWorkoutSession extends WorkoutSessionSummary {
  loggedSets: LoggedWorkoutSet[];
}

export interface ExerciseRecordEntry {
  key: string;
  name: string;
  variant: string;
  weight: number;
  unit: "повт." | "с";
  allTimeBest: number;
  latestBest: number;
  previousBest: number | null;
  latestDateISO: string;
  latestSessionPath: string;
}

export interface ActiveRestTimerState {
  sessionPath: string;
  startAt: number;
  endAt: number;
  durationSec: number;
  notifiedEndAt: number;
}

export interface SessionDraftState {
  selectedPlanItemId: string;
  selectedExName: string;
  selectedVariant?: string;
  customWeight: number;
  draftReps: number;
  restDurationSec: number;
  plannedExercises: PlannedExerciseItem[];
}

export interface WorkoutPluginSettings {
  workoutsFolder: string;
  diaryFolder: string;
  soundEnabled: boolean;
  timer: ActiveRestTimerState;
  draftBySession: Record<string, SessionDraftState>;
}

export const DEFAULT_SETTINGS: WorkoutPluginSettings = {
  workoutsFolder: "Знания",
  diaryFolder: "Ежедневник",
  soundEnabled: true,
  timer: {
    sessionPath: "",
    startAt: 0,
    endAt: 0,
    durationSec: 120,
    notifiedEndAt: 0,
  },
  draftBySession: {},
};
