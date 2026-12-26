/* Graph Tweaks (2026-12-26): tweaks for Obsidian's graph view, each
   with a toggle in Settings > Graph Tweaks. The choices of a tweak sit in
   the graph's own settings panel, where their effect is seen.

   The File types tweak was the Graph group of Interface Tweaks 3.5.0 and
   moved here the same day, unchanged in behaviour; its saved settings keep
   their keys. The settings framework and a few helpers are also in our
   other plugins (obsidian-interface-tweaks, obsidian-md-minimap,
   obsidian-vault-tweaks). Each works alone: such code is copied into each
   between "// ---- shared: <name>" marker comments and kept identical,
   which the vault's .verificare/plugin_shared_check.py checks.

   How a toggle works: the tweak's CSS is a <style> element, present in the
   page only while the toggle is on, and its code (GraphFileTypes) follows
   the toggle too. Turning it off or disabling the plugin gives every open
   graph back to Obsidian at once.

   Why the CSS lives here and not in .css files: Obsidian Sync copies only
   manifest.json, main.js, styles.css and data.json of a plugin (isPluginFile,
   Obsidian 1.15.0 app.js), so a css/ folder would not reach other devices.

   ## The tweak

   File types in the graph (2026-12-26): a "File types" section in the graph
   view's own settings panel, with a button that opens it: show or hide,
   color and count per kind of file; details above GRAPH_KINDS and class
   GraphFileTypes.

   ## Files and checking a change

   Settings are read and written with loadData() / saveData(): the file
   data.json beside this one. The settings keys are the `key` fields of the
   GROUPS table, plus GRAPH_CHOICES_KEY for the choices made in the graph.

   There is no node on this machine. `gjs main.js` parses the whole file
   before running it: a SyntaxError means broken code, while
   "ReferenceError: require is not defined" means the syntax is fine.
   The pure functions have gjs tests in the repository,
   obsidian-graph-tweaks/tests/ (not tracked there):
   tests/run_tests.sh [main.js] runs them, on this copy before an export.
   Every commit of the repository (the vault's .export/plugin_export.py
   makes them) raises the version in manifest.json, in "version" and at
   the end of "description", and starts its message with it (2026-12-02): the minor number when the commit adds or changes a feature
   (1.0.0 -> 1.1.0), only the patch number when it holds fixes alone
   (1.1.0 -> 1.1.1). */
const { Plugin, PluginSettingTab, Setting, Notice, debounce, setIcon, Modal, SearchComponent, setTooltip } = require("obsidian");

// ---- shared: core-plugin (keep identical in obsidian-interface-tweaks, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
/* A core plugin, on. id = its key in .obsidian/core-plugins.json.
   app.internalPlugins.getEnabledPluginById returns the plugin only while it
   is on (internal, Obsidian 1.15.1 app.js). */
const corePlugin = (id, name) => ({
  id,
  text: `the core ${name} plugin`,
  isMet: (app) => !!app.internalPlugins.getEnabledPluginById(id),
});
// ---- end shared: core-plugin ----

// ---- shared: css-string (keep identical in obsidian-interface-tweaks, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
// A key as the inside of a double-quoted CSS string: a backslash or a quote would end it early
const cssStringContent = (text) => text.replace(/[\\"]/g, "\\$&");
// ---- end shared: css-string ----

// ---- shared: window-frames (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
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

// ---- shared: styled-tooltips (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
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

// ---- shared: settings-tab (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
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
.graph-controls.is-close .graph-tweaks-button {
  display: flex;
  margin-top: var(--size-4-2);
}

.graph-tweaks-section.is-collapsed > .tree-item-children {
  display: none;
}

.graph-tweaks-row {
  display: flex;
  align-items: center;
  gap: var(--size-4-2);
  font-size: var(--font-ui-small);
}

.graph-tweaks-row.is-off .graph-tweaks-name,
.graph-tweaks-row.is-off input[type="color"] {
  opacity: 0.45;
}

.graph-tweaks-row input[type="color"] {
  flex: none;
  /* The size app.css gives the colors of the panel's own Groups section */
  --swatch-width: 18px;
  --swatch-height: 18px;
}

.graph-tweaks-name {
  flex: 1;
  min-width: 0;
}

.graph-tweaks-count {
  min-width: 4ch;
  text-align: right;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
}

.graph-tweaks-buttons {
  display: flex;
  gap: var(--size-4-2);
}

.graph-tweaks-buttons button {
  flex: 1;
  padding: 0 var(--size-4-2);
  font-size: var(--font-ui-small);
}
`;

const GRAPH_CORE = corePlugin("graph", "Graph view");

const GROUPS = [
  {
    name: "Graph",
    items: [
      {
        key: "graphFileTypes",
        name: "File types in the graph",
        short: "Show, hide and color each kind of file in the graph view.",
        desc: [
          "Adds a File types section to the graph's own settings, after Filters, and a button beside the gear that opens it.",
          "",
          "Per kind (notes, drawings, CAD drawings, PDF, SVG, images, office files, e-books, tags...):",
          "Show or hide it, pick its color, see how many there are. SVG images start hidden.",
          "",
          "For all files: the size of their dots, and hiding what is left without links.",
          "",
          "Pointing at a folder in the file list lights its dots and fades the rest; at a file, the file and what it is linked to. Pointing at a dot marks its folders in the file list.",
          "",
          "Faster lines draws all links in one go on the graphics card, for a smoother large graph.",
          "",
          "The Color groups switch turns the colors of your groups off, so every dot shows its file type (also a command).",
        ],
        requires: [GRAPH_CORE],
        css: CSS_GRAPH_FILE_TYPES,
      },
    ],
  },
];

const ITEMS = GROUPS.flatMap((group) => group.items);

// Default value of every settings key: a toggle is on unless its item says `default: false`
const DEFAULTS = Object.fromEntries([
  ...ITEMS.map((item) => [item.key, item.default !== false]),
  ...ITEMS.flatMap((item) => subSettings(item).map((sub) => [sub.key, sub.default])),
]);

const STYLE_ID_PREFIX = "obsidian-graph-tweaks-"; // id of a tweak's <style> = prefix + its key

// The warning in the reset-all modal (ResetAllModal, settings-tab block)
const RESET_ALL_TEXT =
  "Every toggle goes back to its default, and so do the choices made in the graph: colors, hidden kinds, file size. This cannot be undone.";

module.exports = class GraphTweaks extends Plugin {
  // Start: load the settings, then set up every tweak
  async onload() {
    const data = (await this.loadData()) || {};
    this.settings = Object.assign({}, DEFAULTS, data);
    this.styleEls = new Map(); // key -> <style>, only for tweaks that are on

    this.applyCss();
    this.addPaletteCommands();
    this.addSettingTab(new TweaksSettingTab(this.app, this));
    this.styledTooltips = new StyledTooltips(this); // the settings' info tooltips use it
    // File types in the graph: a panel section and a button in every graph tab, on from apply() below
    this.graphFileTypes = new GraphFileTypes(this);
    /* Last, after every setup above: enabled while Obsidian runs, the layout
       is already ready and onLayoutReady calls back at once */
    this.app.workspace.onLayoutReady(() => this.apply());
  }

  // ---- shared: plugin-settings (keep identical in obsidian-interface-tweaks, obsidian-md-minimap, obsidian-vault-tweaks, obsidian-graph-tweaks; .verificare/plugin_shared_check.py) ----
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
const GRAPH_VIEW_TYPES = ["graph", "localgraph"]; // the global and the local graph (1.15.1 app.js)
const GRAPH_ICON = "shapes"; // Lucide icon shipped with Obsidian 1.15.1
const GRAPH_SHOWN_ICON = "eye";
const GRAPH_HIDDEN_ICON = "eye-off";
const GRAPH_SIZE_DEFAULT = 100; // %, Obsidian's own size
const GRAPH_SAVE_DELAY_MS = 400; // wait for a color or slider drag to settle before writing data.json
const GRAPH_HOVER_DELAY_MS = 60; // the pointer rests this long on a row first, so crossing the list does not flicker
const GRAPH_EXPLORER_ROWS = '.workspace-leaf-content[data-type="file-explorer"] :is(.nav-folder-title, .nav-file-title)'; // each has its path in data-path
const GRAPH_FOLDER_MARK_PCT = 8; // accent color in the background of a hovered dot's folders
const GRAPH_NEAREST_MARK_PCT = 15; // and of the nearest folder and the file's own row
const GRAPH_FADE_NODE = { id: "\0" }; // stands for "a node nothing is linked to"; no path has this id
const GRAPH_CLOSED_CLASS = "is-close"; // on the panel while only its buttons show (1.15.1 app.js)
const GRAPH_COLLAPSED_CLASS = "is-collapsed";

/* The kinds, in panel order. endings: what the path ends in, without the
   first dot; the longest match wins, so fig.drawio.svg is a drawing and
   fig.svg an SVG image. color: null = the theme's own graph color, named by
   themeColor (a key of renderer.colors). hidden: hidden until shown. */
const GRAPH_KINDS = [
  { id: "note", name: "Notes", endings: ["md"], color: null, themeColor: "fill" },
  { id: "drawing", name: "Drawings", endings: ["canvas", "excalidraw", "excalidraw.md", "drawio", "drawio.svg", "drawio.png"], color: "#e5c07b" },
  { id: "cad", name: "CAD drawings", endings: ["dwg", "dxf"], color: "#c6ff00" },
  { id: "pdf", name: "PDF", endings: ["pdf"], color: "#e06c75" },
  { id: "svg", name: "SVG images", endings: ["svg"], color: "#56b6c2", hidden: true },
  { id: "image", name: "Other images", endings: ["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif", "heic", "tif", "tiff", "ico"], color: "#98c379" },
  { id: "document", name: "Office files", endings: ["doc", "docx", "odt", "rtf", "xls", "xlsx", "ods", "csv", "ppt", "pptx", "odp"], color: "#61afef" },
  { id: "book", name: "E-books", endings: ["epub", "mobi", "azw3", "djvu"], color: "#c678dd" },
  { id: "media", name: "Audio and video", endings: ["mp3", "wav", "m4a", "ogg", "flac", "3gp", "opus", "mp4", "webm", "ogv", "mov", "mkv"], color: "#ff79c6" },
  { id: "code", name: "Code and text", endings: ["txt", "py", "js", "ts", "c", "h", "cpp", "hpp", "java", "php", "sh", "sql", "css", "html", "xml", "json", "yaml", "yml", "toml", "tex", "bib", "base"], color: "#d19a66" },
  { id: "other", name: "Other files", endings: [], color: "#7f848e" },
  { id: "tag", name: "Tags", endings: [], color: null, themeColor: "fillTag" },
  { id: "missing", name: "Missing notes", endings: [], color: null, themeColor: "fillUnresolved" },
];

const GRAPH_KIND_OF_ENDING = new Map(GRAPH_KINDS.flatMap((kind) => kind.endings.map((ending) => [ending, kind.id])));

// The kinds that are not files beside the notes: the size slider leaves them alone
const GRAPH_UNSIZED_KINDS = new Set(["note", "tag", "missing"]);

// The kind id of a graph node, from its type and its path
function graphKindOf(path, type) {
  if (type === "tag") return "tag";
  if (type === "unresolved") return "missing";
  const parts = path.slice(path.lastIndexOf("/") + 1).toLowerCase().split(".");
  // "a.excalidraw.md": try "excalidraw.md", then "md"
  for (let index = Math.max(1, parts.length - 2); index < parts.length; index++) {
    const kind = GRAPH_KIND_OF_ENDING.get(parts.slice(index).join("."));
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
function graphKindCounts(nodes) {
  const counts = Object.fromEntries(GRAPH_KINDS.map((kind) => [kind.id, 0]));
  for (const [path, node] of Object.entries(nodes)) counts[graphKindOf(path, node.type)] += 1;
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
    GRAPH_KINDS.map((kind) => {
      const hex = graphKindColor(kind, choices);
      return [kind.id, { hidden: isGraphKindHidden(kind, choices), color: hex ? graphColorOf(hex) : null }];
    })
  );
  const nodes = {};
  for (const [path, node] of Object.entries(data.nodes)) {
    const { hidden, color } = kinds.get(graphKindOf(path, node.type));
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

/* Faster lines in the graph (2026-12-26).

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
      console.error("Graph Tweaks: faster graph lines failed, back to Obsidian's own", error);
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
    for (let index = 0; index < links.length; index++) {
      const { source, target } = links[index];
      const isHovered = hovered !== null && hovered !== undefined && (source === hovered || target === hovered);
      let isFull = true;
      if (hovered) isFull = isHovered;
      else if (litNodes) isFull = litNodes.has(source) && litNodes.has(target);
      const aim = isFull ? 1 : GRAPH_FADED;
      const before = opacities[index];
      opacities[index] = before < 0 ? aim : before * GRAPH_FADE_KEEP + aim * (1 - GRAPH_FADE_KEEP);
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
    this.litItems = []; // the nodes and links whose render() is covered
    this.isDrawingLit = false; // true while one of them renders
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
    return !this.owner.choices.ownLines && !this.renderer.fShowArrow && !this.batch.hasFailed;
  }

  updateBatch() {
    // Covers of lit links go first: the batch puts its own on the same links
    for (const item of this.litItems) delete item.render;
    this.litItems = [];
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
    for (const item of this.litItems) delete item.render;
    delete renderer.getHighlightNode;
    this.litItems = [];
    this.batch.litNodes = null;
    this.litPath = path;
    if (path !== null) {
      const lit = new Set(renderer.nodes.filter((node) => isGraphPathUnder(node.id, path)));
      // A single file: its neighbours too, as when its dot is hovered
      const file = renderer.nodeLookup?.[path];
      if (file) for (const id of file.getRelated()) lit.add(renderer.nodeLookup[id]);
      if (lit.size > 0) {
        this.batch.litNodes = lit; // the batch fades its lines itself
        const links = this.batch.isOn ? [] : renderer.links.filter((link) => lit.has(link.source) && lit.has(link.target));
        this.litItems = [...lit, ...links].filter(Boolean);
        this.coverRenders();
      }
    }
    renderer.changed?.();
  }

  coverRenders() {
    const { renderer } = this;
    const ownHighlight = Object.getPrototypeOf(renderer).getHighlightNode;
    // A dot hovered in the graph itself still goes first
    renderer.getHighlightNode = () => ownHighlight.call(renderer) ?? (this.isDrawingLit ? null : GRAPH_FADE_NODE);
    for (const item of this.litItems) {
      const ownRender = Object.getPrototypeOf(item).render;
      item.render = () => {
        this.isDrawingLit = true;
        try {
          ownRender.call(item);
        } finally {
          this.isDrawingLit = false;
        }
      };
    }
  }

  resizeNodes(factor) {
    let changed = false;
    for (const node of this.renderer.nodes) {
      const own = Object.hasOwn(node, "getSize");
      const isSized = factor !== 1 && !GRAPH_UNSIZED_KINDS.has(graphKindOf(node.id, node.type));
      if (!isSized && !own) continue;
      const classSize = Object.getPrototypeOf(node).getSize;
      if (isSized) node.getSize = () => classSize.call(node) * factor;
      else delete node.getSize;
      changed = true;
    }
    if (changed) this.renderer.changed?.();
  }

  // Under Obsidian's own buttons, before the panel's sections
  addButton() {
    this.buttonEl = createDiv({ cls: "clickable-icon graph-controls-button graph-tweaks-button" });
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
    this.sectionEl = createDiv({ cls: "tree-item graph-control-section graph-tweaks-section" });
    const headerEl = this.sectionEl.createDiv({ cls: "tree-item-self mod-collapsible" });
    this.arrowEl = headerEl.createDiv({ cls: "tree-item-icon collapse-icon" });
    setIcon(this.arrowEl, "right-triangle");
    headerEl.createDiv({ cls: "tree-item-inner" }).createEl("header", { cls: "graph-control-section-header", text: "File types" });
    headerEl.addEventListener("click", () => this.setCollapsed(!this.sectionEl.classList.contains(GRAPH_COLLAPSED_CLASS)));

    const bodyEl = this.sectionEl.createDiv({ cls: "tree-item-children" });
    new Setting(bodyEl)
      .setName("Color groups")
      .setTooltip("Off: the colors of Groups are ignored and every dot shows its file type")
      .setClass("mod-toggle")
      .addToggle((toggle) => {
        this.groupsToggle = toggle;
        toggle.setValue(true).onChange((value) => this.owner.change({ ignoreGroups: !value }));
      });
    for (const kind of GRAPH_KINDS) this.addRow(bodyEl, kind);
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

  // One kind: eye, color, name, reset (only while its color is changed), count
  addRow(parentEl, kind) {
    const rowEl = parentEl.createDiv({ cls: "graph-tweaks-row" });
    const eyeEl = rowEl.createDiv({ cls: "clickable-icon" });
    eyeEl.addEventListener("click", () => this.owner.toggleKind(kind));
    const colorEl = rowEl.createEl("input", { type: "color" });
    colorEl.setAttribute("aria-label", `Color of ${kind.name}`);
    // "input" fires during the drag in the color picker, so the graph follows it
    colorEl.addEventListener("input", () => this.owner.setColor(kind, colorEl.value));
    rowEl.createSpan({ cls: "graph-tweaks-name", text: kind.name });
    const resetEl = rowEl.createDiv({ cls: "clickable-icon", attr: { "aria-label": "Default color" } });
    setIcon(resetEl, "rotate-ccw");
    resetEl.addEventListener("click", () => this.owner.setColor(kind, null));
    const countEl = rowEl.createSpan({ cls: "graph-tweaks-count" });
    this.rows.set(kind.id, { rowEl, eyeEl, colorEl, resetEl, countEl });
  }

  // Under the rows: size of files, files left without links, three shortcuts
  addOptions(parentEl) {
    new Setting(parentEl)
      .setName("File size")
      .setTooltip("Size of the dots of files, compared with notes (100% is Obsidian's own)")
      .setClass("mod-slider")
      .addSlider((slider) => {
        this.sizeSlider = slider;
        slider.setLimits(25, 200, 5).setValue(GRAPH_SIZE_DEFAULT).setDynamicTooltip();
        slider.sliderEl.addEventListener("input", () => this.owner.change({ fileSize: Number(slider.sliderEl.value) }));
      });
    new Setting(parentEl)
      .setName("Hide files left without links")
      .setTooltip("Hides what was linked only to hidden kinds")
      .setClass("mod-toggle")
      .addToggle((toggle) => {
        this.strandedToggle = toggle;
        toggle.onChange((value) => this.owner.change({ hideStranded: value }));
      });
    new Setting(parentEl)
      .setName("Highlight with file list")
      .setTooltip("A folder or file under the pointer lights its dots; a dot under the pointer marks its folders")
      .setClass("mod-toggle")
      .addToggle((toggle) => {
        this.hoverToggle = toggle;
        toggle.setValue(true).onChange((value) => this.owner.change({ noListHighlight: !value }));
      });
    new Setting(parentEl)
      .setName("Faster lines")
      .setTooltip("Draws all links in one go on the graphics card. Not used while Obsidian's Arrows are on")
      .setClass("mod-toggle")
      .addToggle((toggle) => {
        this.linesToggle = toggle;
        toggle.setValue(true).onChange((value) => this.owner.change({ ownLines: !value }));
      });
    const buttonsEl = parentEl.createDiv({ cls: "graph-tweaks-buttons" });
    buttonsEl.createEl("button", { text: "Only notes" }).addEventListener("click", () => this.owner.showOnly(["note"]));
    buttonsEl.createEl("button", { text: "Show all" }).addEventListener("click", () => this.owner.showOnly(GRAPH_KINDS.map((kind) => kind.id)));
    buttonsEl.createEl("button", { text: "Reset" }).addEventListener("click", () => this.owner.reset());
  }

  // Bring the section in line with the choices and the graph's current content
  updateRows() {
    const { choices } = this.owner;
    const counts = graphKindCounts(this.data.nodes);
    for (const kind of GRAPH_KINDS) {
      const row = this.rows.get(kind.id);
      const hidden = isGraphKindHidden(kind, choices);
      row.eyeEl.empty();
      setIcon(row.eyeEl, hidden ? GRAPH_HIDDEN_ICON : GRAPH_SHOWN_ICON);
      row.eyeEl.setAttribute("aria-label", hidden ? `Show ${kind.name}` : `Hide ${kind.name}`);
      const color = graphKindColor(kind, choices) ?? graphHexOf(this.renderer.colors?.[kind.themeColor]);
      if (row.colorEl.value !== color) row.colorEl.value = color;
      row.resetEl.style.display = choices.colors?.[kind.id] ? "" : "none";
      row.countEl.setText(String(counts[kind.id]));
      row.rowEl.classList.toggle("is-off", hidden || counts[kind.id] === 0);
    }
    const size = choices.fileSize ?? GRAPH_SIZE_DEFAULT;
    if (this.sizeSlider.getValue() !== size) this.sizeSlider.setValue(size);
    // setValue calls onChange, which would save again: only when it differs
    const setToggle = (toggle, value) => {
      if (toggle.getValue() !== value) toggle.setValue(value);
    };
    setToggle(this.groupsToggle, !choices.ignoreGroups);
    setToggle(this.strandedToggle, choices.hideStranded === true);
    setToggle(this.hoverToggle, !choices.noListHighlight);
    setToggle(this.linesToggle, !choices.ownLines);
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
    this.redrawAll();
    this.saveSoon();
  }

  toggleKind(kind) {
    this.change({ hidden: { ...this.choices.hidden, [kind.id]: !isGraphKindHidden(kind, this.choices) } });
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
    this.change({ hidden: Object.fromEntries(GRAPH_KINDS.map((kind) => [kind.id, !shownIds.includes(kind.id)])) });
  }

  reset() {
    this.plugin.settings[GRAPH_CHOICES_KEY] = {};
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
