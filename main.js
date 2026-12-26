/* 3D Graph (2026-12-26): Obsidian's graph in three dimensions, and
   file types in both graphs, each with a toggle in Settings > 3D Graph.

   The File types tweak was the Graph group of Interface Tweaks 3.5.0; it
   moved here the same day, and for one version (1.0.0) this plugin was
   called Graph Tweaks. The settings framework and a few helpers are also in
   our other plugins (obsidian-interface-tweaks, obsidian-md-minimap,
   obsidian-vault-tweaks). Each works alone: such code is copied into each
   between "// ---- shared: <name>" marker comments and kept identical,
   which the vault's .verificare/plugin_shared_check.py checks.

   How a toggle works: a tweak's CSS is a <style> element, present in the
   page only while its toggle is on, and its code (GraphFileTypes,
   Graph3dViews) follows the toggle too. Turning it off or disabling the
   plugin gives every open graph back to Obsidian at once.

   Why the CSS lives here and not in .css files: Obsidian Sync copies only
   manifest.json, main.js, styles.css and data.json of a plugin (isPluginFile,
   Obsidian 1.15.0 app.js), so a css/ folder would not reach other devices.

   ## The tweaks

   3D graph (2026-12-26): a graph tab in three dimensions, global or local,
   run by Obsidian's own graph engine; details above graph3dWorker.

   File types in the graph (2026-12-26): a "File types" section in the graph
   view's own settings panel, with a button that opens it: show or hide,
   color and count per kind of file, and a list of kinds the user can edit;
   details above GRAPH_NOTE_KIND and class GraphFileTypes. The same choices
   are in the File types tab of the settings (GraphSettingTab).

   ## Files and checking a change

   Settings are read and written with loadData() / saveData(): the file
   data.json beside this one. The settings keys are the `key` fields of the
   GROUPS table, plus GRAPH_CHOICES_KEY for the choices made in the graph.

   There is no node on this machine. `gjs main.js` parses the whole file
   before running it: a SyntaxError means broken code, while
   "ReferenceError: require is not defined" means the syntax is fine.
   The pure functions have gjs tests in the repository,
   obsidian-3d-graph/tests/ (not tracked there):
   tests/run_tests.sh [main.js] runs them, on this copy before an export.
   Every commit of the repository (the vault's .export/plugin_export.py
   makes them) raises the version in manifest.json, in "version" and at
   the end of "description", and starts its message with it (2026-12-02): the minor number when the commit adds or changes a feature
   (1.0.0 -> 1.1.0), only the patch number when it holds fixes alone
   (1.1.0 -> 1.1.1). */
const { Plugin, PluginSettingTab, Setting, Notice, debounce, setIcon, Modal, SearchComponent, setTooltip, ItemView, Keymap } = require("obsidian");

// ---- shared: core-plugin (keep identical in obsidian-interface-tweaks, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
/* A core plugin, on. id = its key in .obsidian/core-plugins.json.
   app.internalPlugins.getEnabledPluginById returns the plugin only while it
   is on (internal, Obsidian 1.15.1 app.js). */
const corePlugin = (id, name) => ({
  id,
  text: `the core ${name} plugin`,
  isMet: (app) => !!app.internalPlugins.getEnabledPluginById(id),
});
// ---- end shared: core-plugin ----

// ---- shared: css-string (keep identical in obsidian-interface-tweaks, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
// A key as the inside of a double-quoted CSS string: a backslash or a quote would end it early
const cssStringContent = (text) => text.replace(/[\\"]/g, "\\$&");
// ---- end shared: css-string ----

// ---- shared: window-frames (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
/* Popout windows (2026-12-01: a note in a popout kept a blank
   minimap). A tab dragged out or opened in a new window lives in another
   window, with its own rendering: frames, ResizeObserver and computed style
   must come from that window, or they never see its elements change size.
   Obsidian gives every node its window as el.win (1.15.1 app.js: Node.win =
   this.doc.defaultView || window), and fires the workspace events
   "window-open" and "window-close" (app.js) around a popout. */
const windowOf = (el) => el.win ?? window;

/* One requestAnimationFrame per window for a set of changed items (tabs):
   each item is handled by its own window's next frame, once, however many
   times it was asked for. run(item, flag) does the work; flag is true if
   any of the requests for that item asked for it (e.g. a full repaint). */
class WindowFrames {
  constructor(run) {
    this.run = run;
    this.pending = new Map(); // window -> Map(item -> flag): what its next frame handles
    this.requests = new Map(); // window -> its pending requestAnimationFrame id
  }

  request(win, item, flag = false) {
    let items = this.pending.get(win);
    if (!items) {
      items = new Map();
      this.pending.set(win, items);
    }
    items.set(item, flag || items.get(item) === true);
    if (this.requests.has(win)) return;
    const id = win.requestAnimationFrame(() => {
      this.requests.delete(win);
      const due = this.pending.get(win) ?? new Map();
      this.pending.delete(win);
      for (const [dueItem, dueFlag] of due) this.run(dueItem, dueFlag);
    });
    this.requests.set(win, id);
  }

  /* Drop an item (its tab closed); a window left with nothing to do loses
     its request, so a closed popout is not kept alive by it */
  forget(item) {
    for (const [win, items] of [...this.pending]) {
      items.delete(item);
      if (items.size > 0) continue;
      this.pending.delete(win);
      if (this.requests.has(win)) win.cancelAnimationFrame(this.requests.get(win));
      this.requests.delete(win);
    }
  }

  cancelAll() {
    for (const [win, id] of this.requests) win.cancelAnimationFrame(id);
    this.requests.clear();
    this.pending.clear();
  }
}
// ---- end shared: window-frames ----

// ---- shared: styled-tooltips (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
/* Tooltips with a layout (2026-12-02): the word count's counts
   (obsidian-interface-tweaks) and the settings' full explanations. A tooltip's text is plain (setText,
   1.15.1 app.js), so its lines cannot be styled by CSS alone. A tooltip
   created with STYLED_TOOLTIP_CLASS (setTooltip's classes option) is
   rebuilt as one element per line: left-aligned, a block title (a line
   ending in ":") bold in the accent colour, a check or an x at a line's
   end green or red, an empty line kept one line
   tall. Obsidian adds the tooltip to document.body, or sets new text in
   the one already shown; both are childList changes, which the observers
   see as a microtask, before the next paint. Same lines and font size, so
   the tooltip keeps the size Obsidian placed it by. Inline styles, so it
   needs no tweak's CSS to be on. Always on: only body's own children are
   watched (not its subtree, which would see every change in the app).
   Each plugin of the split runs its own copy: the first one to see a
   tooltip rebuilds it, and the others find no text left to rebuild
   (styleTooltip), so they work alone and together. */
const STYLED_TOOLTIP_CLASS = "interface-tweaks-styled-tooltip";

class StyledTooltips {
  constructor(plugin) {
    this.tooltipEl = null; // the styled tooltip being watched for new text
    this.bodyObserver = new MutationObserver((mutations) => this.onBodyChange(mutations));
    this.tooltipObserver = new MutationObserver(() => this.styleTooltip(this.tooltipEl));
    this.bodyObserver.observe(document.body, { childList: true });
    plugin.register(() => {
      this.bodyObserver.disconnect();
      this.tooltipObserver.disconnect();
    });
  }

  // A styled tooltip was added: style it and watch it for new text while it shows
  onBodyChange(mutations) {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement) || !node.classList.contains(STYLED_TOOLTIP_CLASS)) continue;
        this.tooltipObserver.disconnect();
        this.tooltipEl = node;
        this.styleTooltip(node);
        this.tooltipObserver.observe(node, { childList: true });
      }
    }
  }

  // Rebuild the text as lines (see above); the arrow element Obsidian adds stays last
  styleTooltip(tooltipEl) {
    if (!tooltipEl?.classList.contains(STYLED_TOOLTIP_CLASS)) return;
    const textNodes = [...tooltipEl.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE);
    if (textNodes.length === 0) return; // already rebuilt: this was our own change
    const text = textNodes.map((node) => node.textContent).join("");
    for (const node of textNodes) node.remove();
    tooltipEl.style.textAlign = "left";
    const arrowEl = tooltipEl.querySelector(".tooltip-arrow");
    for (const line of text.split("\n")) {
      // A no-break space keeps an empty line one line tall
      const lineEl = createDiv({ text: line === "" ? " " : line });
      // A requirement line ends in a check or an x (TweaksSettingTab.requirementLines): green or red
      const endMark = [MET_MARK, MISSING_MARK].find((mark) => line.endsWith(` ${mark}`));
      if (endMark) {
        lineEl.setText(line.slice(0, -endMark.length));
        const markEl = lineEl.createSpan({ text: endMark });
        markEl.style.color = endMark === MET_MARK ? "var(--text-success)" : "var(--text-error)";
      }
      if (line.endsWith(":")) {
        lineEl.style.fontWeight = "var(--font-bold)";
        lineEl.style.color = "var(--text-accent)";
      }
      tooltipEl.insertBefore(lineEl, arrowEl);
    }
  }
}
// ---- end shared: styled-tooltips ----

// ---- shared: settings-tab (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
/* The settings framework, the same in each plugin of the split (2026-12-02, ticket #45): a tab row of groups, info buttons, the
   reset-all modal, requirement lines. Each plugin defines, outside this
   block, GROUPS (its settings), ITEMS and DEFAULTS (built from GROUPS)
   and RESET_ALL_TEXT (the warning in the reset-all modal); the tab reads
   plugin.settings, plugin.save() and plugin.manifest.name. */

/* GROUPS: every tweak, grouped as in the settings tab. The settings tab, the
   defaults and the <style> elements are all built from this table, so a new
   tweak is one new item there (plus its CSS builder or its code).

   An item:
   - key: its name in the settings (data.json);
   - name, desc: the texts of its row in the settings tab;
   - type: "dropdown" for a choice from `options` (value: label); without a
     type the item is an on/off toggle;
   - default: the dropdown's starting option; for a toggle, `false` starts it
     off (a toggle without `default` starts on);
   - css: a function (settings) => CSS text, in the page while the item is on;
   - sliders, texts: numbers and text fields shown under the toggle while it
     is on, each with its own key, name and default (a slider also unit, min,
     max, step; a text field also desc). */

const MET_MARK = "✓"; // check mark
const MISSING_MARK = "✗"; // ballot x

// Key of the per-note flags in data.json (NoteFlags): not settings, so Reset all keeps them
const NOTE_STATE_KEY = "noteState";

// The sliders, text fields and dropdowns shown under an item's toggle
const subSettings = (item) => [...(item.sliders || []), ...(item.texts || []), ...(item.dropdowns || [])];

const SUB_SETTING_INDENT = "2em"; // sliders, text fields and dropdowns sit indented under their toggle
const SUB_SETTING_BAR = "3px solid var(--interactive-accent)"; // left edge that ties a sub-setting to its toggle
const TEXT_INPUT_WIDTH = "22em";
const RESET_ICON = "lucide-rotate-ccw";
const MISSING_PLUGIN_OPACITY = "0.5"; // a row with a missing requirement

const TAB_GAP = "6px"; // space between the tab buttons
const TAB_BAR_MARGIN = "12px"; // space under the search bar and under the tab bar
const ACTIVE_TAB_CLASS = "mod-cta"; // Obsidian's accent button (1.15.1 app.css)
const INFO_ICON = "info"; // the button whose tooltip holds a setting's full explanation (Lucide, in Obsidian 1.15.1)
const INFO_TOOLTIP_DELAY_MS = 500; // hover time before that tooltip shows (2026-12-02)
const WIDE_TOOLTIP_CLASS = "mod-wide"; // Obsidian's wider tooltip, 400 px (1.15.1 app.css: .tooltip.mod-wide)
const WARNING_BUTTON_CLASS = "mod-warning"; // Obsidian's red button (1.15.1 app.css: button.mod-warning)
const SLIDER_SAVE_DELAY_MS = 300; // a dragged slider is saved once it rests this long (saveSliderSoon)

/* The confirmation asked after a click on "Reset all settings" (2026-12-01: a red button, checked after the press). An Obsidian Modal, not
   window.confirm(), so it looks like the rest of the app. onConfirm runs only
   on the red button; Cancel, Esc or a click outside close it with no change. */
class ResetAllModal extends Modal {
  // pluginName: shown in the title (the plugin's manifest name)
  constructor(app, pluginName, onConfirm) {
    super(app);
    this.pluginName = pluginName;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    this.titleEl.setText(`Reset all ${this.pluginName} settings?`);
    this.contentEl.createEl("p", { text: RESET_ALL_TEXT }); // each plugin's own warning
    const buttons = this.contentEl.createDiv({ cls: "modal-button-container" }); // Obsidian's modal button row
    buttons.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    const confirmButton = buttons.createEl("button", { text: "Reset all", cls: WARNING_BUTTON_CLASS });
    confirmButton.addEventListener("click", async () => {
      this.close();
      await this.onConfirm();
    });
  }

  onClose() {
    this.contentEl.empty();
  }
}

/* A setting's explanation as text: GROUPS gives it as an array of lines
   (what it does, then titled blocks, "" between blocks); "" for none */
const descText = (desc) => (Array.isArray(desc) ? desc.join("\n") : desc || "");

// Whether a search finds this item: its group, name, description or a sub-setting's name
function itemMatches(group, item, query) {
  const texts = [group.name, item.name, item.short || "", descText(item.desc), ...subSettings(item).map((sub) => sub.name)];
  return texts.some((text) => text.toLowerCase().includes(query));
}

/* The plugin's tab in Settings, drawn from GROUPS (2026-11-22:
   one tab per group, so each page stays short). At the top, always shown
   (2026-12-01): a search field over every group and a red "Reset all
   settings" button. Under it the body (bodyEl): with an empty search, a bar
   with one button per group, then the open group's items; with a search, the
   matching items of every group under their group's heading. A row per item,
   and under an item that is on, a row per dropdown, text field and slider,
   each with a reset button. The open tab and the search text are remembered
   while Obsidian runs (activeGroup, query), not saved. Typing redraws only
   the body, so the search field keeps the focus. 2026-12-02: the
   tabs stand in one row (addTabBar); every row
   shows a one-line summary, and its info button the full explanation on
   hover (describeRow). */
class TweaksSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.activeGroup = 0; // index in GROUPS of the open tab
    this.query = ""; // text in the search field
    this.bodyEl = null; // everything under the top bar, redrawn by drawBody()
    this.itemsEl = null; // where the setting rows go (the body)
    this.sliderSaveTimer = null; // pending save of a dragged slider (saveSliderSoon)
  }

  /* Obsidian calls hide() when the tab is left, the Settings window closes
     or the tab is removed (1.15.1 app.js: closeActiveTab and openTab call
     tab.hide()): a slider save still waiting is done now, never lost */
  hide() {
    this.flushSliderSave();
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    this.addTopBar();
    this.bodyEl = containerEl.createDiv();
    this.drawBody();
  }

  // Search field and reset button: built once per display(), never by drawBody()
  addTopBar() {
    const bar = this.containerEl.createDiv();
    bar.style.display = "flex";
    bar.style.alignItems = "center";
    bar.style.gap = TAB_GAP;
    bar.style.marginBottom = TAB_BAR_MARGIN;

    const search = new SearchComponent(bar)
      .setPlaceholder("Search all settings")
      .setValue(this.query)
      .onChange((value) => {
        this.query = value;
        this.drawBody();
      });
    search.containerEl.style.flexGrow = "1"; // the field takes the width the button leaves

    const resetButton = bar.createEl("button", { text: "Reset all settings", cls: WARNING_BUTTON_CLASS });
    resetButton.addEventListener("click", () => new ResetAllModal(this.app, this.plugin.manifest.name, () => this.resetAll()).open());
  }

  // With a search: the matches of every group. Without: the tab bar, then the open group's settings
  drawBody() {
    this.bodyEl.empty();
    this.itemsEl = this.bodyEl;
    const query = this.query.trim().toLowerCase();
    if (query) {
      this.drawSearchResults(query);
      return;
    }
    this.addTabBar();
    for (const item of GROUPS[this.activeGroup].items) this.addItem(item);
  }

  // Matching items of every group, each group under its own heading
  drawSearchResults(query) {
    let found = 0;
    for (const group of GROUPS) {
      const items = group.items.filter((item) => itemMatches(group, item, query));
      if (items.length === 0) continue;
      found += items.length;
      new Setting(this.itemsEl).setName(group.name).setHeading();
      for (const item of items) this.addItem(item);
    }
    if (found === 0) this.itemsEl.createEl("p", { text: `No setting matches "${this.query.trim()}".` });
  }

  addItem(item) {
    this.addMainRow(item);
    // Sub-settings only while the toggle is on, indented under it
    if (!this.plugin.settings[item.key]) return;
    for (const dropdown of item.dropdowns || []) this.addDropdownRow(dropdown);
    for (const textField of item.texts || []) this.addTextRow(textField);
    for (const slider of item.sliders || []) this.addSliderRow(slider);
  }

  /* Every key back to DEFAULTS. The settings object is changed in place, not
     replaced, so any code that read plugin.settings earlier sees the new values. */
  async resetAll() {
    const settings = this.plugin.settings;
    const noteState = settings[NOTE_STATE_KEY]; // per-note flags are not settings (NoteFlags): kept
    for (const key of Object.keys(settings)) delete settings[key];
    Object.assign(settings, DEFAULTS);
    if (noteState) settings[NOTE_STATE_KEY] = noteState;
    await this.plugin.save();
    this.display();
    new Notice(`${this.plugin.manifest.name}: all settings reset to their defaults.`);
  }

  /* One button per group, in one row, in GROUPS order (2026-12-02);
     the open one is highlighted, a click opens another. A narrow
     window wraps the buttons instead of overflowing. */
  addTabBar() {
    const bar = this.bodyEl.createDiv();
    bar.style.display = "flex";
    bar.style.flexWrap = "wrap";
    bar.style.alignItems = "center";
    bar.style.gap = TAB_GAP;
    bar.style.marginBottom = TAB_BAR_MARGIN;
    GROUPS.forEach((group, index) => {
      const button = bar.createEl("button", { text: group.name });
      if (index === this.activeGroup) button.addClass(ACTIVE_TAB_CLASS);
      button.addEventListener("click", () => {
        this.activeGroup = index;
        this.display();
      });
    });
  }

  async setAndSave(key, value) {
    this.plugin.settings[key] = value;
    await this.plugin.save();
  }

  // The item's own row: a dropdown, or else a toggle, with its explanation (describeRow)
  addMainRow(item) {
    const row = new Setting(this.itemsEl).setName(item.name);
    this.describeRow(row, item.short, [...(item.desc || []), ...this.requirementLines(item)]);
    if (item.type === "dropdown") {
      row.addDropdown((dropdown) =>
        dropdown
          .addOptions(item.options)
          .setValue(this.plugin.settings[item.key])
          .onChange((value) => this.setAndSave(item.key, value))
      );
    } else {
      row.addToggle((toggle) =>
        toggle.setValue(this.plugin.settings[item.key]).onChange(async (value) => {
          await this.setAndSave(item.key, value);
          if (subSettings(item).length > 0) this.display(); // show or hide its sub-settings
        })
      );
    }
    this.markRequirements(row, item);
  }

  /* The requirements of a tweak (see `requires` above GROUPS) as tooltip
     lines, after its explanation (2026-12-02: moved from the title
     into the info button): a "Requires:" block and an "Optional:" block
     ("docx with X", for a `part`), each line ending in a check or an x,
     which StyledTooltips colours green or red. Checked each time the tab
     is drawn, so reopening the tab is enough. */
  requirementLines(item) {
    if (!item.requires) return [];
    const mark = (requirement) => (requirement.isMet(this.app) ? MET_MARK : MISSING_MARK);
    const required = item.requires.filter((requirement) => !requirement.part);
    const optional = item.requires.filter((requirement) => requirement.part);
    const lines = [];
    if (required.length > 0) {
      lines.push("", "Requires:", ...required.map((requirement) => `${requirement.text} ${mark(requirement)}`));
    }
    if (optional.length > 0) {
      lines.push(
        "",
        "Optional:",
        ...optional.map((requirement) => `${requirement.part} with ${requirement.text} ${mark(requirement)}`)
      );
    }
    return lines;
  }

  /* A missing requirement that is not a `part` dims the row and locks its
     toggle (2026-12-01); the saved value is kept, so the tweak works
     again once the requirement is back. Obsidian's CSS gives a disabled
     setting row no look of its own, hence the opacity. */
  markRequirements(row, item) {
    const missing = (item.requires || []).some((requirement) => !requirement.part && !requirement.isMet(this.app));
    if (!missing) return;
    row.settingEl.style.opacity = MISSING_PLUGIN_OPACITY;
    row.setDisabled(true); // Setting.setDisabled also disables the toggle or dropdown
  }

  /* A sub-setting row (dropdown, text field, slider) under its toggle.
     2026-12-01: the indent alone did not show they belong to the
     toggle, because the theme draws each row as its own card. So the whole
     card moves right (margin, not padding) and gets an accent bar on its
     left edge. */
  markSubRow(row) {
    row.settingEl.style.marginInlineStart = SUB_SETTING_INDENT;
    row.settingEl.style.borderInlineStart = SUB_SETTING_BAR;
  }

  /* A row's explanation (2026-12-02: a clean page): one line, the
     summary (short) or else the explanation's first line, cut with "..."
     if the window is narrow; and an info button whose tooltip, after
     INFO_TOOLTIP_DELAY_MS, holds the full explanation (setTooltip's delay
     option, 1.15.1 app.js), laid out by StyledTooltips in Obsidian's wide
     tooltip (mod-wide, 1.15.1 app.css). While searching, the full text
     shows in the row instead, since the match may be in it. Added before
     the row's control, so the button sits left of it. desc: the item's
     explanation, an array of lines (see GROUPS). */
  describeRow(row, short, desc) {
    const full = descText(desc);
    if (!full) return;
    if (this.query.trim()) {
      row.setDesc(full);
      row.descEl.style.whiteSpace = "pre-line"; // keep its line breaks
      return;
    }
    const oneLine = short ?? full.split("\n")[0];
    row.setDesc(oneLine);
    // Nothing more to say (2026-12-02): no info button, and the line may wrap, since nothing else shows the rest
    if (full === oneLine) return;
    const descStyle = row.descEl.style;
    descStyle.whiteSpace = "nowrap";
    descStyle.overflow = "hidden";
    descStyle.textOverflow = "ellipsis";
    row.infoEl.style.minWidth = "0"; // lets the text column shrink below its one-line width, so the "..." shows
    row.addExtraButton((button) =>
      button.setIcon(INFO_ICON).setTooltip(full, {
        delay: INFO_TOOLTIP_DELAY_MS,
        classes: [STYLED_TOOLTIP_CLASS, WIDE_TOOLTIP_CLASS],
      })
    );
  }

  /* A slider's or dropdown's row: "Default: ..." on its line and, when the
     sub-setting has an explanation (desc, lines like an item's), the info
     button with it (2026-12-02) */
  describeSubRow(row, subSetting, defaultText) {
    const line = `Default: ${defaultText}`;
    if (subSetting.desc) {
      this.describeRow(row, line, subSetting.desc);
    } else {
      row.setDesc(line);
    }
  }

  addTextRow(textField) {
    const row = new Setting(this.itemsEl).setName(textField.name);
    this.markSubRow(row);
    this.describeRow(row, textField.short, textField.desc);
    row.addText((text) => {
      text
        .setValue(this.plugin.settings[textField.key])
        .onChange((value) => this.setAndSave(textField.key, value));
      text.inputEl.style.width = TEXT_INPUT_WIDTH;
    });
    this.addResetButton(row, textField);
  }

  // A choice between a few options, under its toggle (e.g. the PDF viewport marker's style)
  addDropdownRow(dropdown) {
    const row = new Setting(this.itemsEl).setName(dropdown.name);
    this.markSubRow(row);
    this.describeSubRow(row, dropdown, dropdown.options[dropdown.default]);
    row.addDropdown((control) =>
      control
        .addOptions(dropdown.options)
        .setValue(this.plugin.settings[dropdown.key])
        .onChange((value) => this.setAndSave(dropdown.key, value))
    );
    this.addResetButton(row, dropdown);
  }

  addSliderRow(slider) {
    // The row's name shows the current value, so it is rebuilt on every change
    const label = () => `${slider.name}: ${this.plugin.settings[slider.key]} ${slider.unit}`;
    const row = new Setting(this.itemsEl).setName(label());
    this.markSubRow(row);
    this.describeSubRow(row, slider, `${slider.default} ${slider.unit}`);
    row.addSlider((control) =>
      control
        .setLimits(slider.min, slider.max, slider.step)
        .setValue(this.plugin.settings[slider.key])
        .setInstant(true)
        .setDynamicTooltip()
        .onChange((value) => {
          this.plugin.settings[slider.key] = value;
          row.setName(label());
          this.plugin.applyCss(); // the look follows the slider at once
          this.saveSliderSoon();
        })
    );
    this.addResetButton(row, slider);
  }

  /* setInstant(true) fires onChange on every step of a drag. Writing
     data.json and rerunning the full apply() each time is wasted work, so
     they wait until the slider rests for SLIDER_SAVE_DELAY_MS. */
  saveSliderSoon() {
    window.clearTimeout(this.sliderSaveTimer);
    this.sliderSaveTimer = window.setTimeout(() => this.flushSliderSave(), SLIDER_SAVE_DELAY_MS);
  }

  // The waiting slider save, if any, done now
  flushSliderSave() {
    if (this.sliderSaveTimer === null) return;
    window.clearTimeout(this.sliderSaveTimer);
    this.sliderSaveTimer = null;
    this.plugin.save();
  }

  // A button that puts a slider, a text field or a dropdown back to its default
  addResetButton(row, subSetting) {
    row.addExtraButton((button) =>
      button
        .setIcon(RESET_ICON)
        .setTooltip("Reset to default")
        .onClick(async () => {
          await this.setAndSave(subSetting.key, subSetting.default);
          this.display();
        })
    );
  }
}
// ---- end shared: settings-tab ----

/* File types in the graph (2026-12-26): the button and the section class
   GraphFileTypesTab puts in the graph's settings panel. The rest
   of their look comes from Obsidian's own classes on them (1.15.1 app.css),
   which show the panel's buttons only while it is closed. */
const CSS_GRAPH_FILE_TYPES = () => `
.graph-controls.is-close .graph-3d-button {
  display: flex;
  margin-top: var(--size-4-2);
}

.graph-3d-section.is-collapsed > .tree-item-children {
  display: none;
}

.graph-3d-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: var(--size-4-2);
  min-height: var(--size-4-8);
  font-size: var(--font-ui-small);
}

.graph-3d-row.is-off .graph-3d-name,
.graph-3d-row.is-off input[type="color"] {
  opacity: 0.45;
}

.graph-3d-row input[type="color"] {
  flex: none;
  /* The size app.css gives the colors of the panel's own Groups section */
  --swatch-width: 18px;
  --swatch-height: 18px;
}

.graph-3d-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The edit and reset icons lie over the count and take its place while the
   pointer is on the row, so they cost the name no width. */
.graph-3d-actions {
  position: absolute;
  inset-inline-end: 0;
  display: flex;
  opacity: 0;
}

.graph-3d-row:hover .graph-3d-actions {
  opacity: 1;
}

.graph-3d-row.has-actions:hover .graph-3d-count {
  visibility: hidden;
}

/* A touch screen has no hover: the icons stay in the row, beside the count */
@media (hover: none) {
  .graph-3d-actions {
    position: static;
    opacity: 1;
  }

  .graph-3d-row.has-actions:hover .graph-3d-count {
    visibility: visible;
  }
}

.graph-3d-count {
  min-width: 4ch;
  text-align: right;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.graph-3d-buttons {
  display: flex;
  gap: var(--size-4-2);
  margin: var(--size-4-2) 0;
}

.graph-3d-buttons button {
  flex: 1;
  padding: 0 var(--size-4-2);
  font-size: var(--font-ui-small);
}
`;

/* The 3D graph's canvases fill the tab; the names' canvas lets the pointer
   through. The button rule is also in CSS_GRAPH_FILE_TYPES: each tweak works
   with the other one off. */
const CSS_GRAPH_3D = () => `
.graph-controls.is-close .graph-3d-button {
  display: flex;
  margin-top: var(--size-4-2);
}

.graph-3d-canvas {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
}

.graph-3d-labels {
  pointer-events: none;
}
`;

const GRAPH_CORE = corePlugin("graph", "Graph view");

// A tab of the settings with no tweak of its own: GraphSettingTab draws the file types in it
const FILE_TYPES_GROUP = { name: "File types", items: [] };

const GROUPS = [
  {
    name: "Graph",
    items: [
      {
        key: "graph3d",
        name: "3D graph",
        short: "The graph view in three dimensions, global and local.",
        desc: [
          "Opens from the ribbon, or with the commands Open 3D graph and Open local 3D graph.",
          "",
          "It has the panel of the 2D graph and shares its settings: filters, groups, display, forces, time-lapse.",
          "",
          "Moving around:",
          "Drag to turn, right-drag or Shift + drag to move, wheel to zoom towards the pointer. Arrow keys turn, + and - zoom.",
          "Click a dot to open it, Shift + click to fly to it, drag it to pull it. Double-click an empty spot to see everything.",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_3D,
      },
      {
        key: "graphFileTypes",
        name: "File types in the graph",
        short: "Show, hide and color each kind of file in the graph view.",
        desc: [
          "Adds a File types section to the graph's own settings, after Filters, and a button beside the gear that opens it.",
          "",
          "Per kind (notes, canvas, images, PDF, audio and video, tags... and the ones you add):",
          "Show or hide it, pick its color, see how many there are. Add file type makes a kind from any file endings.",
          "",
          "For all files: the size of their dots, and hiding what is left without links.",
          "",
          "Pointing at a folder in the file list lights its dots and fades the rest; at a file, the file and what it is linked to. Pointing at a dot marks its folders in the file list.",
          "",
          "GPU link rendering draws all links in one call on the graphics card, for a smoother large graph.",
          "",
          "The Color groups switch turns the colors of your groups off, so every dot shows its file type (also a command).",
          "",
          "The same choices are in the File types tab of these settings.",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_FILE_TYPES,
      },
    ],
  },
  FILE_TYPES_GROUP,
];

const ITEMS = GROUPS.flatMap((group) => group.items);

// Default value of every settings key: a toggle is on unless its item says `default: false`
const DEFAULTS = Object.fromEntries([
  ...ITEMS.map((item) => [item.key, item.default !== false]),
  ...ITEMS.flatMap((item) => subSettings(item).map((sub) => [sub.key, sub.default])),
]);

const STYLE_ID_PREFIX = "obsidian-3d-graph-"; // id of a tweak's <style> = prefix + its key

// The warning in the reset-all modal (ResetAllModal, settings-tab block)
const RESET_ALL_TEXT =
  "Every toggle goes back to its default, and so do the file types: the list, colors, hidden kinds and file size. This cannot be undone.";

// The explanation on the heading of the File types tab (describeRow); its first line is the one shown
const FILE_TYPES_DESC = [
  "The same choices as in the graph's own panel, for the 2D and the 3D graph.",
  "",
  "Each type:",
  "The toggle shows or hides it in the graph, the color is the one of its dots.",
  "Types in the theme's own color (notes, tags, missing notes) get a color in the graph's panel.",
  "The pencil edits a type and the bin removes it. Notes, other files, tags and missing notes are always there.",
  "",
  "File endings:",
  "An ending belongs to one type: given to another, it moves there. The longest one counts, so drawio.svg goes before svg.",
  "The ending md is always Notes. An ending no type has falls under Other files.",
  "",
  "Reset:",
  "Reset in the graph's panel, or Reset all settings here, brings the common types back: added ones go, and so do your colors.",
];

/* The settings tab. Its File types tab holds the choices of the graph's own
   panel, for changing them with no graph open; a search finds them too. */
class GraphSettingTab extends TweaksSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.fileTypesEl = null; // the file types; not in the page while another tab is open
  }

  drawBody() {
    super.drawBody();
    const isSearch = this.query.trim() !== "";
    if (!isSearch && GROUPS[this.activeGroup] !== FILE_TYPES_GROUP) return;
    this.fileTypesEl = this.bodyEl.createDiv();
    this.drawFileTypes();
    // The shared part looks only at the tweaks: its "No setting matches" is wrong when a file type does
    if (isSearch && this.fileTypesEl.hasChildNodes()) this.bodyEl.querySelector(":scope > p")?.remove();
  }

  // Also called after every change of the choices; does nothing while another tab is open
  drawFileTypes() {
    const parentEl = this.fileTypesEl;
    if (!parentEl?.isConnected) return;
    parentEl.empty();
    const query = this.query.trim().toLowerCase();
    if (!this.plugin.settings.graphFileTypes) {
      if (!query) this.addTurnOnRow(parentEl);
      return;
    }
    const { graphFileTypes } = this.plugin;
    const isShown = (item) => !query || itemMatches(FILE_TYPES_GROUP, item, query);
    const kinds = graphKindsOf(graphFileTypes.choices).filter((kind) => isShown({ name: kind.name, ...this.kindTexts(kind) }));
    const hasSize = isShown(GRAPH_SIZE_OPTION);
    const switches = GRAPH_SWITCHES.filter(isShown);
    if (kinds.length === 0 && !hasSize && switches.length === 0) return;

    const heading = new Setting(parentEl).setName(FILE_TYPES_GROUP.name).setHeading();
    if (!query) {
      this.describeRow(heading, null, FILE_TYPES_DESC);
      heading.addButton((button) => button.setButtonText("Add file type").setCta().onClick(() => graphFileTypes.editKind(null)));
    }
    for (const kind of kinds) this.addKind(parentEl, kind);
    if (hasSize) this.addSizeRow(parentEl);
    for (const option of switches) this.addSwitchRow(parentEl, option);
  }

  addTurnOnRow(parentEl) {
    new Setting(parentEl).setName('The toggle "File types in the graph" must be on.').addButton((button) =>
      button.setButtonText("Turn on").onClick(async () => {
        await this.setAndSave("graphFileTypes", true);
        this.drawFileTypes();
      })
    );
  }

  /* The texts of a type's row: its endings on the line. With several, the
     info button lists them all, since the line can be cut; what the
     controls do is the same for every type, so FILE_TYPES_DESC says it. */
  kindTexts({ short = "No file endings: other types have taken them.", endings }) {
    if (endings.length === 0) return { short, desc: [short] };
    const list = endings.map((ending) => `.${ending}`).join(" ");
    return { short: list, desc: endings.length > 1 ? ["File endings:", list] : [list] };
  }

  addKind(parentEl, kind) {
    const { graphFileTypes } = this.plugin;
    const { choices } = graphFileTypes;
    const row = new Setting(parentEl).setName(kind.name);
    const { short, desc } = this.kindTexts(kind);
    this.describeRow(row, short, desc);
    if (graphOwnKinds(choices).includes(kind)) {
      row.addExtraButton((button) => button.setIcon("pencil").setTooltip("Edit").onClick(() => graphFileTypes.editKind(kind)));
      row.addExtraButton((button) => button.setIcon("trash-2").setTooltip("Remove").onClick(() => graphFileTypes.removeKind(kind)));
    }
    const color = graphKindColor(kind, choices);
    // A kind in the theme's own color gets a picker only in the graph, which knows that color
    if (color) row.addColorPicker((picker) => picker.setValue(color).onChange((value) => graphFileTypes.setColor(kind, value)));
    row.addToggle((toggle) =>
      toggle
        .setTooltip("Shown in the graph")
        .setValue(!isGraphKindHidden(kind, choices))
        .onChange(() => graphFileTypes.toggleKind(kind))
    );
  }

  addSizeRow(parentEl) {
    const { graphFileTypes } = this.plugin;
    const row = new Setting(parentEl).setName(GRAPH_SIZE_OPTION.name);
    this.describeRow(row, GRAPH_SIZE_OPTION.tip, GRAPH_SIZE_OPTION.desc);
    row.addSlider((slider) =>
      slider
        .setLimits(...GRAPH_SIZE_LIMITS)
        .setValue(graphFileTypes.choices.fileSize ?? GRAPH_SIZE_DEFAULT)
        .setDynamicTooltip()
        .onChange((value) => graphFileTypes.change({ fileSize: value }))
    );
  }

  addSwitchRow(parentEl, option) {
    const { graphFileTypes } = this.plugin;
    const row = new Setting(parentEl).setName(option.name);
    this.describeRow(row, option.short ?? option.tip, option.desc);
    row.addToggle((toggle) =>
      toggle.setValue(isGraphSwitchOn(option, graphFileTypes.choices)).onChange((isOn) => graphFileTypes.setSwitch(option, isOn))
    );
  }
}

module.exports = class Graph3dPlugin extends Plugin {
  // Start: load the settings, then set up every tweak
  async onload() {
    const data = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULTS, data);
    this.styleEls = new Map(); // key -> <style>, only for tweaks that are on

    this.applyCss();
    this.addPaletteCommands();
    this.addSettingTab((this.settingTab = new GraphSettingTab(this.app, this)));
    this.styledTooltips = new StyledTooltips(this); // the settings' info tooltips use it
    // File types in the graph: a panel section and a button in every graph tab, on from apply() below
    this.graphFileTypes = new GraphFileTypes(this);
    this.graph3d = new Graph3dViews(this); // the view types must exist before Obsidian restores the tabs
    /* Last, after every setup above: enabled while Obsidian runs, the layout
       is already ready and onLayoutReady calls back at once */
    this.app.workspace.onLayoutReady(() => this.apply());
  }

  // ---- shared: plugin-settings (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-3d-graph; .verificare/plugin_shared_check.py) ----
  // Add, refresh or remove the <style> element of every tweak that has CSS
  applyCss() {
    for (const item of ITEMS) {
      if (!item.css) continue;
      let styleEl = this.styleEls.get(item.key);
      if (this.settings[item.key]) {
        if (!styleEl) {
          styleEl = document.createElement("style");
          styleEl.id = STYLE_ID_PREFIX + item.key;
          document.head.appendChild(styleEl);
          this.styleEls.set(item.key, styleEl);
        }
        styleEl.textContent = item.css(this.settings); // rebuilt every time, so slider values apply at once
      } else if (styleEl) {
        styleEl.remove();
        this.styleEls.delete(item.key);
      }
    }
  }

  async save() {
    await this.saveData(this.settings);
    this.apply();
  }
  // ---- end shared: plugin-settings ----

  // Bring every tweak in line with the current settings
  apply() {
    this.applyCss();
    this.graph3d.setEnabled(this.settings.graph3d);
    this.graphFileTypes.setEnabled(this.settings.graphFileTypes);
  }

  // Listed in the command palette only while a graph with the tweak is open
  addPaletteCommands() {
    this.addCommand({
      id: "toggle-color-groups",
      name: "Toggle color groups",
      checkCallback: (checking) => {
        if (!(this.graphFileTypes?.tabs.size > 0)) return false;
        if (!checking) this.graphFileTypes.toggleGroups();
        return true;
      },
    });
  }

  // Stop: undo every tweak
  onunload() {
    // Gives every open graph its own setData back and removes the section and the button
    this.graphFileTypes?.setEnabled(false);
    // The 3D tabs are left to Obsidian, which rebuilds them after an update (Graph3dViews.release)
    this.graph3d?.release();
    for (const styleEl of this.styleEls.values()) styleEl.remove();
    this.styleEls.clear();
  }
};

/* File types in the graph view (2026-12-26).

   Obsidian's graph shows every attachment as the same dot and can only show
   or hide all of them at once. This tweak adds a "File types" section to the
   graph's own settings panel, after Filters: one row per kind of file with
   an eye (show or hide), a color and the number of files, then a size slider
   for files and a switch for files left without links. A button beside the
   gear opens the panel at that section. It works in the global and the
   local graph; both share the same choices.

   How it works: a graph view keeps a GraphEngine (graphEngineOf), which
   builds the nodes and hands them to view.renderer.setData({ nodes }) on
   every change (1.15.1 app.js). A node is { type, links, color? }, keyed by
   its path; type is "" (note), "attachment", "tag", "unresolved" or
   "focused" (the open file). While on, setData of each open graph's renderer
   is covered by one that passes a filtered copy on, so Obsidian's own
   filters, color groups and saved graph settings stay as they are. A link to
   a node that is not there is skipped by setData itself. A color group's
   color wins over the kind's color, since a group is the narrower choice;
   the "Color groups" switch leaves the groups' colors out, without touching
   the groups, so every dot shows its file type.
   Node size: getSize() of a node is covered the same way, on the nodes of
   files only.

   Highlight from the file list (2026-12-26): while the pointer is on a
   folder in the file explorer, its files stay lit in the graph and the rest
   fades; on a file, that file and what it is linked to. It is the graph's own
   fade: a node or link renders faded when renderer.getHighlightNode() returns
   a node it has no link with (1.15.1 app.js). So while a row is hovered, that
   method is covered to return GRAPH_FADE_NODE, which nothing is linked to,
   and the lit nodes and the links among them get a render() during which it
   returns what it normally would (GraphFileTypesTab.light).
   This fade is slower than the one of a hovered dot (2026-12-26: not
   all of a sudden), in and out, with GRAPH_LIST_FADE_MS in both graphs. In
   the 2D graph each node and link takes only a part of the step Obsidian
   makes per frame (GraphFileTypesTab.renderSlowly).

   The other way round (2026-12-26): while the pointer is on a file's dot,
   the folders it is in get a soft background in the file explorer, the
   nearest one a little stronger. The graph calls renderer.onNodeHover(event,
   path, type) and onNodeUnhover() (1.15.1 app.js); both are covered to tell the
   plugin too. The explorer drops and rebuilds its rows, so one <style> selects
   them by data-path instead of a class on each.

   All of these are internal fields, not public API: if an update renames
   them, no section and no button appear, and the graph works as without the
   plugin. The choices are saved under settings[GRAPH_CHOICES_KEY];
   a missing one means its default, so "Reset all" brings the defaults. */
const GRAPH_CHOICES_KEY = "graphFileTypeChoices";
const GRAPH_VIEW_TYPES = ["graph", "localgraph", "graph-3d", "localgraph-3d"]; // Obsidian's global and local graph (1.15.1 app.js), then our 3D ones
const GRAPH_ICON = "shapes"; // Lucide icon shipped with Obsidian 1.15.1
const GRAPH_SHOWN_ICON = "eye";
const GRAPH_HIDDEN_ICON = "eye-off";
const GRAPH_SIZE_DEFAULT = 100; // %, Obsidian's own size
const GRAPH_SAVE_DELAY_MS = 400; // wait for a color or slider drag to settle before writing data.json
const GRAPH_HOVER_DELAY_MS = 60; // the pointer rests this long on a row first, so crossing the list does not flicker
const GRAPH_LIST_FADE_MS = 120; // the highlight from the file list covers 63% of its way in this time, 95% in three times this
const GRAPH_LIST_FADE_END_MS = 5 * GRAPH_LIST_FADE_MS; // under 1% is left then: the slow fade is over
const GRAPH_EXPLORER_ROWS = '.workspace-leaf-content[data-type="file-explorer"] :is(.nav-folder-title, .nav-file-title)'; // each has its path in data-path
const GRAPH_FOLDER_MARK_PCT = 8; // accent color in the background of a hovered dot's folders
const GRAPH_NEAREST_MARK_PCT = 15; // and of the nearest folder and the file's own row
const GRAPH_FADE_NODE = { id: "\0" }; // stands for "a node nothing is linked to"; no path has this id
const GRAPH_CLOSED_CLASS = "is-close"; // on the panel while only its buttons show (1.15.1 app.js)
const GRAPH_COLLAPSED_CLASS = "is-collapsed";

/* The kinds of files, in panel order (2026-12-26: a list the user can edit).
   endings: what the path ends in, without the first dot; the longest match
   wins, so with "drawio.svg" in one kind and "svg" in another, fig.drawio.svg
   belongs to the first. color: null = the theme's own graph color, named by
   themeColor (a key of renderer.colors). hidden: hidden until shown.
   short: the line in the settings of a type without endings.
   The first and the last three are fixed. The ones between start as
   GRAPH_COMMON_KINDS, the formats Obsidian opens itself; once the user adds,
   edits or removes one, the whole list is saved as choices.kinds. */
const GRAPH_NOTE_KIND = { id: "note", name: "Notes", endings: ["md"], color: null, themeColor: "fill" };
const GRAPH_COMMON_KINDS = [
  { id: "canvas", name: "Canvas", endings: ["canvas"], color: "#e5c07b" },
  { id: "image", name: "Images", endings: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "svg"], color: "#98c379" },
  { id: "pdf", name: "PDF", endings: ["pdf"], color: "#e06c75" },
  { id: "media", name: "Audio and video", endings: ["mp3", "wav", "m4a", "ogg", "flac", "3gp", "opus", "mp4", "webm", "ogv", "mov", "mkv"], color: "#ff79c6" },
];
const GRAPH_LAST_KINDS = [
  { id: "other", name: "Other files", short: "Files whose ending no type has.", endings: [], color: "#7f848e" },
  {
    id: "tag",
    name: "Tags",
    short: "Shown while Tags is on in the graph's Filters.",
    endings: [],
    color: null,
    themeColor: "fillTag",
  },
  {
    id: "missing",
    name: "Missing notes",
    short: "Notes that are linked to but do not exist.",
    endings: [],
    color: null,
    themeColor: "fillUnresolved",
  },
];
/* The switches of the File types section, drawn in the graph's panel and in
   the plugin's settings (2026-12-26). key: in the choices. The choice is
   saved only as a change from the default, so isInverted marks a switch that
   is on while its choice is missing. tip: the tooltip in the panel, and the
   line in the settings unless there is a shorter one (short). desc: the full
   explanation in the settings, lines as in GROUPS. */
const GRAPH_SWITCHES = [
  {
    key: "ignoreGroups",
    isInverted: true,
    name: "Color groups",
    tip: "Off: the colors of Groups are ignored and every dot shows its file type",
    desc: [
      "On: a dot found by one of the graph's Groups has the color of that group; the others have the color of their type.",
      "",
      "Off: the groups stay saved, but every dot shows its file type.",
      "",
      "Also a command: Toggle color groups, listed while a graph is open.",
    ],
  },
  {
    key: "hideStranded",
    isInverted: false,
    name: "Hide files left without links",
    tip: "Hides what was linked only to hidden kinds",
    desc: [
      "Hides a dot when every dot it was linked to is of a hidden type.",
      "",
      "Not hidden:",
      "The open file, and files that never had a link: those are orphans, and the Orphans switch in the graph's Filters decides about them.",
    ],
  },
  {
    key: "noListHighlight",
    isInverted: true,
    name: "Highlight with file list",
    short: "Links the pointer in the file list with the dots, both ways.",
    tip: "A folder or file under the pointer lights its dots; a dot under the pointer marks its folders",
    desc: [
      "Pointer in the file list:",
      "On a folder, the dots of its files stay lit and the rest fades. On a file, that file and what it is linked to.",
      "",
      "Pointer on a dot:",
      "The folders the file is in are marked in the file list, the nearest one stronger.",
    ],
  },
  {
    key: "ownLines",
    isInverted: true,
    name: "GPU link rendering",
    short: "Draws all links of the 2D graph at once, smoother on a large graph.",
    tip: "2D graph: draws all links in one call on the graphics card, much smoother on a large graph. Not used while Arrows is on. The 3D graph always works this way",
    desc: [
      "On: the graphics card draws all links of the 2D graph in one call. Off: Obsidian draws them one by one.",
      "",
      "Not used:",
      "While Arrows is on in the graph's Display section, since arrows need Obsidian's own links.",
      "",
      "The 3D graph always works this way.",
    ],
  },
];
const GRAPH_SIZE_LIMITS = [25, 200, 5]; // min, max, step of the file size slider, in %
// The texts of that slider, as in GRAPH_SWITCHES
const GRAPH_SIZE_OPTION = {
  name: "File size",
  tip: "Size of the dots of files, compared with notes (100% is Obsidian's own)",
  desc: [
    "Makes the dots of files smaller or larger, from 25% to 200% of the size Obsidian gives them.",
    "",
    "Not changed:",
    "The dots of notes, tags and missing notes.",
  ],
};
const isGraphSwitchOn = ({ key, isInverted }, choices) => (choices[key] === true) !== isInverted;

const GRAPH_NEW_KIND_COLOR = "#61afef";

// The kinds the user can edit, and all of them in panel order
const graphOwnKinds = (choices) => choices.kinds ?? GRAPH_COMMON_KINDS;
const graphKindsOf = (choices) => [GRAPH_NOTE_KIND, ...graphOwnKinds(choices), ...GRAPH_LAST_KINDS];

/* Ending -> kind id, built once per list: graphKindOf runs for every node
   and every edit makes a new list, so the list itself is the key */
const graphEndingMaps = new WeakMap();
function graphEndingsOf(choices) {
  const own = graphOwnKinds(choices);
  let map = graphEndingMaps.get(own);
  if (!map) {
    map = new Map([GRAPH_NOTE_KIND, ...own].flatMap((kind) => kind.endings.map((ending) => [ending, kind.id])));
    graphEndingMaps.set(own, map);
  }
  return map;
}

// "PDF, .dwg  *.dxf" as clean endings: ["pdf", "dwg", "dxf"]
function parseGraphEndings(text) {
  const endings = text.toLowerCase().split(/[\s,;]+/).map((part) => part.replace(/^[*.]+/, ""));
  return [...new Set(endings.filter((ending) => ending && ending !== "md"))];
}

/* The list with a kind added, or changed when its id is already there. An
   ending belongs to one kind: the others lose the ones it takes. */
function withGraphKind(kinds, kind) {
  const taken = new Set(kind.endings);
  const others = kinds.map((other) =>
    other.id === kind.id ? kind : { ...other, endings: other.endings.filter((ending) => !taken.has(ending)) }
  );
  return kinds.some((other) => other.id === kind.id) ? others : [...others, kind];
}

/* The list without a kind. Its endings fall under Other files, except the
   ones a common kind still in the list has by default: they go back to it. */
function withoutGraphKind(kinds, id) {
  const freed = kinds.find((kind) => kind.id === id)?.endings ?? [];
  return kinds
    .filter((kind) => kind.id !== id)
    .map((kind) => {
      const common = GRAPH_COMMON_KINDS.find((other) => other.id === kind.id)?.endings ?? [];
      const back = freed.filter((ending) => common.includes(ending));
      return back.length > 0 ? { ...kind, endings: [...kind.endings, ...back] } : kind;
    });
}

// The kinds that are not files beside the notes: the size slider leaves them alone
const GRAPH_UNSIZED_KINDS = new Set(["note", "tag", "missing"]);

// The kind id of a graph node, from its type and its path
function graphKindOf(path, type, choices) {
  const kindOfEnding = graphEndingsOf(choices);
  if (type === "tag") return "tag";
  if (type === "unresolved") return "missing";
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  // "a.excalidraw.md": look up "excalidraw.md", then "md"
  for (let dot = name.indexOf("."); dot !== -1; dot = name.indexOf(".", dot + 1)) {
    const kind = kindOfEnding.get(name.slice(dot + 1));
    if (kind) return kind;
  }
  return "other";
}

const isGraphKindHidden = (kind, choices) => choices.hidden?.[kind.id] ?? kind.hidden === true;

// The kind's color as "#rrggbb", or null for the theme's own
const graphKindColor = (kind, choices) => choices.colors?.[kind.id] ?? kind.color;

// "#rrggbb" as the { a, rgb } object the graph's nodes use, and back
const graphColorOf = (hex) => ({ a: 1, rgb: parseInt(hex.slice(1), 16) });
const graphHexOf = (color) => `#${(color?.rgb ?? 0).toString(16).padStart(6, "0")}`;

// How many nodes of the graph data each kind has
function graphKindCounts(nodes, choices) {
  const counts = Object.fromEntries(graphKindsOf(choices).map((kind) => [kind.id, 0]));
  for (const [path, node] of Object.entries(nodes)) counts[graphKindOf(path, node.type, choices)] += 1;
  return counts;
}

// The paths that have a link in or out among the given nodes
function graphLinkedPaths(nodes) {
  const linked = new Set();
  for (const [path, node] of Object.entries(nodes)) {
    for (const target of Object.keys(node.links ?? {})) {
      if (target === path || !Object.hasOwn(nodes, target)) continue;
      linked.add(path);
      linked.add(target);
    }
  }
  return linked;
}

// Whether a node's path is the hovered row's file, or lies in its folder at any depth
const isGraphPathUnder = (nodePath, rowPath) => nodePath === rowPath || nodePath.startsWith(`${rowPath}/`);

// The folders a path is in, outermost first: "a/b/c.md" -> ["a", "a/b"]
function graphFoldersOf(path) {
  const parts = path.split("/").slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join("/"));
}

// The CSS that marks the folders of a hovered dot, and its own row where it is shown
function graphFolderMarkCss(path) {
  const mark = (selector, rowPath, percent) =>
    `${selector}[data-path="${cssStringContent(rowPath)}"] {
  background-color: color-mix(in srgb, var(--interactive-accent) ${percent}%, transparent);
}`;
  const folders = graphFoldersOf(path);
  return [
    ...folders.map((folder, index) =>
      mark(".nav-folder-title", folder, index === folders.length - 1 ? GRAPH_NEAREST_MARK_PCT : GRAPH_FOLDER_MARK_PCT)
    ),
    mark(".nav-file-title", path, GRAPH_NEAREST_MARK_PCT),
  ].join("\n");
}

/* The graph data with the choices applied, as a copy: the hidden kinds
   left out, the others colored. The open file always stays, or its local
   graph would lose its center. With hideStranded, a node also goes when
   every node it was linked to is hidden; one that never had a link is an
   orphan, which Obsidian's own Orphans switch decides about. */
function shapeGraphData(data, choices) {
  const kinds = new Map(
    graphKindsOf(choices).map((kind) => {
      const hex = graphKindColor(kind, choices);
      return [kind.id, { hidden: isGraphKindHidden(kind, choices), color: hex ? graphColorOf(hex) : null }];
    })
  );
  const nodes = {};
  for (const [path, node] of Object.entries(data.nodes)) {
    const { hidden, color } = kinds.get(graphKindOf(path, node.type, choices));
    if (hidden && node.type !== "focused") continue;
    // The engine sets a node's color only from a color group
    const groupColor = choices.ignoreGroups ? null : node.color;
    nodes[path] = groupColor || (!node.color && !color) ? node : { ...node, color };
  }
  if (choices.hideStranded) {
    const linkedBefore = graphLinkedPaths(data.nodes);
    const linkedNow = graphLinkedPaths(nodes);
    for (const [path, node] of Object.entries(nodes)) {
      if (node.type !== "focused" && linkedBefore.has(path) && !linkedNow.has(path)) delete nodes[path];
    }
  }
  return { ...data, nodes };
}

/* GPU link rendering in the graph (2026-12-26).

   Obsidian draws the graph with PixiJS on the graphics card, but each link is
   three PixiJS objects that the processor places and hands over one by one in
   every frame (1.15.1 app.js: GraphLink.render). Measured on a graph of 1,672
   nodes and 10,716 links (1.15.1): 38 ms a frame, 13 to 14 ms with all lines
   in one mesh. This class is that mesh: one vertex buffer holds every line, and
   the card draws it in a single call.

   How it takes over: each link gets an initGraphics() and a render() that do
   nothing, so Obsidian makes no objects for it; the first link's render(),
   which runs once per frame after the nodes', fills the buffer instead. The
   look is GraphLink.render's: a line ends at the edge of its nodes, links
   both ways are one line, a hovered node's links take the highlight color,
   the others fade. Arrows are not drawn here: with Obsidian's Arrows switch
   on, its own lines are used. Any error while filling the buffer gives the
   lines back to Obsidian until the graph is opened again. */
const GRAPH_FADED = 0.2; // opacity of a faded line (C3 in the 1.15.1 app.js, y3 in 1.16.2)
const GRAPH_FADE_KEEP = 0.9; // share of the old opacity kept each frame, so a line fades instead of jumping
const GRAPH_LINE_CORNERS = [1, -1, -1, 1]; // the side of the line each of its 4 corners is on
const GRAPH_LINE_VERTEX_FLOATS = 6; // start x, y, end x, y, opacity, highlighted
const GRAPH_LINE_FLOATS = GRAPH_LINE_VERTEX_FLOATS * GRAPH_LINE_CORNERS.length;
const GRAPH_LINE_VERTEX_SHADER = `
precision highp float;
attribute vec2 aHere;
attribute vec2 aThere;
attribute vec2 aLook;
attribute float aSide;
uniform mat3 translationMatrix;
uniform mat3 projectionMatrix;
uniform float halfWidth;
varying vec2 vLook;
void main() {
  // The tiny offset keeps normalize() defined for a line of length 0
  vec2 along = normalize(aThere - aHere + vec2(1e-6));
  vec2 corner = aHere + vec2(-along.y, along.x) * aSide * halfWidth;
  gl_Position = vec4((projectionMatrix * translationMatrix * vec3(corner, 1.0)).xy, 0.0, 1.0);
  vLook = aLook;
}`;
const GRAPH_LINE_FRAGMENT_SHADER = `
precision mediump float;
varying vec2 vLook;
uniform vec4 lineColor;
uniform vec4 highlightColor;
void main() {
  vec4 color = vLook.y > 0.5 ? highlightColor : lineColor;
  float alpha = color.a * vLook.x;
  gl_FragColor = vec4(color.rgb * alpha, alpha);
}`;

// Links both ways between two nodes are drawn once, by the one Obsidian picks (GraphLink.render)
const isGraphLinkDrawn = ({ source, target }) =>
  !(Object.hasOwn(source.reverse, target.id) && source.id.localeCompare(target.id) < 0);

/* Write one line's 4 corners into the vertex array at `offset`. The line runs
   from (ax, ay) to (bx, by), shortened by the radius of the node at each end;
   between nodes that touch it gets length 0. */
function writeGraphLine(vertices, offset, ax, ay, bx, by, startRadius, endRadius, opacity, highlighted) {
  const dx = bx - ax;
  const dy = by - ay;
  const length = Math.sqrt(dx * dx + dy * dy);
  const isShown = length > startRadius + endRadius;
  const startX = isShown ? ax + (dx * startRadius) / length : ax;
  const startY = isShown ? ay + (dy * startRadius) / length : ay;
  const endX = isShown ? bx - (dx * endRadius) / length : ax;
  const endY = isShown ? by - (dy * endRadius) / length : ay;
  for (let corner = 0; corner < 4; corner++) {
    const at = offset + corner * GRAPH_LINE_VERTEX_FLOATS;
    // The last two corners sit at the end, looking back: GRAPH_LINE_CORNERS swaps their sides
    const isStart = corner < 2;
    vertices[at] = isStart ? startX : endX;
    vertices[at + 1] = isStart ? startY : endY;
    vertices[at + 2] = isStart ? endX : startX;
    vertices[at + 3] = isStart ? endY : startY;
    vertices[at + 4] = isShown ? opacity : 0;
    vertices[at + 5] = highlighted ? 1 : 0;
  }
}

// { a, rgb } as the four 0-1 numbers a shader takes
const graphShaderColor = ({ a, rgb }) => [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255, a];

const doNothing = () => {};

class GraphLineBatch {
  // onFail: called after an error gave the lines back to Obsidian
  constructor(renderer, onFail) {
    this.renderer = renderer;
    this.onFail = onFail;
    this.covered = []; // every link taken over
    this.links = []; // the ones that are drawn
    this.litNodes = null; // nodes lit from the file list, or null
    this.fadePace = 1; // part of the normal fade step made per frame (GraphFileTypesTab.startFrame)
    this.mesh = null;
    this.hasFailed = false;
  }

  get isOn() {
    return this.covered.length > 0;
  }

  /* Whether the renderer has every internal field takeOver() and fill() use.
     A missing one would throw nothing: the numbers become NaN and every line
     vanishes, so it is checked before the lines are taken over. */
  canDraw() {
    const { renderer } = this;
    const link = renderer.links[0];
    const isNumber = (value) => typeof value === "number";
    const isUsableNode = (node) =>
      isNumber(node?.x) &&
      isNumber(node.y) &&
      typeof node.rendered === "boolean" &&
      typeof node.getSize === "function" &&
      typeof node.reverse === "object";
    return (
      typeof window.PIXI?.Mesh === "function" &&
      [renderer.scale, renderer.nodeScale, renderer.fLineSizeMult].every(isNumber) &&
      typeof renderer.fShowArrow === "boolean" &&
      isNumber(renderer.colors?.line?.rgb) &&
      isNumber(renderer.colors.lineHighlight?.rgb) &&
      ["clearGraphics", "initGraphics", "render"].every((name) => typeof link[name] === "function") &&
      isUsableNode(link.source) &&
      isUsableNode(link.target)
    );
  }

  // Take over the graph's current links; called again after every setData
  takeOver() {
    if (this.hasFailed) return;
    const { links } = this.renderer;
    const isSame = links.length === this.covered.length && links.every((link, index) => link === this.covered[index]);
    if (this.isOn && isSame) return; // only colors or sizes changed: the mesh still fits
    this.release();
    if (links.length === 0 || !this.canDraw()) return;
    for (const link of links) {
      link.clearGraphics();
      link.initGraphics = doNothing;
      link.render = doNothing;
    }
    links[0].render = () => this.draw();
    this.covered = [...links];
    this.links = links.filter(isGraphLinkDrawn);
    this.opacities = new Float32Array(this.links.length).fill(-1); // -1: no earlier frame to fade from
    this.vertices = new Float32Array(this.links.length * GRAPH_LINE_FLOATS);
  }

  // Give the lines back: Obsidian makes its own objects again in the next frame
  release() {
    for (const link of this.covered) {
      delete link.initGraphics;
      delete link.render;
    }
    this.covered = [];
    this.links = [];
    this.dropMesh();
  }

  dropMesh() {
    if (this.mesh && !this.mesh.destroyed) {
      this.mesh.parent?.removeChild(this.mesh);
      this.mesh.geometry?.destroy();
      this.mesh.destroy();
    }
    this.mesh = null;
  }

  buildMesh() {
    const { PIXI } = window;
    const count = this.links.length;
    const sides = new Float32Array(count * 4);
    const corners = new Uint32Array(count * 6); // two triangles per line
    for (let index = 0; index < count; index++) {
      const first = index * 4;
      sides.set(GRAPH_LINE_CORNERS, first);
      corners.set([first, first + 1, first + 2, first + 1, first + 3, first + 2], index * 6);
    }
    this.buffer = new PIXI.Buffer(this.vertices, false, false);
    const stride = GRAPH_LINE_VERTEX_FLOATS * 4; // bytes
    const geometry = new PIXI.Geometry()
      .addAttribute("aHere", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 0)
      .addAttribute("aThere", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 8)
      .addAttribute("aLook", this.buffer, 2, false, PIXI.TYPES.FLOAT, stride, 16)
      .addAttribute("aSide", new PIXI.Buffer(sides, true, false), 1)
      .addIndex(new PIXI.Buffer(corners, true, true));
    const uniforms = { halfWidth: 1, lineColor: [0, 0, 0, 0], highlightColor: [0, 0, 0, 0] };
    this.mesh = new PIXI.Mesh(geometry, PIXI.Shader.from(GRAPH_LINE_VERTEX_SHADER, GRAPH_LINE_FRAGMENT_SHADER, uniforms));
    this.mesh.eventMode = "none"; // the pointer goes through to the nodes
    // First child, like the links' own zIndex 0: under every node
    this.renderer.hanger.addChildAt(this.mesh, 0);
  }

  // Once per frame, from the first link's render()
  draw() {
    try {
      // The drawing area is made again when the tab moves to another window
      if (!this.mesh || this.mesh.destroyed || this.mesh.parent !== this.renderer.hanger) {
        this.dropMesh();
        this.buildMesh();
      }
      this.fill();
    } catch (error) {
      console.error("GPU link rendering failed, back to Obsidian's own", error);
      this.hasFailed = true;
      this.release();
      this.onFail();
      this.renderer.changed();
    }
  }

  fill() {
    const { renderer, links, opacities, vertices, litNodes } = this;
    // The class's own method: past the cover GraphFileTypesTab.light puts on it
    const hovered = Object.getPrototypeOf(renderer).getHighlightNode.call(renderer);
    const radii = new Map(); // node -> its radius, worked out once per frame, not once per link
    for (const node of renderer.nodes) radii.set(node, node.getSize() * renderer.nodeScale);
    const fadeStep = (1 - GRAPH_FADE_KEEP) * this.fadePace;
    for (let index = 0; index < links.length; index++) {
      const { source, target } = links[index];
      const isHovered = hovered !== null && hovered !== undefined && (source === hovered || target === hovered);
      let isFull = true;
      if (hovered) isFull = isHovered;
      else if (litNodes) isFull = litNodes.has(source) && litNodes.has(target);
      const aim = isFull ? 1 : GRAPH_FADED;
      const before = opacities[index];
      opacities[index] = before < 0 ? aim : before + (aim - before) * fadeStep;
      // A node appears a few frames after it is added; its lines wait for it
      const opacity = source.rendered && target.rendered ? opacities[index] : 0;
      writeGraphLine(
        vertices, index * GRAPH_LINE_FLOATS,
        source.x, source.y, target.x, target.y,
        radii.get(source), radii.get(target), opacity, isHovered
      );
    }
    this.buffer.update(vertices);
    const { uniforms } = this.mesh.shader;
    uniforms.halfWidth = renderer.fLineSizeMult / renderer.scale / 2;
    uniforms.lineColor = graphShaderColor(renderer.colors.line);
    uniforms.highlightColor = graphShaderColor(renderer.colors.lineHighlight);
  }
}

// The view's GraphEngine: the global graph calls it dataEngine, the local one engine (1.15.1 app.js)
const graphEngineOf = (view) => view?.dataEngine ?? view?.engine;

// One open graph tab: its covered setData, its button and its panel section
class GraphFileTypesTab {
  constructor(owner, view) {
    this.owner = owner;
    this.renderer = view.renderer;
    this.engine = graphEngineOf(view);
    this.controlsEl = this.engine.controlsEl;
    this.data = null; // what the engine last sent, before the choices
    this.rows = new Map(); // kind id -> its row's elements
    this.litPath = null; // the file explorer row whose files are lit, or null
    this.coveredItems = []; // the nodes and links whose render() is covered, while lit or fading
    this.isDrawingLit = false; // true while a lit one of them renders
    this.fadeEnds = 0; // performance.now() when the slow fade is over
    this.lastFrame = 0; // performance.now() of its last frame, or 0
    // If the batch fails while a folder is lit, its lines need the covers of light()
    this.batch = new GraphLineBatch(this.renderer, () => this.light(this.litPath));
    this.addButton();
    this.addSection();
    this.setData = (data) => {
      this.data = data;
      this.redraw();
    };
    this.renderer.setData = this.setData; // covers the class's own method on this renderer only
    // Obsidian's Arrows switch arrives here: arrows need its own lines
    this.setRenderOptions = (options) => {
      Object.getPrototypeOf(this.renderer).setRenderOptions.call(this.renderer, options);
      if (this.batch.isOn === this.wantsBatch) return;
      this.updateBatch();
      this.light(this.litPath);
    };
    this.renderer.setRenderOptions = this.setRenderOptions;
    this.coverNodeHover();
  }

  // Tell the plugin which dot is hovered, besides what the engine does with it (its own two functions)
  coverNodeHover() {
    const { renderer, owner } = this;
    this.engineHover = { onNodeHover: renderer.onNodeHover, onNodeUnhover: renderer.onNodeUnhover };
    renderer.onNodeHover = (event, path, type) => {
      owner.markFolders(type === "tag" || type === "unresolved" ? null : path);
      this.engineHover.onNodeHover?.(event, path, type);
    };
    renderer.onNodeUnhover = () => {
      owner.markFolders(null);
      this.engineHover.onNodeUnhover?.();
    };
  }

  // Whether a view has every internal field this class uses
  static fits(view) {
    return (
      typeof view?.renderer?.setData === "function" &&
      typeof view.renderer.getHighlightNode === "function" &&
      Array.isArray(view.renderer.nodes) &&
      Array.isArray(view.renderer.links) &&
      typeof view.renderer.setRenderOptions === "function" &&
      typeof graphEngineOf(view)?.render === "function" &&
      typeof graphEngineOf(view).controlsEl?.querySelector === "function"
    );
  }

  /* Undo everything. A graph that is still open is drawn again by its
     engine, without the choices; a closed one is left alone. */
  detach(isOpen) {
    this.light(null);
    this.uncoverRenders(); // without waiting for the fade
    this.owner.markFolders(null);
    Object.assign(this.renderer, this.engineHover);
    this.batch.release();
    this.buttonEl.remove();
    this.sectionEl.remove();
    if (this.renderer.setData === this.setData) delete this.renderer.setData;
    if (this.renderer.setRenderOptions === this.setRenderOptions) delete this.renderer.setRenderOptions;
    if (!isOpen) return;
    for (const node of this.renderer.nodes) delete node.getSize;
    this.engine.render();
  }

  // Send the last data to the graph again with the current choices
  redraw() {
    if (!this.data?.nodes || this.renderer.destroyed) return;
    const { choices } = this.owner;
    // The class's method, reached past the cover this object put over it
    Object.getPrototypeOf(this.renderer).setData.call(this.renderer, shapeGraphData(this.data, choices));
    this.resizeNodes((choices.fileSize ?? GRAPH_SIZE_DEFAULT) / 100);
    this.updateRows();
    this.updateBatch(); // the links may be new ones
    if (this.litPath !== null) this.light(this.litPath); // and the nodes
  }

  get wantsBatch() {
    // The 3D renderer draws its own lines
    return !this.renderer.isGraph3d && !this.owner.choices.ownLines && !this.renderer.fShowArrow && !this.batch.hasFailed;
  }

  updateBatch() {
    // Covers of links go first: the batch puts its own on the same links
    this.uncoverRenders();
    if (this.wantsBatch) this.batch.takeOver();
    else this.batch.release();
    this.renderer.changed?.();
  }

  // Whether this graph is on screen, not in a tab behind another one
  get isVisible() {
    return this.controlsEl.offsetParent !== null;
  }

  /* Light the files under a file explorer path and fade the rest; null ends
     it. A path with no file in the graph fades nothing. */
  light(path) {
    const { renderer } = this;
    if (this.litPath === null && path === null) return;
    this.uncoverRenders();
    this.litPath = path;
    const litNodes = path === null ? null : this.nodesUnder(path);
    if (renderer.isGraph3d) {
      renderer.setLitNodes(litNodes);
      return;
    }
    this.batch.litNodes = litNodes; // the batch fades its lines itself
    this.fadeEnds = performance.now() + GRAPH_LIST_FADE_END_MS;
    this.lastFrame = 0;
    this.coverRenders(litNodes);
    renderer.changed?.();
  }

  // The nodes a file explorer path lights, or null when none is in the graph
  nodesUnder(path) {
    const { nodes, nodeLookup } = this.renderer;
    const lit = new Set(nodes.filter((node) => isGraphPathUnder(node.id, path)));
    // A single file: its neighbours too, as when its dot is hovered
    const file = nodeLookup?.[path];
    const neighbours = file ? file.getRelated().map((id) => nodeLookup[id]) : [];
    for (const node of neighbours.filter(Boolean)) lit.add(node);
    return lit.size > 0 ? lit : null;
  }

  /* Cover the render() of every node, and of every link the batch does not
     draw. litNodes: null while the highlight only fades out. */
  coverRenders(litNodes) {
    const { renderer } = this;
    if (litNodes) {
      const ownHighlight = Object.getPrototypeOf(renderer).getHighlightNode;
      // A dot hovered in the graph itself still goes first
      renderer.getHighlightNode = () => ownHighlight.call(renderer) ?? (this.isDrawingLit ? null : GRAPH_FADE_NODE);
    }
    this.coveredItems = [...renderer.nodes, ...(this.batch.isOn ? [] : renderer.links)];
    this.coveredItems.forEach((item, index) => {
      const ownRender = Object.getPrototypeOf(item).render;
      const ends = item.source ? [item.source, item.target] : [item];
      const isLit = litNodes !== null && ends.every((node) => litNodes.has(node));
      item.render = () => {
        if (index === 0) this.startFrame(litNodes !== null);
        this.isDrawingLit = isLit;
        try {
          this.renderSlowly(item, ownRender);
        } finally {
          this.isDrawingLit = false;
        }
      };
    });
  }

  uncoverRenders() {
    for (const item of this.coveredItems) delete item.render;
    this.coveredItems = [];
    this.batch.fadePace = 1;
    delete this.renderer.getHighlightNode;
  }

  /* Once per frame, from the first covered node, before the others and the
     batch: how much of Obsidian's own fade step this frame makes. */
  startFrame(isLit) {
    const { renderer, batch } = this;
    const now = performance.now();
    batch.fadePace = 1;
    if (now >= this.fadeEnds) {
      if (!isLit) this.uncoverRenders();
      return;
    }
    // The first frame, or one after a stop, counts as a normal one
    const ms = this.lastFrame === 0 ? 16 : Math.max(1, Math.min(50, now - this.lastFrame));
    this.lastFrame = now;
    renderer.changed?.(); // Obsidian stops drawing after 60 frames without a change
    // A dot hovered in the graph itself keeps Obsidian's pace
    if (Object.getPrototypeOf(renderer).getHighlightNode.call(renderer)) return;
    batch.fadePace = Math.min(1, glideShare(ms, GRAPH_LIST_FADE_MS) / (1 - GRAPH_FADE_KEEP));
  }

  /* Render a node or link, then take back a part of the fade step it made.
     A node keeps its opacity in fadeAlpha and multiplies it into its circle
     and name; a link keeps it in its line and arrow (1.16.2 app.js). */
  renderSlowly(item, ownRender) {
    const pace = this.batch.fadePace;
    const { fadeAlpha, line, arrow } = item;
    const lineAlpha = line?.alpha;
    const arrowAlpha = arrow?.alpha;
    ownRender.call(item);
    if (pace === 1 || !item.rendered) return;
    const slowed = (before, after) => before + (after - before) * pace;
    if (line) line.alpha = slowed(lineAlpha, line.alpha);
    if (arrow) arrow.alpha = slowed(arrowAlpha, arrow.alpha);
    if (!(item.fadeAlpha > 0)) return; // a link, or nothing to scale
    const opacity = slowed(fadeAlpha, item.fadeAlpha);
    const ratio = opacity / item.fadeAlpha;
    item.fadeAlpha = opacity;
    if (item.circle) item.circle.alpha *= ratio;
    if (item.text) item.text.alpha *= ratio;
  }

  resizeNodes(factor) {
    let changed = false;
    for (const node of this.renderer.nodes) {
      const own = Object.hasOwn(node, "getSize");
      const isSized = factor !== 1 && !GRAPH_UNSIZED_KINDS.has(graphKindOf(node.id, node.type, this.owner.choices));
      if (!isSized && !own) continue;
      const classSize = Object.getPrototypeOf(node).getSize;
      if (isSized) node.getSize = () => classSize.call(node) * factor;
      else delete node.getSize;
      changed = true;
    }
    if (!changed) return;
    // The 3D renderer keeps the sizes on the graphics card and must read them again
    if (this.renderer.restyle) this.renderer.restyle();
    else this.renderer.changed?.();
  }

  // Under Obsidian's own buttons, before the panel's sections
  addButton() {
    this.buttonEl = createDiv({ cls: "clickable-icon graph-controls-button graph-3d-button" });
    setIcon(this.buttonEl, GRAPH_ICON);
    setTooltip(this.buttonEl, "File types", { placement: "left" });
    this.buttonEl.addEventListener("click", () => {
      this.controlsEl.classList.remove(GRAPH_CLOSED_CLASS);
      this.setCollapsed(false);
      // "nearest" scrolls only when the section does not fit, so the panel's X stays in view
      this.sectionEl.scrollIntoView({ block: "nearest" });
    });
    this.controlsEl.insertBefore(this.buttonEl, this.controlsEl.querySelector(".graph-control-section"));
  }

  // The section, built with the classes of Obsidian's own so it looks the same
  addSection() {
    this.sectionEl = createDiv({ cls: "tree-item graph-control-section graph-3d-section" });
    const headerEl = this.sectionEl.createDiv({ cls: "tree-item-self mod-collapsible" });
    this.arrowEl = headerEl.createDiv({ cls: "tree-item-icon collapse-icon" });
    setIcon(this.arrowEl, "right-triangle");
    headerEl.createDiv({ cls: "tree-item-inner" }).createEl("header", { cls: "graph-control-section-header", text: "File types" });
    headerEl.addEventListener("click", () => this.setCollapsed(!this.sectionEl.classList.contains(GRAPH_COLLAPSED_CLASS)));

    const bodyEl = this.sectionEl.createDiv({ cls: "tree-item-children" });
    this.rowsEl = bodyEl.createDiv();
    this.addRows();
    this.addNewKindButton(bodyEl);
    this.addOptions(bodyEl);

    /* Not first: Obsidian's "Restore default settings" icon sits beside the
       first section's title and resets the whole panel, color groups too */
    const filtersEl = this.controlsEl.querySelector(".graph-control-section.mod-filter");
    if (filtersEl) filtersEl.after(this.sectionEl);
    else this.controlsEl.append(this.sectionEl);
  }

  setCollapsed(collapsed) {
    this.sectionEl.classList.toggle(GRAPH_COLLAPSED_CLASS, collapsed);
    this.arrowEl.classList.toggle(GRAPH_COLLAPSED_CLASS, collapsed);
  }

  // The rows, made again whenever the list of kinds is another one
  addRows() {
    this.rowsEl.empty();
    this.rows.clear();
    this.shownKinds = graphOwnKinds(this.owner.choices);
    for (const kind of graphKindsOf(this.owner.choices)) this.addRow(this.rowsEl, kind);
  }

  addNewKindButton(parentEl) {
    const buttonsEl = parentEl.createDiv({ cls: "graph-3d-buttons" });
    buttonsEl.createEl("button", { text: "Add file type" }).addEventListener("click", () => this.owner.editKind(null));
  }

  // One kind: eye, color, name, edit (not on the fixed kinds), reset (only while its color is changed), count
  addRow(parentEl, kind) {
    const rowEl = parentEl.createDiv({ cls: "graph-3d-row" });
    const eyeEl = rowEl.createDiv({ cls: "clickable-icon" });
    eyeEl.addEventListener("click", () => this.owner.toggleKind(kind));
    const colorEl = rowEl.createEl("input", { type: "color" });
    colorEl.setAttribute("aria-label", `Color of ${kind.name}`);
    // "input" fires during the drag in the color picker, so the graph follows it
    colorEl.addEventListener("input", () => this.owner.setColor(kind, colorEl.value));
    const nameEl = rowEl.createSpan({ cls: "graph-3d-name", text: kind.name });
    if (kind.endings.length > 0) setTooltip(nameEl, kind.endings.map((ending) => `.${ending}`).join(" "));
    const countEl = rowEl.createSpan({ cls: "graph-3d-count" });
    const actionsEl = rowEl.createDiv({ cls: "graph-3d-actions" });
    const isEditable = this.shownKinds.includes(kind);
    if (isEditable) {
      const editEl = actionsEl.createDiv({ cls: "clickable-icon", attr: { "aria-label": `Edit or remove ${kind.name}` } });
      setIcon(editEl, "pencil");
      editEl.addEventListener("click", () => this.owner.editKind(kind));
    }
    const resetEl = actionsEl.createDiv({ cls: "clickable-icon", attr: { "aria-label": "Default color" } });
    setIcon(resetEl, "rotate-ccw");
    resetEl.addEventListener("click", () => this.owner.setColor(kind, null));
    this.rows.set(kind.id, { rowEl, eyeEl, colorEl, resetEl, countEl, isEditable });
  }

  // Under the rows: size of files, the switches, three shortcuts
  addOptions(parentEl) {
    new Setting(parentEl)
      .setName(GRAPH_SIZE_OPTION.name)
      .setTooltip(GRAPH_SIZE_OPTION.tip)
      .setClass("mod-slider")
      .addSlider((slider) => {
        this.sizeSlider = slider;
        slider.setLimits(...GRAPH_SIZE_LIMITS).setValue(GRAPH_SIZE_DEFAULT).setDynamicTooltip();
        slider.sliderEl.addEventListener("input", () => this.owner.change({ fileSize: Number(slider.sliderEl.value) }));
      });
    this.switches = GRAPH_SWITCHES.map((option) => {
      const setting = new Setting(parentEl).setName(option.name).setTooltip(option.tip).setClass("mod-toggle");
      let control = null;
      setting.addToggle((toggle) => {
        control = toggle;
        toggle.setValue(isGraphSwitchOn(option, this.owner.choices)).onChange((isOn) => this.owner.setSwitch(option, isOn));
      });
      return { option, control };
    });
    const buttonsEl = parentEl.createDiv({ cls: "graph-3d-buttons" });
    buttonsEl.createEl("button", { text: "Only notes" }).addEventListener("click", () => this.owner.showOnly(["note"]));
    buttonsEl.createEl("button", { text: "Show all" }).addEventListener("click", () => this.owner.showAll());
    buttonsEl.createEl("button", { text: "Reset" }).addEventListener("click", () => this.owner.reset());
  }

  // Bring the section in line with the choices and the graph's current content
  updateRows() {
    const { choices } = this.owner;
    if (this.shownKinds !== graphOwnKinds(choices)) this.addRows();
    const counts = graphKindCounts(this.data.nodes, choices);
    for (const kind of graphKindsOf(choices)) {
      const row = this.rows.get(kind.id);
      const hidden = isGraphKindHidden(kind, choices);
      row.eyeEl.empty();
      setIcon(row.eyeEl, hidden ? GRAPH_HIDDEN_ICON : GRAPH_SHOWN_ICON);
      row.eyeEl.setAttribute("aria-label", hidden ? `Show ${kind.name}` : `Hide ${kind.name}`);
      const color = graphKindColor(kind, choices) ?? graphHexOf(this.renderer.colors?.[kind.themeColor]);
      if (row.colorEl.value !== color) row.colorEl.value = color;
      const hasOwnColor = Boolean(choices.colors?.[kind.id]);
      row.resetEl.style.display = hasOwnColor ? "" : "none";
      row.rowEl.classList.toggle("has-actions", row.isEditable || hasOwnColor);
      row.countEl.setText(String(counts[kind.id]));
      row.rowEl.classList.toggle("is-off", hidden || counts[kind.id] === 0);
    }
    const size = choices.fileSize ?? GRAPH_SIZE_DEFAULT;
    if (this.sizeSlider.getValue() !== size) this.sizeSlider.setValue(size);
    // setValue calls onChange, which would save again: only when it differs
    for (const { option, control } of this.switches) {
      const isOn = isGraphSwitchOn(option, choices);
      if (control.getValue() !== isOn) control.setValue(isOn);
    }
  }
}

// The window that adds a file kind, or edits or removes an existing one
class GraphKindModal extends Modal {
  // kind: null for a new one; actions: { onSave(kind), onRemove() }
  constructor(app, kind, actions) {
    super(app);
    this.kind = kind;
    this.actions = actions;
    this.draft = { name: kind?.name ?? "", endings: kind?.endings.join(", ") ?? "", color: kind?.color ?? GRAPH_NEW_KIND_COLOR };
  }

  onOpen() {
    const { contentEl, draft } = this;
    this.titleEl.setText(this.kind ? `Edit ${this.kind.name}` : "Add a file type");
    new Setting(contentEl).setName("Name").addText((text) =>
      text.setPlaceholder("Spreadsheets").setValue(draft.name).onChange((value) => (draft.name = value))
    );
    new Setting(contentEl)
      .setName("File endings")
      .setDesc("Separated by commas. An ending another type has moves to this one.")
      .addText((text) => text.setPlaceholder("xlsx, csv").setValue(draft.endings).onChange((value) => (draft.endings = value)));
    new Setting(contentEl).setName("Color").addColorPicker((picker) => picker.setValue(draft.color).onChange((value) => (draft.color = value)));
    contentEl.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) this.save();
    });

    const buttonsEl = contentEl.createDiv({ cls: "modal-button-container" });
    if (this.kind) {
      buttonsEl.createEl("button", { text: "Remove", cls: WARNING_BUTTON_CLASS }).addEventListener("click", () => {
        this.actions.onRemove();
        this.close();
      });
    }
    buttonsEl.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    buttonsEl.createEl("button", { text: "Save", cls: "mod-cta" }).addEventListener("click", () => this.save());
  }

  save() {
    const name = this.draft.name.trim();
    const endings = parseGraphEndings(this.draft.endings);
    if (!name || endings.length === 0) {
      new Notice("A file type needs a name and at least one ending (md always belongs to Notes).");
      return;
    }
    const id = this.kind?.id ?? `own-${Date.now().toString(36)}`;
    this.actions.onSave({ id, name, endings, color: this.draft.color });
    this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

// The tweak: finds the open graphs, holds the choices and saves them
class GraphFileTypes {
  constructor(plugin) {
    this.plugin = plugin;
    this.tabs = new Map(); // graph view -> its GraphFileTypesTab
    this.layoutRef = null; // the workspace "layout-change" listener while on
    this.pointer = null; // AbortController of the document's pointer listeners while on
    this.hoverTimer = null; // pending light() of the row under the pointer
    this.hoveredPath = null; // that row's path, or null
    this.markStyleEl = null; // the <style> marking the folders of a hovered dot
    this.lastChoices = ""; // the choices the graphs were last drawn with, as text
    // One redraw per frame and graph, however fast a color or slider is dragged
    this.frames = new WindowFrames((tab) => tab.redraw());
    this.saveSoon = debounce(() => this.save(), GRAPH_SAVE_DELAY_MS, true);
  }

  get choices() {
    return this.plugin.settings[GRAPH_CHOICES_KEY] ?? {};
  }

  // Called with every settings change, so also after "Reset all"
  setEnabled(enabled) {
    const workspace = this.plugin.app.workspace;
    if (enabled) {
      this.layoutRef ??= workspace.on("layout-change", () => this.findGraphs());
      this.findGraphs();
      this.watchPointer();
      if (JSON.stringify(this.choices) !== this.lastChoices) this.redrawAll();
    } else if (this.layoutRef) {
      this.pointer?.abort();
      this.pointer = null;
      window.clearTimeout(this.hoverTimer);
      this.hoveredPath = null;
      workspace.offref(this.layoutRef);
      this.layoutRef = null;
      this.frames.cancelAll();
      this.saveSoon.run?.(); // a save still waiting is done now
      const open = this.openViews();
      for (const [view, tab] of this.tabs) tab.detach(open.has(view));
      this.tabs.clear();
    }
  }

  // The file explorer drops and rebuilds its rows, so the document is watched, not each row
  watchPointer() {
    if (this.pointer) return;
    this.pointer = new AbortController();
    const { signal } = this.pointer;
    const rowPath = (target) => target?.closest?.(GRAPH_EXPLORER_ROWS)?.dataset.path ?? null;
    document.addEventListener("mouseover", (event) => this.hoverRow(rowPath(event.target)), { signal });
    document.documentElement.addEventListener("mouseleave", () => this.hoverRow(null), { signal });
  }

  hoverRow(path) {
    if (path === this.hoveredPath) return;
    this.hoveredPath = path;
    window.clearTimeout(this.hoverTimer);
    this.hoverTimer = window.setTimeout(() => {
      const shown = this.choices.noListHighlight ? null : path;
      for (const tab of this.tabs.values()) tab.light(tab.isVisible ? shown : null);
    }, GRAPH_HOVER_DELAY_MS);
  }

  // Mark the folders of a file in the file explorer; null takes the marks away
  markFolders(path) {
    this.markStyleEl?.remove();
    this.markStyleEl = null;
    if (path === null || this.choices.noListHighlight) return;
    this.markStyleEl = document.head.createEl("style", { text: graphFolderMarkCss(path) });
  }

  openViews() {
    const { workspace } = this.plugin.app;
    return new Set(GRAPH_VIEW_TYPES.flatMap((type) => workspace.getLeavesOfType(type)).map((leaf) => leaf.view));
  }

  // Take up graphs opened since the last look, let go of closed ones
  findGraphs() {
    const open = this.openViews();
    for (const [view, tab] of [...this.tabs]) {
      if (open.has(view)) continue;
      this.frames.forget(tab);
      tab.detach(false);
      this.tabs.delete(view);
    }
    for (const view of open) {
      if (this.tabs.has(view) || !GraphFileTypesTab.fits(view)) continue;
      const tab = new GraphFileTypesTab(this, view);
      this.tabs.set(view, tab); // first, so a failed first drawing can still be undone
      tab.engine.render();
    }
  }

  redrawAll() {
    this.lastChoices = JSON.stringify(this.choices);
    for (const tab of this.tabs.values()) this.frames.request(windowOf(tab.controlsEl), tab);
  }

  // Merge new choices, show them in every graph, save once things are quiet
  change(changes) {
    this.plugin.settings[GRAPH_CHOICES_KEY] = { ...this.choices, ...changes };
    // The settings page shows the same choices; a dragged color or slider there must not be redrawn under the pointer
    const isDragged = "colors" in changes || "fileSize" in changes;
    if (!isDragged || "kinds" in changes) this.plugin.settingTab.drawFileTypes();
    this.redrawAll();
    this.saveSoon();
  }

  toggleKind(kind) {
    this.change({ hidden: { ...this.choices.hidden, [kind.id]: !isGraphKindHidden(kind, this.choices) } });
  }

  setSwitch({ key, isInverted }, isOn) {
    this.change({ [key]: isOn !== isInverted });
  }

  // Color groups on or off, from the command palette
  toggleGroups() {
    this.change({ ignoreGroups: !this.choices.ignoreGroups });
  }

  // color: "#rrggbb", or null to go back to the kind's default
  setColor(kind, color) {
    const colors = { ...this.choices.colors };
    if (color) colors[kind.id] = color;
    else delete colors[kind.id];
    this.change({ colors });
  }

  showOnly(shownIds) {
    this.change({ hidden: Object.fromEntries(graphKindsOf(this.choices).map((kind) => [kind.id, !shownIds.includes(kind.id)])) });
  }

  showAll() {
    this.showOnly(graphKindsOf(this.choices).map((kind) => kind.id));
  }

  // Open the window that adds a kind (null) or edits or removes one
  editKind(kind) {
    // The window saves its color as the kind's own, so it starts from the one shown, picked on the row or not
    const shown = kind && { ...kind, color: graphKindColor(kind, this.choices) };
    new GraphKindModal(this.plugin.app, shown, {
      onSave: (saved) => this.saveKind(saved),
      onRemove: () => this.removeKind(kind),
    }).open();
  }

  saveKind(kind) {
    // The color picked in the window is the kind's own: an older choice made on its row goes
    const { [kind.id]: _, ...colors } = this.choices.colors ?? {};
    this.change({ kinds: withGraphKind(graphOwnKinds(this.choices), kind), colors });
  }

  removeKind(kind) {
    this.change({ kinds: withoutGraphKind(graphOwnKinds(this.choices), kind.id) });
  }

  // Every choice back to its default, the list of kinds too
  reset() {
    this.plugin.settings[GRAPH_CHOICES_KEY] = {};
    this.plugin.settingTab.drawFileTypes();
    this.redrawAll();
    this.saveSoon();
  }

  // Straight to data.json: plugin.save() would also apply every other tweak again
  save() {
    this.plugin
      .saveData(this.plugin.settings)
      .catch((error) => console.error(`${this.plugin.manifest.name}: could not save`, error));
  }
}

/* 3D graph (2026-12-26).

   A graph tab like Obsidian's, in three dimensions, global or local.

   How it works: Obsidian's graph view is a GraphEngine (filters, groups,
   panel, time-lapse, clicks, hover previews, menus) that hands its nodes to
   a renderer. graph3dViewClass() extends Obsidian's own view class and gives
   its engine a Graph3dRenderer, which answers the same calls as the 2D
   renderer. So every feature and setting of the 2D graph is Obsidian's own
   code and works here too; the settings are shared with the 2D graph, except
   the zoom, and SharedGraphOptions keeps the open graphs in step. These are
   internal classes (read in the 1.15.1 app.js, same calls in 1.16.2):
   coreGraphParts() checks them, and a tab that cannot be built shows a
   message instead.

   Kept smooth by four choices:
   - the layout runs in a worker (graph3dWorker), never on the page's thread;
   - each dot's position and size sit in a texture on the graphics card, and
     a link is only a pair of dot numbers, so a frame sends the positions
     once and draws all links in one call and all dots in another;
   - between two layout steps the dots glide, so a slow step does not show;
   - a frame is drawn only while something moves; a still graph costs nothing.

   The parts: graph3dWorker (layout), Graph3dNode, Graph3dCamera,
   Graph3dPainter (WebGL), Graph3dLabels (names, on a 2D canvas above),
   Graph3dPointer (mouse and touch), Graph3dRenderer (joins them and answers
   the engine), SharedGraphOptions (one set of options for all global
   graphs), Graph3dViews (view types, commands, ribbon icon). */

/* The layout, run in a worker. It is written as one function because its
   source text is what the worker gets (Graph3dRenderer.startWorker): it may
   use nothing from outside. scope is the worker's `self`, or a stand-in with
   postMessage and setTimeout in the tests.

   The forces are the ones of Obsidian's own layout (sim.js, 1.15.1, d3-force)
   with a third axis: a pull to the center on each axis, links as springs,
   repulsion by 1/distance, and dots kept COLLIDE_DISTANCE apart. Distant dots
   repel as one group (Barnes-Hut), found through an octree. */
function graph3dWorker(scope) {
  const TICK_MS = 1000 / 60;
  const ALPHA_MIN = 0.001; // the layout rests below this "temperature"
  const ALPHA_DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300); // d3's default: 300 steps from 1 to rest
  const VELOCITY_KEPT = 0.6; // share of the speed kept each step (d3's default)
  const GROUP_RATIO_SQUARED = 0.81; // a cell seen under this (width / distance)² repels as one
  const MIN_DISTANCE_SQUARED = 30 * 30; // sim.js: distanceMin(30)
  const COLLIDE_DISTANCE = 2 * 60; // sim.js: radius(60) on each dot
  const COLLIDE_STRENGTH = 0.5;
  const MAX_DEPTH = 24; // dots at one spot stop splitting the octree here
  const WARM_UP_MS = 350; // steps run before the first picture, so it opens already shaped

  let count = 0;
  let generation = 0;
  let positions = new Float32Array(0);
  let velocities = new Float32Array(0);
  let links = new Uint32Array(0);
  let linkCounts = new Uint32Array(0);
  let alpha = 0;
  let alphaTarget = 0;
  let isWarm = false;
  let isScheduled = false;
  let held = null; // the dot the pointer holds: { index, x, y, z }
  const forces = { centerStrength: 0.1, repelStrength: 1000, linkStrength: 1, linkDistance: 250 };
  const spareBuffers = [];

  // The octree: cell 1 is the root; a child is 0 (empty), a cell, or -(dot + 1)
  let cellCapacity = 0;
  let cellCount = 0;
  let children = new Int32Array(0);
  let cellWidths = new Float32Array(0);
  let cellMasses = new Float32Array(0);
  let cellCenters = new Float32Array(0); // center of mass, 3 numbers per cell
  let sameSpot = new Int32Array(0); // dot -> next dot at the same spot, or -1
  const stack = new Int32Array(8 * (MAX_DEPTH + 2));

  function reserveCells(capacity) {
    if (capacity <= cellCapacity) return;
    const grownChildren = new Int32Array(capacity * 8);
    grownChildren.set(children);
    const grownWidths = new Float32Array(capacity);
    grownWidths.set(cellWidths);
    children = grownChildren;
    cellWidths = grownWidths;
    cellMasses = new Float32Array(capacity);
    cellCenters = new Float32Array(capacity * 3);
    cellCapacity = capacity;
  }

  function newCell(width) {
    cellCount += 1;
    if (cellCount >= cellCapacity) reserveCells(cellCapacity * 2);
    children.fill(0, cellCount * 8, cellCount * 8 + 8);
    cellWidths[cellCount] = width;
    return cellCount;
  }

  const octantOf = (dot, x, y, z) =>
    (positions[dot * 3] >= x ? 1 : 0) + (positions[dot * 3 + 1] >= y ? 2 : 0) + (positions[dot * 3 + 2] >= z ? 4 : 0);

  function insertDot(dot, rootX, rootY, rootZ, rootHalf) {
    let [cell, x, y, z, half] = [1, rootX, rootY, rootZ, rootHalf];
    for (let depth = 0; ; depth++) {
      const octant = octantOf(dot, x, y, z);
      const slot = cell * 8 + octant;
      const child = children[slot];
      if (child === 0 || (child < 0 && depth >= MAX_DEPTH)) {
        sameSpot[dot] = child === 0 ? -1 : -child - 1;
        children[slot] = -(dot + 1);
        return;
      }
      half /= 2;
      x += octant & 1 ? half : -half;
      y += octant & 2 ? half : -half;
      z += octant & 4 ? half : -half;
      if (child > 0) {
        cell = child;
        continue;
      }
      // A dot is already here: split the cell and move it one level down
      const resident = -child - 1;
      const inner = newCell(half * 2);
      children[slot] = inner;
      children[inner * 8 + octantOf(resident, x, y, z)] = child;
      cell = inner;
    }
  }

  // Mass and center of every cell; a child cell always has a higher number than its parent
  function weighCells() {
    for (let cell = cellCount; cell >= 1; cell--) {
      let [mass, x, y, z] = [0, 0, 0, 0];
      for (let slot = cell * 8; slot < cell * 8 + 8; slot++) {
        const child = children[slot];
        if (child > 0) {
          const childMass = cellMasses[child];
          mass += childMass;
          x += cellCenters[child * 3] * childMass;
          y += cellCenters[child * 3 + 1] * childMass;
          z += cellCenters[child * 3 + 2] * childMass;
        }
        for (let dot = -child - 1; dot >= 0; dot = sameSpot[dot]) {
          mass += 1;
          x += positions[dot * 3];
          y += positions[dot * 3 + 1];
          z += positions[dot * 3 + 2];
        }
      }
      cellMasses[cell] = mass;
      cellCenters[cell * 3] = x / mass;
      cellCenters[cell * 3 + 1] = y / mass;
      cellCenters[cell * 3 + 2] = z / mass;
    }
  }

  function buildTree() {
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (let at = 0; at < count * 3; at++) {
      const axis = at % 3;
      low[axis] = Math.min(low[axis], positions[at]);
      high[axis] = Math.max(high[axis], positions[at]);
    }
    const half = Math.max(high[0] - low[0], high[1] - low[1], high[2] - low[2]) / 2 + 1;
    reserveCells(count * 2 + 16);
    cellCount = 0;
    newCell(half * 2);
    for (let dot = 0; dot < count; dot++) {
      insertDot(dot, (low[0] + high[0]) / 2, (low[1] + high[1]) / 2, (low[2] + high[2]) / 2, half);
    }
    weighCells();
  }

  // Push one dot away from another dot: the repulsion, and more while they overlap
  function repelFromDot(at, other, repulsion) {
    let dx = positions[at] - positions[other * 3];
    let dy = positions[at + 1] - positions[other * 3 + 1];
    let dz = positions[at + 2] - positions[other * 3 + 2];
    if (dx === 0 && dy === 0 && dz === 0) {
      // Two dots at one spot: any direction, as long as it is not the same one every time
      dx = Math.random() - 0.5;
      dy = Math.random() - 0.5;
      dz = Math.random() - 0.5;
    }
    const squared = dx * dx + dy * dy + dz * dz;
    // d3: under the minimum distance the force stops growing
    let push = repulsion / (squared < MIN_DISTANCE_SQUARED ? Math.sqrt(MIN_DISTANCE_SQUARED * squared) : squared);
    if (squared < COLLIDE_DISTANCE * COLLIDE_DISTANCE) {
      const distance = Math.sqrt(squared);
      push += ((COLLIDE_DISTANCE - distance) / distance) * COLLIDE_STRENGTH * 0.5 * Math.min(1, alpha * 4);
    }
    velocities[at] += dx * push;
    velocities[at + 1] += dy * push;
    velocities[at + 2] += dz * push;
  }

  function repel(dot, repulsion) {
    const at = dot * 3;
    let depth = 0;
    stack[depth++] = 1;
    while (depth > 0) {
      const cell = stack[--depth];
      const dx = positions[at] - cellCenters[cell * 3];
      const dy = positions[at + 1] - cellCenters[cell * 3 + 1];
      const dz = positions[at + 2] - cellCenters[cell * 3 + 2];
      const squared = dx * dx + dy * dy + dz * dz;
      const width = cellWidths[cell];
      const reach = COLLIDE_DISTANCE + width * 1.75; // a cell's corner is at most √3 widths away
      if (width * width < squared * GROUP_RATIO_SQUARED && squared > reach * reach) {
        const push = (repulsion * cellMasses[cell]) / squared;
        velocities[at] += dx * push;
        velocities[at + 1] += dy * push;
        velocities[at + 2] += dz * push;
        continue;
      }
      for (let slot = cell * 8; slot < cell * 8 + 8; slot++) {
        const child = children[slot];
        if (child > 0) stack[depth++] = child;
        for (let other = -child - 1; other >= 0; other = sameSpot[other]) {
          if (other !== dot) repelFromDot(at, other, repulsion);
        }
      }
    }
  }

  // d3's link force: the end with fewer links moves more, and hubs are pulled softly
  function pullLinks() {
    for (let at = 0; at < links.length; at += 2) {
      const source = links[at] * 3;
      const target = links[at + 1] * 3;
      const dx = positions[target] + velocities[target] - positions[source] - velocities[source];
      const dy = positions[target + 1] + velocities[target + 1] - positions[source + 1] - velocities[source + 1];
      const dz = positions[target + 2] + velocities[target + 2] - positions[source + 2] - velocities[source + 2];
      const length = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-3;
      const sourceLinks = linkCounts[links[at]];
      const targetLinks = linkCounts[links[at + 1]];
      const strength = forces.linkStrength / Math.min(sourceLinks, targetLinks);
      const pull = ((length - forces.linkDistance) / length) * alpha * strength;
      const targetShare = sourceLinks / (sourceLinks + targetLinks);
      velocities[target] -= dx * pull * targetShare;
      velocities[target + 1] -= dy * pull * targetShare;
      velocities[target + 2] -= dz * pull * targetShare;
      velocities[source] += dx * pull * (1 - targetShare);
      velocities[source + 1] += dy * pull * (1 - targetShare);
      velocities[source + 2] += dz * pull * (1 - targetShare);
    }
  }

  function step() {
    alpha += (alphaTarget - alpha) * ALPHA_DECAY;
    buildTree();
    const repulsion = Math.max(forces.repelStrength, 1) * alpha;
    for (let dot = 0; dot < count; dot++) repel(dot, repulsion);
    pullLinks();
    for (let at = 0; at < count * 3; at++) {
      velocities[at] = (velocities[at] - positions[at] * forces.centerStrength * alpha) * VELOCITY_KEPT;
      positions[at] += velocities[at];
    }
    if (held && held.index < count) {
      positions.set([held.x, held.y, held.z], held.index * 3);
      velocities.fill(0, held.index * 3, held.index * 3 + 3);
    }
  }

  function sendPositions() {
    let copy = spareBuffers.pop();
    if (copy?.length !== positions.length) copy = new Float32Array(positions.length);
    copy.set(positions);
    // Handed over, not copied; the page sends it back once read ("buffer")
    scope.postMessage({ generation, positions: copy }, [copy.buffer]);
  }

  function run() {
    isScheduled = false;
    if (count === 0) return;
    const start = Date.now();
    do step();
    while (!isWarm && alpha > ALPHA_MIN && Date.now() - start < WARM_UP_MS);
    isWarm = true;
    sendPositions();
    if (alpha > ALPHA_MIN || alphaTarget > 0) schedule(Math.max(0, TICK_MS - (Date.now() - start)));
  }

  function schedule(delay) {
    if (isScheduled) return;
    isScheduled = true;
    scope.setTimeout(run, delay);
  }

  function heatUp(least) {
    alpha = Math.max(alpha, least);
    schedule(0);
  }

  // A new set of dots and links; a dot that was there before keeps its place and speed
  function setGraph(message) {
    const { previous, starts } = message;
    const oldPositions = positions;
    const oldVelocities = velocities;
    generation = message.generation;
    count = previous.length;
    positions = new Float32Array(starts);
    velocities = new Float32Array(count * 3);
    for (let dot = 0; dot < count; dot++) {
      const old = previous[dot] * 3;
      if (old < 0) continue;
      positions.set(oldPositions.subarray(old, old + 3), dot * 3);
      velocities.set(oldVelocities.subarray(old, old + 3), dot * 3);
    }
    links = message.links;
    linkCounts = new Uint32Array(count);
    for (const dot of links) linkCounts[dot] += 1;
    sameSpot = new Int32Array(count).fill(-1);
    held = null;
    heatUp(isWarm ? 0.3 : 1); // 0.3: what Obsidian's renderer asks for after a change
  }

  scope.onmessage = ({ data }) => {
    if (data.type === "graph") setGraph(data);
    else if (data.type === "buffer") spareBuffers.splice(0, Infinity, data.positions);
    else if (data.type === "forces") {
      Object.assign(forces, data.forces);
      if (count > 0) heatUp(0.3);
    } else if (data.type === "hold") {
      held = data.held;
      alphaTarget = held ? 0.3 : 0; // while a dot is dragged the others follow it
      heatUp(held ? 0.3 : 0);
    }
  };
}

// ---- 3D graph: numbers ----
const GRAPH3D_TYPES = { graph: "graph-3d", localgraph: "localgraph-3d" }; // Obsidian's view type -> ours
const GRAPH3D_ICON = "rotate-3d";
const GRAPH3D_FIELD_OF_VIEW = Math.PI / 4;
const GRAPH3D_MAX_PITCH = 1.55; // just under straight up or down, where left and right would flip
const GRAPH3D_MIN_DISTANCE = 60; // nearer than this, zooming in moves forward instead
const GRAPH3D_MAX_DISTANCE = 200000;
const GRAPH3D_TURN_PER_PX = 0.006; // radians
const GRAPH3D_ZOOM_PER_NOTCH = 1.25; // one wheel notch (120)
const GRAPH3D_WHEEL_LINE_PX = 40; // deltaMode 1 counts lines
const GRAPH3D_WHEEL_PAGE_PX = 800; // deltaMode 2 counts pages
const GRAPH3D_CLICK_SLOP_PX = 5; // a press that moves less is a click (as in Obsidian's renderer)
const GRAPH3D_PICK_SLACK_PX = 5; // a dot reacts this far around it, so small ones can be hit
const GRAPH3D_MAX_PIXEL_RATIO = 2; // sharper than this costs a lot and shows nothing
const GRAPH3D_TEXTURE_WIDTH = 1024; // dots per texture row; the shaders use the same number
const GRAPH3D_FADED = 0.12; // what stays of a dot or link that is not lit
const GRAPH3D_FAR_FADE = 0.7; // how much of the color the farthest dots lose, as depth cue
const GRAPH3D_LINE_OPACITY = 0.5; // links overlap much more in depth than on a plane
const GRAPH3D_MAX_LABELS = 70;
// Names are drawn into pictures at a few font sizes, each this many times the one before
const GRAPH3D_LABEL_SIZE_STEP = Math.pow(2, 1 / 3);
const GRAPH3D_LABEL_MAX_SIZE = 160; // canvas pixels; a picture is not drawn larger, only stretched, to save memory
const GRAPH3D_LABEL_NEW_PER_FRAME = 8; // pictures drawn in one frame at most, so many new names do not stop the graph
const GRAPH3D_LABEL_PICTURES = 3 * GRAPH3D_MAX_LABELS; // kept at once; the ones unused the longest go first
const GRAPH3D_LABEL_RIM = 3; // canvas pixels, the line around the letters
const GRAPH3D_LABEL_MEASURE_SIZE = 16; // font size the names are measured at
// The font of the names in Obsidian's 2D graph (GraphNode.getTextStyle, 1.15.1 app.js), not the theme's
const GRAPH3D_LABEL_FONT =
  'ui-sans-serif, -apple-system, BlinkMacSystemFont, system-ui, "Segoe UI", Roboto, "Inter", "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Microsoft YaHei Light", sans-serif';
const GRAPH3D_LABEL_LETTERS = 36; // a longer name is cut, except on the hovered dot
const GRAPH3D_FIT_SHARE = 0.96; // "fit" shows this share of the dots; a few far orphans do not count
const GRAPH3D_REST = 0.05; // units: a glide shorter than this is over

/* Height of a name in the canvas's pixels, by the 2D graph's own numbers:
   14 and a quarter of the dot's size, growing with the zoom; the hovered one
   never gets smaller than that. scale: canvas pixels per unit at the dot. */
function graph3dLabelSize(dotSize, scale, isFocus) {
  const zoom = Math.sqrt(scale);
  return (14 + dotSize / 4) * (isFocus ? Math.max(1, zoom) : zoom);
}

// The font size a name's picture is drawn at: the first step not under the size it is shown at
function graph3dPictureSize(size) {
  const step = Math.ceil(Math.log(size) / Math.log(GRAPH3D_LABEL_SIZE_STEP));
  return Math.min(GRAPH3D_LABEL_MAX_SIZE, Math.pow(GRAPH3D_LABEL_SIZE_STEP, step));
}

// The part of the way covered in `ms`, for a move that covers 63% of it every `slowness` ms
const glideShare = (ms, slowness) => 1 - Math.exp(-ms / slowness);

// The camera's axes in the graph's space: right, up, and back (from the target to the eye)
function graph3dAxes(yaw, pitch) {
  const [sinYaw, cosYaw, sinPitch, cosPitch] = [Math.sin(yaw), Math.cos(yaw), Math.sin(pitch), Math.cos(pitch)];
  return {
    right: [cosYaw, 0, -sinYaw],
    up: [-sinPitch * sinYaw, cosPitch, -sinPitch * cosYaw],
    back: [cosPitch * sinYaw, sinPitch, cosPitch * cosYaw],
  };
}

const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/* Middle and radius of the ball around most dots (GRAPH3D_FIT_SHARE of
   them), so a few far ones do not make the rest tiny */
function graph3dBounds(positions, count) {
  if (count === 0) return { center: [0, 0, 0], radius: 1 };
  const center = [0, 0, 0];
  for (let at = 0; at < count * 4; at += 4) {
    for (let axis = 0; axis < 3; axis++) center[axis] += positions[at + axis] / count;
  }
  const distances = new Float32Array(count);
  for (let index = 0; index < count; index++) {
    const at = index * 4;
    distances[index] = Math.hypot(positions[at] - center[0], positions[at + 1] - center[1], positions[at + 2] - center[2]);
  }
  distances.sort();
  return { center, radius: Math.max(distances[Math.floor((count - 1) * GRAPH3D_FIT_SHARE)], 100) };
}

// A random point in a ball of this radius, evenly spread
function randomInBall(radius) {
  const height = Math.random() * 2 - 1;
  const angle = Math.random() * 2 * Math.PI;
  const flat = Math.sqrt(1 - height * height);
  const distance = radius * Math.cbrt(Math.random());
  return [distance * flat * Math.cos(angle), distance * height, distance * flat * Math.sin(angle)];
}

/* A dot. The fields and methods Obsidian's engine and GraphFileTypesTab read
   have the names and results of its own GraphNode (1.15.1 app.js). */
class Graph3dNode {
  constructor(renderer, id, type) {
    this.renderer = renderer;
    this.id = id;
    this.type = type;
    this.color = null; // { a, rgb } of a color group or a file kind
    this.weight = 0;
    this.index = -1; // its place in the arrays and textures
    this.forward = Object.create(null); // id -> link that starts here
    this.reverse = Object.create(null); // id -> link that ends here
    this.linkCount = 0; // how many dots it is linked to
    this.labelOpacity = 0;
    this.litLevel = 0; // 1: lit, 0: not; between while it changes
    this.labelWidth = null; // of its name, in font sizes; measured when first shown
  }

  getSize() {
    return this.renderer.fNodeSizeMult * Math.max(8, Math.min(Math.sqrt(this.weight + 1) * 3, 30));
  }

  getRelated() {
    return [...Object.keys(this.forward), ...Object.keys(this.reverse)];
  }

  getDisplayText() {
    const name = this.type === "tag" ? this.id : this.id.slice(this.id.lastIndexOf("/") + 1);
    return name.replace(/\.md$/, "");
  }

  getFillColor() {
    const { colors } = this.renderer;
    if (this.type === "focused" && colors.fillFocused.a > 0) return colors.fillFocused;
    if (this.color && this.type !== "focused") return this.color;
    const typeColors = { tag: colors.fillTag, unresolved: colors.fillUnresolved, attachment: colors.fillAttachment };
    return typeColors[this.type] ?? colors.fill;
  }
}

/* Where the graph is seen from: an eye circling a target point. Each value
   has a goal it glides to, so every move is smooth. Pixels are the canvas's
   own (device pixels). */
class Graph3dCamera {
  constructor() {
    this.now = { yaw: 0.6, pitch: 0.35, distance: 3000, target: [0, 0, 0] };
    this.goal = { yaw: 0.6, pitch: 0.35, distance: 3000, target: [0, 0, 0] };
    this.spin = [0, 0]; // yaw and pitch per ms, left over after a drag is let go
    this.resize(1, 1);
    this.updateAxes();
  }

  resize(width, height) {
    this.width = width;
    this.height = height;
    // Pixels per unit at distance 1, from the shorter side, so a narrow tab fits the graph too
    this.focal = Math.min(width, height) / 2 / Math.tan(GRAPH3D_FIELD_OF_VIEW / 2);
  }

  updateAxes() {
    Object.assign(this, graph3dAxes(this.now.yaw, this.now.pitch));
  }

  // Pixels per unit at the target
  get scale() {
    return this.focal / this.now.distance;
  }

  turn(yaw, pitch) {
    this.goal.yaw += yaw;
    this.goal.pitch = Math.max(-GRAPH3D_MAX_PITCH, Math.min(GRAPH3D_MAX_PITCH, this.goal.pitch + pitch));
  }

  // Move the target by pixels on the screen, so what is under the pointer follows it
  pan(x, y) {
    const units = this.goal.distance / this.focal;
    for (let axis = 0; axis < 3; axis++) this.goal.target[axis] += (-x * this.right[axis] + y * this.up[axis]) * units;
  }

  /* Zoom by a factor (under 1: nearer) towards a point in the graph. Past
     the nearest distance the target moves on, so one can fly through. */
  zoom(factor, towards) {
    const { goal } = this;
    const wanted = goal.distance * factor;
    if (factor < 1 && towards) {
      for (let axis = 0; axis < 3; axis++) goal.target[axis] += (towards[axis] - goal.target[axis]) * (1 - factor);
    }
    if (wanted < GRAPH3D_MIN_DISTANCE) {
      for (let axis = 0; axis < 3; axis++) goal.target[axis] -= this.back[axis] * (GRAPH3D_MIN_DISTANCE - wanted);
    }
    goal.distance = Math.max(GRAPH3D_MIN_DISTANCE, Math.min(GRAPH3D_MAX_DISTANCE, wanted));
  }

  lookAt(target, distance) {
    this.goal.target = [...target];
    this.goal.distance = distance;
    this.spin = [0, 0];
  }

  fit({ center, radius }) {
    this.lookAt(center, (radius * 1.15) / Math.sin(GRAPH3D_FIELD_OF_VIEW / 2));
  }

  jumpToGoal() {
    this.now = { ...this.goal, target: [...this.goal.target] };
    this.updateAxes();
  }

  // One frame of gliding; false once the camera rests
  advance(ms) {
    const { now, goal, spin } = this;
    if (spin[0] !== 0 || spin[1] !== 0) {
      this.turn(spin[0] * ms, spin[1] * ms);
      const kept = Math.exp(-ms / 260);
      this.spin = Math.hypot(...spin) * kept < 2e-5 ? [0, 0] : [spin[0] * kept, spin[1] * kept];
    }
    const turnShare = glideShare(ms, 45);
    const moveShare = glideShare(ms, 110);
    now.yaw += (goal.yaw - now.yaw) * turnShare;
    now.pitch += (goal.pitch - now.pitch) * turnShare;
    now.distance += (goal.distance - now.distance) * moveShare;
    let left = Math.abs(goal.distance - now.distance);
    for (let axis = 0; axis < 3; axis++) {
      now.target[axis] += (goal.target[axis] - now.target[axis]) * moveShare;
      left += Math.abs(goal.target[axis] - now.target[axis]);
    }
    this.updateAxes();
    const turnLeft = Math.abs(goal.yaw - now.yaw) + Math.abs(goal.pitch - now.pitch);
    return turnLeft > 1e-4 || left > now.distance * 1e-4;
  }

  // A graph point as [x, y, depth]: pixels from the top left, and units in front of the eye
  project(x, y, z) {
    const { target, distance } = this.now;
    const from = [x - target[0], y - target[1], z - target[2]];
    const depth = distance - dot3(from, this.back);
    const scale = this.focal / depth;
    return [this.width / 2 + dot3(from, this.right) * scale, this.height / 2 - dot3(from, this.up) * scale, depth];
  }

  // The graph point under a pixel at a depth (default: the target's)
  unproject(x, y, depth = this.now.distance) {
    const { target, distance } = this.now;
    const units = depth / this.focal;
    const right = (x - this.width / 2) * units;
    const up = (this.height / 2 - y) * units;
    return target.map((value, axis) => value + this.right[axis] * right + this.up[axis] * up + this.back[axis] * (distance - depth));
  }
}

// ---- 3D graph: shaders ----
/* Shared by the three programs. A dot's data sits in two textures, one texel
   per dot: places (x, y, z, radius) and looks (red, green, blue, how lit). eye()
   gives the point as the eye sees it: x right, y up, z towards the viewer. */
const GRAPH3D_SHADER_HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D places;
uniform sampler2D looks;
uniform mat3 axes;
uniform vec3 target;
uniform float distanceToTarget;
uniform float focal;
uniform vec2 viewport;
uniform float sizeScale;
uniform float fade;
uniform vec2 haze;
uniform vec3 background;
uniform int focus;

ivec2 texelOf(int dot) { return ivec2(dot % ${GRAPH3D_TEXTURE_WIDTH}, dot / ${GRAPH3D_TEXTURE_WIDTH}); }
vec3 eye(vec3 place) { return (place - target) * axes - vec3(0.0, 0.0, distanceToTarget); }
// The nearest visible depth, 2% of the way to the target
float near() { return max(distanceToTarget * 0.02, 1.0); }
vec4 onScreen(vec3 seen) {
  float far = distanceToTarget * 50.0 + 100000.0;
  float depth = (seen.z * (far + near()) + 2.0 * far * near()) / (near() - far);
  return vec4(seen.xy * focal * 2.0 / viewport, depth, -seen.z);
}
// 1 for the nearest dots, down to what GRAPH3D_FAR_FADE leaves for the farthest
float clearness(float depth) { return 1.0 - ${GRAPH3D_FAR_FADE.toFixed(2)} * smoothstep(haze.x, haze.y, depth); }
`;

/* A dot is a square facing the viewer, cut to a disc and shaded as a ball.
   gl_InstanceID is the dot, gl_VertexID one of the square's 4 corners. */
const GRAPH3D_DOT_VERTEX = `${GRAPH3D_SHADER_HEAD}
uniform vec3 focusColor;
out vec2 fromCenter;
flat out float radius;
flat out vec3 color;
flat out float hasRing;
void main() {
  vec4 place = texelFetch(places, texelOf(gl_InstanceID), 0);
  vec4 look = texelFetch(looks, texelOf(gl_InstanceID), 0);
  vec3 seen = eye(place.xyz);
  bool isFocus = gl_InstanceID == focus && fade > 0.0;
  radius = max(place.w * sizeScale * focal / -seen.z, 1.3);
  hasRing = isFocus ? 1.0 : 0.0;
  float shown = mix(1.0, mix(${GRAPH3D_FADED.toFixed(2)}, 1.0, look.a), fade);
  // A lit dot stays clear however far it is
  float clear = mix(clearness(-seen.z), 1.0, look.a * fade * 0.8);
  color = mix(background, isFocus ? focusColor : look.rgb, shown * clear);
  vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
  fromCenter = corner * (radius + 4.0);
  if (-seen.z < near()) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  gl_Position = onScreen(seen);
  // The square stands at the front of the ball, so links to the far side do not cross it
  vec4 front = onScreen(seen + vec3(0.0, 0.0, min(place.w * sizeScale, -seen.z - near())));
  gl_Position.z = front.z / front.w * gl_Position.w;
  gl_Position.xy += fromCenter * 2.0 / viewport * gl_Position.w;
}`;
const GRAPH3D_DOT_FRAGMENT = `#version 300 es
precision highp float;
in vec2 fromCenter;
flat in float radius;
flat in vec3 color;
flat in float hasRing;
uniform vec3 ringColor;
out vec4 result;
void main() {
  float away = length(fromCenter);
  float edge = radius + hasRing * 3.0;
  float cover = clamp(edge - away + 0.5, 0.0, 1.0);
  if (cover <= 0.0) discard;
  float bulge = sqrt(max(0.0, 1.0 - away * away / (radius * radius)));
  // Light from the upper left, soft enough to keep the group's color readable
  float light = 0.74 + 0.26 * bulge + 0.12 * dot(fromCenter / radius, vec2(-0.6, 0.8));
  vec3 ball = color * mix(1.0, light, clamp(radius / 4.0, 0.0, 1.0));
  // The cover becomes how many of the pixel's samples are drawn (alpha to coverage)
  result = vec4(away > radius + 1.0 ? ringColor : ball, cover);
}`;

/* A link is a strip of 4 corners between its two dots, always the same
   width on screen; it ends at the edge of its dots, as in the 2D graph. */
const GRAPH3D_LINK_BODY = `${GRAPH3D_SHADER_HEAD}
layout(location = 0) in uvec2 ends;
uniform float lineWidth;
uniform vec4 lineColor;
uniform vec4 focusColor;
out vec4 color;
bool linkEnds(out vec3 start, out vec3 stop) {
  vec4 startPlace = texelFetch(places, texelOf(int(ends.x)), 0);
  vec4 stopPlace = texelFetch(places, texelOf(int(ends.y)), 0);
  start = eye(startPlace.xyz);
  stop = eye(stopPlace.xyz);
  vec3 way = stop - start;
  float span = length(way);
  float startRadius = startPlace.w * sizeScale;
  float stopRadius = stopPlace.w * sizeScale;
  if (span <= startRadius + stopRadius) return false;
  /* The link leaves its dot at the edge one sees, not at the ball's surface:
     a link coming towards the viewer would else be drawn across the ball.
     The flatter the way on the screen, the longer the part left out. */
  float flatness = max(length(way.xy) / span, 0.05);
  float startCut = startRadius / flatness;
  float stopCut = stopRadius / flatness;
  if (startCut + stopCut >= span) return false;
  start += way / span * startCut;
  stop -= way / span * stopCut;
  // Cut at the nearest visible depth: behind the eye a line would flip over
  float limit = -near();
  if (start.z > limit && stop.z > limit) return false;
  if (start.z > limit) start = mix(start, stop, (start.z - limit) / (start.z - stop.z));
  else if (stop.z > limit) stop = mix(stop, start, (stop.z - limit) / (stop.z - start.z));
  return true;
}
vec4 linkColor(vec4 plain, float depth) {
  int first = int(ends.x);
  int second = int(ends.y);
  bool isFocus = focus >= 0 && (first == focus || second == focus);
  float lit = isFocus ? 1.0 : 0.0;
  if (focus < 0) lit = min(texelFetch(looks, texelOf(first), 0).a, texelFetch(looks, texelOf(second), 0).a);
  float shown = mix(1.0, mix(${(GRAPH3D_FADED / 2).toFixed(3)}, 1.0, lit), fade);
  float strength = plain.a * ${GRAPH3D_LINE_OPACITY.toFixed(2)} * shown * clearness(depth);
  vec4 quiet = vec4(plain.rgb, strength);
  return isFocus ? mix(quiet, focusColor, fade) : quiet;
}
void hide() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  color = vec4(0.0);
}
`;
const GRAPH3D_LINE_VERTEX = `${GRAPH3D_LINK_BODY}
void main() {
  vec3 start;
  vec3 stop;
  if (!linkEnds(start, stop)) { hide(); return; }
  bool atStart = gl_VertexID < 2;
  vec4 startSpot = onScreen(start);
  vec4 stopSpot = onScreen(stop);
  vec2 along = (stopSpot.xy / stopSpot.w - startSpot.xy / startSpot.w) * viewport;
  along = normalize(along + vec2(1e-6));
  vec2 side = vec2(-along.y, along.x) * ((gl_VertexID & 1) == 0 ? 1.0 : -1.0);
  gl_Position = atStart ? startSpot : stopSpot;
  // Thinner than one pixel cannot be drawn: the line gets fainter instead
  gl_Position.xy += side * max(lineWidth, 1.0) / viewport * gl_Position.w;
  color = linkColor(lineColor, atStart ? -start.z : -stop.z);
  color.a *= min(lineWidth, 1.0);
}`;
// The arrow of Obsidian's 2D graph: tip at the target's edge, two halves with a notch
const GRAPH3D_ARROW_VERTEX = `${GRAPH3D_LINK_BODY}
uniform float arrowScale;
const vec2 shape[6] = vec2[6](vec2(0, 0), vec2(-4, -2), vec2(-3, 0), vec2(0, 0), vec2(-3, 0), vec2(-4, 2));
void main() {
  vec3 start;
  vec3 stop;
  if (!linkEnds(start, stop)) { hide(); return; }
  vec4 startSpot = onScreen(start);
  vec4 stopSpot = onScreen(stop);
  vec2 along = (stopSpot.xy / stopSpot.w - startSpot.xy / startSpot.w) * viewport / 2.0;
  vec2 corner = shape[gl_VertexID] * arrowScale;
  // No room for an arrow between the two dots
  if (length(along) < arrowScale * 4.0) { hide(); return; }
  along = normalize(along);
  gl_Position = stopSpot;
  gl_Position.xy += (along * corner.x + vec2(-along.y, along.x) * corner.y) * 2.0 / viewport * gl_Position.w;
  color = linkColor(lineColor, -stop.z);
}`;
const GRAPH3D_LINK_FRAGMENT = `#version 300 es
precision highp float;
in vec4 color;
out vec4 result;
void main() {
  if (color.a <= 0.002) discard;
  result = color;
}`;

// 0xrrggbb as three 0-1 numbers
const rgbParts = (rgb) => [((rgb >> 16) & 255) / 255, ((rgb >> 8) & 255) / 255, (rgb & 255) / 255];

/* Draws the graph with WebGL2 on one canvas. It holds only what is on the
   graphics card; setDots() and setLinks() fill it, draw() uses it. */
class Graph3dPainter {
  constructor(canvas) {
    this.canvas = canvas;
    // alpha: false, since dots fade towards the background's color, not to transparent
    this.gl = canvas.getContext("webgl2", { antialias: true, alpha: false, powerPreference: "high-performance" });
    if (!this.gl) throw new Error("WebGL2 is not available");
    try {
      this.buildPrograms();
    } catch (error) {
      this.destroy();
      throw error;
    }
    this.dotCount = 0;
    this.textureRows = 0;
    this.lineCount = 0;
    this.arrowCount = 0;
  }

  buildPrograms() {
    const { gl } = this;
    this.dots = this.buildProgram(GRAPH3D_DOT_VERTEX, GRAPH3D_DOT_FRAGMENT);
    this.lines = this.buildProgram(GRAPH3D_LINE_VERTEX, GRAPH3D_LINK_FRAGMENT);
    this.arrows = this.buildProgram(GRAPH3D_ARROW_VERTEX, GRAPH3D_LINK_FRAGMENT);
    this.dotArray = gl.createVertexArray(); // no attributes: the shader reads everything from the textures
    this.lineArray = this.buildLinkArray();
    this.arrowArray = this.buildLinkArray();
    this.places = this.buildTexture();
    this.looks = this.buildTexture();
  }

  // { program, at(name) }: at() looks a uniform's location up once
  buildProgram(vertexSource, fragmentSource) {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(`3D graph shader: ${gl.getShaderInfoLog(shader)}`);
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(`3D graph shader program: ${gl.getProgramInfoLog(program)}`);
    }
    const locations = new Map();
    const at = (name) => {
      if (!locations.has(name)) locations.set(name, gl.getUniformLocation(program, name));
      return locations.get(name);
    };
    return { program, at };
  }

  buildLinkArray() {
    const { gl } = this;
    const array = gl.createVertexArray();
    const buffer = gl.createBuffer();
    gl.bindVertexArray(array);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 0, 0);
    gl.vertexAttribDivisor(0, 1); // the same pair of dots for all corners of a link
    gl.bindVertexArray(null);
    return { array, buffer };
  }

  buildTexture() {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }

  // Room for this many dots; both arrays are then sent whole rows at a time
  reserveDots(count) {
    const { gl } = this;
    this.dotCount = count;
    this.textureRows = Math.max(1, Math.ceil(count / GRAPH3D_TEXTURE_WIDTH));
    gl.bindTexture(gl.TEXTURE_2D, this.places);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, GRAPH3D_TEXTURE_WIDTH, this.textureRows, 0, gl.RGBA, gl.FLOAT, null);
    gl.bindTexture(gl.TEXTURE_2D, this.looks);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, GRAPH3D_TEXTURE_WIDTH, this.textureRows, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  }

  // places: Float32Array, 4 numbers per dot; looks: Uint8Array, 4 per dot; both padded to whole rows
  sendPlaces(places) {
    this.sendTexture(this.places, this.gl.FLOAT, places);
  }

  sendLooks(looks) {
    this.sendTexture(this.looks, this.gl.UNSIGNED_BYTE, looks);
  }

  sendTexture(texture, type, data) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, GRAPH3D_TEXTURE_WIDTH, this.textureRows, gl.RGBA, type, data);
  }

  // Pairs of dot numbers: the links drawn as lines (one per pair of dots), and all of them for the arrows
  setLinks(linePairs, arrowPairs) {
    const { gl } = this;
    this.lineCount = linePairs.length / 2;
    this.arrowCount = arrowPairs.length / 2;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineArray.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, linePairs, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.arrowArray.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, arrowPairs, gl.STATIC_DRAW);
  }

  /* One frame. look: { camera, sizeScale, fade, focus, haze, background,
     colors, lineWidth, hasArrows }; colors are the renderer's { a, rgb }. */
  draw(look) {
    const { gl, canvas } = this;
    const { colors } = look;
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(...rgbParts(look.background), 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (this.dotCount === 0) return;
    gl.enable(gl.DEPTH_TEST);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.looks);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.places);

    // Dots first: solid, they hide the links behind them
    this.useProgram(this.dots, look);
    gl.uniform3fv(this.dots.at("focusColor"), rgbParts(colors.fillHighlight.rgb));
    gl.uniform3fv(this.dots.at("ringColor"), rgbParts(colors.circle.rgb));
    gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.bindVertexArray(this.dotArray);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.dotCount);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    this.useProgram(this.lines, look);
    this.setLinkColors(this.lines, colors.line, colors.lineHighlight);
    gl.uniform1f(this.lines.at("lineWidth"), look.lineWidth);
    gl.bindVertexArray(this.lineArray.array);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.lineCount);
    if (look.hasArrows) {
      this.useProgram(this.arrows, look);
      this.setLinkColors(this.arrows, colors.arrow, colors.lineHighlight);
      gl.uniform1f(this.arrows.at("arrowScale"), 2 * Math.sqrt(look.lineWidth));
      gl.bindVertexArray(this.arrowArray.array);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.arrowCount);
    }
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
  }

  setLinkColors({ at }, plain, highlight) {
    this.gl.uniform4f(at("lineColor"), ...rgbParts(plain.rgb), plain.a);
    this.gl.uniform4f(at("focusColor"), ...rgbParts(highlight.rgb), highlight.a);
  }

  // The uniforms all three programs share (GRAPH3D_SHADER_HEAD)
  useProgram({ program, at }, { camera, sizeScale, fade, focus, haze, background }) {
    const { gl } = this;
    gl.useProgram(program);
    gl.uniform1i(at("places"), 0);
    gl.uniform1i(at("looks"), 1);
    gl.uniformMatrix3fv(at("axes"), false, [...camera.right, ...camera.up, ...camera.back]);
    gl.uniform3fv(at("target"), camera.now.target);
    gl.uniform1f(at("distanceToTarget"), camera.now.distance);
    gl.uniform1f(at("focal"), camera.focal);
    gl.uniform2f(at("viewport"), camera.width, camera.height);
    gl.uniform1f(at("sizeScale"), sizeScale);
    gl.uniform1f(at("fade"), fade);
    gl.uniform1i(at("focus"), focus);
    gl.uniform2f(at("haze"), ...haze);
    gl.uniform3fv(at("background"), rgbParts(background));
  }

  // Free the graphics card at once; the browser allows only a few of these canvases
  destroy() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

/* The names of the dots, on a 2D canvas over the graph. Names overlap badly
   in depth, so the nearest ones are placed first and one that would cover
   another is left out; each fades in and out, so nothing blinks.
   While one zooms or turns, every name changes size in every frame, and
   the browser draws the letters again for each new font size: 33 to 67 ms
   per frame with 70 names (measured 2026-12-26). So each name is drawn
   once into a picture, which is then only moved and scaled. */
class Graph3dLabels {
  constructor(canvas) {
    this.canvas = canvas;
    this.context = canvas.getContext("2d");
    this.isEmpty = true;
    this.pictures = new Map(); // node -> its picture (drawPicture), the last used at the end
    this.newPictureCount = 0; // drawn in this frame
  }

  /* Draw the names for this frame; true while one is still fading.
     look: { ms, textColor, background, isLit(node), fade } */
  draw(nodes, places, renderer, look) {
    const { context, canvas } = this;
    const focus = renderer.getHighlightNode();
    const candidates = this.findCandidates(nodes, places, renderer, look);
    if (!this.isEmpty) context.clearRect(0, 0, canvas.width, canvas.height);
    this.isEmpty = true;

    const taken = []; // boxes already covered by a name
    let isFading = false;
    this.newPictureCount = 0;
    const share = glideShare(look.ms, 90);
    for (const { node, x, y, radius, scale, wanted } of candidates) {
      const isFocus = node === focus;
      const size = graph3dLabelSize(node.getSize(), scale, isFocus);
      const text = this.textOf(node, isFocus);
      // Measured once and kept in font sizes; the hovered dot's uncut name is measured each time
      if (!isFocus) node.labelWidth ??= this.measure(text);
      const width = (isFocus ? this.measure(text) : node.labelWidth) * size;
      const half = width / 2 + 4;
      const top = y + radius + 5;
      const box = [x - half, top, x + half, top + size * 1.2];
      const hasRoom = wanted > 0 && taken.length < GRAPH3D_MAX_LABELS;
      const isFree = isFocus || (hasRoom && !taken.some((other) => box[0] < other[2] && other[0] < box[2] && box[1] < other[3] && other[1] < box[3]));
      const aim = isFree && hasRoom ? wanted : 0;
      if (aim > 0) taken.push(box);
      if (aim === 0 && node.labelOpacity === 0) continue;
      // The hovered name is a single one and changes its text: drawn directly
      const picture = isFocus ? null : this.pictureOf(node, text, graph3dPictureSize(size), look);
      if (!isFocus && !picture?.isCurrent) isFading = true; // its turn comes in a later frame
      if (!isFocus && !picture) continue;
      node.labelOpacity += (aim - node.labelOpacity) * (isFocus ? 1 : share);
      if (Math.abs(aim - node.labelOpacity) > 0.02) isFading = true;
      else node.labelOpacity = aim;
      if (node.labelOpacity <= 0.02) continue;
      this.isEmpty = false;
      context.globalAlpha = node.labelOpacity;
      if (isFocus) {
        this.write(context, text, x, top, size, look);
      } else {
        const stretch = size / picture.size;
        const { canvas: image, margin } = picture;
        context.drawImage(image, x - (image.width / 2) * stretch, top - margin * stretch, image.width * stretch, image.height * stretch);
      }
    }
    context.globalAlpha = 1;
    return isFading;
  }

  // The width of a text in font sizes
  measure(text) {
    this.context.font = `${GRAPH3D_LABEL_MEASURE_SIZE}px ${GRAPH3D_LABEL_FONT}`;
    return this.context.measureText(text).width / GRAPH3D_LABEL_MEASURE_SIZE;
  }

  // Write a text centered on x, under top. look: { textColor, background }
  write(context, text, x, top, size, look) {
    context.font = `${size}px ${GRAPH3D_LABEL_FONT}`;
    context.textAlign = "center";
    context.textBaseline = "top";
    context.lineJoin = "round";
    // A rim in the background's color keeps the name readable over links
    context.lineWidth = GRAPH3D_LABEL_RIM;
    context.strokeStyle = look.background;
    context.strokeText(text, x, top);
    context.fillStyle = look.textColor;
    context.fillText(text, x, top);
  }

  /* The picture of a dot's name. When this frame has already drawn its share
     of new ones, the old picture (isCurrent false), or null without one. */
  pictureOf(node, text, size, look) {
    const old = this.pictures.get(node);
    const state = [text, size, look.textColor, look.background].join("\n");
    let picture = old;
    if (old?.state !== state && this.newPictureCount < GRAPH3D_LABEL_NEW_PER_FRAME) {
      this.newPictureCount += 1;
      picture = this.drawPicture(old?.canvas ?? document.createElement("canvas"), text, size, node.labelWidth, look);
      picture.state = state;
    }
    if (!picture) return null;
    picture.isCurrent = picture.state === state;
    this.pictures.delete(node); // so that it goes to the end
    this.pictures.set(node, picture);
    const [[longestUnused]] = this.pictures; // a Map gives its entries in the order they were added
    if (this.pictures.size > GRAPH3D_LABEL_PICTURES) this.pictures.delete(longestUnused);
    return picture;
  }

  // size: the font size, in pixels; margin: the room around the text, for its rim
  drawPicture(canvas, text, size, widthInSizes, look) {
    const margin = GRAPH3D_LABEL_RIM + 1;
    canvas.width = Math.ceil(widthInSizes * size) + 2 * margin; // this also clears it
    canvas.height = Math.ceil(size * 1.4) + 2 * margin; // 1.4: letters that go under the line, and emoji
    this.write(canvas.getContext("2d"), text, canvas.width / 2, margin, size, look);
    return { canvas, size, margin };
  }

  textOf(node, isWhole) {
    const text = node.getDisplayText();
    return isWhole || text.length <= GRAPH3D_LABEL_LETTERS ? text : `${text.slice(0, GRAPH3D_LABEL_LETTERS - 1)}…`;
  }

  /* The dots that want a name or still show one, nearest first. As in the
     2D graph, a name appears only when one zooms in: as its dot grows on
     screen, at the same size as there (textAlpha, 1.15.1 app.js), moved by
     the Text fade slider. The hovered dot always has its name. */
  findCandidates(nodes, places, renderer, look) {
    const { camera } = renderer;
    const { target, distance } = camera.now;
    const { right, up, back, focal, width, height } = camera;
    const focus = renderer.getHighlightNode();
    const near = Math.max(distance * 0.02, 1);
    // The depth where a name starts to show: farther dots are skipped without more math
    const farthest = focal * Math.pow(2, 1 - renderer.fTextShowMult);
    const found = [];
    for (const node of nodes) {
      const at = node.index * 4;
      const dx = places[at] - target[0];
      const dy = places[at + 1] - target[1];
      const dz = places[at + 2] - target[2];
      const depth = distance - (dx * back[0] + dy * back[1] + dz * back[2]);
      const isLit = look.isLit(node);
      const isWanted = depth > near && (depth < farthest || node === focus);
      if (!isWanted && node.labelOpacity === 0) continue;
      const scale = focal / Math.max(depth, near);
      const x = width / 2 + (dx * right[0] + dy * right[1] + dz * right[2]) * scale;
      const y = height / 2 - (dx * up[0] + dy * up[1] + dz * up[2]) * scale;
      const isOutside = x < -100 || y < -100 || x > width + 100 || y > height + 100;
      let wanted = Math.max(0, Math.min(1, Math.log2(scale) + 1 - renderer.fTextShowMult));
      if (node === focus) wanted = 1;
      else if (!isLit) wanted *= 1 - look.fade * (1 - GRAPH3D_FADED);
      if (!isWanted || isOutside) wanted = 0;
      if (isOutside) {
        node.labelOpacity = 0;
        continue;
      }
      // One already shown goes before a slightly nearer one, so names do not swap places while turning
      const order = node === focus ? -1 : depth * (node.labelOpacity > 0 ? 0.8 : 1) * (isLit ? 0.1 : 1);
      found.push({ node, x, y, scale, radius: places[at + 3] * renderer.nodeScale * scale, wanted, order });
    }
    return found.sort((first, second) => first.order - second.order);
  }
}

/* Mouse and touch on the 3D graph. Drag an empty spot to turn, with the
   right or middle button, Shift or Ctrl to move; wheel to zoom towards the
   pointer; drag a dot to pull it; click a dot to open it, Shift + click to
   fly to it; double-click an empty spot to see everything. One finger turns,
   two move and zoom. */
class Graph3dPointer {
  constructor(renderer, canvas) {
    this.renderer = renderer;
    this.canvas = canvas;
    this.lastEvent = null; // the last mouse position over the canvas, or null
    this.press = null; // the button held: { mode, node, button, x, y, time, hasMoved, speed }
    this.touches = new Map(); // pointer id -> its last event
    const listen = (name, handler, options) => canvas.addEventListener(name, handler, options);
    // As in Obsidian's renderer: a press must not take the focus, or the arrow keys stop working
    listen("mousedown", (event) => event.preventDefault());
    listen("pointerdown", (event) => this.onDown(event));
    listen("pointermove", (event) => this.onMove(event));
    listen("pointerup", (event) => this.onUp(event));
    listen("pointercancel", (event) => this.onCancel(event));
    listen("pointerleave", () => this.onLeave());
    listen("wheel", (event) => this.onWheel(event), { passive: false });
    listen("contextmenu", (event) => this.onMenu(event));
    listen("dblclick", (event) => {
      if (!this.nodeAt(event)) renderer.fit();
    });
  }

  // Whether the pointer is busy with something else than pointing at dots
  get isMoving() {
    return this.press !== null && this.press.hasMoved;
  }

  nodeAt(event) {
    return this.renderer.pick(...this.pixelOf(event));
  }

  /* The canvas pixel an event is over. Not from offsetX: on a scaled display
     Electron (Obsidian 1.15.1, scale 1.75) divided it by the scale for a
     simulated PointerEvent, though not for a MouseEvent. */
  pixelOf(event) {
    const box = this.canvas.getBoundingClientRect();
    const { pixelRatio } = this.renderer;
    return [(event.clientX - box.x) * pixelRatio, (event.clientY - box.y) * pixelRatio];
  }

  onDown(event) {
    this.renderer.stopFollowing();
    this.canvas.setPointerCapture(event.pointerId);
    if (event.pointerType === "touch") {
      this.touches.set(event.pointerId, event);
      if (this.touches.size > 1) {
        this.endHold();
        this.press = null;
        return;
      }
    }
    const node = this.nodeAt(event);
    const isMove = event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey;
    let mode = isMove ? "pan" : "turn";
    if (node) mode = event.button === 0 && !event.shiftKey ? "hold" : "none";
    this.press = { mode, node, button: event.button, x: event.clientX, y: event.clientY, time: event.timeStamp, hasMoved: false, speed: null };
    this.renderer.camera.spin = [0, 0];
  }

  onMove(event) {
    if (event.pointerType === "touch") {
      if (this.touches.size > 1) this.pinch(event);
      if (this.touches.has(event.pointerId)) this.touches.set(event.pointerId, event);
    } else {
      this.lastEvent = event;
      this.renderer.changed();
    }
    const { press } = this;
    if (!press || this.touches.size > 1) return;
    const x = event.clientX - press.x;
    const y = event.clientY - press.y;
    if (!press.hasMoved && Math.hypot(x, y) < GRAPH3D_CLICK_SLOP_PX) return;
    if (!press.hasMoved) this.setGrabbing(true);
    press.hasMoved = true;
    this.drag(event, press, x, y, Math.max(1, event.timeStamp - press.time));
    Object.assign(press, { x: event.clientX, y: event.clientY, time: event.timeStamp });
  }

  drag(event, press, x, y, ms) {
    const { renderer } = this;
    const { camera, pixelRatio } = renderer;
    if (press.mode === "turn") {
      const turn = [-x * GRAPH3D_TURN_PER_PX, y * GRAPH3D_TURN_PER_PX];
      camera.turn(...turn);
      // The speed over the last moves, for the glide after the button is let go
      camera.spin = [0, 0];
      press.speed = (press.speed ?? [0, 0]).map((speed, axis) => speed * 0.6 + (turn[axis] / ms) * 0.4);
    } else if (press.mode === "pan") {
      camera.pan(x * pixelRatio, y * pixelRatio);
    } else if (press.mode === "hold") {
      renderer.holdNode(press.node, ...this.pixelOf(event));
    }
    renderer.changed();
  }

  // Two fingers: their middle moves the graph, their distance zooms it
  pinch(event) {
    const before = [...this.touches.values()].slice(0, 2);
    const after = before.map((touch) => (touch.pointerId === event.pointerId ? event : touch));
    const middle = (pair) => [(pair[0].clientX + pair[1].clientX) / 2, (pair[0].clientY + pair[1].clientY) / 2];
    const gap = (pair) => Math.max(10, Math.hypot(pair[0].clientX - pair[1].clientX, pair[0].clientY - pair[1].clientY));
    const { camera, pixelRatio } = this.renderer;
    const [oldX, oldY] = middle(before);
    const [newX, newY] = middle(after);
    camera.pan((newX - oldX) * pixelRatio, (newY - oldY) * pixelRatio);
    camera.zoom(gap(before) / gap(after));
    this.renderer.changed();
  }

  onUp(event) {
    this.touches.delete(event.pointerId);
    const { press, renderer } = this;
    this.press = null;
    if (!press) return;
    this.setGrabbing(false);
    if (press.hasMoved) {
      const hasStopped = event.timeStamp - press.time > 80; // held still before letting go: no glide
      if (press.mode === "turn" && press.speed && !hasStopped) renderer.camera.spin = press.speed;
      if (press.mode === "hold") renderer.releaseNode();
      renderer.changed();
      return;
    }
    // Middle click opens in a new tab, which the engine reads from the event
    if (!press.node || press.button > 1) return;
    if (event.shiftKey) renderer.flyTo(press.node);
    else renderer.onNodeClick?.(event, press.node.id, press.node.type);
  }

  onCancel(event) {
    this.touches.delete(event.pointerId);
    this.endHold();
    this.dropPress();
  }

  // Forget the button held; what it does until it is let go does not count
  dropPress() {
    this.press = null;
    this.setGrabbing(false);
  }

  onLeave() {
    this.lastEvent = null;
    this.renderer.changed();
  }

  endHold() {
    if (this.press?.mode === "hold" && this.press.hasMoved) this.renderer.releaseNode();
  }

  onWheel(event) {
    event.preventDefault();
    this.renderer.stopFollowing();
    const { renderer } = this;
    const unit = { 1: GRAPH3D_WHEEL_LINE_PX, 2: GRAPH3D_WHEEL_PAGE_PX }[event.deltaMode] ?? 1;
    const factor = Math.pow(GRAPH3D_ZOOM_PER_NOTCH, (event.deltaY * unit) / 120);
    const [x, y] = this.pixelOf(event);
    // Towards the dot under the pointer, at its own depth; else towards the plane of the target
    const node = renderer.pick(x, y);
    renderer.camera.zoom(factor, node ? renderer.placeOf(node) : renderer.camera.unproject(x, y));
    renderer.changed();
  }

  // Linux and macOS send this on the press, Windows after it; on an empty spot the right button moves the graph
  onMenu(event) {
    event.preventDefault();
    const node = this.nodeAt(event);
    if (!node || this.isMoving) return;
    this.press = null;
    this.renderer.onNodeRightClick?.(event, node.id, node.type);
  }

  setGrabbing(isGrabbing) {
    this.canvas.style.cursor = isGrabbing ? "grabbing" : "";
  }
}

// The colors of the graph, by the CSS class Obsidian's themes give each (1.15.1 app.css: .graph-view.color-fill)
const GRAPH3D_COLOR_CLASSES = {
  fill: "color-fill",
  fillFocused: "color-fill-focused",
  fillTag: "color-fill-tag",
  fillUnresolved: "color-fill-unresolved",
  fillAttachment: "color-fill-attachment",
  arrow: "color-arrow",
  circle: "color-circle",
  line: "color-line",
  text: "color-text",
  fillHighlight: "color-fill-highlight",
  lineHighlight: "color-line-highlight",
};

/* The renderer Obsidian's GraphEngine draws through. Fields and methods up
   to destroy() have the names and meaning of its own renderer (1.15.1
   app.js); GraphFileTypesTab uses the same ones. */
class Graph3dRenderer {
  constructor(containerEl) {
    this.containerEl = containerEl;
    this.isGraph3d = true;
    this.nodes = [];
    this.links = [];
    this.nodeLookup = Object.create(null); // id -> node
    this.colors = {};
    this.background = 0; // 0xrrggbb
    this.keyboardActions = {}; // set by the engine while a key is down
    this.targetScale = 1; // the 2D zoom, which the engine watches; the 3D graph never changes it
    this.nodeScale = 1;
    this.fNodeSizeMult = 1;
    this.fLineSizeMult = 1;
    this.fTextShowMult = 0;
    this.fShowArrow = false;
    this.dragNode = null;
    this.highlightNode = null;
    this.onNodeClick = null;
    this.onNodeRightClick = null;
    this.onNodeHover = null;
    this.onNodeUnhover = null;
    this.destroyed = false;

    this.places = new Float32Array(0); // 4 per dot: where it is drawn, and its radius
    this.goals = null; // 3 per dot: where the layout last put it
    this.looks = new Uint8Array(0); // 4 per dot: color, and how lit it is, 0 to 255
    this.generation = 0; // number of the last graph sent to the layout
    this.sentNodes = new Map(); // generation -> its nodes, in the order sent; dropped once a newer one answers
    this.haveLinksChanged = true;
    this.haveLooksChanged = true;
    this.havePlacesChanged = true;
    this.painterNeedsPlaces = false; // places or sizes changed since the graphics card got them
    this.litNodes = null; // lit from the file list
    this.focusNode = null; // the dot the fade is about; stays while it fades out
    this.litSet = null; // every lit dot, or null for all
    this.litAbout = null; // the dot or file list set litSet was made for; null: make it again
    this.fade = 0; // 0: all dots clear, 1: only the lit ones
    this.litShare = 1; // part of the way to lit or not lit a dot goes in this frame
    this.isFollowing = true; // the camera keeps the whole graph in view until it is used
    this.bounds = { center: [0, 0, 0], radius: 1000 };
    this.boundsAge = Infinity; // frames with moving dots since they were measured
    this.hasBeenSeen = false; // the camera has gone to the graph once
    this.frame = null; // { win, id } of the frame asked for
    this.lastTime = 0;

    this.camera = new Graph3dCamera();
    this.painter = null;
    this.worker = null;
    this.pointer = null;
    this.resizeObserver = null;
    try {
      this.start();
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  start() {
    const { containerEl } = this;
    this.buildCanvases();
    this.startWorker();
    this.pointer = new Graph3dPointer(this, this.canvas);
    this.testCSS();
    // Also fires when a hidden tab is shown again, and in a popout window
    this.resizeObserver = new (windowOf(containerEl).ResizeObserver)(() => this.onResize());
    this.resizeObserver.observe(containerEl);
    this.onResize();
  }

  buildCanvases() {
    const { containerEl } = this;
    Object.assign(containerEl.style, { padding: "0", overflow: "hidden", position: "relative" });
    this.canvas = containerEl.createEl("canvas", { cls: "graph-3d-canvas" });
    this.labelCanvas = containerEl.createEl("canvas", { cls: "graph-3d-canvas graph-3d-labels" });
    this.labels = new Graph3dLabels(this.labelCanvas);
    this.painter = new Graph3dPainter(this.canvas);
    this.px = this.painter; // Obsidian's view menu asks for px before it offers a screenshot
    // The system can take the graphics card away (sleep, driver restart) and give it back empty
    this.canvas.addEventListener("webglcontextlost", (event) => event.preventDefault());
    this.canvas.addEventListener("webglcontextrestored", () => {
      if (this.destroyed) return;
      this.painter.buildPrograms();
      this.painter.reserveDots(this.nodes.length);
      this.haveLinksChanged = true;
      this.haveLooksChanged = true;
      this.havePlacesChanged = true;
      this.changed();
    });
  }

  startWorker() {
    const source = `"use strict";(${graph3dWorker.toString()})(self);`;
    const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
    this.worker = new Worker(url, { name: "3D graph layout" });
    URL.revokeObjectURL(url);
    this.worker.onmessage = ({ data }) => this.takePositions(data);
    this.worker.onerror = (event) => console.error("3D graph: the layout stopped", event.message);
  }

  // ---- What the engine calls ----

  // The engine's graph: { nodes: { id: { type, links, color? } }, weights? }
  setData({ nodes: wanted, weights }) {
    if (this.destroyed) return; // a time-lapse goes on for a moment after its tab closed
    const hasNewShape = this.hasNewShape(wanted);
    if (hasNewShape) this.rebuild(wanted);
    for (const node of this.nodes) {
      const { type, color } = wanted[node.id];
      node.type = type;
      node.color = color || null;
      node.weight = weights ? weights[node.id] ?? 0 : node.linkCount;
    }
    if (hasNewShape) this.sendGraph();
    this.restyle();
  }

  // Whether dots or links differ from the ones shown; colors alone need no new layout
  hasNewShape(wanted) {
    const ids = Object.keys(wanted);
    if (ids.length !== this.nodes.length) return true;
    return ids.some((id) => {
      const node = this.nodeLookup[id];
      if (!node) return true;
      const targets = Object.keys(wanted[id].links).filter((target) => target !== id && Object.hasOwn(wanted, target));
      return targets.length !== Object.keys(node.forward).length || targets.some((target) => !node.forward[target]);
    });
  }

  rebuild(wanted) {
    const before = this.nodeLookup;
    this.nodeLookup = Object.create(null);
    this.nodes = Object.keys(wanted).map((id) => {
      const node = before[id] ?? new Graph3dNode(this, id, wanted[id].type);
      node.forward = Object.create(null);
      node.reverse = Object.create(null);
      this.nodeLookup[id] = node;
      return node;
    });
    this.links = [];
    for (const source of this.nodes) {
      for (const id of Object.keys(wanted[source.id].links)) {
        const target = this.nodeLookup[id];
        if (!target || target === source) continue;
        const link = { source, target };
        source.forward[id] = link;
        target.reverse[source.id] = link;
        this.links.push(link);
      }
    }
    for (const node of this.nodes) node.linkCount = node.getRelated().length;
    // A dot that is gone cannot stay held, hovered or lit
    const isThere = (node) => node && this.nodeLookup[node.id] === node;
    if (this.dragNode && !isThere(this.dragNode)) this.releaseNode();
    if (this.highlightNode && !isThere(this.highlightNode)) this.setHovered(null);
    if (!isThere(this.focusNode)) this.focusNode = null;
    // Nor pressed: its old number now belongs to another dot
    const { pointer } = this;
    if (pointer.press?.node && !isThere(pointer.press.node)) pointer.dropPress();
    this.litAbout = null; // a lit dot can have other neighbours now
  }

  /* Give every dot its place in the arrays and start the layout on the new
     graph. A dot that was there keeps its place; a new one starts beside the
     dots it is linked to. */
  sendGraph() {
    const { nodes, places: oldPlaces, goals: oldGoals } = this;
    const count = nodes.length;
    const rows = Math.max(1, Math.ceil(count / GRAPH3D_TEXTURE_WIDTH));
    const places = new Float32Array(rows * GRAPH3D_TEXTURE_WIDTH * 4);
    const previous = new Int32Array(count);
    const starts = new Float32Array(count * 3);
    const oldIndexes = new Map(nodes.map((node) => [node, node.index]));
    const crowd = 90 * Math.cbrt(count) + 100; // radius of the ball new dots start in
    nodes.forEach((node, index) => {
      const old = oldIndexes.get(node);
      previous[index] = old;
      let start = null;
      if (old >= 0) start = oldPlaces.subarray(old * 4, old * 4 + 3);
      else start = this.startOf(node, oldIndexes, oldPlaces) ?? randomInBall(crowd);
      places.set(start, index * 4);
      starts.set(start, index * 3);
    });
    nodes.forEach((node, index) => {
      node.index = index;
    });
    this.places = places;
    // The layout's last word on the dots that stay, until its next one
    this.goals = new Float32Array(starts);
    if (oldGoals) {
      previous.forEach((old, index) => {
        if (old >= 0) this.goals.set(oldGoals.subarray(old * 3, old * 3 + 3), index * 3);
      });
    }
    this.looks = new Uint8Array(rows * GRAPH3D_TEXTURE_WIDTH * 4);
    this.generation += 1;
    this.painter.reserveDots(count);
    this.haveLinksChanged = true;
    this.havePlacesChanged = true;
    this.boundsAge = Infinity;
    const links = this.pairsOf(this.links);
    this.worker.postMessage({ type: "graph", generation: this.generation, previous, starts, links });
    this.sentNodes.set(this.generation, nodes);
    if (this.dragNode) this.sendHold(); // a new graph makes the layout let go of it
  }

  // Beside the dots it is linked to and that have a place already; null when there is none
  startOf(node, oldIndexes, oldPlaces) {
    const middle = [0, 0, 0];
    let found = 0;
    for (const id of node.getRelated()) {
      const old = oldIndexes.get(this.nodeLookup[id]);
      if (old < 0) continue;
      found += 1;
      for (let axis = 0; axis < 3; axis++) middle[axis] += oldPlaces[old * 4 + axis];
    }
    if (found === 0) return null;
    const aside = randomInBall(120);
    return middle.map((sum, axis) => sum / found + aside[axis]);
  }

  // Links as pairs of dot numbers, one after another
  pairsOf(links) {
    const pairs = new Uint32Array(links.length * 2);
    links.forEach(({ source, target }, at) => {
      pairs[at * 2] = source.index;
      pairs[at * 2 + 1] = target.index;
    });
    return pairs;
  }

  setRenderOptions({ nodeSizeMultiplier, lineSizeMultiplier, showArrow, textFadeMultiplier }) {
    if (typeof nodeSizeMultiplier === "number") this.fNodeSizeMult = nodeSizeMultiplier;
    if (typeof lineSizeMultiplier === "number") this.fLineSizeMult = lineSizeMultiplier;
    if (typeof textFadeMultiplier === "number") this.fTextShowMult = textFadeMultiplier;
    if (typeof showArrow === "boolean") this.fShowArrow = showArrow;
    this.restyle();
  }

  setForces(forces) {
    this.worker.postMessage({ type: "forces", forces });
  }

  getHighlightNode() {
    return this.dragNode || this.highlightNode;
  }

  // The engine sets the saved 2D zoom through this; the 3D camera has its own
  zoomTo() {}

  // The local graph calls this when it changes file
  resetPan() {
    this.fit();
  }

  changed() {
    if (this.destroyed || this.camera.width <= 1) return;
    const win = windowOf(this.containerEl);
    if (this.frame?.win === win) return;
    // Asked from the window the tab was in before; if that one is closed, the frame never comes
    this.frame?.win.cancelAnimationFrame(this.frame.id);
    this.frame = { win, id: win.requestAnimationFrame((time) => this.onFrame(time)) };
  }

  onResize() {
    const { containerEl, camera } = this;
    const { clientWidth, clientHeight } = containerEl;
    this.pixelRatio = Math.min(windowOf(containerEl).devicePixelRatio || 1, GRAPH3D_MAX_PIXEL_RATIO);
    const width = Math.round(clientWidth * this.pixelRatio);
    const height = Math.round(clientHeight * this.pixelRatio);
    camera.resize(Math.max(1, width), Math.max(1, height));
    if (width === 0 || height === 0) return; // the tab is behind another one
    for (const canvas of [this.canvas, this.labelCanvas]) {
      // Setting a canvas's size clears it, also to the same size
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    this.draw(performance.now()); // in this frame, or the cleared canvas would flash
    this.changed();
  }

  // Read the theme's colors again (the engine calls it on "css-change")
  testCSS() {
    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    // The canvas turns any CSS color into bytes: rgb(), color(srgb ...), names
    const read = (color, opacity) => {
      probe.clearRect(0, 0, 1, 1);
      probe.fillStyle = "transparent"; // an empty or unknown color leaves fillStyle as it was
      probe.fillStyle = color;
      probe.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = probe.getImageData(0, 0, 1, 1).data;
      return { a: (alpha / 255) * opacity, rgb: (red << 16) | (green << 8) | blue };
    };
    for (const [name, cls] of Object.entries(GRAPH3D_COLOR_CLASSES)) {
      const probeEl = document.body.createDiv({ cls: `graph-view ${cls}` });
      const style = getComputedStyle(probeEl);
      const opacity = Number.parseFloat(style.opacity);
      this.colors[name] = read(style.color, Number.isNaN(opacity) ? 1 : opacity);
      probeEl.remove();
    }
    this.background = this.readBackground(read);
    this.restyle();
  }

  // The first solid background from the graph outwards: the dots fade towards it
  readBackground(read) {
    for (let el = this.containerEl; el; el = el.parentElement) {
      const { a, rgb } = read(getComputedStyle(el).backgroundColor, 1);
      if (a > 0.99) return rgb;
    }
    return document.body.classList.contains("theme-dark") ? 0x1e1e1e : 0xffffff;
  }

  // For "Copy screenshot": the graph and its names on one canvas
  getTransparentScreenshot() {
    this.draw(performance.now());
    const picture = document.createElement("canvas");
    picture.width = this.canvas.width;
    picture.height = this.canvas.height;
    const context = picture.getContext("2d");
    context.drawImage(this.canvas, 0, 0);
    context.drawImage(this.labelCanvas, 0, 0);
    return picture;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.frame?.win.cancelAnimationFrame(this.frame.id);
    this.frame = null;
    // The last three are missing when the constructor failed half-way
    this.resizeObserver?.disconnect();
    this.worker?.terminate();
    this.painter?.destroy();
    this.px = null;
  }

  // ---- What our own classes call ----

  // Colors or sizes changed: send them again in the next frame
  restyle() {
    this.haveLooksChanged = true;
    this.changed();
  }

  // Light these dots from the file list (GraphFileTypesTab.light); null ends it
  setLitNodes(litNodes) {
    this.litNodes = litNodes;
    this.restyle();
  }

  placeOf(node) {
    return [...this.places.subarray(node.index * 4, node.index * 4 + 3)];
  }

  // Show the whole graph, and keep it in view while the layout still moves
  fit() {
    this.isFollowing = true;
    this.boundsAge = Infinity;
    this.changed();
  }

  // The camera was used by hand: it is not moved on its own any more
  stopFollowing() {
    this.isFollowing = false;
  }

  // Bring a dot and its neighbours to the middle
  flyTo(node) {
    this.stopFollowing();
    const place = this.placeOf(node);
    let reach = 250;
    for (const id of node.getRelated()) {
      const other = this.placeOf(this.nodeLookup[id]);
      reach = Math.max(reach, Math.hypot(other[0] - place[0], other[1] - place[1], other[2] - place[2]));
    }
    // A hub's neighbours can be all over the graph: stay near enough to read names
    this.camera.lookAt(place, Math.min(reach, 900) * 2.2);
    this.changed();
  }

  // The nearest dot under a pixel, or null
  pick(x, y) {
    const { places, camera, nodeScale } = this;
    const slack = GRAPH3D_PICK_SLACK_PX * this.pixelRatio;
    let best = null;
    let bestDepth = Infinity;
    for (const node of this.nodes) {
      const at = node.index * 4;
      const [dotX, dotY, depth] = camera.project(places[at], places[at + 1], places[at + 2]);
      if (depth <= 1 || depth >= bestDepth) continue;
      const radius = (places[at + 3] * nodeScale * camera.focal) / depth;
      if (Math.hypot(dotX - x, dotY - y) > Math.max(radius + 2, slack)) continue;
      best = node;
      bestDepth = depth;
    }
    return best;
  }

  // Pull a dot to a pixel, at the depth it has
  holdNode(node, x, y) {
    const [, , depth] = this.camera.project(...this.placeOf(node));
    const place = this.camera.unproject(x, y, depth);
    this.dragNode = node;
    this.places.set(place, node.index * 4);
    this.goals.set(place, node.index * 3);
    this.havePlacesChanged = true;
    this.sendHold();
  }

  // Tell the layout which dot is held, and where
  sendHold() {
    const [x, y, z] = this.placeOf(this.dragNode);
    this.worker.postMessage({ type: "hold", held: { index: this.dragNode.index, x, y, z } });
  }

  releaseNode() {
    this.dragNode = null;
    this.worker.postMessage({ type: "hold", held: null });
    this.changed();
  }

  // ---- Frames ----

  // The layout's next step
  takePositions({ generation, positions }) {
    // The layout answers in order: nothing older than this comes any more
    for (const sent of this.sentNodes.keys()) {
      if (sent < generation) this.sentNodes.delete(sent);
    }
    if (generation === this.generation) {
      const old = this.goals;
      this.goals = positions;
      if (old?.length === positions.length) this.worker.postMessage({ type: "buffer", positions: old }, [old.buffer]);
    } else {
      this.takeLatePositions(this.sentNodes.get(generation), positions);
    }
    if (this.dragNode) this.goals.set(this.placeOf(this.dragNode), this.dragNode.index * 3);
    this.havePlacesChanged = true;
    this.changed();
  }

  /* A step made before the layout got the newest graph, for the dots that
     are still there. In a time-lapse, where links are added faster than
     a step is made, every step comes late. */
  takeLatePositions(sentNodes, positions) {
    sentNodes.forEach((node, sentIndex) => {
      if (this.nodeLookup[node.id] !== node) return;
      this.goals.set(positions.subarray(sentIndex * 3, sentIndex * 3 + 3), node.index * 3);
    });
  }

  onFrame(time) {
    this.frame = null;
    if (this.destroyed) return;
    if (this.draw(time)) this.changed();
    else this.lastTime = 0;
  }

  // Draw one frame; true while something still moves
  draw(time) {
    if (this.destroyed || this.camera.width <= 1) return false;
    // After a rest, or a long stop, go on as if one frame had passed
    const ms = this.lastTime === 0 ? 16 : Math.max(1, Math.min(50, time - this.lastTime));
    this.lastTime = time;
    const areKeysDown = this.applyKeys(ms);
    const areDotsMoving = this.glideDots(ms);
    this.followDots();
    const isCameraMoving = this.camera.advance(ms);
    this.nodeScale = Math.sqrt(1 / Math.max(1 / 128, Math.min(8, this.camera.scale))); // Obsidian's: dots shrink slower than the graph
    this.updateHover();
    const isFading = this.updateFocus(ms);
    this.sendChanges();
    this.painter.draw({
      camera: this.camera,
      sizeScale: this.nodeScale,
      fade: this.fade,
      focus: this.focusNode?.index ?? -1,
      haze: [this.camera.now.distance - this.bounds.radius, this.camera.now.distance + this.bounds.radius * 1.3],
      background: this.background,
      colors: this.colors,
      lineWidth: this.fLineSizeMult * this.pixelRatio,
      hasArrows: this.fShowArrow,
    });
    const areNamesFading = this.drawLabels(ms);
    return areKeysDown || areDotsMoving || isCameraMoving || isFading || areNamesFading || this.haveLooksChanged;
  }

  drawLabels(ms) {
    const { litSet } = this;
    const { text } = this.colors;
    const css = (rgb) => `#${rgb.toString(16).padStart(6, "0")}`;
    return this.labels.draw(this.nodes, this.places, this, {
      ms,
      textColor: css(text.rgb),
      background: css(this.background),
      fade: this.fade,
      isLit: (node) => litSet !== null && litSet.has(node),
    });
  }

  // Arrow keys turn, + and - zoom, Shift makes both faster
  applyKeys(ms) {
    const { left, right, up, down, zoomin, zoomout, shift } = this.keyboardActions;
    const speed = (shift ? 3 : 1) * ms;
    const sideways = (right ? 1 : 0) - (left ? 1 : 0);
    const upwards = (up ? 1 : 0) - (down ? 1 : 0);
    const inwards = (zoomin ? 1 : 0) - (zoomout ? 1 : 0);
    if (sideways === 0 && upwards === 0 && inwards === 0) return false;
    this.stopFollowing();
    this.camera.turn(sideways * speed * 0.0014, upwards * speed * 0.0014);
    if (inwards !== 0) this.camera.zoom(Math.exp(-inwards * speed * 0.0016));
    return true;
  }

  // Move every dot part of the way to where the layout put it; false once all have arrived
  glideDots(ms) {
    const { places, goals } = this;
    if (!this.havePlacesChanged || !goals) return false;
    const share = glideShare(ms, 55);
    let farthest = 0;
    for (let from = 0, to = 0; from < goals.length; from += 3, to += 4) {
      for (let axis = 0; axis < 3; axis++) {
        const left = goals[from + axis] - places[to + axis];
        places[to + axis] += left * share;
        farthest = Math.max(farthest, Math.abs(left));
      }
    }
    this.boundsAge += 1;
    this.painterNeedsPlaces = true;
    this.havePlacesChanged = farthest > GRAPH3D_REST;
    return this.havePlacesChanged;
  }

  /* While dots move, measure the graph every few frames: the depth fade
     needs its size. While following, also keep all of it in view. */
  followDots() {
    const isFirst = this.boundsAge === Infinity;
    if (this.boundsAge < 12 || this.nodes.length === 0) return;
    this.bounds = graph3dBounds(this.places, this.nodes.length);
    this.boundsAge = 0;
    if (!this.isFollowing) return;
    this.camera.fit(this.bounds);
    if (isFirst && !this.hasBeenSeen) this.camera.jumpToGoal();
    this.hasBeenSeen = true;
  }

  // The dot under the pointer; also when the graph moves under a still pointer
  updateHover() {
    const { pointer } = this;
    if (this.dragNode) return;
    const event = pointer.isMoving ? null : pointer.lastEvent;
    this.setHovered(event && pointer.nodeAt(event), event);
  }

  setHovered(node, event) {
    if (node === this.highlightNode) return;
    if (this.highlightNode) this.onNodeUnhover?.();
    this.highlightNode = node;
    this.canvas.style.cursor = node ? "pointer" : "";
    if (node && event) this.onNodeHover?.(event, node.id, node.type);
  }

  /* What is lit: a hovered dot with its neighbours, else the dots lit from
     the file list, else all. The fade runs on after the pointer leaves, so
     the dot it was about is kept until then. From the file list it is slower,
     and going from one folder to the next, each dot fades on its own. */
  updateFocus(ms) {
    const focus = this.getHighlightNode();
    const isActive = focus !== null || this.litNodes !== null;
    if (isActive) {
      const about = focus ?? this.litNodes;
      if (about !== this.litAbout) {
        this.litAbout = about;
        this.focusNode = focus;
        this.litSet = focus ? new Set([focus, ...focus.getRelated().map((id) => this.nodeLookup[id])]) : this.litNodes;
        this.haveLooksChanged = true;
      }
    } else if (this.fade === 0 && this.litSet) {
      this.litAbout = null;
      this.litSet = null;
      this.focusNode = null;
      this.haveLooksChanged = true;
    }
    const aim = isActive ? 1 : 0;
    const isFromList = this.focusNode === null;
    // Before the fade starts, who is lit does not show yet
    this.litShare = isFromList && this.fade > 0 ? glideShare(ms, GRAPH_LIST_FADE_MS) : 1;
    this.fade += (aim - this.fade) * glideShare(ms, isFromList ? GRAPH_LIST_FADE_MS : 80);
    if (Math.abs(aim - this.fade) < 0.01) this.fade = aim;
    return this.fade !== aim || (!isActive && this.litSet !== null);
  }

  sendChanges() {
    if (this.haveLooksChanged) {
      this.haveLooksChanged = false;
      const { looks, places, litSet, litShare } = this;
      for (const node of this.nodes) {
        const at = node.index * 4;
        const { a, rgb } = node.getFillColor();
        // A see-through color is mixed with the background, since dots are drawn solid
        const mixed = (shift) => ((rgb >> shift) & 255) * a + ((this.background >> shift) & 255) * (1 - a);
        looks[at] = mixed(16);
        looks[at + 1] = mixed(8);
        looks[at + 2] = mixed(0);
        const aim = litSet?.has(node) ? 1 : 0;
        node.litLevel += (aim - node.litLevel) * litShare;
        if (Math.abs(aim - node.litLevel) < 0.01) node.litLevel = aim;
        else this.haveLooksChanged = true; // it goes on in the next frame
        looks[at + 3] = Math.round(node.litLevel * 255);
        places[at + 3] = node.getSize();
      }
      this.painterNeedsPlaces = true; // the sizes sit with the places
      if (this.nodes.length > 0) this.painter.sendLooks(looks);
    }
    if (this.painterNeedsPlaces && this.nodes.length > 0) this.painter.sendPlaces(this.places);
    this.painterNeedsPlaces = false;
    if (!this.haveLinksChanged) return;
    this.haveLinksChanged = false;
    this.painter.setLinks(this.pairsOf(this.links.filter(isGraphLinkDrawn)), this.pairsOf(this.links));
  }
}

/* Obsidian's graph view class and the field its engine sits in, or null when
   an update changed them. The classes are not exported, so one view is built
   to read its class and thrown away. type: "graph" or "localgraph". */
function coreGraphParts(app, type, leaf) {
  const create = app.viewRegistry?.viewByType?.[type];
  if (typeof create !== "function") return null; // the core Graph view plugin is off
  const sample = create(leaf);
  const engineField = type === "graph" ? "dataEngine" : "engine";
  const engine = sample[engineField];
  const isUsable =
    typeof sample.renderer?.destroy === "function" &&
    typeof engine?.render === "function" &&
    typeof engine.getOptions === "function" &&
    typeof engine.controlsEl?.querySelector === "function" &&
    sample.contentEl instanceof HTMLElement;
  sample.renderer?.destroy?.(); // stops the sample's worker
  return isUsable ? { CoreView: sample.constructor, engineField } : null;
}

/* The 3D version of one of Obsidian's graph views. It is that view, with
   its engine built again on the 3D renderer. */
function graph3dViewClass({ CoreView, engineField }, type) {
  return class Graph3dView extends CoreView {
    constructor(leaf) {
      super(leaf);
      this.icon = GRAPH3D_ICON;
      const Engine = this[engineField].constructor;
      this.renderer.destroy();
      this.contentEl.empty();
      this.renderer = new Graph3dRenderer(this.contentEl);
      try {
        this.buildEngine(Engine);
      } catch (error) {
        this.renderer.destroy(); // Obsidian never gets this view, so it cannot close it
        throw error;
      }
    }

    buildEngine(Engine) {
      const engine = new Engine(this.app, this, this.renderer);
      this[engineField] = engine;
      if (type === "graph") this.keepSavedZoom(engine);
      this.addButtons(engine.controlsEl);
    }

    /* The global graphs save their options in one place, the 2D zoom with
       them: the 3D graph hands back the zoom that is saved there. A local
       graph's options are its tab's own, so there is nothing to keep. */
    keepSavedZoom(engine) {
      const ownOptions = engine.getOptions;
      engine.getOptions = () => {
        const options = ownOptions.call(engine);
        const saved = this.app.internalPlugins.getPluginById("graph")?.instance?.options?.scale;
        if (typeof saved === "number") options.scale = saved;
        else delete options.scale;
        return options;
      };
    }

    addButtons(controlsEl) {
      const beforeEl = controlsEl.querySelector(".graph-control-section");
      const add = (icon, tip, onClick) => {
        const buttonEl = createDiv({ cls: "clickable-icon graph-controls-button graph-3d-button" });
        setIcon(buttonEl, icon);
        setTooltip(buttonEl, tip, { placement: "left" });
        buttonEl.addEventListener("click", onClick);
        controlsEl.insertBefore(buttonEl, beforeEl);
      };
      add("maximize", "Show the whole graph (double-click an empty spot)", () => this.renderer.fit());
      add("locate", "Fly to the open note (Shift + click flies to any dot)", () => {
        const file = this.app.workspace.getActiveFile();
        const node = file && this.renderer.nodeLookup[file.path];
        if (node) this.renderer.flyTo(node);
        else new Notice(file ? "The open note is not in this graph." : "No note is open.");
      });
    }

    getViewType() {
      return GRAPH3D_TYPES[type];
    }

    // Only the first letter gets small: a local graph's title holds the note's name
    getDisplayText() {
      const title = super.getDisplayText();
      return `3D ${title.charAt(0).toLowerCase()}${title.slice(1)}`;
    }
  };
}

/* Shown instead of a 3D graph that cannot be built, or while the tweak is
   off. It keeps the tab's state, so the graph can come back in its place. */
class Graph3dMessageView extends ItemView {
  // isWaiting: true when turning the tweak on brings the graph
  constructor(leaf, viewType, message, isWaiting = false) {
    super(leaf);
    this.viewType = viewType;
    this.message = message;
    this.isWaiting = isWaiting;
    this.state = {};
    this.icon = GRAPH3D_ICON;
    // Obsidian's own constructor asked for the type before it was known (1.15.1 app.js)
    this.containerEl.setAttribute("data-type", viewType);
  }

  getState() {
    return this.state;
  }

  async setState(state) {
    this.state = state;
  }

  getViewType() {
    return this.viewType;
  }

  getDisplayText() {
    return "3D graph";
  }

  async onOpen() {
    this.contentEl.createDiv({ cls: "pane-empty", text: this.message });
  }
}

/* One set of options for all open global graphs, 2D and 3D (2026-12-26: a color group just added disappeared from graph.json).

   Obsidian's global graph reads the core plugin's options once, when its
   tab opens, and at every change writes all of its own over them (the
   view's onOptionsChange, 1.15.1 and 1.16.2 app.js). With two of them open,
   the one with older options undoes what was changed in the other; a 2D
   zoom is enough for that. So onOptionsChange of each open global graph is
   covered by save(): only what was changed in that tab goes into the shared
   options, and the other tabs load it at once.

   At every save, not when a tab becomes active: two graphs side by side are
   both on screen, and a tab saves without being active (its engine looks at
   the zoom every 2 s). A tab that has loaded something asks for a save of
   its own 100 ms later; it has changed nothing itself, so nothing is
   written. A change not saved yet stays when the tab loads the others.

   The zoom and which parts of the panel are open stay each tab's own. With
   one global graph open, Obsidian's own method does the saving. */
class SharedGraphOptions {
  constructor(app) {
    this.app = app;
    /* View -> { known, save }. known: its options when it last loaded or
       saved, so what differs from them was changed in that tab. */
    this.tabs = new Map();
  }

  // The core Graph view plugin, which holds the shared options and writes graph.json
  get core() {
    return this.app.internalPlugins?.getPluginById?.("graph")?.instance;
  }

  // Whether a view has every internal field this class uses
  static fits(view) {
    return (
      view?._loaded === true &&
      typeof view.onOptionsChange === "function" &&
      typeof view.dataEngine?.getOptions === "function" &&
      typeof view.dataEngine.setOptions === "function"
    );
  }

  start() {
    this.findGraphs();
    if (this.tabs.size < 2) return;
    // They saved without us until now: what was saved last counts
    for (const [view, tab] of this.tabs) tab.known = view.dataEngine.getOptions();
    this.loadInTabs();
  }

  stop() {
    for (const [view, tab] of this.tabs) {
      view.dataEngine.onOptionsChange?.run?.(); // a save still waiting is done now
      if (view.onOptionsChange === tab.save) delete view.onOptionsChange;
    }
    this.tabs.clear();
  }

  // Take up global graphs opened since the last look, let go of closed ones
  findGraphs() {
    for (const view of [...this.tabs.keys()]) {
      if (view._loaded) continue;
      delete view.onOptionsChange;
      this.tabs.delete(view);
    }
    const shared = this.core?.options;
    if (!shared || typeof this.core.saveOptions !== "function") return;
    for (const type of ["graph", GRAPH3D_TYPES.graph]) {
      for (const { view } of this.app.workspace.getLeavesOfType(type)) {
        if (this.tabs.has(view) || !SharedGraphOptions.fits(view)) continue;
        // It has just loaded the shared options; a difference is its own change (a bookmarked graph)
        const known = { ...view.dataEngine.getOptions(), ...shared };
        const save = () => this.save(view);
        this.tabs.set(view, { known, save });
        view.onOptionsChange = save; // covers the class's own method on this view only
      }
    }
  }

  // Called by a tab's engine when its options changed, or may have
  save(view) {
    if (!view._loaded) return; // as in Obsidian's own: a closed tab saves nothing
    this.findGraphs(); // before the shared options change, so a new tab is compared with what it loaded
    const { core } = this;
    const tab = this.tabs.get(view);
    const own = view.dataEngine.getOptions();
    if (this.tabs.size < 2) {
      Object.getPrototypeOf(view).onOptionsChange.call(view);
      tab.known = own;
      return;
    }
    const changed = changedGraphOptions(own, tab.known);
    if (changed.length === 0) return;
    core.options = mergedGraphOptions(own, changed, core.options);
    core.saveOptions();
    tab.known = own;
    this.loadInTabs();
  }

  // Give every tab the shared options it does not have yet
  loadInTabs() {
    const shared = this.core.options;
    for (const [view, tab] of this.tabs) {
      const { dataEngine } = view;
      const names = newGraphOptions(dataEngine.getOptions(), tab.known, shared);
      if (names.length === 0) continue;
      dataEngine.setOptions(Object.fromEntries(names.map((name) => [name, shared[name]])));
      // Read back: a slider rounds what it is given
      const loaded = dataEngine.getOptions();
      for (const name of names) tab.known[name] = loaded[name];
    }
  }
}

// What stays each tab's own: the zoom, and which parts of the panel are open
const isGraphTabOption = (name) => name === "scale" || name === "close" || name.startsWith("collapse-");

// Options are numbers, texts, switches, and the list of color groups
const isSameGraphOption = (first, second) => JSON.stringify(first) === JSON.stringify(second);

// The names of the options a tab changed since `known`
const changedGraphOptions = (own, known) => Object.keys(own).filter((name) => !isSameGraphOption(own[name], known[name]));

/* The shared options with a tab's changes in them. Only names the tab has,
   as when Obsidian saves: anything else in the old ones goes. */
function mergedGraphOptions(own, changed, shared) {
  const isOwn = (name) => changed.includes(name) || !Object.hasOwn(shared, name);
  return Object.fromEntries(Object.keys(own).map((name) => [name, isOwn(name) ? own[name] : shared[name]]));
}

// The names of the shared options a tab has to load: not its own kind, not equal, and not changed there meanwhile
function newGraphOptions(own, known, shared) {
  const changed = changedGraphOptions(own, known);
  return Object.keys(own).filter(
    (name) =>
      !isGraphTabOption(name) &&
      Object.hasOwn(shared, name) &&
      !isSameGraphOption(own[name], shared[name]) &&
      !changed.includes(name)
  );
}

// The 3D graph as a tweak: its view types, commands and ribbon icon
class Graph3dViews {
  constructor(plugin) {
    this.plugin = plugin;
    this.sharedOptions = new SharedGraphOptions(plugin.app);
    this.isOn = false;
    this.viewClasses = new Map(); // Obsidian's type -> our class, built at the first use
    this.layoutRef = null;
    this.ribbonEl = null;
    for (const type of Object.keys(GRAPH3D_TYPES)) {
      plugin.registerView(GRAPH3D_TYPES[type], (leaf) => this.createView(leaf, type));
    }
    plugin.addCommand({
      id: "open-3d",
      name: "Open 3D graph",
      icon: GRAPH3D_ICON,
      checkCallback: (checking) => {
        if (!this.isOn) return false;
        if (!checking) this.open(false);
        return true;
      },
    });
    plugin.addCommand({
      id: "open-3d-local",
      name: "Open local 3D graph",
      icon: GRAPH3D_ICON,
      checkCallback: (checking) => {
        const file = plugin.app.workspace.getActiveFile();
        if (!this.isOn || !file) return false;
        if (!checking) this.openLocal(file);
        return true;
      },
    });
  }

  createView(leaf, type) {
    // From the settings, not isOn: Obsidian restores the tabs before setEnabled() is called
    if (!this.plugin.settings.graph3d) {
      return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], "The 3D graph is turned off in Settings > 3D Graph.", true);
    }
    try {
      if (!this.viewClasses.has(type)) {
        const parts = coreGraphParts(this.plugin.app, type, leaf);
        if (!parts) return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], "The 3D graph needs the core Graph view plugin, in a version this plugin knows.");
        this.viewClasses.set(type, graph3dViewClass(parts, type));
      }
      return new (this.viewClasses.get(type))(leaf);
    } catch (error) {
      console.error("3D graph: could not open", error);
      return new Graph3dMessageView(leaf, GRAPH3D_TYPES[type], `The 3D graph could not start: ${error.message}`);
    }
  }

  setEnabled(isOn) {
    if (isOn === this.isOn) return;
    const { workspace } = this.plugin.app;
    if (!isOn) {
      this.release();
      for (const viewType of Object.values(GRAPH3D_TYPES)) workspace.detachLeavesOfType(viewType);
      return;
    }
    this.isOn = true;
    this.ribbonEl = this.plugin.addRibbonIcon(GRAPH3D_ICON, "Open 3D graph", (event) => this.open(Keymap.isModEvent(event)));
    this.layoutRef = workspace.on("layout-change", () => this.sharedOptions.findGraphs());
    this.sharedOptions.start();
    this.rebuildWaitingTabs();
  }

  /* Undo everything but the 3D tabs. When the plugin unloads they are
     Obsidian's to handle (1.15.1 and 1.16.2 app.js): as the view types go,
     it closes each view, which destroys its renderer, and puts a placeholder
     with the same state in the tab; when the types are back, after an
     update, it builds the views again. When the user disabled the plugin, it
     closes the tabs. */
  release() {
    if (!this.isOn) return;
    this.isOn = false;
    this.ribbonEl.remove();
    this.plugin.app.workspace.offref(this.layoutRef);
    this.sharedOptions.stop();
  }

  // Tabs restored while the tweak was off show a message; now they can be graphs
  rebuildWaitingTabs() {
    const { workspace } = this.plugin.app;
    for (const leaf of Object.values(GRAPH3D_TYPES).flatMap((type) => workspace.getLeavesOfType(type))) {
      // rebuildView is internal (1.15.1 app.js); without it the message stays until the tab is opened again
      if (leaf.view.isWaiting) leaf.rebuildView?.();
    }
  }

  // where: false for the current tab, or what Keymap.isModEvent says
  async open(where) {
    await this.plugin.app.workspace.getLeaf(where).setViewState({ type: GRAPH3D_TYPES.graph, active: true, state: {} });
  }

  // Beside the note and following it, as Obsidian's "Open local graph" does
  async openLocal(file) {
    const { workspace } = this.plugin.app;
    const group = workspace.getMostRecentLeaf();
    await workspace.getLeaf("split", "vertical").setViewState({ type: GRAPH3D_TYPES.localgraph, active: true, group, state: { file: file.path } });
  }
}
