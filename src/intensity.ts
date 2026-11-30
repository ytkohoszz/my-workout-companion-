import type { App } from "obsidian";
import type { ProgramStore } from "./program-store";
import {
  HydratedWorkoutSession,
  WORKOUT_DIFFICULTY_LABELS,
  WorkoutDifficultyLevel,
  WorkoutIntensityAnalysis,
  WorkoutSessionSummary,
} from "./types";
import { getExerciseMeta, parseSetsFromContent } from "./scanner";

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function pluralRecordsRu(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return `${n} рекорд`;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) {
    return `${n} рекорда`;
  }
  return `${n} рекордов`;
}

function scoreToDifficultyLevel(score: number): WorkoutDifficultyLevel {
  if (score < 28) return 1;
  if (score < 45) return 2;
  if (score < 65) return 3;
  if (score < 82) return 4;
  return 5;
}

interface ExerciseWeightAgg {
  best: number;
  total: number;
}

interface ExerciseSessionSnapshot {
  maxWeight: number;
  byWeight: Map<number, ExerciseWeightAgg>;
}

export async function analyzeWorkoutIntensity(
  app: App,
  session: HydratedWorkoutSession,
  allSessions: WorkoutSessionSummary[],
  durationMin: number,
  store?: ProgramStore
): Promise<WorkoutIntensityAnalysis> {
  const totalSets = session.loggedSets.length;
  const safeDuration = Math.max(1, Math.round(durationMin || 60));
  const densitySetsPerMin = totalSets / safeDuration;

  if (totalSets === 0) {
    return {
      suggestedLevel: 1,
      suggestedLabel: WORKOUT_DIFFICULTY_LABELS[1],
      score: 15,
      durationMin: safeDuration,
      totalSets: 0,
      avgHistoricalSets: null,
      densitySetsPerMin: 0,
      avgHistoricalDensity: null,
      comparedExercises: 0,
      progressedExercises: 0,
      regressedExercises: 0,
      records: [],
      reasons: ["Подходы ещё не записаны"],
    };
  }

  // Только строго более ранние сессии (allSessions уже отсортированы от новых к старым)
  const priorSessions = allSessions.filter(
    (s) =>
      s.path !== session.path &&
      (!session.dateISO || !s.dateISO || s.dateISO < session.dateISO)
  );

  const histSetCounts: number[] = [];
  const histDensities: number[] = [];
  const allTimeBestByKey = new Map<string, number>();
  const latestByExercise = new Map<string, ExerciseSessionSnapshot>();

  for (const prev of priorSessions) {
    let content = "";
    try {
      content = await app.vault.cachedRead(prev.file);
    } catch {
      continue;
    }
    const sets = parseSetsFromContent(content);
    if (sets.length === 0) continue;

    if (histSetCounts.length < 8) {
      histSetCounts.push(sets.length);
      if (prev.durationMin && prev.durationMin >= 10) {
        histDensities.push(sets.length / prev.durationMin);
      }
    }

    const perExInSession = new Map<string, ExerciseSessionSnapshot>();
    for (const s of sets) {
      const prKey = JSON.stringify([s.name, s.variant, s.weight]);
      const prevBest = allTimeBestByKey.get(prKey) ?? 0;
      if (s.reps > prevBest) {
        allTimeBestByKey.set(prKey, s.reps);
      }

      const exKey = JSON.stringify([s.name, s.variant]);
      if (!latestByExercise.has(exKey)) {
        let snap = perExInSession.get(exKey);
        if (!snap) {
          snap = { maxWeight: s.weight, byWeight: new Map() };
          perExInSession.set(exKey, snap);
        }
        if (s.weight > snap.maxWeight) snap.maxWeight = s.weight;
        const wAgg = snap.byWeight.get(s.weight) ?? { best: 0, total: 0 };
        wAgg.best = Math.max(wAgg.best, s.reps);
        wAgg.total += s.reps;
        snap.byWeight.set(s.weight, wAgg);
      }
    }

    for (const [exKey, snap] of perExInSession.entries()) {
      if (!latestByExercise.has(exKey)) {
        latestByExercise.set(exKey, snap);
      }
    }
  }

  // Группировка текущей сессии
  const curByPrKey = new Map<
    string,
    { name: string; variant: string; weight: number; best: number }
  >();
  const curByExKey = new Map<string, ExerciseSessionSnapshot>();

  for (const s of session.loggedSets) {
    const prKey = JSON.stringify([s.name, s.variant, s.weight]);
    const existingPr = curByPrKey.get(prKey);
    if (!existingPr || s.reps > existingPr.best) {
      curByPrKey.set(prKey, {
        name: s.name,
        variant: s.variant,
        weight: s.weight,
        best: s.reps,
      });
    }

    const exKey = JSON.stringify([s.name, s.variant]);
    let snap = curByExKey.get(exKey);
    if (!snap) {
      snap = { maxWeight: s.weight, byWeight: new Map() };
      curByExKey.set(exKey, snap);
    }
    if (s.weight > snap.maxWeight) snap.maxWeight = s.weight;
    const wAgg = snap.byWeight.get(s.weight) ?? { best: 0, total: 0 };
    wAgg.best = Math.max(wAgg.best, s.reps);
    wAgg.total += s.reps;
    snap.byWeight.set(s.weight, wAgg);
  }

  // 1. Рекорды
  const records: string[] = [];
  for (const [prKey, cur] of curByPrKey.entries()) {
    const prevAllTime = allTimeBestByKey.get(prKey) ?? 0;
    if (prevAllTime > 0 && cur.best > prevAllTime) {
      const meta = getExerciseMeta(cur.name, store);
      if (meta.field === "секунды" || !meta.trackRecords) continue;
      const varPart =
        cur.variant && cur.variant !== "Основной" ? ` (${cur.variant})` : "";
      const wPart = cur.weight > 0 ? ` (+${cur.weight} кг)` : "";
      records.push(`${cur.name}${varPart}${wPart}: ${cur.best} ${meta.unit}`);
    }
  }

  // 2. Прогрессия относительно предыдущего выполнения каждого упражнения
  let comparedExercises = 0;
  let progressedExercises = 0;
  let regressedExercises = 0;

  for (const [exKey, curSnap] of curByExKey.entries()) {
    const prevSnap = latestByExercise.get(exKey);
    if (!prevSnap) continue;
    comparedExercises += 1;

    let hasMatchedWeight = false;
    let matchedProgressed = false;
    let matchedRegressed = false;

    for (const [w, curAgg] of curSnap.byWeight.entries()) {
      const prevAgg = prevSnap.byWeight.get(w);
      if (!prevAgg) continue;
      hasMatchedWeight = true;
      if (
        curAgg.best > prevAgg.best ||
        (curAgg.best >= prevAgg.best && curAgg.total >= prevAgg.total * 1.05)
      ) {
        matchedProgressed = true;
      } else if (
        curAgg.best < prevAgg.best &&
        curAgg.total <= prevAgg.total * 0.9
      ) {
        matchedRegressed = true;
      }
    }

    if (hasMatchedWeight) {
      if (matchedProgressed) progressedExercises += 1;
      else if (matchedRegressed) regressedExercises += 1;
    } else if (curSnap.maxWeight > prevSnap.maxWeight) {
      progressedExercises += 1;
    }
  }

  // 3. Базовые исторические ориентиры
  const avgHistoricalSets =
    histSetCounts.length >= 2
      ? histSetCounts.reduce((a, b) => a + b, 0) / histSetCounts.length
      : null;
  const avgHistoricalDensity =
    histDensities.length >= 2
      ? histDensities.reduce((a, b) => a + b, 0) / histDensities.length
      : null;

  // 4. Композитный индекс (50 = нормальная рабочая тренировка)
  let score = 50;

  const setsBaseline = avgHistoricalSets ?? 16;
  const volRatio = totalSets / Math.max(1, setsBaseline);
  score += clamp((volRatio - 1) * 40, -24, 24);

  if (comparedExercises > 0) {
    const progBalance =
      (progressedExercises - regressedExercises) / comparedExercises;
    score += progBalance * 14;
  }

  score += Math.min(16, records.length * 8);

  if (safeDuration >= 10 && totalSets >= 4) {
    const densBaseline = avgHistoricalDensity ?? 0.3;
    const densRatio = densitySetsPerMin / Math.max(0.05, densBaseline);
    score += clamp((densRatio - 1) * 20, -10, 8);
  }

  if (safeDuration >= 75 && totalSets >= 14) {
    score += 4;
  }

  if (totalSets <= 6 && records.length === 0) {
    score = Math.min(score, 40);
  }

  const finalScore = Math.round(clamp(score, 0, 100));
  const suggestedLevel = scoreToDifficultyLevel(finalScore);

  // Короткие пояснения для интерфейса
  const reasons: string[] = [];
  if (avgHistoricalSets !== null) {
    reasons.push(
      `${totalSets} подх. (обычно ~${Math.round(avgHistoricalSets)})`
    );
  } else {
    reasons.push(`${totalSets} подх.`);
  }

  if (records.length > 0) {
    reasons.push(pluralRecordsRu(records.length));
  }

  if (comparedExercises > 0) {
    if (progressedExercises > 0) {
      reasons.push(`прогресс в ${progressedExercises} из ${comparedExercises} упр.`);
    } else if (regressedExercises > 0) {
      reasons.push(`спад в ${regressedExercises} из ${comparedExercises} упр.`);
    } else {
      reasons.push(`уровень прошлого раза (${comparedExercises} упр.)`);
    }
  }

  if (avgHistoricalDensity !== null && safeDuration >= 10) {
    const rel = densitySetsPerMin / avgHistoricalDensity;
    if (rel >= 1.15) {
      reasons.push(`высокая плотность (${densitySetsPerMin.toFixed(2)} подх./мин)`);
    } else if (rel <= 0.85) {
      reasons.push(`спокойный темп (${densitySetsPerMin.toFixed(2)} подх./мин)`);
    }
  }

  return {
    suggestedLevel,
    suggestedLabel: WORKOUT_DIFFICULTY_LABELS[suggestedLevel],
    score: finalScore,
    durationMin: safeDuration,
    totalSets,
    avgHistoricalSets,
    densitySetsPerMin,
    avgHistoricalDensity,
    comparedExercises,
    progressedExercises,
    regressedExercises,
    records,
    reasons,
  };
}