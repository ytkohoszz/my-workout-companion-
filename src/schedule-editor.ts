import { Notice } from "obsidian";
import type MyWorkoutCompanionPlugin from "./main";
import { MUSCLE_GROUPS, MuscleGroup } from "./types";

export class CatalogAndTemplatesEditor {
  private plugin: MyWorkoutCompanionPlugin;
  private hostEl: HTMLElement;
  private newExName = "";
  private newExField: "повторы" | "секунды" = "повторы";
  private newExUseWeight = true;
  private newExTrackRecords = false;
  private newExPrimary: MuscleGroup[] = [];
  private newExSecondary: MuscleGroup[] = [];
  private openMuscleEditors = new Set<string>();

  private renderMusclePicker(
    parent: HTMLElement,
    primary: MuscleGroup[],
    secondary: MuscleGroup[],
    onChange: (nextPrimary: MuscleGroup[], nextSecondary: MuscleGroup[]) => void
  ): void {
    const picker = parent.createDiv("my-wc-muscle-picker");
    picker.createSpan({
      cls: "my-wc-muscle-hint",
      text: "Мышцы (1× осн., 2× втор.):",
    });
    const chipsWrap = picker.createDiv("my-wc-muscle-chips");
    let curPrimary = [...primary];
    let curSecondary = [...secondary];

    for (const mg of MUSCLE_GROUPS) {
      const chip = chipsWrap.createEl("button", {
        cls:
          "my-wc-muscle-chip" +
          (curPrimary.includes(mg)
            ? " is-primary"
            : curSecondary.includes(mg)
              ? " is-secondary"
              : ""),
        text: mg,
        attr: { type: "button" },
      });
      chip.onclick = () => {
        if (!curPrimary.includes(mg) && !curSecondary.includes(mg)) {
          curPrimary = [...curPrimary, mg];
        } else if (curPrimary.includes(mg)) {
          curPrimary = curPrimary.filter((m) => m !== mg);
          curSecondary = [...curSecondary, mg];
        } else {
          curSecondary = curSecondary.filter((m) => m !== mg);
        }
        chip.toggleClass("is-primary", curPrimary.includes(mg));
        chip.toggleClass("is-secondary", curSecondary.includes(mg));
        onChange(curPrimary, curSecondary);
      };
    }
  }

  constructor(plugin: MyWorkoutCompanionPlugin, hostEl: HTMLElement) {
    this.plugin = plugin;
    this.hostEl = hostEl;
  }

  render(): void {
    this.hostEl.empty();

    this.hostEl.createEl("h3", { text: "Каталог упражнений (program.json)" });
    const catCard = this.hostEl.createDiv("my-wc-set-card");
    catCard.createDiv({
      cls: "my-wc-set-subtitle",
      text: "Отмеченные галочкой упражнения показываются как быстрые кнопки добавления прямо в окне тренировки. Все остальные также доступны в выпадающем списке.",
    });

    const addRow = catCard.createDiv("my-wc-set-ex-row");
    const nameInp = addRow.createEl("input", {
      cls: "my-wc-set-target",
      attr: {
        type: "text",
        placeholder: "Название нового упражнения…",
        value: this.newExName,
      },
    });
    nameInp.oninput = () => {
      this.newExName = nameInp.value;
    };

    const kindSel = addRow.createEl("select", { cls: "dropdown" });
    kindSel.createEl("option", {
      value: "повторы",
      text: "Повторения (повт.)",
    });
    const secOpt = kindSel.createEl("option", {
      value: "секунды",
      text: "Время (секунды, с)",
    });
    if (this.newExField === "секунды") secOpt.selected = true;

    const addWeightLbl = addRow.createEl("label", {
      cls: "my-wc-inline-check",
    });
    const addWeightChk = addWeightLbl.createEl("input", {
      attr: { type: "checkbox" },
    });
    addWeightChk.checked = this.newExUseWeight;
    addWeightLbl.createSpan({ text: "Доп. вес" });
    addWeightChk.onchange = () => {
      this.newExUseWeight = addWeightChk.checked;
    };

    const addRecLbl = addRow.createEl("label", {
      cls: "my-wc-inline-check",
      attr: { title: "Учитывать упражнение в таблице рекордов" },
    });
    const addRecChk = addRecLbl.createEl("input", {
      attr: { type: "checkbox" },
    });
    addRecChk.checked = this.newExTrackRecords && this.newExField !== "секунды";
    addRecChk.disabled = this.newExField === "секунды";
    addRecLbl.createSpan({ text: "Рекорды" });
    addRecChk.onchange = () => {
      this.newExTrackRecords = addRecChk.checked;
    };

    kindSel.onchange = () => {
      this.newExField = kindSel.value === "секунды" ? "секунды" : "повторы";
      this.newExUseWeight = this.newExField !== "секунды";
      addWeightChk.checked = this.newExUseWeight;
      if (this.newExField === "секунды") {
        this.newExTrackRecords = false;
        addRecChk.checked = false;
        addRecChk.disabled = true;
      } else {
        addRecChk.disabled = false;
      }
    };

    const addBtn = addRow.createEl("button", {
      cls: "mod-cta my-wc-btn",
      text: "+ Добавить",
      attr: { type: "button" },
    });
    addBtn.onclick = () => {
      const clean = this.newExName.trim();
      if (!clean) {
        new Notice("Введи название упражнения.");
        return;
      }
      const created = this.plugin.programStore.addCustomExercise(
        clean,
        this.newExField,
        this.newExUseWeight,
        this.newExPrimary,
        this.newExSecondary,
        this.newExTrackRecords
      );
      this.newExName = "";
      this.newExField = "повторы";
      this.newExUseWeight = true;
      this.newExTrackRecords = false;
      this.newExPrimary = [];
      this.newExSecondary = [];
      new Notice(`Добавлено упражнение: «${created?.name ?? clean}»`);
      this.render();
    };

    this.renderMusclePicker(
      addRow,
      this.newExPrimary,
      this.newExSecondary,
      (p, s) => {
        this.newExPrimary = p;
        this.newExSecondary = s;
      }
    );

    const catList = catCard.createDiv("my-wc-set-ex-list");
    for (const item of this.plugin.programStore.getCatalog()) {
      const row = catList.createDiv("my-wc-set-ex-row");

      const quickChk = row.createEl("input", {
        attr: {
          type: "checkbox",
          title: "Показывать как быструю кнопку в конструкторе тренировки",
        },
      });
      quickChk.checked = Boolean(item.isQuickBase || item.isCustom);
      quickChk.onchange = () => {
        this.plugin.programStore.toggleQuickButton(item.name, quickChk.checked);
      };

      const nameCol = row.createDiv("my-wc-set-cat-col");
      nameCol.createSpan({
        cls: "my-wc-set-cat-name",
        text: `${item.name} · ${item.unit}${item.isCustom ? " · своё" : ""}`,
      });
      const primList = item.primaryMuscles ?? [];
      const secList = item.secondaryMuscles ?? [];
      const summaryParts: string[] = [];
      if (primList.length) summaryParts.push(primList.join(", "));
      if (secList.length) summaryParts.push(`(${secList.join(", ")})`);
      const muscleSummaryEl = nameCol.createSpan({
        cls: "my-wc-set-muscle-summary",
        text: summaryParts.length ? summaryParts.join(" · ") : "Мышцы не указаны",
      });

      const isOpen = this.openMuscleEditors.has(item.name);
      const musclesBtn = row.createEl("button", {
        cls: "my-wc-btn" + (isOpen ? " is-subtle-cta" : ""),
        text: "Мышцы",
        attr: { type: "button" },
      });
      musclesBtn.onclick = () => {
        if (this.openMuscleEditors.has(item.name)) {
          this.openMuscleEditors.delete(item.name);
        } else {
          this.openMuscleEditors.add(item.name);
        }
        this.render();
      };

      const weightLbl = row.createEl("label", {
        cls: "my-wc-inline-check",
        attr: { title: "Показывать поле доп. веса для этого упражнения" },
      });
      const weightChk = weightLbl.createEl("input", {
        attr: { type: "checkbox" },
      });
      weightChk.checked =
        item.useWeight !== undefined ? item.useWeight : item.field !== "секунды";
      weightLbl.createSpan({ text: "Вес" });
      weightChk.onchange = () => {
        this.plugin.programStore.toggleUseWeight(item.name, weightChk.checked);
      };

      if (item.field !== "секунды") {
        const recLbl = row.createEl("label", {
          cls: "my-wc-inline-check",
          attr: { title: "Учитывать в таблице рекордов и уведомлениях о PR" },
        });
        const recChk = recLbl.createEl("input", {
          attr: { type: "checkbox" },
        });
        recChk.checked = Boolean(item.trackRecords);
        recLbl.createSpan({ text: "Рекорды" });
        recChk.onchange = () => {
          this.plugin.programStore.toggleTrackRecords(item.name, recChk.checked);
        };
      }

      const delBtn = row.createEl("button", {
        cls: "my-wc-btn",
        text: "✕",
        attr: { type: "button", title: "Убрать из каталога" },
      });
      delBtn.onclick = () => {
        this.plugin.programStore.removeExerciseFromCatalog(item.name);
        this.render();
      };

      if (isOpen) {
        this.renderMusclePicker(
          row,
          primList,
          secList,
          (nextP, nextS) => {
            this.plugin.programStore.setExerciseMuscles(item.name, nextP, nextS);
            const parts: string[] = [];
            if (nextP.length) parts.push(nextP.join(", "));
            if (nextS.length) parts.push(`(${nextS.join(", ")})`);
            muscleSummaryEl.setText(
              parts.length ? parts.join(" · ") : "Мышцы не указаны"
            );
          }
        );
      }
    }

    const actions = catCard.createDiv("my-wc-set-actions");
    const resetBtn = actions.createEl("button", {
      cls: "my-wc-btn",
      text: "↺ Восстановить базовый каталог",
      attr: { type: "button" },
    });
    resetBtn.onclick = () => {
      this.plugin.programStore.resetCatalogToDefaults();
      new Notice("Базовый каталог упражнений восстановлен.");
      this.render();
    };
  }
}
