import { App, Modal, Notice, setIcon } from "obsidian";
import type MyWorkoutCompanionPlugin from "./main";
import {
  ActiveRestTimerState,
  ExerciseCatalogItem,
  HydratedWorkoutSession,
  MUSCLE_GROUPS,
  MuscleGroup,
  PlannedExerciseItem,
  REST_PRESETS,
  SessionDraftState,
  WORKOUT_DIFFICULTY_LABELS,
  WORKOUT_KEYS,
  WorkoutDifficultyLevel,
  WorkoutIntensityAnalysis,
  WorkoutSessionSummary,
  makePlanItemId,
} from "./types";
import { analyzeWorkoutIntensity } from "./intensity";
import {
  PreviousExerciseReference,
  appendSetToWorkoutFile,
  buildPlanFromLoggedSets,
  collectWorkoutSessions,
  computeSessionDurationMinutes,
  createOrOpenWorkoutSessionFile,
  deleteSetFromWorkoutFile,
  findPreviousExerciseResult,
  formatDateWithWeekdayRu,
  formatDefaultSessionTitle,
  formatShortDateRu,
  getExerciseMeta,
  hydrateWorkoutSession,
  normalizeVariantName,
  syncWorkoutHabitToDiary,
  todayLocalISO,
  yesterdayLocalISO,
} from "./scanner";
import { formatSecondsMMSS } from "./timer";

export interface PresetWorkoutExercise {
  name: string;
  variant?: string;
  weight: number;
  sets: number;
  target?: string;
  rest?: number;
}

function parseTargetInitialReps(target?: string): number | null {
  if (!target) return null;
  const m = target.match(/(\d+)/);
  if (!m || !m[1]) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 7200 ? n : null;
}

function formatVariantLabel(variant?: string): string {
  const clean = normalizeVariantName(variant);
  return clean !== "Основной" ? ` (${clean})` : "";
}

export interface OpenWorkoutOptions {
  sessionPath?: string;
  presetPlan?: PresetWorkoutExercise[];
}

export class WorkoutCompanionModal extends Modal {
  private plugin: MyWorkoutCompanionPlugin;
  private options: OpenWorkoutOptions;
  private closed = false;
  private presetApplied = false;
  private pinnedSessionPath: string | null = null;
  private shouldSyncRepsFromRef = false;
  private cleanups: Array<() => void> = [];

  private allSessions: WorkoutSessionSummary[] = [];
  private activeSession: HydratedWorkoutSession | null = null;
  private prevRef: PreviousExerciseReference | null = null;
  private renderToken = 0;

  private isBuilderExpanded = false;
  private isNewExerciseFormOpen = false;
  private newExNameDraft = "";
  private newExFieldDraft: "повторы" | "секунды" = "повторы";
  private newExUseWeightDraft = true;
  private newExTrackRecordsDraft = false;
  private newExPrimaryMuscles: MuscleGroup[] = [];
  private newExSecondaryMuscles: MuscleGroup[] = [];
  private lastRecordSetLineIndex: number | null = null;
  private isFinishPanelOpen = false;
  private finishAnalysis: WorkoutIntensityAnalysis | null = null;
  private finishSelectedLevel: WorkoutDifficultyLevel = 3;
  private finishDurationDraft = 60;

  private headerEl!: HTMLElement;
  private finishHostEl!: HTMLElement;
  private timerCardEl!: HTMLElement;
  private timerTimeEl: HTMLElement | null = null;
  private timerStatusEl: HTMLElement | null = null;
  private timerFillEl: HTMLElement | null = null;
  private timerControlsEl: HTMLElement | null = null;
  private lastTimerRunning: boolean | null = null;
  private loggerHostEl!: HTMLElement;
  private planHostEl!: HTMLElement;
  private setsHostEl!: HTMLElement;

  constructor(
    app: App,
    plugin: MyWorkoutCompanionPlugin,
    options: OpenWorkoutOptions = {}
  ) {
    super(app);
    this.plugin = plugin;
    this.options = options;
    this.pinnedSessionPath = options.sessionPath ?? null;
  }

  private focusSafeContainer(): void {
    if (this.closed) return;
    const active = document.activeElement;
    if (
      active instanceof HTMLSelectElement ||
      active instanceof HTMLInputElement ||
      active instanceof HTMLButtonElement
    ) {
      active.blur();
    }
    this.contentEl.focus({ preventScroll: true });
  }

onOpen(): void {
    this.closed = false;
    this.modalEl.addClass("my-wc-modal-container");
    this.contentEl.addClass("my-wc-modal");
    this.contentEl.setAttribute("tabindex", "-1");

    this.headerEl = this.contentEl.createDiv("my-wc-header");
    this.finishHostEl = this.contentEl.createDiv("my-wc-finish-host");
    const workspace = this.contentEl.createDiv("my-wc-workspace");
    const leftCol = workspace.createDiv("my-wc-col-main");
    const rightCol = workspace.createDiv("my-wc-col-side");

    this.timerCardEl = leftCol.createDiv("my-wc-timer-card");
    this.loggerHostEl = leftCol.createDiv("my-wc-logger-host");
    this.planHostEl = rightCol.createDiv("my-wc-plan-host");
    this.setsHostEl = rightCol.createDiv("my-wc-sets-host");

    const unsubTimer = this.plugin.timer.subscribe((state, now) => {
      this.updateTimerDisplayDOM(state, now);
    });
    this.cleanups.push(unsubTimer);

    void this.refreshAll().then(() => {
      this.focusSafeContainer();
      const t1 = window.setTimeout(() => this.focusSafeContainer(), 0);
      const t2 = window.setTimeout(() => this.focusSafeContainer(), 50);
      this.cleanups.push(
        () => window.clearTimeout(t1),
        () => window.clearTimeout(t2)
      );
    });
  }

  onClose(): void {
    this.closed = true;
    for (const fn of this.cleanups) fn();
    this.cleanups = [];
    this.timerTimeEl = null;
    this.timerStatusEl = null;
    this.timerFillEl = null;
    this.timerControlsEl = null;
    this.lastTimerRunning = null;
    this.isFinishPanelOpen = false;
    this.finishAnalysis = null;
    this.contentEl.empty();
  }

  private getDraftKey(todayISO: string): string {
    return this.activeSession ? this.activeSession.path : `date:${todayISO}`;
  }

  private getOrCreateDraft(todayISO: string): SessionDraftState {
    const key = this.getDraftKey(todayISO);
    const existing = this.plugin.settings.draftBySession[key];
    if (existing) {
      if (
        existing.plannedExercises.length === 0 &&
        this.activeSession &&
        this.activeSession.loggedSets.length > 0
      ) {
        existing.plannedExercises = buildPlanFromLoggedSets(
          this.activeSession.loggedSets,
          existing.restDurationSec || 120
        );
        existing.selectedPlanItemId = existing.plannedExercises[0]?.id ?? "";
      }
      return existing;
    }

    const preFileDraft = this.plugin.settings.draftBySession[`date:${todayISO}`];
    if (preFileDraft && this.activeSession) {
      this.plugin.settings.draftBySession[key] = preFileDraft;
      delete this.plugin.settings.draftBySession[`date:${todayISO}`];
      return preFileDraft;
    }

    const initialPlanned =
      this.activeSession && this.activeSession.loggedSets.length > 0
        ? buildPlanFromLoggedSets(this.activeSession.loggedSets, 120)
        : [];
    const firstPlan = initialPlanned[0];
    const firstCat =
      this.plugin.programStore.getCatalog()[0]?.name ?? "Подтягивания";

    const created: SessionDraftState = {
      selectedPlanItemId: firstPlan?.id ?? "",
      selectedExName: firstPlan?.name ?? firstCat,
      selectedVariant: normalizeVariantName(firstPlan?.variant),
      customWeight: firstPlan?.weight ?? 0,
      draftReps: 10,
      restDurationSec: firstPlan?.rest ?? 150,
      plannedExercises: initialPlanned,
    };
    this.plugin.settings.draftBySession[key] = created;
    return created;
  }

  private getSeriesIndexLabel(
    planned: PlannedExerciseItem[],
    item: PlannedExerciseItem
  ): string {
    const itemVar = normalizeVariantName(item.variant);
    const sameGroup = planned.filter(
      (p) =>
        p.name === item.name &&
        normalizeVariantName(p.variant) === itemVar &&
        Math.abs(p.weight - item.weight) < 0.01
    );
    if (sameGroup.length <= 1) return "";
    const idx = sameGroup.findIndex((p) => p.id === item.id);
    return idx >= 0 ? ` #${idx + 1}` : "";
  }

  private countDoneSetsForPlanItem(
    session: HydratedWorkoutSession | null,
    item: PlannedExerciseItem
  ): number {
    if (!session) return 0;
    const itemVar = normalizeVariantName(item.variant);
    const totalMatching = session.loggedSets.filter(
      (s) =>
        s.name === item.name &&
        normalizeVariantName(s.variant) === itemVar &&
        Math.abs(s.weight - item.weight) < 0.01
    ).length;

    const draft =
      this.plugin.settings.draftBySession[this.getDraftKey(todayLocalISO())];
    const planned = draft?.plannedExercises ?? [];
    const sameGroup = planned.filter(
      (p) =>
        p.name === item.name &&
        normalizeVariantName(p.variant) === itemVar &&
        Math.abs(p.weight - item.weight) < 0.01
    );
    if (sameGroup.length <= 1) return totalMatching;

    let remaining = totalMatching;
    for (let i = 0; i < sameGroup.length; i++) {
      const p = sameGroup[i]!;
      const isLast = i === sameGroup.length - 1;
      const allocated = isLast ? remaining : Math.min(remaining, p.sets);
      if (p.id === item.id) return allocated;
      remaining = Math.max(0, remaining - allocated);
    }
    return totalMatching;
  }

  private async refreshAll(): Promise<void> {
    if (this.closed) return;
    const token = ++this.renderToken;
    const todayISO = todayLocalISO();

    this.allSessions = collectWorkoutSessions(this.app, this.plugin.settings);
    const pinnedPath =
      this.pinnedSessionPath || this.options.sessionPath || null;
    const yesterdayISO = yesterdayLocalISO();
    const timerState = this.plugin.settings.timer;
    const nowMs = Date.now();
    const RECENT_UNFINISHED_MS = 4 * 60 * 60 * 1000;

    let todaySummary = pinnedPath
      ? this.allSessions.find((s) => s.path === pinnedPath) ?? null
      : null;

    if (!todaySummary) {
      todaySummary =
        this.allSessions.find((s) => s.dateISO === todayISO) ?? null;
    }

    if (!todaySummary) {
      const yesterdayUnfinished = this.allSessions.find(
        (s) =>
          s.dateISO === yesterdayISO &&
          !(s.durationMin && s.durationMin > 0)
      );
      if (yesterdayUnfinished) {
        const timerBound =
          timerState.sessionPath === yesterdayUnfinished.path &&
          (timerState.endAt > nowMs ||
            (timerState.notifiedEndAt > 0 &&
              nowMs - timerState.notifiedEndAt < RECENT_UNFINISHED_MS));
        const recentlyTouched =
          nowMs - yesterdayUnfinished.file.stat.mtime < RECENT_UNFINISHED_MS;
        if (timerBound || recentlyTouched) {
          todaySummary = yesterdayUnfinished;
        }
      }
    }

    const hydrated = todaySummary
      ? await hydrateWorkoutSession(this.app, todaySummary)
      : null;
    if (this.closed || token !== this.renderToken) return;
    this.activeSession = hydrated;
    if (hydrated) {
      this.pinnedSessionPath = hydrated.path;
    }

    const draft = this.getOrCreateDraft(todayISO);

    if (
      !this.presetApplied &&
      Array.isArray(this.options.presetPlan) &&
      this.options.presetPlan.length > 0
    ) {
      const nextPlan: PlannedExerciseItem[] = this.options.presetPlan
        .filter((p) => p && typeof p.name === "string" && p.name.trim())
        .map((p) => {
          const cleanName = p.name.trim();
          const normVar = normalizeVariantName(p.variant);
          const pMeta = getExerciseMeta(cleanName, this.plugin.programStore);
          const pUsesWeight =
            pMeta.useWeight !== undefined
              ? pMeta.useWeight
              : pMeta.field !== "секунды";
          return {
            id: makePlanItemId(),
            name: cleanName,
            ...(normVar !== "Основной" ? { variant: normVar } : {}),
            weight:
              pUsesWeight &&
              typeof p.weight === "number" &&
              Number.isFinite(p.weight) &&
              p.weight >= 0
                ? p.weight
                : 0,
            sets:
              typeof p.sets === "number" && Number.isFinite(p.sets) && p.sets >= 1
                ? Math.round(p.sets)
                : 3,
            target:
              typeof p.target === "string" && p.target.trim()
                ? p.target.trim()
                : "MAX",
            rest:
              typeof p.rest === "number" && Number.isFinite(p.rest) && p.rest >= 5
                ? Math.round(p.rest)
                : 150,
          };
        });
      if (nextPlan.length > 0) {
        draft.plannedExercises = nextPlan;
        draft.selectedPlanItemId = nextPlan[0]!.id;
        draft.selectedExName = nextPlan[0]!.name;
        draft.selectedVariant = normalizeVariantName(nextPlan[0]!.variant);
        draft.customWeight = nextPlan[0]!.weight;
        draft.restDurationSec = nextPlan[0]!.rest;
        this.shouldSyncRepsFromRef = true;
        this.plugin.timer.setDefaultDuration(nextPlan[0]!.rest);
        this.plugin.saveSettingsNow();
      }
      this.presetApplied = true;
    }

    if (draft.plannedExercises.length > 0) {
      const foundPlan =
        draft.plannedExercises.find((p) => p.id === draft.selectedPlanItemId) ??
        draft.plannedExercises[0]!;
      if (draft.selectedPlanItemId !== foundPlan.id) {
        draft.selectedPlanItemId = foundPlan.id;
        draft.selectedExName = foundPlan.name;
        draft.selectedVariant = normalizeVariantName(foundPlan.variant);
        draft.customWeight = foundPlan.weight;
        draft.restDurationSec = foundPlan.rest;
      } else {
        draft.selectedVariant = normalizeVariantName(foundPlan.variant);
      }
    } else if (!draft.selectedExName) {
      draft.selectedExName =
        this.plugin.programStore.getCatalog()[0]?.name ?? "Подтягивания";
      draft.selectedVariant = "Основной";
    }

    if (!hydrated || draft.plannedExercises.length === 0) {
      this.isBuilderExpanded = true;
    }

    const activeVariant = normalizeVariantName(draft.selectedVariant);
    this.prevRef = await findPreviousExerciseResult(
      this.app,
      this.allSessions,
      hydrated?.path ?? "",
      draft.selectedExName,
      draft.customWeight,
      activeVariant
    );
    if (this.closed || token !== this.renderToken) return;

    const todayMatching = hydrated?.loggedSets.filter(
      (s) =>
        s.name === draft.selectedExName &&
        normalizeVariantName(s.variant) === activeVariant &&
        Math.abs(s.weight - draft.customWeight) < 0.01
    );
    const hasSetsForThisEx = Boolean(todayMatching && todayMatching.length > 0);
    if (this.shouldSyncRepsFromRef) {
      const lastToday = hasSetsForThisEx
        ? todayMatching![todayMatching!.length - 1]
        : null;
      const activePlanForReps = draft.plannedExercises.find(
        (p) => p.id === draft.selectedPlanItemId
      );
      const targetNum = parseTargetInitialReps(activePlanForReps?.target);
      const exMetaForReps = getExerciseMeta(
        draft.selectedExName,
        this.plugin.programStore
      );
      if (lastToday) {
        draft.draftReps = lastToday.reps;
      } else if (this.prevRef) {
        draft.draftReps = this.prevRef.lastReps;
      } else if (targetNum !== null) {
        draft.draftReps = targetNum;
      } else {
        draft.draftReps = exMetaForReps.field === "секунды" ? 30 : 10;
      }
      this.shouldSyncRepsFromRef = false;
    } else if (!hasSetsForThisEx && this.prevRef && draft.draftReps === 10) {
      draft.draftReps = this.prevRef.lastReps;
    }

    this.plugin.requestSaveSettings();
    this.renderHeader(todayISO, draft);
    this.renderFinishPanel(todayISO, draft);
    this.renderTimerSection(draft);
    this.renderBody(todayISO, draft);
  }

private renderHeader(todayISO: string, draft: SessionDraftState): void {
    this.headerEl.empty();

    const left = this.headerEl.createDiv("my-wc-header-left");
    const displayTitle =
      this.activeSession?.title ||
      formatDefaultSessionTitle(todayISO, draft.plannedExercises);

    left.createDiv({ cls: "my-wc-title", text: displayTitle });
    const headerDateISO = this.activeSession?.dateISO || todayISO;
    left.createDiv({
      cls: "my-wc-subtitle",
      text: `${formatDateWithWeekdayRu(headerDateISO)}${
        this.activeSession
          ? ` · подходов: ${this.activeSession.loggedSets.length}`
          : ""
      }`,
    });

    if (this.activeSession) {
      const session = this.activeSession;
      const right = this.headerEl.createDiv("my-wc-header-actions");

      const noteBtn = right.createEl("button", {
        cls: "my-wc-icon-btn",
        attr: { type: "button", title: "Открыть заметку тренировки" },
      });
      setIcon(noteBtn, "file-text");
      noteBtn.onclick = () => {
        this.close();
        void this.app.workspace.openLinkText(session.path, "", false);
      };

      const finishLabel = session.durationMin
        ? session.difficulty
          ? `${session.durationMin} мин · ${session.difficulty}/5`
          : `${session.durationMin} мин`
        : "Завершить";

      const finishBtn = right.createEl("button", {
        cls:
          "my-wc-btn" +
          (this.isFinishPanelOpen
            ? " is-active"
            : session.durationMin
              ? ""
              : " is-subtle-cta"),
        text: this.isFinishPanelOpen ? "К подходам" : finishLabel,
        attr: {
          type: "button",
          title: session.durationMin
            ? "Изменить итог и сложность тренировки"
            : "Оценить сложность и завершить тренировку",
        },
      });
      finishBtn.onclick = async () => {
        if (this.isFinishPanelOpen) {
          this.isFinishPanelOpen = false;
          this.renderHeader(todayISO, draft);
          this.renderFinishPanel(todayISO, draft);
          return;
        }
        finishBtn.disabled = true;
        try {
          const dur =
            session.durationMin && session.durationMin > 0
              ? session.durationMin
              : computeSessionDurationMinutes(
                  session.startStr,
                  session.durationMin,
                  session.dateISO || todayISO
                );
          this.finishAnalysis = await analyzeWorkoutIntensity(
            this.app,
            session,
            this.allSessions,
            dur,
            this.plugin.programStore
          );
          this.finishDurationDraft = dur;
          this.finishSelectedLevel =
            session.difficulty ?? this.finishAnalysis.suggestedLevel;
          this.isFinishPanelOpen = true;
          this.renderHeader(todayISO, draft);
          this.renderFinishPanel(todayISO, draft);
        } catch (err: unknown) {
          new Notice(
            "Ошибка анализа тренировки: " +
              (err instanceof Error ? err.message : String(err))
          );
          finishBtn.disabled = false;
        }
      };
    }
  }

  private renderFinishPanel(todayISO: string, draft: SessionDraftState): void {
    this.contentEl.toggleClass("is-finishing", this.isFinishPanelOpen);
    this.finishHostEl.empty();

    if (!this.isFinishPanelOpen || !this.activeSession || !this.finishAnalysis) {
      return;
    }

    const session = this.activeSession;
    const analysis = this.finishAnalysis;
    const card = this.finishHostEl.createDiv("my-wc-finish-card");

    // Заголовок итога
    const head = card.createDiv("my-wc-finish-head");
    const headText = head.createDiv("my-wc-finish-head-text");
    headText.createDiv({
      cls: "my-wc-finish-title",
      text: "Итог тренировки",
    });
    headText.createDiv({
      cls: "my-wc-finish-subtitle",
      text: analysis.reasons.join(" · "),
    });

    // Блок выбора сложности 1-5
    const diffSection = card.createDiv("my-wc-finish-section");
    const diffHead = diffSection.createDiv("my-wc-finish-label-row");
    diffHead.createSpan({
      cls: "my-wc-stepper-label",
      text: "Оценка сложности",
    });
    const selectedLabelEl = diffHead.createSpan({
      cls: "my-wc-finish-selected-label",
      text: `${this.finishSelectedLevel} · ${WORKOUT_DIFFICULTY_LABELS[this.finishSelectedLevel]}`,
    });

    const levels: readonly WorkoutDifficultyLevel[] = [1, 2, 3, 4, 5];
    const diffGrid = diffSection.createDiv("my-wc-diff-grid");
    const diffBtns: HTMLButtonElement[] = [];

    const updateDiffHint = (hintEl: HTMLElement) => {
      if (this.finishSelectedLevel === analysis.suggestedLevel) {
        hintEl.setText(`Автооценка по данным тренировки (индекс ${analysis.score}/100)`);
      } else {
        hintEl.setText(
          `Своя поправка · авто было: ${analysis.suggestedLevel} (${analysis.suggestedLabel})`
        );
      }
    };

    const diffHintEl = diffSection.createDiv("my-wc-finish-hint");

    for (const lvl of levels) {
      const btn = diffGrid.createEl("button", {
        cls:
          "my-wc-diff-btn" +
          (this.finishSelectedLevel === lvl ? " is-active" : "") +
          (analysis.suggestedLevel === lvl ? " is-suggested" : ""),
        attr: {
          type: "button",
          title: WORKOUT_DIFFICULTY_LABELS[lvl],
        },
      });
      btn.createSpan({ cls: "my-wc-diff-num", text: String(lvl) });
      btn.createSpan({
        cls: "my-wc-diff-name",
        text: WORKOUT_DIFFICULTY_LABELS[lvl],
      });
      btn.onclick = () => {
        this.finishSelectedLevel = lvl;
        diffBtns.forEach((b, i) => b.toggleClass("is-active", i + 1 === lvl));
        selectedLabelEl.setText(`${lvl} · ${WORKOUT_DIFFICULTY_LABELS[lvl]}`);
        updateDiffHint(diffHintEl);
      };
      diffBtns.push(btn);
    }
    updateDiffHint(diffHintEl);

    // Длительность и рекорды
    const metaRow = card.createDiv("my-wc-finish-meta-row");
    const durBox = metaRow.createEl("label", { cls: "my-wc-finish-dur-box" });
    durBox.createSpan({
      cls: "my-wc-stepper-label",
      text: "Длительность, мин",
    });
    const durInput = durBox.createEl("input", {
      cls: "my-wc-field-input my-wc-finish-dur-input",
      attr: {
        type: "number",
        inputmode: "numeric",
        min: "1",
        max: "600",
        value: String(this.finishDurationDraft),
      },
    });
    durInput.oninput = () => {
      const n = Math.round(Number(durInput.value));
      if (Number.isFinite(n) && n >= 1 && n <= 600) {
        this.finishDurationDraft = n;
      }
    };

    if (analysis.records.length > 0) {
      const recBox = card.createDiv("my-wc-finish-records");
      const recHead = recBox.createDiv("my-wc-finish-records-head");
      const ico = recHead.createSpan("my-wc-finish-records-icon");
      setIcon(ico, "trophy");
      recHead.createSpan({ text: "Новые рекорды" });
      for (const r of analysis.records) {
        recBox.createDiv({ cls: "my-wc-finish-record-item", text: r });
      }
    }

    // Кнопки действий
    const actions = card.createDiv("my-wc-finish-actions");
    const cancelBtn = actions.createEl("button", {
      cls: "my-wc-btn",
      text: "Отмена",
      attr: { type: "button" },
    });
    cancelBtn.onclick = () => {
      this.isFinishPanelOpen = false;
      this.renderHeader(todayISO, draft);
      this.renderFinishPanel(todayISO, draft);
    };

    const saveBtn = actions.createEl("button", {
      cls: "mod-cta my-wc-primary-btn",
      text: "Сохранить итог",
      attr: { type: "button" },
    });
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const finalDur = Math.max(1, Math.min(600, Math.round(this.finishDurationDraft || 60)));
        const chosenLevel = this.finishSelectedLevel;
        const chosenLabel = WORKOUT_DIFFICULTY_LABELS[chosenLevel];

        await this.app.fileManager.processFrontMatter(
          session.file,
          (fm: Record<string, unknown>) => {
            fm[WORKOUT_KEYS.durationMin] = finalDur;
            fm[WORKOUT_KEYS.difficulty] = chosenLevel;
            fm[WORKOUT_KEYS.difficultyLabel] = chosenLabel;
            fm[WORKOUT_KEYS.totalSets] = analysis.totalSets;
            fm[WORKOUT_KEYS.recordsCount] = analysis.records.length;
          }
        );

        await syncWorkoutHabitToDiary(
          this.app,
          this.plugin.settings,
          session.dateISO || todayISO,
          {
            durationMin: finalDur,
            totalSets: analysis.totalSets,
            difficulty: chosenLevel,
            records: analysis.records,
          }
        );

        this.isFinishPanelOpen = false;
        new Notice(`Сохранено: ${finalDur} мин · ${chosenLevel}/5 (${chosenLabel})`);
        await this.refreshAll();
      } catch (err: unknown) {
        new Notice(
          "Ошибка сохранения: " +
            (err instanceof Error ? err.message : String(err))
        );
        saveBtn.disabled = false;
      }
    };
  }

  private renderTimerControls(isRunning: boolean): void {
    if (!this.timerControlsEl) return;
    this.timerControlsEl.empty();
    this.timerControlsEl.toggleClass("is-segmented", !isRunning);

    const todayISO = todayLocalISO();
    const draft = this.getOrCreateDraft(todayISO);
    const sessionPath = this.activeSession?.path ?? "";
    const curDefault =
      draft.restDurationSec || this.plugin.settings.timer.durationSec || 120;

    if (isRunning) {
      const add30Btn = this.timerControlsEl.createEl("button", {
        cls: "my-wc-preset-btn",
        text: "+30с",
        attr: { type: "button", title: "Добавить 30 секунд" },
      });
      add30Btn.onclick = () => this.plugin.timer.addSeconds(30);

      const resetBtn = this.timerControlsEl.createEl("button", {
        cls: "my-wc-icon-btn",
        attr: { type: "button", title: "Сбросить таймер" },
      });
      setIcon(resetBtn, "x");
      resetBtn.onclick = () => this.plugin.timer.reset(curDefault);
      return;
    }

    for (const sec of REST_PRESETS) {
      const label =
        sec % 60 === 0 ? `${sec / 60}м` : `${(sec / 60).toFixed(1).replace(".", ",")}м`;
      const btn = this.timerControlsEl.createEl("button", {
        cls: "my-wc-preset-btn" + (curDefault === sec ? " is-active" : ""),
        text: label,
        attr: { type: "button", title: `Запустить отдых ${sec} с` },
      });
      btn.onclick = () => {
        draft.restDurationSec = sec;
        this.plugin.requestSaveSettings();
        this.plugin.timer.start(sessionPath, sec);
      };
    }
  }

  private renderTimerSection(_draft: SessionDraftState): void {
    this.timerCardEl.empty();
    this.lastTimerRunning = null;

    const top = this.timerCardEl.createDiv("my-wc-timer-top");
    const left = top.createDiv("my-wc-timer-left");
    this.timerTimeEl = left.createDiv({
      cls: "my-wc-timer-digits",
      text: "00:00",
    });
    this.timerStatusEl = left.createDiv({
      cls: "my-wc-timer-status",
      text: "Отдых",
    });

    this.timerControlsEl = top.createDiv("my-wc-timer-controls");

    const barTrack = this.timerCardEl.createDiv("my-wc-timer-track");
    this.timerFillEl = barTrack.createDiv("my-wc-timer-fill");

    this.updateTimerDisplayDOM(this.plugin.timer.getState(), Date.now());
  }

  private updateTimerDisplayDOM(state: ActiveRestTimerState, now: number): void {
    if (!this.timerTimeEl || !this.timerStatusEl || !this.timerFillEl) return;

    const isRunning = state.endAt > now;
    if (this.lastTimerRunning !== isRunning) {
      this.lastTimerRunning = isRunning;
      this.renderTimerControls(isRunning);
    }

    if (isRunning) {
      const remMs = state.endAt - now;
      const remSec = Math.max(0, Math.ceil(remMs / 1000));
      const totalMs = Math.max(1000, state.durationSec * 1000);
      const pct = Math.min(100, Math.max(0, (remMs / totalMs) * 100));

      this.timerTimeEl.setText(formatSecondsMMSS(remSec));
      this.timerTimeEl.className = "my-wc-timer-digits is-running";
      const endDate = new Date(state.endAt);
      const p = (n: number) => String(n).padStart(2, "0");
      this.timerStatusEl.setText(
        `до ${p(endDate.getHours())}:${p(endDate.getMinutes())}`
      );
      this.timerFillEl.style.width = `${pct}%`;
      return;
    }

    const finishedAt = this.plugin.timer.getLastFinishedBannerEndAt();
    if (finishedAt > 0 && now - finishedAt < 60_000) {
      this.timerTimeEl.setText("00:00");
      this.timerTimeEl.className = "my-wc-timer-digits is-done";
      this.timerStatusEl.setText("Отдых завершён");
      this.timerFillEl.style.width = "100%";
      return;
    }

    this.timerTimeEl.setText(formatSecondsMMSS(state.durationSec || 120));
    this.timerTimeEl.className = "my-wc-timer-digits";
    this.timerStatusEl.setText("Отдых");
    this.timerFillEl.style.width = "0%";
  }

  private addExerciseToPlan(draft: SessionDraftState, ex: ExerciseCatalogItem): void {
    const usesWeight = ex.useWeight !== false && ex.field !== "секунды" ? true : ex.useWeight === true;
    const newItem: PlannedExerciseItem = {
      id: makePlanItemId(),
      name: ex.name,
      weight: usesWeight ? (ex.defaultWeight ?? 0) : 0,
      sets: ex.defaultSets ?? 4,
      target: ex.defaultTarget ?? "MAX",
      rest: ex.defaultRest ?? 150,
    };
    draft.plannedExercises.push(newItem);
    draft.selectedPlanItemId = newItem.id;
    draft.selectedExName = newItem.name;
    draft.selectedVariant = "Основной";
    draft.customWeight = newItem.weight;
    draft.restDurationSec = newItem.rest;
    this.shouldSyncRepsFromRef = true;
    this.plugin.requestSaveSettings();
    void this.refreshAll();
  }

private renderWorkoutBuilderSection(draft: SessionDraftState): void {
    this.planHostEl.empty();
    const builderCard = this.planHostEl.createDiv("my-wc-builder-card");

    const head = builderCard.createDiv("my-wc-builder-head");
    const totalPlannedSets = draft.plannedExercises.reduce(
      (acc, e) => acc + e.sets,
      0
    );
    head.createSpan({
      cls: "my-wc-sets-title",
      text:
        draft.plannedExercises.length > 0
          ? `План · ${draft.plannedExercises.length} · ${totalPlannedSets} подх.`
          : "План",
    });

    if (draft.plannedExercises.length > 0) {
      const toggleBuilderBtn = head.createEl("button", {
        cls: "my-wc-icon-btn" + (this.isBuilderExpanded ? " is-active" : ""),
        attr: {
          type: "button",
          title: this.isBuilderExpanded ? "Скрыть редактор плана" : "Редактировать план",
        },
      });
      setIcon(toggleBuilderBtn, this.isBuilderExpanded ? "check" : "sliders-horizontal");
      toggleBuilderBtn.onclick = () => {
        this.isBuilderExpanded = !this.isBuilderExpanded;
        void this.refreshAll();
      };
    }

    if (draft.plannedExercises.length > 0) {
      const chipsBar = builderCard.createDiv("my-wc-plan-chips");
      for (const item of draft.plannedExercises) {
        const done = this.countDoneSetsForPlanItem(this.activeSession, item);
        const isCurrent = draft.selectedPlanItemId === item.id;
        const isCompleted = done >= item.sets;
        const wStr = item.weight > 0 ? ` +${item.weight}` : "";
        const varStr = formatVariantLabel(item.variant);
        const seriesTag = this.getSeriesIndexLabel(draft.plannedExercises, item);
        const chip = chipsBar.createEl("button", {
          cls:
            "my-wc-plan-chip" +
            (isCurrent ? " is-active" : "") +
            (isCompleted ? " is-done" : ""),
          text: `${item.name}${varStr}${wStr}${seriesTag} · ${done}/${item.sets}`,
          attr: {
            type: "button",
            title: `Цель: ${item.target}, отдых ${item.rest} с`,
          },
        });
        chip.onclick = () => {
          draft.selectedPlanItemId = item.id;
          draft.selectedExName = item.name;
          draft.selectedVariant = normalizeVariantName(item.variant);
          draft.customWeight = item.weight;
          draft.restDurationSec = item.rest;
          this.shouldSyncRepsFromRef = true;
          this.plugin.timer.setDefaultDuration(item.rest);
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };
      }
    }

    if (!this.isBuilderExpanded && draft.plannedExercises.length > 0) return;

    const quickSection = builderCard.createDiv("my-wc-quick-add-box");

    const quickBtnsWrap = quickSection.createDiv("my-wc-quick-add-btns");
    const quickList = this.plugin.programStore.getQuickExercises();
    for (const ex of quickList) {
      const b = quickBtnsWrap.createEl("button", {
        cls: "my-wc-quick-ex-btn",
        text: `+ ${ex.name}`,
        attr: { type: "button" },
      });
      b.onclick = () => this.addExerciseToPlan(draft, ex);
    }

    const customExToggleBtn = quickBtnsWrap.createEl("button", {
      cls: "my-wc-quick-ex-btn is-custom" + (this.isNewExerciseFormOpen ? " is-active" : ""),
      text: "+ Своё",
      attr: { type: "button" },
    });
    customExToggleBtn.onclick = () => {
      this.isNewExerciseFormOpen = !this.isNewExerciseFormOpen;
      void this.refreshAll();
    };

    // Инлайн-форма создания своего упражнения
    if (this.isNewExerciseFormOpen) {
      const customBox = builderCard.createDiv("my-wc-inline-drawer");
      const exNameInp = customBox.createEl("input", {
        cls: "my-wc-set-target",
        attr: {
          type: "text",
          placeholder: "Название упражнения…",
          value: this.newExNameDraft,
        },
      });
      exNameInp.oninput = () => {
        this.newExNameDraft = exNameInp.value;
      };

      const kindSel = customBox.createEl("select", { cls: "dropdown" });
      kindSel.createEl("option", {
        value: "повторы",
        text: "Повторения (повт.)",
      });
      const secOpt = kindSel.createEl("option", {
        value: "секунды",
        text: "Время (секунды, с)",
      });
      if (this.newExFieldDraft === "секунды") secOpt.selected = true;

      const weightToggleLabel = customBox.createEl("label", {
        cls: "my-wc-inline-check",
      });
      const weightChk = weightToggleLabel.createEl("input", {
        attr: { type: "checkbox" },
      });
      weightChk.checked = this.newExUseWeightDraft;
      weightToggleLabel.createSpan({ text: "Доп. вес" });
      weightChk.onchange = () => {
        this.newExUseWeightDraft = weightChk.checked;
      };

      const recToggleLabel = customBox.createEl("label", {
        cls: "my-wc-inline-check",
        attr: { title: "Учитывать упражнение в рекордах" },
      });
      const recChk = recToggleLabel.createEl("input", {
        attr: { type: "checkbox" },
      });
      recChk.checked =
        this.newExTrackRecordsDraft && this.newExFieldDraft !== "секунды";
      recChk.disabled = this.newExFieldDraft === "секунды";
      recToggleLabel.createSpan({ text: "Рекорды" });
      recChk.onchange = () => {
        this.newExTrackRecordsDraft = recChk.checked;
      };

      kindSel.onchange = () => {
        this.newExFieldDraft =
          kindSel.value === "секунды" ? "секунды" : "повторы";
        this.newExUseWeightDraft = this.newExFieldDraft !== "секунды";
        weightChk.checked = this.newExUseWeightDraft;
        if (this.newExFieldDraft === "секунды") {
          this.newExTrackRecordsDraft = false;
          recChk.checked = false;
          recChk.disabled = true;
        } else {
          recChk.disabled = false;
        }
      };

      const saveExBtn = customBox.createEl("button", {
        cls: "mod-cta my-wc-btn",
        text: "Создать",
        attr: { type: "button" },
      });
      saveExBtn.onclick = () => {
        const created = this.plugin.programStore.addCustomExercise(
          this.newExNameDraft,
          this.newExFieldDraft,
          this.newExUseWeightDraft,
          this.newExPrimaryMuscles,
          this.newExSecondaryMuscles,
          this.newExTrackRecordsDraft
        );
        if (!created) {
          new Notice("Введи название упражнения.");
          return;
        }
        this.newExNameDraft = "";
        this.newExFieldDraft = "повторы";
        this.newExUseWeightDraft = true;
        this.newExTrackRecordsDraft = false;
        this.newExPrimaryMuscles = [];
        this.newExSecondaryMuscles = [];
        this.isNewExerciseFormOpen = false;
        this.addExerciseToPlan(draft, created);
        new Notice(`Упражнение «${created.name}» добавлено.`);
      };

      const musclePicker = customBox.createDiv("my-wc-muscle-picker");
      musclePicker.createSpan({
        cls: "my-wc-muscle-hint",
        text: "Мышцы (1× осн., 2× втор.):",
      });
      const chipsWrap = musclePicker.createDiv("my-wc-muscle-chips");
      for (const mg of MUSCLE_GROUPS) {
        const isPrim = this.newExPrimaryMuscles.includes(mg);
        const isSec = this.newExSecondaryMuscles.includes(mg);
        const chip = chipsWrap.createEl("button", {
          cls:
            "my-wc-muscle-chip" +
            (isPrim ? " is-primary" : isSec ? " is-secondary" : ""),
          text: mg,
          attr: { type: "button" },
        });
        chip.onclick = () => {
          const pIdx = this.newExPrimaryMuscles.indexOf(mg);
          const sIdx = this.newExSecondaryMuscles.indexOf(mg);
          if (pIdx === -1 && sIdx === -1) {
            this.newExPrimaryMuscles.push(mg);
          } else if (pIdx !== -1) {
            this.newExPrimaryMuscles.splice(pIdx, 1);
            this.newExSecondaryMuscles.push(mg);
          } else {
            this.newExSecondaryMuscles.splice(sIdx, 1);
          }
          chip.toggleClass("is-primary", this.newExPrimaryMuscles.includes(mg));
          chip.toggleClass(
            "is-secondary",
            this.newExSecondaryMuscles.includes(mg)
          );
        };
      }
    }

    if (draft.plannedExercises.length > 0) {
      const listEl = builderCard.createDiv("my-wc-plan-cards-list");
      const catalog = this.plugin.programStore.getCatalog();

      draft.plannedExercises.forEach((item, idx) => {
        const itemCard = listEl.createDiv("my-wc-plan-item-card");

        // Верхняя строка карточки упражнения: номер + выбор упражнения + кнопки порядка и удаления
        const topBar = itemCard.createDiv("my-wc-plan-item-top");
        topBar.createSpan({
          cls: "my-wc-plan-item-num",
          text: `${idx + 1}.`,
        });

        const exSel = topBar.createEl("select", {
          cls: "dropdown my-wc-plan-item-select",
        });
        const hasInCat = catalog.some((c) => c.name === item.name);
        if (!hasInCat) {
          exSel.createEl("option", { value: item.name, text: item.name });
        }
        for (const c of catalog) {
          const o = exSel.createEl("option", { value: c.name, text: c.name });
          if (c.name === item.name) o.selected = true;
        }
        exSel.onchange = () => {
          item.name = exSel.value;
          delete item.variant;
          const nextMeta = getExerciseMeta(item.name, this.plugin.programStore);
          const nextUsesWeight =
            nextMeta.useWeight !== undefined
              ? nextMeta.useWeight
              : nextMeta.field !== "секунды";
          if (!nextUsesWeight) {
            item.weight = 0;
          }
          if (draft.selectedPlanItemId === item.id) {
            draft.selectedExName = item.name;
            draft.selectedVariant = "Основной";
            if (!nextUsesWeight) draft.customWeight = 0;
            this.shouldSyncRepsFromRef = true;
          }
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };

const rowTools = topBar.createDiv("my-wc-plan-item-tools");
        const upBtn = rowTools.createEl("button", {
          cls: "my-wc-icon-btn",
          attr: { type: "button", title: "Выше" },
        });
        setIcon(upBtn, "chevron-up");
        upBtn.disabled = idx === 0;
        upBtn.onclick = () => {
          if (idx <= 0) return;
          const prev = draft.plannedExercises[idx - 1]!;
          draft.plannedExercises[idx - 1] = item;
          draft.plannedExercises[idx] = prev;
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };

        const downBtn = rowTools.createEl("button", {
          cls: "my-wc-icon-btn",
          attr: { type: "button", title: "Ниже" },
        });
        setIcon(downBtn, "chevron-down");
        downBtn.disabled = idx === draft.plannedExercises.length - 1;
        downBtn.onclick = () => {
          if (idx >= draft.plannedExercises.length - 1) return;
          const next = draft.plannedExercises[idx + 1]!;
          draft.plannedExercises[idx + 1] = item;
          draft.plannedExercises[idx] = next;
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };

        const delBtn = rowTools.createEl("button", {
          cls: "my-wc-icon-btn is-danger",
          attr: { type: "button", title: "Убрать" },
        });
        setIcon(delBtn, "x");
        delBtn.onclick = () => {
          draft.plannedExercises.splice(idx, 1);
          if (draft.selectedPlanItemId === item.id) {
            const fallback = draft.plannedExercises[0];
            draft.selectedPlanItemId = fallback?.id ?? "";
            if (fallback) {
              draft.selectedExName = fallback.name;
              draft.selectedVariant = normalizeVariantName(fallback.variant);
              draft.customWeight = fallback.weight;
              draft.restDurationSec = fallback.rest;
              this.shouldSyncRepsFromRef = true;
            }
          }
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };

        const itemMeta = getExerciseMeta(item.name, this.plugin.programStore);
        const itemIsTimed = itemMeta.field === "секунды";
        const itemUsesWeight =
          itemMeta.useWeight !== undefined ? itemMeta.useWeight : !itemIsTimed;

        const fieldsGrid = itemCard.createDiv(
          "my-wc-plan-fields-grid" + (itemUsesWeight ? "" : " is-no-weight")
        );

        if (itemUsesWeight) {
          const fWeight = fieldsGrid.createEl("label", { cls: "my-wc-labeled-field" });
          fWeight.createSpan({ cls: "my-wc-field-caption", text: "Вес, кг" });
          const wInp = fWeight.createEl("input", {
            cls: "my-wc-field-input",
            attr: {
              type: "number",
              inputmode: "decimal",
              step: "0.5",
              min: "0",
              value: String(item.weight),
            },
          });
          wInp.oninput = () => {
            const n = Number(wInp.value);
            if (Number.isFinite(n) && n >= 0) {
              item.weight = n;
              if (draft.selectedPlanItemId === item.id) {
                draft.customWeight = n;
              }
              this.plugin.requestSaveSettings();
            }
          };
        }

        const fSets = fieldsGrid.createEl("label", { cls: "my-wc-labeled-field" });
        fSets.createSpan({ cls: "my-wc-field-caption", text: "Подходов" });
        const setsInp = fSets.createEl("input", {
          cls: "my-wc-field-input",
          attr: {
            type: "number",
            inputmode: "numeric",
            min: "1",
            value: String(item.sets),
          },
        });
        setsInp.oninput = () => {
          const n = Math.round(Number(setsInp.value));
          if (Number.isFinite(n) && n >= 1) {
            item.sets = n;
            this.plugin.requestSaveSettings();
          }
        };

        const fTarget = fieldsGrid.createEl("label", { cls: "my-wc-labeled-field" });
        fTarget.createSpan({
          cls: "my-wc-field-caption",
          text: itemIsTimed ? "Цель, с" : "Цель",
        });
        const targetInp = fTarget.createEl("input", {
          cls: "my-wc-field-input",
          attr: {
            type: "text",
            placeholder: itemIsTimed ? "60с / MAX" : "MAX",
            value: item.target,
          },
        });
        targetInp.oninput = () => {
          item.target = targetInp.value.trim() || "MAX";
          this.plugin.requestSaveSettings();
        };

        // Поле 4: Отдых (сек)
        const fRest = fieldsGrid.createEl("label", { cls: "my-wc-labeled-field" });
        fRest.createSpan({ cls: "my-wc-field-caption", text: "Отдых, с" });
        const restInp = fRest.createEl("input", {
          cls: "my-wc-field-input",
          attr: {
            type: "number",
            inputmode: "numeric",
            min: "5",
            step: "15",
            value: String(item.rest),
          },
        });
        restInp.oninput = () => {
          const n = Math.round(Number(restInp.value));
          if (Number.isFinite(n) && n >= 5) {
            item.rest = n;
            if (draft.selectedPlanItemId === item.id) {
              draft.restDurationSec = n;
            }
            this.plugin.requestSaveSettings();
          }
        };
      });
    }
  }

private renderBody(todayISO: string, draft: SessionDraftState): void {
    this.contentEl.toggleClass("is-session-active", Boolean(this.activeSession));
    this.loggerHostEl.empty();
    this.setsHostEl.empty();

    this.renderWorkoutBuilderSection(draft);

    if (!this.activeSession) {
      const startBox = this.loggerHostEl.createDiv("my-wc-empty-box");
      if (draft.plannedExercises.length > 0) {
        const totalSets = draft.plannedExercises.reduce((a, e) => a + e.sets, 0);
        startBox.createDiv({
          cls: "my-wc-start-meta",
          text: `${draft.plannedExercises.length} упр. · ${totalSets} подх.`,
        });
      }
      const startBtn = startBox.createEl("button", {
        cls: "mod-cta my-wc-primary-btn",
        text: "Начать тренировку",
        attr: { type: "button" },
      });
      startBtn.onclick = async () => {
        startBtn.disabled = true;
        this.plugin.timer.unlockAudioOnUserGesture();
        try {
          const title = formatDefaultSessionTitle(
            todayISO,
            draft.plannedExercises
          );
          const file = await createOrOpenWorkoutSessionFile(
            this.app,
            this.plugin.settings,
            todayISO,
            title
          );
          this.pinnedSessionPath = file.path;
          this.plugin.settings.draftBySession[file.path] = draft;
          delete this.plugin.settings.draftBySession[`date:${todayISO}`];
          this.isBuilderExpanded = false;
          this.plugin.saveSettingsNow();
          new Notice(`Тренировка начата: ${title}`);
          await this.refreshAll();
        } catch (err: unknown) {
          new Notice(
            "Ошибка создания сессии: " +
              (err instanceof Error ? err.message : String(err))
          );
          startBtn.disabled = false;
        }
      };
      return;
    }

    const session = this.activeSession;
    const catalog = this.plugin.programStore.getCatalog();
    const activePlanItem =
      draft.plannedExercises.find((p) => p.id === draft.selectedPlanItemId) ??
      null;
    const selectedExName =
      activePlanItem?.name ||
      draft.selectedExName ||
      catalog[0]?.name ||
      "Подтягивания";
    const selectedVariant = normalizeVariantName(
      activePlanItem?.variant ?? draft.selectedVariant
    );
    const exMeta = getExerciseMeta(selectedExName, this.plugin.programStore);

    const loggerCard = this.loggerHostEl.createDiv("my-wc-logger-card");

    const exRow = loggerCard.createDiv("my-wc-ex-row");
    const exSelect = exRow.createEl("select", {
      cls: "dropdown my-wc-ex-select",
    });

    if (draft.plannedExercises.length > 0) {
      const planGroup = exSelect.createEl("optgroup", {
        attr: { label: "Упражнения сегодняшней тренировки" },
      });
      for (const p of draft.plannedExercises) {
        const done = this.countDoneSetsForPlanItem(session, p);
        const pMeta = getExerciseMeta(p.name, this.plugin.programStore);
        const pUsesWeight =
          pMeta.useWeight !== undefined
            ? pMeta.useWeight
            : pMeta.field !== "секунды";
        const wPart = pUsesWeight
          ? `${p.weight > 0 ? `+${p.weight} кг` : "свой вес"} · `
          : "";
        const varPart = formatVariantLabel(p.variant);
        const seriesTag = this.getSeriesIndexLabel(draft.plannedExercises, p);
        const o = planGroup.createEl("option", {
          value: `plan:${p.id}`,
          text: `${p.name}${varPart}${seriesTag} (${wPart}${done}/${p.sets} · ${p.target})`,
        });
        if (activePlanItem && activePlanItem.id === p.id) {
          o.selected = true;
        }
      }
    }

    const catGroup = exSelect.createEl("optgroup", {
      attr: { label: "Все упражнения" },
    });
    for (const c of catalog) {
      const o = catGroup.createEl("option", {
        value: `cat:${c.name}`,
        text: `${c.name} (${c.unit})`,
      });
      if (!activePlanItem && c.name === selectedExName) {
        o.selected = true;
      }
    }

    exSelect.onchange = () => {
      const val = exSelect.value;
      if (val.startsWith("plan:")) {
        const id = val.slice(5);
        const found = draft.plannedExercises.find((p) => p.id === id);
        if (found) {
          draft.selectedPlanItemId = found.id;
          draft.selectedExName = found.name;
          draft.selectedVariant = normalizeVariantName(found.variant);
          draft.customWeight = found.weight;
          draft.restDurationSec = found.rest;
        }
      } else if (val.startsWith("cat:")) {
        const name = val.slice(4);
        draft.selectedPlanItemId = "";
        draft.selectedExName = name;
        draft.selectedVariant = "Основной";
      }
      this.shouldSyncRepsFromRef = true;
      if (this.plugin.settings.timer.endAt <= Date.now()) {
        this.plugin.settings.timer.durationSec = draft.restDurationSec;
      }
      this.plugin.requestSaveSettings();
      void this.refreshAll();
      this.focusSafeContainer();
    };

    if (this.prevRef) {
      const refBar = loggerCard.createDiv("my-wc-prev-ref");
      const wStr =
        this.prevRef.weight > 0 ? `+${this.prevRef.weight} кг` : "свой вес";
      const isRecordEligible =
        exMeta.field !== "секунды" && Boolean(exMeta.trackRecords);
      const prText =
        isRecordEligible && this.prevRef.allTimeBestForExactWeight > 0
          ? ` · рекорд на этом весе: ${this.prevRef.allTimeBestForExactWeight} ${exMeta.unit}`
          : "";
      refBar.setText(
        `В прошлый раз (${formatShortDateRu(this.prevRef.dateISO)}, ${wStr}): ${this.prevRef.sets.join(" · ")} ${exMeta.unit}${prText}`
      );
    }

    const isTimed = exMeta.field === "секунды";
    const usesWeight =
      exMeta.useWeight !== undefined ? exMeta.useWeight : !isTimed;
    const stepDelta = isTimed ? 5 : 1;

    const steppersGrid = loggerCard.createDiv(
      "my-wc-steppers-grid" + (usesWeight ? "" : " is-single")
    );

    let wInput: HTMLInputElement | null = null;
    if (usesWeight) {
      const weightBox = steppersGrid.createDiv("my-wc-stepper-box");
      const wLabelRow = weightBox.createDiv("my-wc-stepper-label-row");
      wLabelRow.createSpan({ cls: "my-wc-stepper-label", text: "Вес, кг" });
      if (draft.customWeight > 0) {
        const zeroLink = wLabelRow.createEl("button", {
          cls: "my-wc-link-btn",
          text: "свой вес",
          attr: { type: "button" },
        });
        zeroLink.onclick = () => {
          draft.customWeight = 0;
          this.plugin.requestSaveSettings();
          void this.refreshAll();
        };
      }

      const wControls = weightBox.createDiv("my-wc-stepper-controls");
      const wMinusBtn = wControls.createEl("button", {
        cls: "my-wc-step-btn",
        text: "−2",
        attr: { type: "button" },
      });
      wInput = wControls.createEl("input", {
        cls: "my-wc-step-input",
        attr: {
          type: "number",
          inputmode: "decimal",
          min: "0",
          max: "500",
          step: "0.5",
        },
      });
      wInput.value = String(draft.customWeight);
      const wPlusBtn = wControls.createEl("button", {
        cls: "my-wc-step-btn",
        text: "+2",
        attr: { type: "button" },
      });

      const applyWeight = (nextW: number) => {
        const clean = Math.max(0, Math.min(500, Math.round(nextW * 2) / 2));
        draft.customWeight = clean;
        if (wInput) wInput.value = String(clean);
        this.plugin.requestSaveSettings();
      };
      wMinusBtn.onclick = () => applyWeight((Number(wInput?.value) || 0) - 2);
      wPlusBtn.onclick = () => applyWeight((Number(wInput?.value) || 0) + 2);
      wInput.oninput = () => {
        const n = Number((wInput?.value ?? "").replace(",", "."));
        if (Number.isFinite(n) && n >= 0) {
          draft.customWeight = n;
          this.plugin.requestSaveSettings();
        }
      };
    }

    // 2. Повторения / Секунды
    const repsBox = steppersGrid.createDiv("my-wc-stepper-box");
    const rLabelRow = repsBox.createDiv("my-wc-stepper-label-row");
    rLabelRow.createSpan({
      cls: "my-wc-stepper-label",
      text: isTimed ? "Время, с" : "Повторения",
    });
    if (activePlanItem) {
      rLabelRow.createSpan({
        cls: "my-wc-stepper-meta",
        text: `${Math.min(activePlanItem.sets, this.countDoneSetsForPlanItem(session, activePlanItem) + 1)}/${activePlanItem.sets} · ${activePlanItem.target}`,
      });
    }

    const rControls = repsBox.createDiv("my-wc-stepper-controls");
    const rMinusBtn = rControls.createEl("button", {
      cls: "my-wc-step-btn",
      text: `−${stepDelta}`,
      attr: { type: "button" },
    });
    const maxInputVal = isTimed ? 7200 : 600;
    const rInput = rControls.createEl("input", {
      cls: "my-wc-step-input",
      attr: {
        type: "number",
        inputmode: "numeric",
        min: "1",
        max: String(maxInputVal),
        step: "1",
      },
    });
    rInput.value = String(draft.draftReps || (isTimed ? 30 : 10));
    const rPlus1Btn = rControls.createEl("button", {
      cls: "my-wc-step-btn",
      text: `+${stepDelta}`,
      attr: { type: "button" },
    });

    const applyReps = (nextR: number) => {
      const clean = Math.max(1, Math.min(maxInputVal, Math.round(nextR)));
      draft.draftReps = clean;
      rInput.value = String(clean);
      this.plugin.requestSaveSettings();
    };
    rMinusBtn.onclick = () =>
      applyReps((Number(rInput.value) || stepDelta) - stepDelta);
    rPlus1Btn.onclick = () =>
      applyReps((Number(rInput.value) || 0) + stepDelta);
    rInput.oninput = () => {
      const n = Math.round(Number(rInput.value));
      if (Number.isFinite(n) && n >= 1) {
        draft.draftReps = n;
        this.plugin.requestSaveSettings();
      }
    };

    const submitBtn = loggerCard.createEl("button", {
      cls: "mod-cta my-wc-primary-btn",
      text: `Записать подход · отдых ${formatSecondsMMSS(draft.restDurationSec || 120)}`,
      attr: { type: "button" },
    });

    const doSubmitSet = async () => {
      if (submitBtn.disabled) return;
      this.plugin.timer.unlockAudioOnUserGesture();

      const repsVal = Math.round(Number(rInput.value));
      if (!Number.isFinite(repsVal) || repsVal < 1 || repsVal > maxInputVal) {
        new Notice(`Укажи значение от 1 до ${maxInputVal}.`);
        return;
      }
      const weightVal =
        usesWeight && wInput
          ? Math.max(0, Number(String(wInput.value).replace(",", ".")) || 0)
          : 0;

      submitBtn.disabled = true;
      try {
        const prevBestOnSameWeight =
          this.prevRef && Math.abs(this.prevRef.weight - weightVal) < 0.01
            ? this.prevRef.allTimeBestForExactWeight
            : 0;
        const currentSessionBest = session.loggedSets
          .filter(
            (s) =>
              s.name === selectedExName &&
              normalizeVariantName(s.variant) === selectedVariant &&
              Math.abs(s.weight - weightVal) < 0.01
          )
          .reduce((m, s) => Math.max(m, s.reps), 0);
        const isRecordEligible =
          exMeta.field !== "секунды" && Boolean(exMeta.trackRecords);
        const baselineBest = Math.max(prevBestOnSameWeight, currentSessionBest);
        const isNewRecord =
          isRecordEligible && baselineBest > 0 && repsVal > baselineBest;

        const restToStart = draft.restDurationSec || 120;

        await appendSetToWorkoutFile(
          this.app,
          this.plugin.settings,
          this.plugin.programStore,
          session,
          selectedExName,
          repsVal,
          weightVal,
          selectedVariant
        );

        draft.customWeight = weightVal;
        draft.draftReps = repsVal;

        let switchedToNextMsg = "";
        if (activePlanItem) {
          const doneNow =
            this.countDoneSetsForPlanItem(session, activePlanItem) + 1;
          if (doneNow >= activePlanItem.sets) {
            const curIdx = draft.plannedExercises.findIndex(
              (p) => p.id === activePlanItem.id
            );
            const nextItem = draft.plannedExercises
              .slice(curIdx + 1)
              .find(
                (p) => this.countDoneSetsForPlanItem(session, p) < p.sets
              );
            if (nextItem) {
              draft.selectedPlanItemId = nextItem.id;
              draft.selectedExName = nextItem.name;
              draft.selectedVariant = normalizeVariantName(nextItem.variant);
              draft.customWeight = nextItem.weight;
              draft.restDurationSec = nextItem.rest;
              this.shouldSyncRepsFromRef = true;
              switchedToNextMsg = ` · далее: ${nextItem.name}${formatVariantLabel(nextItem.variant)}`;
            }
          }
        }

        this.plugin.timer.start(session.path, restToStart);

        const updatedSession = await hydrateWorkoutSession(this.app, session);
        const lastLogged =
          updatedSession.loggedSets[updatedSession.loggedSets.length - 1];
        this.lastRecordSetLineIndex =
          isNewRecord && lastLogged ? lastLogged.lineIndex : null;

        const recordBadge = isNewRecord ? " 🏆 НОВЫЙ РЕКОРД!" : "";
        new Notice(
          `Записано: ${selectedExName} — ${repsVal} ${exMeta.unit}` +
            (weightVal > 0 ? ` (+${weightVal} кг)` : "") +
            recordBadge +
            switchedToNextMsg
        );
        await this.refreshAll();
      } catch (err: unknown) {
        new Notice(
          "Ошибка записи подхода: " +
            (err instanceof Error ? err.message : String(err))
        );
        submitBtn.disabled = false;
      }
    };

    submitBtn.onclick = () => void doSubmitSet();

// 4. Выполненные подходы за сегодня (сгруппированы по упражнениям)
    const setsSection = this.setsHostEl.createDiv("my-wc-sets-section");
    const setsHead = setsSection.createDiv("my-wc-sets-head");
    setsHead.createSpan({
      cls: "my-wc-sets-title",
      text: `Выполнено · ${session.loggedSets.length}`,
    });

    if (session.loggedSets.length > 0) {
      const grouped = new Map<
        string,
        {
          name: string;
          variant: string;
          weight: number;
          unit: string;
          sum: number;
          items: typeof session.loggedSets;
        }
      >();

      for (const s of session.loggedSets) {
        const meta = getExerciseMeta(s.name, this.plugin.programStore);
        const normVar = normalizeVariantName(s.variant);
        const key = `${s.name}__${normVar}__${s.weight}`;
        let group = grouped.get(key);
        if (!group) {
          group = {
            name: s.name,
            variant: normVar,
            weight: s.weight,
            unit: meta.unit,
            sum: 0,
            items: [],
          };
          grouped.set(key, group);
        }
        group.sum += s.reps;
        group.items.push(s);
      }

      const groupsList = setsSection.createDiv("my-wc-groups-list");
      for (const g of grouped.values()) {
        const row = groupsList.createDiv("my-wc-group-row");
        const rowHead = row.createDiv("my-wc-group-head");
        const nameWrap = rowHead.createDiv("my-wc-group-name");
        nameWrap.createSpan({ text: `${g.name}${formatVariantLabel(g.variant)}` });
        if (g.weight > 0) {
          nameWrap.createSpan({
            cls: "my-wc-group-weight",
            text: `+${g.weight} кг`,
          });
        }
        rowHead.createSpan({
          cls: "my-wc-group-total",
          text: `${g.sum} ${g.unit}`,
        });

        const pillsList = row.createDiv("my-wc-sets-list");
        for (const s of g.items) {
          const isPR = this.lastRecordSetLineIndex === s.lineIndex;
          const pill = pillsList.createDiv(
            "my-wc-set-pill" + (isPR ? " is-record" : "")
          );
          pill.createSpan({ text: `${s.reps}${isPR ? " 🏆" : ""}` });

          const delBtn = pill.createEl("button", {
            cls: "my-wc-set-del",
            attr: { type: "button", title: "Удалить подход" },
          });
          setIcon(delBtn, "x");
          delBtn.onclick = async () => {
            delBtn.disabled = true;
            try {
              await deleteSetFromWorkoutFile(
                this.app,
                session.file,
                s.lineIndex,
                s
              );
            } catch (err: unknown) {
              new Notice(
                "Ошибка удаления подхода: " +
                  (err instanceof Error ? err.message : String(err))
              );
            }
            await this.refreshAll();
          };
        }
      }
    }
  }
}
